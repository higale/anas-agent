import { act, renderHook, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TFunction } from 'i18next'
import type { AppConfigChange, AppConfigSnapshot } from '@shared/types'
import { applyLanguagePreference } from '../i18n'
import { useAppLifecycle } from './useAppLifecycle'
import { useAppChromeActions } from './useAppChromeActions'

vi.mock('../i18n', () => ({
  applyLanguagePreference: vi.fn(async () => {}),
  getLanguageOptions: () => [],
  systemLanguagePreference: 'system'
}))

const t = ((key: string) => key) as TFunction
const initial = {
  settings: { theme: 'dark', language: 'en', fontSize: 14, sidebarVisible: true },
  providers: [], experts: [{ id: 'old' }], subagents: [], customTools: [], mcpServers: []
} as unknown as AppConfigSnapshot

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function mountLifecycle(get = vi.fn(async () => initial)) {
  let notify!: (change: AppConfigChange) => void
  vi.stubGlobal('gale', {
    config: { get, onChanged: (listener: typeof notify) => { notify = listener; return () => {} } },
    projects: { list: vi.fn(async () => []) },
    inputHistory: { get: vi.fn(async () => ({})) },
    app: { getBuildInfo: vi.fn(async () => ({})), getIcon: vi.fn(async () => ''), onAboutRequested: () => () => {} }
  })
  const setters = {
    setAboutOpen: vi.fn(), setAppBuildInfo: vi.fn(), setAppIcon: vi.fn(), setAppMenuOpen: vi.fn(),
    setInputHistory: vi.fn(), setLanguageOptions: vi.fn(), setProjects: vi.fn(), setResolvedTheme: vi.fn()
  }
  const hook = renderHook(() => {
    const [config, setConfig] = useState<AppConfigSnapshot>()
    const lifecycle = useAppLifecycle({ config, setConfig, t, ...setters })
    return { config, setConfig, ...lifecycle }
  })
  return { ...hook, notify: (change: AppConfigChange) => notify(change) }
}

afterEach(() => vi.unstubAllGlobals())

describe('configuration publication ownership', () => {
  it('keeps a newer expert when a settings notification carries an older full catalog', async () => {
    const { result, notify } = mountLifecycle()
    await waitFor(() => expect(result.current.config).toBe(initial))
    const experts = [{ id: 'new', name: 'Newest' }] as AppConfigSnapshot['experts']
    act(() => result.current.setConfig({ ...initial, experts }))
    act(() => notify({ config: 'settings', key: 'settings', snapshot: {
      ...initial, settings: { ...initial.settings, sidebarVisible: false }
    } }))
    expect(result.current.config?.settings.sidebarVisible).toBe(false)
    expect(result.current.config?.experts).toEqual(experts)
  })

  it('publishes models and resolved default without reverting newer settings or resource definitions', async () => {
    const { result, notify } = mountLifecycle()
    await waitFor(() => expect(result.current.config).toBe(initial))
    const experts = [{ id: 'new' }] as AppConfigSnapshot['experts']
    act(() => result.current.setConfig({ ...initial, experts, settings: { ...initial.settings, language: 'zh-CN' } }))
    const providers = [{ id: 'provider', models: [] }] as unknown as AppConfigSnapshot['providers']
    const defaultModel = { id: 'model', displayName: 'Updated' } as AppConfigSnapshot['defaultModel']
    act(() => notify({ config: 'models', key: 'providers', snapshot: { ...initial, providers, defaultModelId: 'model', defaultModel } }))
    expect(result.current.config).toMatchObject({ providers, defaultModelId: 'model', defaultModel, experts, settings: { language: 'zh-CN' } })
    expect(applyLanguagePreference).toHaveBeenLastCalledWith('zh-CN')
  })

  it('clears the memory model only when its target disappears from the published providers', async () => {
    const { result, notify } = mountLifecycle()
    await waitFor(() => expect(result.current.config).toBe(initial))
    const providers = [{ id: 'provider', models: [{ id: 'memory' }] }] as AppConfigSnapshot['providers']
    act(() => result.current.setConfig({ ...initial, providers, settings: { ...initial.settings, memoryModelId: 'memory' } }))
    act(() => notify({ config: 'models', key: 'providers', snapshot: { ...initial, providers } }))
    expect(result.current.config?.settings.memoryModelId).toBe('memory')
    act(() => notify({ config: 'models', key: 'providers', snapshot: { ...initial, providers: [] } }))
    expect(result.current.config?.settings.memoryModelId).toBeNull()
  })

  it('publishes default model selection without replacing provider definitions or settings', async () => {
    const { result, notify } = mountLifecycle()
    await waitFor(() => expect(result.current.config).toBe(initial))
    const providers = [{ id: 'updated-provider', models: [] }] as unknown as AppConfigSnapshot['providers']
    act(() => result.current.setConfig({ ...initial, providers, settings: { ...initial.settings, language: 'zh-CN' } }))
    act(() => notify({ config: 'settings', key: 'default_model_id', snapshot: { ...initial, defaultModelId: 'selected' } }))
    expect(result.current.config).toMatchObject({ providers, defaultModelId: 'selected', settings: { language: 'zh-CN' } })
  })

  it.each(['initial', 'retry'])('does not let a late %s load overwrite a notification received while loading', async phase => {
    const pending = deferred<AppConfigSnapshot>()
    const get = vi.fn(async () => initial)
    if (phase === 'retry') get.mockRejectedValueOnce(new Error('temporarily unavailable'))
    get.mockImplementationOnce(() => pending.promise)
    const { result, notify } = mountLifecycle(get)
    if (phase === 'retry') {
      await waitFor(() => expect(result.current.initialLoad.config.phase).toBe('error'))
      act(() => result.current.retryInitialResource('config'))
    }
    act(() => notify({ config: 'settings', key: 'language', snapshot: { ...initial, settings: { ...initial.settings, language: 'zh-CN' } } }))
    await act(async () => pending.resolve(initial))
    await waitFor(() => expect(result.current.initialLoad.config.phase).toBe('ready'))
    expect(result.current.config?.settings.language).toBe('zh-CN')
    expect(applyLanguagePreference).toHaveBeenLastCalledWith('zh-CN')
  })

  it('keeps unrelated changes when the sidebar save reply arrives late', async () => {
    const pending = deferred<AppConfigSnapshot>()
    vi.stubGlobal('gale', {
      config: { updateSettings: vi.fn(() => pending.promise) },
      app: { onHelpRequested: () => () => {} }
    })
    const { result } = renderHook(() => {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(initial)
      const chrome = useAppChromeActions({ setConfig, sidebarVisible: config!.settings.sidebarVisible,
        onOpenHelp: vi.fn(), onOpenSettings: vi.fn(), setAboutOpen: vi.fn(), setAppMenuOpen: vi.fn(), setError: vi.fn(), t })
      return { config, setConfig, ...chrome }
    })
    let saving!: Promise<void>
    act(() => { saving = result.current.toggleSidebar() })
    const experts = [{ id: 'new', name: 'Newest' }] as AppConfigSnapshot['experts']
    act(() => result.current.setConfig({ ...initial, experts, settings: { ...initial.settings, language: 'zh-CN' } }))
    await act(async () => {
      pending.resolve({ ...initial, settings: { ...initial.settings, sidebarVisible: false } })
      await saving
    })
    expect(result.current.config?.settings).toMatchObject({ sidebarVisible: false, language: 'zh-CN' })
    expect(result.current.config?.experts).toEqual(experts)
  })
})
