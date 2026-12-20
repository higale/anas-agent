import { changeUsageEndpoint } from '@shared/usageMeter'
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { TFunction } from 'i18next'
import type { AppConfigSnapshot, ModelProviderConfigDetail } from '@shared/types'
import { getModelTemplate } from '@shared/modelTemplates'
import type { ConfirmDialogRequest } from '../dialogs/AppDialogs'
import { notice } from '../notice'
import type { SettingsTab } from '../settings/settingsTabs'
import { useQueuedAutosave } from '../useQueuedAutosave'
import { mergeDefaultModelConfig, mergeModelConfig } from '../appConfigState'
import {
  buildProviderModelPayload,
  buildProviderPayload,
  emptyModelDraft,
  modelConfigToDraft as savedModelConfigToDraft,
  modelTemplateToDraft,
  providerConfigToDraft as savedProviderConfigToDraft,
  validateModelProviderDraft,
  validateProviderModelDraft
} from './modelDraft'
import type { ModelDraft } from './modelDraft'
import { useModelCandidates } from './useModelCandidates'

type ProviderDraftFields = Pick<ModelDraft,
  'name' | 'iconData' | 'iconImageEdit' | 'iconSvgTransform' | 'iconEmoji' | 'icon' | 'iconColor' | 'protocol' | 'baseUrl' | 'modelListUrl' | 'apiKey' | 'anthropicUseBearer' | 'usage' | 'providerParametersJson'>

function providerDraftFields(draft: ModelDraft): ProviderDraftFields {
  const { name, iconData, iconSvgTransform, iconImageEdit, iconEmoji, icon, iconColor, protocol, baseUrl, modelListUrl, apiKey, anthropicUseBearer, usage, providerParametersJson } = draft
  return { name, iconData, iconSvgTransform, iconImageEdit, iconEmoji, icon, iconColor, protocol, baseUrl, modelListUrl, apiKey, anthropicUseBearer, usage, providerParametersJson }
}

interface UseModelSettingsStateOptions {
  config: AppConfigSnapshot | undefined
  openConfirmDialog: (request: ConfirmDialogRequest) => void
  setConfig: Dispatch<SetStateAction<AppConfigSnapshot | undefined>>
  setError: (message: string | undefined) => void
  settingsOpen: boolean
  settingsTab: SettingsTab
  t: TFunction
}

