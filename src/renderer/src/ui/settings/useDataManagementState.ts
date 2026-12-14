import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TFunction } from 'i18next'
import type { AgentStorageUsageSnapshot } from '@shared/agentTypes'
import { applicationDataBusyReason } from '@shared/applicationData'
import type { AppConfigSnapshot, AppDataStorageUsageSnapshot, DataCleanupRequest, InputHistorySnapshot, StorageUsageValue } from '@shared/types'
import { dataCleanupTargets, defaultDataCleanupSelection } from '../dialogs/AppDialogs'
import { visibleDataCleanupTargets } from '../dialogs/dialogTypes'
import type { ConfirmDialogRequest, DataCleanupDialogTarget, DataCleanupSelection, DataCleanupUsage } from '../dialogs/AppDialogs'
import { notice } from '../notice'
import type { SettingsTab } from './settingsTabs'

interface UseDataManagementStateOptions {
  onRestoreData(sourcePath: string): void
  openConfirmDialog: (request: ConfirmDialogRequest) => void
  setConfig: (update: (current: AppConfigSnapshot | undefined) => AppConfigSnapshot | undefined) => void
  setInputHistory: (snapshot: InputHistorySnapshot) => void
  onThreadsCleaned: (threadIds: string[]) => void
  settingsOpen: boolean
  settingsTab: SettingsTab
  t: TFunction
}

