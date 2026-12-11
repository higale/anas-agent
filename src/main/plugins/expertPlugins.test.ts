import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, realpath, rm, writeFile, readFile, rename, cp, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { emptyExpertCapabilities, effectiveExpertConfiguration, type Expert } from '@shared/expert'
import { parseRunConfiguration, serializeRunConfiguration } from '@shared/agentCapabilities'
import { nativeCapabilityFixture } from '../../test/nativeCapabilityFixture'
import { invokeCapability } from '../../runtime/toolInvocation'
import { ConversationExpertResources } from '../agent/conversationExperts'
import { AgentStorage } from '../agent/agentStorage'
import { NativeRuntimeCoordinator } from '../agent/nativeRuntimeCoordinator'
import * as expertMcp from '../mcpRuntimeService'

const state = vi.hoisted(() => ({ root: '', experts: [] as Expert[], fork: vi.fn() }))
vi.mock('../config/dataDir', async importOriginal => ({ ...await importOriginal<typeof import('../config/dataDir')>(), getDataDir: () => state.root }))
vi.mock('../expertPackages', () => ({ readExpertPackages: async () => state.experts,
  withExpertPackage: async (id: string, operation: (expert: Expert) => Promise<unknown>) => operation(state.experts.find(expert => expert.id === id)!) }))
vi.mock('../runtimeLogger', () => ({ runtimeLog: () => {} }))
vi.mock('../ipcSecurity', () => ({ isMainRendererWindow: () => true, handleMainIpc: (channel: string, callback: (...args: unknown[]) => Promise<unknown>) => handlers.set(channel, callback) }))
vi.mock('electron', () => ({ app: { getAppPath: () => '/app' }, BrowserWindow: { getAllWindows: () => [] }, utilityProcess: { fork: state.fork } }))
import { assertExpertPluginsIdle, createExpertPluginLease, expertPluginSettingsAddress, expertPluginStore, freezeExpertPlugins, stopExpertPlugins, withExpertPluginResources } from './expertPlugins'
import { pluginRuntime, setPluginBackendViews, setPluginBackendViewAction, setPluginViewCloser, resolvePluginAddress, privatePluginStatus, pausePluginBackendsForDataOperation } from './pluginRuntime'

class Child extends EventEmitter {
  constructor(readonly scope: string) { super() }
  postMessage = vi.fn((message: { stop?: boolean; id?: number; tool?: boolean }) => {
    if (message.stop) queueMicrotask(() => this.emit('exit', 0))
    else if (message.tool) queueMicrotask(() => this.emit('message', { id: message.id, result: { scope: this.scope } }))
  })
  kill = () => { this.emit('exit', 1); return true }
}
const leases: ReturnType<typeof createExpertPluginLease>[] = []
let root: string
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'anas-private-plugin-runtime-')))
  state.root = root
  state.experts = [{ key: 'aaaaaaaaaaaa', directory: join(root, 'expert'), id: 'writer', name: 'Writer', enabled: true, description: 'Write', capabilities: emptyExpertCapabilities() }]
  const packageDirectory = join(state.experts[0].directory!, 'plugins/owned')
  await mkdir(packageDirectory, { recursive: true })
  await writeFile(join(packageDirectory, 'PLUGIN.json'), JSON.stringify({ version: 0, id: 'owned', name: 'Owned', plugin_version: '1.0.0', api_version: 2,
    backend: 'backend.cjs', tools: [{ id: 'echo', handler: 'echo', description: 'Echo', input_schema: { type: 'object' }, effect: 'read' }],
    prompts: [{ id: 'instruction', path: 'PROMPT.md', description: 'Instruction', scope: 'main' }] }))
  await writeFile(join(packageDirectory, 'backend.cjs'), 'module.exports = {}')
  await writeFile(join(packageDirectory, 'PROMPT.md'), 'Private instruction')
  state.fork.mockReset().mockImplementation((_path: string, args: string[]) => {
    const child = new Child(JSON.parse(args[1]).dataDirectory)
    setTimeout(() => child.emit('message', { ready: true }), 0)
    return child
  })
  setPluginBackendViews(() => [])
})
afterEach(async () => {
  await Promise.all(leases.splice(0).map(lease => lease.close()))
  await stopExpertPlugins('aaaaaaaaaaaa')
  await rm(root, { recursive: true, force: true })
})
function lease() { const value = createExpertPluginLease(); leases.push(value); return value }

