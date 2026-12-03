import { parseResourceEntries, serializeResourceEntries, requireResourceKey, type ResourceEntry } from '@shared/resourceTree'
import type { PluginCapabilityChoices } from '@shared/pluginCapabilities'
import type { PluginManifest, PluginSummary } from '@shared/plugins'
import { registerResourceEntries } from '../resourceRegistration'

export interface PluginInstallationState {
  version: 0
  key?: string
  enabled: boolean
  show_in_titlebar?: boolean
  capability_choices?: PluginCapabilityChoices
  resources: Record<'skill' | 'tool' | 'prompt', ResourceEntry[]>
}

export function parsePluginInstallation(value: unknown): PluginInstallationState {
  const raw = value as Record<string, unknown>
  if (!raw || raw.version !== 0 || raw.enabled !== undefined && typeof raw.enabled !== 'boolean'
    || raw.show_in_titlebar !== undefined && typeof raw.show_in_titlebar !== 'boolean') throw new Error('Invalid plugin installation state.')
  const resources = raw.resources as Record<string, unknown> | undefined
  if (resources !== undefined && (!resources || typeof resources !== 'object' || Array.isArray(resources))) throw new Error('Invalid plugin resource registrations.')
  const choices = raw.capability_choices as PluginCapabilityChoices | undefined
  if (choices !== undefined) {
    if (!choices || typeof choices !== 'object' || Array.isArray(choices)) throw new Error('Invalid plugin choices.')
    for (const [kind, entries] of Object.entries(choices)) {
      if (kind !== 'tool' && kind !== 'prompt' || !entries || typeof entries !== 'object' || Array.isArray(entries)) throw new Error('Invalid plugin choices.')
      for (const [key, value] of Object.entries(entries)) { requireResourceKey(key); if (typeof value !== 'boolean') throw new Error('Invalid plugin choice.') }
    }
  }
  return { version: 0, enabled: raw.enabled as boolean ?? true, ...(raw.key === undefined ? {} : { key: requireResourceKey(raw.key) }),
    ...(raw.show_in_titlebar === undefined ? {} : { show_in_titlebar: raw.show_in_titlebar as boolean }),
    ...(choices === undefined ? {} : { capability_choices: choices }),
    resources: { skill: parseResourceEntries(resources?.skill ?? []), tool: parseResourceEntries(resources?.tool ?? []), prompt: parseResourceEntries(resources?.prompt ?? []) } }
}

export function serializePluginInstallation(state: PluginInstallationState) {
  return { ...state, resources: { skill: serializeResourceEntries(state.resources.skill), tool: serializeResourceEntries(state.resources.tool), prompt: serializeResourceEntries(state.resources.prompt) } }
}

export function registerPluginContributions(state: PluginInstallationState, manifest: PluginManifest): NonNullable<PluginSummary['resourceKeys']> {
  const declarations = { skill: (manifest.skills ?? []).map(item => ({ id: item.id, path: item.path })),
    tool: manifest.tools.map(item => ({ id: item.id, path: item.id })), prompt: (manifest.prompts ?? []).map(item => ({ id: item.id, path: item.path })) }
  const keys = { skill: {}, tool: {}, prompt: {} } as NonNullable<PluginSummary['resourceKeys']>
  for (const kind of ['skill', 'tool', 'prompt'] as const) {
    // More than one declaration may intentionally share a file. The declaration ID keeps those choices separate.
    const paths = declarations[kind].map(item => `${item.id}/${item.path}`)
    const registered = registerResourceEntries(state.resources[kind], paths, false)
    state.resources[kind] = registered.entries
    declarations[kind].forEach((item, index) => { keys[kind][item.id] = registered.found[index].key })
  }
  return keys
}

export function pluginChoicesForDeclarations(state: PluginInstallationState, keys: NonNullable<PluginSummary['resourceKeys']>): PluginCapabilityChoices {
  return Object.fromEntries((['tool', 'prompt'] as const).map(kind => [kind,
    Object.fromEntries(Object.entries(keys[kind]).flatMap(([id, key]) => state.capability_choices?.[kind]?.[key] === undefined ? [] : [[id, state.capability_choices[kind]![key]]]))]))
}
