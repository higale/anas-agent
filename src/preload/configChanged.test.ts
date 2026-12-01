import { expect, it, vi } from 'vitest'
import type { AppConfigChange, AppConfigSnapshot, GaleApi } from '@shared/types'

const electron = vi.hoisted(() => ({
  contextBridge: { exposeInMainWorld: vi.fn<(name: string, api: GaleApi) => void>() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
  webUtils: { getPathForFile: vi.fn() }
}))
vi.mock('electron', () => electron)

it('delivers the configuration domain and key with the snapshot and releases the subscription', async () => {
  await import('./index')
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'gale')![1]
  const listener = vi.fn()
  const unsubscribe = api.config.onChanged(listener)
  const handler = electron.ipcRenderer.on.mock.calls.find(([channel]) => channel === 'config:changed')![1]
  const change: AppConfigChange = { config: 'models', key: 'providers', snapshot: { providers: [] } as unknown as AppConfigSnapshot }
  handler({}, change)
  expect(listener).toHaveBeenCalledExactlyOnceWith(change)
  unsubscribe()
  expect(electron.ipcRenderer.removeListener).toHaveBeenCalledExactlyOnceWith('config:changed', handler)
})
