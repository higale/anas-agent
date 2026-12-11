import { expertExternalSources, type ExpertExternalSource } from './expertResources'
import { packageLoadIssues, type PackageLoadIssue } from './packageErrors'
import { expertPluginSources } from './expertPlugins'
import { normalizeResourceDirectories, sourceFromDirectory, directoryFromSource, isResourceId, requireResourceName, type ResourceDirectory } from './resourceIdentity'
import type { ExpertSnapshot, ExpertSkillSource } from './expert'
import { validateExpertMcpSources, serializeExpertMcpServers, type ExpertMcpSource } from './expertMcp'
import { pluginCapabilityEnabled } from './pluginCapabilities'
import { isPluginSkillId, validatePluginToolSelection, validatePluginPromptSelection } from './pluginTools'
import { normalizeCompressionPrompt } from './summaryPrompt'
import { requireDataVersion } from './dataVersion'
import { validateSubagentSelection, type SubagentSelection } from './subagentSelection'
import defaults from '../../data/config/capabilities.json'
import projectDefaults from '../../data/config/projects.json'
import type { PluginSummary } from './plugins'
import { requireResourceKey, parseResourceSources, serializeResourceSources } from './resourceTree'
import { pluginResourceRef } from './pluginTools'
import { builtinToolCatalog } from './toolRegistry'
import { parseCustomTools, serializeCustomTool, validateCustomTools, type CustomToolDefinition } from './customTools'
import { validateToolSelection, type ToolSelection, type ResolvedToolSelection } from './toolPackages'
import type { AgentFeatures, SkillSummary, SkillSnapshot } from './types'
import { resourceSourceMode, validateSourceModes, type ResourceSourceSelection } from './resourceSelection'

export interface SkillSelection extends ResourceSourceSelection {
  mode: 'default' | 'custom' | 'off'
  /** Include the current project's skills in custom subagent selections. */
  project: boolean
  entries: Array<{ id: string; shortcut: boolean; model: boolean }>
}

export interface McpServerToolSelection {
  id: string
  mode: 'all' | 'selected' | 'off'
  /** Exact tool subset retained in frozen runs and accepted from earlier definitions. */
  tools: string[]
}

export type CapabilityGroupMode = 'all' | 'custom' | 'off'

export interface McpSelection {
  /** Omitted means the saved per-server policy remains authoritative. */
  mode?: CapabilityGroupMode
  defaultMode: 'all' | 'selected'
  servers: McpServerToolSelection[]
}

export interface AgentCapabilities {
  profile: boolean
  environment: boolean
  workspace: boolean
  /** Include completed global/project preferences and allow background extraction. */
  memory: boolean
  applicationEnvironment: boolean
  backgroundTools: boolean
  subagents: SubagentSelection
  planning: boolean
  toolMode: 'all' | 'selected' | 'except'
  tools: string[]
  skills: SkillSelection
  pluginMode: 'default' | 'custom' | 'off'
  /** Overall override; independent of retained per-plugin settings and defaults. */
  pluginGroupMode?: CapabilityGroupMode
  plugins?: Array<{ id: string; mode: 'all' | 'custom' | 'off' }>
  pluginTools: string[]
  pluginPrompts: string[]
  customTools: ToolSelection
  mcp: McpSelection
}

export interface ResolvedSkillSelection extends SkillSelection {
  mode: 'custom' | 'off'
  project: false
}

export interface ResolvedAgentCapabilities extends AgentCapabilities {
  skills: ResolvedSkillSelection
  customTools: ResolvedToolSelection
}

export interface RunConfiguration {
  expertPluginSources?: import('./expertPlugins').ExpertPluginSource[]
  /** Registered project sources captured with the selected references for this run. */
  projectSkillSources?: ResourceDirectory[]
  expert?: ExpertSnapshot[]
  /** Only explicitly activated expert contributes its frozen skill sources. */
  expertSkillSources?: ExpertSkillSource[]
  expertMcpSources?: ExpertMcpSource[]
  /** Immutable tool definitions selected for this run. */
  customTools: CustomToolDefinition[]
  /** Workflow only; never participates in capability selection or intersection. */
  codingMode: boolean
  compressionPrompt?: string
  capabilities: AgentCapabilities
  /** Root project launch range, retained independently of each child's choices. */
  subagentSelectionLimit?: SubagentSelection
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid capability settings.')
  return value as Record<string, unknown>
}
function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Capability settings must use booleans.')
  return value
}
function strings(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error('Capability tool selection must contain non-empty IDs.')
  }
  return [...new Set(value as string[])]
}

