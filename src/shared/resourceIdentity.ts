import { requireResourceKey, parseResourceEntries, serializeResourceEntries, type ResourceEntry, type ResourceSource } from './resourceTree'

/** Public invocation IDs belong to definitions; host registration keys are separate. */
export function isResourceId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/.test(value)
    && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(value)
}

export function requireResourceId(value: unknown): string {
  if (!isResourceId(value)) throw new Error('Invalid resource ID: use 1–64 letters, numbers, underscores or hyphens, excluding reserved directory names.')
  return value
}

export function requireResourceName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 100 || Array.from(value).some(character => character < ' ' || character.charCodeAt(0) === 127)) throw new Error('Invalid resource display name.')
  return value.trim()
}

export interface ResourceDirectory { id: string; name: string; path: string; entries?: ResourceEntry[] }
export type ResourceDirectoryUpdate = Pick<ResourceDirectory, 'id' | 'name'>

export function normalizeResourceDirectory(value: unknown): ResourceDirectory {
  const raw = value as ResourceDirectory | undefined
  if (!raw || typeof raw.path !== 'string' || !raw.path.trim() || raw.path.includes('\0')) throw new Error('Invalid resource directory path.')
  const id = requireResourceKey(raw.id)
  return { id, name: requireResourceName(raw.name), path: raw.path,
    ...(raw.entries === undefined ? {} : { entries: parseResourceEntries(serializeResourceEntries(raw.entries)) }) }
}

export function normalizeResourceDirectories(value: unknown, stored = false): ResourceDirectory[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 256) throw new Error('Invalid resource directories.')
  if (stored) return readResourceDirectories(value)
  const directories = [...new Map(value.map(normalizeResourceDirectory).map(item => [JSON.stringify(item), item])).values()]
  if (new Set(directories.map(item => item.id.toLowerCase())).size !== directories.length) throw new Error('Duplicate resource directory ID.')
  return directories
}

/** Config reads keep usable current entries without converting unrecognized data. Saves stay strict. */
export function readResourceDirectories(value: unknown): ResourceDirectory[] {
  if (!Array.isArray(value)) return []
  const result: ResourceDirectory[] = []
  for (const item of value.slice(0, 256)) {
    try {
      const directory = normalizeResourceDirectory(item)
      if (!result.some(existing => existing.id.toLowerCase() === directory.id.toLowerCase() || existing.path === directory.path)) result.push(directory)
    } catch { /* Retain unsupported entries on disk; do not load them as references. */ }
  }
  return result
}

export function resourceLocalId(id: string): string { return id.slice(id.lastIndexOf(':') + 1) }

export function mergeResourceDirectories(current: ResourceDirectory[], incoming: ResourceDirectory[]): ResourceDirectory[] {
  return normalizeResourceDirectories([...current, ...incoming.filter(item => !current.some(existing => existing.path === item.path))])
}

export function updateResourceDirectory(current: ResourceDirectory[], path: string, update: ResourceDirectoryUpdate): ResourceDirectory[] {
  if (current.some(item => item.path === path && item.id !== update.id)) throw new Error('Resource registration keys cannot be changed.')
  return normalizeResourceDirectories(current.map(item => item.path === path ? { ...item, ...update } : item))
}

export function sourceFromDirectory(directory: ResourceDirectory): ResourceSource {
  return { key: directory.id, name: directory.name, path: directory.path, entries: directory.entries ?? [] }
}

export function directoryFromSource(source: ResourceSource): ResourceDirectory {
  return { id: source.key, name: source.name, path: source.path, entries: source.entries }
}

/** Return the same draft when discovery adds nothing, so preview registration does not cause refresh loops. */
export function acceptDirectoryDiscovery(directories: ResourceDirectory[], roots: readonly { id: string; path: string; entries?: ResourceEntry[] }[]): ResourceDirectory[] {
  let changed = false
  const result = directories.map(directory => {
    const root = roots.find(root => root.id.endsWith(`:${directory.id}`) && root.path === directory.path)
    if (!root?.entries || JSON.stringify(root.entries) === JSON.stringify(directory.entries)) return directory
    changed = true
    return { ...directory, entries: root.entries }
  })
  return changed ? result : directories
}
