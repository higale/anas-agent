import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { validateExpertMcpServers, type ExpertMcpSource } from '@shared/expertMcp'
import { defineContentTool } from '../runtime/toolDefinition'
import { freezeExpertMcp } from './expertMcpConfiguration'
import { emptyExpertCapabilities } from '@shared/expert'
import { parseRunConfiguration, serializeRunConfiguration } from '@shared/agentCapabilities'

const save = vi.hoisted(() => vi.fn(async (_scope: string, _key: string, _catalog: import('@shared/mcpCatalog').McpToolCatalog) => true))
const available = vi.hoisted(() => vi.fn(async () => true))
const close = vi.hoisted(() => vi.fn(async () => {}))
const execute = vi.hoisted(() => vi.fn(async () => 'pong'))
const create = vi.hoisted(() => vi.fn())
vi.mock('./expertPackages', () => ({ saveExpertMcpCatalog: save, hasExpertMcpPackage: available }))
vi.mock('./config/appConfig', () => ({ getMcpRuntimeConfigSnapshot: async () => ({ enabled: true, servers: [] }), saveMcpToolCatalog: vi.fn() }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./runtimeLogger', () => ({ runtimeChannelLog: vi.fn(), runtimeLog: vi.fn() }))
vi.mock('./mcpTools', async importOriginal => ({ ...await importOriginal<typeof import('./mcpTools')>(), createMcpClientForServer: create }))

let service: typeof import('./mcpRuntimeService')
const tool = defineContentTool({ name: 'mcp__local__ping', description: 'Ping', inputSchema: { type: 'object' }, execute })
function source(key = 'aaaaaaaaaaaa', command = 'original'): ExpertMcpSource {
  const servers = validateExpertMcpServers([{ key: 'bbbbbbbbbbbb', id: 'local', name: 'Local', command, enabled: true }])
  servers[0].tools = [{ name: 'ping', description: tool.description, input_schema: { type: 'object' } }]
  return { key, servers }
}
beforeEach(async () => {
  vi.resetModules(); vi.clearAllMocks()
  execute.mockResolvedValue('pong'); available.mockResolvedValue(true); save.mockResolvedValue(true)
  create.mockImplementation(() => ({ client: { initialize: async () => [tool], close }, connectionIdentity: { transport: 'stdio', endpoint: 'fixture', fingerprint: 'fixture' } }))
  service = await import('./mcpRuntimeService')
})
afterEach(async () => { await service.closeCachedMcpRuntime() })

it('reads expert status and previews without opening a connection or adding global tools', async () => {
  expect((await service.getExpertMcpStatus(source())).loaded).toHaveLength(1)
  expect(service.getExpertMcpTools([source()])).toHaveLength(1)
  expect(create).not.toHaveBeenCalled()
  expect((await service.getCachedMcpRuntime()).tools).toEqual([])
})

it.each(['darwin-arm64', 'darwin-x64', 'win32-x64', 'win32-arm64'])('freezes %s values, shares the catalog and restores the same command', async target => {
  const [platform, arch] = target.split('-')
  const packaged = source()
  const command = { $platform: { 'darwin-arm64': './native/mac-arm/server', 'darwin-x64': './native/mac-intel/server',
    'win32-x64': './native/win-x64/server.exe', 'win32-arm64': './native/win-arm/server.exe' } }
  packaged.servers[0].command = command
  packaged.servers[0].args = { $platform: { darwin: ['--mac', 'a b'], win32: ['--win', ''] } }
  const [frozen] = freezeExpertMcp({ key: packaged.key, id: 'expert', name: 'Expert', description: '', enabled: true,
    directory: platform === 'win32' ? 'C:/experts/portable' : '/experts/portable', capabilities: emptyExpertCapabilities(), mcpServers: packaged.servers }, false, { platform, arch })
  const configuration = { codingMode: false, customTools: [], capabilities: emptyExpertCapabilities(), expertMcpSources: [frozen] }
  const restored = parseRunConfiguration(serializeRunConfiguration(configuration)).expertMcpSources![0]
  expect(restored).toEqual(frozen)
  expect(restored.servers[0].command).toBe(command.$platform[target as keyof typeof command.$platform])
  expect(restored.servers[0].args).toEqual(platform === 'win32' ? ['--win', ''] : ['--mac', 'a b'])
  const lease = service.createExpertMcpLease()
  await lease.load([restored])
  expect(create).not.toHaveBeenCalled()
  await lease.tools([restored])[0].execute({}, {})
  expect(create.mock.calls[0][0].command).toBe(restored.servers[0].command)
  expect(packaged.servers[0].command).toEqual(command)
  await lease.close()
})

it('keeps an unconfigured MCP service editable and reports its frozen error without blocking other services', async () => {
  const unsupported = source(), working = source('cccccccccccc')
  unsupported.servers[0].command = { $platform: { darwin: 'mac-only' } }
  const [frozen] = freezeExpertMcp({ key: unsupported.key, id: 'expert', name: 'Expert', description: '', enabled: true,
    capabilities: emptyExpertCapabilities(), mcpServers: unsupported.servers }, false, { platform: 'win32', arch: 'arm64' })
  const restored = parseRunConfiguration(serializeRunConfiguration({ codingMode: false, customTools: [], capabilities: emptyExpertCapabilities(), expertMcpSources: [frozen] })).expertMcpSources![0]
  const status = await service.getExpertMcpStatus(restored)
  expect(status.errors[0].error).toContain('win32-arm64: command')
  expect(status.servers[0]).toMatchObject({ id: 'local', state: 'failed', toolCount: 1 })
  expect(status.loaded[0].toolNames).toEqual(['mcp__local__ping'])
  const lease = service.createExpertMcpLease()
  const results = await lease.load([restored, working])
  expect(results[0].error).toContain('win32-arm64: command')
  expect(results[1].tools).toHaveLength(1)
  expect(lease.tools([restored, working])).toHaveLength(1)
  await lease.reconcile([restored])
  expect(create).not.toHaveBeenCalled()
  await lease.close()
})

it('discovers only missing lists when loading and keeps packaged empty lists without starting', async () => {
  const missing = source(), packaged = source('cccccccccccc')
  delete missing.servers[0].tools
  packaged.servers[0].tools = []
  const owner = service.createExpertMcpLease()
  expect(owner.tools([missing, packaged])).toEqual([])
  const discovered = await owner.load([missing, packaged])
  expect(create).toHaveBeenCalledTimes(1)
  expect(discovered).toEqual([
    { expertKey: missing.key, serverKey: missing.servers[0].key, tools: [{ name: 'ping', description: 'Ping', input_schema: { type: 'object' } }] },
    { expertKey: packaged.key, serverKey: packaged.servers[0].key, tools: [] }
  ])
  expect(save).toHaveBeenCalledTimes(1)
  await owner.tools([missing], discovered)[0].execute({}, {})
  await owner.load([missing, packaged], discovered)
  expect(create).toHaveBeenCalledTimes(1)
  await owner.close()
  expect(close).toHaveBeenCalledTimes(1)
})

it('returns individual redacted discovery errors while retaining working services and allows an explicit retry', async () => {
  const broken = source(), working = source('cccccccccccc')
  delete broken.servers[0].tools; delete working.servers[0].tools
  broken.servers[0].httpHeaders = { authorization: 'private-value' }
  const initialize = vi.fn().mockRejectedValueOnce(new Error('Failed for private-value')).mockResolvedValue([tool])
  create.mockImplementationOnce(() => ({ client: { initialize, close }, connectionIdentity: { transport: 'stdio', endpoint: 'broken', fingerprint: 'broken' } }))
  const owner = service.createExpertMcpLease()
  const discovered = await owner.load([broken, working])
  expect(discovered[0].error).toContain('Failed for')
  expect(discovered[0].error).not.toContain('private-value')
  expect(discovered[1].tools?.[0].name).toBe('ping')
  expect(owner.tools([broken, working], discovered).map(item => item.name)).toEqual(['mcp__local__ping'])
  expect((await owner.load([broken], discovered))[0].tools?.[0].name).toBe('ping')
  await owner.close()
})

it('saves notified tool changes and exposes the current list without probing or replaying calls', async () => {
  const owner = service.createExpertMcpLease(), original = source()
  await owner.tools([original])[0].execute({}, {})
  const changed = defineContentTool({ name: 'mcp__local__changed', description: 'Changed', inputSchema: { type: 'object' }, execute })
  create.mockImplementationOnce(() => ({ client: { initialize: async () => [changed], close }, connectionIdentity: { transport: 'stdio', endpoint: 'changed', fingerprint: 'changed' } }))
  create.mock.calls[0][1].onToolsListChanged()
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2))
  await vi.waitFor(() => expect(owner.discoveries([original])[0].tools?.[0].name).toBe('changed'))
  expect(save.mock.lastCall?.[2].tools[0].name).toBe('mcp__local__changed')
  expect(execute).toHaveBeenCalledTimes(1)
  await owner.close()
})

