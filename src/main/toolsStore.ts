import { normalizeResourceDirectory, renameResourceDirectoryEntries, type ResourceDirectory } from '@shared/resourceIdentity'
import { copyPackageContents } from './copyPackageContents'
import { renamePackageDirectory } from './packageDirectory'
import { newResourceDirectoryId, parseResourceDirectories } from './resourceDirectories'
import { findSubagentPackage, withSubagentPackage } from './subagentPackages'
import { writeJsonFileAtomic as writeAtomic } from './atomicJson'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { copyFile, lstat, mkdir, open, readFile, readdir, realpath, rename, rm } from 'node:fs/promises'
import { constants } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { shell } from 'electron'
import { listPackageFiles, readPackageFile, savePackageFile, createPackageFile, packageFileExists, validatePackageFileUpdate } from './packageFiles'
import { customToolsConfigFileName, getBundledConfigFile, getBundledDataDir, getConfigFile, getDataDir } from './config/dataDir'
import { parseToolManifest, serializeToolManifest, validateCustomTool, type CustomToolDefinition, type CustomToolSave } from '@shared/customTools'
import { normalizeToolSettings, serializeToolSettings, type ToolCatalogInput, type ToolImportError, type ToolLoadError, type ToolPackage, type ToolRoot, type ToolSnapshot, type ToolSettings } from '@shared/toolPackages'
import type { ExpertToolSource } from '@shared/expert'
import { parseCapabilities } from '@shared/agentCapabilities'
import { packageResourceEnabled } from '@shared/packageResourceSelection'
import { assertUserResourceDirectory } from './bundledDirectories'
import { samePath } from './pathContainment'

let mutationTail: Promise<unknown> = Promise.resolve()
const activeDirectories = new Map<string, number>()
const manifestName = 'TOOL.json'
const maxManifestBytes = 128 * 1024
const maxSourceEntries = 2048
export const getToolsDir = () => join(getDataDir(), 'tools')
const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)
async function exists(path: string) {
  try { await lstat(path); return true } catch (reason) { if ((reason as NodeJS.ErrnoException).code === 'ENOENT') return false; throw reason }
}
async function ensureDirectoriesAndConfig(): Promise<string> {
  await mkdir(getToolsDir(), { recursive: true })
  const path = getConfigFile(customToolsConfigFileName)
  await mkdir(dirname(path), { recursive: true })
  try { await copyFile(getBundledConfigFile(customToolsConfigFileName), path, constants.COPYFILE_EXCL) }
  catch (reason) { if ((reason as NodeJS.ErrnoException).code !== 'EEXIST') throw reason }
  return path
}
async function settings(): Promise<ToolSettings> {
  const path = await ensureDirectoriesAndConfig()
  return normalizeToolSettings(JSON.parse(await readFile(path, 'utf8')), true)
}
function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const next = mutationTail.then(operation)
  mutationTail = next.catch(() => undefined)
  return next
}
function mutate<T>(operation: (config: ToolSettings) => Promise<T>): Promise<T> {
  return serialize(async () => operation(await settings()))
}
async function saveSettings(value: ToolSettings): Promise<void> {
  const path = getConfigFile(customToolsConfigFileName)
  const raw = JSON.parse(await readFile(path, 'utf8'))
  normalizeToolSettings(raw, true)
  const document = serializeToolSettings(value)
  normalizeToolSettings(document)
  await writeAtomic(path, { ...raw, ...document })
}

class ToolLoadFailure extends Error {
  constructor(readonly issue: ToolLoadError) { super(issue.detail ?? `${issue.code}: ${issue.path}`) }
}

function toToolLoadError(reason: unknown, path: string, fallback: ToolLoadError['code']): ToolLoadError {
  if (reason instanceof ToolLoadFailure) return reason.issue
  const errno = (reason as NodeJS.ErrnoException | undefined)?.code
  const code = errno === 'ENOENT' ? (fallback === 'invalid_definition' ? 'manifest_not_found' : 'path_not_found')
    : errno === 'EACCES' || errno === 'EPERM' ? 'permission_denied'
      : errno === 'ENOTDIR' ? 'not_directory' : errno === 'EISDIR' ? 'not_file'
        : reason instanceof SyntaxError ? 'invalid_json' : errno ? 'read_failed' : fallback
  return { code, path, detail: message(reason) }
}