function optionalGroupMode(value: unknown): CapabilityGroupMode | undefined {
  if (value === undefined) return undefined
  if (value !== 'all' && value !== 'custom' && value !== 'off') throw new Error('Invalid capability group mode.')
  return value
}

export function validateCapabilities(value: unknown): AgentCapabilities {
  const raw = object(value)
  const skills = object(raw.skills)
  if ('enabled' in skills) throw new Error('Skill selection must use default, custom, or off mode without an enabled flag.')
  const mcp = object(raw.mcp)
  const mcpMode = optionalGroupMode(mcp.mode)
  const pluginGroupMode = optionalGroupMode(raw.pluginGroupMode)
  if (mcp.defaultMode !== 'all' && mcp.defaultMode !== 'selected') throw new Error('Invalid default MCP tool mode.')
  if (!Array.isArray(mcp.servers)) throw new Error('Invalid MCP server selections.')
  const servers = mcp.servers.map((value): McpServerToolSelection => {
    const entry = object(value)
    if (typeof entry.id !== 'string' || !entry.id.trim()) throw new Error('Invalid MCP server ID.')
    if (entry.mode !== 'all' && entry.mode !== 'selected' && entry.mode !== 'off') throw new Error('Invalid MCP server tool mode.')
    return { id: entry.id, mode: entry.mode, tools: strings(entry.tools) }
  })
  if (new Set(servers.map((entry) => entry.id)).size !== servers.length) throw new Error('Duplicate MCP server ID.')
  const pluginMode = raw.pluginMode === undefined ? 'custom' : raw.pluginMode
  if (!['default', 'custom', 'off'].includes(pluginMode as string)) throw new Error('Invalid plugin selection mode.')
  const plugins = raw.plugins ?? []
  if (!Array.isArray(plugins) || plugins.some(item => !item || typeof item.id !== 'string' || !item.id || !['all', 'custom', 'off'].includes(item.mode))
    || new Set(plugins.map(item => item.id)).size !== plugins.length) throw new Error('Invalid plugin selections.')
  const tools = strings(raw.tools)
  if (tools.some((id) => id.startsWith('mcp:'))) throw new Error('MCP selections must use the per-server MCP policy.')
  if (raw.toolMode !== 'all' && raw.toolMode !== 'selected' && raw.toolMode !== 'except') throw new Error('Invalid capability tool mode.')
  if (skills.mode !== 'default' && skills.mode !== 'custom' && skills.mode !== 'off') throw new Error('Invalid skill selection mode.')
  if (!Array.isArray(skills.entries)) throw new Error('Invalid skill selection entries.')
  const entries = skills.entries.map((value) => {
    const entry = object(value)
    if (typeof entry.id !== 'string' || !entry.id.trim()) throw new Error('Invalid skill ID.')
    return { id: entry.id, shortcut: boolean(entry.shortcut), model: boolean(entry.model) }
  })
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length) throw new Error('Duplicate skill ID.')
  return {
    profile: boolean(raw.profile), environment: boolean(raw.environment), workspace: boolean(raw.workspace), memory: boolean(raw.memory),
    applicationEnvironment: boolean(raw.applicationEnvironment),
    backgroundTools: boolean(raw.backgroundTools),
    subagents: validateSubagentSelection(raw.subagents),
    planning: boolean(raw.planning),
    toolMode: raw.toolMode,
    tools,
    pluginMode: pluginMode as AgentCapabilities['pluginMode'],
    ...(pluginGroupMode === undefined ? {} : { pluginGroupMode }),
    plugins: plugins.map(item => ({ id: requireResourceKey(item.id), mode: item.mode })),
    pluginTools: validatePluginToolSelection(raw.pluginTools),
    pluginPrompts: validatePluginPromptSelection(raw.pluginPrompts),
    customTools: validateToolSelection(raw.customTools),
    mcp: { ...(mcpMode === undefined ? {} : { mode: mcpMode }), defaultMode: mcp.defaultMode, servers },
    skills: { mode: skills.mode, project: boolean(skills.project), entries,
      ...(skills.sourceModes === undefined ? {} : { sourceModes: validateSourceModes(skills.sourceModes) }) }
  }
}