it('propagates cancellation during discovery and closes the pending connection on task disposal', async () => {
  const controller = new AbortController(), missing = source(), owner = service.createExpertMcpLease()
  delete missing.servers[0].tools
  let finish!: (tools: typeof tool[]) => void
  create.mockImplementationOnce(() => ({ client: { initialize: () => new Promise(resolve => { finish = resolve }),
    close: async () => { close(); finish([]) } }, connectionIdentity: { transport: 'stdio', endpoint: 'pending', fingerprint: 'pending' } }))
  const pending = owner.load([missing], [], controller.signal)
  const aborted = expect(pending).rejects.toThrow('Cancelled')
  await vi.waitFor(() => expect(finish).toBeDefined())
  controller.abort(new Error('Cancelled'))
  await aborted
  await owner.close()
  expect(close).toHaveBeenCalled()
  expect(service.hasMcpWork()).toBe(false)
})

it('shares a connection until the last task unloads and prevents calls after unload', async () => {
  const first = service.createExpertMcpLease(), second = service.createExpertMcpLease()
  const a = first.tools([source()])[0], b = second.tools([source()])[0]
  await a.execute({}, {}); await b.execute({}, {})
  expect(create).toHaveBeenCalledTimes(1)
  await first.close()
  expect(close).not.toHaveBeenCalled()
  await expect(a.execute({}, {})).rejects.toThrow('ended')
  await b.execute({}, {})
  await second.close()
  expect(close).toHaveBeenCalledTimes(1)
})

