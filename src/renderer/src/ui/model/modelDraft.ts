import { iconChoiceFromFields, iconFieldsFromChoice, type IconFields } from '@shared/iconAppearance'
import { requireModelImageLimits, type ModelImageLimits } from '@shared/modelImageLimits'
import { usesAgentPlanCatalog } from '@shared/modelListEndpoint'
import { normalizeUsageSettings, type UsageSettings } from '@shared/usageMeter'
import type { TFunction } from 'i18next'
import {
  defaultModelConfig,
  defaultModelProviderConfig,
  isModelApiKeyReferenceInvalid,
  modelReservedParameterKeys,
  resolveModelParameterPresets
} from '@shared/modelConfig'
import type {
  ModelCapabilities,
  ModelParameterPreset,
  ModelListRequest,
  ModelParameterPresetMode,
  ModelProtocol,
  ModelProviderConfigDetail,
  ModelProviderConfigSave,
  ProviderModelConfigDetail,
  ProviderModelConfigSave
} from '@shared/types'
import type { VolcengineCredentials } from '@shared/volcengine'
import type { ModelProviderTemplate } from '@shared/modelTemplates'

export const minModelMaxContextTokens = 2000
export const maxModelMaxContextTokens = 1000000
export const minModelMaxOutputTokens = 0
export const maxModelMaxOutputTokens = 1000000

export interface ModelDraft extends IconFields {
  providerId?: string
  providerIndex?: number
  modelConfigId?: string
  modelIndex?: number
  name: string
  iconData: string
  protocol: ModelProtocol
  baseUrl: string
  modelListUrl: string
  usage: UsageSettings
  apiKey: string
  anthropicUseBearer: boolean
  providerParametersJson: string
  displayName: string
  model: string
  parametersJson: string
  parameterPresets: ModelParameterPresetDraft[]
  parameterPresetMode: ModelParameterPresetMode
  defaultParameterPresetId?: string
  imageLimits?: ModelImageLimits
  capabilities: ModelCapabilities
  stream: boolean
  maxContextTokens: string
  maxOutputTokens: string
  contextCompressionThreshold: number
  contextCompressionEnabled: boolean
}

export interface ModelParameterPresetDraft {
  id: string
  name: string
  parametersJson: string
}

export function emptyModelDraft(): ModelDraft {
  return {
    name: '',
    iconData: '',
    protocol: 'openai_responses',
    baseUrl: '',
    modelListUrl: '',
    apiKey: '',
    anthropicUseBearer: defaultModelProviderConfig.anthropicUseBearer,
    usage: normalizeUsageSettings(undefined, ''),
    providerParametersJson: Object.keys(defaultModelProviderConfig.parameters).length > 0
      ? JSON.stringify(defaultModelProviderConfig.parameters, null, 2)
      : '',
    displayName: '',
    model: '',
    parametersJson: Object.keys(defaultModelConfig.parameters).length > 0
      ? JSON.stringify(defaultModelConfig.parameters, null, 2)
      : '',
    parameterPresets: [],
    parameterPresetMode: defaultModelConfig.parameterPresetMode,
    imageLimits: {},
    capabilities: { ...defaultModelConfig.capabilities },
    stream: defaultModelConfig.stream,
    maxContextTokens: String(defaultModelConfig.maxContextTokens),
    maxOutputTokens: String(defaultModelConfig.maxOutputTokens),
    contextCompressionThreshold: defaultModelConfig.contextCompressionThreshold,
    contextCompressionEnabled: defaultModelConfig.contextCompressionEnabled
  }
}

export function modelConfigToDraft(
  provider: ModelProviderConfigDetail,
  requestedModel?: ProviderModelConfigDetail
): ModelDraft {
  const model = requestedModel ?? provider.models[0]
  if (!model) throw new Error(`Provider "${provider.name}" has no model configuration.`)
  return {
    providerId: provider.id,
    providerIndex: provider.index,
    modelConfigId: model.id,
    modelIndex: model.index,
    name: provider.name,
    iconData: provider.iconData ?? '',
    iconSvgTransform: provider.iconSvgTransform,
    iconImageEdit: provider.iconImageEdit,
    iconEmoji: provider.iconEmoji, icon: provider.icon, iconColor: provider.iconColor,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    modelListUrl: provider.modelListUrl,
    apiKey: provider.apiKey ?? '',
    anthropicUseBearer: provider.anthropicUseBearer ?? defaultModelProviderConfig.anthropicUseBearer,
    usage: normalizeUsageSettings(provider.usage, provider.baseUrl),
    providerParametersJson: Object.keys(provider.parameters).length > 0
      ? JSON.stringify(provider.parameters, null, 2)
      : '',
    displayName: model.displayName,
    model: model.model,
    parametersJson: Object.keys(model.parameters).length > 0 ? JSON.stringify(model.parameters, null, 2) : '',
    parameterPresets: (model.parameterPresets ?? []).map((preset) => ({
      id: preset.id,
      name: preset.name,
      parametersJson: Object.keys(preset.parameters).length > 0 ? JSON.stringify(preset.parameters, null, 2) : ''
    })),
    parameterPresetMode: model.parameterPresetMode,
    defaultParameterPresetId: model.defaultParameterPresetId,
    imageLimits: { ...model.imageLimits },
    capabilities: { ...model.capabilities },
    stream: model.stream,
    maxContextTokens: String(model.maxContextTokens),
    maxOutputTokens: String(model.maxOutputTokens),
    contextCompressionThreshold: model.contextCompressionThreshold,
    contextCompressionEnabled: model.contextCompressionEnabled
  }
}