it('resumes retained private backends with the same page owner after closing and reopening databases', async () => {
  const sources = await freezeExpertPlugins(state.experts[0]), session = new ConversationExpertResources()
  const h = nativeCapabilityFixture('maintenance-plugin')
  const dataDir = join(root, 'maintenance')
  let storage = AgentStorage.openNative(dataDir)
  let coordinator = new NativeRuntimeCoordinator(storage, { push: () => {} })
  const thread = storage.createThread(), sessions = new Map<string, ConversationExpertResources>()
  coordinator.forThread(thread.id).restoreExpertSession(session)
  try {
    const [tool] = (await session.plugins.resources(sources, 'main')).tools
    await invokeCapability(h.managed(tool), {}, { callId: 'before-backup' })
    const address = JSON.parse(state.fork.mock.calls[0][1][1]).pluginId
    const owner = resolvePluginAddress(address).runtime
    const paused = pausePluginBackendsForDataOperation()!
    await paused.stopped
    expect((await coordinator.shutdown({ preserveExpertSessions: true })).drained).toBe(true)
    coordinator.takeExpertSessions(sessions)
    storage.close()
    expect(owner.revoked).not.toBe(true)
    storage = AgentStorage.openNative(dataDir)
    coordinator = new NativeRuntimeCoordinator(storage, { push: () => {} })
    await coordinator.restoreExpertSessions(sessions)
    await paused.restore()
    expect(state.fork).toHaveBeenCalledTimes(2)
    expect(JSON.parse(state.fork.mock.calls[1][1][1]).pluginId).toBe(address)
    expect(resolvePluginAddress(address).runtime).toBe(owner)
    await invokeCapability(h.managed(tool), {}, { callId: 'after-backup' })
    expect(state.fork).toHaveBeenCalledTimes(2)
    await coordinator.shutdown()
    expect(owner.revoked).toBe(true)
  } finally {
    await coordinator.shutdown(); await session.close(); storage.close(); await h.close()
  }
})

it('keeps an empty expert directory unchanged when listing settings and freezing plugins', async () => {
  const directory = join(root, 'empty-expert')
  await mkdir(directory)
  state.experts[0] = { ...state.experts[0], directory }
  const { registerExpertPluginIpc } = await import('./expertPluginIpc')
  registerExpertPluginIpc()
  expect(await handlers.get('experts:plugins')!({}, 'writer', 'list', [])).toEqual([])
  expect(await freezeExpertPlugins(state.experts[0])).toEqual([])
  expect(await handlers.get('experts:plugins')!({}, 'writer', 'list', [])).toEqual([])
  expect(await readdir(directory)).toEqual([])
  expect(state.fork).not.toHaveBeenCalled()
})

