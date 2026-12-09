import { isDeepStrictEqual } from 'node:util'
import { parseResourceEntries, serializeResourceEntries, requireResourceKey, type ResourceEntry } from '@shared/resourceTree'
import type { PluginCapabilityChoices } from '@shared/pluginCapabilities'
import { requirePluginId, type PluginManifest, type PluginSummary } from '@shared/plugins'
import { registerResourceEntries } from '../resourceRegistration'

export interface PluginHostSettings {
  id: string
  homeOpenLocation?: 'sidebar' | 'window'
  key?: string
  enabled: boolean
  showInTitlebar?: boolean
  capabilityChoices?: PluginCapabilityChoices
  resources: Record<'skill' | 'tool' | 'prompt', ResourceEntry[]>
}

export function parsePluginHostSettings(value: unknown): PluginHostSettings {
  const raw = value as Record<string, unknown>
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.enabled !== undefined && typeof raw.enabled !== 'boolean'
    || raw.show_in_titlebar !== undefined && typeof raw.show_in_titlebar !== 'boolean') throw new Error('Invalid plugin host settings.')
  requirePluginId(raw.id as string)
  if (raw.home_open_location !== undefined && !['sidebar', 'window'].includes(raw.home_open_location as string)) throw new Error('Invalid plugin home location.')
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
  return { id: raw.id as string, ...(raw.home_open_location === undefined ? {} : { homeOpenLocation: raw.home_open_location as 'sidebar' | 'window' }), enabled: raw.enabled as boolean ?? true, ...(raw.key === undefined ? {} : { key: requireResourceKey(raw.key) }),
    ...(raw.show_in_titlebar === undefined ? {} : { showInTitlebar: raw.show_in_titlebar as boolean }),
    ...(choices === undefined ? {} : { capabilityChoices: choices }),
    resources: { skill: parseResourceEntries(resources?.skill === undefined ? [] : resources.skill), tool: parseResourceEntries(resources?.tool === undefined ? [] : resources.tool), prompt: parseResourceEntries(resources?.prompt === undefined ? [] : resources.prompt) } }
}

export function serializePluginHostSettings(state: PluginHostSettings) {
  return { id: state.id, key: state.key, enabled: state.enabled, show_in_titlebar: state.showInTitlebar,
    home_open_location: state.homeOpenLocation, capability_choices: state.capabilityChoices, resources: { skill: serializeResourceEntries(state.resources.skill), tool: serializeResourceEntries(state.resources.tool), prompt: serializeResourceEntries(state.resources.prompt) } }
}

export function registerPluginContributions(state: PluginHostSettings, manifest: PluginManifest): NonNullable<PluginSummary['resourceKeys']> {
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

export function pluginChoicesForDeclarations(state: PluginHostSettings, keys: NonNullable<PluginSummary['resourceKeys']>): PluginCapabilityChoices {
  return Object.fromEntries((['tool', 'prompt'] as const).map(kind => [kind,
    Object.fromEntries(Object.entries(keys[kind]).flatMap(([id, key]) => state.capabilityChoices?.[kind]?.[key] === undefined ? [] : [[id, state.capabilityChoices[kind]![key]]]))]))
}

export interface PluginConfiguration {
  version: 0
  plugins: PluginHostSettings[]
  order: string[]
}

export function parsePluginConfiguration(value: unknown): PluginConfiguration {
  const raw = value as Record<string, unknown>
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.version !== 0
    || raw.plugins !== undefined && !Array.isArray(raw.plugins)
    || raw.order !== undefined && !Array.isArray(raw.order)) throw new Error('Invalid plugin configuration.')
  const plugins = ((raw.plugins ?? []) as unknown[]).map(parsePluginHostSettings)
  if (new Set(plugins.map(item => item.id)).size !== plugins.length) throw new Error('Duplicate plugin ID.')
  const keys = plugins.flatMap(item => item.key ? [item.key] : [])
  if (new Set(keys).size !== keys.length) throw new Error('Duplicate plugin registration key.')
  const order = ((raw.order ?? []) as unknown[]).map(requireResourceKey)
  if (new Set(order).size !== order.length) throw new Error('Duplicate plugin order key.')
  return { version: 0, plugins, order }
}

export function serializePluginConfiguration(state: PluginConfiguration) {
  return { version: 0, plugins: state.plugins.map(serializePluginHostSettings), order: state.order }
}

/** Only the affected plugin is restored; unrelated settings survive crash recovery. */
export interface PluginConfigChange {
  before: PluginHostSettings | null
  after: PluginHostSettings | null
  order: string[]
}

export function parsePluginConfigChange(value: unknown, id: string): PluginConfigChange {
  const raw = value as PluginConfigChange
  if (!raw || !Array.isArray(raw.order)) throw new Error('Invalid plugin configuration transaction.')
  const before = raw.before === null ? null : parsePluginHostSettings(raw.before)
  const after = raw.after === null ? null : parsePluginHostSettings(raw.after)
  if (before && before.id !== id || after && after.id !== id) throw new Error('Plugin configuration transaction ID mismatch.')
  return { before, after, order: raw.order.map(requireResourceKey) }
}

export function applyPluginConfigChange(config: PluginConfiguration, id: string, change: PluginConfigChange, reverse: boolean) {
  const expected = reverse ? change.after : change.before, target = reverse ? change.before : change.after
  const current = config.plugins.find(item => item.id === id) ?? null
  if (isDeepStrictEqual(current, target)) return false
  if (!isDeepStrictEqual(current, expected)) throw new Error('Plugin configuration changed; preserved transaction requires recovery.')
  config.plugins = config.plugins.filter(item => item.id !== id)
  if (target) config.plugins.push(target)
  if (expected?.key !== target?.key) {
    config.order = config.order.filter(key => key !== expected?.key && key !== target?.key)
    if (target?.key) {
      // Recover its old relative position without replacing another plugin's ordering.
      const next = reverse ? change.order.slice(change.order.indexOf(target.key) + 1).find(key => config.order.includes(key)) : undefined
      config.order.splice(next ? config.order.indexOf(next) : config.order.length, 0, target.key)
    }
  }
  return true
}
