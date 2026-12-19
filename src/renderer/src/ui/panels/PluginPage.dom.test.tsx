import { act, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { PanelPageApi, PanelPageContext } from '@shared/panelLifecycle'
import { PluginPage } from './PluginPage'
import { notice } from '../notice'

afterEach(() => vi.unstubAllGlobals())

function renderPluginWindow() {
  const createPort = () => ({ onmessage: null as ((event: { data: unknown }) => void) | null, postMessage: vi.fn(), start() {}, close: vi.fn() })
  let port: ReturnType<typeof createPort>
  vi.stubGlobal('MessageChannel', class { port1 = port = createPort(); port2 = {} })
  let resized = () => {}
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resized = callback } observe() {} disconnect() {} })
  vi.stubGlobal('devicePixelRatio', 1)
  const api = { resizeWindow: vi.fn(async () => {}), onCommand: () => () => {}, onCancel: () => () => {}, onPointerLeave: () => () => {} } as unknown as PanelPageApi
  const context = { pageId: 'page', panelId: 'panel', location: 'window', phase: 'active', view: { name: 'Desktop' }, pluginUrl: 'https://plugin.test/index.html' } as PanelPageContext
  const { container, unmount } = render(<div className="panel-window-shell"><div className="panel-window-titlebar" /><section className="panel-page"><PluginPage context={context} api={api} /></section></div>)
  const frame = container.querySelector('iframe')!
  let width = 1024, height = 768, chrome = 37
  const rect = (w: number, h: number) => ({ width: w, height: h } as DOMRect)
  vi.spyOn(document.documentElement, 'getBoundingClientRect').mockImplementation(() => rect(width, height + chrome))
  vi.spyOn(frame.parentElement!, 'getBoundingClientRect').mockImplementation(() => rect(width, height))
  vi.spyOn(frame, 'getBoundingClientRect').mockImplementation(() =>
    rect(Math.min(width, parseFloat(frame.style.maxWidth) || Infinity), Math.min(height, parseFloat(frame.style.maxHeight) || Infinity)))
  vi.spyOn(container.querySelector('.panel-window-titlebar')!, 'getBoundingClientRect').mockImplementation(() => rect(width, chrome))
  vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
  const connect = () => {
    act(() => window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, origin: 'https://plugin.test', data: { type: 'anas:ready' } })))
    return port
  }
  const initial = connect()
  const fit = async (maximumSize: { width: number; height: number } | null) => act(async () => {
    port.onmessage!({ data: { id: 'fit', method: 'resizeWindow', params: { width, height, maximumSize } } })
  })
  return { port: initial, connect, api, frame, rect, fit, unmount, resized: () => resized(),
    setArea(w: number, h: number) { width = w; height = h },
    setTitlebar(h: number) { chrome = h } }
}

it('keeps the window cap when the plugin reconnects and then the titlebar changes', async () => {
  const { port, connect, api, frame, fit, resized, setTitlebar, setArea } = renderPluginWindow()
  await fit({ width: 450, height: 300 })
  setArea(420, 280)
  const next = connect()
  expect(port.close).toHaveBeenCalledOnce()
  setTitlebar(58)
  await act(async () => resized())
  expect(api.resizeWindow).toHaveBeenLastCalledWith('page', { width: 420, height: 338, maximumSize: { width: 450, height: 358 } })
  await fit(null)
  expect(next.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'reply', id: 'fit', error: undefined }))
  expect(frame.style.maxHeight).toBe('')
})

it('applies a pending native resize across reconnect without forwarding the old reply', async () => {
  const { connect, api, frame, fit, resized, setTitlebar } = renderPluginWindow()
  await fit({ width: 450, height: 300 })
  let finish!: () => void
  vi.mocked(api.resizeWindow).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await fit({ width: 390, height: 250 })
  const next = connect()
  setTitlebar(58)
  await act(async () => resized())
  await act(async () => finish())
  expect(frame.style.maxWidth).toBe('390px')
  expect(api.resizeWindow).toHaveBeenLastCalledWith('page', { width: 390, height: 308, maximumSize: { width: 390, height: 308 } })
  expect(next.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'reply' }))
})

