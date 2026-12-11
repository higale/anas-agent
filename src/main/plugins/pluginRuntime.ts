import { pluginCapabilityEnabled } from '@shared/pluginCapabilities'
import { BrowserWindow } from 'electron'
import type { ResolvedPluginTool } from '@shared/pluginTools'
import type { PluginBackendCallContext } from '@shared/plugins'
import { pluginResourceRef } from '@shared/pluginTools'
import { getDataDir } from '../config/dataDir'
import { isMainRendererWindow } from '../ipcSecurity'
import { runApplicationDataOperation } from '../applicationDataLifecycle'
import { PluginStore } from './pluginStore'
import { PluginBackends, type PluginViewAction } from './pluginBackend'

let store: PluginStore | undefined
let backends: PluginBackends | undefined
let changeNotificationsEnabled = true
let viewAction: PluginViewAction | undefined
export function setPluginBackendViewAction(action: PluginViewAction): void { viewAction = action }

let readViews: ((id: string) => PluginBackendCallContext['views']) | undefined
export interface PluginRuntime { store: PluginStore; backends: PluginBackends; revoked?: boolean }
const privateRuntimes = new Set<PluginRuntime>()
const addresses = new Map<string, { runtime: PluginRuntime; id: string; available(): void }>()
const iconAddresses = new Map<string, { store: PluginStore; id: string }>()
export function registerPluginIconAddress(address: string, store: PluginStore, id: string): void { iconAddresses.set(address, { store, id }) }
export function pluginIconAddress(address: string): { store: PluginStore; id: string } {
  const icon = iconAddresses.get(address)
  if (icon) return icon
  const { runtime, id } = resolvePluginAddress(address)
  return { store: runtime.store, id }
}
let closeViews: ((address: string) => void) | undefined
export function setPluginViewCloser(close: (address: string) => void): void { closeViews = close }
export function privatePluginBackends(store: PluginStore, address: (id: string) => string): PluginBackends {
  return new PluginBackends(store, changed, undefined, undefined, id => readViews?.(address(id)) ?? [],
    (id, method, params, assertAvailable) => {
      if (!viewAction) throw new Error('Plugin host services are not ready.')
      return viewAction(address(id), method, params, assertAvailable)
    }, address)
}
export function registerPrivatePluginRuntime(runtime: PluginRuntime): () => void {
  privateRuntimes.add(runtime)
  return () => {
    privateRuntimes.delete(runtime)
    for (const [address, value] of addresses) if (value.runtime === runtime) {
      closeViews?.(address)
      addresses.delete(address)
    }
  }
}
export function registerPluginAddress(address: string, runtime: PluginRuntime, id: string, available: () => void): void {
  addresses.set(address, { runtime, id, available })
}
/** Read every live instance owned by this package without creating a runtime. */
export function privatePluginStatus(store: PluginStore, id: string): ReturnType<PluginBackends['status']> {
  const states = [...privateRuntimes].filter(runtime => runtime.store === store).map(runtime => runtime.backends.status(id))
  const errors = [...new Set(states.flatMap(state => state.backendError ? [state.backendError] : []))]
  const backendStatus = (['failed', 'running', 'starting', 'stopped'] as const).find(status => states.some(state => state.backendStatus === status)) ?? 'stopped'
  return { backendStatus, ...(errors.length ? { backendError: errors.join('\n') } : {}) }
}
export function resolvePluginAddress(address: string): { runtime: PluginRuntime; id: string } {
  if (iconAddresses.has(address)) throw new Error('Expert plugin settings cannot activate runtime resources.')
  const privateRuntime = addresses.get(address)
  if (privateRuntime) { privateRuntime.available(); return privateRuntime }
  return { runtime: pluginRuntime(), id: address }
}
export async function stopPrivatePluginRuntimes(key: string, id?: string): Promise<void> {
  const selected = [...privateRuntimes].filter(runtime => runtime.store.expert?.key === key)
  if (!id) for (const runtime of selected) runtime.revoked = true
  for (const [address, value] of addresses) if (selected.includes(value.runtime) && (!id || value.id === id)) closeViews?.(address)
  const results = await Promise.allSettled(selected.map(runtime => id ? runtime.backends.stop(id) : runtime.backends.stopAll()))
  const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
  if (errors.length) throw new AggregateError(errors, 'Could not stop expert plugin backends.')
}

export function setPluginBackendViews(reader: (id: string) => PluginBackendCallContext['views']): void { readViews = reader }

// Process exit is final; data restore and ordinary backend stops keep notifications enabled.
export function stopPluginChangeNotifications(): void { changeNotificationsEnabled = false }

export function changed(): void {
  if (!changeNotificationsEnabled) return
  for (const window of BrowserWindow.getAllWindows()) {
    if (isMainRendererWindow(window)) window.webContents.send('plugins:changed')
  }
}

/** Called before opening the application, or while plugin runtimes are closed for restore. */
export async function initializePluginsStore(): Promise<void> {
  await pluginRuntime().store.exclusive(async () => {
    await pluginRuntime().store.recoverTransactions()
  })
}