async function readDefinition(directory: string) {
  const path = join(directory, manifestName)
  const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    .catch(reason => { throw new ToolLoadFailure(toToolLoadError(reason, path, 'invalid_definition')) })
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new ToolLoadFailure({ code: 'not_file', path })
    if (stat.size > maxManifestBytes) throw new ToolLoadFailure({ code: 'manifest_too_large', path })
    const buffer = Buffer.alloc(maxManifestBytes + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length > maxManifestBytes) throw new ToolLoadFailure({ code: 'manifest_too_large', path })
    const raw = JSON.parse(buffer.subarray(0, length).toString('utf8'))
    return parseToolManifest(raw)
  } catch (reason) {
    throw new ToolLoadFailure(toToolLoadError(reason, path, 'invalid_definition'))
  } finally { await handle.close() }
}

export async function validateBundledTool(directory: string): Promise<void> {
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Bundled tool must be a regular directory.')
  await readDefinition(directory)
}

export async function initializeToolsStore(): Promise<void> {
  await ensureDirectoriesAndConfig()
}

class ToolImportFailure extends Error {
  constructor(readonly error: ToolImportError) { super(error.detail ?? error.code) }
}

export function toToolImportError(reason: unknown): ToolImportError {
  return reason instanceof ToolImportFailure ? reason.error
    : reason instanceof ToolLoadFailure ? { code: 'failed', issue: reason.issue } : { code: 'failed', detail: message(reason) }
}

export function importToolDirectories(sourcePaths: readonly string[], rootId: string, expectedDirectory: string): Promise<{ ids: string[]; names: string[] }> {
  return mutate(async config => {
    if (!Array.isArray(sourcePaths) || !sourcePaths.length || sourcePaths.length > 128
      || sourcePaths.some(path => typeof path !== 'string' || !isAbsolute(path))) {
      throw new ToolImportFailure({ code: 'invalid_directory' })
    }
    const snapshot = await readToolSnapshot()
    const targetRoot = await editableToolRoot(snapshot, rootId)
    const catalog = { tools: snapshot.tools.filter(tool => tool.rootId === targetRoot.id) }
    const names = new Set(catalog.tools.filter(tool => tool.definition || tool.error?.code === 'duplicate_name').map(tool => tool.name.toLowerCase()))
    const root = await realpath(targetRoot.path)
    if (typeof expectedDirectory !== 'string' || !isAbsolute(expectedDirectory) || !samePath(root, expectedDirectory)) {
      throw new Error('Tool directory changed before import. Select it again before importing.')
    }
    if ((await readdir(root)).length + sourcePaths.length > maxSourceEntries) throw new ToolImportFailure({ code: 'too_many_tools' })
    const sources = []
    for (const path of sourcePaths) {
      const sourceName = basename(path)
      const canonical = await realpath(path).catch(() => undefined)
      if (!canonical || sourceName.startsWith('.') || !(await lstat(canonical)).isDirectory()) throw new ToolImportFailure({ code: 'invalid_directory' })
      const rootRelative = relative(canonical, root)
      if (!rootRelative || (rootRelative !== '..' && !rootRelative.startsWith(`..${sep}`) && !isAbsolute(rootRelative))) {
        throw new ToolImportFailure({ code: 'invalid_directory' })
      }
      const definition = await readDefinition(canonical).catch(reason => { throw new ToolImportFailure({ code: 'invalid_tool', name: sourceName, issue: toToolLoadError(reason, join(canonical, manifestName), 'invalid_definition') }) })
      const name = definition.name
      const id = `${targetRoot.id}:${name}`
      if (names.has(name.toLowerCase())) throw new ToolImportFailure({ code: 'duplicate_name', name })
      if (await exists(join(root, name))) {
        throw new ToolImportFailure({ code: 'already_exists', name: definition.name })
      }
      names.add(name.toLowerCase())
      sources.push({ name, path: canonical, definition, id })
    }
    const stage = join(root, `.import-${randomUUID()}`)
    const previous = structuredClone(config)
    const installed: string[] = []
    let settingsSaved = false, entries = 0, bytes = 0
    await mkdir(stage)
    try {
      for (const source of sources) {
        const target = join(stage, source.name)
        await mkdir(target)
        await copyPackageContents(source.path, target, ({ info, depth }) => {
          if (!info.isDirectory() && !info.isFile()) throw new ToolImportFailure({ code: 'invalid_tool', name: source.name })
          bytes += info.size
          if (++entries > 10000 || bytes > 128 * 1024 * 1024 || depth > 32) throw new ToolImportFailure({ code: 'too_large' })
        })
        const staged = await readDefinition(target).catch(reason => { throw new ToolImportFailure({ code: 'invalid_tool', name: source.name, issue: toToolLoadError(reason, join(target, manifestName), 'invalid_definition') }) })
        if (staged.name !== source.definition.name) throw new ToolImportFailure({ code: 'invalid_tool', name: source.name })
      }
      await verifyToolDestination(targetRoot, root)
      config.order = [...config.order.filter(id => !id.startsWith(`${targetRoot.id}:`)), ...catalog.tools.map(tool => tool.id), ...sources.map(source => source.id)]
      await saveSettings(config)
      settingsSaved = true
      for (const source of sources) {
        await verifyToolDestination(targetRoot, root)
        const target = join(root, source.name)
        if (await exists(target)) throw new ToolImportFailure({ code: 'already_exists', name: source.name })
        await rename(join(stage, source.name), target)
        installed.push(target)
      }
      return { ids: sources.map(source => source.id), names: sources.map(source => source.definition.name) }
    } catch (reason) {
      const rollback = await Promise.allSettled([
        ...installed.map(path => rm(path, { recursive: true, force: true })),
        ...(settingsSaved ? [saveSettings(previous)] : [])
      ])
      const failures = rollback.filter(result => result.status === 'rejected')
      if (failures.length) throw new Error(`${message(reason)}; import rollback failed: ${failures.map(result => message(result.reason)).join('; ')}`)
      throw reason
    } finally { await rm(stage, { recursive: true, force: true }) }
  })
}