it('opens reusable settings instances without loading an Agent and keeps their data scoped to the expert', async () => {
  const [source] = await freezeExpertPlugins(state.experts[0]), store = expertPluginStore(source)
  const manifestPath = join(source.directory, 'plugins/owned/PLUGIN.json')
  await expect(store.exclusive(() => expertPluginSettingsAddress(store, 'owned'))).rejects.toThrow('no UI')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  await writeFile(manifestPath, JSON.stringify({ ...manifest, ui: 'index.html' }))
  await writeFile(join(source.directory, 'plugins/owned/index.html'), '<html></html>')
  const address = await store.exclusive(() => expertPluginSettingsAddress(store, 'owned'))
  const { runtime } = resolvePluginAddress(address)
  expect(await store.exclusive(() => expertPluginSettingsAddress(store, 'owned'))).toBe(address)
  expect(state.fork).not.toHaveBeenCalled()
  await runtime.backends.start('owned')
  const settingsChild = state.fork.mock.results[0].value as Child
  expect(JSON.parse(state.fork.mock.calls[0][1][1]).pluginId).toBe(address)
  expect(settingsChild.scope).toBe(join(root, 'db/plugins/.experts', source.key, 'owned'))
  const agent = lease(), h = nativeCapabilityFixture('settings-independent')
  const closed = vi.fn()
  setPluginViewCloser(closed)
  try {
    const [tool] = (await agent.resources([source], 'main')).tools
    await invokeCapability(h.managed(tool), {}, { callId: 'agent' })
    expect(state.fork).toHaveBeenCalledTimes(2)
    expect((state.fork.mock.results[1].value as Child).scope).toBe(settingsChild.scope)
    expect(privatePluginStatus(store, 'owned')).toEqual({ backendStatus: 'running' })
    ;(state.fork.mock.results[1].value as Child).emit('exit', 19)
    expect(privatePluginStatus(store, 'owned')).toEqual({ backendStatus: 'failed', backendError: 'Plugin backend exited (19).' })
    await agent.close()
    expect(privatePluginStatus(store, 'owned')).toEqual({ backendStatus: 'running' })
    expect(settingsChild.postMessage).not.toHaveBeenCalledWith({ stop: true })
    expect(closed).not.toHaveBeenCalledWith(address)
    await store.setEnabled('owned', false)
    await stopExpertPlugins(source.key, 'owned')
    expect(closed).toHaveBeenCalledWith(address)
    expect(settingsChild.postMessage).toHaveBeenCalledWith({ stop: true })
    await expect(store.exclusive(() => expertPluginSettingsAddress(store, 'owned'))).rejects.toThrow()
    await store.setEnabled('owned', true)
    expect(await store.exclusive(() => expertPluginSettingsAddress(store, 'owned'))).toBe(address)
    expect(runtime.backends.canStartAutomatically('owned')).toBe(true)
    await stopExpertPlugins(source.key)
    expect(runtime.revoked).toBe(true)
    const nextStore = expertPluginStore(source)
    expect(await nextStore.exclusive(() => expertPluginSettingsAddress(nextStore, 'owned'))).not.toBe(address)
  } finally { await h.close() }
})

it('keeps private definitions out of global lists and frozen base capabilities until load, without starting a backend', async () => {
  const sources = await freezeExpertPlugins(state.experts[0])
  expect(await pluginRuntime().store.list()).toEqual([])
  expect(sources[0].tools).toHaveLength(1)
  const base = { capabilities: emptyExpertCapabilities(), customTools: [], codingMode: false,
    expert: [{ key: state.experts[0].key, id: 'writer', name: 'Writer', description: 'Write', configuration: { capabilities: emptyExpertCapabilities(), customTools: [], codingMode: false, expertPluginSources: sources } }] }
  const restored = parseRunConfiguration(serializeRunConfiguration(base))
  expect(effectiveExpertConfiguration(restored, []).expertPluginSources).toBeUndefined()
  expect(effectiveExpertConfiguration(restored, ['writer']).expertPluginSources).toEqual(sources)
  const owner = lease(), other = lease()
  expect(await owner.load(sources)).toEqual([])
  expect((await owner.resources(sources, 'main')).tools.map(tool => tool.name)).toEqual(['expert__writer__plugin__owned__echo'])
  expect((await owner.resources(sources, 'main')).prompt).toBe('Private instruction')
  expect((await owner.resources(sources, 'subagent')).prompt).toBe('')
  expect((await other.resources([], 'main')).tools).toEqual([])
  expect(state.fork).not.toHaveBeenCalled()
})