export function useDataManagementState({
  onRestoreData,
  openConfirmDialog,
  setConfig,
  setInputHistory,
  onThreadsCleaned,
  settingsOpen,
  settingsTab,
  t
}: UseDataManagementStateOptions) {
  const [dataCleanupOpen, setDataCleanupOpen] = useState(false)
  const [dataCleanupBusy, setDataCleanupBusy] = useState(false)
  const [dataCleanupSelection, setDataCleanupSelection] = useState<DataCleanupSelection>(() => defaultDataCleanupSelection())
  const [developerHttpTraceEnabled, setDeveloperHttpTraceEnabledState] = useState(false)
  const [appStorageUsage, setAppStorageUsage] = useState<AppDataStorageUsageSnapshot>()
  const [agentStorageUsage, setAgentStorageUsage] = useState<AgentStorageUsageSnapshot>()
  const [storageUsageLoading, setStorageUsageLoading] = useState(false)
  const [developerHttpTraceUsage, setDeveloperHttpTraceUsage] = useState<StorageUsageValue>()
  const [developerHttpTraceUsageLoading, setDeveloperHttpTraceUsageLoading] = useState(false)
  const developerHttpTraceUsageTask = useRef<Promise<void> | undefined>(undefined)
  const developerHttpTraceRevisionRef = useRef(0)
  const storageUsageRevisionRef = useRef(0)

  const refreshDeveloperHttpTraceUsage = useCallback((): Promise<void> => {
    if (developerHttpTraceUsageTask.current) return developerHttpTraceUsageTask.current
    setDeveloperHttpTraceUsageLoading(true)
    const task = window.gale.app.getDeveloperHttpTraceUsage()
      .then(setDeveloperHttpTraceUsage)
      .catch(() => setDeveloperHttpTraceUsage(undefined))
      .finally(() => {
        setDeveloperHttpTraceUsageLoading(false)
        developerHttpTraceUsageTask.current = undefined
      })
    developerHttpTraceUsageTask.current = task
    return task
  }, [])

  const refreshStorageUsage = useCallback(async (): Promise<void> => {
    const revision = ++storageUsageRevisionRef.current
    setStorageUsageLoading(true)
    const [appResult, agentResult] = await Promise.allSettled([
      window.gale.app.getDataStorageUsage(),
      window.gale.agent.maintenance.getStorageUsage()
    ])
    if (storageUsageRevisionRef.current !== revision) return
    setAppStorageUsage(appResult.status === 'fulfilled' ? appResult.value : undefined)
    setAgentStorageUsage(agentResult.status === 'fulfilled' ? agentResult.value : undefined)
    setStorageUsageLoading(false)
  }, [])

  const dataCleanupUsage = useMemo<DataCleanupUsage>(() => ({
    ...appStorageUsage?.cleanup,
    ...(agentStorageUsage
      ? {
          agent_unpinned_threads: agentStorageUsage.conversations,
          memories: agentStorageUsage.memories
        }
      : {})
  }), [agentStorageUsage, appStorageUsage])

  useEffect(() => {
    let active = true
    const revision = developerHttpTraceRevisionRef.current
    void window.gale.app.getDeveloperHttpTraceEnabled()
      .then((enabled) => {
        if (active && developerHttpTraceRevisionRef.current === revision) {
          setDeveloperHttpTraceEnabledState(enabled)
        }
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (!settingsOpen || settingsTab !== 'general') return
    void refreshStorageUsage()
  }, [refreshStorageUsage, settingsOpen, settingsTab])

  useEffect(() => {
    if (!settingsOpen || settingsTab !== 'dev') return
    void refreshDeveloperHttpTraceUsage()
  }, [refreshDeveloperHttpTraceUsage, settingsOpen, settingsTab])

  async function openDataDirectory(): Promise<void> {
    try {
      await window.gale.app.openDataDir()
    } catch {
      notice.error(t('settings.failed_open_data_dir'))
    }
  }

  async function openLogDirectory(): Promise<void> {
    try {
      await window.gale.app.openLogDir()
    } catch {
      notice.error(t('settings.failed_open_log'))
    }
  }

  async function openRuntimeLogViewer(): Promise<void> {
    try {
      await window.gale.app.openLogViewer()
    } catch {
      notice.error(t('settings.failed_open_log'))
    }
  }

  async function openDeveloperHttpTraceDirectory(): Promise<void> {
    try {
      await window.gale.app.openDeveloperHttpTraceDir()
    } catch {
      notice.error(t('settings.failed_open_developer_http_trace'))
    }
  }

  async function updateDeveloperHttpTraceEnabled(enabled: boolean): Promise<void> {
    const revision = ++developerHttpTraceRevisionRef.current
    try {
      const current = await window.gale.app.setDeveloperHttpTraceEnabled(enabled)
      if (developerHttpTraceRevisionRef.current === revision) {
        setDeveloperHttpTraceEnabledState(current)
      }
    } catch {
      notice.error(t('settings.failed_update_developer_http_trace'))
    }
  }

  async function backupDataDirectory(): Promise<void> {
    try {
      const result = await window.gale.app.backupData()
      if (!result) return
      if ('error' in result) {
        notice.error(result.error === 'invalid_skill'
          ? t('settings.failed_backup_skill', { details: result.skillPath })
          : t('settings.failed_backup_metadata', { details: result.relativePath }))
        return
      }
      setConfig((current) => current ? {
        ...current,
        settings: {
          ...current.settings,
          backupDir: result.backupDir
        }
      } : current)
      if (result.warnings?.length) {
        notice.warning(`${t('settings.backup_completed')}\n${t('settings.plugin_restart_failed', { details: result.warnings.join('\n') })}`)
      } else notice.success(t('settings.backup_completed'))
    } catch (error) {
      const busy = applicationDataBusyReason(error)
      notice.error(t(busy ? `settings.data_operation_${busy}` : 'settings.failed_backup'))
    }
  }

  async function restoreDataDirectory(): Promise<void> {
    let sourcePath: string | null
    try {
      sourcePath = await window.gale.app.selectDataRestoreBackup()
    } catch (error) {
      const busy = applicationDataBusyReason(error)
      notice.error(t(busy ? `settings.data_operation_${busy}` : 'settings.failed_restore_data'))
      return
    }
    if (!sourcePath) return

    openConfirmDialog({
      title: t('settings.restore_data_title'),
      description: t('settings.restore_data_description'),
      confirmText: t('settings.restore_data_action'),
      variant: 'danger',
      onConfirm: () => onRestoreData(sourcePath)
    })
  }

  function toggleDataCleanupTarget(target: DataCleanupDialogTarget, checked: boolean): void {
    setDataCleanupSelection((current) => ({ ...current, [target]: checked }))
  }

  function toggleAllDataCleanupTargets(checked: boolean): void {
    setDataCleanupSelection(() => {
      const selection = defaultDataCleanupSelection()
      const visible = new Set(visibleDataCleanupTargets(dataCleanupUsage))
      for (const target of dataCleanupTargets) selection[target] = checked && visible.has(target)
        && (target !== 'unknown_files' || (!storageUsageLoading && appStorageUsage?.unknownFiles !== undefined))
      return selection
    })
  }

  function closeDataCleanupDialog(): void {
    setDataCleanupOpen(false)
    setDataCleanupSelection(defaultDataCleanupSelection())
  }

  async function runDataCleanup(): Promise<void> {
    const request = { ...dataCleanupSelection }
    const visible = new Set(visibleDataCleanupTargets(dataCleanupUsage))
    for (const target of dataCleanupTargets) if (!visible.has(target)) request[target] = false
    if (storageUsageLoading || appStorageUsage?.unknownFiles === undefined) request.unknown_files = false
    const selectedCount = dataCleanupTargets.filter((target) => request[target]).length
    if (selectedCount === 0 || dataCleanupBusy) return

    setDataCleanupBusy(true)
    try {
      const appRequest: DataCleanupRequest = {
        agent_unpinned_threads: request.agent_unpinned_threads,
        memories: request.memories,
        input_history: request.input_history,
        cache_folder: request.cache_folder,
        temp_folder: request.temp_folder,
        log_folder: request.log_folder,
        developer_http_trace: request.developer_http_trace,
        unknown_files: request.unknown_files,
        ...(request.unknown_files ? { unknown_file_paths: appStorageUsage!.unknownFiles } : {})
      }
      const appResult = await window.gale.app.cleanupData(appRequest)
      if (appResult.threads) onThreadsCleaned(appResult.threads.deletedThreadIds)
      const failed = appResult.items.filter(item => !item.ok).length
      const skipped = appResult.threads?.skipped ?? 0
      if (request.input_history) {
        setInputHistory(await window.gale.inputHistory.get())
      }
      const completed = failed > 0 || skipped > 0
        ? t('settings.cleanup_completed_with_issues', { failed, skipped }) : t('settings.cleanup_completed')
      if (appResult.warnings?.length) {
        notice.warning(`${completed}\n${t('settings.plugin_restart_failed', { details: appResult.warnings.join('\n') })}`)
      } else if (failed > 0 || skipped > 0) notice.warning(completed)
      else notice.success(completed)
      closeDataCleanupDialog()
      void refreshStorageUsage()
    } catch (error) {
      const busy = applicationDataBusyReason(error)
      notice.error(t(busy ? `settings.data_operation_${busy}` : 'settings.failed_cleanup_data'))
    } finally {
      setDataCleanupBusy(false)
    }
  }

  return {
    backupDataDirectory,
    closeDataCleanupDialog,
    dataCleanupBusy,
    dataCleanupOpen,
    dataCleanupSelection,
    dataCleanupUsage,
    dataCleanupUnknownFiles: appStorageUsage?.unknownFiles,
    dataDirectoryUsage: appStorageUsage?.dataDirectory,
    developerHttpTraceEnabled,
    developerHttpTraceUsage,
    developerHttpTraceUsageLoading,
    openDataCleanup: () => {
      setDataCleanupOpen(true)
      void refreshStorageUsage()
    },
    openDataDirectory,
    openDeveloperHttpTraceDirectory,
    openLogDirectory,
    openRuntimeLogViewer,
    restoreDataDirectory,
    runDataCleanup,
    storageUsageLoading,
    toggleAllDataCleanupTargets,
    toggleDataCleanupTarget,
    updateDeveloperHttpTraceEnabled
  }
}