export function parseCapabilities(value: unknown): AgentCapabilities {
  const raw = object(value)
  const mcp = object(raw.mcp)
  const skills = object(raw.skills), tools = object(raw.custom_tools)
  return validateCapabilities({ ...raw, skills: { ...skills, sourceModes: skills.source_modes },
    pluginGroupMode: raw.plugin_group_mode, pluginMode: raw.plugin_mode, pluginTools: raw.plugin_tools, pluginPrompts: raw.plugin_prompts,
    customTools: { ...tools, sourceModes: tools.source_modes }, mcp: { ...mcp, defaultMode: mcp.default_mode }, applicationEnvironment: raw.application_environment, backgroundTools: raw.background_tools, toolMode: raw.tool_mode })
}

export function serializeCapabilities(value: AgentCapabilities) {
  const { applicationEnvironment, backgroundTools, toolMode, customTools, skills, pluginGroupMode, pluginMode, pluginTools, pluginPrompts, mcp, ...rest } = validateCapabilities(value)
  const { sourceModes: skillSources, ...skillSelection } = skills
  const { sourceModes: toolSources, ...toolSelection } = customTools
  return { ...rest, skills: { ...skillSelection, ...(skillSources === undefined ? {} : { source_modes: skillSources }) },
    ...(pluginGroupMode === undefined ? {} : { plugin_group_mode: pluginGroupMode }), plugin_mode: pluginMode, plugin_tools: pluginTools, plugin_prompts: pluginPrompts,
    custom_tools: { ...toolSelection, ...(toolSources === undefined ? {} : { source_modes: toolSources }) },
    mcp: { ...(mcp.mode === undefined ? {} : { mode: mcp.mode }), default_mode: mcp.defaultMode, servers: mcp.servers }, application_environment: applicationEnvironment, background_tools: backgroundTools, tool_mode: toolMode }
}

/** Shared initial capabilities; saved custom selections are never replaced by these defaults. */
export const defaultCapabilities = parseCapabilities(defaults)
requireDataVersion(projectDefaults, 0, 'project defaults')
export const defaultProjectSettings = { codingMode: projectDefaults.coding_mode, prompt: projectDefaults.prompt }

/** With no explicit group mode, reflect a uniform default without rewriting saved policies. */
export function pluginGroupMode(value: AgentCapabilities): CapabilityGroupMode {
  return value.pluginGroupMode ?? (value.pluginMode === 'off' ? 'off' : value.pluginMode === 'default' && !value.plugins?.length ? 'all' : 'custom')
}

export function pluginSelectionMode(value: AgentCapabilities, id: string): 'all' | 'custom' | 'off' {
  if (value.pluginGroupMode === 'all' || value.pluginGroupMode === 'off') return value.pluginGroupMode
  // An explicit Custom group restores per-plugin policies; the original Off
  // remains authoritative only while no group mode has been chosen.
  if (value.pluginGroupMode === undefined && value.pluginMode === 'off') return 'off'
  const configured = value.plugins?.find(item => item.id === id)
  if (configured) return configured.mode
  if (value.pluginMode === 'default') return 'all'
  const hasSelection = value.pluginTools.some(key => key.startsWith(`plugin:${id}:`))
    || value.pluginPrompts.some(key => key.startsWith(`plugin:${id}:`))
    || value.skills.entries.some(entry => isPluginSkillId(entry.id) && entry.id.startsWith(`plugin:${id}:skill:`))
  return hasSelection ? 'custom' : 'off'
}

/** Editable definitions use whole-resource choices; immutable run snapshots keep their original detail. */
export function normalizeCapabilityChoices(value: AgentCapabilities): AgentCapabilities {
  const pluginIds = new Set([
    ...(value.plugins ?? []).map(plugin => plugin.id),
    ...value.pluginTools.map(id => id.split(':')[1]), ...value.pluginPrompts.map(id => id.split(':')[1]),
    ...value.skills.entries.filter(entry => isPluginSkillId(entry.id)).map(entry => entry.id.split(':')[1])
  ])
  return { ...value,
    mcp: { ...value.mcp, servers: value.mcp.servers.map(server => ({ id: server.id,
      mode: server.mode === 'all' || (server.mode === 'selected' && server.tools.length > 0) ? 'all' : 'off', tools: [] })) },
    ...(value.plugins || pluginIds.size ? { plugins: [...pluginIds].map(id => {
      const mode = pluginSelectionMode({ ...value, pluginGroupMode: 'custom' }, id)
      const selected = value.pluginTools.some(key => key.startsWith(`plugin:${id}:`)) || value.pluginPrompts.some(key => key.startsWith(`plugin:${id}:`))
        || value.skills.entries.some(entry => entry.id.startsWith(`plugin:${id}:skill:`) && (entry.model || entry.shortcut))
      return { id, mode: mode === 'all' || (mode === 'custom' && selected) ? 'all' : 'off' }
    }) } : {}),
    pluginTools: [], pluginPrompts: [],
    skills: { ...value.skills, entries: value.skills.entries.filter(entry => !isPluginSkillId(entry.id))
      .map(entry => ({ id: entry.id, model: entry.model || entry.shortcut,
        shortcut: !/^(expert|subagent):[A-Za-z0-9_][A-Za-z0-9_-]{0,63}:skill:[A-Za-z0-9_][A-Za-z0-9_-]{0,63}:/.test(entry.id) && (entry.model || entry.shortcut) })) }
  }
}

