import { act, renderHook, waitFor } from '@testing-library/react'
import type { TFunction } from 'i18next'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StorageUsageValue } from '@shared/types'
import type { SettingsTab } from './settingsTabs'
import { useDataManagementState } from './useDataManagementState'
import { dataCleanupTargets } from '../dialogs/dialogTypes'
import { notice } from '../notice'

vi.mock('../notice', () => ({ notice: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }))

const t = ((key: string, values?: { details?: string }) => values?.details ? `${key}: ${values.details}` : key) as TFunction
const allData = vi.fn(), agentData = vi.fn(), traceData = vi.fn()
const options = { onRestoreData: vi.fn(), openConfirmDialog: vi.fn(), setConfig: vi.fn(), setInputHistory: vi.fn(), onThreadsCleaned: vi.fn(), t }

beforeEach(() => {
  vi.clearAllMocks()
  options.onRestoreData.mockReset()
  options.openConfirmDialog.mockReset()
  options.onThreadsCleaned.mockReset()
  allData.mockReset().mockImplementation(() => new Promise(() => {}))
  agentData.mockReset().mockImplementation(() => new Promise(() => {}))
  traceData.mockReset().mockResolvedValue({ totalBytes: 15, approximate: false })
  Object.defineProperty(window, 'gale', { configurable: true, value: {
    app: { getDataStorageUsage: allData, getDeveloperHttpTraceUsage: traceData, getDeveloperHttpTraceEnabled: vi.fn().mockResolvedValue(false) },
    agent: { maintenance: { getStorageUsage: agentData } }
  } })
})

function renderState(tab: SettingsTab = 'dev', open = true) {
  return renderHook(({ settingsTab, settingsOpen }) => useDataManagementState({ ...options, settingsTab, settingsOpen }), {
    initialProps: { settingsTab: tab, settingsOpen: open }
  })
}

describe('data restore handoff', () => {
  it('hands the confirmed path to the app boundary without starting restore in the settings tree', async () => {
    const restore = vi.fn()
    Object.assign(window.gale.app, { selectDataRestoreBackup: vi.fn().mockResolvedValue('/selected.zip'), restoreData: restore })
    const { result } = renderState()
    await act(async () => result.current.restoreDataDirectory())
    expect(options.onRestoreData).not.toHaveBeenCalled()
    expect(restore).not.toHaveBeenCalled()
    act(() => options.openConfirmDialog.mock.calls[0][0].onConfirm())
    expect(options.onRestoreData).toHaveBeenCalledExactlyOnceWith('/selected.zip')
    expect(restore).not.toHaveBeenCalled()
  })

  it('does not start restore when the file picker is cancelled', async () => {
    Object.assign(window.gale.app, { selectDataRestoreBackup: vi.fn().mockResolvedValue(null) })
    const { result } = renderState()
    await act(async () => result.current.restoreDataDirectory())
    expect(options.openConfirmDialog).not.toHaveBeenCalled()
    expect(options.onRestoreData).not.toHaveBeenCalled()
  })
})

describe('data backup results', () => {
  it('identifies the skill blocking export without announcing success', async () => {
    Object.assign(window.gale.app, { backupData: vi.fn().mockResolvedValue({
      error: 'invalid_skill', skillPath: 'skills/guide/SKILL.md'
    }) })
    const { result } = renderState()
    await act(async () => result.current.backupDataDirectory())
    expect(notice.error).toHaveBeenCalledExactlyOnceWith('settings.failed_backup_skill: skills/guide/SKILL.md')
    expect(notice.success).not.toHaveBeenCalled()
    expect(options.setConfig).not.toHaveBeenCalled()
  })

  it('points to the invalid backup metadata without announcing success', async () => {
    Object.assign(window.gale.app, { backupData: vi.fn().mockResolvedValue({
      error: 'invalid_metadata', relativePath: 'config/skills.json'
    }) })
    const { result } = renderState()
    await act(async () => result.current.backupDataDirectory())
    expect(notice.error).toHaveBeenCalledExactlyOnceWith('settings.failed_backup_metadata: config/skills.json')
    expect(notice.success).not.toHaveBeenCalled()
    expect(options.setConfig).not.toHaveBeenCalled()
  })

  it.each([
    { message: 'Application data is busy.', copy: 'settings.data_operation_busy' },
    { message: 'Filesystem failure with internal details', copy: 'settings.failed_backup' }
  ])('reports translated backup errors: $copy', async ({ message, copy }) => {
    Object.assign(window.gale.app, { backupData: vi.fn().mockRejectedValue(new Error(message)) })
    const { result } = renderState()
    await act(async () => result.current.backupDataDirectory())
    expect(notice.error).toHaveBeenCalledExactlyOnceWith(copy)
    expect(options.setConfig).not.toHaveBeenCalled()
  })

  it('keeps the backup directory and reports a plugin restart warning without reporting backup failure', async () => {
    Object.assign(window.gale.app, { backupData: vi.fn().mockResolvedValue({
      path: '/backups/saved.zip', backupDir: '/backups', warnings: ['fixture plugin restart failed']
    }) })
    const { result } = renderState()
    await act(async () => result.current.backupDataDirectory())
    expect(options.setConfig.mock.calls[0][0]({ settings: { backupDir: '/old' } }).settings.backupDir).toBe('/backups')
    expect(notice.warning).toHaveBeenCalledExactlyOnceWith('settings.backup_completed\nsettings.plugin_restart_failed: fixture plugin restart failed')
    expect(notice.error).not.toHaveBeenCalled()
  })
})