it('gives each Agent independent backend and page identities, and revokes calls and pages when its turn ends', async () => {
  const sources = await freezeExpertPlugins(state.experts[0]), first = lease(), second = lease()
  const h = nativeCapabilityFixture('private-plugin-owner')
  const closed = vi.fn(), opened: string[] = []
  setPluginViewCloser(closed)
  setPluginBackendViewAction(async address => { opened.push(address); return null })
  try {
    const a = (await first.resources(sources, 'main')).tools[0], b = (await second.resources(sources, 'main')).tools[0]
    await invokeCapability(h.managed(a), {}, { callId: 'first' })
    await invokeCapability(h.managed(b), {}, { callId: 'second' })
    expect(state.fork).toHaveBeenCalledTimes(2)
    const children = state.fork.mock.results.map(result => result.value as Child)
    for (const child of children) child.emit('message', { hostRequest: 1, method: 'openView', params: { instanceId: 'main', location: 'sidebar' } })
    await vi.waitFor(() => expect(opened).toHaveLength(2))
    expect(opened[0]).not.toBe(opened[1])
    expect(state.fork.mock.calls.map(([, args]) => JSON.parse(args[1]).pluginId)).toEqual(opened)
    expect(resolvePluginAddress(opened[0]).id).toBe('owned')
    await first.close()
    expect(closed).toHaveBeenCalledWith(opened[0])
    expect(children[0].postMessage).toHaveBeenCalledWith({ stop: true })
    expect(children[1].postMessage).not.toHaveBeenCalledWith({ stop: true })
    expect(await invokeCapability(h.managed(a), {}, { callId: 'expired' })).toMatchObject({ resultStatus: 'error', content: expect.stringContaining('ended') })
    expect(state.fork).toHaveBeenCalledTimes(2)
    await invokeCapability(h.managed(b), {}, { callId: 'still-active' })
    await stopExpertPlugins(state.experts[0].key!)
    expect(await invokeCapability(h.managed(b), {}, { callId: 'removed' })).toMatchObject({ resultStatus: 'error', content: expect.stringContaining('stopped') })
    expect(children[1].postMessage).toHaveBeenCalledWith({ stop: true })
  } finally { await h.close() }
})

it('preserves a conversation plugin process and page across turns until that expert is cleared', async () => {
  const sources = await freezeExpertPlugins(state.experts[0]), first = new ConversationExpertResources(), other = new ConversationExpertResources()
  const h = nativeCapabilityFixture('retained-plugin'), closed = vi.fn(), opened: string[] = []
  setPluginViewCloser(closed)
  setPluginBackendViewAction(async address => { opened.push(address); return null })
  try {
    const tool = (await first.plugins.resources(sources, 'main')).tools[0]
    await invokeCapability(h.managed(tool), {}, { callId: 'turn-one' })
    const child = state.fork.mock.results[0].value as Child
    child.emit('message', { hostRequest: 1, method: 'openView', params: { instanceId: 'main', location: 'sidebar' } })
    await vi.waitFor(() => expect(opened).toHaveLength(1))
    await first.retain([sources[0].key])
    expect(child.postMessage).not.toHaveBeenCalledWith({ stop: true })
    expect(closed).not.toHaveBeenCalled()
    await invokeCapability(h.managed((await first.plugins.resources(sources, 'main')).tools[0]), {}, { callId: 'turn-two' })
    expect(state.fork).toHaveBeenCalledTimes(1)
    await invokeCapability(h.managed((await other.plugins.resources(sources, 'main')).tools[0]), {}, { callId: 'other-conversation' })
    const otherChild = state.fork.mock.results[1].value as Child
    await first.release(sources[0].key)
    expect(child.postMessage).toHaveBeenCalledWith({ stop: true })
    expect(closed).toHaveBeenCalledWith(opened[0])
    expect(otherChild.postMessage).not.toHaveBeenCalledWith({ stop: true })
    expect(first.keys()).toEqual([])
  } finally { await first.close(); await other.close(); await h.close() }
})