export function setMcpServerEnabled(value: AgentCapabilities, id: string, enabled: boolean): AgentCapabilities {
  const next = normalizeCapabilityChoices(value)
  return withMcpServerSelection({ ...next, mcp: { mode: 'custom', defaultMode: mcpDefaultMode(next.mcp),
    servers: next.mcp.servers.map(({ id }) => mcpServerSelection(next.mcp, id)) } }, { id, mode: enabled ? 'all' : 'off', tools: [] })
}

export function setPluginEnabled(value: AgentCapabilities, id: string, enabled: boolean): AgentCapabilities {
  const next = normalizeCapabilityChoices(value)
  const group = pluginGroupMode(next)
  return { ...next, pluginGroupMode: 'custom',
    pluginMode: group === 'all' || (group === 'custom' && next.pluginMode === 'default') ? 'default' : 'custom',
    plugins: [...(next.plugins ?? []).filter(plugin => plugin.id !== id).map(plugin => ({ ...plugin,
      mode: pluginSelectionMode(next, plugin.id) })), { id, mode: enabled ? 'all' : 'off' }] }
}

export function skillSelected(selection: SkillSelection, id: string, resource?: Pick<SkillSummary, 'rootId' | 'packageOwned'>): boolean {
  const sourceMode = resourceSourceMode(selection, resource?.rootId ?? id.slice(0, id.lastIndexOf(':')), resource?.packageOwned)
  return selection.mode === 'default' || (selection.mode === 'custom' && (sourceMode === 'all'
    || sourceMode === 'custom' && selection.entries.some(entry => entry.id === id && (entry.model || entry.shortcut))))
}

export function editableSkillSelection(selection: SkillSelection, skills: readonly SkillSummary[]): SkillSelection {
  if (selection.mode === 'custom') return selection
  const ids = new Set([...skills.filter(skill => skill.source !== 'plugin').map(skill => skill.id), ...selection.entries.map(entry => entry.id)])
  const expertIds = new Set(skills.filter(skill => skill.source === 'expert').map(skill => skill.id))
  return { ...selection, mode: 'custom', project: selection.mode === 'default',
    entries: [...ids].map(id => ({ id, model: skillSelected(selection, id), shortcut: !expertIds.has(id) && skillSelected(selection, id) })) }
}

export function setSkillEnabled(selection: SkillSelection, skills: readonly SkillSummary[], id: string, enabled: boolean): SkillSelection {
  const skill = skills.find(skill => skill.id === id)
  if (selection.mode === 'custom' && skill && resourceSourceMode(selection, skill.rootId, skill.packageOwned) !== 'custom') return selection
  const next = editableSkillSelection(selection, skills)
  const shortcut = enabled && skills.find(skill => skill.id === id)?.source !== 'expert'
  return { ...next, entries: [...next.entries.filter(entry => entry.id !== id), { id, model: enabled, shortcut }] }
}

