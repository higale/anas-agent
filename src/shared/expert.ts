import { expertExternalReferences, type ExpertExternalReference, type ExpertExternalSource } from './expertResources'
import { defaultCapabilities, parseCapabilities, serializeCapabilities, validateCapabilities, mcpServerSelection, type AgentCapabilities, type RunConfiguration } from './agentCapabilities'
import { builtinToolCatalog } from './toolRegistry'
import { isResourceId, requireResourceName, normalizeResourceDirectories } from './resourceIdentity'
import { requireResourceEntryPath, requireResourceKey } from './resourceTree'
import { iconChoiceFromRaw, iconChoiceToRaw, requireIconChoice } from './iconChoice'
import type { IconChoice } from './iconAppearance'
import { validateExpertMcpServers, serializeExpertMcpServers, type ExpertMcpServer } from './expertMcp'

export interface Expert { loadErrors?: import('./packageErrors').PackageLoadIssue[]; key?: string; directory?: string; id: string; name: string; iconChoice?: IconChoice; description: string; additionalPrompt?: string; enabled: boolean; defaultLoadMode?: ExpertLoadMode; mcpServers?: ExpertMcpServer[]; skillDirectories?: import('@shared/resourceIdentity').ResourceDirectory[]; toolDirectories?: import('@shared/resourceIdentity').ResourceDirectory[]; packageSkillSource?: import('@shared/resourceIdentity').ResourceDirectory; packageToolSource?: import('@shared/resourceIdentity').ResourceDirectory; externalReferences?: ExpertExternalReference[]; capabilities: AgentCapabilities }
export type ExpertSave = Omit<Expert, 'directory' | 'loadErrors'>
export interface ExpertSkillSource { frozen?: boolean; id: string; directories: import('@shared/resourceIdentity').ResourceDirectory[]; packageSource?: import('@shared/resourceIdentity').ResourceDirectory }
export interface ExpertToolSource { id: string; directories: import('@shared/resourceIdentity').ResourceDirectory[]; packageSource?: import('@shared/resourceIdentity').ResourceDirectory }
export type ExpertLoadMode = 'always' | 'retain' | 'release'
export const expertDefaultLoadModes = ['always', 'retain', 'release'] as const
export const expertLoadModes = [...expertDefaultLoadModes, 'off'] as const
export interface ExpertSelection { mode: 'all' | 'custom' | 'off'; ids: string[]; lifecycles?: Record<string, ExpertLoadMode> }
export interface ExpertSnapshot extends Omit<Expert, 'capabilities' | 'enabled' | 'defaultLoadMode' | 'directory' | 'skillDirectories' | 'toolDirectories' | 'iconChoice' | 'mcpServers' | 'externalReferences'> { loadMode?: ExpertLoadMode; externalSources?: ExpertExternalSource[]; configuration: RunConfiguration }
export function expertLoadMode(selection: ExpertSelection | undefined, key: string, defaultMode: ExpertLoadMode = 'release'): ExpertLoadMode | 'off' {
  if (!selection || selection.mode === 'all') return defaultMode
  return expertSelected(selection, key) ? selection.lifecycles?.[key] ?? 'release' : 'off'
}
export function requireExpertLoadMode(value: unknown): ExpertLoadMode {
  if (value !== 'always' && value !== 'retain' && value !== 'release') throw new Error('Invalid expert loading mode.')
  return value
}

export const maxExpertPromptLength = 1024 * 1024
export function expertAdditionalPrompt(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length > maxExpertPromptLength || value.includes('\0')) throw new Error('Invalid Expert additional prompt.')
  return value
}

/** Discovery may add child registrations while an editor is open; only editable values form its conflict baseline. */
export function expertEditDefinition(expert: Expert | undefined): string | undefined {
  if (!expert) return undefined
  const directories = (items: Expert['skillDirectories']) => (items ?? []).map(({ id, name, path }) => ({ id, name, path }))
  return JSON.stringify([expert.key, expert.id, expert.directory, expert.name, expert.iconChoice, expert.description, expert.additionalPrompt ?? '', expert.enabled, expert.defaultLoadMode ?? 'release',
    directories(expert.skillDirectories), directories(expert.toolDirectories), expert.externalReferences ?? [], expert.capabilities,
    serializeExpertMcpServers(expert.mcpServers ?? []).map(({ tools: _tools, ...server }) => server)])
}

