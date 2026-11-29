import type { TFunction } from 'i18next'
import { defaultSubagentConfig, subagentExpertSelection } from '@shared/subagentConfig'
import { isAgentPackageName, nextAgentPackageName } from '@shared/agentPackageNames'
import type {
  AppConfigSnapshot,
  SubagentConfig,
  SubagentConfigSave
} from '@shared/types'

export type SubagentDraft = Omit<SubagentConfig, 'index'> & {
  index?: number
}

export function subagentToDraft(subagent: SubagentConfig): SubagentDraft {
  return structuredClone(subagent)
}

export function createSubagentDraft(
  config: AppConfigSnapshot | undefined,
  t: TFunction
): SubagentDraft {
  return {
    name: nextAgentPackageName(config?.subagents ?? [], 'custom-agent'),
    enabled: defaultSubagentConfig.enabled,
    expert: subagentExpertSelection(undefined),
    builtIn: false,
    description: t('settings.subagent_new_description'),
    systemPrompt: t('settings.subagent_new_prompt'),
    capabilities: structuredClone(defaultSubagentConfig.capabilities)
  }
}

export function subagentSavePayload(draft: SubagentDraft): SubagentConfigSave {
  return {
    index: draft.index,
    id: draft.id,
    name: draft.name.trim(),
    enabled: draft.enabled,
    expert: subagentExpertSelection(draft.expert),
    description: draft.description.trim(),
    systemPrompt: draft.systemPrompt.trim(),
    ...(draft.modelConfigId ? { modelConfigId: draft.modelConfigId, modelParameterPresetId: draft.modelParameterPresetId } : {}),
    capabilities: structuredClone(draft.capabilities)
  }
}

export function validateSubagentName(
  draft: SubagentDraft,
  subagents: AppConfigSnapshot['subagents'] | undefined,
  t: TFunction
): string | undefined {
  if (!isAgentPackageName(draft.name)) {
    return t('settings.subagent_name_invalid')
  }
  if (subagents?.some((subagent) =>
    subagent.index !== draft.index && subagent.name === draft.name
  )) {
    return t('settings.subagent_name_duplicate')
  }
  return undefined
}

export function validateSubagentForEnable(
  draft: SubagentDraft,
  t: TFunction
): string | undefined {
  if (!draft.description.trim()) return t('settings.subagent_description_required')
  if (!draft.systemPrompt.trim()) return t('settings.subagent_prompt_required')
  return undefined
}
