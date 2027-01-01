import { describe, expect, it } from 'vitest'
import type { ModelProviderConfigSave, ProviderModelConfigSave } from '@shared/types'
import type { RawModelProviderConfig, RawProviderModelConfig } from './rawAppConfig'
import {
  normalizeModelProvider,
  rawModelProviderFromSave,
  rawProviderModelFromSave,
  resolveModelConfig
} from './modelConfigMapper'

function providerSave(overrides: Partial<ModelProviderConfigSave> = {}): ModelProviderConfigSave {
  return {
    name: 'Provider',
    protocol: 'openai_chat_completions',
    baseUrl: 'https://example.com/v1',
    modelListUrl: '{base_url}/models',
    apiKey: '',
    parameters: {},
    ...overrides
  }
}

function modelSave(overrides: Partial<ProviderModelConfigSave> = {}): ProviderModelConfigSave {
  return {
    providerId: 'provider-id',
    displayName: '',
    model: 'example-model',
    parameters: {},
    parameterPresetMode: 'none',
    capabilities: { vision: true, toolUse: true },
    stream: true,
    maxContextTokens: 128_000,
    maxOutputTokens: 16_000,
    contextCompressionThreshold: 0.8,
    contextCompressionEnabled: true,
    ...overrides
  }
}

function rawModel(id = 'model-id', model = 'example-model'): RawProviderModelConfig {
  return rawProviderModelFromSave(modelSave({ model }), id, 'openai_chat_completions')
}

function rawProvider(overrides: Partial<RawModelProviderConfig> = {}): RawModelProviderConfig {
  return {
    ...rawModelProviderFromSave(providerSave(), 'provider-id'),
    models: [rawModel()],
    ...overrides
  }
}

