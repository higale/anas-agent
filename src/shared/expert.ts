import { defaultCapabilities, parseCapabilities, serializeCapabilities, validateCapabilities, mcpServerSelection, type AgentCapabilities, type RunConfiguration } from './agentCapabilities'
import { builtinToolCatalog } from './toolRegistry'
import { isResourceId, requireResourceName, normalizeResourceDirectories, readResourceDirectories } from './resourceIdentity'
import { requireResourceKey } from './resourceTree'
import { iconChoiceFromRaw, iconChoiceToRaw, requireIconChoice } from './iconChoice'
import type { IconChoice } from './iconAppearance'

export interface Expert { key?: string; directory?: string; id: string; name: string; iconChoice?: IconChoice; description: string; enabled: boolean; skillDirectories?: import('@shared/resourceIdentity').ResourceDirectory[]; toolDirectories?: import('@shared/resourceIdentity').ResourceDirectory[]; packageSkillSource?: import('@shared/resourceIdentity').ResourceDirectory; packageToolSource?: import('@shared/resourceIdentity').ResourceDirectory; capabilities: AgentCapabilities }
export type ExpertSave = Omit<Expert, 'directory'>
export interface ExpertSkillSource { id: string; directories: import('@shared/resourceIdentity').ResourceDirectory[]; packageSource?: import('@shared/resourceIdentity').ResourceDirectory }
export interface ExpertToolSource { id: string; directories: import('@shared/resourceIdentity').ResourceDirectory[]; packageSource?: import('@shared/resourceIdentity').ResourceDirectory }
export interface ExpertSelection { mode: 'all' | 'custom' | 'off'; ids: string[] }
export interface ExpertSnapshot extends Omit<Expert, 'capabilities' | 'enabled' | 'directory' | 'skillDirectories' | 'toolDirectories' | 'iconChoice'> { additionalPrompt?: string; configuration: RunConfiguration }

/** Discovery may add child registrations while an editor is open; only editable values form its conflict baseline. */
export function expertEditDefinition(expert: Expert | undefined): string | undefined {
  if (!expert) return undefined
  const directories = (items: Expert['skillDirectories']) => (items ?? []).map(({ id, name, path }) => ({ id, name, path }))
  return JSON.stringify([expert.key, expert.id, expert.directory, expert.name, expert.iconChoice, expert.description, expert.enabled,
    directories(expert.skillDirectories), directories(expert.toolDirectories), expert.capabilities])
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
    const skillDirectories = item && (stored ? item.skill_directories : item.skillDirectories)
    const toolDirectories = item && (stored ? item.tool_directories : item.toolDirectories)
    const icon = item && (stored ? item.icon_choice : item.iconChoice)
    if (!item || !isResourceId(item.id)
      || typeof item.name !== 'string'
      || typeof item.description !== 'string' || !item.description.trim() || item.description.length > 2000
      || typeof item.enabled !== 'boolean') throw new Error('Invalid expert definition.')
    return { id: item.id, ...(item.key === undefined ? {} : { key: requireResourceKey(item.key) }),
      ...(icon === undefined ? {} : { iconChoice: stored ? iconChoiceFromRaw(icon) : requireIconChoice(icon) }),
      ...(item.packageSkillSource ? { packageSkillSource: item.packageSkillSource } : {}), ...(item.packageToolSource ? { packageToolSource: item.packageToolSource } : {}),
      ...(typeof item.directory === 'string' ? { directory: item.directory } : {}), name: requireResourceName(item.name), description: item.description.trim(), enabled: item.enabled,
      ...(skillDirectories === undefined ? {} : { skillDirectories: (stored ? readResourceDirectories : normalizeResourceDirectories)(skillDirectories) }),
      ...(toolDirectories === undefined ? {} : { toolDirectories: (stored ? readResourceDirectories : normalizeResourceDirectories)(toolDirectories) }),
      capabilities: stored ? parseCapabilities(item.capabilities) : validateCapabilities(item.capabilities) }
  })
  if (new Set(result.map(item => item.id.toLowerCase())).size !== result.length) throw new Error('Expert IDs must be unique.')
  return result
}
export function serializeExpert(value: unknown) {
  return validateExpert(value).map(({ skillDirectories, toolDirectories, iconChoice, ...item }) => ({ ...item,
    ...(iconChoice === undefined ? {} : { icon_choice: iconChoiceToRaw(iconChoice) }),
    ...(skillDirectories === undefined ? {} : { skill_directories: skillDirectories }),
    ...(toolDirectories === undefined ? {} : { tool_directories: toolDirectories }), capabilities: serializeCapabilities(item.capabilities) }))
}
export function emptyExpertCapabilities(): AgentCapabilities {
  return { ...structuredClone(defaultCapabilities), profile: false, environment: false, workspace: false, memory: false,
    applicationEnvironment: false, backgroundTools: false, planning: false, toolMode: 'selected', tools: [],
    subagents: { mode: 'off', ids: [] }, skills: { mode: 'off', project: false, entries: [] },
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
    toolMode: 'selected', tools, subagents: { mode: 'custom', ids: union(a.subagents.ids, b.subagents.ids) },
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
        sources.set(source.id, { ...source, directories: [...new Map([...(previous?.directories ?? []), ...source.directories].map(item => [item.id, item])).values()] })
      }
      result.expertSkillSources = [...sources.values()]
    }
    // Preserve baseline definitions; additions use frozen catalog order rather than completion order.
    const names = new Set(result.customTools.map(tool => tool.name.toLowerCase()))
    for (const tool of extra.customTools) if (!names.has(tool.name.toLowerCase())) { result.customTools.push(structuredClone(tool)); names.add(tool.name.toLowerCase()) }
  }
  if (selected.size) result.capabilities.customTools = { ...result.capabilities.customTools, entries: result.customTools.map(tool => tool.id) }
  return result
}