async function scan(root: ToolRoot, config: ToolSettings): Promise<ToolPackage[]> {
  try {
    if (!isAbsolute(root.path)) throw new ToolLoadFailure({ code: 'invalid_source_path', path: root.path })
    if (root.source !== 'subagent' && root.source !== 'system') await assertUserResourceDirectory(root.path)
    root.resolvedPath = await realpath(root.path)
    const entries = await readdir(root.path, { withFileTypes: true })
    if (entries.length > maxSourceEntries) throw new ToolLoadFailure({ code: 'too_many_entries', path: root.path })
    const tools: ToolPackage[] = []
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.') || (!entry.isDirectory() && !entry.isSymbolicLink())) continue
      const directory = join(root.path, entry.name)
      const base = { rootId: root.id, rootName: root.name, source: root.source, directory }
      try {
        if (root.source !== 'subagent' && root.source !== 'system') await assertUserResourceDirectory(directory)
        const definition = await readDefinition(directory)
        const id = `${root.id}:${definition.name}`
        tools.push({ ...base, id, name: definition.name, description: definition.description,
          definition: { ...definition, id, directory: await realpath(directory) } })
      } catch (reason) {
        tools.push({ ...base, id: `${root.id}:invalid:${entry.name}`, name: entry.name, description: '', error: toToolLoadError(reason, directory, 'read_failed') })
      }
    }
    const counts = new Map<string, number>()
    for (const tool of tools) counts.set(tool.id.toLowerCase(), (counts.get(tool.id.toLowerCase()) ?? 0) + 1)
    for (const tool of tools) if (counts.get(tool.id.toLowerCase())! > 1) {
      tool.id = `${root.id}:duplicate:${basename(tool.directory)}`
      tool.error = { code: 'duplicate_name', path: join(tool.directory, manifestName) }
      delete tool.definition
    }
    const rank = new Map((root.source === 'expert' ? [] : config.order).map((id, index) => [id, index]))
    return tools.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || a.name.localeCompare(b.name))
  } catch (reason) { root.error = toToolLoadError(reason, root.path, 'read_failed'); return [] }
}