it('keeps failed cleanup visible and retries a revoked conversation owner before the next turn', async () => {
  const sources = await freezeExpertPlugins(state.experts[0]), session = new ConversationExpertResources()
  const h = nativeCapabilityFixture('retained-cleanup-failure')
  try {
    await invokeCapability(h.managed((await session.plugins.resources(sources, 'main')).tools[0]), {}, { callId: 'before-clear' })
    const child = state.fork.mock.results[0].value as Child
    child.postMessage.mockImplementation(message => {
      if (message.stop) queueMicrotask(() => { child.emit('message', { stopError: 'deactivate failed' }); child.emit('exit', 0) })
    })
    await expect(session.release(sources[0].key)).rejects.toThrow('Could not cleanly stop expert plugins')
    expect(session.keys()).toEqual([sources[0].key])
    expect(session.error(sources[0].key)).toContain('Could not cleanly stop expert plugins')
    await session.beginTurn()
    expect(session.keys()).toEqual([])
    expect(session.error(sources[0].key)).toBeUndefined()
    await invokeCapability(h.managed((await session.plugins.resources(sources, 'main')).tools[0]), {}, { callId: 'next-turn' })
    expect(state.fork).toHaveBeenCalledTimes(2)
  } finally { await session.close(); await h.close() }
})

it('refreshes stopped plugins on the next turn without releasing the retained expert MCP lease', async () => {
  const create = expertMcp.createExpertMcpLease, closed = vi.fn()
  const factory = vi.spyOn(expertMcp, 'createExpertMcpLease').mockImplementation(() => {
    const lease = create()
    return { ...lease, close: async () => { closed(); await lease.close() } }
  })
  const sources = await freezeExpertPlugins(state.experts[0]), session = new ConversationExpertResources()
  const h = nativeCapabilityFixture('plugin-restart-preserves-mcp')
  try {
    await invokeCapability(h.managed((await session.plugins.resources(sources, 'main')).tools[0]), {}, { callId: 'before-stop' })
    await stopExpertPlugins(sources[0].key)
    await session.beginTurn()
    expect(closed).not.toHaveBeenCalled()
    await invokeCapability(h.managed((await session.plugins.resources(sources, 'main')).tools[0]), {}, { callId: 'after-stop' })
    expect(state.fork).toHaveBeenCalledTimes(2)
  } finally { await session.close(); await h.close(); factory.mockRestore() }
})

it('reports independent invalid packages and a removed owner without starting services or blocking the conversation', async () => {
  const broken = join(state.experts[0].directory!, 'plugins/broken')
  await mkdir(broken); await writeFile(join(broken, 'PLUGIN.json'), '{broken')
  const sources = await freezeExpertPlugins(state.experts[0]), owner = lease()
  expect(await owner.load(sources)).toEqual([expect.objectContaining({ plugin: 'broken', expert_id: 'writer', error: expect.any(String) })])
  expect((await owner.resources(sources, 'main')).tools).toHaveLength(1)
  state.experts = []
  expect(await owner.load(sources)).toContainEqual(expect.objectContaining({ expert_id: 'writer', error: expect.stringContaining('no longer available') }))
  expect((await owner.resources(sources, 'main')).tools).toHaveLength(0)
  expect(state.fork).not.toHaveBeenCalled()
  expect((await expertPluginStore(sources[0]).list()).length).toBe(2)
})

it('reports oversized final tool names while retaining valid tools and prompts', async () => {
  state.experts[0].id = 'documentation-researcher'
  const path = join(state.experts[0].directory!, 'plugins/owned/PLUGIN.json')
  const manifest = JSON.parse(await readFile(path, 'utf8'))
  const prefix = `expert__${state.experts[0].id}__plugin__owned__`, boundary = 'a'.repeat(64 - prefix.length)
  await writeFile(path, JSON.stringify({ ...manifest, tools: [manifest.tools[0],
    { ...manifest.tools[0], id: boundary }, { ...manifest.tools[0], id: `${boundary}x` }] }))
  const sources = await freezeExpertPlugins(state.experts[0]), owner = lease()
  const errors = await owner.load(sources)
  expect(errors).toEqual([expect.objectContaining({ expert_id: state.experts[0].id, plugin: 'owned', error: expect.stringContaining('exceeds 64 characters') })])
  const resources = await owner.resources(sources, 'main')
  expect(resources.errors).toEqual(errors)
  expect(resources.tools.map(tool => tool.name)).toEqual([`${prefix}echo`, `${prefix}${boundary}`])
  expect(resources.prompt).toBe('Private instruction')
  expect(state.fork).not.toHaveBeenCalled()
})