describe('Dev storage usage', () => {
  it('loads only developer trace usage when the Dev page opens', async () => {
    const { result } = renderState()
    await waitFor(() => expect(result.current.developerHttpTraceUsage).toEqual({ totalBytes: 15, approximate: false }))
    expect(result.current.developerHttpTraceUsageLoading).toBe(false)
    expect(allData).not.toHaveBeenCalled()
    expect(agentData).not.toHaveBeenCalled()
  })

  it('keeps Dev usage independent of a pending full storage scan', async () => {
    const { result, rerender } = renderState('general')
    expect(result.current.storageUsageLoading).toBe(true)
    rerender({ settingsTab: 'dev', settingsOpen: true })
    await waitFor(() => expect(result.current.developerHttpTraceUsageLoading).toBe(false))
    expect(result.current.developerHttpTraceUsage?.totalBytes).toBe(15)
    expect(result.current.storageUsageLoading).toBe(true)
    expect(allData).toHaveBeenCalledOnce()
    expect(agentData).toHaveBeenCalledOnce()
  })

  it('shares a pending trace scan across tab switches and refreshes on later visits', async () => {
    let resolve!: (value: StorageUsageValue) => void
    traceData.mockReturnValueOnce(new Promise<StorageUsageValue>((done) => { resolve = done }))
    const { result, rerender } = renderState('general')
    expect(traceData).not.toHaveBeenCalled()
    rerender({ settingsTab: 'dev', settingsOpen: true })
    expect(result.current.developerHttpTraceUsageLoading).toBe(true)
    rerender({ settingsTab: 'general', settingsOpen: true })
    rerender({ settingsTab: 'dev', settingsOpen: true })
    expect(traceData).toHaveBeenCalledOnce()
    await act(async () => resolve({ totalBytes: 7, approximate: false }))
    expect(result.current.developerHttpTraceUsage?.totalBytes).toBe(7)
    rerender({ settingsTab: 'general', settingsOpen: true })
    rerender({ settingsTab: 'dev', settingsOpen: true })
    await waitFor(() => expect(result.current.developerHttpTraceUsage?.totalBytes).toBe(15))
    expect(traceData).toHaveBeenCalledTimes(2)
  })

  it('ends loading after a failed scan and retries when Dev is reopened', async () => {
    traceData.mockRejectedValueOnce(new Error('Directory unavailable'))
    const { result, rerender } = renderState()
    await waitFor(() => expect(result.current.developerHttpTraceUsageLoading).toBe(false))
    expect(result.current.developerHttpTraceUsage).toBeUndefined()
    rerender({ settingsTab: 'dev', settingsOpen: false })
    rerender({ settingsTab: 'dev', settingsOpen: true })
    await waitFor(() => expect(result.current.developerHttpTraceUsage?.totalBytes).toBe(15))
  })
})