/** Resolve current declarations once before freezing a run. No global capability inheritance. */
export function resolvePluginCapabilities(value: AgentCapabilities, plugins: readonly PluginSummary[], subagent = false): AgentCapabilities {
  const tools: string[] = [], prompts: string[] = []
  const entries = value.skills.entries.filter(entry => !isPluginSkillId(entry.id))
  for (const plugin of plugins) {
    if (!plugin.enabled || plugin.error || !plugin.manifest) continue
    const mode = pluginSelectionMode(value, requireResourceKey(plugin.key))
    if (mode === 'off') continue
    for (const tool of plugin.manifest.tools) {
      if (!pluginCapabilityEnabled(plugin.capabilityChoices, 'tool', tool.id)) continue
      const id = pluginResourceRef(plugin, 'tool', tool.id)
      if (mode === 'all' || value.pluginTools.includes(id)) tools.push(id)
    }
    for (const prompt of plugin.manifest.prompts ?? []) {
      if (!pluginCapabilityEnabled(plugin.capabilityChoices, 'prompt', prompt.id)) continue
      const id = pluginResourceRef(plugin, 'prompt', prompt.id)
      if ((mode === 'all' || value.pluginPrompts.includes(id)) && (prompt.scope === 'all' || prompt.scope === (subagent ? 'subagent' : 'main'))) prompts.push(id)
    }
    for (const skill of plugin.manifest.skills ?? []) {
      const id = pluginResourceRef(plugin, 'skill', skill.id)
      const selected = value.skills.entries.find(entry => entry.id === id)
      if (mode === 'all') entries.push({ id, model: true, shortcut: !subagent })
      else if (selected) entries.push(selected)
    }
  }
  return { ...value, ...(value.pluginGroupMode === undefined ? {} : { pluginGroupMode: 'custom' }), pluginMode: 'custom', plugins: [], pluginTools: tools, pluginPrompts: prompts, skills: { ...value.skills, entries } }
}

export function skillSelectionEnabled(value: SkillSelection): boolean {
  return value.mode !== 'off' || value.entries.some(entry => isPluginSkillId(entry.id) && (entry.model || entry.shortcut))
}

export function validateRunConfiguration(value: unknown): RunConfiguration {
  const raw = object(value)
  const capabilities = validateCapabilities(raw.capabilities)
  const expert = raw.expert as ExpertSnapshot[] | undefined
  const expertSkillSources = raw.expertSkillSources as ExpertSkillSource[] | undefined
  if (expertSkillSources !== undefined && (!Array.isArray(expertSkillSources) || expertSkillSources.length > 100
    || new Set(expertSkillSources.map(source => source?.id)).size !== expertSkillSources.length
    || expertSkillSources.some(source => !source || typeof source.id !== 'string' || !/^[a-f0-9]{12}$/.test(source.id)
      || (source.frozen !== undefined && typeof source.frozen !== 'boolean') || !Array.isArray(source.directories)))) {
    throw new Error('Invalid run expert skill sources.')
  }
  if (expert !== undefined && (!Array.isArray(expert) || expert.length > 100 || new Set(expert.map(e => e?.id)).size !== expert.length
    || expert.some(e => !e || typeof e.id !== "string" || !e.id
      || !isResourceId(e.id) || !requireResourceName(e.name) || typeof e.description !== "string" || !e.configuration || e.configuration.expert !== undefined
      || e.loadMode !== undefined && !['always', 'retain', 'release'].includes(e.loadMode)
      || e.additionalPrompt !== undefined && (typeof e.additionalPrompt !== 'string' || e.additionalPrompt.length > 1024 * 1024 || e.additionalPrompt.includes('\0'))))) throw new Error("Invalid run expert catalog.")
  if (typeof raw.codingMode !== 'boolean') throw new Error('Invalid run coding mode.')
  const customTools = validateCustomTools(raw.customTools)
  if (customTools.some(tool => typeof tool.command !== 'string')) throw new Error('Run tool commands must contain resolved platform values.')
  const compressionPrompt = normalizeCompressionPrompt(raw.compressionPrompt)
  return { ...(expert ? { expert: expert.map(e => ({ key: requireResourceKey(e.key), id: e.id, name: e.name, description: e.description,
    ...(e.loadMode === undefined ? {} : { loadMode: e.loadMode }),
    ...(e.loadErrors === undefined ? {} : { loadErrors: packageLoadIssues(e.loadErrors) }),
    ...(e.externalSources === undefined ? {} : { externalSources: expertExternalSources(e.externalSources) }),
    ...(e.additionalPrompt?.trim() ? { additionalPrompt: e.additionalPrompt } : {}), configuration: validateRunConfiguration(e.configuration) })) } : {}),
    ...(raw.expertPluginSources === undefined ? {} : { expertPluginSources: expertPluginSources(raw.expertPluginSources) }),
    ...(raw.projectSkillSources === undefined ? {} : { projectSkillSources: normalizeResourceDirectories(raw.projectSkillSources) }),
    ...(raw.expertMcpSources === undefined ? {} : { expertMcpSources: validateExpertMcpSources(raw.expertMcpSources) }),
    ...(expertSkillSources ? { expertSkillSources: expertSkillSources.map(source => ({ id: source.id, ...(source.frozen === undefined ? {} : { frozen: source.frozen }), directories: normalizeResourceDirectories(source.directories),
      ...(source.packageSource === undefined ? {} : { packageSource: normalizeResourceDirectories([source.packageSource])[0] }) })) } : {}),
    ...(compressionPrompt ? { compressionPrompt } : {}), codingMode: raw.codingMode, capabilities, customTools,
    ...(raw.subagentSelectionLimit === undefined ? {} : { subagentSelectionLimit: validateSubagentSelection(raw.subagentSelectionLimit) }) }
}