export function providerConfigToDraft(
  provider: ModelProviderConfigDetail,
  requestedModel?: ProviderModelConfigDetail
): ModelDraft {
  if (requestedModel) return modelConfigToDraft(provider, requestedModel)
  return {
    ...emptyModelDraft(),
    providerId: provider.id,
    providerIndex: provider.index,
    name: provider.name,
    iconData: provider.iconData ?? '',
    iconSvgTransform: provider.iconSvgTransform,
    iconImageEdit: provider.iconImageEdit,
    iconEmoji: provider.iconEmoji, icon: provider.icon, iconColor: provider.iconColor,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    modelListUrl: provider.modelListUrl,
    apiKey: provider.apiKey ?? '',
    anthropicUseBearer: provider.anthropicUseBearer ?? defaultModelProviderConfig.anthropicUseBearer,
    usage: normalizeUsageSettings(provider.usage, provider.baseUrl),
    providerParametersJson: Object.keys(provider.parameters).length > 0
      ? JSON.stringify(provider.parameters, null, 2)
      : ''
  }
}

export function modelTemplateToDraft(template: ModelProviderTemplate): ModelDraft {
  return {
    ...emptyModelDraft(),
    name: template.name,
    ...iconFieldsFromChoice(iconChoiceFromFields(template)),
    iconData: template.iconData ?? '',
    protocol: template.protocol,
    baseUrl: template.baseUrl,
    usage: normalizeUsageSettings(template.usage, template.baseUrl),
    apiKey: template.apiKey,
    anthropicUseBearer: template.anthropicUseBearer ?? defaultModelProviderConfig.anthropicUseBearer,
    providerParametersJson: Object.keys(template.parameters).length > 0
      ? JSON.stringify(template.parameters, null, 2)
      : ''
  }
}

export function parseModelMaxOutputTokens(value: string): number | undefined {
  const parsed = Number(value.trim())
  if (!value.trim() || !Number.isFinite(parsed)) return undefined
  const next = Math.floor(parsed)
  return next >= minModelMaxOutputTokens && next <= maxModelMaxOutputTokens ? next : undefined
}

export function parseModelMaxContextTokens(value: string): number | undefined {
  const parsed = Number(value.trim())
  if (!value.trim() || !Number.isFinite(parsed)) return undefined
  const next = Math.floor(parsed)
  return next >= minModelMaxContextTokens && next <= maxModelMaxContextTokens ? next : undefined
}

export function parseModelParametersJson(value: string): Record<string, unknown> | undefined {
  if (!value.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined
  } catch {
    return undefined
  }
}

function buildParameterPresets(draft: ModelDraft): ModelParameterPreset[] | undefined {
  const presets: ModelParameterPreset[] = []
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const preset of draft.parameterPresets) {
    const id = preset.id.trim()
    const name = preset.name.trim()
    const parameters = parseModelParametersJson(preset.parametersJson)
    if (!id || !name || !parameters || modelReservedParameterKeys(parameters).length > 0
      || ids.has(id) || names.has(name)) return undefined
    ids.add(id)
    names.add(name)
    presets.push({ id, name, parameters })
  }
  return presets
}

export function buildProviderPayload(draft: ModelDraft): ModelProviderConfigSave | undefined {
  const parsedParameters = parseModelParametersJson(draft.providerParametersJson)
  const parameters = parsedParameters && modelReservedParameterKeys(parsedParameters).length === 0
    ? parsedParameters
    : undefined
  if (!parameters) return undefined
  return {
    id: draft.providerId,
    name: draft.name,
    iconData: draft.iconData,
    iconSvgTransform: draft.iconSvgTransform,
    iconImageEdit: draft.iconImageEdit,
    iconEmoji: draft.iconEmoji, icon: draft.icon, iconColor: draft.iconColor,
    protocol: draft.protocol,
    baseUrl: draft.baseUrl,
    modelListUrl: draft.modelListUrl,
    apiKey: draft.apiKey,
    anthropicUseBearer: draft.anthropicUseBearer,
    usage: normalizeUsageSettings(draft.usage, draft.baseUrl),
    parameters
  }
}

