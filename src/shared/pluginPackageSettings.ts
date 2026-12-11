import type { PluginCapabilityChoices } from './pluginCapabilities'
import type { PluginSettingValues } from './pluginSettings'
import { parsePackagePart, type PackageIssueReporter } from './packageErrors'
import type { PluginManifest } from './plugins'

export interface PluginSkillUse { modelAvailable: boolean; userAvailable: boolean }
export interface PluginPackageSettings {
  version: 0
  enabled: boolean
  capabilityChoices: PluginCapabilityChoices
  skills: Record<string, PluginSkillUse>
  values: PluginSettingValues
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid plugin package settings.')
  return value as Record<string, unknown>
}
function declarationId(id: string): void {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id) || id.length > 64) throw new Error('Invalid plugin setting declaration ID.')
}
function boolean(value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') throw new Error('Invalid plugin setting switch.')
  return value
}
export function parsePluginPackageSettings(value: unknown, report?: PackageIssueReporter, declarations?: Pick<PluginManifest, 'tools' | 'prompts' | 'skills'>): PluginPackageSettings {
  const raw = value === undefined ? { version: 0 } : record(value)
  if (raw.version !== 0) throw new Error('Unsupported plugin package settings version.')
  const group = (value: unknown, path: string) => parsePackagePart(path, () => record(value === undefined ? {} : value), report)
  const choices = group(raw.capability_choices, 'capability_choices'), capabilityChoices: PluginCapabilityChoices = {}
  for (const kind of ['tool', 'prompt'] as const) {
    const entries = choices && group(choices[kind], `capability_choices.${kind}`)
    if (!entries) {
      capabilityChoices[kind] = Object.fromEntries((declarations?.[kind === 'tool' ? 'tools' : 'prompts'] ?? []).map(item => [item.id, false]))
      continue
    }
    capabilityChoices[kind] = Object.fromEntries(Object.entries(entries).flatMap(([id, value]) => {
      const path = `capability_choices.${kind}.${id}`
      if (!parsePackagePart(path, () => { declarationId(id); return true }, report)) return []
      return [[id, parsePackagePart(path, () => boolean(value, true), report) ?? false]]
    }))
  }
  const skillGroup = group(raw.skills, 'skills')
  const skills = skillGroup ? Object.fromEntries(Object.entries(skillGroup).flatMap(([id, value]) => {
    const path = `skills.${id}`
    if (!parsePackagePart(path, () => { declarationId(id); return true }, report)) return []
    const use = parsePackagePart(path, () => record(value), report)
    return [[id, { modelAvailable: use ? parsePackagePart(`${path}.model_available`, () => boolean(use.model_available, true), report) ?? false : false,
      userAvailable: use ? parsePackagePart(`${path}.user_available`, () => boolean(use.user_available, true), report) ?? false : false }]]
  })) : Object.fromEntries((declarations?.skills ?? []).map(item => [item.id, { modelAvailable: false, userAvailable: false }]))
  const values = Object.fromEntries(Object.entries(group(raw.values, 'values') ?? {}).filter(([key, value]) =>
    parsePackagePart(`values.${key}`, () => {
      if (!/^[a-z][a-z0-9_]{0,63}$/.test(key) || ['constructor', 'prototype'].includes(key) || !['string', 'boolean', 'number'].includes(typeof value)
        || typeof value === 'number' && !Number.isFinite(value)) throw new Error('Invalid plugin setting value.')
      return true
    }, report)))
  return { version: 0, enabled: parsePackagePart('enabled', () => boolean(raw.enabled, true), report) ?? false, capabilityChoices, skills, values: values as PluginSettingValues }
}
export function serializePluginPackageSettings(value: PluginPackageSettings) {
  return { version: 0, enabled: value.enabled, capability_choices: value.capabilityChoices,
    skills: Object.fromEntries(Object.entries(value.skills).map(([id, use]) => [id, { model_available: use.modelAvailable, user_available: use.userAvailable }])), values: value.values }
}
export function pluginSkillUse(settings: Pick<PluginPackageSettings, 'skills'>, id: string): PluginSkillUse {
  return settings.skills[id] ?? { modelAvailable: true, userAvailable: true }
}
