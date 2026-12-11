import { pluginResourceRef } from '../../shared/pluginTools'
import { EventEmitter } from 'node:events'
import { mkdtemp, realpath, rm, writeFile, readFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ root: '', bundled: '', fork: vi.fn(), send: vi.fn(), log: vi.fn() }))
vi.mock('../runtimeLogger', () => ({ runtimeLog: state.log }))
vi.mock('../config/dataDir', () => ({
  getDataDir: () => state.root,
  getBundledDataDir: () => state.bundled,
  getPluginExamplesDir: () => join(state.root, 'examples/plugins')
}))
vi.mock('../ipcSecurity', () => ({ isMainRendererWindow: () => true }))
vi.mock('electron', () => ({ app: { getAppPath: () => '/app' }, BrowserWindow: { getAllWindows: () => [{ webContents: { send: state.send } }] }, utilityProcess: { fork: state.fork } }))
class Child extends EventEmitter {
  postMessage = vi.fn((message: { stop?: boolean }) => { if (message.stop) queueMicrotask(() => this.emit('exit', 0)) })
  kill = vi.fn(() => { this.emit('exit', 1); return true })
}
let child: Child
let runtime: typeof import('./pluginRuntime')
const { prepareExamples } = createRequire(import.meta.url)('../../../scripts/prepare-examples.cjs') as {
  prepareExamples(source: string, target: string): Promise<void>
}
beforeEach(async () => {
  vi.resetModules()
  state.send.mockReset()
  state.root = await realpath(await mkdtemp(join(tmpdir(), 'anas-plugin-runtime-')))
  state.bundled = join(state.root, 'bundled')
  await prepareExamples(resolve('data/examples'), join(state.root, 'examples'))
  child = new Child()
  state.fork.mockReset().mockReturnValue(child)
  runtime = await import('./pluginRuntime')
  await runtime.initializePluginsStore()
  await runtime.pluginRuntime().store.install(join(state.root, 'examples/plugins/text-tools.zip'))
  const fixture = join(state.root, 'worker-fixture')
  await mkdir(fixture)
  await writeFile(join(fixture, 'PLUGIN.json'), JSON.stringify({ version: 0, id: 'fixture-worker', name: 'Fixture', plugin_version: '1.0.0', api_version: 2, backend: 'backend.cjs' }))
  await writeFile(join(fixture, 'backend.cjs'), 'module.exports = {}')
  await runtime.pluginRuntime().store.install(join(fixture, 'PLUGIN.json'))
})
afterEach(async () => { await runtime.stopPluginBackends(); await rm(state.root, { recursive: true, force: true }) })

it.each([false, true])('keeps backend stop notifications except during application exit (quitting=%s)', async quitting => {
  const prepared = await runtime.pluginRuntime().backends.prepare('example-text-tools')
  child.emit('message', { ready: true })
  await prepared.ready
  expect(state.send).toHaveBeenCalledWith('plugins:changed')
  state.send.mockClear()
  if (quitting) runtime.stopPluginChangeNotifications()
  await runtime.stopPluginBackends()
  runtime.changed()
  expect(child.postMessage).toHaveBeenCalledWith({ stop: true })
  expect(runtime.pluginRuntime().backends.status('example-text-tools')).toMatchObject({ backendStatus: 'stopped' })
  if (quitting) expect(state.send).not.toHaveBeenCalled()
  else expect(state.send).toHaveBeenCalledWith('plugins:changed')
})

it('ignores retired system resources without changing their files', async () => {
  const directory = join(state.root, 'plugins/_system/retired')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'PLUGIN.json'), JSON.stringify({ version: 0, id: 'retired' }))
  await runtime.initializePluginsStore()
  expect((await runtime.pluginRuntime().store.list()).map(plugin => plugin.id).sort()).toEqual(['example-text-tools', 'fixture-worker'])
  expect(JSON.parse(await readFile(join(directory, 'PLUGIN.json'), 'utf8'))).toEqual({ version: 0, id: 'retired' })
  expect(state.fork).not.toHaveBeenCalled()
})

