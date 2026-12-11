import { basename, join } from 'node:path'
import { lstat, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { serializeCapabilities } from '@shared/agentCapabilities'
import { normalizeExpertPackageSettings, serializeExpertPackageSettings, expertSaveConflict } from '@shared/expertPackages'
import { parseToolManifest } from '@shared/customTools'
import type { ExpertResourceImportResult, ExpertResourceRemoval } from '@shared/expertResources'
import type { PackageFilePreview, PackageFileUpdate } from '@shared/packageFiles'
import { requireResourceEntryPath } from '@shared/resourceTree'
import { withExpertPackage } from './expertPackages'
import { expertPackageCapabilities } from './expertCapabilities'
import { inspectSkillText } from './skillDefinition'
import { assertToolDirectoryTreeIdle, listToolDeclarations } from './toolsStore'
import { createResourceConfigWriter } from './resourceConfigWriter'
import { editResourcePackage, publishResourcePackages, removeResourcePackage } from './resourcePackageEdit'
import { getDataDir } from './config/dataDir'
import { assertWritablePackagePath } from './bundledDirectories'
import { readPackageFile, packageFileByteLimit, validatePackageFileUpdate } from './packageFiles'
import { registerResourceEntries } from './resourceRegistration'
import { isSameOrInsideDirectory, samePath } from './pathContainment'
import { nextAvailableAgentPackageName } from './packageDirectory'
import { copyPackageContents } from './copyPackageContents'

type Kind = 'skill' | 'tool'
const manifestName = (kind: Kind) => kind === 'skill' ? 'SKILL.md' : 'TOOL.json'
const writer = createResourceConfigWriter({ file: async () => join(getDataDir(), 'config/experts.json'),
  parse: (value: unknown) => normalizeExpertPackageSettings(value, true), serialize: serializeExpertPackageSettings, conflict: expertSaveConflict })

function resourceName(kind: Kind, content: string): string {
  if (Buffer.byteLength(content) > packageFileByteLimit(manifestName(kind))) throw new Error('Resource definition is too large.')
  if (kind === 'skill') {
    const parsed = inspectSkillText(content)
    if ('code' in parsed) throw new Error(JSON.stringify(parsed))
    return parsed.name
  }
  const raw = JSON.parse(content)
  if (raw.version !== 0) throw new Error('Unsupported tool manifest version.')
  return parseToolManifest(raw).name
}

async function assertToolNamesAvailable(root: string, names: string[], entry?: string): Promise<void> {
  const occupied = await listToolDeclarations(root, 'expert'), requested = new Set(names.map(name => name.toLowerCase()))
  const conflict = occupied.find(tool => (!entry || !samePath(tool.directory, join(root, entry)))
    && (tool.definition || tool.error?.code === 'duplicate_name') && requested.has(tool.name.toLowerCase()))
  if (conflict) throw new Error(`Tool name already exists in this source: ${conflict.name}`)
}

async function resourceScope<T>(id: string, kind: Kind, operation: (context: {
  expert: import('@shared/expert').Expert; root: string; file: 'SKILL.md' | 'TOOL.json'; source: import('@shared/resourceTree').ResourceSource
  config: import('@shared/expertPackages').ExpertPackageSettings; ownerManifest(): Promise<import('./resourcePackageEdit').ResourceOwnerManifest>; verify(): Promise<void>
}) => Promise<T>): Promise<T> {
  if (!['skill', 'tool'].includes(kind)) throw new Error('Invalid expert resource kind.')
  return withExpertPackage(id, expert => writer.run(async config => {
    const root = join(expert.directory!, `${kind}s`), owner = join(expert.directory!, 'EXPERT.json')
    const before = await readFile(owner, 'utf8'), registration = config.packages.find(item => item.key === expert.key)!
    const source = (kind === 'skill' ? registration.skillSources : registration.toolSources).find(item => item.path === `${kind}s`)!
    const verify = async () => {
      if (await readFile(owner, 'utf8') !== before) throw new Error(expertSaveConflict)
      if (!samePath(await realpath(expert.directory!), expert.directory!)) throw new Error(expertSaveConflict)
      await assertWritablePackagePath(root)
      const info = await lstat(root).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error })
      if (info && (!info.isDirectory() || info.isSymbolicLink())) throw new Error('Expert resource directory changed.')
    }
    await verify()
    return operation({ expert, root, source, config, file: manifestName(kind), verify,
      ownerManifest: async () => ({ path: owner, before,
        after: `${JSON.stringify({ ...JSON.parse(before), capabilities: serializeCapabilities(expertPackageCapabilities(expert, registration, false)) }, null, 2)}\n` }) })
  }))
}

