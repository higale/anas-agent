import { randomUUID } from 'node:crypto'
import { samePath } from '../pathContainment'
import type { Expert } from '@shared/expert'
import type { ExpertPluginSource } from '@shared/expertPlugins'
import { pluginResourceRef } from '@shared/pluginTools'
import { pluginCapabilityEnabled } from '@shared/pluginCapabilities'
import { getDataDir } from '../config/dataDir'
import { readExpertPackages } from '../expertPackages'
import { PluginStore } from './pluginStore'
import { buildPluginPrompts, invokePluginTool, privatePluginBackends, registerPluginAddress, registerPrivatePluginRuntime, stopPrivatePluginRuntimes, type PluginRuntime } from './pluginRuntime'
import { pluginToolDefinitions } from '../agent/pluginToolRuntime'

const stores = new Map<string, PluginStore>()
const settingsRuntimes = new Map<PluginStore, ReturnType<typeof createPrivateRuntime>>()

function createPrivateRuntime(store: PluginStore) {
  const prefix = `expert-${randomUUID().replaceAll('-', '')}`
  const ids = new Map<string, string>()
  const address = (id: string) => {
    let value = ids.get(id)
    if (!value) {
      value = `${prefix}-${ids.size}-${store.expert!.key}`
      ids.set(id, value)
      registerPluginAddress(value, runtime, id, () => {
        if (runtime.revoked) throw new Error('Expert plugin scope has ended.')
        store.assertActive()
      })
    }
    return value
  }
  const runtime: PluginRuntime = { store, backends: privatePluginBackends(store, address) }
  return { runtime, address, unregister: registerPrivatePluginRuntime(runtime) }
}

/** Called under the package/store locks. Opening settings never grants Agent capabilities. */
export async function expertPluginSettingsAddress(store: PluginStore, id: string): Promise<string> {
  const manifest = await store.requireEnabled(id)
  if (!manifest.ui) throw new Error('Plugin has no UI entry.')
  store.assertActive()
  let current = settingsRuntimes.get(store)
  if (!current || current.runtime.revoked) {
    current?.unregister()
    current = createPrivateRuntime(store)
    settingsRuntimes.set(store, current)
  }
  current.runtime.backends.resumeAutomatic(id)
  return current.address(id)
}
export function expertPluginStore(source: Pick<ExpertPluginSource, 'key' | 'directory'>): PluginStore {
  const identity = JSON.stringify([getDataDir(), source.key, source.directory])
  let store = stores.get(identity)
  if (!store) { store = new PluginStore(getDataDir(), {}, source); stores.set(identity, store) }
  return store
}

export async function freezeExpertPlugins(expert: Expert): Promise<ExpertPluginSource[]> {
  if (!expert.directory || !expert.key) return []
  const source: ExpertPluginSource = { key: expert.key, id: expert.id, directory: expert.directory, tools: [], prompts: [], skills: [], errors: [] }
  const store = expertPluginStore(source)
  try { await store.exclusive(async () => {
    await store.recoverTransactions()
    for (const plugin of await store.list()) {
      for (const issue of plugin.loadErrors ?? []) source.errors.push({ plugin: plugin.id, error: `${issue.path}: ${issue.message}` })
      if (plugin.error) { source.errors.push({ plugin: plugin.id, error: plugin.error }); continue }
      if (!plugin.enabled || !plugin.manifest) continue
      source.tools.push(...plugin.manifest.tools.filter(item => pluginCapabilityEnabled(plugin.capabilityChoices, 'tool', item.id)).map(item => pluginResourceRef(plugin, 'tool', item.id)))
      source.prompts.push(...(plugin.manifest.prompts ?? []).filter(item => pluginCapabilityEnabled(plugin.capabilityChoices, 'prompt', item.id)).map(item => pluginResourceRef(plugin, 'prompt', item.id)))
      source.skills.push(...(plugin.manifest.skills ?? []).filter(item => pluginCapabilityEnabled(plugin.capabilityChoices, 'skill', item.id)).map(item => pluginResourceRef(plugin, 'skill', item.id)))
    }
  }) } catch (error) { source.errors.push({ plugin: '', error: String(error instanceof Error ? error.message : error) }) }
  return source.tools.length || source.prompts.length || source.skills.length || source.errors.length ? [source] : []
}

async function requireOwner(source: ExpertPluginSource): Promise<void> {
  const expert = (await readExpertPackages(getDataDir())).find(item => item.key === source.key)
  if (!expert?.enabled || !expert.directory || !samePath(expert.directory, source.directory)) throw new Error('Expert plugin package is no longer available in this run.')
}

