import type { DataCleanupRequest, DataCleanupResult } from '../../shared/types'
import { getDataDir } from '../config/dataDir'
import { AgentStorage } from './agentStorage'
import { NativeRuntimeCoordinator } from './nativeRuntimeCoordinator'

/** Called only inside the idle maintenance boundary, with live database handles closed. */
export async function cleanupAgentData(request: DataCleanupRequest): Promise<DataCleanupResult> {
  const storage = AgentStorage.openNative(getDataDir())
  const runtime = new NativeRuntimeCoordinator(storage, { push: () => undefined })
  const result: DataCleanupResult = { items: [] }
  try {
    if (request.agent_unpinned_threads === true) {
      try {
        result.threads = await runtime.cleanupThreads()
        if (request.memories !== true) await runtime.compactDatabase()
        result.items.push({ target: 'agent_unpinned_threads', ok: result.threads.failed === 0,
          skipped: result.threads.skipped > 0 })
      } catch (error) {
        result.items.push({ target: 'agent_unpinned_threads', ok: false, error: String(error) })
      }
    }
    if (request.memories === true) {
      try {
        await runtime.memory.clear()
        result.items.push({ target: 'memories', ok: true })
      } catch (error) { result.items.push({ target: 'memories', ok: false, error: String(error) }) }
    }
    return result
  } finally {
    await runtime.shutdown()
    runtime.memory.dispose()
    storage.close()
  }
}
