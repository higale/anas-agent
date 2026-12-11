import { defaultCapabilities, parseCapabilities, serializeCapabilities, type AgentCapabilities } from '@shared/agentCapabilities'
import { parsePackageEntries, parsePackagePart, type PackageIssueReporter } from '@shared/packageErrors'
import { requireResourceEntryPath } from '@shared/resourceTree'

/** An invalid group is unavailable, with a diagnostic; independent groups keep their choices. */
export function readPackageCapabilities(value: unknown, report: PackageIssueReporter, portable = false): AgentCapabilities {
  const disabled = serializeCapabilities({ ...defaultCapabilities, profile: false, environment: false, workspace: false, memory: false,
    applicationEnvironment: false, backgroundTools: false, planning: false, toolMode: 'selected', tools: [],
    subagents: { mode: 'off', ids: [] }, skills: { mode: 'off', project: false, entries: [], ...(portable ? { sourceModes: { package: 'off' as const } } : {}) },
    customTools: { mode: 'off', project: false, entries: [], ...(portable ? { sourceModes: { package: 'off' as const } } : {}) }, pluginGroupMode: 'off', pluginMode: 'off', plugins: [], pluginTools: [], pluginPrompts: [],
    mcp: { mode: 'off', defaultMode: 'selected', servers: [] } })
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    report('capabilities', new Error('Invalid capability settings.'))
    return parseCapabilities(disabled)
  }
  const raw = value as Record<string, unknown>, result: Record<string, unknown> = { ...disabled }
  const groups = [ ['profile'], ['environment'], ['workspace'], ['memory'], ['application_environment'], ['background_tools'], ['planning'],
    ['tool_mode', 'tools'], ['subagents'], ['skills'], ['custom_tools'], ['mcp'],
    ['plugin_group_mode', 'plugin_mode', 'plugins', 'plugin_tools', 'plugin_prompts'] ]
  for (const fields of groups) {
    const group = Object.fromEntries(fields.map(field => [field, raw[field]]))
    const field = fields[0]
    const collection = field === 'skills' || field === 'custom_tools' ? 'entries' : field === 'mcp' ? 'servers' : field === 'subagents' ? 'ids' : undefined
    if (collection && group[field] && typeof group[field] === 'object' && !Array.isArray(group[field])) {
      const current = group[field] as Record<string, unknown>
      const entries = parsePackageEntries(current[collection], list => {
        const candidate = parseCapabilities({ ...disabled, ...group, [field]: { ...current, [collection]: list } })
        if (portable && field === 'skills') for (const entry of candidate.skills.entries) requireResourceEntryPath(entry.id)
        if (portable && field === 'custom_tools') for (const id of candidate.customTools.entries) requireResourceEntryPath(id)
        return Array.isArray(list) ? list : []
      }, `capabilities.${field}.${collection}`, report)
      group[field] = { ...current, [collection]: entries }
    }
    if (field === 'tool_mode' || field === 'plugin_group_mode') {
      const lists = field === 'tool_mode' ? ['tools'] : ['plugins', 'plugin_tools', 'plugin_prompts']
      const base = { ...group, ...Object.fromEntries(lists.map(key => [key, []])) }
      for (const key of lists) group[key] = parsePackageEntries(group[key], list => {
        parseCapabilities({ ...disabled, ...base, [key]: list })
        return Array.isArray(list) ? list : []
      }, `capabilities.${key}`, report)
    }
    if (parsePackagePart(`capabilities.${field}`, () => parseCapabilities({ ...disabled, ...group }), report)) Object.assign(result, group)
  }
  return parseCapabilities(result)
}