export async function listSubagentTools(ids: readonly string[]): Promise<ToolPackage[]> {
  const result: ToolPackage[] = []
  for (const id of [...new Set(ids)]) {
    const agent = await findSubagentPackage(id)
    result.push(...await readSubagentTools(agent))
  }
  return result
}

async function readSubagentTools(agent: import('./config/rawAppConfig').RawSubagentConfig): Promise<ToolPackage[]> {
  const root: ToolRoot = { id: `subagent:${agent.id}:tool`, source: 'subagent', name: agent.name!, path: join(agent.directory!, 'tools') }
  const tools = await scan(root, { version: 0, order: [], externalDirectories: [] })
  if (root.error && root.error.code !== 'path_not_found') throw new Error(root.error.detail ?? root.error.code)
  const selection = parseCapabilities(agent.capabilities).customTools.package
  return tools.map(tool => ({ ...tool, enabled: packageResourceEnabled(selection, tool) }))
}

export function setToolEnabled(id: string, enabled: boolean): Promise<void> {
  return mutate(async config => {
    if (typeof id !== 'string' || typeof enabled !== 'boolean') throw new Error('Invalid tool availability.')
    const tool = (await readToolSnapshot()).tools.find(tool => tool.id === id)
    if (!tool) throw new Error('Tool package was not found.')
    config.disabledTools = [...(config.disabledTools ?? []).filter(value => value !== id), ...(enabled ? [] : [id])]
    await saveSettings(config)
  })
}

export function listToolSnapshot(input: ToolCatalogInput = {}): Promise<ToolSnapshot> {
  return serialize(() => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid tool catalog request.')
    return readToolSnapshot(input.toolDirectories, input.expertSources)
  })
}

async function readToolSnapshot(toolDirectories: readonly ResourceDirectory[] = [], expertSources: ExpertToolSource[] = []): Promise<ToolSnapshot> {
  const config = await settings()
  const roots: ToolRoot[] = [
    ...parseResourceDirectories(toolDirectories).map(directory => ({ ...directory, id: `project:${directory.id}`, source: 'project' as const })),
    { id: 'user', name: 'User', path: getToolsDir(), source: 'user' },
    ...config.externalDirectories.map(directory => ({ ...directory, source: 'external' as const })),
    { id: 'system', name: 'System', path: join(getBundledDataDir(), 'tools'), source: 'system' }
  ]
  if (!Array.isArray(expertSources) || expertSources.length > 100) throw new Error('Invalid expert tool sources.')
  const sourceIds = new Set<string>()
  for (const source of expertSources) {
    if (!source || typeof source.id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(source.id) || sourceIds.has(source.id)
      || !Array.isArray(source.directories)) throw new Error('Invalid expert tool source identity.')
    sourceIds.add(source.id)
    if (source.packageDirectory !== undefined) {
      const path = source.packageDirectory
      if (!isAbsolute(path)) throw new Error('Invalid expert package directory.')
      roots.push({ id: `expert:${source.id}:tool:package`, name: 'tools', path, source: 'expert' })
    }
    for (const directory of parseResourceDirectories(source.directories)) {
      roots.push({ ...directory, id: `expert:${source.id}:tool:${directory.id}`, source: 'expert' })
    }
  }
  const tools = (await Promise.all(roots.map(root => scan(root, config)))).flat()
  return { roots, tools: tools.map(tool => ({ ...tool, enabled: tool.source === 'project' || tool.source === 'expert' || !config.disabledTools?.includes(tool.id) })) }
}

