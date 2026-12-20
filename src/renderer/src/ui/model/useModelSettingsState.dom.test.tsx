import { diffViewSettingsFixture } from '../../../../test/diffViewSettingsFixture'
import { environmentContextFixture } from '../../../../test/environmentContextFixture'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useState, type SetStateAction } from 'react'
import type { TFunction } from 'i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppConfigSnapshot } from '@shared/types'
import { notice } from '../notice'
import { useModelSettingsState } from './useModelSettingsState'

vi.mock('../notice', () => ({
  notice: {
    dismiss: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn(),
    warning: vi.fn()
  }
}))

const modelDefaults = {
  displayName: '',
  parameters: {},
  parameterPresetMode: 'none' as const,
  capabilities: { vision: true, toolUse: true },
  stream: true,
  maxContextTokens: 128_000,
  maxOutputTokens: 16_000,
  contextCompressionThreshold: 0.8,
  contextCompressionEnabled: true
}

const config = { customTools: [],
  providers: [{
    id: 'provider-1',
    index: 0,
    name: 'Provider',
    protocol: 'openai_chat_completions',
    baseUrl: 'https://example.com/v1',
    modelListUrl: '{base_url}/models',
    parameters: {},
    models: [
      { ...modelDefaults, id: 'model-1', index: 0, model: 'existing-model' },
      { ...modelDefaults, id: 'model-2', index: 1, model: '' }
    ]
  }],
  subagents: [],
  mcpServers: [],
  settings: {
    profile: {
      assistant: { name: 'Ananas', role: '', newAvatar: null },
      user: { preferredName: '', personalInfo: '' }
    },
    speechReply: { enabled: false, voice: '', speed: 1 },
    language: 'en',
    theme: 'dark',
    showThemeInTitlebar: true,
    fontSize: 14,
    chatContentWidth: 'narrow',
    attachmentTextMaxChars: 200_000,
    attachmentTextOverflow: 'truncate',
    logLevel: 'info',
    logRetentionDays: 14,
    maxModelCallsPerRun: 100,
      runningProcessDisplay: 'expanded', showModelRounds: true,
    environmentContext: environmentContextFixture(),
    sidebarVisible: true,
    sidebarWidth: 260,
      workspacePanelWidth: 480, memoryMode: 'background', showMemoryActivityInTitlebar: true, ...diffViewSettingsFixture,
    sidebarCollapsedSections: { pinnedProjects: false, projects: false },
    projectDefaultDirectory: '', backupDir: ''
  }
} satisfies AppConfigSnapshot

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('model settings refresh', () => {
  function mount(initial: AppConfigSnapshot = config) {
    return renderHook(() => {
      const [current, setConfig] = useState<AppConfigSnapshot | undefined>(initial)
      return useModelSettingsState({ config: current, setConfig, openConfirmDialog: vi.fn(), setError: vi.fn(),
        settingsOpen: false, settingsTab: 'model', t: ((key: string) => key) as TFunction })
    })
  }

  it('reloads provider and model fields while preserving selection by ID across reordered lists', async () => {
    const updated = structuredClone(config)
    updated.providers[0].name = 'Updated provider'
    updated.providers[0].index = 1
    updated.providers[0].models.reverse().forEach((model, index) => { model.index = index; model.displayName = 'Updated model' })
    updated.providers.unshift({ ...updated.providers[0], id: 'other', index: 0, models: [] })
    vi.stubGlobal('gale', { config: { get: vi.fn().mockResolvedValue(updated) } })
    const { result } = mount()
    await act(async () => { await result.current.selectProviderModel(1) })
    await act(async () => { await result.current.refreshModels() })
    expect(result.current.editingProvider?.id).toBe('provider-1')
    expect(result.current.editingModelIndex).toBe(1)
    expect(result.current.editingProviderModelIndex).toBe(0)
    expect(result.current.modelDraft).toMatchObject({ name: 'Updated provider', modelConfigId: 'model-2', displayName: 'Updated model' })
  })

  it('waits for pending saves before loading the latest configuration', async () => {
    const saved = structuredClone(config); saved.providers[0].name = 'Saved provider'
    let complete!: (value: AppConfigSnapshot) => void
    const saveModelProvider = vi.fn(() => new Promise<AppConfigSnapshot>(resolve => { complete = resolve }))
    const get = vi.fn().mockResolvedValue(saved)
    vi.stubGlobal('gale', { config: { get, saveModelProvider } })
    const { result } = mount()
    act(() => result.current.updateModelDraft({ name: 'Saved provider' }))
    await waitFor(() => expect(saveModelProvider).toHaveBeenCalledOnce())
    let refreshing!: Promise<void>
    act(() => { refreshing = result.current.refreshModels() })
    expect(get).not.toHaveBeenCalled()
    await act(async () => { complete(saved); await refreshing })
    expect(get).toHaveBeenCalledOnce()
    expect(result.current.modelDraft.name).toBe('Saved provider')
  })

  it.each(['failed', 'invalid'])('preserves a %s provider draft instead of replacing it on refresh', async kind => {
    const get = vi.fn().mockResolvedValue(config)
    vi.stubGlobal('gale', { config: { get, saveModelProvider: vi.fn().mockRejectedValue(new Error('disk unavailable')) } })
    const { result } = mount()
    const update = kind === 'failed' ? { name: 'Unsaved name' } : { providerParametersJson: '{invalid' }
    act(() => result.current.updateModelDraft(update))
    await act(async () => { await result.current.refreshModels() })
    expect(get).not.toHaveBeenCalled()
    expect(result.current.modelDraft).toMatchObject(update)
    expect(notice.error).toHaveBeenCalled()
  })

  it('keeps the current editor after read failure and clears it when retry loads an empty list', async () => {
    const get = vi.fn().mockRejectedValueOnce(new Error('read failed')).mockResolvedValue({ ...config, providers: [] })
    vi.stubGlobal('gale', { config: { get } })
    const { result } = mount()
    await act(async () => { await result.current.refreshModels() })
    expect(result.current.modelDraft.providerId).toBe('provider-1')
    expect(notice.error).toHaveBeenCalledWith('settings.failed_refresh_models', expect.anything())
    await act(async () => { await result.current.refreshModels() })
    expect(result.current.editingProvider).toBeUndefined()
    expect(result.current.modelDraft.providerId).toBeUndefined()
  })

  it('ignores a delayed refresh after the user switches providers', async () => {
    const initial = structuredClone(config)
    initial.providers.push({ ...initial.providers[0], id: 'other', index: 1, models: [] })
    let complete!: (value: AppConfigSnapshot) => void
    const get = vi.fn(() => new Promise<AppConfigSnapshot>(resolve => { complete = resolve }))
    vi.stubGlobal('gale', { config: { get } })
    const { result } = mount(initial)
    let refreshing!: Promise<void>
    act(() => { refreshing = result.current.refreshModels() })
    await waitFor(() => expect(get).toHaveBeenCalledOnce())
    await act(async () => { await result.current.editModel(1) })
    await act(async () => { complete(config); await refreshing })
    expect(result.current.editingProvider?.id).toBe('other')
    expect(result.current.modelDraft.providerId).toBe('other')
  })
})

