import type {
  SubagentConfig,
  SubagentConfigSave,
  SubagentPreset
} from '@shared/types'
import type { RawSubagentConfig } from './rawAppConfig'
import { normalizeCapabilityChoices, parseCapabilities, serializeCapabilities } from '@shared/agentCapabilities'
import { subagentExpertSelection, validateSubagentModelSelection } from '@shared/subagentConfig'
import { subagentPresetIds } from '@shared/subagentPackages'
import { requireResourceId, requireResourceName } from '@shared/resourceIdentity'
import { iconChoiceFromRaw, iconChoiceToRaw } from '@shared/iconChoice'

const presets = new Set<SubagentPreset>(subagentPresetIds)

function preset(value: unknown, path: string): SubagentPreset | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'string' && presets.has(value as SubagentPreset)) {
    return value as SubagentPreset
  }
  throw new Error(`Config value ${path} has unknown preset "${String(value)}".`)
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string') throw new Error(`Config value ${path} must be a string.`)
  return value.trim()
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`Config value ${path} must be a boolean.`)
  return value
}

function requireEnabledText(value: string, field: string): void {
  if (!value) throw new Error(`Subagent ${field} must not be empty when enabled.`)
}

export function normalizeSubagent(raw: RawSubagentConfig, index: number): SubagentConfig {
  const path = `subagents[${index}]`
  const normalizedPreset = preset(raw.preset, `${path}.preset`)
  return {
    index,
    ...(raw.key === undefined ? {} : { key: raw.key }),
    ...(raw.packageSkillSource ? { packageSkillSource: raw.packageSkillSource } : {}),
    ...(raw.packageToolSource ? { packageToolSource: raw.packageToolSource } : {}),
    id: requireResourceId(raw.id),
    ...(raw.directory ? { directory: raw.directory } : {}),
    name: requireResourceName(raw.name),
    iconChoice: iconChoiceFromRaw(raw.icon_choice),
    enabled: boolean(raw.enabled, `${path}.enabled`),
    preset: normalizedPreset,
    builtIn: normalizedPreset !== undefined,
    expert: subagentExpertSelection(raw.expert),
    description: text(raw.description, `${path}.description`),
    systemPrompt: text(raw.system_prompt, `${path}.system_prompt`),
    ...validateSubagentModelSelection({ modelConfigId: raw.model_config_id, modelParameterPresetId: raw.model_parameter_preset_id }),
    capabilities: normalizeCapabilityChoices(parseCapabilities(raw.capabilities))
  }
}

export function rawSubagentFromSave(
  subagent: SubagentConfigSave,
  existing?: RawSubagentConfig
): RawSubagentConfig {
  const name = requireResourceName(subagent.name)
  const existingPreset = preset(existing?.preset, 'subagent.preset')
  if (existingPreset && name !== requireResourceName(existing?.name)) {
    throw new Error('Built-in subagent names cannot be changed.')
  }
  const description = text(subagent.description, 'subagent.description')
  const systemPrompt = text(subagent.systemPrompt, 'subagent.systemPrompt')
  const enabled = boolean(subagent.enabled, 'subagent.enabled')
  const selection = validateSubagentModelSelection(subagent)
  if (enabled) {
    requireEnabledText(description, 'description')
    requireEnabledText(systemPrompt, 'system prompt')
  }
  return {
    id: requireResourceId(subagent.id),
    ...(existing?.key === undefined ? {} : { key: existing.key }),
    ...(existing?.packageSkillSource ? { packageSkillSource: existing.packageSkillSource } : {}),
    ...(existing?.packageToolSource ? { packageToolSource: existing.packageToolSource } : {}),
    ...(existing?.directory ? { directory: existing.directory } : {}),
    ...(existingPreset ? { preset: existingPreset } : {}),
    name,
    icon_choice: iconChoiceToRaw(subagent.iconChoice),
    enabled,
    description,
    system_prompt: systemPrompt,
    expert: subagentExpertSelection(subagent.expert),
    ...(selection.modelConfigId ? { model_config_id: selection.modelConfigId } : {}),
    ...(selection.modelParameterPresetId !== undefined ? { model_parameter_preset_id: selection.modelParameterPresetId } : {}),
    capabilities: serializeCapabilities(normalizeCapabilityChoices(subagent.capabilities))
  }
}
