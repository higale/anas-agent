import type { AppConfigChange, AppConfigSnapshot, AppSettings } from '@shared/types'

export function mergeDefaultModelConfig(current: AppConfigSnapshot | undefined, saved: AppConfigSnapshot): AppConfigSnapshot {
  return current ? { ...current, defaultModelId: saved.defaultModelId, defaultModel: saved.defaultModel } : saved
}

export function mergeModelConfig(current: AppConfigSnapshot | undefined, saved: AppConfigSnapshot): AppConfigSnapshot {
  const config = mergeDefaultModelConfig(current, saved)
  const memoryId = config.settings.memoryModelId
  // A late model save must not overwrite a newer, still valid memory selection.
  const settings = memoryId && !saved.providers.some(provider => provider.models.some(model => model.id === memoryId))
    ? { ...config.settings, memoryModelId: null }
    : config.settings
  return { ...config, providers: saved.providers, settings }
}

export function mergeSavedSettings(current: AppConfigSnapshot | undefined, saved: AppConfigSnapshot, update: Partial<AppSettings>): AppConfigSnapshot {
  if (!current) return saved
  const acknowledged = Object.fromEntries(Object.keys(update).map(key => [key, saved.settings[key as keyof AppSettings]]))
  return { ...current, settings: { ...current.settings, ...acknowledged } }
}

export function mergeAppConfigChange(current: AppConfigSnapshot | undefined, change: AppConfigChange): AppConfigSnapshot {
  if (change.config === 'models') return mergeModelConfig(current, change.snapshot)
  if (change.key === 'default_model_id') return mergeDefaultModelConfig(current, change.snapshot)
  return current ? { ...current, settings: change.snapshot.settings } : change.snapshot
}
