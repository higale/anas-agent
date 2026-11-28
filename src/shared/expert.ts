import { defaultCapabilities, parseCapabilities, serializeCapabilities, validateCapabilities, mcpServerSelection, type AgentCapabilities, type RunConfiguration } from './agentCapabilities'
import { builtinToolCatalog } from './toolRegistry'

export interface Expert { directory?: string; id: string; loadId?: string; name: string; description: string; enabled: boolean; skillDirectories?: string[]; toolDirectories?: string[]; capabilities: AgentCapabilities }
export interface ExpertSkillSource { id: string; directories: string[]; packageDirectory?: string }
export interface ExpertToolSource { id: string; directories: string[]; packageDirectory?: string }
export interface ExpertSelection { mode: 'all' | 'custom' | 'off'; ids: string[] }
export interface ExpertSnapshot extends Omit<Expert, 'capabilities' | 'enabled' | 'directory' | 'skillDirectories' | 'toolDirectories'> { configuration: RunConfiguration }

export const expertLoadIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
/** An omitted loading ID defaults to the entry's identity. References always use id. */
export function expertLoadId(item: { id: string; loadId?: string }): string {
  return item.loadId ?? item.id
}

export function expertSelection(value: unknown): ExpertSelection {
  if (value === undefined) return { mode: 'all', ids: [] }
  const v = value as ExpertSelection
  if (!v || !['all', 'custom', 'off'].includes(v.mode) || !Array.isArray(v.ids) || v.ids.some(id => typeof id !== 'string' || !id.trim())) throw new Error('Invalid expert selection.')
  return { mode: v.mode, ids: [...new Set(v.ids)] }
}
export function expertSelected(selection: ExpertSelection | undefined, id: string): boolean {
  const value = expertSelection(selection)
  return value.mode === 'all' || value.mode === 'custom' && value.ids.includes(id)
}
export function validateExpert(value: unknown, stored = false): Expert[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 100) throw new Error('Invalid expert list (maximum 100).')
  const result = value.map((item): Expert => {
    const loadId = item && (stored ? item.load_id : item.loadId)
    const skillDirectories = item && (stored ? item.skill_directories : item.skillDirectories)
    const toolDirectories = item && (stored ? item.tool_directories : item.toolDirectories)
    if (!item || typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(item.id)
      || loadId !== undefined && (typeof loadId !== 'string' || !expertLoadIdPattern.test(loadId))
      || [skillDirectories, toolDirectories].some(directories => directories !== undefined
        && (!Array.isArray(directories) || directories.some(path => typeof path !== 'string' || !path.trim())))
      || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 100
      || typeof item.description !== 'string' || !item.description.trim() || item.description.length > 2000
      || typeof item.enabled !== 'boolean') throw new Error('Invalid expert definition.')
    return { id: item.id, ...(typeof item.directory === 'string' ? { directory: item.directory } : {}), ...(loadId === undefined ? {} : { loadId }), name: item.name.trim(), description: item.description.trim(), enabled: item.enabled,
      ...(skillDirectories === undefined ? {} : { skillDirectories: [...skillDirectories] }),
      ...(toolDirectories === undefined ? {} : { toolDirectories: [...toolDirectories] }),
      capabilities: stored ? parseCapabilities(item.capabilities) : validateCapabilities(item.capabilities) }
  })
  if (new Set(result.map(item => item.id)).size !== result.length || new Set(result.map(item => item.name.toLowerCase())).size !== result.length) throw new Error('Expert IDs and names must be unique.')
  if (new Set(result.map(expertLoadId)).size !== result.length) throw new Error('Expert loading IDs must be unique.')
  return result
}
export function serializeExpert(value: unknown) {
  return validateExpert(value).map(({ loadId, skillDirectories, toolDirectories, ...item }) => ({ ...item, ...(loadId === undefined ? {} : { load_id: loadId }),
    ...(skillDirectories === undefined ? {} : { skill_directories: skillDirectories }),
    ...(toolDirectories === undefined ? {} : { tool_directories: toolDirectories }), capabilities: serializeCapabilities(item.capabilities) }))
}
export function emptyExpertCapabilities(): AgentCapabilities {
  return { ...structuredClone(defaultCapabilities), profile: false, environment: false, workspace: false, memory: false,
    applicationEnvironment: false, backgroundTools: false, planning: false, toolMode: 'selected', tools: [],
    subagents: { mode: 'off', names: [] }, skills: { mode: 'off', project: false, entries: [] },
    pluginMode: 'off', pluginGroupMode: 'off', plugins: [], pluginTools: [], pluginPrompts: [],
    customTools: { mode: 'off', project: false, entries: [] }, mcp: { mode: 'off', defaultMode: 'selected', servers: [] } }
}