it('refreshes the content cap after zoom or titlebar changes without refitting a user-shrunk window', async () => {
  const { port, api, frame, rect, fit, unmount, resized, setArea, setTitlebar } = renderPluginWindow()
  await fit({ width: 1024, height: 768 })
  setArea(1024 + 1 / 3, 769)
  await act(async () => resized())
  expect(port.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({
    type: 'context', context: expect.objectContaining({ viewport: { width: 1024, height: 768 } })
  }))
  setArea(700, 500)
  await act(async () => resized())
  expect(api.resizeWindow).toHaveBeenCalledTimes(1)
  vi.stubGlobal('devicePixelRatio', 1.25)
  setArea(560, 400)
  await act(async () => resized())
  expect(api.resizeWindow).toHaveBeenLastCalledWith('page', { width: 560, height: 437, maximumSize: { width: 1024, height: 805 } })
  setTitlebar(45)
  await act(async () => resized())
  expect(api.resizeWindow).toHaveBeenLastCalledWith('page', { width: 560, height: 445, maximumSize: { width: 1024, height: 813 } })
  // Zooming out may expose a viewport larger than the remote desktop.
  vi.stubGlobal('devicePixelRatio', 0.5)
  setArea(1400, 1000)
  await act(async () => resized())
  expect(api.resizeWindow).toHaveBeenLastCalledWith('page', { width: 1024, height: 813, maximumSize: { width: 1024, height: 813 } })
  await fit(null)
  expect(frame.getBoundingClientRect()).toEqual(rect(1400, 1000))
  const calls = vi.mocked(api.resizeWindow).mock.calls.length
  vi.stubGlobal('devicePixelRatio', 1)
  await act(async () => resized())
  expect(api.resizeWindow).toHaveBeenCalledTimes(calls)
  unmount()
})

it('keeps the last accepted cap across overlapping resizes and rejections', async () => {
  const { port, api, frame, rect, fit, unmount, resized, setArea, setTitlebar } = renderPluginWindow()
  // An overlapping ordinary resize must not discard an accepted content cap.
  let finish!: () => void
  vi.mocked(api.resizeWindow).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await fit({ width: 1024, height: 768 })
  await act(async () => port.onmessage!({ data: { id: 'ordinary', method: 'resizeWindow', params: { width: 700, height: 500 } } }))
  await act(async () => finish())
  vi.stubGlobal('devicePixelRatio', 1.25)
  const width = 560, height = 400
  setArea(width, height)
  setTitlebar(45)
  await act(async () => resized())
  expect(api.resizeWindow).toHaveBeenLastCalledWith('page', { width: 560, height: 445, maximumSize: { width: 1024, height: 813 } })
  // A plugin can resize before the observer reports the changed titlebar.
  setTitlebar(52)
  await act(async () => port.onmessage!({ data: { id: 'resize', method: 'resizeWindow', params: { width, height } } }))
  await act(async () => resized())
  expect(api.resizeWindow).toHaveBeenLastCalledWith('page', { width, height: 452, maximumSize: { width: 1024, height: 820 } })
  // A rejected request cannot supersede the last cap accepted by the native window.
  vi.mocked(api.resizeWindow).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockRejectedValueOnce(new Error('PANEL_TARGET_UNAVAILABLE'))
  await fit({ width: 400, height: 300 })
  await fit(null)
  await act(async () => finish())
  expect(frame.getBoundingClientRect()).toEqual(rect(400, 300))
  vi.mocked(api.resizeWindow).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await fit({ width: 320, height: 240 })
  await fit(null)
  await act(async () => finish())
  expect(frame.getBoundingClientRect()).toEqual(rect(width, height))
  unmount()
})

it.each(['plugin', 'automatic'])('applies a newer titlebar height after a failed %s resize', async mode => {
  const { api, fit, resized, setTitlebar } = renderPluginWindow()
  const error = vi.spyOn(notice, 'error').mockReturnValue('notice')
  await fit({ width: 400, height: 300 })
  let fail!: (reason: Error) => void
  vi.mocked(api.resizeWindow).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    .mockRejectedValueOnce(new Error('PANEL_TARGET_UNAVAILABLE'))
  if (mode === 'plugin') await fit({ width: 320, height: 240 })
  else { setTitlebar(42); await act(async () => resized()) }
  setTitlebar(48)
  await act(async () => resized())
  await act(async () => fail(new Error('PANEL_TARGET_UNAVAILABLE')))
  expect(api.resizeWindow).toHaveBeenLastCalledWith('page', { width: 400, height: 348, maximumSize: { width: 400, height: 348 } })
  expect(api.resizeWindow).toHaveBeenCalledTimes(3)
  expect(error).toHaveBeenCalledTimes(mode === 'plugin' ? 1 : 2)
})