describe('model settings state', () => {
  it.each(['save', 'refresh', 'default'])('preserves newer non-model state when a delayed %s response publishes', async operation => {
    let complete!: (snapshot: AppConfigSnapshot) => void
    const request = vi.fn(() => new Promise<AppConfigSnapshot>(resolve => { complete = resolve }))
    vi.stubGlobal('gale', { config: { saveProviderModel: request, get: request, selectDefaultModel: request } })
    const { result } = renderHook(() => {
      const [current, setConfig] = useState<AppConfigSnapshot | undefined>(config)
      const models = useModelSettingsState({ config: current, setConfig, openConfirmDialog: vi.fn(), setError: vi.fn(),
        settingsOpen: false, settingsTab: 'model', t: ((key: string) => key) as TFunction })
      return { ...models, current, setConfig }
    })
    await waitFor(() => expect(result.current.modelDraft.modelConfigId).toBe('model-1'))
    let saving!: Promise<void>
    act(() => {
      saving = operation === 'save'
        ? result.current.saveModelDetails({ ...result.current.modelDraft, displayName: 'Saved model' })
        : operation === 'refresh' ? result.current.refreshModels() : result.current.selectDefaultModel('model-1')
    })
    await waitFor(() => expect(request).toHaveBeenCalledOnce())
    const experts = [{ id: 'new-expert' }] as AppConfigSnapshot['experts']
    const newerProviders = config.providers.map(provider => ({ ...provider, name: 'Newer provider' }))
    act(() => result.current.setConfig({ ...config, experts,
      providers: operation === 'default' ? newerProviders : config.providers,
      settings: { ...config.settings, language: 'zh-CN' } }))
    const saved = structuredClone(config) as AppConfigSnapshot
    saved.providers[0].models[0].displayName = 'Saved model'
    saved.defaultModelId = 'model-1'
    await act(async () => { complete(saved); await saving })
    expect(result.current.current?.experts).toEqual(experts)
    expect(result.current.current?.settings.language).toBe('zh-CN')
    expect(result.current.current?.defaultModelId).toBe('model-1')
    expect(result.current.current?.providers).toEqual(operation === 'default' ? newerProviders : saved.providers)
  })

  it('creates a provider without creating a placeholder model', async () => {
    let currentConfig: AppConfigSnapshot | undefined = { ...config, providers: [] }
    const createdConfig = {
      ...currentConfig,
      providers: [{ ...config.providers[0], protocol: 'openai_responses', models: [] }]
    } satisfies AppConfigSnapshot
    const setConfig = vi.fn((nextConfig: SetStateAction<AppConfigSnapshot | undefined>) => {
      currentConfig = typeof nextConfig === 'function' ? nextConfig(currentConfig) : nextConfig
    })
    const saveModelProvider = vi.fn().mockResolvedValue(createdConfig)
    vi.stubGlobal('gale', { config: { saveModelProvider } })
    const { result, rerender } = renderHook(() => useModelSettingsState({
      config: currentConfig,
      openConfirmDialog: vi.fn(),
      setConfig,
      setError: vi.fn(),
      settingsOpen: false,
      settingsTab: 'model',
      t: ((key: string) => key) as TFunction
    }))

    await act(async () => result.current.createModelDraft())
    rerender()

    expect(saveModelProvider).toHaveBeenCalledWith(expect.objectContaining({
      id: undefined,
      name: 'settings.new_provider_name',
      protocol: 'openai_responses'
    }))
    expect(currentConfig).toEqual(createdConfig)
    await waitFor(() => expect(result.current.modelDraft.providerId).toBe('provider-1'))
    expect(result.current.modelDraft.protocol).toBe('openai_responses')
    expect(result.current.modelDraft.modelConfigId).toBeUndefined()
    expect(result.current.editingProvider?.models).toEqual([])
    expect(notice.error).not.toHaveBeenCalled()
  })

  it('persists MiniMax OpenAI template parameters on the provider', async () => {
    const emptyConfig: AppConfigSnapshot = { ...config, providers: [] }
    const createdConfig = {
      ...emptyConfig,
      providers: [{
        ...config.providers[0],
        name: 'MiniMax',
        baseUrl: 'https://api.minimax.cn/v1',
        modelListUrl: 'https://api.minimax.cn/v1/models',
        parameters: { reasoning_split: true },
        models: []
      }]
    } satisfies AppConfigSnapshot
    const saveModelProvider = vi.fn().mockResolvedValue(createdConfig)
    vi.stubGlobal('gale', { config: { saveModelProvider } })
    const { result } = renderHook(() => useModelSettingsState({
      config: emptyConfig,
      openConfirmDialog: vi.fn(),
      setConfig: vi.fn(),
      setError: vi.fn(),
      settingsOpen: false,
      settingsTab: 'model',
      t: ((key: string) => key) as TFunction
    }))

    await act(async () => result.current.createModelDraft('china/minimax/payg-api/openai'))

    expect(saveModelProvider).toHaveBeenCalledWith(expect.objectContaining({
      protocol: 'openai_chat_completions',
      usage: expect.objectContaining({ enabled: false }),
      parameters: { reasoning_split: true }
    }))
  })

  it('edits and saves a provider that has no model configurations', async () => {
    const emptyProviderConfig = {
      ...config,
      providers: [{ ...config.providers[0], models: [] }]
    } satisfies AppConfigSnapshot
    const savedConfig = {
      ...emptyProviderConfig,
      providers: [{ ...emptyProviderConfig.providers[0], name: 'Renamed provider' }]
    } satisfies AppConfigSnapshot
    const saveModelProvider = vi.fn().mockResolvedValue(savedConfig)
    vi.stubGlobal('gale', { config: { saveModelProvider } })
    const { result } = renderHook(() => useModelSettingsState({
      config: emptyProviderConfig,
      openConfirmDialog: vi.fn(),
      setConfig: vi.fn(),
      setError: vi.fn(),
      settingsOpen: false,
      settingsTab: 'model',
      t: ((key: string) => key) as TFunction
    }))

    await waitFor(() => expect(result.current.editingProvider?.id).toBe('provider-1'))
    expect(result.current.modelDraft.providerId).toBe('provider-1')
    expect(result.current.modelDraft.modelConfigId).toBeUndefined()

    act(() => result.current.updateModelDraft({ name: 'Renamed provider' }))

    await waitFor(() => expect(saveModelProvider).toHaveBeenCalledWith(expect.objectContaining({
      id: 'provider-1',
      name: 'Renamed provider'
    })))
    await waitFor(() => expect(result.current.modelDraft.name).toBe('Renamed provider'))
    expect(result.current.modelDraft.modelConfigId).toBeUndefined()
  })

  it('saves model list URL as a provider change', async () => {
    const savedConfig = {
      ...config,
      providers: [{ ...config.providers[0], modelListUrl: 'https://api.anthropic.com/v1/models' }]
    } satisfies AppConfigSnapshot
    const saveModelProvider = vi.fn().mockResolvedValue(savedConfig)
    vi.stubGlobal('gale', { config: { saveModelProvider } })
    const { result } = renderHook(() => useModelSettingsState({
      config,
      openConfirmDialog: vi.fn(),
      setConfig: vi.fn(),
      setError: vi.fn(),
      settingsOpen: false,
      settingsTab: 'model',
      t: ((key: string) => key) as TFunction
    }))

    await waitFor(() => expect(result.current.editingProvider?.id).toBe('provider-1'))
    act(() => result.current.updateModelDraft({ modelListUrl: 'https://api.anthropic.com/v1/models' }))

    await waitFor(() => expect(saveModelProvider).toHaveBeenCalledWith(expect.objectContaining({
      id: 'provider-1',
      modelListUrl: 'https://api.anthropic.com/v1/models'
    })))
    await waitFor(() => expect(result.current.modelDraft.modelListUrl).toBe('https://api.anthropic.com/v1/models'))
  })

  it('saves provider parameters independently from the selected model', async () => {
    const savedConfig = {
      ...config,
      providers: [{
        ...config.providers[0],
        parameters: { reasoning_split: true }
      }]
    } satisfies AppConfigSnapshot
    const saveModelProvider = vi.fn().mockResolvedValue(savedConfig)
    const saveProviderModel = vi.fn()
    vi.stubGlobal('gale', { config: { saveModelProvider, saveProviderModel } })
    const { result } = renderHook(() => useModelSettingsState({
      config,
      openConfirmDialog: vi.fn(),
      setConfig: vi.fn(),
      setError: vi.fn(),
      settingsOpen: false,
      settingsTab: 'model',
      t: ((key: string) => key) as TFunction
    }))

    await waitFor(() => expect(result.current.editingProvider?.id).toBe('provider-1'))
    act(() => result.current.updateModelDraft({
      providerParametersJson: JSON.stringify({ reasoning_split: true })
    }))

    await waitFor(() => expect(saveModelProvider).toHaveBeenCalledWith(expect.objectContaining({
      id: 'provider-1',
      parameters: { reasoning_split: true }
    })))
    expect(saveProviderModel).not.toHaveBeenCalled()
  })

  it('returns to a provider-only draft after deleting its last model', async () => {
    const singleModelConfig = {
      ...config,
      providers: [{ ...config.providers[0], models: [config.providers[0].models[0]] }]
    } satisfies AppConfigSnapshot
    const emptiedConfig = {
      ...singleModelConfig,
      providers: [{ ...singleModelConfig.providers[0], models: [] }]
    } satisfies AppConfigSnapshot
    const openConfirmDialog = vi.fn()
    let currentConfig: AppConfigSnapshot | undefined = singleModelConfig
    const setConfig = vi.fn((nextConfig: SetStateAction<AppConfigSnapshot | undefined>) => {
      currentConfig = typeof nextConfig === 'function' ? nextConfig(currentConfig) : nextConfig
    })
    const deleteProviderModel = vi.fn().mockResolvedValue(emptiedConfig)
    vi.stubGlobal('gale', { config: { deleteProviderModel } })
    const { result, rerender } = renderHook(() => useModelSettingsState({
      config: currentConfig,
      openConfirmDialog,
      setConfig,
      setError: vi.fn(),
      settingsOpen: false,
      settingsTab: 'model',
      t: ((key: string) => key) as TFunction
    }))

    await waitFor(() => expect(result.current.editingProvider?.id).toBe('provider-1'))
    await act(async () => {
      expect(await result.current.selectProviderModel(0)).toBe(true)
      expect(await result.current.deleteSelectedProviderModel()).toBe(true)
    })
    const request = openConfirmDialog.mock.calls[0]?.[0]
    expect(request).toBeDefined()
    await act(async () => request.onConfirm())
    rerender()

    expect(deleteProviderModel).toHaveBeenCalledWith('provider-1', 'model-1')
    expect(currentConfig).toEqual(emptiedConfig)
    await waitFor(() => expect(result.current.modelDraft.modelConfigId).toBeUndefined())
    expect(result.current.modelDraft.providerId).toBe('provider-1')
    expect(result.current.editingProviderModelIndex).toBeUndefined()
  })

  it('adds selected model candidates in one request', async () => {
    const addedModels = [
      ...config.providers[0].models,
      { ...modelDefaults, id: 'model-3', index: 2, model: 'batch-a' },
      { ...modelDefaults, id: 'model-4', index: 3, model: 'batch-b' }
    ]
    const addedConfig = {
      ...config,
      providers: [{ ...config.providers[0], models: addedModels }]
    } satisfies AppConfigSnapshot
    const addProviderModels = vi.fn().mockResolvedValue(addedConfig)
    vi.stubGlobal('gale', { config: { addProviderModels } })
    let currentConfig: AppConfigSnapshot | undefined = config
    const setConfig = vi.fn((update: SetStateAction<AppConfigSnapshot | undefined>) => {
      currentConfig = typeof update === 'function' ? update(currentConfig) : update
    })
    const { result } = renderHook(() => useModelSettingsState({
      config,
      openConfirmDialog: vi.fn(),
      setConfig,
      setError: vi.fn(),
      settingsOpen: false,
      settingsTab: 'model',
      t: ((key: string) => key) as TFunction
    }))

    await waitFor(() => expect(result.current.editingProvider?.id).toBe('provider-1'))
    await act(async () => {
      expect(await result.current.addProviderModels(['batch-a', 'batch-b', 'batch-a'])).toBe(true)
    })

    expect(addProviderModels).toHaveBeenCalledOnce()
    expect(addProviderModels.mock.calls[0][0].map((model: { model: string }) => model.model))
      .toEqual(['batch-a', 'batch-b'])
    expect(currentConfig).toEqual(addedConfig)
    expect(notice.success).toHaveBeenCalledWith(
      'settings.models_added',
      { id: 'settings-model-status' }
    )
  })

  it('releases the navigation lock after a validation failure', async () => {
    const saveModelProvider = vi.fn()
    vi.stubGlobal('gale', { config: { saveModelProvider } })
    const { result } = renderHook(() => useModelSettingsState({
      config,
      openConfirmDialog: vi.fn(),
      setConfig: vi.fn(),
      setError: vi.fn(),
      settingsOpen: false,
      settingsTab: 'model',
      t: ((key: string) => key) as TFunction
    }))

    await waitFor(() => expect(result.current.editingProvider?.id).toBe('provider-1'))
    await act(async () => {
      expect(await result.current.selectProviderModel(1)).toBe(true)
    })

    act(() => result.current.updateModelDraft({
      providerParametersJson: '{bad json}'
    }))
    await waitFor(() => expect(notice.error).toHaveBeenCalledWith(
      'settings.model_parameters_invalid_json',
      { id: 'settings-model-status' }
    ))

    await act(async () => {
      expect(await result.current.selectProviderModel(0)).toBe(true)
    })
    expect(result.current.modelDraft.model).toBe('existing-model')
    expect(saveModelProvider).not.toHaveBeenCalled()
  })

  it.each([{ iconData: '', iconEmoji: '🍍' }, { iconData: '', icon: 'heart', iconColor: 'red' }] as const)('restores the failed provider draft and appearance after switching back: %j', async appearance => {
    const initial: AppConfigSnapshot = structuredClone(config)
    initial.providers[0].protocol = 'anthropic_messages'
    initial.providers[0].anthropicUseBearer = true
    initial.providers.push({ ...initial.providers[0], id: 'provider-2', index: 1, name: 'Other provider' })
    const saved = structuredClone(initial)
    saved.providers[0].name = 'Changed provider'
    Object.assign(saved.providers[0], appearance, { anthropicUseBearer: false })
    const saveModelProvider = vi.fn().mockRejectedValueOnce(new Error('save failed')).mockResolvedValue(saved)
    vi.stubGlobal('gale', { config: { saveModelProvider } })
    const { result } = renderHook(() => useModelSettingsState({
      config: initial,
      openConfirmDialog: vi.fn(),
      setConfig: vi.fn(),
      setError: vi.fn(),
      settingsOpen: false,
      settingsTab: 'model',
      t: ((key: string) => key) as TFunction
    }))

    await waitFor(() => expect(result.current.editingProvider?.id).toBe('provider-1'))
    expect(result.current.modelDraft.anthropicUseBearer).toBe(true)
    act(() => result.current.updateModelDraft({ name: 'Changed provider', ...appearance, anthropicUseBearer: false }))
    await waitFor(() => expect(notice.error).toHaveBeenCalledWith(
      'settings.failed_save_model',
      expect.objectContaining({ id: 'settings-model-status' })
    ))

    await act(async () => {
      expect(await result.current.ensureModelDraftCanLeave()).toBe(true)
      expect(await result.current.selectProviderModel(1)).toBe(true)
    })
    expect(result.current.modelDraft.name).toBe('Changed provider')
    await act(async () => { await result.current.editModel(1) })
    expect(result.current.modelDraft.name).toBe('Other provider')
    await act(async () => { await result.current.editModel(0) })
    expect(result.current.modelDraft.name).toBe('Changed provider')
    expect(result.current.modelDraft).toMatchObject({ ...appearance, anthropicUseBearer: false })
    expect(saveModelProvider).toHaveBeenCalledOnce()
    const action = vi.mocked(notice.error).mock.calls.at(-1)?.[1]?.action as unknown as { onClick: () => void }
    await act(async () => action.onClick())
    await waitFor(() => expect(saveModelProvider).toHaveBeenCalledTimes(2))
    expect(saveModelProvider).toHaveBeenLastCalledWith(expect.objectContaining({ ...appearance, anthropicUseBearer: false }))
    await act(async () => { expect(await result.current.selectProviderModel(1)).toBe(true) })
  })
  it('saves all model fields in one request and leaves the original state intact on failure', async () => {
    const savedConfig = structuredClone(config)
    Object.assign(savedConfig.providers[0].models[0], { displayName: 'Saved', stream: false })
    const saveProviderModel = vi.fn().mockRejectedValueOnce(new Error('disk unavailable')).mockResolvedValue(savedConfig)
    let currentConfig: AppConfigSnapshot | undefined = config
    const setConfig = vi.fn((update: SetStateAction<AppConfigSnapshot | undefined>) => {
      currentConfig = typeof update === 'function' ? update(currentConfig) : update
    })
    vi.stubGlobal('gale', { config: { saveProviderModel } })
    const { result } = renderHook(() => useModelSettingsState({
      config, openConfirmDialog: vi.fn(), setConfig, setError: vi.fn(),
      settingsOpen: false, settingsTab: 'model', t: ((key: string) => key) as TFunction
    }))
    await waitFor(() => expect(result.current.modelDraft.modelConfigId).toBe('model-1'))
    const original = result.current.modelDraft
    const draft = { ...original, displayName: 'Saved', stream: false }
    await act(async () => {
      await expect(result.current.saveModelDetails(draft)).rejects.toThrow('disk unavailable')
    })
    expect(result.current.modelDraft).toEqual(original)
    expect(setConfig).not.toHaveBeenCalled()
    await act(async () => { await result.current.saveModelDetails(draft) })
    expect(saveProviderModel).toHaveBeenCalledTimes(2)
    expect(saveProviderModel).toHaveBeenLastCalledWith(expect.objectContaining({
      id: 'model-1', providerId: 'provider-1', displayName: 'Saved', stream: false
    }))
    expect(result.current.modelDraft.displayName).toBe('Saved')
    expect(setConfig).toHaveBeenCalledOnce()
    expect(currentConfig).toEqual(savedConfig)
  })

  it('validates the entire draft before making a save request', async () => {
    const saveProviderModel = vi.fn()
    vi.stubGlobal('gale', { config: { saveProviderModel } })
    const { result } = renderHook(() => useModelSettingsState({
      config, openConfirmDialog: vi.fn(), setConfig: vi.fn(), setError: vi.fn(),
      settingsOpen: false, settingsTab: 'model', t: ((key: string) => key) as TFunction
    }))
    await waitFor(() => expect(result.current.modelDraft.modelConfigId).toBe('model-1'))
    await expect(result.current.saveModelDetails({ ...result.current.modelDraft, parametersJson: '{bad' }))
      .rejects.toThrow('settings.model_parameters_invalid_json')
    expect(saveProviderModel).not.toHaveBeenCalled()
    expect(result.current.modelDraft.parametersJson).toBe('')
  })

})