it('allows a new turn after failed owner shutdown while keeping the old turn revoked', async () => {
  const sources = await freezeExpertPlugins(state.experts[0]), store = expertPluginStore(sources[0]), previous = lease()
  await previous.load(sources)
  const path = join(sources[0].directory, 'plugins/owned/PLUGIN.json')
  await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), ui: 'index.html' }))
  await writeFile(join(sources[0].directory, 'plugins/owned/index.html'), '<html></html>')
  const address = await expertPluginSettingsAddress(store, 'owned'), settings = resolvePluginAddress(address).runtime
  await settings.backends.start('owned')
  const child = state.fork.mock.results[0].value as Child
  child.postMessage.mockImplementation(message => {
    if (message.stop) queueMicrotask(() => { child.emit('message', { stopError: 'deactivate failed' }); child.emit('exit', 0) })
  })
  await assertExpertPluginsIdle(sources[0].key)
  await expect(stopExpertPlugins(sources[0].key)).rejects.toThrow('Could not stop expert plugin backends')
  expect(state.experts[0].enabled).toBe(true)
  expect(settings.revoked).toBe(true)
  expect((await previous.resources(sources, 'main')).tools).toEqual([])
  const fresh = lease(), next = await freezeExpertPlugins(state.experts[0])
  expect(await fresh.load(next)).toEqual([])
  const [tool] = (await fresh.resources(next, 'main')).tools
  const h = nativeCapabilityFixture('restart-after-failed-shutdown')
  try {
    expect(await invokeCapability(h.managed(tool), {}, { callId: 'fresh' })).toMatchObject({ resultStatus: 'success' })
    expect(state.fork).toHaveBeenCalledTimes(2)
  } finally { await h.close() }
})

it('refuses changing an expert while its plugin files are in use and prevents new calls after retirement', async () => {
  const sources = await freezeExpertPlugins(state.experts[0]), owner = lease()
  const store = expertPluginStore(sources[0])
  const definition = (await owner.resources(sources, 'main')).tools[0]
  let release!: () => void, started!: () => void
  const running = new Promise<void>(resolve => { started = resolve })
  const hold = store.withPackageResources([join(sources[0].directory, 'plugins/owned/backend.cjs')], () => new Promise<void>(resolve => { release = resolve; started() }))
  await running
  try { await expect(assertExpertPluginsIdle(sources[0].key)).rejects.toThrow('in use') }
  finally { release(); await hold }
  await assertExpertPluginsIdle(sources[0].key)
  const h = nativeCapabilityFixture('retired-expert')
  try {
    expect(await invokeCapability(h.managed(definition), {}, { callId: 'late-call' })).toMatchObject({ resultStatus: 'error', content: expect.stringContaining('changed') })
    expect(state.fork).not.toHaveBeenCalled()
  } finally { await h.close(); await stopExpertPlugins(sources[0].key) }
})

it.each(['file', 'process'])('keeps unrelated %s tools working with an offline expert and pins its files again after reconnecting', async kind => {
  const [source] = await freezeExpertPlugins(state.experts[0])
  const offline = join(root, 'offline')
  await rename(source.directory, offline)
  await expect(withExpertPluginResources(kind === 'process' ? null : [join(root, 'unrelated.txt')], async () => 'executed')).resolves.toBe('executed')
  await rename(offline, source.directory)
  let release!: () => void, started!: () => void
  const running = new Promise<void>(resolve => { started = resolve })
  const hold = withExpertPluginResources(kind === 'process' ? null : [join(source.directory, 'plugins/owned/backend.cjs')], () => new Promise<void>(resolve => { release = resolve; started() }))
  await running
  try { await expect(assertExpertPluginsIdle(source.key)).rejects.toThrow('in use') }
  finally { release(); await hold }
})

