import type { TFunction } from 'i18next'
import { describe, expect, it, vi } from 'vitest'
import {
  buildModelListRequest,
  buildProviderModelPayload,
  buildProviderPayload,
  emptyModelDraft,
  modelConfigToDraft,
  modelTemplateToDraft,
  providerConfigToDraft,
  validateModelProviderDraft,
  validateProviderModelDraft
} from './modelDraft'
import { defaultModelConfig } from '@shared/modelConfig'
import { getModelTemplate, modelTemplates } from '@shared/modelTemplates'

const t = vi.fn((key: string, options?: Record<string, unknown>) => (
  options?.keys ? `${key}:${String(options.keys)}` : key
)) as unknown as TFunction

describe('model draft configuration', () => {
  it.each([
    { iconEmoji: '🍍' }, { icon: 'heart' as const, iconColor: 'red' as const },
    { iconData: 'data:image/svg+xml;base64,PHN2Zy8+', iconSvgTransform: { crop: { x: 0, y: 0, width: 100, height: 100 }, rotation: 90 } }
  ])('retains the complete template appearance through drafts and save payloads: %j', fields => {
    const draft = modelTemplateToDraft({ ...modelTemplates[0], iconData: '', ...fields })
    expect(buildProviderPayload(draft)).toMatchObject(fields)
  })
  it('accepts direct keys and manual variable references independently of suggestions, but rejects malformed references', () => {
    for (const apiKey of ['', 'sk-secret', '${MyCredential}', '${_VALUE_2}', '${ TEST_API_KEY }', '${9NAME}', '${provider-key}', '${中文密钥}']) {
      const draft = { ...emptyModelDraft(), apiKey }
      expect(validateModelProviderDraft(draft, t)).toBeUndefined()
      expect(buildProviderPayload(draft)?.apiKey).toBe(apiKey)
    }
    for (const apiKey of ['${}', '${A=B}', '${NAME', '${A}${B}', '${A\0B}', '${A\r\nB}']) {
      expect(validateModelProviderDraft({ ...emptyModelDraft(), apiKey }, t)).toBe('settings.api_key_reference_invalid')
    }
  })

  it('copies template icons into independent provider drafts and save payloads', () => {
    const template = modelTemplates[0]
    const draft = modelTemplateToDraft(template)
    expect(draft.iconData).toBe(template.iconData)
    expect(buildProviderPayload(draft)?.iconData).toBe(template.iconData)
    draft.iconData = ''
    expect(buildProviderPayload(draft)?.iconData).toBe('')
    expect(template.iconData).not.toBe('')
  })

  it('uses the bundled data defaults for a new model', () => {
    expect(emptyModelDraft()).toMatchObject({
      protocol: 'openai_responses',
      displayName: '',
      parametersJson: '',
      parameterPresetMode: 'protocol_default',
      capabilities: { vision: true, toolUse: true },
      stream: true,
      maxContextTokens: '256000',
      maxOutputTokens: '16000',
      contextCompressionThreshold: 0.8,
      contextCompressionEnabled: true
    })
  })

  it('reports reserved extra parameters before sending a save request', () => {
    const draft = {
      ...emptyModelDraft(),
      name: 'Strict model',
      parametersJson: JSON.stringify({ stream: false, model: 'shadow', temperature: 0.2 })
    }
    expect(validateProviderModelDraft({ ...draft, providerId: 'provider' }, t))
      .toBe('settings.model_parameters_reserved:model, stream')
  })

  it('accepts zero maximum output tokens as provider-default mode', () => {
    const draft = {
      ...emptyModelDraft(),
      name: 'Provider default',
      model: 'example-model',
      maxOutputTokens: '0'
    }

    expect(buildProviderModelPayload({ ...draft, providerId: 'provider' }))
      .toMatchObject({ maxOutputTokens: 0 })
  })

  it('round-trips the optional model display name independently from the model ID', () => {
    const draft = {
      ...emptyModelDraft(),
      providerId: 'provider',
      displayName: 'Friendly model',
      model: 'remote-model'
    }

    expect(buildProviderModelPayload(draft)).toMatchObject({
      displayName: 'Friendly model',
      model: 'remote-model'
    })
    expect(modelConfigToDraft({
      id: 'provider',
      index: 0,
      name: 'Provider',
      protocol: 'openai_chat_completions',
      baseUrl: 'https://example.com/v1',
      modelListUrl: '{base_url}/models',
      parameters: {},
      models: [{
        ...defaultModelConfig,
        id: 'model-config',
        index: 0,
        displayName: 'Friendly model',
        model: 'remote-model'
      }]
    })).toMatchObject({
      displayName: 'Friendly model',
      model: 'remote-model'
    })
  })

  it('creates a provider-only draft when no models are configured', () => {
    const draft = providerConfigToDraft({
      id: 'provider',
      index: 0,
      name: 'Empty provider',
      protocol: 'anthropic_messages',
      baseUrl: 'https://example.com',
      modelListUrl: '{base_url}/models',
      apiKey: 'secret',
      parameters: {},
      models: []
    })
    expect(draft).toMatchObject({
      providerId: 'provider',
      providerIndex: 0,
      name: 'Empty provider',
      protocol: 'anthropic_messages',
      baseUrl: 'https://example.com',
      modelListUrl: '{base_url}/models',
      apiKey: 'secret',
      model: ''
    })
    expect(draft.modelConfigId).toBeUndefined()
  })

  it('builds model parameter presets and rejects invalid preset parameters', () => {
    const draft = {
      ...emptyModelDraft(),
      providerId: 'provider',
      model: 'example-model',
      parameterPresetMode: 'custom' as const,
      parameterPresets: [{
        id: 'thinking-on',
        name: '思考开启',
        parametersJson: '{"enable_thinking":true}'
      }],
      defaultParameterPresetId: 'thinking-on'
    }
    expect(buildProviderModelPayload(draft)).toMatchObject({
      parameterPresets: [{
        id: 'thinking-on',
        name: '思考开启',
        parameters: { enable_thinking: true }
      }],
      parameterPresetMode: 'custom',
      defaultParameterPresetId: 'thinking-on'
    })
    expect(validateProviderModelDraft({
      ...draft,
      parameterPresets: [{ ...draft.parameterPresets[0], parametersJson: '{bad json}' }]
    }, t)).toBe('settings.model_parameter_preset_invalid_json')
  })

  it('accepts a default reasoning option from the active protocol', () => {
    const draft = {
      ...emptyModelDraft(),
      protocol: 'openai_chat_completions' as const,
      providerId: 'provider',
      model: 'example-model',
      parameterPresetMode: 'protocol_default' as const,
      defaultParameterPresetId: 'openai_chat_completions/reasoning-medium'
    }

    expect(buildProviderModelPayload(draft)).toMatchObject({
      parameterPresetMode: 'protocol_default',
      defaultParameterPresetId: 'openai_chat_completions/reasoning-medium'
    })
    expect(buildProviderModelPayload({
      ...draft,
      defaultParameterPresetId: 'openai_responses/reasoning-medium'
    })).toBeUndefined()
  })

  it('validates stored custom reasoning options independently from their active mode', () => {
    const draft = {
      ...emptyModelDraft(),
      providerId: 'provider',
      model: 'example-model',
      parameterPresets: [{ id: 'thinking', name: 'Thinking', parametersJson: '{bad json}' }],
      defaultParameterPresetId: 'thinking'
    }

    expect(validateProviderModelDraft(draft, t)).toBe('settings.model_parameter_preset_invalid_json')
    expect(buildProviderModelPayload(draft)).toBeUndefined()
    expect(validateProviderModelDraft({ ...draft, parametersJson: '{bad json}' }, t))
      .toBe('settings.model_parameters_invalid_json')
  })

  it('enables Bearer authentication only for the Anthropic presets that need it', () => {
    expect(emptyModelDraft().anthropicUseBearer).toBe(false)
    const enabled = modelTemplates.filter(template => buildProviderPayload(modelTemplateToDraft(template))?.anthropicUseBearer)
    expect(enabled.map(template => template.templateId).sort()).toEqual([
      'china/longcat/anthropic', 'local/sglang/anthropic', 'local/vllm/anthropic',
      'russia/polza/anthropic', 'singapore/agnes-ai/china/anthropic', 'singapore/agnes-ai/global/anthropic',
      'united-states/fireworks/fire-pass/anthropic', 'united-states/fireworks/payg-api/anthropic',
      'united-states/openrouter/anthropic'
    ])
  })

  it('uses the template connection with automatic model discovery', () => {
    const template = modelTemplates[0]
    expect(modelTemplateToDraft(template)).toMatchObject({
      name: template.name,
      protocol: template.protocol,
      baseUrl: template.baseUrl,
      modelListUrl: '',
      providerParametersJson: '',
      model: '',
      displayName: '',
      parametersJson: '',
      parameterPresetMode: 'protocol_default',
      capabilities: defaultModelConfig.capabilities,
      stream: defaultModelConfig.stream,
      maxContextTokens: String(defaultModelConfig.maxContextTokens),
      maxOutputTokens: String(defaultModelConfig.maxOutputTokens),
      contextCompressionThreshold: defaultModelConfig.contextCompressionThreshold,
      contextCompressionEnabled: defaultModelConfig.contextCompressionEnabled
    })
  })

  it.each(modelTemplates)(
    'preserves the selected $templateId connection when creating a provider', template => {
      const draft = modelTemplateToDraft(template)
      expect(buildProviderPayload(draft)).toMatchObject({
        name: template.name,
        protocol: template.protocol,
        baseUrl: template.baseUrl,
        modelListUrl: '',
        iconData: template.iconData,
        parameters: template.parameters,
      })
      const request = buildModelListRequest(draft)
      expect(request).toMatchObject({ protocol: template.protocol, baseUrl: template.baseUrl })
      if (template.templateId.startsWith('china/volcengine/agent-plan/')) {
        expect(request?.volcengineCredentials).toEqual({ volcengineAccessKeyId: '', volcengineSecretAccessKey: '' })
        expect(request).not.toHaveProperty('modelListUrl')
      } else {
        expect(request?.modelListUrl).toBe('')
        expect(request).not.toHaveProperty('volcengineCredentials')
      }
    }
  )

  it.each(['openai', 'responses', 'anthropic'])('only enables M Plan queries for the MiniMax subscription template (%s)', id => {
    const payg = modelTemplateToDraft(getModelTemplate(`china/minimax/payg-api/${id}`)!)
    const plan = modelTemplateToDraft(getModelTemplate(`china/minimax/m-plan/${id}`)!)
    expect(plan.baseUrl).toBe(id === 'anthropic' ? 'https://api.minimax.cn/anthropic' : 'https://api.minimax.cn/v1')
    expect(payg.baseUrl).toBe(plan.baseUrl)
    expect(payg.name).not.toBe(plan.name)
    expect(buildProviderPayload(payg)?.usage?.enabled).toBe(false)
    expect(buildProviderPayload(plan)?.usage?.enabled).toBe(true)
  })

  it('copies MiniMax OpenAI provider parameters without applying them to Anthropic', () => {
    const openAiTemplate = getModelTemplate('china/minimax/payg-api/openai')
    const anthropicTemplate = getModelTemplate('china/minimax/payg-api/anthropic')
    if (!openAiTemplate || !anthropicTemplate) throw new Error('Expected MiniMax provider templates.')

    expect(modelTemplateToDraft(openAiTemplate)).toMatchObject({
      providerParametersJson: JSON.stringify({ reasoning_split: true }, null, 2)
    })
    expect(modelTemplateToDraft(anthropicTemplate)).toMatchObject({
      providerParametersJson: ''
    })
  })

  it('validates and serializes provider-level parameters independently from model parameters', () => {
    const draft = {
      ...emptyModelDraft(),
      providerParametersJson: JSON.stringify({ reasoning_split: true })
    }

    expect(validateModelProviderDraft(draft, t)).toBeUndefined()
    expect(buildProviderPayload(draft)).toMatchObject({
      parameters: { reasoning_split: true }
    })
    expect(validateModelProviderDraft({
      ...draft,
      providerParametersJson: JSON.stringify({ model: 'shadow' })
    }, t)).toBe('settings.model_parameters_reserved:model')
  })

  it('keeps an empty model list URL so the main process can infer it', () => {
    expect(buildModelListRequest({
      ...emptyModelDraft(),
      baseUrl: 'https://example.com/v1',
      modelListUrl: ''
    })).toMatchObject({
      baseUrl: 'https://example.com/v1',
      modelListUrl: '',
    })
  })

})