/** Instances and page origins belong to one Agent lease; settings/data belong to the owning expert. */
export function createExpertPluginLease() {
  const runtimes = new Map<string, ReturnType<typeof createPrivateRuntime>>()
  let closed = false
  async function acquire(source: ExpertPluginSource) {
    if (closed) throw new Error('Expert plugin scope has ended.')
    await requireOwner(source)
    if (closed) throw new Error('Expert plugin scope has ended.')
    let current = runtimes.get(source.key)
    if (current?.runtime.revoked) throw new Error('Expert plugins were stopped; load them in a new turn.')
    if (!current) {
      const store = expertPluginStore(source)
      store.assertActive()
      current = createPrivateRuntime(store)
      runtimes.set(source.key, current)
    }
    return current
  }
  async function resources(sources: readonly ExpertPluginSource[], agent: 'main' | 'subagent', preview = false) {
    const tools: ReturnType<typeof pluginToolDefinitions> = [], prompts: string[] = [], available: ExpertPluginSource[] = []
    const errors: { expert_id: string; plugin?: string; error: string }[] = []
    for (const source of sources) {
      const report = (error: unknown, plugin?: string) => errors.push({ expert_id: source.id, ...(plugin === undefined ? {} : { plugin }), error: String(error instanceof Error ? error.message : error) })
      for (const error of source.errors) report(error.error, error.plugin)
      try {
        const { runtime } = await acquire(source)
        const definitions = await runtime.store.exclusive(async () => {
          const definitions: Awaited<ReturnType<PluginStore['resolveTools']>> = []
          for (const plugin of await runtime.store.list()) {
            for (const issue of plugin.loadErrors ?? []) report(`${issue.path}: ${issue.message}`, plugin.id)
            if (plugin.error) { report(plugin.error, plugin.id); continue }
            if (!plugin.enabled || !plugin.manifest) continue
            const selected = plugin.manifest.tools.filter(tool => pluginCapabilityEnabled(plugin.capabilityChoices, 'tool', tool.id))
              .map(tool => pluginResourceRef(plugin, 'tool', tool.id)).filter(id => source.tools.includes(id))
            try { definitions.push(...await runtime.store.resolveTools(selected)) }
            catch (error) { report(error, plugin.id) }
          }
          return definitions
        })
        const scopedDefinitions = definitions.flatMap(tool => {
          const name = `expert__${source.id}__${tool.name}`
          if (name.length > 64) {
            report(`Expert plugin tool name exceeds 64 characters: ${name}. Shorten the expert, plugin or tool ID.`, tool.pluginId)
            return []
          }
          return [{ ...tool, name }]
        })
        tools.push(...pluginToolDefinitions(scopedDefinitions, {
          preview, invoke: async (tool, args, options) => {
            await acquire(source)
            if (!runtime.backends.canStartAutomatically(tool.pluginId)) throw new Error('Expert plugin backend is stopped.')
            return invokePluginTool(tool, args, options, runtime)
          }
        }))
        prompts.push(await buildPluginPrompts(source.prompts, agent, runtime.store, (id, error) => report(error, id)))
        available.push(source)
      } catch (error) { report(error) }
    }
    return { tools, prompt: prompts.filter(Boolean).join('\n\n'), sources: available,
      errors: [...new Map(errors.map(error => [JSON.stringify(error), error])).values()] }
  }
  return {
    expired: () => [...runtimes.values()].some(owner => owner.runtime.revoked),
    async load(sources: readonly ExpertPluginSource[], agent: 'main' | 'subagent' = 'main') {
      // Validate the same static resources that model preparation will consume,
      // so load_expert can return their errors without starting a backend.
      return (await resources(sources, agent)).errors
    },
    resources,
    async close() {
      closed = true
      const results = await Promise.allSettled([...runtimes.entries()].map(async ([key, owner]) => {
        owner.runtime.revoked = true
        owner.unregister()
        await owner.runtime.backends.stopAll()
        runtimes.delete(key)
      }))
      const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (failures.length) throw new AggregateError(failures, `Could not cleanly stop expert plugins. ${failures.map(String).join('\n')}`)
    }
  }
}

export async function stopExpertPlugins(key: string, id?: string): Promise<void> {
  const failures: unknown[] = []
  try { await stopPrivatePluginRuntimes(key, id) } catch (error) { failures.push(error) }
  // A failed backend cleanup still revokes the old instances. Evict their stores
  // so an unchanged owner can be loaded again by a new turn.
  if (!id) for (const [store, owner] of settingsRuntimes) if (store.expert?.key === key) {
    try { owner.unregister() } catch (error) { failures.push(error) }
    finally { settingsRuntimes.delete(store) }
  }
  if (!id) for (const [identity, store] of stores) if (store.expert?.key === key) {
    try { await store.exclusive(() => store.cancelInstall()) } catch (error) { failures.push(error) }
    finally { stores.delete(identity) }
  }
  if (failures.length === 1) throw failures[0]
  if (failures.length) throw new AggregateError(failures, 'Could not cleanly stop expert plugins.')
}

export async function assertExpertPluginsIdle(key: string): Promise<void> {
  const owned = [...stores.values()].filter(store => store.expert?.key === key)
  const lock = (index: number): Promise<void> => index < owned.length ? owned[index].exclusive(() => lock(index + 1)) : (async () => {
    for (const store of owned) for (const plugin of await store.list()) await store.assertPackageIdle(plugin.id)
    for (const store of owned) store.retire()
  })()
  await lock(0)
}

export async function withExpertPluginResources<T>(paths: readonly string[] | null, operation: () => Promise<T>): Promise<T> {
  const list = [...stores.values()]
  const next = (index: number): Promise<T> => index < list.length ? list[index].withPackageResources(paths, () => next(index + 1)) : operation()
  return next(0)
}
