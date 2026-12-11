import { app, ipcMain, nativeTheme, net, protocol, shell, type BrowserWindow } from 'electron'
import { pathToFileURL } from 'node:url'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { PluginCapabilityKind } from '@shared/pluginCapabilities'
import { PLUGIN_API_VERSION, PLUGIN_ICON_PATH, PLUGIN_SCHEME, requirePluginJson, requirePluginView, type PluginSummary, type PluginViewOptions, type PluginInstallResult } from '@shared/plugins'
import { getAppConfigSnapshot } from '../config/appConfig'
import { getPluginExamplesDir } from '../config/dataDir'
import { getConfiguredTranslator, resolveConfiguredLanguage } from '../languageStore'
import { handleMainIpc } from '../ipcSecurity'
import { runApplicationDataOperation } from '../applicationDataLifecycle'
import { dialogParentFromEvent, showModalOpenDialog } from '../modalDialog'
import { openExternalUrl } from '../appShell'
import { pluginSdk } from './pluginSdk'
import { readPluginWidget } from './pluginWidgets'
import type { PanelState, PanelLocation } from '@shared/panels'
import { panelPages as views } from '../panels/panelRegistry'
import { refreshPanelAppearance } from '../panels/panelHost'
import { pluginPanel, pluginBackendContext, pluginMoveTarget, pluginCloseTarget } from './pluginPanel'
import { pluginRuntime as runtime, changed, stopPluginBackends, setPluginBackendViews, setPluginBackendViewAction, notifyPluginViewsChanged, resolvePluginAddress, setPluginViewCloser, pluginIconAddress } from './pluginRuntime'

let installWatcher: { token: string; dispose(): void } | undefined
function clearInstallWatcher(token?: string): void {
  if (!installWatcher || (token !== undefined && installWatcher.token !== token)) return
  installWatcher.dispose()
  installWatcher = undefined
}

export async function closePluginHost(): Promise<void> {
  views.closeWhere(content => content.kind === 'plugin')
  await stopPluginBackends()
  clearInstallWatcher()
  const { store } = runtime()
  await store.exclusive(() => store.cancelInstall())
  changed()
}

export function registerPluginScheme(): void {
  // CSS image masks use CORS requests; only the bounded icon endpoint grants cross-origin reads.
  protocol.registerSchemesAsPrivileged([{ scheme: PLUGIN_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }])
}

