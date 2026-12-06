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