type StoredRunConfiguration = {
  expert_plugin_sources?: import('./expertPlugins').ExpertPluginSource[]
  expert_mcp_sources?: Array<{ key: string; servers: ReturnType<typeof serializeExpertMcpServers> }>
  project_skill_sources?: ReturnType<typeof serializeResourceSources>
  capabilities: ReturnType<typeof serializeCapabilities>
  coding_mode: boolean
  custom_tools: ReturnType<typeof serializeCustomTool>[]
  compression_prompt?: string
  subagent_selection_limit?: SubagentSelection
  expert?: Array<{ key?: string; id: string; name: string; description: string; load_mode?: ExpertSnapshot['loadMode']; load_errors?: PackageLoadIssue[]; additional_prompt?: string; external_sources?: ExpertExternalSource[]; configuration: StoredRunConfiguration }>
  expert_skill_sources?: Array<{ frozen?: boolean; key: string; sources: ReturnType<typeof serializeResourceSources>; package_source?: ReturnType<typeof serializeResourceSources>[number] }>
}
export function serializeRunConfiguration(value: RunConfiguration): StoredRunConfiguration {
  const config = validateRunConfiguration(value)
  return {
    ...(config.expertPluginSources === undefined ? {} : { expert_plugin_sources: config.expertPluginSources }),
    ...(config.projectSkillSources === undefined ? {} : { project_skill_sources: serializeResourceSources(config.projectSkillSources.map(sourceFromDirectory)) }),
    ...(config.expertMcpSources === undefined ? {} : { expert_mcp_sources: config.expertMcpSources.map(source => ({ key: source.key, servers: serializeExpertMcpServers(source.servers, true)
      .map((server, index) => ({ ...server, ...(source.servers[index].resolutionError === undefined ? {} : { resolution_error: source.servers[index].resolutionError }) })) })) }),
    ...(config.expert ? { expert: config.expert.map(({ additionalPrompt, externalSources, loadErrors, loadMode, ...e }) => ({ ...e,
      ...(loadMode === undefined ? {} : { load_mode: loadMode }),
      ...(loadErrors === undefined ? {} : { load_errors: loadErrors }),
      ...(externalSources === undefined ? {} : { external_sources: externalSources }),
      ...(additionalPrompt === undefined ? {} : { additional_prompt: additionalPrompt }), configuration: serializeRunConfiguration(e.configuration) })) } : {}),
    ...(config.expertSkillSources ? { expert_skill_sources: config.expertSkillSources.map(source => ({ key: source.id, ...(source.frozen === undefined ? {} : { frozen: source.frozen }),
      sources: serializeResourceSources(source.directories.map(sourceFromDirectory)),
      ...(source.packageSource === undefined ? {} : { package_source: serializeResourceSources([sourceFromDirectory(source.packageSource)])[0] }) })) } : {}),
    coding_mode: config.codingMode,
    ...(config.compressionPrompt ? { compression_prompt: config.compressionPrompt } : {}),
    custom_tools: config.customTools.map(serializeCustomTool),
    capabilities: serializeCapabilities(config.capabilities),
    ...(config.subagentSelectionLimit ? { subagent_selection_limit: config.subagentSelectionLimit } : {}),
  }
}

