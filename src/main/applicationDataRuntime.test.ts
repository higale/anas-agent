import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { finishApplicationDataTransition, runApplicationDataOperation } from './applicationDataLifecycle'

const services = vi.hoisted(() => ({
  agentClose: vi.fn(), agentOpen: vi.fn(), pluginClose: vi.fn(), pluginOpen: vi.fn(),
  mcpClose: vi.fn(), mcpOpen: vi.fn(), mcpLoad: vi.fn(), panels: vi.fn(), usage: vi.fn(), env: vi.fn(),
  agentBusy: vi.fn(), pluginBusy: vi.fn(), mcpBusy: vi.fn(), pluginPause: vi.fn(), pluginResume: vi.fn(), memoryChanged: vi.fn()
}))
vi.mock('./agent/agentIpcHandlers', () => ({ closeAgentRuntime: services.agentClose, initializeAgentRuntime: services.agentOpen,
  hasAgentWork: services.agentBusy, notifyMemoryChanged: services.memoryChanged }))
vi.mock('./plugins/pluginHost', () => ({ closePluginHost: services.pluginClose }))
vi.mock('./plugins/pluginRuntime', () => ({ initializePluginsStore: services.pluginOpen, hasPluginWork: services.pluginBusy,
  pausePluginBackendsForDataOperation: services.pluginPause }))
vi.mock('./mcpRuntimeService', () => ({ closeCachedMcpRuntime: services.mcpClose, reopenCachedMcpRuntime: services.mcpOpen, loadMcpRuntimeForCurrentConfig: services.mcpLoad, hasMcpWork: services.mcpBusy }))
vi.mock('./panels/panelRegistry', () => ({ panelPages: { closeAll: services.panels } }))
vi.mock('./usage/usageRuntime', () => ({ clearUsageRuntime: services.usage }))
vi.mock('./config/apiKeys', () => ({ reloadDataEnv: services.env }))
vi.mock('./appShell', () => ({ applyNativeTheme: vi.fn() }))
vi.mock('./bundledExamples', () => ({ validateBundledExamples: vi.fn() }))
vi.mock('./config/appConfig', () => ({ getAppConfigSnapshot: async () => ({ settings: {} }) }))
vi.mock('./runtimeLogger', () => ({ configureRuntimeLogger: vi.fn(), runtimeLog: vi.fn() }))

import { applicationDataRuntime, applicationDataRestoreRuntime } from './applicationDataRuntime'
import { withInactiveApplicationData } from './dataOperationLifecycle'

beforeEach(() => {
  vi.resetAllMocks()
  services.pluginPause.mockImplementation(() => ({ stopped: services.pluginClose(), restore: services.pluginResume }))
  finishApplicationDataTransition()
})
afterEach(() => finishApplicationDataTransition())