export function pluginRuntime(): { store: PluginStore; backends: PluginBackends } {
  if (!store) {
    store = new PluginStore(getDataDir())
    backends = new PluginBackends(store, changed, undefined, undefined, id => {
      if (!readViews) throw new Error('Plugin host services are not ready.')
      return readViews(id)
    }, (id, method, params, assertAvailable) => {
      if (!viewAction) throw new Error('Plugin host services are not ready.')
      return viewAction(id, method, params, assertAvailable)
    })
  }
  return { store, backends: backends! }
}

export async function resolvePluginTools(selection: readonly string[]): Promise<ResolvedPluginTool[]> {
  if (!selection.length) return []
  const { store } = pluginRuntime()
  return store.exclusive(() => store.resolveTools(selection))
}

export async function buildPluginPrompts(selection: readonly string[], agent: 'main' | 'subagent', source = pluginRuntime().store,
  onError?: (pluginId: string, error: unknown) => void): Promise<string> {
  if (!selection.length) return ''
  const store = source
  return store.exclusive(async () => {
    const fragments: string[] = []
    let bytes = 0
    const declarations = (await store.list()).filter(plugin => !plugin.error && plugin.enabled && plugin.manifest)
      .flatMap(plugin => (plugin.manifest!.prompts ?? []).map(prompt => ({ plugin, prompt, ref: pluginResourceRef(plugin, 'prompt', prompt.id) })))
    const selected = new Set(selection)
    const ordered = declarations.filter(item => selected.has(item.ref)).sort((a, b) => {
      const left = `${a.plugin.id}:prompt:${a.prompt.id}`, right = `${b.plugin.id}:prompt:${b.prompt.id}`
      return left < right ? -1 : left > right ? 1 : 0
    })
    for (const { plugin, prompt } of ordered) {
      const pluginId = plugin.id, localId = prompt.id
      if (!plugin.enabled || plugin.error || !pluginCapabilityEnabled(plugin.capabilityChoices, 'prompt', localId)) continue
      if (!prompt || (prompt.scope !== 'all' && prompt.scope !== agent)) continue
      try {
        const contents = await store.promptText(pluginId, prompt.path)
        const nextBytes = bytes + Buffer.byteLength(contents)
        if (nextBytes > 64 * 1024) throw new Error('Selected plugin prompts exceed 64 KiB.')
        bytes = nextBytes
        fragments.push(contents)
      } catch (error) {
        if (!onError) throw error
        onError(pluginId, error)
      }
    }
    return fragments.join('\n\n')
  })
}

export async function invokePluginTool(tool: ResolvedPluginTool, params: unknown, options: {
  signal?: AbortSignal; onDispatch(): void
}, runtime: PluginRuntime = pluginRuntime()): Promise<unknown> {
  const { result } = await runApplicationDataOperation(async () => {
    const { store, backends } = runtime
    const available = () => { if (runtime.revoked) throw new Error('Expert plugin scope has ended.'); store.assertActive() }
    available()
    options.signal?.throwIfAborted()
    const prepared = await store.exclusive(async () => {
      available()
      await store.requireTool(tool)
      return backends.prepare(tool.pluginId)
    })
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(options.signal?.reason ?? new Error('Plugin call cancelled before dispatch.'))
      if (options.signal?.aborted) { abort(); return }
      options.signal?.addEventListener('abort', abort, { once: true })
      void prepared.ready.then(resolve, reject).finally(() => options.signal?.removeEventListener('abort', abort))
    })
    // Hold the installation lock through dispatch, not through the long-running call.
    const { result } = await store.exclusive(async () => {
      available()
      options.signal?.throwIfAborted()
      await store.requireTool(tool)
      return { result: backends.tool(tool.pluginId, tool.handler, params, prepared, { ...options,
        onDispatch: () => { available(); options.onDispatch() }, timeoutMs: tool.timeoutSeconds * 1000 }) }
    })
    return { result }
  })
  return result
}

export function notifyPluginViewsChanged(): void { backends?.viewsChanged(); for (const runtime of privateRuntimes) runtime.backends.viewsChanged() }

export function hasPluginWork(): boolean { return Boolean(backends?.hasLiveWork() || [...privateRuntimes].some(runtime => runtime.backends.hasLiveWork())) }

export function pausePluginBackendsForDataOperation(): ReturnType<PluginBackends['pauseForDataOperation']> | undefined {
  const paused = [...(backends ? [backends] : []), ...[...privateRuntimes].map(runtime => runtime.backends)].map(backend => backend.pauseForDataOperation())
  const settle = async (operations: Promise<void>[], message: string) => {
    const results = await Promise.allSettled(operations)
    const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length) throw new AggregateError(failures, message)
  }
  return {
    stopped: settle(paused.map(item => item.stopped), 'Could not cleanly stop plugin backends for data maintenance.'),
    restore: () => settle(paused.map(item => item.restore()), 'Data operation finished, but some plugin backends could not be restarted.')
  }
}

export async function stopPluginBackends(): Promise<void> {
  const results = await Promise.allSettled([backends?.stopAll(), ...[...privateRuntimes].map(runtime => runtime.backends.stopAll())])
  const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
  if (errors.length) throw new AggregateError(errors, 'Could not stop plugin backends.')
}
