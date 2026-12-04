/** Directory policies belong to the selecting owner, not the shared resource. */
export type ResourceSelectionMode = 'all' | 'custom' | 'off'

export interface ResourceSourceSelection {
  sourceModes?: Record<string, ResourceSelectionMode>
}

export function validateSourceModes(value: unknown): ResourceSourceSelection['sourceModes'] {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.entries(value).length > 4096 || Object.entries(value).some(([id, mode]) => !id.trim() || id.length > 512 || !['all', 'custom', 'off'].includes(mode))) {
    throw new Error('Invalid resource source selection.')
  }
  return Object.fromEntries(Object.entries(value))
}

export function resourceSourceMode(selection: ResourceSourceSelection, id: string, packageOwned = false): ResourceSelectionMode {
  return Object.hasOwn(selection.sourceModes ?? {}, id) ? selection.sourceModes![id] : packageOwned ? 'all' : 'custom'
}

export function resourceSourcesMode(selection: ResourceSourceSelection, sources: readonly string[], packageOwned = false): ResourceSelectionMode {
  const modes = sources.map(id => resourceSourceMode(selection, id, packageOwned))
  return modes.length && modes.every(mode => mode === 'all') ? 'all'
    : modes.length && modes.every(mode => mode === 'off') ? 'off' : 'custom'
}

export function resourceInSources(id: string, sources: readonly string[] = []): boolean {
  return sources.some(source => id.startsWith(`${source}:`))
}

/** Source modes preserve custom choices across all/off switches. */
export function setResourceSourceMode<T extends ResourceSourceSelection & { entries: Array<string | { id: string }> }>(
  selection: T, sources: readonly string[], mode: ResourceSelectionMode
): T {
  return { ...selection, sourceModes: { ...selection.sourceModes, ...Object.fromEntries(sources.map(id => [id, mode])) } }
}

export function removeResourceSources<T extends ResourceSourceSelection & { entries: Array<string | { id: string }> }>(selection: T, sources: readonly string[]): T {
  return { ...selection, ...(selection.sourceModes === undefined ? {} : {
    sourceModes: Object.fromEntries(Object.entries(selection.sourceModes).filter(([id]) => !sources.includes(id))) }),
    entries: selection.entries.filter(entry => !resourceInSources(typeof entry === 'string' ? entry : entry.id, sources)) }
}