export async function newExpertSkillDraft(id: string): Promise<PackageFilePreview> {
  return resourceScope(id, 'skill', async ({ root, source }) => {
    const name = await nextAvailableAgentPackageName(root, source.entries.map(item => ({ name: item.relativePath, directory: join(root, item.relativePath) })), 'new-skill')
    const path = join(root, name, 'SKILL.md'), content = `---\nname: ${name}\ndescription: Describe this skill.\n---\n\n`
    return { name: 'SKILL.md', path, resolvedPath: path, relativePath: `skills/${name}/SKILL.md`, kind: 'text', size: Buffer.byteLength(content), editable: true, content, revision: '' }
  })
}

export async function saveExpertResource(id: string, kind: Kind, entry: string | undefined, content: string, expected?: PackageFileUpdate): Promise<string> {
  return resourceScope(id, kind, async ({ expert, root, source, config, file, verify, ownerManifest }) => {
    const name = resourceName(kind, content)
    if (entry !== undefined && (requireResourceEntryPath(entry) !== basename(entry) || !source.entries.some(item => item.relativePath === entry))) throw new Error('Expert resource is not registered.')
    if (kind === 'tool') await assertToolNamesAvailable(root, [name], entry)
    await mkdir(root, { recursive: true })
    const destination = join(root, name)
    if (entry !== undefined) {
      if (!expected) throw new Error('Resource edit requires its opening revision.')
      const original = join(root, entry)
      assertToolDirectoryTreeIdle(original)
      const obsolete = source.entries.find(item => item.relativePath !== entry && samePath(join(root, item.relativePath), destination))
      if (obsolete) {
        const occupied = await lstat(destination).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error })
        if (occupied) throw new Error(`Resource already exists: ${name}`)
        const reference = `expert:${expert.key}:${kind}:${source.key}:${obsolete.key}`
        expert.capabilities.skills.entries = expert.capabilities.skills.entries.filter(item => item.id !== reference)
        expert.capabilities.customTools.entries = expert.capabilities.customTools.entries.filter(item => item !== reference)
        source.entries = source.entries.filter(item => item !== obsolete)
      }
      source.entries.find(item => item.relativePath === entry)!.relativePath = name
      await editResourcePackage({ source: original, target: destination, file, update: { ...expected, content }, value: config, writer, verify, ownerManifest: await ownerManifest() })
    } else {
      source.entries = registerResourceEntries(source.entries, [name]).entries
      await publishResourcePackages({ root, packages: [{ name, write: path => writeFile(join(path, file), content, 'utf8') }], value: config, writer, verify })
    }
    return `${kind}s/${name}/${file}`
  })
}