export function validateModelProviderDraft(draft: ModelDraft, t: TFunction): string | undefined {
  if (isModelApiKeyReferenceInvalid(draft.apiKey)) return t('settings.api_key_reference_invalid')
  const parameters = parseModelParametersJson(draft.providerParametersJson)
  if (!parameters) return t('settings.model_parameters_invalid_json')
  const reserved = parameters ? modelReservedParameterKeys(parameters) : []
  if (reserved.length > 0) {
    return t('settings.model_parameters_reserved', { keys: reserved.join(', ') })
  }
  return undefined
}

export function buildProviderModelPayload(draft: ModelDraft): ProviderModelConfigSave | undefined {
  if (!draft.providerId) return undefined
  let imageLimits: ModelImageLimits
  try { imageLimits = requireModelImageLimits(draft.imageLimits) } catch { return undefined }
  const maxContextTokens = parseModelMaxContextTokens(draft.maxContextTokens)
  const maxOutputTokens = parseModelMaxOutputTokens(draft.maxOutputTokens)
  const parsedParameters = parseModelParametersJson(draft.parametersJson)
  const parameters = parsedParameters && modelReservedParameterKeys(parsedParameters).length === 0
    ? parsedParameters
    : undefined
  const parameterPresets = buildParameterPresets(draft)
  const availableParameterPresets = parameterPresets
    ? resolveModelParameterPresets(draft.protocol, {
        parameterPresetMode: draft.parameterPresetMode,
        parameterPresets
      })
    : []
  if (maxContextTokens === undefined || maxOutputTokens === undefined || maxOutputTokens >= maxContextTokens
    || !parameters
    || !parameterPresets
    || (draft.defaultParameterPresetId
      && !availableParameterPresets.some((preset) => preset.id === draft.defaultParameterPresetId))) {
    return undefined
  }
  return {
    id: draft.modelConfigId,
    providerId: draft.providerId,
    displayName: draft.displayName,
    model: draft.model,
    parameters,
    parameterPresets,
    parameterPresetMode: draft.parameterPresetMode,
    defaultParameterPresetId: draft.defaultParameterPresetId,
    imageLimits,
    capabilities: draft.capabilities,
    stream: draft.stream,
    maxContextTokens,
    maxOutputTokens,
    contextCompressionThreshold: draft.contextCompressionThreshold,
    contextCompressionEnabled: draft.contextCompressionEnabled
  }
}

export function validateProviderModelDraft(draft: ModelDraft, t: TFunction): string | undefined {
  try { requireModelImageLimits(draft.imageLimits) } catch { return t('settings.image_limits_invalid') }
  const parameters = parseModelParametersJson(draft.parametersJson)
  if (!parameters) return t('settings.model_parameters_invalid_json')
  const reserved = parameters ? modelReservedParameterKeys(parameters) : []
  if (reserved.length > 0) {
    return t('settings.model_parameters_reserved', { keys: reserved.join(', ') })
  }
  const presetNames = new Set<string>()
  for (const preset of draft.parameterPresets) {
    if (!preset.name.trim()) return t('settings.model_parameter_preset_name_required')
    if (presetNames.has(preset.name.trim())) return t('settings.model_parameter_preset_name_duplicate')
    presetNames.add(preset.name.trim())
    const presetParameters = parseModelParametersJson(preset.parametersJson)
    if (!presetParameters) return t('settings.model_parameter_preset_invalid_json', { name: preset.name })
    const presetReserved = modelReservedParameterKeys(presetParameters)
    if (presetReserved.length > 0) {
      return t('settings.model_parameter_preset_reserved', { name: preset.name, keys: presetReserved.join(', ') })
    }
  }
  if (parseModelMaxContextTokens(draft.maxContextTokens) === undefined) return t('settings.max_context_tokens_invalid')
  if (!buildProviderModelPayload(draft)) return t('settings.max_output_tokens_invalid_for_context')
  return undefined
}

export function buildModelListRequest(
  draft: Pick<ModelDraft, 'providerId' | 'baseUrl' | 'name' | 'modelListUrl' | 'protocol' | 'apiKey'> & { usage: VolcengineCredentials }
): ModelListRequest | undefined {
  if (!draft.baseUrl.trim()) return undefined
  const { providerId, name, protocol, baseUrl } = draft
  if (usesAgentPlanCatalog(baseUrl)) {
    const { volcengineAccessKeyId, volcengineSecretAccessKey } = draft.usage
    return { providerId, name, protocol, baseUrl, volcengineCredentials: { volcengineAccessKeyId, volcengineSecretAccessKey } }
  }
  return { providerId, name, protocol, baseUrl, modelListUrl: draft.modelListUrl, apiKey: draft.apiKey.trim() || undefined }
}