it('releases an already running service when a loaded expert unloads without calling tools', async () => {
  await service.getExpertMcpStatus(source(), { id: 'local', value: true })
  const owner = service.createExpertMcpLease()
  owner.tools([source()])
  await owner.close()
  expect(execute).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledTimes(1)
})

it('isolates identical public IDs across experts and preserves frozen connection settings', async () => {
  const first = service.createExpertMcpLease(), second = service.createExpertMcpLease(), third = service.createExpertMcpLease()
  await first.tools([source()])[0].execute({}, {})
  await second.tools([source('cccccccccccc')])[0].execute({}, {})
  await third.tools([source('aaaaaaaaaaaa', 'edited')])[0].execute({}, {})
  expect(create).toHaveBeenCalledTimes(3)
  expect(create.mock.calls.map(([server]) => server.command)).toEqual(['original', 'original', 'edited'])
  await third.close()
  expect(close).toHaveBeenCalledTimes(1)
  await first.tools([source()])[0].execute({}, {})
  expect(create).toHaveBeenCalledTimes(3)
  await first.close(); await second.close()
  expect(close).toHaveBeenCalledTimes(3)
})

it('waits for an in-flight call when the owning task is released', async () => {
  let finish!: (value: string) => void
  execute.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const owner = service.createExpertMcpLease()
  const pending = owner.tools([source()])[0].execute({}, {})
  await vi.waitFor(() => expect(execute).toHaveBeenCalled())
  await owner.close()
  expect(close).not.toHaveBeenCalled()
  expect(service.hasMcpWork()).toBe(true)
  finish('done'); await pending
  expect(close).toHaveBeenCalledTimes(1)
  expect(service.hasMcpWork()).toBe(false)
})

it('stops deleted experts and refuses to restart them from frozen tasks', async () => {
  const owner = service.createExpertMcpLease(), definition = owner.tools([source()])[0]
  await definition.execute({}, {})
  await service.stopExpertMcp(source().key)
  expect(close).toHaveBeenCalledTimes(1)
  await expect(definition.execute({}, {})).rejects.toThrow('removed')
  await owner.close()
})

it('reconciles one owner without closing another conversation\'s frozen connection', async () => {
  const owner = service.createExpertMcpLease(), other = service.createExpertMcpLease(), original = source()
  await owner.tools([original])[0].execute({}, {})
  const shared = other.tools([original])[0]
  await owner.reconcile([source(original.key, 'changed')])
  expect(close).not.toHaveBeenCalled()
  await owner.tools([source(original.key, 'changed')])[0].execute({}, {})
  await shared.execute({}, {})
  expect(create).toHaveBeenCalledTimes(2)
  await other.close()
  expect(close).toHaveBeenCalledTimes(1)
  await owner.close()
  expect(close).toHaveBeenCalledTimes(2)
})

