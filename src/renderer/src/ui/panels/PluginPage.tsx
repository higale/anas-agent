import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import i18next from 'i18next'
import { requirePanelSize, type PanelPageApi, type PanelPageContext, type PanelJson, type PanelSize } from '@shared/panelLifecycle'
import { notice } from '../notice'
import { panelError } from './panelError'

function withViewport(context: PanelPageContext, frame: HTMLIFrameElement | null): PanelPageContext {
  // The owning document is authoritative: an out-of-process iframe can briefly
  // report its old physical size with the new device scale during a screen move.
  const bounds = frame?.getBoundingClientRect()
  return { ...context, viewport: { width: bounds?.width ?? 0, height: bounds?.height ?? 0 } }
}

/** One isolated iframe and one private channel per presentation, never a preload in plugin code. */
export function PluginPage({ context, api }: { context: PanelPageContext; api: PanelPageApi }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [port, setPort] = useState<MessagePort>()
  const current = useRef(context); current.current = context
  const constraints = useRef<{ resize(size: PanelSize): Promise<void>; refresh(): void } | null>(null)
  // A reload replaces the iframe's channel, but the native window keeps
  // its constraints and can still complete a resize from the old channel.
  useLayoutEffect(() => {
    const iframe = frame.current
    if (!iframe?.parentElement) return
    const pageArea = iframe.parentElement
    let alive = true
    let maximum: PanelSize['maximumSize'], layoutKey = '', sizing = 0, revision = 0, appliedRevision = 0
    const measure = () => {
      // A capped iframe can be smaller than its slot after native pixel
      // rounding. That spare space is not part of the window chrome.
      const bounds = pageArea.getBoundingClientRect()
      if (bounds.width <= 0 || bounds.height <= 0) return
      const titlebar = pageArea.closest('.panel-window-shell')?.querySelector('.panel-window-titlebar')
      const viewport = document.documentElement.getBoundingClientRect()
      const width = viewport.width - bounds.width
      const height = Math.max(viewport.height - bounds.height, titlebar?.getBoundingClientRect().height ?? 0)
      return { bounds, width, height, key: JSON.stringify([window.devicePixelRatio, width, height]) }
    }
    const resize = async (size: PanelSize) => {
      const layout = measure()
      if (!layout) throw new Error('PANEL_TARGET_UNAVAILABLE')
      // An ordinary resize can precede the layout observer. Carry the current
      // ceiling through the same native resize if the chrome or zoom changed.
      if (size.maximumSize === undefined && !sizing && maximum && layout.key !== layoutKey) {
        size = { ...size, maximumSize: maximum }
      }
      const request = ++revision
      sizing++
      try {
        await api.resizeWindow(context.pageId, {
          ...size,
          ...(size.maximumSize ? { maximumSize: { width: size.maximumSize.width + layout.width, height: size.maximumSize.height + layout.height } } : {}),
          width: size.width + layout.width, height: size.height + layout.height
        })
        if (alive && request > appliedRevision && size.maximumSize !== undefined) {
          appliedRevision = request
          maximum = size.maximumSize
          iframe.style.maxWidth = maximum ? `${maximum.width}px` : ''
          iframe.style.maxHeight = maximum ? `${maximum.height}px` : ''
          layoutKey = layout.key
        }
      } finally { sizing-- }
    }
    const refreshMaximum = (failedLayout?: string) => {
      const page = current.current
      if (!alive || sizing || !maximum || page.location !== 'window' || page.phase !== 'active' || page.view.pendingLocation) return
      const layout = measure()
      if (!layout || layout.key === layoutKey || layout.key === failedLayout) return
      // Preserve the current viewport when zoom/chrome changes; only shrink it
      // if the new ceiling requires it. A user border resize must never refit.
      void resize({ width: Math.min(layout.bounds.width, maximum.width), height: Math.min(layout.bounds.height, maximum.height), maximumSize: maximum })
        .then(() => refreshMaximum(), reason => {
          if (alive && current.current.phase === 'active' && !current.current.view.pendingLocation) {
            notice.error(panelError(reason, i18next.t))
            refreshMaximum(layout.key)
          }
        })
    }
    constraints.current = { resize, refresh: refreshMaximum }
    return () => { alive = false; constraints.current = null }
  }, [api, context.pageId])
  useEffect(() => {
    const iframe = frame.current, sizing = constraints.current
    if (!port || !iframe?.parentElement || !sizing) return
    let alive = true
    const reply = (id: unknown, result: unknown, error?: string) => {
      if (alive) port.postMessage({ type: 'reply', id, result, error })
    }
    port.onmessage = event => {
      const message = event.data
      if (!message || typeof message !== 'object' || typeof message.id !== 'string') return
      const run = async () => {
        switch (message.method) {
          case 'interact': window.dispatchEvent(new CustomEvent('panel-interaction', { detail: context.panelId })); return null
          case 'context': return withViewport(await api.context(context.pageId), frame.current)
          case 'escape': return api.escape(context.pageId)
          case 'ready': return api.ready(context.pageId)
          case 'failed': return api.failed(context.pageId)
          case 'toolbar': return api.setToolbar(context.pageId, message.params)
          case 'resizeWindow': {
            const size = requirePanelSize(message.params)
            // Layout changes are deferred while a resize is in flight, even
            // when the native window rejects that particular request.
            try { await sizing.resize(size) } finally { sizing.refresh() }
            return
          }
          case 'complete': return api.complete(context.pageId, message.params.requestId, message.params.result ?? null, message.params.failed === true)
          case 'invoke':
            if (typeof message.params?.method !== 'string') throw new Error('Invalid plugin method.')
            return api.pluginInvoke(context.pageId, message.params.method, message.params.params as PanelJson)
          default: throw new Error('Unknown page request.')
        }
      }
      void run().then(result => reply(message.id, result), error => reply(message.id, null, String(error)))
    }
    port.start()
    const stopCommand = api.onCommand(command => { if (command.pageId === context.pageId) port.postMessage({ type: 'command', command }) })
    const stopCancel = api.onCancel(requestId => port.postMessage({ type: 'cancel', requestId }))
    const stopPointerLeave = api.onPointerLeave(pageId => {
      if (pageId === context.pageId) port.postMessage({ type: 'pointer-leave' })
    })
    const publishViewport = () => {
      if (!alive) return
      port.postMessage({ type: 'context', context: withViewport(current.current, frame.current) })
      sizing.refresh()
    }
    const observer = new ResizeObserver(publishViewport)
    observer.observe(iframe)
    observer.observe(iframe.parentElement)
    return () => { alive = false; observer.disconnect(); stopCommand(); stopCancel(); stopPointerLeave(); port.close() }
  }, [api, context.pageId, context.panelId, port])
  useEffect(() => {
    port?.postMessage({ type: 'context', context: withViewport(context, frame.current) })
    constraints.current?.refresh()
  }, [context, port])
  useLayoutEffect(() => {
    const url = new URL(context.pluginUrl!)
    const origin = url.protocol + '//' + url.host
    const connect = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== origin || event.data?.type !== 'anas:ready') return
      const channel = new MessageChannel()
      frame.current.contentWindow!.postMessage({ type: 'anas:connect' }, origin, [channel.port2])
      setPort(channel.port1)
    }
    window.addEventListener('message', connect)
    return () => window.removeEventListener('message', connect)
  }, [context.pluginUrl])
  return <iframe ref={frame} className="plugin-page" title={context.view.name} src={context.pluginUrl}
    sandbox="allow-scripts allow-same-origin allow-forms allow-downloads" />
}
