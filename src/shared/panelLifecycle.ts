import type { PanelContentState, PanelLocation } from './panels'
import type { PanelToolbar } from './panelToolbar'

export type PanelJson = null | boolean | number | string | PanelJson[] | { [key: string]: PanelJson }
export type PanelPagePhase = 'preparing' | 'active' | 'suspended'
export type PanelWindowMode = 'normal' | 'maximized' | 'fullscreen'
/** DIP offsets from the display work-area origin, independent of application zoom. */
export interface PanelWindowPlacement { displayId: number; x: number; y: number }
export interface PanelSize { width: number; height: number; restore?: boolean; maximizable?: boolean; maximumSize?: { width: number; height: number } | null; restorePlacement?: PanelWindowPlacement }
export function requirePanelSize(input: unknown): PanelSize {
  const size = input as Partial<PanelSize> | null
  if (!size || typeof size.width !== 'number' || typeof size.height !== 'number'
    || !Number.isFinite(size.width) || !Number.isFinite(size.height)
    || size.width <= 0 || size.height <= 0 || size.width > 32768 || size.height > 32768
    || (size.restore !== undefined && typeof size.restore !== 'boolean')
    || (size.maximizable !== undefined && typeof size.maximizable !== 'boolean')) throw new Error('Invalid panel size.')
  const maximum = size.maximumSize
  if (maximum !== undefined && maximum !== null && (!maximum || typeof maximum !== 'object'
    || ![maximum.width, maximum.height].every(value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 32768))) throw new Error('Invalid panel maximum size.')
  const placement = size.restorePlacement
  if (placement !== undefined && (!placement || !Number.isSafeInteger(placement.displayId)
    || ![placement.x, placement.y].every(value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1_000_000))) throw new Error('Invalid panel placement.')
  return { width: size.width, height: size.height, ...(size.restore !== undefined ? { restore: size.restore } : {}),
    ...(size.maximizable !== undefined ? { maximizable: size.maximizable } : {}),
    ...(maximum !== undefined ? { maximumSize: maximum === null ? null : { width: maximum.width, height: maximum.height } } : {}),
    ...(placement ? { restorePlacement: { displayId: placement.displayId, x: placement.x, y: placement.y } } : {}) }
}
export interface PanelPageContext extends PanelContentState {
  resourceIcons?: import('./iconChoice').ResourceIconCatalog
  /** Stable panel identity and unique identity of this particular presentation. */
  panelId: string
  pageId: string
  location: PanelLocation
  /** Native mode of this page's separate window; absent in the sidebar. */
  windowMode?: PanelWindowMode
  /** Increments after a user resize or window-mode change, never for a move or plugin fit. */
  windowResizeRevision?: number
  /** Normal-window placement; absent in the sidebar. The host does not persist it. */
  windowPlacement?: PanelWindowPlacement
  /** Plugin viewport assigned by the owning document, in CSS pixels. */
  viewport?: { width: number; height: number }
  phase: PanelPagePhase
  transferId?: string
  restoreState: PanelJson
  pluginUrl?: string
}
export type PanelCommandKind = 'prepare' | 'activate' | 'resume' | 'dispose' | 'action'
export interface PanelPageCommand {
  pageId: string
  requestId: string
  transferId?: string
  kind: PanelCommandKind
  payload: PanelJson
}
export interface PanelPageApi {
  list(): Promise<PanelPageContext[]>
  setActivity(visibleId: string | null, interactionId: string | null): Promise<void>
  context(pageId: string): Promise<PanelPageContext>
  escape(pageId: string): Promise<void>
  ready(pageId: string): Promise<void>
  failed(pageId: string): Promise<void>
  complete(pageId: string, requestId: string, result: PanelJson, failed: boolean): Promise<void>
  setToolbar(pageId: string, toolbar: PanelToolbar | null): Promise<void>
  /** Size of the shell content in CSS pixels, including its title bar. */
  resizeWindow(pageId: string, size: PanelSize): Promise<void>
  pluginInvoke(pageId: string, method: string, params?: PanelJson): Promise<unknown>
  onChanged(listener: () => void): () => void
  onCommand(listener: (command: PanelPageCommand) => void): () => void
  onCancel(listener: (requestId: string) => void): () => void
  onPointerLeave(listener: (pageId: string) => void): () => void
}

/** Handoff state is a bounded snapshot, never a live object or business resource. */
export function requirePanelJson(value: unknown): PanelJson {
  let nodes = 0
  const visit = (item: unknown, depth: number): void => {
    if (++nodes > 100_000 || depth > 32) throw new Error('PANEL_STATE_INVALID')
    if (item === null || typeof item === 'boolean' || typeof item === 'string') return
    if (typeof item === 'number' && Number.isFinite(item)) return
    if (Array.isArray(item)) { item.forEach(child => visit(child, depth + 1)); return }
    if (item && typeof item === 'object' && Object.getPrototypeOf(item) === Object.prototype) {
      Object.values(item).forEach(child => visit(child, depth + 1)); return
    }
    throw new Error('PANEL_STATE_INVALID')
  }
  visit(value, 0)
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 1024 * 1024) throw new Error('PANEL_STATE_INVALID')
  return structuredClone(value) as PanelJson
}