it('assembles selected static prompts without a backend, honors prompt scope independently of tool switches, and reads replacements', async () => {
  const { store } = runtime.pluginRuntime()
  await store.install(resolve('data/examples/plugins/writing-helper/PLUGIN.json'))
  const selected = [await ref('writing-helper', 'prompt', 'writing-tone')]
  expect(await runtime.buildPluginPrompts([], 'main')).toBe('')
  expect(await runtime.buildPluginPrompts(selected, 'main')).toContain('preserve the author')
  expect(state.fork).not.toHaveBeenCalled()
  const path = await store.packageFile('example-text-tools', 'PLUGIN.json')
  const manifest = JSON.parse(await readFile(path, 'utf8'))
  const root = await store.packageDirectory('example-text-tools')
  await mkdir(join(root, 'prompts'))
  const instructions = 'Use plugin__example-text-tools__echo for the supplied text.'
  await writeFile(join(root, 'prompts/help.md'), instructions)
  manifest.prompts = [{ id: 'help', path: 'prompts/help.md', description: 'Help', scope: 'subagent', tools: ['echo'] }]
  await writeFile(path, JSON.stringify(manifest))
  const own = [await ref('example-text-tools', 'prompt', 'help')], tools = [await ref('example-text-tools', 'tool', 'echo')]
  expect(await runtime.buildPluginPrompts(own, 'subagent')).toBe(instructions)
  expect(await runtime.buildPluginPrompts(own, 'main')).toBe('')
  const text = await runtime.buildPluginPrompts([...own, ...own], 'subagent')
  expect(text).toBe(instructions)
  expect(await runtime.buildPluginPrompts([...selected, ...own, ...selected], 'subagent')).toBe(
    instructions + '\n\n' + await store.promptText('writing-helper', 'prompts/tone.md'))
  expect((await runtime.resolvePluginTools(tools)).map(tool => tool.name)).toEqual(['plugin__example-text-tools__echo'])
  expect(state.fork).not.toHaveBeenCalled()
  await store.setCapabilityEnabled('example-text-tools', 'prompt', ['help'], false)
  expect(await runtime.buildPluginPrompts(own, 'subagent')).toBe('')
  await store.setCapabilityEnabled('example-text-tools', 'prompt', ['help'], true)
  await store.setCapabilityEnabled('example-text-tools', 'tool', ['echo'], false)
  expect(await runtime.buildPluginPrompts(own, 'subagent')).toBe(instructions)
  await expect(runtime.resolvePluginTools(tools)).rejects.toThrow('Plugin tool is unavailable')
  await store.setCapabilityEnabled('example-text-tools', 'tool', ['echo'], true)
  await store.setEnabled('example-text-tools', false)
  expect(await runtime.buildPluginPrompts(own, 'subagent')).toBe('')
  await store.setEnabled('example-text-tools', true)
  await writeFile(join(root, 'prompts/help.md'), 'Updated instructions.')
  expect(await runtime.buildPluginPrompts(own, 'subagent')).toContain('Updated instructions.')
})

it('cancels during activation without dispatching later or killing another caller’s backend', async () => {
  const [snapshot] = await runtime.resolvePluginTools([await ref('example-text-tools', 'tool', 'echo')])
  const controller = new AbortController()
  const dispatch = vi.fn()
  const pending = runtime.invokePluginTool(snapshot, {}, { signal: controller.signal, onDispatch: dispatch })
  const failure = expect(pending).rejects.toThrow('cancelled early')
  await vi.waitFor(() => expect(state.fork).toHaveBeenCalled())
  controller.abort(new Error('cancelled early'))
  await failure
  expect(dispatch).not.toHaveBeenCalled()
  expect(child.kill).not.toHaveBeenCalled()
  child.emit('message', { ready: true })
  const next = runtime.invokePluginTool(snapshot, {}, { onDispatch: dispatch })
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledOnce())
  const sent = child.postMessage.mock.calls[0][0] as { id: number }
  child.emit('message', { id: sent.id, result: 'done' })
  expect(await next).toBe('done')
})

it('refuses a previously resolved tool after its capability is disabled without starting its backend', async () => {
  const [tool] = await runtime.resolvePluginTools([await ref('example-text-tools', 'tool', 'echo')])
  await runtime.pluginRuntime().store.setCapabilityEnabled('example-text-tools', 'tool', ['echo'], false)
  const onDispatch = vi.fn()
  await expect(runtime.invokePluginTool(tool, {}, { onDispatch })).rejects.toThrow('unavailable')
  expect(onDispatch).not.toHaveBeenCalled()
  expect(state.fork).not.toHaveBeenCalled()
})