describe('closed application data operations', () => {
  it('rejects accepted work without closing services and allows it to finish normally', async () => {
    let release!: () => void
    const writing = runApplicationDataOperation(() => new Promise<void>(resolve => { release = resolve }))
    const operation = vi.fn()
    await expect(withInactiveApplicationData(applicationDataRuntime, operation)).rejects.toThrow('Application data is busy.')
    for (const action of Object.values(services)) expect(action).not.toHaveBeenCalled()
    expect(operation).not.toHaveBeenCalled()
    await expect(runApplicationDataOperation(async () => 'still open')).resolves.toBe('still open')
    release()
    await writing
  })

  it.each(['agentBusy', 'pluginBusy', 'mcpBusy'] as const)('rejects %s without interrupting it', async busy => {
    services[busy].mockReturnValue(true)
    await expect(withInactiveApplicationData(applicationDataRuntime, vi.fn())).rejects.toThrow('Application data is busy.')
    for (const action of [services.agentClose, services.pluginClose, services.mcpClose, services.panels, services.usage, services.agentOpen]) {
      expect(action).not.toHaveBeenCalled()
    }
    await expect(runApplicationDataOperation(async () => 'ready')).resolves.toBe('ready')
  })

  it('blocks new work synchronously after the idle check until services reopen', async () => {
    applicationDataRuntime.assertIdle!()
    const closing = applicationDataRuntime.deactivate()
    await expect(runApplicationDataOperation(async () => 'new work')).rejects.toThrow('unavailable')
    await closing
    expect(services.agentClose).toHaveBeenCalledWith({ preserveExpertSessions: true })
    for (const stop of [services.agentClose, services.pluginClose]) {
      expect(stop).toHaveBeenCalledOnce()
    }
    await expect(runApplicationDataOperation(async () => 'during copy')).rejects.toThrow('unavailable')
    await applicationDataRuntime.activate()
    expect(services.panels).not.toHaveBeenCalled()
    expect(services.usage).not.toHaveBeenCalled()
    for (const mcp of [services.mcpClose, services.mcpOpen, services.mcpLoad]) expect(mcp).not.toHaveBeenCalled()
    await expect(runApplicationDataOperation(async () => 'before release')).rejects.toThrow('unavailable')
    await applicationDataRuntime.finish!()
    expect(services.pluginResume).toHaveBeenCalledOnce()
    await expect(runApplicationDataOperation(async () => 'ready')).resolves.toBe('ready')
  })

  it('waits for every stopped service even if another service fails', async () => {
    const failure = new Error('database still in use')
    services.agentClose.mockRejectedValue(failure)
    let release!: () => void
    services.pluginClose.mockImplementation(() => new Promise<void>(resolve => { release = resolve }))
    let settled = false
    const closing = applicationDataRuntime.deactivate().finally(() => { settled = true })
    const rejected = expect(closing).rejects.toMatchObject({ errors: [failure] })
    await Promise.resolve()
    expect(settled).toBe(false)
    release()
    await rejected
    expect(services.mcpClose).not.toHaveBeenCalled()
    await expect(runApplicationDataOperation(async () => undefined)).rejects.toThrow('unavailable')
  })

  it('does not reopen admission when a runtime fails to restart', async () => {
    await applicationDataRestoreRuntime.deactivate()
    services.agentOpen.mockRejectedValue(new Error('cannot reopen database'))
    await expect(applicationDataRestoreRuntime.activate()).rejects.toThrow('could not be reopened')
    expect(services.mcpOpen).toHaveBeenCalledOnce()
    await expect(runApplicationDataOperation(async () => undefined)).rejects.toThrow('unavailable')
  })

  it('closes old MCP connections only when restoring and loads the restored definitions', async () => {
    await withInactiveApplicationData(applicationDataRestoreRuntime, async () => ({}))
    expect(services.agentClose).toHaveBeenCalledWith({ preserveExpertSessions: false })
    expect(services.mcpClose).toHaveBeenCalledOnce()
    expect(services.mcpOpen).toHaveBeenCalledOnce()
    expect(services.mcpLoad).toHaveBeenCalledOnce()
  })

  it('restores paused plugins after a copy failure, with host services available during activation', async () => {
    services.pluginResume.mockImplementation(() => runApplicationDataOperation(async () => 'host ready'))
    await expect(withInactiveApplicationData(applicationDataRuntime, async () => { throw new Error('copy failed') })).rejects.toThrow('copy failed')
    expect(services.pluginResume).toHaveBeenCalledOnce()
    expect(services.mcpClose).not.toHaveBeenCalled()
    await expect(runApplicationDataOperation(async () => 'ready')).resolves.toBe('ready')
  })

  it('keeps completed cleanup results and notifies readers after reopening even if a plugin cannot restart', async () => {
    const failure = new Error('plugin restart failed')
    services.pluginResume.mockRejectedValue(failure)
    const reads: Promise<unknown>[] = []
    services.memoryChanged.mockImplementation(() => { reads.push(runApplicationDataOperation(async () => 'cleared memory')) })
    const result = await withInactiveApplicationData(applicationDataRuntime, async () => ({ items: [{ target: 'memories', ok: true }] }))
    expect(result).toEqual({ items: [{ target: 'memories', ok: true }], warnings: ['plugin restart failed'] })
    expect(services.memoryChanged).toHaveBeenCalledOnce()
    expect(await Promise.all(reads)).toEqual(['cleared memory'])
    await expect(runApplicationDataOperation(async () => 'ready')).resolves.toBe('ready')
  })

  it('retains the original operation failure alongside plugin restart warnings', async () => {
    services.pluginResume.mockRejectedValue(new Error('plugin restart failed'))
    await expect(withInactiveApplicationData(applicationDataRuntime, async () => { throw new Error('copy failed') }))
      .rejects.toMatchObject({ errors: [expect.objectContaining({ message: 'copy failed' }), expect.objectContaining({ message: 'plugin restart failed' })] })
    expect(services.memoryChanged).toHaveBeenCalledOnce()
  })
})