/** Pin resources for the process lifetime. Scoped definitions retain their frozen directory. */
export async function withToolPackageDirectory<T>(definition: CustomToolDefinition, operation: (directory: string) => Promise<T>): Promise<T> {
  const directory = await serialize(async () => {
    let current = definition.directory
    // Global IDs follow configured packages; project, expert and standalone definitions use their frozen directory.
    const agentId = /^subagent:([^:]+):tool:/.exec(definition.id)?.[1]
    if (agentId) {
      return withSubagentPackage(agentId, async agent => {
        const tool = (await readSubagentTools(agent)).find(tool => tool.id === definition.id && tool.enabled !== false)
        if (!tool?.definition?.directory) throw new Error(`Tool package is unavailable: ${definition.id}`)
        const directory = await realpath(tool.definition.directory)
        activeDirectories.set(directory, (activeDirectories.get(directory) ?? 0) + 1)
        return directory
      })
    } else if (definition.id.includes(':') && !definition.id.startsWith('project:')
      && !/^expert:[A-Za-z0-9_-]{1,100}:tool:[A-Za-z0-9_-]{1,64}:[A-Za-z0-9_-]{1,100}$/.test(definition.id)) {
      current = (await readToolSnapshot()).tools.find(tool => tool.id === definition.id && tool.enabled !== false)?.definition?.directory
    }
    if (!current) throw new Error(`Tool package is unavailable: ${definition.id}`)
    current = await realpath(current)
    activeDirectories.set(current, (activeDirectories.get(current) ?? 0) + 1)
    return current
  })
  try { return await operation(directory) }
  finally {
    const count = activeDirectories.get(directory)! - 1
    if (count) activeDirectories.set(directory, count)
    else activeDirectories.delete(directory)
  }
}

export function assertToolDirectoryTreeIdle(directory: string): void {
  for (const active of activeDirectories.keys()) {
    const path = relative(directory, active)
    if (!path || path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)) throw new Error('Agent tools are running; try again after they finish.')
  }
}

function assertDirectoryIdle(directory: string): void {
  if (activeDirectories.has(directory)) throw new Error('This tool directory is in use. Wait for its running tool calls to finish before renaming or deleting it.')
}

async function editableToolRoot(snapshot: ToolSnapshot, rootId: string | undefined): Promise<ToolRoot> {
  const root = snapshot.roots.find(root => root.id === rootId)
  if (!root || (root.source !== 'user' && root.source !== 'external')) throw new Error('Only user and added tool directories can be modified.')
  if (root.error) throw new ToolLoadFailure(root.error)
  await assertUserResourceDirectory(root.path)
  return root
}

async function verifyToolDestination(root: ToolRoot, destination: string): Promise<void> {
  const path = root.source === 'user' ? getToolsDir()
    : (await settings()).externalDirectories.find(directory => directory.id === root.id)?.path
  if (!path || !samePath(await realpath(path), destination)) throw new Error('Tool directory changed during preparation. Select it again before saving.')
  await assertUserResourceDirectory(path)
}

function sameToolDefinition(current: CustomToolDefinition | undefined, expected: CustomToolDefinition | undefined): boolean {
  if (!current || !expected) return current === expected
  return Boolean(current.directory && expected.directory && samePath(current.directory, expected.directory))
    && isDeepStrictEqual({ ...current, directory: undefined }, { ...expected, directory: undefined })
}