it.each([false, true])('fits a restored plugin viewport with titlebar space (floating: %s)', async floating => {
  const port = { onmessage: null as ((event: { data: unknown }) => void) | null, postMessage: vi.fn(), start() {}, close() {} }
  vi.stubGlobal('MessageChannel', class { port1 = port; port2 = {} })
  const api = { resizeWindow: vi.fn(async () => {}), onCommand: () => () => {}, onCancel: () => () => {}, onPointerLeave: () => () => {} } as unknown as PanelPageApi
  const context = { pageId: 'page', panelId: 'panel', view: { name: 'Desktop' }, pluginUrl: 'https://plugin.test/index.html' } as PanelPageContext
  const { container } = render(<div className="panel-window-shell"><div className="panel-window-titlebar" /><section className="panel-page"><PluginPage context={context} api={api} /></section></div>)
  const frame = container.querySelector('iframe')!
  vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
  const rect = (width: number, height: number) => ({ width, height } as DOMRect)
  // Integer innerWidth/innerHeight lose fractional CSS pixels at scaled DPI.
  const viewport = rect(window.innerWidth + 1 / 3, window.innerHeight + 1 / 3)
  vi.spyOn(document.documentElement, 'getBoundingClientRect').mockReturnValue(viewport)
  vi.spyOn(frame.parentElement!, 'getBoundingClientRect').mockReturnValue(rect(viewport.width, viewport.height - (floating ? 0 : 37)))
  vi.spyOn(container.querySelector('.panel-window-titlebar')!, 'getBoundingClientRect').mockReturnValue(rect(400, 37))
  act(() => window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, origin: 'https://plugin.test', data: { type: 'anas:ready' } })))
  await act(async () => {
    port.onmessage!({ data: { id: 'fit', method: 'resizeWindow', params: { width: 1024, height: 768, restore: true, maximumSize: { width: 1280, height: 800 } } } })
  })
  expect(api.resizeWindow).toHaveBeenCalledWith('page', { width: 1024, height: 805, restore: true, maximumSize: { width: 1280, height: 837 } })
  await waitFor(() => expect(port.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'reply', id: 'fit', error: undefined })))
})

it('reports the parent-assigned viewport on initialization, request and resize, and releases observation', async () => {
  const port = { onmessage: null as ((event: { data: unknown }) => void) | null, postMessage: vi.fn(), start() {}, close() {} }
  vi.stubGlobal('MessageChannel', class { port1 = port; port2 = {} })
  let resized = () => {}
  const disconnected = vi.fn()
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resized = callback } observe() {} disconnect = disconnected })
  const context = { pageId: 'page', panelId: 'panel', view: { name: 'Desktop' }, pluginUrl: 'https://plugin.test/index.html' } as PanelPageContext
  const api = { context: vi.fn(async () => context), onCommand: () => () => {}, onCancel: () => () => {}, onPointerLeave: () => () => {} } as unknown as PanelPageApi
  const { container, unmount } = render(<PluginPage context={context} api={api} />)
  const frame = container.querySelector('iframe')!
  let width = 1920
  vi.spyOn(frame, 'getBoundingClientRect').mockImplementation(() => ({ width, height: 1080.25 } as DOMRect))
  vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
  act(() => window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, origin: 'https://plugin.test', data: { type: 'anas:ready' } })))
  expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'context', context: { ...context, viewport: { width: 1920, height: 1080.25 } } })
  width = 1600.5
  await act(async () => { port.onmessage!({ data: { id: 'measure', method: 'context' } }) })
  expect(port.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'reply', id: 'measure', result: { ...context, viewport: { width: 1600.5, height: 1080.25 } } }))
  width = 1280
  act(resized)
  expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'context', context: { ...context, viewport: { width: 1280, height: 1080.25 } } })
  unmount(); expect(disconnected).toHaveBeenCalledOnce()
})

it('forwards native pointer exit only to its own page and unsubscribes on unmount', () => {
  const port = { onmessage: null, postMessage: vi.fn(), start() {}, close() {} }
  vi.stubGlobal('MessageChannel', class { port1 = port; port2 = {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  let notify!: (pageId: string) => void
  const stop = vi.fn()
  const api = { onCommand: () => () => {}, onCancel: () => () => {}, onPointerLeave: (listener: typeof notify) => { notify = listener; return stop } } as unknown as PanelPageApi
  const context = { pageId: 'page', panelId: 'panel', view: { name: 'Desktop' }, pluginUrl: 'https://plugin.test/index.html' } as PanelPageContext
  const { container, unmount } = render(<PluginPage context={context} api={api} />)
  const frame = container.querySelector('iframe')!
  vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
  act(() => window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, origin: 'https://plugin.test', data: { type: 'anas:ready' } })))
  port.postMessage.mockClear()
  act(() => notify('other-page'))
  expect(port.postMessage).not.toHaveBeenCalled()
  act(() => notify('page'))
  expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'pointer-leave' })
  unmount()
  expect(stop).toHaveBeenCalledOnce()
})
