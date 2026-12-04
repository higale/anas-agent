import { normalizeResourceDirectories } from './resourceIdentity'
import type { CustomToolDefinition } from './customTools'
import type { ExpertToolSource } from './expert'
import { parseGlobalResourceSources, serializeGlobalResourceSources, type GlobalResourceSource } from './resourceTree'
import { resourceSourceMode, validateSourceModes, type ResourceSourceSelection } from './resourceSelection'

export interface ToolSelection extends ResourceSourceSelection {
  mode?: 'all' | 'custom' | 'off'
  project: boolean
  entries: string[]
}

export interface ResolvedToolSelection extends ToolSelection { project: false }

export interface ToolLoadError {
  code: 'manifest_not_found' | 'path_not_found' | 'permission_denied' | 'not_directory' | 'not_file'
    | 'manifest_too_large' | 'invalid_json' | 'invalid_definition' | 'duplicate_name'
    | 'invalid_source_path' | 'too_many_entries' | 'read_failed'
  path: string
  detail?: string
}

export interface ToolRoot {
  id: string
  entries?: import('./resourceTree').ResourceEntry[]
  packageOwned?: boolean
  name: string
  path: string
  /** Current physical source directory, for edits opened from this catalog. */
  resolvedPath?: string
  source: 'system' | 'user' | 'external' | 'project' | 'subagent' | 'expert'
  error?: ToolLoadError
}

export interface ToolPackage {
  packageOwned?: boolean
  enabled?: boolean
  id: string
  name: string
  description: string
  rootId: string
  rootName: string
  source: ToolRoot['source']
  directory: string
  definition?: CustomToolDefinition
  error?: ToolLoadError
  shadowedBy?: string
}

export interface ToolSnapshot { roots: ToolRoot[]; tools: ToolPackage[] }
export interface ToolCatalogInput {
  projectId?: string
  toolDirectories?: readonly import('@shared/resourceIdentity').ResourceDirectory[]
  expertSources?: ExpertToolSource[]
}
export interface ToolImportError {
  code: 'invalid_directory' | 'invalid_tool' | 'already_exists' | 'duplicate_name' | 'too_large' | 'too_many_tools' | 'failed'
  name?: string
  detail?: string
  issue?: ToolLoadError
}
export interface ToolDirectory { id: string; name: string; path: string }
export interface ToolSettings {
  version: 1
  order: string[]
  disabledTools?: string[]
  externalDirectories: ToolDirectory[]
  sources: GlobalResourceSource[]
}

export function validateToolSelection(value: unknown): ToolSelection {
  const v = value as ToolSelection | undefined
  if (!v || typeof v.project !== 'boolean' || !Array.isArray(v.entries)
    || v.entries.some(id => typeof id !== 'string' || !id.trim())) throw new Error('Invalid custom tool selection.')
  if (v.mode !== undefined && !['all', 'custom', 'off'].includes(v.mode)) throw new Error('Invalid custom tool selection mode.')
  return { ...(v.mode !== undefined ? { mode: v.mode } : {}), project: v.project, entries: [...new Set(v.entries)],
    ...(v.sourceModes === undefined ? {} : { sourceModes: validateSourceModes(v.sourceModes) }) }
}

export function normalizeToolSettings(value: unknown, stored = false): ToolSettings {
  void stored
  const v = value as { version?: unknown; order?: unknown; sources?: unknown; disabled_tools?: unknown } | undefined
  if (!v || v.version !== 1) throw new Error('Unsupported tool settings version.')
  if (!Array.isArray(v.order) || v.order.length > 10000 || v.order.some(x => typeof x !== 'string' || !x)) throw new Error('Invalid tool settings.')
  const disabledTools = v.disabled_tools ?? []
  if (!Array.isArray(disabledTools) || disabledTools.some(id => typeof id !== 'string' || !id)) throw new Error('Invalid disabled tools.')
  const sources = parseGlobalResourceSources(v.sources)
  const externalDirectories = sources.filter(source => source.kind === 'external').map(source => ({ id: source.key, name: source.name, path: source.path }))
  return { version: 1, disabledTools: [...new Set(disabledTools)], order: [...new Set(v.order)] as string[], externalDirectories, sources }
}

export function serializeToolSettings(value: ToolSettings) {
  const directories = normalizeResourceDirectories(value.externalDirectories)
  const sources = [...value.sources.filter(source => source.kind !== 'external'), ...directories.map(directory => ({
    key: directory.id, kind: 'external' as const, name: directory.name, path: directory.path,
    entries: value.sources.find(source => source.key === directory.id)?.entries ?? []
  }))]
  return { version: value.version, order: value.order, sources: serializeGlobalResourceSources(sources), disabled_tools: value.disabledTools ?? [] }
}

export function setAllCustomTools(selection: ToolSelection, checked: boolean): ToolSelection {
  return { ...selection, mode: checked ? 'all' : 'off' }
}

/** Catalog order is source precedence, then the source's user-defined order. */
export function resolveToolSelection(selection: ToolSelection, tools: readonly ToolPackage[], subagent = false, unique = true, expertPackage = false): ResolvedToolSelection {
  const names = new Set<string>()
  const entries = tools.filter(tool => {
    const owned = subagent && tool.source === 'subagent' || expertPackage && tool.source === 'expert' && tool.packageOwned
    const sourceMode = resourceSourceMode(selection, tool.rootId, Boolean(owned))
    const sourceSelected = sourceMode === 'all' || sourceMode === 'custom' && selection.entries.includes(tool.id)
    const enabled = tool.enabled !== false && !tool.error && tool.definition
      && (owned ? sourceSelected
        : selection.mode !== 'off' && (selection.mode === 'all' || (subagent && tool.source === 'project' ? selection.project
          : sourceSelected)))
    if (!enabled || (unique && names.has(tool.name.toLowerCase()))) return false
    names.add(tool.name.toLowerCase())
    return true
  }).map(tool => tool.id)
  return { mode: 'custom', project: false, entries }
}

export function withToolShadows(tools: readonly ToolPackage[], selected: readonly string[]): ToolPackage[] {
  const winners = new Map<string, string>()
  return tools.map(tool => {
    const { shadowedBy: _shadow, ...item } = tool
    if (tool.enabled === false || !tool.definition || tool.error || !selected.includes(tool.id)) return item
    const name = tool.name.toLowerCase()
    const winner = winners.get(name)
    if (!winner) winners.set(name, tool.rootName)
    return { ...item, ...(winner ? { shadowedBy: winner } : {}) }
  })
}
