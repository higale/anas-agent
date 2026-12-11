import type { DataRestoreLifecycle } from './backupService'
import { assertApplicationDataIdle, beginApplicationDataTransition, finishApplicationDataTransition } from './applicationDataLifecycle'
import { closeAgentRuntime, hasAgentWork, initializeAgentRuntime, notifyMemoryChanged } from './agent/agentIpcHandlers'
import { applyNativeTheme } from './appShell'
import { validateBundledExamples } from './bundledExamples'
import { getAppConfigSnapshot } from './config/appConfig'
import { reloadDataEnv } from './config/apiKeys'
import { closeCachedMcpRuntime, hasMcpWork, loadMcpRuntimeForCurrentConfig, reopenCachedMcpRuntime } from './mcpRuntimeService'
import { panelPages } from './panels/panelRegistry'
import { closePluginHost } from './plugins/pluginHost'
import { hasPluginWork, initializePluginsStore, pausePluginBackendsForDataOperation } from './plugins/pluginRuntime'
import { configureRuntimeLogger, runtimeLog } from './runtimeLogger'
import { clearUsageRuntime } from './usage/usageRuntime'
import { applicationDataBusyMessage } from '../shared/applicationData'
import { errorDetail } from '../shared/recovery'

/** Check and close admission in the same turn; never cancel live work for maintenance. */
function dataRuntime(replaceData: boolean): DataRestoreLifecycle {
  let pluginPause: ReturnType<typeof pausePluginBackendsForDataOperation>
  return {
    assertIdle() {
      assertApplicationDataIdle()
      if (hasAgentWork() || hasPluginWork() || hasMcpWork()) throw new Error(applicationDataBusyMessage)
    },
    async deactivate() {
      if (replaceData) clearUsageRuntime()
      // The idle check immediately precedes this call, before yielding to another task.
      const draining = beginApplicationDataTransition()
      const stopped = await Promise.allSettled([
        draining,
        ...(replaceData ? [Promise.resolve().then(() => panelPages.closeAll())] : []),
        replaceData ? closePluginHost() : (pluginPause = pausePluginBackendsForDataOperation())?.stopped,
        closeAgentRuntime({ preserveExpertSessions: !replaceData }),
        ...(replaceData ? [closeCachedMcpRuntime()] : [])
      ])
      const failures = stopped.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (failures.length) throw new AggregateError(failures, 'Application data writers could not be stopped.')
    },
    async activate() {
      if (replaceData) {
        reloadDataEnv()
        await validateBundledExamples()
        await initializePluginsStore()
      }
      const opened = await Promise.allSettled([initializeAgentRuntime(), ...(replaceData ? [reopenCachedMcpRuntime()] : [])])
      const failures = opened.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (failures.length) throw new AggregateError(failures, 'Application data could not be reopened.')
      if (replaceData) {
        const snapshot = await getAppConfigSnapshot()
        configureRuntimeLogger(snapshot.settings.logLevel, snapshot.settings.logRetentionDays)
        applyNativeTheme(snapshot.settings.theme)
        await loadMcpRuntimeForCurrentConfig()
      }
    },
    async finish() {
      finishApplicationDataTransition()
      const pause = pluginPause
      pluginPause = undefined
      try { await pause?.restore() }
      catch (error) {
        runtimeLog('warn', 'plugins', 'Failed to restart plugin backends after a data operation.', { error })
        return [errorDetail(error)]
      } finally { notifyMemoryChanged() }
    }
  }
}

export const applicationDataRuntime = dataRuntime(false)
export const applicationDataRestoreRuntime = dataRuntime(true)