it('rechecks capability switches after backend activation before dispatch', async () => {
  const [tool] = await runtime.resolvePluginTools([await ref('example-text-tools', 'tool', 'echo')])
  const onDispatch = vi.fn()
  const pending = runtime.invokePluginTool(tool, {}, { onDispatch })
  const failure = expect(pending).rejects.toThrow('unavailable')
  await vi.waitFor(() => expect(state.fork).toHaveBeenCalled())
  await runtime.pluginRuntime().store.setCapabilityEnabled('example-text-tools', 'tool', ['echo'], false)
  child.emit('message', { ready: true })
  await failure
  expect(onDispatch).not.toHaveBeenCalled()
  expect(child.kill).not.toHaveBeenCalled()
})

async function ref(id: string, kind: 'tool' | 'skill' | 'prompt', local: string) {
  const plugin = (await runtime.pluginRuntime().store.list()).find(plugin => plugin.id === id)!
  return pluginResourceRef(plugin, kind, local)
}

it('waits for every runtime to stop before restoring healthy backends after a cleanup failure', async () => {
  const { PluginBackends } = await import('./pluginBackend')
  const { store, backends: failing } = runtime.pluginRuntime()
  const healthy = new PluginBackends(store, () => {}), slow = new Child()
  const unregister = runtime.registerPrivatePluginRuntime({ store, backends: healthy })
  const children: Child[] = []
  state.fork.mockImplementation(() => {
    const next = children.length === 1 ? slow : new Child()
    children.push(next)
    setTimeout(() => next.emit('message', { ready: true }), 0)
    return next
  })
  slow.postMessage.mockImplementation(() => {})
  try {
    await failing.start('fixture-worker'); await healthy.start('fixture-worker')
    children[0].postMessage.mockImplementation(message => {
      if (message.stop) queueMicrotask(() => { children[0].emit('message', { stopError: 'deactivate failed' }); children[0].emit('exit', 0) })
    })
    const pause = runtime.pausePluginBackendsForDataOperation()!
    let settled = false
    const outcome = pause.stopped.then(() => { settled = true }, error => { settled = true; return error })
    await vi.waitFor(() => expect(failing.status('fixture-worker').backendStatus).toBe('failed'))
    expect(settled).toBe(false)
    expect(healthy.hasLiveWork()).toBe(true)
    slow.emit('exit', 0)
    expect(await outcome).toBeInstanceOf(AggregateError)
    await expect(pause.restore()).resolves.toBeUndefined()
    expect(healthy.status('fixture-worker').backendStatus).toBe('running')
    expect(healthy.canStartAutomatically('fixture-worker')).toBe(true)
    expect(failing.status('fixture-worker').backendStatus).toBe('failed')
    expect(children).toHaveLength(3)
  } finally { slow.emit('exit', 0); unregister(); await healthy.stopAll() }
})

it('waits for healthy runtime activation before reporting another runtime restore failure', async () => {
  const { PluginBackends } = await import('./pluginBackend')
  const { store, backends: failing } = runtime.pluginRuntime()
  const healthy = new PluginBackends(store, () => {}), children: Child[] = []
  const unregister = runtime.registerPrivatePluginRuntime({ store, backends: healthy })
  state.fork.mockImplementation(() => {
    const next = new Child()
    children.push(next)
    if (children.length <= 2) setTimeout(() => next.emit('message', { ready: true }), 0)
    return next
  })
  try {
    await failing.start('fixture-worker'); await healthy.start('fixture-worker')
    const pause = runtime.pausePluginBackendsForDataOperation()!
    await pause.stopped
    let settled = false
    const outcome = pause.restore().then(() => { settled = true }, error => { settled = true; return error })
    await vi.waitFor(() => expect(children).toHaveLength(4))
    children[2].emit('message', { ready: false, error: 'activation failed' })
    await vi.waitFor(() => expect(failing.status('fixture-worker').backendStatus).toBe('failed'))
    expect(settled).toBe(false)
    children[3].emit('message', { ready: true })
    expect(await outcome).toBeInstanceOf(AggregateError)
    expect(healthy.status('fixture-worker').backendStatus).toBe('running')
  } finally { unregister(); await healthy.stopAll() }
})