describe('model provider configuration mapper', () => {
  it('defaults missing Bearer settings off and preserves explicit changes across protocol switches', () => {
    const initial = rawProvider({ base_url: 'https://openrouter.ai/api', protocol: 'anthropic_messages' })
    delete initial.anthropic_use_bearer
    expect(normalizeModelProvider(initial, 0).anthropicUseBearer).toBe(false)
    expect(initial).not.toHaveProperty('anthropic_use_bearer')
    const settings = providerSave({ protocol: 'anthropic_messages', baseUrl: initial.base_url, anthropicUseBearer: true })
    const enabled = rawModelProviderFromSave(settings, 'provider-id', initial)
    expect(enabled.anthropic_use_bearer).toBe(true)
    const other = rawModelProviderFromSave({ ...settings, protocol: 'openai_responses' }, 'provider-id', enabled)
    expect(other.anthropic_use_bearer).toBe(true)
    const restored = normalizeModelProvider(rawModelProviderFromSave(settings, 'provider-id', other), 0)
    expect(resolveModelConfig(restored, restored.models[0]).anthropicUseBearer).toBe(true)
    const disabled = rawModelProviderFromSave({ ...settings, anthropicUseBearer: false }, 'provider-id', enabled)
    expect(disabled.anthropic_use_bearer).toBe(false)
    expect(normalizeModelProvider(disabled, 0).anthropicUseBearer).toBe(false)
  })

  it.each([null, 0, 'false'])('rejects invalid Bearer settings on read and save (%j)', value => {
    const invalid = value as unknown as boolean
    expect(() => normalizeModelProvider(rawProvider({ anthropic_use_bearer: invalid }), 0)).toThrow('anthropic_use_bearer')
    expect(() => rawModelProviderFromSave(providerSave({ anthropicUseBearer: invalid }), 'provider-id')).toThrow('anthropicUseBearer')
  })

  it.each(['sub2api', 'newapi'] as const)('stores %s only on its provider and clears it on deployment changes', manualQuery => {
    const provider = rawProvider({ usage: { manual_query: manualQuery, enabled: false } })
    const parsed = normalizeModelProvider(provider, 0)
    expect(parsed.usage).toMatchObject({ enabled: false, manualQuery })
    expect(resolveModelConfig(parsed, parsed.models[0])).not.toHaveProperty('usage')
    const saved = rawModelProviderFromSave(providerSave({ usage: parsed.usage }), parsed.id, provider)
    expect(saved.usage).toMatchObject({ manual_query: manualQuery, enabled: false })
    const changed = rawModelProviderFromSave(providerSave({ baseUrl: 'https://other.test' }), parsed.id, saved)
    expect(changed.usage).toMatchObject({ manual_query: 'none', enabled: false })
    const moved = rawModelProviderFromSave(providerSave({ baseUrl: 'https://other.test', usage: parsed.usage }), parsed.id, saved)
    expect(moved.usage).toMatchObject({ manual_query: 'none', enabled: false })
    expect(() => normalizeModelProvider({ ...provider, usage: { manual_query: 'invalid' } } as unknown as RawModelProviderConfig, 0)).toThrow()
  })

  it('round-trips usage settings without including query credentials in execution configuration', () => {
    const initial = rawProvider({ base_url: 'https://api.deepseek.com/v1' })
    delete initial.usage
    expect(normalizeModelProvider(initial, 0).usage?.enabled).toBe(true)
    expect(initial).not.toHaveProperty('usage')
    const saved = rawModelProviderFromSave(providerSave({ baseUrl: 'https://api.deepseek.com/v1', usage: {
      enabled: false, manualQuery: 'none', glmQuery: 'plan', tencentSecretId: 'id', tencentSecretKey: 'secret', tencentShowBalance: false,
      volcengineAccessKeyId: 'ark-id', volcengineSecretAccessKey: 'ark-secret', volcengineShowBalance: false,
      bailianAccessKeyId: '', bailianAccessKeySecret: '', bailianShowBalance: true
    } }), 'provider-id', initial)
    expect(saved.usage).toMatchObject({ enabled: false, glm_query: 'plan', tencent_secret_key: 'secret', tencent_show_balance: false, bailian_show_balance: true })
    const provider = normalizeModelProvider(saved, 0)
    expect(provider.usage?.enabled).toBe(false)
    expect(provider.usage?.glmQuery).toBe('plan')
    expect(provider.usage?.bailianShowBalance).toBe(true)
    expect(provider.usage?.tencentShowBalance).toBe(false)
    expect(provider.usage).toMatchObject({ volcengineAccessKeyId: 'ark-id', volcengineSecretAccessKey: 'ark-secret', volcengineShowBalance: false })
    const resolved = resolveModelConfig(provider, provider.models[0])
    expect(resolved).not.toHaveProperty('usage')
    expect(JSON.stringify(resolved)).not.toContain('secret')
    const unsupported = rawModelProviderFromSave(providerSave({ baseUrl: 'https://custom.test/v1' }), 'provider-id', saved)
    expect(unsupported.usage?.enabled).toBe(false)
    const supportedAgain = rawModelProviderFromSave(providerSave({ baseUrl: 'https://api.deepseek.com/v1' }), 'provider-id', unsupported)
    expect(supportedAgain.usage).toMatchObject({ enabled: true, tencent_secret_key: 'secret', tencent_show_balance: false, bailian_show_balance: true })
    expect(supportedAgain.usage).toMatchObject({ volcengine_access_key_id: 'ark-id', volcengine_secret_access_key: 'ark-secret', volcengine_show_balance: false })
  })
  it('round-trips an unresolved environment reference without storing its value', () => {
    for (const apiKey of ['${NOT_CONFIGURED_YET}', '${ TEST_API_KEY }', '${9provider-token}', '${中文密钥}']) {
      const saved = rawModelProviderFromSave(providerSave({ apiKey }), 'provider-id')
      expect(saved.api_key).toBe(apiKey)
      expect(normalizeModelProvider(saved, 0).apiKey).toBe(apiKey)
    }
    expect(() => rawModelProviderFromSave(providerSave({ apiKey: '${A=B}' }), 'provider-id')).toThrow('environment reference')
  })

  it('round trips image editing information and clears it on an explicit final-image-only save', () => {
    const iconData = 'data:image/png;base64,YQ=='
    const iconImageEdit = { sourcePath: '/images/provider.svg', rotation: 90, crop: { x: -50, y: 0, width: 200, height: 100 } }
    const saved = rawModelProviderFromSave(providerSave({ iconData, iconImageEdit }), 'provider-id')
    expect(normalizeModelProvider(saved, 0).iconImageEdit).toEqual(iconImageEdit)
    expect((saved.icon_choice as { edit: { source_path: string } }).edit.source_path).toBe(iconImageEdit.sourcePath)
    expect(rawModelProviderFromSave(providerSave(), 'provider-id', saved).icon_choice).toEqual(saved.icon_choice)
    const cleared = rawModelProviderFromSave(providerSave({ iconData }), 'provider-id', saved)
    expect(cleared.icon_choice).toEqual({ type: 'image', data: iconData })
  })

  it('round-trips icons, preserves an omitted update, and supports explicit removal', () => {
    const iconData = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64')}`
    const saved = rawModelProviderFromSave(providerSave({ iconData }), 'provider-id')
    expect(saved.icon_choice).toEqual({ type: 'image', data: iconData })
    expect(normalizeModelProvider(saved, 0).iconData).toBe(iconData)
    expect(rawModelProviderFromSave(providerSave(), 'provider-id', saved).icon_choice).toEqual(saved.icon_choice)
    expect(rawModelProviderFromSave(providerSave({ iconData: '' }), 'provider-id', saved).icon_choice).toBeUndefined()
    delete saved.icon_choice
    expect(normalizeModelProvider(saved, 0).iconData).toBe('')
    expect(() => rawModelProviderFromSave(providerSave({ iconData: 'https://example.test/icon.svg' }), 'provider-id'))
      .toThrow('image')
  })

  it('replaces the entire provider appearance when selecting an emoji or vector icon', () => {
    const image = rawModelProviderFromSave(providerSave({ iconData: 'data:image/png;base64,YQ==' }), 'provider-id')
    const emoji = rawModelProviderFromSave(providerSave({ iconEmoji: '🍍' }), 'provider-id', image)
    expect(normalizeModelProvider(emoji, 0)).toMatchObject({ iconData: '', iconEmoji: '🍍' })
    const icon = rawModelProviderFromSave(providerSave({ icon: 'heart', iconColor: 'red' }), 'provider-id', emoji)
    expect(normalizeModelProvider(icon, 0)).toMatchObject({ iconData: '', iconEmoji: undefined, icon: 'heart', iconColor: 'red' })
    expect(rawModelProviderFromSave(providerSave(), 'provider-id', icon)).toMatchObject({ icon_choice: { type: 'icon', name: 'heart', color: 'red' } })
    const cleared = rawModelProviderFromSave(providerSave({ iconData: '' }), 'provider-id', icon)
    expect(normalizeModelProvider(cleared, 0)).toMatchObject({ iconData: '', iconEmoji: undefined, icon: undefined, iconColor: undefined })
  })

  it('maps provider connection fields independently from concrete models', () => {
    expect(rawModelProviderFromSave(providerSave(), 'provider-id')).toMatchObject({
      id: 'provider-id',
      name: 'Provider',
      protocol: 'openai_chat_completions',
      base_url: 'https://example.com/v1',
      model_list_url: '{base_url}/models',
      api_key: '',
      parameters: {},
      models: []
    })
  })

  it('reads a provider with retired authentication metadata and omits it on save', () => {
    const existing = { ...rawProvider(), model_list_auth: 'anthropic' }
    const provider = normalizeModelProvider(existing, 0)
    expect(provider.baseUrl).toBe(existing.base_url)
    expect(provider.models[0].model).toBe('example-model')
    expect(provider).not.toHaveProperty('modelListAuth')
    const saved = rawModelProviderFromSave(providerSave(), 'provider-id', existing)
    expect(saved).not.toHaveProperty('model_list_auth')
    expect(saved.models).toEqual(existing.models)
  })

  it('persists and restores provider-level parameters', () => {
    const saved = rawModelProviderFromSave(providerSave({
      parameters: { reasoning_split: true }
    }), 'provider-id')
    expect(saved).toMatchObject({
      parameters: { reasoning_split: true }
    })
    expect(normalizeModelProvider({ ...saved, models: [] }, 0)).toMatchObject({
      parameters: { reasoning_split: true }
    })
  })

  it('uses the explicit provider defaults when new parameter fields are absent', () => {
    const missing = rawProvider()
    delete missing.parameters

    expect(normalizeModelProvider(missing, 0)).toMatchObject({
      parameters: {}
    })
  })

  it('maps model-specific fields into a provider child', () => {
    expect(rawProviderModelFromSave(modelSave({
      parameterPresetMode: 'custom',
      parameterPresets: [{ id: 'thinking-on', name: 'Thinking on', parameters: { enable_thinking: true } }],
      defaultParameterPresetId: 'thinking-on'
    }), 'model-id', 'openai_chat_completions')).toMatchObject({
      id: 'model-id',
      display_name: '',
      model: 'example-model',
      parameter_presets: [{ id: 'thinking-on', name: 'Thinking on', parameters: { enable_thinking: true } }],
      parameter_preset_mode: 'custom',
      default_parameter_preset_id: 'thinking-on',
      max_context_tokens: 128_000,
      max_output_tokens: 16_000,
      capabilities: { vision: true, tool_use: true }
    })
  })

  it('normalizes a provider hierarchy and resolves a runtime model', () => {
    const provider = normalizeModelProvider(rawProvider(), 0)
    expect(provider.models[0]).toMatchObject({ id: 'model-id', index: 0 })
    expect(resolveModelConfig(provider, provider.models[0])).toMatchObject({
      id: 'model-id',
      providerId: 'provider-id',
      providerName: 'Provider',
      protocol: 'openai_chat_completions',
      model: 'example-model'
    })
  })

  it('requires an explicit parameter preset mode', () => {
    const model = rawModel()
    delete model.parameter_preset_mode

    expect(() => normalizeModelProvider(rawProvider({ models: [model] }), 0))
      .toThrow('parameter_preset_mode')
  })

  it('uses an empty display name when none is configured', () => {
    const model = rawModel()
    delete model.display_name

    expect(normalizeModelProvider(rawProvider({ models: [model] }), 0).models[0].displayName).toBe('')
  })

  it('allows a provider to contain no models', () => {
    expect(normalizeModelProvider(rawProvider({ models: [] }), 0).models).toEqual([])
  })

  it('requires the provider models field to be an array', () => {
    const provider = rawProvider()
    delete provider.models
    expect(() => normalizeModelProvider(provider, 0)).toThrow('must be an array')
  })

  it('allows duplicate remote model IDs within one provider', () => {
    const provider = normalizeModelProvider(rawProvider({
      models: [rawModel('first'), rawModel('second')]
    }), 0)

    expect(provider.models.map((model) => model.id)).toEqual(['first', 'second'])
    expect(provider.models.map((model) => model.model)).toEqual(['example-model', 'example-model'])
  })

  it('rejects reserved extra parameters', () => {
    expect(() => rawModelProviderFromSave(providerSave({ parameters: { max_tokens: 99 } }), 'provider-id'))
      .toThrow('reserved keys')
    expect(() => rawProviderModelFromSave(
      modelSave({ parameters: { max_tokens: 99 } }),
      'model-id',
      'openai_chat_completions'
    ))
      .toThrow('reserved keys')
  })

  it.each(['functions', 'function_call'])('rejects %s when saving and loading provider/model/preset parameters', (field) => {
    const parameters = { [field]: field === 'functions'
      ? [{ name: 'unregistered', description: 'x'.repeat(20_000), parameters: { type: 'object' } }]
      : { name: 'unregistered' } }
    const expected = `reserved keys: ${field}`
    expect(() => rawModelProviderFromSave(providerSave({ parameters }), 'provider-id')).toThrow(expected)
    expect(() => rawProviderModelFromSave(modelSave({ parameters }), 'model-id', 'openai_chat_completions')).toThrow(expected)
    expect(() => rawProviderModelFromSave(modelSave({ parameterPresetMode: 'custom',
      parameterPresets: [{ id: 'invalid', name: 'Invalid', parameters }]
    }), 'model-id', 'openai_chat_completions')).toThrow(expected)
    expect(() => normalizeModelProvider(rawProvider({ parameters }), 0)).toThrow(expected)
    expect(() => normalizeModelProvider(rawProvider({ models: [{ ...rawModel(), parameters }] }), 0)).toThrow(expected)
  })

  it('validates parameter preset names, parameters, and the default reference', () => {
    expect(() => rawProviderModelFromSave(modelSave({
      parameterPresets: [{ id: 'thinking', name: 'Thinking', parameters: { model: 'shadow' } }]
    }), 'model-id', 'openai_chat_completions')).toThrow('reserved keys')
    expect(() => rawProviderModelFromSave(modelSave({
      parameterPresetMode: 'custom',
      parameterPresets: [{ id: 'thinking', name: 'Thinking', parameters: {} }],
      defaultParameterPresetId: 'missing'
    }), 'model-id', 'openai_chat_completions')).toThrow('does not reference')
  })

  it('persists and restores a protocol default reasoning option', () => {
    const model = rawProviderModelFromSave(modelSave({
      parameterPresetMode: 'protocol_default',
      defaultParameterPresetId: 'openai_chat_completions/reasoning-medium'
    }), 'model-id', 'openai_chat_completions')

    expect(model.default_parameter_preset_id)
      .toBe('openai_chat_completions/reasoning-medium')
    expect(normalizeModelProvider(rawProvider({ models: [model] }), 0).models[0].defaultParameterPresetId)
      .toBe('openai_chat_completions/reasoning-medium')
  })

  it('rejects a protocol default reasoning option outside the active protocol', () => {
    expect(() => rawProviderModelFromSave(modelSave({
      parameterPresetMode: 'protocol_default',
      defaultParameterPresetId: 'openai_responses/reasoning-medium'
    }), 'model-id', 'openai_chat_completions')).toThrow('does not reference')
  })

  it('clears protocol defaults when the provider protocol changes', () => {
    const protocolModel = rawProviderModelFromSave(modelSave({
      parameterPresetMode: 'protocol_default',
      defaultParameterPresetId: 'openai_chat_completions/reasoning-medium'
    }), 'protocol-model', 'openai_chat_completions')
    const customModel = rawProviderModelFromSave(modelSave({
      parameterPresetMode: 'custom',
      parameterPresets: [{ id: 'custom', name: 'Custom', parameters: {} }],
      defaultParameterPresetId: 'custom'
    }), 'custom-model', 'openai_chat_completions')
    const existing = rawProvider({ models: [protocolModel, customModel] })

    const saved = rawModelProviderFromSave(
      providerSave({ protocol: 'openai_responses' }),
      'provider-id',
      existing
    )

    expect(saved.models?.[0].default_parameter_preset_id).toBeUndefined()
    expect(saved.models?.[1].default_parameter_preset_id).toBe('custom')
  })

  it('allows zero output tokens but rejects output limits at least as large as context', () => {
    expect(rawProviderModelFromSave(
      modelSave({ maxOutputTokens: 0 }),
      'model-id',
      'openai_chat_completions'
    ).max_output_tokens).toBe(0)
    expect(() => rawProviderModelFromSave(
      modelSave({ maxContextTokens: 4_000, maxOutputTokens: 4_000 }),
      'model-id',
      'openai_chat_completions'
    ))
      .toThrow('smaller')
  })

  it('keeps provider and model configuration IDs immutable', () => {
    expect(() => rawModelProviderFromSave(providerSave(), 'renamed', rawProvider())).toThrow('cannot be changed')
    expect(() => rawProviderModelFromSave(
      modelSave(),
      'renamed',
      'openai_chat_completions',
      rawModel()
    )).toThrow('cannot be changed')
  })
})