it('reports prompt limits during load and retains valid tools and prompts without starting a backend', async () => {
  const directory = join(state.experts[0].directory!, 'plugins/owned'), healthy = join(state.experts[0].directory!, 'plugins/zz-healthy')
  const manifest = JSON.parse(await readFile(join(directory, 'PLUGIN.json'), 'utf8'))
  await cp(directory, healthy, { recursive: true })
  await writeFile(join(healthy, 'PLUGIN.json'), JSON.stringify({ ...manifest, id: 'zz-healthy' }))
  await writeFile(join(healthy, 'PROMPT.md'), 'Healthy private instruction')
  await writeFile(join(directory, 'PLUGIN.json'), JSON.stringify({ ...manifest,
    prompts: Array.from({ length: 5 }, (_, index) => ({ ...manifest.prompts[0], id: `instruction-${index}`, path: `prompt-${index}.md` })) }))
  for (let index = 0; index < 5; index++) await writeFile(join(directory, `prompt-${index}.md`), 'x'.repeat(14 * 1024))
  const sources = await freezeExpertPlugins(state.experts[0]), owner = lease()
  const errors = await owner.load(sources)
  expect(errors).toEqual([{ expert_id: 'writer', plugin: 'owned', error: 'Selected plugin prompts exceed 64 KiB.' }])
  const prepared = await owner.resources(sources, 'main')
  expect(prepared.errors).toEqual(errors)
  expect(prepared.tools.map(tool => tool.name)).toEqual(['expert__writer__plugin__owned__echo', 'expert__writer__plugin__zz-healthy__echo'])
  expect(prepared.prompt).toContain('Healthy private instruction')
  expect(prepared.prompt.match(/x/g)).toHaveLength(4 * 14 * 1024)
  expect(await owner.load(sources, 'subagent')).toEqual([])
  expect((await owner.resources(sources, 'subagent')).prompt).toBe('')
  expect(state.fork).not.toHaveBeenCalled()
})

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>())
vi.mock('./pluginHost', () => ({ openPluginPage: vi.fn() }))

it('returns a private backend failure through the expert plugin list', async () => {
  const [source] = await freezeExpertPlugins(state.experts[0]), store = expertPluginStore(source)
  const manifestPath = join(source.directory, 'plugins/owned/PLUGIN.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  await writeFile(manifestPath, JSON.stringify({ ...manifest, ui: 'index.html' }))
  await writeFile(join(source.directory, 'plugins/owned/index.html'), '<html></html>')
  const address = await store.exclusive(() => expertPluginSettingsAddress(store, 'owned'))
  const { runtime } = resolvePluginAddress(address)
  await runtime.backends.start('owned')
  const child = state.fork.mock.results[0].value as Child
  child.emit('exit', 17)
  expect(runtime.backends.status('owned')).toMatchObject({ backendStatus: 'failed', backendError: 'Plugin backend exited (17).' })
  const { registerExpertPluginIpc } = await import('./expertPluginIpc')
  registerExpertPluginIpc()
  const listed = await handlers.get('experts:plugins')!({}, 'writer', 'list', [])
  expect(listed).toEqual([expect.objectContaining({ backendStatus: 'failed', backendError: 'Plugin backend exited (17).' })])
  await runtime.backends.stop('owned')
  expect(await handlers.get('experts:plugins')!({}, 'writer', 'list', [])).toEqual([expect.objectContaining({ backendStatus: 'stopped' })])
  expect(privatePluginStatus(store, 'owned').backendError).toBeUndefined()
})
