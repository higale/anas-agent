import { mkdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'
import type { ResourceDirectory } from '../shared/resourceIdentity'
import { resourceDirectoryName } from '../main/resourceDirectories'

export function fixtureKey(value: string): string {
  return value === 'general-purpose' ? '111111111111' : createHash('sha256').update(value).digest('hex').slice(0, 12)
}

export function fixturePluginKeys(manifest: import('../shared/plugins').PluginManifest) {
  return { key: fixtureKey(manifest.id), resourceKeys: {
    skill: Object.fromEntries((manifest.skills ?? []).map(item => [item.id, fixtureKey(item.id)])),
    tool: Object.fromEntries(manifest.tools.map(item => [item.id, fixtureKey(item.id)])),
    prompt: Object.fromEntries((manifest.prompts ?? []).map(item => [item.id, fixtureKey(item.id)]))
  } }
}

/** Install expert fixtures through the same host registry used by catalog discovery. */
export async function registerExpertFixtures(root: string, snapshot: { experts?: import('../shared/expert').Expert[] }) {
  const { serializeCapabilities } = await import('../shared/agentCapabilities')
  const { serializeExpertPackageSettings } = await import('../shared/expertPackages')
  const { readExpertPackages } = await import('../main/expertPackages')
  const { expertMcpsDocument } = await import('../shared/expertMcp')
  const experts = snapshot.experts ?? []
  const sources = new Map<string, ResourceDirectory>()
  const packages = []
  for (const expert of experts) {
    const directory = expert.directory ?? join(root, 'experts', expert.id)
    const source = directoryReference(dirname(directory))
    sources.set(source.id, source)
    await writeText(join(directory, 'EXPERT.json'), JSON.stringify({ version: 0, id: expert.id, name: expert.name, description: expert.description, additional_prompt: expert.additionalPrompt, capabilities: serializeCapabilities(expert.capabilities), external_references: expert.externalReferences }))
    if (expert.mcpServers !== undefined) await writeText(join(directory, 'mcps/mcps.json'), JSON.stringify(expertMcpsDocument(expert.mcpServers)))
    packages.push({ key: fixtureKey(expert.id), sourceId: source.id, relativePath: basename(directory),
      skillSources: [], toolSources: [] })
  }
  await writeText(join(root, 'config/experts.json'), JSON.stringify(serializeExpertPackageSettings({ version: 0,
    order: experts.map(expert => fixtureKey(expert.id)), disabled: experts.filter(expert => !expert.enabled).map(expert => fixtureKey(expert.id)),
    default_modes: Object.fromEntries(experts.filter(expert => expert.defaultLoadMode !== undefined).map(expert => [fixtureKey(expert.id), expert.defaultLoadMode!])),
    external_directories: [...sources.values()].filter(source => source.path !== join(root, 'experts')), packages: packages.map(item => ({ ...item,
      sourceId: sources.get(item.sourceId)?.path === join(root, 'experts') ? 'user' : item.sourceId })) })))
  const registered = await readExpertPackages(root)
  snapshot.experts = experts.map(expert => registered.find(item => item.id === expert.id)!)
}

/** Explicit source objects for isolated fixtures, independent of production ID allocation. */
export function directoryReference(path: string): ResourceDirectory {
  return { id: createHash('sha256').update(resolve(path)).digest('hex').slice(0, 12), name: resourceDirectoryName(path, path.endsWith('tools') ? 'tools' : 'skills'), path }
}

async function writeText(path: string, text: string) { await mkdir(dirname(path), { recursive: true }); await writeFile(path, text) }

export async function registeredExpertSource(root: string, id: string, paths: string[], kind: 'skill' | 'tool' = 'skill') {
  const { readExpertSettings, readExpertPackages } = await import('../main/expertPackages')
  const { serializeExpertPackageSettings } = await import('../shared/expertPackages')
  const settings = await readExpertSettings(root)
  const directories = [...new Set(paths)].map(directoryReference)
  const key = directoryReference(join(root, 'experts', id)).id
  settings.packages.push({ key, sourceId: 'user', relativePath: id, skillSources: [], toolSources: [], [kind === 'skill' ? 'skillSources' : 'toolSources']: directories.map(({ id: key, ...directory }) => ({ ...directory, key, entries: [] })) })
  await writeText(join(root, 'experts', id, 'EXPERT.json'), JSON.stringify({ version: 0, id, name: id, description: 'Test expert' }))
  await writeText(join(root, 'config/experts.json'), JSON.stringify(serializeExpertPackageSettings(settings)))
  await readExpertPackages(root)
  const { discoverResourceDirectories } = await import('../main/resourceSourceDiscovery')
  return { id: key, directories: await discoverResourceDirectories(directories, kind) }
}
