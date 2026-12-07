import type { TFunction } from 'i18next'
import { defaultSubagentConfig, subagentExpertSelection } from '@shared/subagentConfig'
import { nextAgentPackageName } from '@shared/agentPackageNames'
import { isResourceId } from '@shared/resourceIdentity'
import type {
  AppConfigSnapshot,
  SubagentConfig,
  SubagentConfigSave
} from '@shared/types'

export type SubagentDraft = Omit<SubagentConfig, 'index'> & {
  index?: number
  originalId?: string
}

export function subagentToDraft(subagent: SubagentConfig): SubagentDraft {
  return { ...structuredClone(subagent), originalId: subagent.id }
}

export function createSubagentDraft(
  config: AppConfigSnapshot | undefined,
  t: TFunction
): SubagentDraft {
  return {
    id: nextAgentPackageName((config?.subagents ?? []).map(item => ({ name: item.id, directory: item.directory })), 'custom-agent'),
    name: t('settings.subagent_new_name'),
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
    originalId: draft.originalId,
    name: draft.name.trim(),
    iconChoice: draft.iconChoice,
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
  if (!isResourceId(draft.id) || !draft.name.trim() || draft.name.length > 100) {
    return t('settings.subagent_name_invalid')
  }
  if (subagents?.some((subagent) =>
    subagent.index !== draft.index && subagent.id.toLowerCase() === draft.id.toLowerCase()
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