export async function saveToolPackage(input: CustomToolSave): Promise<void> {
  return mutate(async config => {
    const catalog = await readToolSnapshot()
    const existing = input.originalId === undefined ? undefined : catalog.tools.find(tool => tool.id === input.originalId)
    if (input.originalId !== undefined && (!existing || !existing.definition)) throw new Error('Only valid tools can be edited here.')
    if (existing && input.rootId !== undefined && input.rootId !== existing.rootId) throw new Error('Editing cannot move a tool to another source.')
    const targetRoot = await editableToolRoot(catalog, existing?.rootId ?? input.rootId)
    const root = await realpath(targetRoot.path)
    const expected = input.expected
    if (!expected || typeof expected.rootPath !== 'string' || !isAbsolute(expected.rootPath)
      || !samePath(root, expected.rootPath)
      || (existing ? !sameToolDefinition(existing.definition, expected.definition)
        : expected.definition !== undefined)) {
      throw new Error('This tool or its source changed since editing began. Reopen the editor before saving.')
    }
    if (existing) await assertUserResourceDirectory(existing.directory)
    const definition = validateCustomTool({ ...input, id: input.name, directory: undefined })
    const name = definition.name
    if (catalog.tools.some(tool => tool.rootId === targetRoot.id && tool.id !== existing?.id && tool.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`Tool name already exists in this source: ${name}`)
    }
    const document = serializeToolManifest(definition)
    if (Buffer.byteLength(`${JSON.stringify(document, null, 2)}\n`, 'utf8') > maxManifestBytes) throw new Error('TOOL.json exceeds 128 KiB.')
    const originalEntry = existing ? join(root, basename(existing.directory)) : undefined
    const directory = existing && existing.name === name ? originalEntry! : join(root, name)
    await assertUserResourceDirectory(directory)
    if (!existing && await exists(directory)) throw new Error(`Tool directory already exists: ${definition.name}`)
    let saveExisting: (() => Promise<void>) | undefined
    if (existing) {
      // Compare the opening definition with the same file read that supplies the
      // CAS revision. A catalog read alone cannot protect the eventual replace.
      const originalDirectory = await realpath(originalEntry!)
      const originalInfo = await lstat(originalEntry!)
      const original = await readPackageFile(originalEntry!, manifestName)
      const current = { ...parseToolManifest(JSON.parse(original.content ?? '')), id: existing.id, directory: originalDirectory }
      if (!sameToolDefinition(current, expected.definition)) throw new Error('This tool changed since editing began. Reopen the editor before saving.')
      const destination = directory === originalEntry || originalInfo.isSymbolicLink()
        ? originalDirectory : join(dirname(originalDirectory), basename(directory))
      const manifestRelativePath = relative(originalDirectory, original.resolvedPath)
      const manifestMoves = !originalInfo.isSymbolicLink() && directory !== originalEntry
        && manifestRelativePath !== '..' && !manifestRelativePath.startsWith(`..${sep}`) && !isAbsolute(manifestRelativePath)
      const resolvedPath = manifestMoves ? join(destination, manifestRelativePath) : original.resolvedPath
      saveExisting = async () => {
        await verifyToolDestination(targetRoot, root)
        if (!samePath(await realpath(directory), destination)) throw new Error('This tool directory changed before saving.')
        await savePackageFile(directory, manifestName, { content: `${JSON.stringify(document, null, 2)}\n`, revision: original.revision!, resolvedPath })
      }
    }
    if (existing && directory !== originalEntry) {
      assertDirectoryIdle(existing.definition!.directory!)
      await renamePackageDirectory(originalEntry!, directory, saveExisting!)
    } else if (existing) await saveExisting!()
    else {
      if ((await readdir(root)).length >= maxSourceEntries) throw new Error(`Tool source cannot exceed ${maxSourceEntries} entries.`)
      const stage = join(root, `.new-${randomUUID()}`)
      const previous = structuredClone(config)
      let settingsSaved = false
      try {
        await mkdir(stage)
        await writeAtomic(join(stage, manifestName), document)
        await verifyToolDestination(targetRoot, root)
        const currentIds = catalog.tools.filter(tool => tool.rootId === targetRoot.id).map(tool => tool.id)
        config.order = [...config.order.filter(id => !id.startsWith(`${targetRoot.id}:`)), ...currentIds, `${targetRoot.id}:${name}`]
        // Commit the index before exposing the package. An orphan index entry
        // cannot make a half-created tool available to a concurrent reader.
        await saveSettings(config)
        settingsSaved = true
        await verifyToolDestination(targetRoot, root)
        if (await exists(directory)) throw new Error(`Tool directory already exists: ${definition.name}`)
        await rename(stage, directory)
      } catch (reason) {
        if (settingsSaved) await saveSettings(previous)
        throw reason
      } finally { await rm(stage, { recursive: true, force: true }) }
    }
  })
}

