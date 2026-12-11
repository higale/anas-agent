import { createContext, useContext } from 'react'
import type { PluginsApi } from '@shared/plugins'

export const PluginApiContext = createContext<PluginsApi | undefined>(undefined)
export function usePluginApi(): PluginsApi { return useContext(PluginApiContext) ?? window.gale.plugins }
export function expertPluginsApi(id: string): PluginsApi {
  const call = <T,>(method: keyof PluginsApi, ...args: unknown[]) => window.gale.experts.pluginRequest(id, method, args) as Promise<T>
  return {
    list: () => call('list'), readPrompt: (...args) => call('readPrompt', ...args), install: file => call('install', file),
    confirmInstall: (...args) => call('confirmInstall', ...args), cancelInstall: (...args) => call('cancelInstall', ...args),
    move: (...args) => call('move', ...args), setEnabled: (...args) => call('setEnabled', ...args),
    setCapabilityEnabled: (...args) => call('setCapabilityEnabled', ...args), setSkillUse: (...args) => call('setSkillUse', ...args),
    uninstall: (...args) => call('uninstall', ...args), invoke: (...args) => call('invoke', ...args),
    readWidget: (...args) => call('readWidget', ...args), setShowInTitlebar: (...args) => call('setShowInTitlebar', ...args),
    openWindow: (...args) => call('openWindow', ...args), startBackend: (...args) => call('startBackend', ...args), stopBackend: (...args) => call('stopBackend', ...args),
    onChanged: callback => window.gale.plugins.onChanged(callback)
  }
}
