import { isAbsolute } from 'node:path'
import type { PluginsApi } from '@shared/plugins'
import { withExpertPackage } from '../expertPackages'
import { handleMainIpc } from '../ipcSecurity'
import { dialogParentFromEvent, showModalOpenDialog } from '../modalDialog'
import { expertPluginSettingsAddress, expertPluginStore, stopExpertPlugins } from './expertPlugins'
import { openPluginPage } from './pluginHost'
import { changed, privatePluginStatus, registerPluginIconAddress } from './pluginRuntime'

/** Explicit page launches use a settings runtime, independent of Agent leases. */
export function registerExpertPluginIpc(): void {
  handleMainIpc('experts:plugins', async (event, expertId: string, method: keyof PluginsApi, args: unknown[]) => {
    if (!Array.isArray(args)) throw new Error('Invalid expert plugin request.')
    if (method === 'openWindow' || (method === 'invoke' && args[1] === 'host.openHome')) {
      const id = args[0]
      if (typeof id !== 'string') throw new Error('Invalid plugin ID.')
      const address = await withExpertPackage(expertId, async expert => {
        const store = expertPluginStore({ key: expert.key!, directory: expert.directory! })
        return store.exclusive(() => expertPluginSettingsAddress(store, id))
      })
      // Page initialization can call back into the host; release both locks before waiting.
      return openPluginPage(address, method === 'openWindow' ? 'window' : 'home')
    }
    if (method === 'install' && args[0] === undefined) {
      const result = await showModalOpenDialog(dialogParentFromEvent(event), { properties: ['openFile'], filters: [{ name: 'Plugin ZIP / PLUGIN.json', extensions: ['zip', 'json'] }] })
      if (result.canceled || !result.filePaths[0]) return null
      args = [result.filePaths[0]]
    }
    return withExpertPackage(expertId, async expert => {
      const store = expertPluginStore({ key: expert.key!, directory: expert.directory! })
      return store.exclusive(async () => {
        const [id, value, extra, enabled] = args
        const requireId = () => { if (typeof id !== 'string') throw new Error('Invalid plugin ID.'); return id }
        switch (method) {
          case 'list':
            await store.recoverTransactions()
            return (await store.list()).map(plugin => {
              const assetId = `expert-${expert.key}-${plugin.id}`
              registerPluginIconAddress(assetId, store, plugin.id)
              return { ...plugin, ...privatePluginStatus(store, plugin.id), assetId, expertKey: expert.key }
            })
          case 'readPrompt': return store.readPrompt(requireId(), value as string)
          case 'install': {
            if (typeof id !== 'string' || !isAbsolute(id)) throw new Error('Select a local plugin package.')
            const preview = await store.prepareInstall(id)
            if (event.sender.isDestroyed()) { await store.cancelInstall(preview.token); return null }
            if (preview.installed) return { replacement: preview }
            return store.finishInstall(preview.token)
          }
          case 'confirmInstall': return store.finishInstall(requireId(), { replace: true, deleteData: value as boolean | undefined }, id => stopExpertPlugins(expert.key!, id))
          case 'cancelInstall': return store.cancelInstall(requireId())
          case 'move': return store.move(requireId(), value as -1 | 1)
          case 'setEnabled':
            await store.setEnabled(requireId(), value as boolean)
            if (!value) await stopExpertPlugins(expert.key!, id as string)
            return
          case 'setCapabilityEnabled': return store.setCapabilityEnabled(requireId(), value as 'tool' | 'prompt', extra as string[], enabled as boolean)
          case 'setSkillUse': return store.setSkillUse(requireId(), value as string, extra as Parameters<typeof store.setSkillUse>[2])
          case 'uninstall':
            await store.assertPackageIdle(requireId())
            await stopExpertPlugins(expert.key!, id as string)
            return store.uninstall(id as string, value as boolean | undefined)
          case 'invoke':
            if (value === 'settings.get') return store.settings(requireId())
            if (value === 'settings.set') {
              if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw new Error('Invalid plugin settings update.')
              return store.settings(requireId(), extra as { revision: unknown; values: unknown })
            }
            throw new Error('Expert plugin runtime is available only to an Agent that loaded the expert.')
          default: throw new Error('Expert plugin operation is unavailable in settings.')
        }
      }).finally(() => { if (!['list', 'readPrompt'].includes(method) && !(method === 'invoke' && args[1] === 'settings.get')) changed() })
    })
  })
}