export async function deleteToolPackage(id: string, expected: Pick<ToolPackage, 'directory' | 'definition'> & { rootPath: string }): Promise<void> {
  return mutate(async config => {
    const tool = (await readToolSnapshot()).tools.find(tool => tool.id === id)
    if (!tool || (tool.source !== 'user' && tool.source !== 'external')) throw new Error('Only user and added-directory tools can be deleted here.')
    const parent = await realpath(dirname(tool.directory))
    if (!expected || typeof expected.directory !== 'string' || !samePath(tool.directory, expected.directory)
      || typeof expected.rootPath !== 'string' || !isAbsolute(expected.rootPath) || !samePath(parent, expected.rootPath)
      || !sameToolDefinition(tool.definition, expected.definition)) throw new Error('This tool changed before deletion. Select it again before deleting.')
    const entry = join(parent, basename(tool.directory))
    await assertUserResourceDirectory(entry)
    const directory = await realpath(entry).catch(reason => {
      if ((reason as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw reason
    })
    if (directory) assertDirectoryIdle(directory)
    await shell.trashItem(entry)
    config.order = config.order.filter(candidate => candidate !== id)
    await saveSettings(config)
  })
}

export async function moveToolPackage(id: string, direction: -1 | 1): Promise<void> {
  return mutate(async config => {
    if (direction !== -1 && direction !== 1) throw new Error('Invalid move direction.')
    const snapshot = await readToolSnapshot()
    const tool = snapshot.tools.find(tool => tool.id === id)
    if (!tool) throw new Error('Tool not found.')
    const ids = snapshot.tools.filter(item => item.rootId === tool.rootId).map(item => item.id)
    const index = ids.indexOf(id), target = index + direction
    if (target < 0 || target >= ids.length) return
    ;[ids[index], ids[target]] = [ids[target], ids[index]]
    config.order = [...config.order.filter(item => !ids.includes(item)), ...ids]
    await saveSettings(config)
  })
}

export async function validateRestoredTools(root: string): Promise<void> {
  normalizeToolSettings(JSON.parse(await readFile(join(root, 'config', customToolsConfigFileName), 'utf8')), true)
  const directory = join(root, 'tools')
  if (!await exists(directory)) return
  if (!(await lstat(directory)).isDirectory()) throw new Error('Restored tools must be a directory.')
  // Broken individual packages remain visible as unavailable; they must not prevent data recovery.
}

export function addExternalToolDirectory(path: string): Promise<void> {
  return mutate(async config => {
    if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('Tool directory must be an absolute path.')
    const canonical = await realpath(path)
    await assertUserResourceDirectory(path)
    if (!(await lstat(canonical)).isDirectory()) throw new Error('Tool source is not a directory.')
    const reserved = [getToolsDir(), ...config.externalDirectories.map(d => d.path)]
    for (const candidate of reserved) {
      if (resolve(candidate) === resolve(path) || await realpath(candidate).catch(() => undefined) === canonical) throw new Error('Tool directory is already managed.')
    }
    config.externalDirectories.push({ id: newResourceDirectoryId(config.externalDirectories), name: basename(path), path: resolve(path) })
    await saveSettings(config)
  })
}

export function updateExternalToolDirectory(id: string, update: import('@shared/resourceIdentity').ResourceDirectoryUpdate): Promise<void> {
  return mutate(async config => {
    const directory = config.externalDirectories.find(d => d.id === id)
    if (!directory) throw new Error('Tool directory was not found.')
    Object.assign(directory, normalizeResourceDirectory({ ...directory, ...update }))
    config.order = renameResourceDirectoryEntries(config.order.map(id => ({ id })), id, directory.id).map(entry => entry.id)
    config.disabledTools = renameResourceDirectoryEntries((config.disabledTools ?? []).map(id => ({ id })), id, directory.id).map(entry => entry.id)
    await saveSettings(config)
  })
}

export function removeExternalToolDirectory(id: string): Promise<void> {
  return mutate(async config => {
    if (!config.externalDirectories.some(d => d.id === id)) throw new Error('Tool directory was not found.')
    // Keep saved capability references and ordering: unlinking never deletes packages.
    config.externalDirectories = config.externalDirectories.filter(d => d.id !== id)
    await saveSettings(config)
  })
}

export function moveExternalToolDirectory(id: string, direction: -1 | 1): Promise<void> {
  return mutate(async config => {
    if (direction !== -1 && direction !== 1) throw new Error('Invalid move direction.')
    const index = config.externalDirectories.findIndex(d => d.id === id)
    if (index < 0) throw new Error('Tool directory was not found.')
    const target = index + direction
    if (target < 0 || target >= config.externalDirectories.length) return
    ;[config.externalDirectories[index], config.externalDirectories[target]] = [config.externalDirectories[target], config.externalDirectories[index]]
    await saveSettings(config)
  })
}

async function findToolPackage(id: string, toolDirectories: readonly ResourceDirectory[]) {
  const tool = (await readToolSnapshot(toolDirectories)).tools.find(t => t.id === id)
  if (!tool) throw new Error('Tool package was not found.')
  return tool
}

export function listToolFiles(id: string, relativePath?: string, toolDirectories: readonly ResourceDirectory[] = []) {
  return serialize(async () => listPackageFiles((await findToolPackage(id, toolDirectories)).directory, relativePath))
}

export function readToolFile(id: string, relativePath: string, toolDirectories: readonly ResourceDirectory[] = []) {
  return serialize(async () => {
    const tool = await findToolPackage(id, toolDirectories)
    return readPackageFile(tool.directory, relativePath)
  })
}

export function createToolFile(id: string, relativePath: string, expectedDirectory: string, toolDirectories: readonly ResourceDirectory[] = []) {
  return serialize(async () => {
    const tool = await findToolPackage(id, toolDirectories)
    const directory = await realpath(tool.directory)
    if (typeof expectedDirectory !== 'string' || !isAbsolute(expectedDirectory) || !samePath(directory, expectedDirectory)) {
      throw new Error('This tool changed before file creation. Select it again before creating the file.')
    }
    return { ...await createPackageFile(directory, relativePath), editable: true }
  })
}

export function toolFileExists(id: string, relativePath: string, toolDirectories: readonly ResourceDirectory[] = []) {
  return serialize(async () => packageFileExists((await findToolPackage(id, toolDirectories)).directory, relativePath))
}

/** Match declared manifests by their real file, retaining the declaring source across links. */
export async function validateToolManifestFileEdit(sourceDirectory: string, resolvedPath: string, content: string, source: ToolRoot['source']): Promise<void> {
  const entries = await readdir(sourceDirectory, { withFileTypes: true }).catch(reason => {
    if (['ENOENT', 'ENOTDIR'].includes((reason as NodeJS.ErrnoException).code ?? '')) return []
    throw reason
  })
  const matches = (await Promise.all(entries.filter(entry => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink())).map(async entry => {
    const directory = join(sourceDirectory, entry.name)
    const manifest = await realpath(join(directory, manifestName)).catch(() => undefined)
    return manifest && samePath(manifest, resolvedPath) ? directory : undefined
  }))).filter((directory): directory is string => directory !== undefined)
  if (!matches.length) return
  if (matches.length > 1) throw new Error('This manifest is shared by multiple tool packages; remove the duplicate declaration before editing it.')
  if (typeof content !== 'string' || Buffer.byteLength(content) > maxManifestBytes) throw new Error('TOOL.json exceeds 128 KiB.')
  const definition = parseToolManifest(JSON.parse(content))
  const directory = matches[0]
  const root: ToolRoot = { id: 'package', name: 'tools', path: sourceDirectory, source }
  const tools = await scan(root, { version: 0, order: [], externalDirectories: [] })
  if (root.error) throw new ToolLoadFailure(root.error)
  const current = tools.find(tool => samePath(tool.directory, directory))
  if (current?.definition && definition.name !== current.name) throw new Error('Edit the tool name in its settings to rename the package directory.')
  if (tools.some(tool => !samePath(tool.directory, directory) && (tool.definition || tool.error?.code === 'duplicate_name')
    && tool.name.toLowerCase() === definition.name.toLowerCase())) throw new Error(`Tool name already exists in this source: ${definition.name}`)
}

export function saveToolFile(id: string, relativePath: string, update: import('@shared/packageFiles').PackageFileUpdate, toolDirectories: readonly ResourceDirectory[] = []) {
  return serialize(async () => {
    const tool = await findToolPackage(id, toolDirectories)
    validatePackageFileUpdate(update)
    const current = await readPackageFile(tool.directory, relativePath)
    await validateToolManifestFileEdit(dirname(tool.directory), current.resolvedPath, update.content, tool.source)
    return { ...await savePackageFile(tool.directory, relativePath, update), editable: true }
  })
}