export async function deleteExpertResource(id: string, kind: Kind, entry: string, expected: ExpertResourceRemoval): Promise<void> {
  return resourceScope(id, kind, async ({ expert, root, source, config, file, verify, ownerManifest }) => {
    requireResourceEntryPath(entry)
    const registered = source.entries.find(item => item.relativePath === entry)
    if (entry !== basename(entry)) throw new Error('Invalid Expert resource directory.')
    if (!expected || typeof expected !== 'object') throw new Error('Resource removal requires its selected state.')
    const unreadable = 'unreadable' in expected && expected.unreadable === true
    if ('unreadable' in expected) { if (!unreadable) throw new Error('Invalid resource removal state.') }
    else validatePackageFileUpdate(expected)
    const directory = join(root, entry)
    // A directory deleted outside the app is simply absent from the next scan.
    const info = await lstat(directory).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return undefined })
    if (!info) return
    if (!info.isDirectory() && !info.isSymbolicLink()) throw new Error('Resource is no longer a directory.')
    const current = await readPackageFile(directory, file).catch(error => { if (!unreadable) throw error; return undefined })
    if (unreadable ? current?.revision !== undefined : !current || !('revision' in expected) || current.revision !== expected.revision || current.resolvedPath !== expected.resolvedPath) {
      throw new Error('Resource changed since it was selected; refresh before deleting.')
    }
    if (!registered && !unreadable) throw new Error('Expert resource is not registered.')
    assertToolDirectoryTreeIdle(directory)
    if (registered) {
      const reference = `expert:${expert.key}:${kind}:${source.key}:${registered.key}`
      expert.capabilities.skills.entries = expert.capabilities.skills.entries.filter(item => item.id !== reference)
      expert.capabilities.customTools.entries = expert.capabilities.customTools.entries.filter(item => item !== reference)
      source.entries = source.entries.filter(item => item !== registered)
    }
    await removeResourcePackage({ source: directory, value: config, writer, verify, ownerManifest: await ownerManifest() })
  })
}

export async function importExpertResources(id: string, kind: Kind, paths: string[], expectedDirectory: string): Promise<ExpertResourceImportResult> {
  return resourceScope(id, kind, async ({ expert, root, source, config, file, verify }) => {
    if (expert.directory !== expectedDirectory) throw new Error(expertSaveConflict)
    if (!Array.isArray(paths) || paths.length > 256) throw new Error('Invalid resource import.')
    if (!paths.length) return { status: 'cancelled' }
    const packages = await Promise.all(paths.map(async path => {
      const canonical = await realpath(path)
      if (isSameOrInsideDirectory(canonical, root)) throw new Error('Cannot import a resource into its own directory.')
      const info = await stat(join(path, file))
      if (!info.isFile() || info.size > packageFileByteLimit(file)) throw new Error('Invalid resource definition file.')
      const content = await readFile(join(path, file), 'utf8'), name = resourceName(kind, content)
      if (await lstat(join(root, name)).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error })) throw new Error(`Resource already exists: ${name}`)
      return { name, write: async (directory: string) => {
        let bytes = 0, count = 0
        await copyPackageContents(path, directory, ({ info, depth }) => {
          bytes += info.size
          if (++count > 10000 || depth > 24 || bytes > 128 * 1024 * 1024) throw new Error('Resource exceeds import limits.')
        })
        if (resourceName(kind, await readFile(join(directory, file), 'utf8')) !== name) throw new Error('Resource changed during import.')
      } }
    }))
    if (new Set(packages.map(item => item.name.toLowerCase())).size !== packages.length) throw new Error('Duplicate resource names in the import.')
    if (kind === 'tool') await assertToolNamesAvailable(root, packages.map(item => item.name))
    await mkdir(root, { recursive: true })
    const result: Extract<ExpertResourceImportResult, { status: 'completed' }> = { status: 'completed', names: [], failures: [] }
    if (kind === 'tool') {
      source.entries = registerResourceEntries(source.entries, packages.map(item => item.name)).entries
      await publishResourcePackages({ root, packages, value: config, writer, verify })
      result.names = packages.map(item => item.name)
    } else {
      for (const item of packages) {
        const before = [...source.entries]
        source.entries = registerResourceEntries(source.entries, [item.name]).entries
        try {
          await publishResourcePackages({ root, packages: [item], value: config, writer, verify })
          result.names.push(item.name)
        } catch (error) {
          source.entries = before
          result.failures.push({ name: item.name, error: String(error) })
        }
      }
    }
    return result
  })
}