export function registerPluginProtocol(): void {
  protocol.handle(PLUGIN_SCHEME, async request => {
    try {
      if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 })
      const url = new URL(request.url)
      const relativePath = decodeURIComponent(url.pathname.slice(1))
      if (relativePath.startsWith(PLUGIN_ICON_PATH)) {
        const { store, id } = pluginIconAddress(url.hostname)
        const { bytes, mime } = await store.iconResource(id, relativePath.slice(PLUGIN_ICON_PATH.length))
        return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': mime, 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" } })
      }
      const { runtime: scoped, id } = resolvePluginAddress(url.hostname)
      const { store } = scoped
      await store.requireEnabled(id)
      if (relativePath === '_anas/sdk.js') return new Response(pluginSdk, { headers: { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' } })
      const path = await store.packageFile(id, relativePath)
      const response = await net.fetch(pathToFileURL(path).toString())
      const headers = new Headers(response.headers)
      headers.set('Cache-Control', 'no-store')
      headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; connect-src 'self' https: http: ws: wss:; worker-src 'self' blob:; media-src 'self' blob: data: https: http:; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'")
      return new Response(response.body, { status: response.status, headers })
    } catch {
      return new Response('Plugin resource unavailable. Check Settings > Plugins.', { status: 404 })
    }
  })
}

export async function openPluginPage(address: string, target: 'window' | 'home' = 'window'): Promise<void> {
  const { runtime } = resolvePluginAddress(address)
  await invoke(address, target === 'home' ? 'host.openHome' : 'host.openView', target === 'home' ? undefined : { instanceId: 'main', location: 'window' }, undefined, () => {
    if (runtime.revoked) throw new Error('Plugin scope has ended.')
    runtime.store.assertActive()
  })
}

async function invoke(address: string, method: unknown, params: unknown, caller?: PanelState, assertAvailable = () => {}, parent?: BrowserWindow): Promise<unknown> {
  const { runtime: scoped, id } = resolvePluginAddress(address)
  if (method === 'host.selectDirectory' || method === 'host.showItemInFolder') {
    requirePluginJson(params ?? null)
    if (!caller) throw new Error('Plugin page required.')
    if (params != null && (typeof params !== 'object' || Array.isArray(params))) throw new Error('Invalid file dialog options.')
    await runApplicationDataOperation(() => scoped.store.requireEnabled(id))
    const input = params as { title?: unknown; path?: unknown } | null
    if (method === 'host.selectDirectory') {
      if (input?.title !== undefined && (typeof input.title !== 'string' || input.title.length > 200)) throw new Error('Invalid directory dialog title.')
      // A modal dialog must not retain the application data lock while waiting for the user.
      const result = await showModalOpenDialog(parent, { ...(typeof input?.title === 'string' ? { title: input.title } : {}), properties: ['openDirectory', 'createDirectory'] })
      await runApplicationDataOperation(() => scoped.store.requireEnabled(id))
      if (!views.list().some(view => view.viewId === caller.viewId)) throw new Error('Plugin page closed.')
      return result.canceled ? null : result.filePaths[0] ?? null
    }
    if (typeof input?.path !== 'string' || !isAbsolute(input.path) || input.path.includes('\0') || input.path.length > 32768) throw new Error('Invalid local path.')
    await stat(input.path)
    shell.showItemInFolder(input.path)
    return null
  }
  if (method === 'host.openHome' || method === 'host.openView') {
    const prepared = await runApplicationDataOperation(async () => {
      requirePluginJson(params ?? null)
      const { store } = scoped
      await refreshPanelAppearance()
      return store.exclusive(async () => {
        assertAvailable()
        const options: PluginViewOptions = method === 'host.openHome'
          ? { instanceId: 'main', location: (await store.home(id)).location } : requirePluginView(params)
        const manifest = await store.requireEnabled(id)
        if (!manifest.ui) throw new Error('Plugin has no UI entry.')
        const summary = await store.read(id)
        assertAvailable()
        return { ready: views.open(pluginPanel(summary, options, address)) }
      })
    })
    await prepared.ready
    return null
  }
  if (method === 'host.moveView') {
    const target = await runApplicationDataOperation(async () => {
      requirePluginJson(params ?? null)
      const input = params as { location?: unknown; instanceId?: unknown } | undefined
      await scoped.store.requireEnabled(id)
      assertAvailable()
      const panel = pluginMoveTarget(address, views.list(), caller, input?.location, input?.instanceId)
      return { viewId: panel.viewId, location: input!.location as PanelLocation }
    })
    await views.move(target.viewId, target.location)
    return null
  }
  if (method === 'host.closeView') {
    const target = await runApplicationDataOperation(async () => {
      requirePluginJson(params ?? null)
      await scoped.store.requireEnabled(id)
      assertAvailable()
      return pluginCloseTarget(address, views.list(), (params as { instanceId?: unknown } | null)?.instanceId)
    })
    // Disposal may call the plugin backend. Do not hold application/store locks.
    if (target) await views.close(target.viewId)
    return null
  }
  return runApplicationDataOperation(() => invokeData(address, method, params, caller))
}

async function invokeData(address: string, method: unknown, params: unknown, caller?: PanelState): Promise<unknown> {
  requirePluginJson(params ?? null)
  const { runtime: scoped, id } = resolvePluginAddress(address)
  const { store, backends } = scoped
  const input = params && typeof params === 'object' && !Array.isArray(params) ? params as Record<string, unknown> : {}
  switch (method) {
    case 'host.home': return store.exclusive(() => store.home(id))
    case 'host.info': {
      await store.requireEnabled(id)
      const config = await getAppConfigSnapshot()
      const language = await resolveConfiguredLanguage(config.settings.language)
      const view = caller
      return { apiVersion: PLUGIN_API_VERSION, appVersion: app.getVersion(), pluginId: address,
        language: language.code,
        theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light', fontSize: config.settings.fontSize,
        ...(view ? { view: { instanceId: view.content.kind === 'plugin' ? view.content.instanceId : undefined, location: view.location } } : {}) }
    }
    case 'host.languages': return store.exclusive(() => store.languageResources(id))
    case 'host.openExternal':
      await store.requireEnabled(id)
      if (typeof input.url !== 'string' || input.url.length > 8192) throw new Error('Invalid external URL.')
      return openExternalUrl(input.url)
    case 'data.get': return store.exclusive(() => store.data(id, input.key))
    case 'data.set': return store.exclusive(() => store.data(id, input.key, true, input.value))
    case 'settings.get': return store.exclusive(() => store.settings(id))
    case 'settings.set': {
      const result = await store.exclusive(() => store.settings(id, { revision: input.revision, values: input.values }))
      changed()
      return result
    }
    case 'backend.call': {
      if (input.concurrent !== undefined && typeof input.concurrent !== 'boolean') throw new Error('Invalid backend call options.')
      const prepared = await store.exclusive(() => backends.prepare(id))
      await prepared.ready
      return backends.call(id, input.method, input.params, prepared, () => pluginBackendContext(address, views.list(), caller), { concurrent: input.concurrent as boolean | undefined })
    }
    default: throw new Error('Unknown plugin host method.')
  }
}

export function registerPluginIpc(): void {
  handleMainIpc('plugins:readWidget', (_event, id: string, widgetId: unknown, modelConfigId: unknown, action: unknown) => {
    const { store, backends } = runtime()
    return readPluginWidget(store, backends, id, widgetId, modelConfigId, action)
  })
  views.onChanged(notifyPluginViewsChanged)
  setPluginViewCloser(address => views.closeWhere(content => content.kind === 'plugin' && content.pluginId === address))
  setPluginBackendViews(id => pluginBackendContext(id, views.list()).views)
  setPluginBackendViewAction((id, method, params, assertAvailable) => invoke(id, 'host.' + method, params, undefined, assertAvailable))
  handleMainIpc('plugins:list', async (): Promise<PluginSummary[]> => {
    const { store, backends } = runtime()
    return store.exclusive(async () => (await store.list()).map(item => ({ ...item, ...backends.status(item.id) })))
  })
  handleMainIpc('plugins:readPrompt', async (_event, id, promptId) => {
    if (typeof id !== 'string' || typeof promptId !== 'string') throw new Error('Invalid plugin prompt request.')
    const { store } = runtime()
    return store.exclusive(() => store.readPrompt(id, promptId))
  })
  handleMainIpc('plugins:install', async (event, sourcePath?: unknown): Promise<PluginInstallResult | null> => {
    if (sourcePath === undefined) {
      const config = await getAppConfigSnapshot()
      const t = await getConfiguredTranslator(config.settings.language)
      const result = await showModalOpenDialog(dialogParentFromEvent(event), {
        properties: ['openFile'], title: t('plugins.install'), defaultPath: getPluginExamplesDir(),
        filters: [
          { name: t('plugins.install_zip_filter'), extensions: ['zip'] },
          { name: t('plugins.install_manifest_filter'), extensions: ['json'] }
        ]
      })
      if (result.canceled || !result.filePaths[0]) return null
      sourcePath = result.filePaths[0]
    }
    if (typeof sourcePath !== 'string' || !isAbsolute(sourcePath)) throw new Error('Select a local plugin ZIP file, directory or PLUGIN.json.')
    const source = sourcePath
    const { store } = runtime()
    const item = await store.exclusive(async () => {
      clearInstallWatcher()
      const preview = await store.prepareInstall(source)
      if (event.sender.isDestroyed()) { await store.cancelInstall(preview.token); return null }
      if (!preview.installed) return store.finishInstall(preview.token)
      const cleanup = () => {
        clearInstallWatcher(preview.token)
        void store.exclusive(() => store.cancelInstall(preview.token)).catch(error => console.error('Plugin install cleanup failed.', error))
      }
      event.sender.once('destroyed', cleanup)
      installWatcher = { token: preview.token, dispose: () => { event.sender.removeListener('destroyed', cleanup) } }
      return { replacement: preview }
    }).finally(changed)
    return item
  })
  handleMainIpc('plugins:confirmInstall', async (_event, token: string, deleteData = false) => {
    if (typeof token !== 'string' || typeof deleteData !== 'boolean') throw new Error('Invalid plugin replacement options.')
    clearInstallWatcher(token)
    const { store, backends } = runtime()
    try {
      return await store.exclusive(() => store.finishInstall(token, { replace: true, deleteData }, async id => {
        views.closeWhere(content => content.kind === 'plugin' && content.pluginId === id)
        await backends.stop(id)
      }))
    } finally { changed() }
  })
  handleMainIpc('plugins:cancelInstall', async (_event, token: string) => {
    if (typeof token !== 'string') throw new Error('Invalid plugin installation token.')
    clearInstallWatcher(token)
    const { store } = runtime()
    await store.exclusive(() => store.cancelInstall(token))
  })
  handleMainIpc('plugins:move', async (_event, id: string, direction: -1 | 1) => {
    const { store } = runtime()
    await store.exclusive(() => store.move(id, direction))
    changed()
  })
  handleMainIpc('plugins:setEnabled', async (_event, id: string, enabled: boolean) => {
    const { store, backends } = runtime()
    await store.exclusive(async () => {
      await store.setEnabled(id, enabled)
      if (enabled) backends.resumeAutomatic(id)
      if (!enabled) { views.closeWhere(content => content.kind === 'plugin' && content.pluginId === id); await backends.stop(id) }
    })
    changed()
  })
  handleMainIpc('plugins:setCapabilityEnabled', async (_event, id: string, kind: PluginCapabilityKind, ids: string[], enabled: boolean) => {
    const { store } = runtime()
    const choices = await store.exclusive(() => store.setCapabilityEnabled(id, kind, ids, enabled))
    changed()
    return choices
  })
  handleMainIpc('plugins:setShowInTitlebar', async (_event, id: string, show: boolean) => {
    const { store } = runtime()
    await store.exclusive(() => store.setShowInTitlebar(id, show))
    changed()
  })
  handleMainIpc('plugins:setSkillUse', async (_event, id: string, skillId: string, update: import('@shared/pluginPackageSettings').PluginSkillUse) => {
    const { store } = runtime()
    const result = await store.exclusive(() => store.setSkillUse(id, skillId, update))
    changed()
    return result
  })
  handleMainIpc('plugins:uninstall', async (_event, id: string, deleteData = false) => {
    if (typeof deleteData !== 'boolean') throw new Error('Invalid plugin data deletion option.')
    const { store, backends } = runtime()
    if (store.isBuiltin(id)) throw new Error('Built-in plugins can be disabled, but cannot be uninstalled.')
    await store.exclusive(async () => {
      await store.assertPackageIdle(id)
      views.closeWhere(content => content.kind === 'plugin' && content.pluginId === id)
      await backends.stop(id)
      await store.uninstall(id, deleteData)
    }).finally(changed)
  })
  handleMainIpc('plugins:openWindow', async (_event, id: string) => {
    await openPluginPage(id)
  })
  handleMainIpc('plugins:startBackend', async (_event, id: string) => {
    runtime().backends.resumeAutomatic(id)
    await (await runtime().store.exclusive(() => runtime().backends.prepare(id))).ready
  })
  handleMainIpc('plugins:stopBackend', (_event, id: string) => runtime().store.exclusive(() => runtime().backends.stop(id)))
  handleMainIpc('plugins:invoke', (_event, id: string, method: unknown, params: unknown) => invoke(id, method, params))
  ipcMain.handle('panel-page:plugin', (event, pageId: unknown, method: unknown, params: unknown) => {
    const page = views.pageContext(event, pageId)
    const caller = { ...page.view, location: page.location }
    if (caller.content.kind !== 'plugin') throw new Error('Plugin page required.')
    const { pluginId } = caller.content
    return invoke(pluginId, method, params, caller, undefined, dialogParentFromEvent(event))
  })
}