it('finishes an in-flight call before closing a connection removed by reconciliation', async () => {
  let finish!: (value: string) => void
  execute.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const owner = service.createExpertMcpLease()
  const pending = owner.tools([source()])[0].execute({}, {})
  await vi.waitFor(() => expect(execute).toHaveBeenCalled())
  await owner.reconcile([])
  expect(close).not.toHaveBeenCalled()
  finish('done'); await pending
  expect(close).toHaveBeenCalledTimes(1)
  await owner.tools([source('cccccccccccc')])[0].execute({}, {})
  expect(create).toHaveBeenCalledTimes(2)
  await owner.close()
})

it('stops failed calls on task disposal without replaying them', async () => {
  execute.mockRejectedValueOnce(new Error('remote failure'))
  const owner = service.createExpertMcpLease()
  await expect(owner.tools([source()])[0].execute({}, {})).rejects.toThrow('remote failure')
  await owner.close()
  expect(execute).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledTimes(1)
})

it('loads restored expert registrations after closing and reopening application data', async () => {
  await service.stopExpertMcp(source().key)
  await service.closeCachedMcpRuntime()
  await service.reopenCachedMcpRuntime()
  const owner = service.createExpertMcpLease()
  await owner.tools([source()])[0].execute({}, {})
  await owner.close()
  expect(close).toHaveBeenCalledTimes(1)
})

it('stops obsolete manual connections after edits while retaining connections held by tasks', async () => {
  await service.getExpertMcpStatus(source(), { id: 'local', value: true })
  await service.getExpertMcpStatus(source('aaaaaaaaaaaa', 'edited'))
  expect(close).toHaveBeenCalledTimes(1)
  const owner = service.createExpertMcpLease()
  await owner.tools([source()])[0].execute({}, {})
  await service.getExpertMcpStatus(source('aaaaaaaaaaaa', 'edited'))
  expect(close).toHaveBeenCalledTimes(1)
  await owner.close()
  expect(close).toHaveBeenCalledTimes(2)
})

it.each(['task disposal', 'shared task disposal', 'expert deletion', 'reconciliation'])('cleans up other services after a close failure during %s and allows retry', async mode => {
  const failure = new Error('transport close failure')
  const failedClose = vi.fn(async () => {}).mockRejectedValue(failure)
  const healthyClose = vi.fn(async () => {})
  const servers = validateExpertMcpServers([
    { key: '111111111111', id: 'first', name: 'First', command: 'first', enabled: true },
    { key: '222222222222', id: 'second', name: 'Second', command: 'second', enabled: true }
  ])
  for (const server of servers) server.tools = [{ name: 'ping', description: 'Ping', input_schema: { type: 'object' } }]
  const definition = { key: 'aaaaaaaaaaaa', servers }
  create.mockImplementation(server => ({ client: {
    initialize: async () => [defineContentTool({ name: `mcp__${server.id}__ping`, description: 'Ping', inputSchema: { type: 'object' }, execute })],
    close: server.id === 'first' ? failedClose : healthyClose
  }, connectionIdentity: { transport: 'stdio', endpoint: server.id, fingerprint: server.id } }))
  const owner = service.createExpertMcpLease(), other = service.createExpertMcpLease()
  const tools = owner.tools([definition])
  for (const tool of tools) await tool.execute({}, {})
  if (mode === 'shared task disposal') other.tools([{ ...definition, servers: [servers[1]] }])
  const release = () => mode === 'expert deletion' ? service.stopExpertMcp(definition.key) : mode === 'reconciliation' ? owner.reconcile([]) : owner.close()
  try {
    await expect(release()).rejects.toBeInstanceOf(AggregateError)
    expect(failedClose).toHaveBeenCalled()
    if (mode === 'shared task disposal') {
      expect(healthyClose).not.toHaveBeenCalled()
      await other.close()
    }
    expect(healthyClose).toHaveBeenCalledTimes(1)
    if (mode === 'expert deletion') await expect(tools[1].execute({}, {})).rejects.toThrow('removed')
    else if (mode !== 'reconciliation') await expect(tools[1].execute({}, {})).rejects.toThrow('ended')
    failedClose.mockResolvedValue(undefined)
    const attempts = failedClose.mock.calls.length
    await release()
    expect(failedClose).toHaveBeenCalledTimes(attempts + 1)
    expect(healthyClose).toHaveBeenCalledTimes(1)
    if (mode === 'reconciliation') {
      await tools[1].execute({}, {})
      expect(create).toHaveBeenCalledTimes(3)
    }
  } finally {
    failedClose.mockResolvedValue(undefined)
    await owner.close(); await other.close()
  }
})