export function useModelSettingsState({
  config,
  openConfirmDialog,
  setConfig,
  setError,
  settingsOpen,
  settingsTab,
  t
}: UseModelSettingsStateOptions) {
  const [editingModelIndex, setEditingModelIndex] = useState<number | undefined>()
  const [editingProviderModelIndex, setEditingProviderModelIndex] = useState<number | undefined>()
  const [modelDraft, setModelDraft] = useState<ModelDraft>(() => emptyModelDraft())
  const [modelDirty, setModelDirty] = useState(false)
  const modelDraftRef = useRef<ModelDraft>(emptyModelDraft())
  const modelListRef = useRef<HTMLDivElement | null>(null)
  const modelDirtyRef = useRef(false)
  const modelAutosave = useQueuedAutosave()
  const configRef = useRef(config)
  configRef.current = config
  function publishModels(saved: AppConfigSnapshot): void {
    configRef.current = mergeModelConfig(configRef.current, saved)
    setConfig(current => mergeModelConfig(current, saved))
  }
  const failedProviderDrafts = useRef(new Map<string, ProviderDraftFields>())
  const withFailedProviderDraft = useCallback((draft: ModelDraft): ModelDraft => ({
    ...draft, ...failedProviderDrafts.current.get(draft.providerId ?? '')
  }), [])
  const providerConfigToDraft = useCallback((...args: Parameters<typeof savedProviderConfigToDraft>) => (
    withFailedProviderDraft(savedProviderConfigToDraft(...args))
  ), [withFailedProviderDraft])
  const modelConfigToDraft = useCallback((...args: Parameters<typeof savedModelConfigToDraft>) => (
    withFailedProviderDraft(savedModelConfigToDraft(...args))
  ), [withFailedProviderDraft])
  const modelNoticeId = 'settings-model-status'
  const { modelCandidates, modelListLoading, refreshModelCandidates } = useModelCandidates(
    modelDraft, settingsOpen && settingsTab === 'model', t
  )

  useEffect(() => {
    modelDraftRef.current = modelDraft
  }, [modelDraft])

  useEffect(() => {
    if (!config || modelDirty) return
    const provider = editingModelIndex === undefined ? undefined : config.providers[editingModelIndex]
    if (provider) {
      const selectedModel = editingProviderModelIndex === undefined
        ? undefined
        : provider.models[editingProviderModelIndex]
      const model = selectedModel ?? provider.models[0]
      if (editingProviderModelIndex !== undefined && !selectedModel) setEditingProviderModelIndex(undefined)
      if (modelDraftRef.current.providerId === provider.id && modelDraftRef.current.modelConfigId === model?.id) return
      const draft = providerConfigToDraft(provider, model)
      modelDraftRef.current = draft
      setModelDraft(draft)
      setModelDirtyState(false)
      return
    }
    const fallback = config.providers.find((candidate) => (
      candidate.models.some((model) => model.id === config.defaultModelId)
    )) ?? config.providers[0]
    if (fallback) {
      setEditingModelIndex(fallback.index)
      setEditingProviderModelIndex(undefined)
      return
    }
    setEditingModelIndex(undefined)
    setEditingProviderModelIndex(undefined)
    const draft = emptyModelDraft()
    modelDraftRef.current = draft
    setModelDraft(draft)
    setModelDirtyState(false)
  }, [config, editingModelIndex, editingProviderModelIndex, modelDirty, providerConfigToDraft])

  useEffect(() => {
    if (settingsTab !== 'model' || editingModelIndex === undefined) return
    const frame = window.requestAnimationFrame(() => {
      modelListRef.current
        ?.querySelector<HTMLElement>(`[data-model-index="${editingModelIndex}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [config?.providers.length, editingModelIndex, settingsTab])

  function setModelDirtyState(value: boolean): void {
    modelDirtyRef.current = value
    setModelDirty(value)
  }

  async function ensureModelDraftCanLeave(): Promise<boolean> {
    if (!modelDirtyRef.current) return true
    await modelAutosave.waitForIdle()
    return true
  }

  function showProviderSaveFailure(providerId: string): void {
    notice.error(t('settings.failed_save_model'), {
      id: modelNoticeId, duration: Infinity,
      action: { label: t('common.retry'), onClick: () => {
        if (modelDraftRef.current.providerId === providerId && failedProviderDrafts.current.has(providerId)) {
          void saveProviderDraftImmediately(modelDraftRef.current)
        }
      } }
    })
  }

  async function selectDefaultModel(modelConfigId: string | null): Promise<void> {
    if ((config?.defaultModelId ?? null) === modelConfigId) return
    setError(undefined)
    try {
      const saved = await window.gale.config.selectDefaultModel(modelConfigId)
      configRef.current = mergeDefaultModelConfig(configRef.current, saved)
      setConfig(current => mergeDefaultModelConfig(current, saved))
    } catch {
      setError(t('settings.failed_select_model'))
    }
  }

  async function editModel(index: number): Promise<void> {
    if (!(await ensureModelDraftCanLeave())) return
    const provider = configRef.current?.providers[index]
    const model = provider?.models[0]
    if (!provider) return
    modelAutosave.revise(`provider:${provider.id}`)
    setEditingModelIndex(index)
    setEditingProviderModelIndex(undefined)
    const draft = providerConfigToDraft(provider, model)
    modelDraftRef.current = draft
    setModelDraft(draft)
    setModelDirtyState(false)
    if (failedProviderDrafts.current.has(provider.id)) showProviderSaveFailure(provider.id)
    else notice.dismiss(modelNoticeId)
  }

  async function refreshModels(): Promise<void> {
    await modelAutosave.waitForIdle()
    const current = modelDraftRef.current
    if (current.providerId && failedProviderDrafts.current.has(current.providerId)) {
      showProviderSaveFailure(current.providerId)
      return
    }
    const validationError = current.providerId && validateModelProviderDraft(current, t)
    if (validationError) { notice.error(validationError, { id: modelNoticeId }); return }
    try {
      const nextConfig = await window.gale.config.get()
      if (modelDraftRef.current !== current) return
      const provider = nextConfig.providers.find(item => item.id === current.providerId)
        ?? nextConfig.providers.find(item => item.models.some(model => model.id === nextConfig.defaultModelId))
        ?? nextConfig.providers[0]
      const model = provider?.models.find(item => item.id === current.modelConfigId) ?? provider?.models[0]
      const draft = provider ? providerConfigToDraft(provider, model) : emptyModelDraft()
      publishModels(nextConfig)
      setEditingModelIndex(provider?.index)
      setEditingProviderModelIndex(provider?.id === current.providerId && editingProviderModelIndex !== undefined ? model?.index : undefined)
      modelDraftRef.current = draft
      setModelDraft(draft)
      setModelDirtyState(false)
      if (provider && failedProviderDrafts.current.has(provider.id)) showProviderSaveFailure(provider.id)
      else notice.dismiss(modelNoticeId)
    } catch {
      if (modelDraftRef.current === current) notice.error(t('settings.failed_refresh_models'), { id: modelNoticeId })
    }
  }

  async function selectProviderModel(index: number): Promise<boolean> {
    if (!(await ensureModelDraftCanLeave())) return false
    const provider = editingModelIndex === undefined ? undefined : configRef.current?.providers[editingModelIndex]
    const model = provider?.models[index]
    if (!provider || !model) return false
    setEditingProviderModelIndex(index)
    const draft = modelConfigToDraft(provider, model)
    modelDraftRef.current = draft
    setModelDraft(draft)
    setModelDirtyState(false)
    return true
  }

  async function createModelDraft(templateId?: string): Promise<void> {
    if (!(await ensureModelDraftCanLeave())) return
    const template = templateId ? getModelTemplate(templateId) : undefined
    const draft = template
      ? modelTemplateToDraft(template)
      : { ...emptyModelDraft(), name: t('settings.new_provider_name') }
    try {
      const payload = buildProviderPayload(draft)
      if (!payload) throw new Error('Provider parameters are invalid.')
      const nextConfig = await window.gale.config.saveModelProvider(payload)
      const provider = nextConfig.providers.at(-1)
      if (!provider) throw new Error('Created provider is missing from the returned config.')
      const savedDraft = providerConfigToDraft(provider)
      publishModels(nextConfig)
      setEditingModelIndex(provider.index)
      setEditingProviderModelIndex(undefined)
      modelDraftRef.current = savedDraft
      setModelDraft(savedDraft)
      setModelDirtyState(false)
    } catch {
      notice.error(t('settings.failed_create_model'), { id: modelNoticeId })
    }
  }

  async function addProviderModels(modelIds: string[]): Promise<boolean> {
    if (!(await ensureModelDraftCanLeave())) return false
    const providerId = modelDraftRef.current.providerId
    if (!providerId) return false
    const uniqueModelIds = Array.from(new Set(modelIds.map((model) => model.trim()).filter(Boolean)))
    if (uniqueModelIds.length === 0) return false
    const payloads = uniqueModelIds.flatMap((model) => {
      const payload = buildProviderModelPayload({ ...emptyModelDraft(), providerId, model })
      return payload ? [payload] : []
    })
    if (payloads.length === 0) return false
    try {
      const nextConfig = await window.gale.config.addProviderModels(payloads)
      const provider = nextConfig.providers.find((candidate) => candidate.id === providerId)
      const model = provider?.models.at(-1)
      if (!provider || !model) return false
      const draft = modelConfigToDraft(provider, model)
      publishModels(nextConfig)
      setEditingModelIndex(provider.index)
      setEditingProviderModelIndex(model.index)
      modelDraftRef.current = draft
      setModelDraft(draft)
      setModelDirtyState(false)
      notice.success(t('settings.models_added', { count: payloads.length }), { id: modelNoticeId })
      return true
    } catch {
      notice.error(t('settings.failed_create_model'), { id: modelNoticeId })
      return false
    }
  }

  function updateModelDraft(update: Partial<ModelDraft>): void {
    const nextDraft = { ...modelDraftRef.current, ...update }
    if (update.baseUrl !== undefined) nextDraft.usage = changeUsageEndpoint(modelDraftRef.current.usage, modelDraftRef.current.baseUrl, update.baseUrl)
    modelDraftRef.current = nextDraft
    if (nextDraft.providerId && failedProviderDrafts.current.has(nextDraft.providerId)) {
      failedProviderDrafts.current.set(nextDraft.providerId, providerDraftFields(nextDraft))
    }
    setModelDraft(nextDraft)
    void saveProviderDraftImmediately(nextDraft)
  }

  async function saveModelDetails(draft: ModelDraft): Promise<void> {
    const validationError = validateProviderModelDraft(draft, t)
    if (validationError) throw new Error(validationError)
    const payload = buildProviderModelPayload(draft)
    if (!payload) throw new Error(t('settings.failed_save_model'))
    await modelAutosave.waitForIdle()
    const nextConfig = await window.gale.config.saveProviderModel(payload)
    const provider = nextConfig.providers.find((candidate) => candidate.id === draft.providerId)
    const model = draft.modelConfigId
      ? provider?.models.find((candidate) => candidate.id === draft.modelConfigId)
      : provider?.models.at(-1)
    if (!provider || !model) throw new Error(t('settings.failed_save_model'))
    const savedDraft = modelConfigToDraft(provider, model)
    publishModels(nextConfig)
    setEditingModelIndex(provider.index)
    setEditingProviderModelIndex(model.index)
    modelDraftRef.current = savedDraft
    setModelDraft(savedDraft)
    setModelDirtyState(false)
  }

  async function saveProviderDraftImmediately(draft: ModelDraft): Promise<void> {
    if (!draft.providerId) return
    const revision = modelAutosave.revise(`provider:${draft.providerId}`)
    setModelDirtyState(true)
    const validationError = validateModelProviderDraft(draft, t)
    if (validationError) {
      notice.error(validationError, { id: modelNoticeId })
      await modelAutosave.waitForIdle()
      if (modelAutosave.isCurrent(revision)) setModelDirtyState(false)
      return
    }
    const payload = buildProviderPayload(draft)
    if (!payload) return
    await modelAutosave.enqueue(revision, async (request) => {
      try {
        const nextConfig = await window.gale.config.saveModelProvider(payload)
        if (!request.isCurrent()) return
        failedProviderDrafts.current.delete(draft.providerId!)
        publishModels(nextConfig)
        notice.dismiss(modelNoticeId)
        const provider = nextConfig.providers.find((candidate) => candidate.id === draft.providerId)
        if (!provider) throw new Error('Saved provider is missing from the returned config.')
        const requestedModel = provider.models.find((candidate) => candidate.id === draft.modelConfigId)
        const savedDraft = providerConfigToDraft(provider, requestedModel)
        setEditingModelIndex(provider.index)
        setEditingProviderModelIndex((current) => current === undefined ? undefined : requestedModel?.index)
        modelDraftRef.current = savedDraft
        setModelDraft(savedDraft)
        setModelDirtyState(false)
      } catch {
        if (request.isCurrent()) {
          failedProviderDrafts.current.set(draft.providerId!, providerDraftFields(draft))
          setModelDirtyState(false)
          showProviderSaveFailure(draft.providerId!)
        }
      }
    })
  }

  async function deleteEditingModel(): Promise<void> {
    const provider = editingModelIndex === undefined ? undefined : config?.providers[editingModelIndex]
    if (!provider) return
    openConfirmDialog({
      title: t('settings.delete_provider_title', { name: provider.name }),
      description: t('settings.cannot_be_undone'),
      confirmText: t('common.delete'),
      variant: 'danger',
      onConfirm: async () => {
        try {
          modelAutosave.revise(`provider:delete:${provider.id}`)
          await modelAutosave.waitForIdle()
          const nextConfig = await window.gale.config.deleteModelProvider(provider.id)
          failedProviderDrafts.current.delete(provider.id)
          notice.dismiss(modelNoticeId)
          const nextProvider = nextConfig.providers[Math.min(provider.index, nextConfig.providers.length - 1)]
          const nextModel = nextProvider?.models[0]
          const draft = nextProvider ? providerConfigToDraft(nextProvider, nextModel) : emptyModelDraft()
          publishModels(nextConfig)
          setEditingModelIndex(nextProvider?.index)
          setEditingProviderModelIndex(undefined)
          modelDraftRef.current = draft
          setModelDraft(draft)
          setModelDirtyState(false)
        } catch {
          notice.error(t('settings.failed_delete_model'), { id: modelNoticeId })
        }
      }
    })
  }

  async function deleteSelectedProviderModel(): Promise<boolean> {
    if (!(await ensureModelDraftCanLeave())) return false
    const draft = modelDraftRef.current
    if (!draft.providerId || !draft.modelConfigId) return false
    const provider = config?.providers.find((candidate) => candidate.id === draft.providerId)
    if (!provider) return false
    openConfirmDialog({
      title: t('settings.delete_model_title', { name: draft.model || t('settings.this_model') }),
      description: t('settings.cannot_be_undone'),
      confirmText: t('common.delete'),
      variant: 'danger',
      onConfirm: async () => {
        try {
          const nextConfig = await window.gale.config.deleteProviderModel(draft.providerId!, draft.modelConfigId!)
          const nextProvider = nextConfig.providers.find((candidate) => candidate.id === draft.providerId)
          const nextModel = nextProvider?.models[Math.min(draft.modelIndex ?? 0, (nextProvider?.models.length ?? 1) - 1)]
          if (!nextProvider) return
          const nextDraft = providerConfigToDraft(nextProvider, nextModel)
          publishModels(nextConfig)
          setEditingProviderModelIndex(nextModel?.index)
          modelDraftRef.current = nextDraft
          setModelDraft(nextDraft)
          setModelDirtyState(false)
        } catch {
          notice.error(t('settings.failed_delete_model'), { id: modelNoticeId })
        }
      }
    })
    return true
  }

  async function moveEditingModel(direction: -1 | 1): Promise<void> {
    const provider = editingModelIndex === undefined ? undefined : config?.providers[editingModelIndex]
    if (!provider || !(await ensureModelDraftCanLeave())) return
    try {
      const nextConfig = await window.gale.config.moveModelProvider(provider.id, direction)
      const nextProvider = nextConfig.providers.find((candidate) => candidate.id === provider.id)
      const model = nextProvider?.models.find((candidate) => candidate.id === modelDraftRef.current.modelConfigId)
      if (!nextProvider) return
      const draft = providerConfigToDraft(nextProvider, model)
      publishModels(nextConfig)
      setEditingModelIndex(nextProvider.index)
      modelDraftRef.current = draft
      setModelDraft(draft)
      setModelDirtyState(false)
    } catch {
      notice.error(t('settings.failed_move_model'), { id: modelNoticeId })
    }
  }

  async function moveSelectedProviderModel(direction: -1 | 1): Promise<void> {
    const draft = modelDraftRef.current
    if (!draft.providerId || !draft.modelConfigId || !(await ensureModelDraftCanLeave())) return
    try {
      const nextConfig = await window.gale.config.moveProviderModel(draft.providerId, draft.modelConfigId, direction)
      const provider = nextConfig.providers.find((candidate) => candidate.id === draft.providerId)
      const model = provider?.models.find((candidate) => candidate.id === draft.modelConfigId)
      if (!provider || !model) return
      const nextDraft = modelConfigToDraft(provider, model)
      publishModels(nextConfig)
      setEditingProviderModelIndex(model.index)
      modelDraftRef.current = nextDraft
      setModelDraft(nextDraft)
      setModelDirtyState(false)
    } catch {
      notice.error(t('settings.failed_move_model'), { id: modelNoticeId })
    }
  }

  const editingProvider: ModelProviderConfigDetail | undefined = editingModelIndex === undefined
    ? undefined
    : config?.providers[editingModelIndex]

  return {
    addProviderModels,
    createModelDraft,
    deleteEditingModel,
    deleteSelectedProviderModel,
    editModel,
    editingModelIndex,
    editingProvider,
    editingProviderModelIndex,
    ensureModelDraftCanLeave,
    modelCandidates,
    modelDraft,
    modelListLoading,
    modelListRef,
    moveEditingModel,
    moveSelectedProviderModel,
    refreshModels,
    refreshModelCandidates,
    selectDefaultModel,
    selectProviderModel,
    updateModelDraft,
    saveModelDetails
  }
}
