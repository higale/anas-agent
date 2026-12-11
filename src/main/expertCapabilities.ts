import { emptyExpertCapabilities, type Expert } from '@shared/expert'
import { validateCapabilities, type AgentCapabilities } from '@shared/agentCapabilities'
import { requireResourceEntryPath, type ResourcePackage, type ResourceSource } from '@shared/resourceTree'
import { builtinToolCatalog } from '@shared/toolRegistry'
import { newResourceKey } from './resourceRegistration'

/** Package references are relative resource paths. Host keys exist only after registration. */
export function expertPackageCapabilities(expert: Expert, registration: ResourcePackage, stored: boolean): AgentCapabilities {
  const value = validateCapabilities(expert.capabilities), empty = emptyExpertCapabilities()
  const source = (kind: 'skill' | 'tool'): ResourceSource => {
    const found = (kind === 'skill' ? registration.skillSources : registration.toolSources).find(item => item.path === `${kind}s`)
    if (!found) throw new Error('Expert package source is missing.')
    return found
  }
  const skills = source('skill'), tools = source('tool')
  const prefix = (kind: 'skill' | 'tool', source: ResourceSource) => `expert:${registration.key}:${kind}:${source.key}`
  const reference = (id: string, kind: 'skill' | 'tool', source: ResourceSource) => {
    const start = prefix(kind, source)
    if (stored) {
      const path = requireResourceEntryPath(id)
      let entry = source.entries.find(item => item.relativePath === path)
      if (!entry) { entry = { key: newResourceKey(source.entries), relativePath: path }; source.entries.push(entry) }
      return `${start}:${entry.key}`
    }
    const entry = source.entries.find(item => `${start}:${item.key}` === id)
    if (!entry) throw new Error('Expert selections must refer to resources inside this package.')
    return entry.relativePath
  }
  const mode = (kind: 'skill' | 'tool', source: ResourceSource) => {
    const selection = kind === 'skill' ? value.skills : value.customTools
    return { [stored ? prefix(kind, source) : 'package']: selection.sourceModes?.[stored ? 'package' : prefix(kind, source)] ?? 'all' }
  }
  return { ...value, subagents: empty.subagents, pluginMode: 'off', pluginGroupMode: 'off', plugins: [], pluginTools: [], pluginPrompts: [], mcp: empty.mcp,
    tools: value.tools.filter(id => builtinToolCatalog.some(tool => tool.id === id)),
    skills: { mode: 'off', project: false, sourceModes: mode('skill', skills), entries: value.skills.entries.map(item => ({ id: reference(item.id, 'skill', skills), model: item.model, shortcut: false })) },
    customTools: { mode: 'off', project: false, sourceModes: mode('tool', tools), entries: value.customTools.entries.map(id => reference(id, 'tool', tools)) } }
}