describe('optional model image rules', () => {
  it('reads missing groups without migration and round-trips explicit zero and byte basis', () => {
    const old = rawProvider()
    delete old.models![0].image_limits
    expect(normalizeModelProvider(old, 0).models[0].imageLimits).toEqual({})
    const limits = { minShortSide: 11, maxLongSide: 6000, maxPixels: 25_000_000, maxAspectRatio: 200, maxBytes: 0, maxCount: 0, byteBasis: 'base64' as const }
    const raw = rawProviderModelFromSave(modelSave({ imageLimits: limits }), 'model', 'openai_chat_completions')
    expect(raw.image_limits).toEqual({ min_short_side: 11, max_long_side: 6000, max_pixels: 25_000_000, max_aspect_ratio: 200, max_bytes: 0, max_count: 0, byte_basis: 'base64' })
    const provider = normalizeModelProvider(rawProvider({ models: [raw] }), 0)
    expect(resolveModelConfig(provider, provider.models[0]).imageLimits).toEqual(limits)
  })
  it.each([{ maxBytes: -1 }, { maxCount: 1.5 }, { minShortSide: 0 }, { maxPixels: Infinity }, { maxAspectRatio: 0.5 }, { minShortSide: 20, maxLongSide: 10 }])('rejects invalid rules %j', imageLimits => {
    expect(() => rawProviderModelFromSave(modelSave({ imageLimits }), 'model', 'openai_chat_completions')).toThrow()
  })
  it('rejects invalid persisted groups and fields rather than silently disabling limits', () => {
    for (const value of [null, [], { max_bytes: '5000' }, { byte_basis: 'kilobytes' }]) {
      const raw = rawProvider()
      raw.models![0].image_limits = value as never
      expect(() => normalizeModelProvider(raw, 0)).toThrow()
    }
  })
})

it('round trips SVG transforms and removes them with a new appearance', () => {
  const iconData = 'data:image/svg+xml;base64,PHN2Zy8+'
  const iconSvgTransform = { crop: { x: -50, y: 0, width: 200, height: 100 }, rotation: 90 }
  const saved = rawModelProviderFromSave(providerSave({ iconData, iconSvgTransform }), 'provider-id')
  expect(saved.icon_choice).toEqual({ type: 'image', data: iconData, svg_transform: iconSvgTransform })
  expect(normalizeModelProvider(saved, 0).iconSvgTransform).toEqual(iconSvgTransform)
  expect(rawModelProviderFromSave(providerSave(), 'provider-id', saved).icon_choice).toEqual(saved.icon_choice)
  expect(rawModelProviderFromSave(providerSave({ iconEmoji: '🍍' }), 'provider-id', saved).icon_choice).toEqual({ type: 'emoji', emoji: '🍍' })
})