describe('cleanup selection', () => {
  it.each([undefined, ['fixture plugin restart failed']])('applies completed cleanup and refreshes the UI with restart warnings %j', async warnings => {
    const cleanup = Object.fromEntries(dataCleanupTargets.map(target => [target, { totalBytes: 10, approximate: false }]))
    allData.mockResolvedValue({ cleanup, unknownFiles: [] })
    agentData.mockResolvedValue({ conversations: cleanup.agent_unpinned_threads, memories: cleanup.memories })
    const clean = vi.fn().mockResolvedValue({ items: [], threads: { deletedThreadIds: ['deleted'], skipped: 0 }, warnings })
    Object.assign(window.gale.app, { cleanupData: clean })
    Object.assign(window.gale, { inputHistory: { get: vi.fn().mockResolvedValue({}) } })
    const { result } = renderState('general')
    await waitFor(() => expect(result.current.storageUsageLoading).toBe(false))
    await act(async () => result.current.openDataCleanup())
    const scansBeforeCleanup = allData.mock.calls.length
    act(() => result.current.toggleAllDataCleanupTargets(true))
    await act(async () => result.current.runDataCleanup())
    expect(clean).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agent_unpinned_threads: true, memories: true, temp_folder: true }))
    expect(options.onThreadsCleaned).toHaveBeenCalledExactlyOnceWith(['deleted'])
    expect(options.setInputHistory).toHaveBeenCalledExactlyOnceWith({})
    expect(result.current.dataCleanupOpen).toBe(false)
    expect(allData).toHaveBeenCalledTimes(scansBeforeCleanup + 1)
    expect(notice.error).not.toHaveBeenCalled()
    if (warnings) {
      expect(notice.warning).toHaveBeenCalledExactlyOnceWith('settings.cleanup_completed\nsettings.plugin_restart_failed: fixture plugin restart failed')
      expect(notice.success).not.toHaveBeenCalled()
    } else expect(notice.success).toHaveBeenCalledExactlyOnceWith('settings.cleanup_completed')
  })

  it('keeps the cleanup selection and reports busy rejection without deleting conversation state', async () => {
    const clean = vi.fn().mockRejectedValue(new Error("Error invoking remote method 'app:cleanupData': Error: Application data is busy."))
    Object.assign(window.gale.app, { cleanupData: clean })
    const { result } = renderState()
    act(() => { result.current.toggleAllDataCleanupTargets(false); result.current.toggleDataCleanupTarget('temp_folder', true) })
    await act(async () => result.current.runDataCleanup())
    expect(notice.error).toHaveBeenCalledWith('settings.data_operation_busy')
    expect(result.current.dataCleanupSelection.temp_folder).toBe(true)
    expect(options.onThreadsCleaned).not.toHaveBeenCalled()
  })
  it('selects and submits only visible items, carrying the unknown-file preview', async () => {
    const cleanup = Object.fromEntries(dataCleanupTargets.map(target => [target, {
      totalBytes: 0, approximate: false, hasData: target === 'temp_folder' || target === 'unknown_files'
    }]))
    allData.mockResolvedValue({ cleanup, unknownFiles: ['old-empty', 'backup.zip'] })
    agentData.mockResolvedValue({ conversations: cleanup.agent_unpinned_threads, memories: cleanup.memories })
    const clean = vi.fn().mockResolvedValue({ items: [] })
    Object.assign(window.gale.app, { cleanupData: clean })
    const { result } = renderState('general')
    await waitFor(() => expect(result.current.storageUsageLoading).toBe(false))
    expect(result.current.dataCleanupSelection.unknown_files).toBe(false)
    act(() => result.current.toggleAllDataCleanupTargets(true))
    expect(result.current.dataCleanupSelection.input_history).toBe(false)
    expect(result.current.dataCleanupSelection.temp_folder).toBe(true)
    expect(result.current.dataCleanupSelection.unknown_files).toBe(true)
    await act(async () => { await result.current.runDataCleanup() })
    expect(clean).toHaveBeenCalledWith({
      agent_unpinned_threads: false, memories: false,
      input_history: false, cache_folder: false, temp_folder: true, log_folder: false,
      developer_http_trace: false, unknown_files: true, unknown_file_paths: ['old-empty', 'backup.zip']
    })
    expect(result.current.dataCleanupSelection.unknown_files).toBe(false)
  })

  it('does not submit hidden selections or unknown-file cleanup before its preview is available', async () => {
    const clean = vi.fn().mockResolvedValue({ items: [] })
    Object.assign(window.gale.app, { cleanupData: clean })
    const { result } = renderState('general')
    act(() => {
      result.current.toggleAllDataCleanupTargets(false)
      result.current.toggleDataCleanupTarget('unknown_files', true)
    })
    await act(async () => { await result.current.runDataCleanup() })
    expect(clean).not.toHaveBeenCalled()
  })
})