export function parseRunConfiguration(value: unknown): RunConfiguration {
  const raw = object(value)
  return validateRunConfiguration({
    ...(raw.expert_plugin_sources === undefined ? {} : { expertPluginSources: expertPluginSources(raw.expert_plugin_sources) }),
    ...(raw.expert_mcp_sources === undefined ? {} : { expertMcpSources: validateExpertMcpSources(raw.expert_mcp_sources, true) }),
    ...(raw.project_skill_sources === undefined ? {} : { projectSkillSources: parseResourceSources(raw.project_skill_sources).map(directoryFromSource) }),
    ...(raw.expert === undefined ? {} : { expert: (() => {
      if (!Array.isArray(raw.expert) || raw.expert.length > 100) throw new Error("Invalid run expert catalog.")
      return raw.expert.map(e => { if (!e || !e.configuration || e.configuration.expert !== undefined) throw new Error("Invalid nested expert."); return { key: e.key, id: e.id, name: e.name, description: e.description, loadMode: e.load_mode, loadErrors: e.load_errors, additionalPrompt: e.additional_prompt, externalSources: e.external_sources, configuration: parseRunConfiguration(e.configuration) } })
    })() }),
    codingMode: raw.coding_mode,
    expertSkillSources: raw.expert_skill_sources === undefined ? undefined : (() => {
      if (!Array.isArray(raw.expert_skill_sources)) throw new Error('Invalid run expert skill sources.')
      return raw.expert_skill_sources.map(source => {
        if (!source || typeof source !== 'object') throw new Error('Invalid run expert skill source.')
        return { id: requireResourceKey(source.key), ...(source.frozen === undefined ? {} : { frozen: source.frozen }), directories: parseResourceSources(source.sources).map(directoryFromSource),
          ...(source.package_source === undefined ? {} : { packageSource: directoryFromSource(parseResourceSources([source.package_source])[0]) }) }
      })
    })(),
    compressionPrompt: raw.compression_prompt,
    customTools: parseCustomTools(raw.custom_tools),
    capabilities: parseCapabilities(raw.capabilities),
    ...(raw.subagent_selection_limit === undefined ? {} : { subagentSelectionLimit: raw.subagent_selection_limit }),
  })
}

export function toolSelected(capabilities: AgentCapabilities, id: string): boolean {
  if (capabilities.toolMode === 'all') return true
  return capabilities.toolMode === 'except' ? !capabilities.tools.includes(id) : capabilities.tools.includes(id)
}

export function setToolSelection(capabilities: AgentCapabilities, ids: string[], checked: boolean): AgentCapabilities {
  const mode = capabilities.toolMode === 'selected' ? 'selected' : 'except'
  const current = capabilities.toolMode === 'all' ? [] : capabilities.tools
  const retained = current.filter((id) => !ids.includes(id))
  const tools = checked === (mode === 'selected') ? [...retained, ...ids] : retained
  return { ...capabilities, toolMode: mode === 'except' && tools.length === 0 ? 'all' : mode, tools }
}

export function toolAllowed(capabilities: AgentCapabilities, id: string): boolean {
  if (builtinToolCatalog.some((tool) => tool.id === id && tool.feature === 'backgroundTools')) {
    // The group grants supervision; the runtime decides whether an enabled
    // Shell or custom tool can create a terminal for write_call.
    return capabilities.backgroundTools
  }
  return toolSelected(capabilities, id)
}

function mcpDefaultMode(selection: McpSelection): McpSelection['defaultMode'] {
  return selection.mode === 'all' ? 'all' : selection.mode === 'off' ? 'selected' : selection.defaultMode
}

export function mcpServerSelection(selection: McpSelection, id: string): McpServerToolSelection {
  const server: McpServerToolSelection = selection.servers.find((server) => server.id === id) ?? { id, mode: selection.defaultMode === 'all' ? 'all' : 'off', tools: [] }
  return selection.mode === 'all' || selection.mode === 'off' ? { ...server, mode: selection.mode } : server
}

export function removeEmptyMissingMcpSelections(value: AgentCapabilities, configuredIds: ReadonlySet<string>): AgentCapabilities {
  const servers = value.mcp.servers.filter((server) => configuredIds.has(server.id) || server.mode === 'all' || server.tools.length > 0)
  return servers.length === value.mcp.servers.length ? value : { ...value, mcp: { ...value.mcp, servers } }
}

function withMcpServerSelection(value: AgentCapabilities, server: McpServerToolSelection): AgentCapabilities {
  const exists = value.mcp.servers.some((entry) => entry.id === server.id)
  const servers = exists ? value.mcp.servers.map((entry) => entry.id === server.id ? server : entry) : [...value.mcp.servers, server]
  return { ...value, mcp: { ...value.mcp, servers } }
}

export function mcpToolAllowed(value: AgentCapabilities, id: string, name: string): boolean {
  const server = mcpServerSelection(value.mcp, id)
  return server.mode === 'all' || server.mode === 'selected' && server.tools.includes(name)
}