export function expertSelection(value: unknown): ExpertSelection {
  if (value === undefined) return { mode: 'all', ids: [] }
  const v = value as ExpertSelection
  if (!v || !['all', 'custom', 'off'].includes(v.mode) || !Array.isArray(v.ids) || v.ids.some(id => typeof id !== 'string' || !id.trim())) throw new Error('Invalid expert selection.')
  if (v.lifecycles !== undefined && (!v.lifecycles || typeof v.lifecycles !== 'object' || Array.isArray(v.lifecycles)
    || Object.keys(v.lifecycles).length > 100)) throw new Error('Invalid expert lifecycles.')
  const lifecycles = v.lifecycles === undefined ? undefined : Object.fromEntries(Object.entries(v.lifecycles).map(([key, mode]) => [requireResourceKey(key), requireExpertLoadMode(mode)]))
  return { mode: v.mode, ids: [...new Set(v.ids)], ...(lifecycles === undefined ? {} : { lifecycles }) }
}
export function expertSelected(selection: ExpertSelection | undefined, id: string): boolean {
  const value = expertSelection(selection)
  return value.mode === 'all' || value.mode === 'custom' && value.ids.includes(id)
}
export function validateExpert(value: unknown, stored = false): Expert[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 100) throw new Error('Invalid expert list (maximum 100).')
  const result = value.map((item): Expert => {
    const skillDirectories = item && !stored ? item.skillDirectories : undefined
    const toolDirectories = item && !stored ? item.toolDirectories : undefined
    const icon = item && (stored ? item.icon_choice : item.iconChoice)
    const additionalPrompt = expertAdditionalPrompt(item && (stored ? item.additional_prompt : item.additionalPrompt))
    if (!item || !isResourceId(item.id)
      || typeof item.name !== 'string'
      || typeof item.description !== 'string' || !item.description.trim() || item.description.length > 2000
      || typeof item.enabled !== 'boolean') throw new Error('Invalid expert definition.')
    const capabilities = stored ? parseCapabilities(item.capabilities) : validateCapabilities(item.capabilities)
    if (stored) {
      for (const entry of capabilities.skills.entries) requireResourceEntryPath(entry.id)
      for (const id of capabilities.customTools.entries) requireResourceEntryPath(id)
    }
    return { id: item.id, ...(item.key === undefined ? {} : { key: requireResourceKey(item.key) }),
      ...(icon === undefined ? {} : { iconChoice: stored ? iconChoiceFromRaw(icon) : requireIconChoice(icon) }),
      ...(additionalPrompt === undefined ? {} : { additionalPrompt }),
      ...(item.packageSkillSource ? { packageSkillSource: item.packageSkillSource } : {}), ...(item.packageToolSource ? { packageToolSource: item.packageToolSource } : {}),
      ...(typeof item.directory === 'string' ? { directory: item.directory } : {}), name: requireResourceName(item.name), description: item.description.trim(), enabled: item.enabled,
      ...(item.defaultLoadMode === undefined ? {} : { defaultLoadMode: requireExpertLoadMode(item.defaultLoadMode) }),
      ...(skillDirectories === undefined ? {} : { skillDirectories: normalizeResourceDirectories(skillDirectories) }),
      ...(toolDirectories === undefined ? {} : { toolDirectories: normalizeResourceDirectories(toolDirectories) }),
      ...((stored ? item.mcp_servers : item.mcpServers) === undefined ? {} : { mcpServers: validateExpertMcpServers(stored ? item.mcp_servers : item.mcpServers, stored) }),
      ...((stored ? item.external_references : item.externalReferences) === undefined ? {} : { externalReferences: expertExternalReferences(stored ? item.external_references : item.externalReferences) }),
      capabilities }
  })
  if (new Set(result.map(item => item.id.toLowerCase())).size !== result.length) throw new Error('Expert IDs must be unique.')
  return result
}
export function serializeExpert(value: unknown) {
  return validateExpert(value).map(({ skillDirectories: _skillDirectories, toolDirectories: _toolDirectories, iconChoice, additionalPrompt, mcpServers, externalReferences, ...item }) => ({ ...item,
    ...(additionalPrompt === undefined ? {} : { additional_prompt: additionalPrompt }),
    ...(externalReferences?.length ? { external_references: expertExternalReferences(externalReferences) } : {}),
    ...(mcpServers === undefined ? {} : { mcp_servers: serializeExpertMcpServers(mcpServers) }),
    ...(iconChoice === undefined ? {} : { icon_choice: iconChoiceToRaw(iconChoice) }),
    capabilities: serializeCapabilities(item.capabilities) }))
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
export function effectiveExpertConfiguration(base: RunConfiguration, loaded: readonly string[], discoveries: readonly import('./expertDiscoveries').ExpertResourceDiscovery[] = []): RunConfiguration {
  const result = structuredClone(base)
  const selected = new Set(loaded)
  for (const id of selected) if (!base.expert?.some(item => item.id === id)) throw new Error(`Expert ${id} is not available in this run.`)
  const extras = (base.expert ?? []).filter(item => selected.has(item.id)).flatMap(item => [item.configuration, ...discoveries.filter(found => found.id === item.id).map(found => found.configuration)])
  for (const extra of extras) {
    result.capabilities = unionCapabilities(result.capabilities, extra.capabilities)
    if (extra.expertPluginSources?.length) result.expertPluginSources = [...(result.expertPluginSources ?? []), ...structuredClone(extra.expertPluginSources)]
    if (extra.expertMcpSources?.length) result.expertMcpSources = [...(result.expertMcpSources ?? []), ...structuredClone(extra.expertMcpSources)]
    if (extra.expertSkillSources?.length) {
      const sources = new Map((result.expertSkillSources ?? []).map(source => [source.id, source]))
      for (const source of extra.expertSkillSources) {
        const previous = sources.get(source.id)
        sources.set(source.id, { ...previous, ...source, directories: [...new Map([...(previous?.directories ?? []), ...source.directories].map(item => [item.id, item])).values()] })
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
