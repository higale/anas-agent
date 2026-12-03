/** Host-owned identities. These keys never belong in distributable resource packages. */
export interface ResourceEntry {
  key: string
  relativePath: string
}

export interface ResourceSource {
  key: string
  name: string
  path: string
  entries: ResourceEntry[]
}

export interface GlobalResourceSource extends ResourceSource {
  kind: 'system' | 'user' | 'external'
}

export function parseGlobalResourceSources(value: unknown): GlobalResourceSource[] {
  const sources = parseResourceSources(value)
  const raw = value as Record<string, unknown>[]
  const result = sources.map((source, index): GlobalResourceSource => {
    const kind = raw[index].kind
    if (kind !== 'system' && kind !== 'user' && kind !== 'external') throw new Error('Invalid global resource source.')
    return { ...source, kind }
  })
  for (const kind of ['system', 'user']) if (result.filter(source => source.kind === kind).length > 1) throw new Error(`Duplicate ${kind} resource source.`)
  return result
}

export function serializeGlobalResourceSources(sources: readonly GlobalResourceSource[]) {
  const result = serializeResourceSources(sources).map((source, index) => ({ ...source, kind: sources[index].kind }))
  parseGlobalResourceSources(result)
  return result
}

export interface ResourcePackage {
  key: string
  sourceId: string
  relativePath: string
  skillSources: ResourceSource[]
  toolSources: ResourceSource[]
  settings?: Record<string, unknown>
}

export const resourceKeyPattern = /^[a-f0-9]{12}$/

export function requireResourceKey(value: unknown): string {
  if (typeof value !== 'string' || !resourceKeyPattern.test(value)) throw new Error('Invalid resource registration key.')
  return value
}

/** The entry path is a locator, not an identity. Package moves change the locator only. */
export function requireResourceEntryPath(value: unknown): string {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes('\0')
    || value.startsWith('/') || value.includes(':') || value.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Invalid relative resource location.')
  }
  return value
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid resource registration.')
  return value as Record<string, unknown>
}

function string(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new Error('Invalid resource source.')
  return value
}

function uniqueKeys<T extends { key: string }>(items: T[]): T[] {
  if (new Set(items.map(item => item.key)).size !== items.length) throw new Error('Duplicate resource key in one scope.')
  return items
}

export function parseResourceEntries(value: unknown): ResourceEntry[] {
  if (!Array.isArray(value) || value.length > 10000) throw new Error('Invalid resource registrations.')
  const entries = uniqueKeys(value.map(item => {
    const raw = record(item)
    return { key: requireResourceKey(raw.key), relativePath: requireResourceEntryPath(raw.relative_path) }
  }))
  if (new Set(entries.map(item => item.relativePath)).size !== entries.length) throw new Error('Duplicate resource location in one scope.')
  return entries
}

export function serializeResourceEntries(entries: readonly ResourceEntry[]) {
  const result = entries.map(item => ({ key: item.key, relative_path: item.relativePath }))
  parseResourceEntries(result)
  return result
}

export function parseResourceSources(value: unknown): ResourceSource[] {
  if (!Array.isArray(value) || value.length > 256) throw new Error('Invalid resource sources.')
  return uniqueKeys(value.map(item => {
    const raw = record(item)
    return { key: requireResourceKey(raw.key), name: string(raw.name), path: string(raw.path), entries: parseResourceEntries(raw.entries) }
  }))
}

export function serializeResourceSources(sources: readonly ResourceSource[]) {
  const result = sources.map(source => ({ key: source.key, name: source.name, path: source.path, entries: serializeResourceEntries(source.entries) }))
  parseResourceSources(result)
  return result
}

export function parseResourcePackages(value: unknown): ResourcePackage[] {
  if (!Array.isArray(value) || value.length > 10000) throw new Error('Invalid resource packages.')
  const packages = uniqueKeys(value.map(item => {
    const raw = record(item)
    const sourceId = string(raw.source_id)
    if (sourceId !== 'user' && sourceId !== 'system') requireResourceKey(sourceId)
    return { key: requireResourceKey(raw.key), sourceId, relativePath: requireResourceEntryPath(raw.relative_path),
      skillSources: parseResourceSources(raw.skill_sources), toolSources: parseResourceSources(raw.tool_sources),
      ...(raw.settings === undefined ? {} : { settings: record(raw.settings) }) }
  }))
  if (new Set(packages.map(item => `${item.sourceId}:${item.relativePath}`)).size !== packages.length) throw new Error('Duplicate resource package location.')
  return packages
}

export function serializeResourcePackages(packages: readonly ResourcePackage[]) {
  const result = packages.map(item => ({ key: item.key, source_id: item.sourceId, relative_path: item.relativePath,
    skill_sources: serializeResourceSources(item.skillSources), tool_sources: serializeResourceSources(item.toolSources),
    ...(item.settings === undefined ? {} : { settings: item.settings }) }))
  parseResourcePackages(result)
  return result
}