/** A runtime projection only, never a second persisted collection of switches. */
export function capabilityFeatures(value: AgentCapabilities): AgentFeatures {
  const groupEnabled = (feature: keyof AgentFeatures) => builtinToolCatalog.some((tool) => tool.feature === feature && toolAllowed(value, tool.id))
  return {
    configuration: toolAllowed(value, 'update_config'),
    profile: value.profile,
    environment: value.environment,
    applicationEnvironment: value.applicationEnvironment,
    workspaceContext: value.workspace,
    memory: value.memory,
    skills: skillSelectionEnabled(value.skills),
    subagents: value.subagents.mode !== 'off',
    planning: value.planning,
    backgroundTools: value.backgroundTools,
    commandExecution: toolAllowed(value, 'run_shell'),
    networkAccess: toolAllowed(value, 'http_request'),
    fileRead: groupEnabled('fileRead'),
    fileWrite: groupEnabled('fileWrite'),
    mcp: mcpDefaultMode(value.mcp) === 'all' || value.mcp.servers.some(({ id }) => {
      const server = mcpServerSelection(value.mcp, id)
      return server.mode === 'all' || server.mode === 'selected' && server.tools.length > 0
    })
  }
}

export function resolveSkillSelection(selection: SkillSelection, skills: readonly SkillSummary[], uniqueModels = false, subagent = false, expertPackage = false): ResolvedSkillSelection {
  const modelNames = new Set<string>()
  const entries = skills.filter((skill) => !skill.loadError).map((skill) => {
      const plugin = skill.source === 'plugin'
      const owned = subagent && skill.source === 'subagent' || expertPackage && skill.source === 'expert' && skill.packageOwned
      const sourceMode = resourceSourceMode(selection, skill.rootId, Boolean(owned))
      const enabled = owned || plugin || selection.mode !== 'off'
      const chosen = plugin ? selection.entries.find(entry => entry.id === skill.id)
        : owned ? (sourceMode === 'all' ? { shortcut: false, model: true } : sourceMode === 'custom' ? selection.entries.find(entry => entry.id === skill.id) : undefined)
        : selection.mode === 'default' || selection.mode === 'custom' && sourceMode === 'all'
        ? { shortcut: skill.source === 'project' || skill.userAvailable, model: skill.source === 'project' || skill.source === 'expert' || skill.modelAvailable }
        : subagent && skill.source === 'project'
          ? { shortcut: false, model: selection.project }
          : sourceMode === 'custom' ? selection.entries.find((entry) => entry.id === skill.id) : undefined
      const name = skill.name.toLowerCase()
      const modelAllowed = skill.source === 'project' || skill.source === 'expert' || skill.modelAvailable
      const shortcutAllowed = skill.source !== 'expert' && (skill.source === 'project' || skill.userAvailable)
      const model = enabled && modelAllowed && Boolean(chosen?.model) && (!uniqueModels || !modelNames.has(name))
      if (model) modelNames.add(name)
      return { id: skill.id, shortcut: !subagent && enabled && shortcutAllowed && Boolean(chosen?.shortcut), model }
    })
  return { mode: skillSelectionEnabled(selection) || entries.some(entry => entry.model) ? 'custom' : 'off', project: false, entries }
}

export function projectSkillSnapshot(snapshot: SkillSnapshot | undefined, selection: SkillSelection): SkillSnapshot | undefined {
  if (!snapshot) return undefined
  const resolved = resolveSkillSelection(selection, snapshot.skills)
  const entries = new Map(resolved.entries.map((entry) => [entry.id, entry]))
  const shortcutNames = new Set<string>()
  const modelRoots = new Map<string, string>()
  return { ...snapshot, skills: snapshot.skills.map((skill) => {
    const entry = entries.get(skill.id)
    const name = skill.name.toLowerCase()
    const result = { ...skill, userAvailable: Boolean(entry?.shortcut), modelAvailable: Boolean(entry?.model) }
    delete result.shortcut
    delete result.userShadowedBy
    delete result.modelShadowedBy
    if (result.userAvailable) {
      const ordinal = snapshot.skills.filter(item => item.name.toLowerCase() === name && !item.loadError).indexOf(skill) + 1
      result.shortcut = `/${skill.name}${shortcutNames.has(name) ? `@${ordinal}` : ''}`
      shortcutNames.add(name)
    }
    if (result.modelAvailable) {
      const winningRoot = modelRoots.get(name)
      if (winningRoot !== undefined) result.modelShadowedBy = winningRoot
      else modelRoots.set(name, skill.rootName)
    }
    return result
  }) }
}