/** Inputs are resolved against the same resource catalog before they are frozen. */
export function unionCapabilities(a: AgentCapabilities, b: AgentCapabilities): AgentCapabilities {
  const union = (x: string[], y: string[]) => [...new Set([...x, ...y])]
  const tools = union([...builtinToolCatalog.map(tool => tool.id), ...a.tools], b.tools)
    .filter(id => [a, b].some(c => c.toolMode === 'all' || (c.toolMode === 'selected' ? c.tools.includes(id) : !c.tools.includes(id))))
  const servers = union(a.mcp.servers.map(s => s.id), b.mcp.servers.map(s => s.id)).map(id => {
    const x = mcpServerSelection(a.mcp, id), y = mcpServerSelection(b.mcp, id)
    return { id, mode: x.mode === 'all' || y.mode === 'all' ? 'all' as const : 'selected' as const,
      tools: union(x.mode === 'off' ? [] : x.tools, y.mode === 'off' ? [] : y.tools) }
  })
  const allMcp = [a, b].some(c => c.mcp.mode === 'all' || c.mcp.mode !== 'off' && c.mcp.defaultMode === 'all')
  const skills = new Map(a.skills.entries.map(s => [s.id, { ...s }]))
  for (const s of b.skills.entries) {
    const previous = skills.get(s.id)
    // Resolved catalogs include disabled entries. Newly activated model skills
    // must follow the baseline and earlier experts, even when the ID is known.
    if (s.model && !previous?.model) skills.delete(s.id)
    skills.set(s.id, { id: s.id, model: Boolean(previous?.model || s.model), shortcut: Boolean(previous?.shortcut || s.shortcut) })
  }
  return { ...a, profile: a.profile || b.profile, environment: a.environment || b.environment, workspace: a.workspace || b.workspace,
    memory: a.memory || b.memory, applicationEnvironment: a.applicationEnvironment || b.applicationEnvironment,
    backgroundTools: a.backgroundTools || b.backgroundTools, planning: a.planning || b.planning,
    toolMode: 'selected', tools, subagents: { mode: 'custom', names: union(a.subagents.names, b.subagents.names) },
    skills: { mode: 'custom', project: false, entries: [...skills.values()] }, pluginMode: 'custom', pluginGroupMode: 'custom', plugins: [],
    pluginTools: union(a.pluginTools, b.pluginTools), pluginPrompts: union(a.pluginPrompts, b.pluginPrompts),
    customTools: { project: false, entries: union(a.customTools.entries, b.customTools.entries) },
    mcp: { defaultMode: allMcp ? 'all' : 'selected', servers } }
}
export function effectiveExpertConfiguration(base: RunConfiguration, loaded: readonly string[]): RunConfiguration {
  const result = structuredClone(base)
  const selected = new Set(loaded)
  for (const id of selected) if (!base.expert?.some(item => item.id === id)) throw new Error(`Expert ${id} is not available in this run.`)
  for (const { configuration: extra } of base.expert?.filter(item => selected.has(item.id)) ?? []) {
    result.capabilities = unionCapabilities(result.capabilities, extra.capabilities)
    if (extra.expertSkillSources?.length) {
      const sources = new Map((result.expertSkillSources ?? []).map(source => [source.id, source]))
      for (const source of extra.expertSkillSources) {
        const previous = sources.get(source.id)
        sources.set(source.id, { ...source, directories: [...new Set([...(previous?.directories ?? []), ...source.directories])] })
      }
      result.expertSkillSources = [...sources.values()]
    }
    // Preserve baseline definitions; additions use frozen catalog order rather than completion order.
    const names = new Set(result.customTools.map(tool => tool.name.toLowerCase()))
    for (const tool of extra.customTools) if (!names.has(tool.name.toLowerCase())) { result.customTools.push(structuredClone(tool)); names.add(tool.name.toLowerCase()) }
    if (result.subagentLimit && extra.subagentLimit) result.subagentLimit = unionCapabilities(result.subagentLimit, extra.subagentLimit)
  }
  if (selected.size) result.capabilities.customTools = { ...result.capabilities.customTools, entries: result.customTools.map(tool => tool.id) }
  return result
}
