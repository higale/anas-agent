import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { connectShadowTooltips, GlobalTooltip } from './GlobalTooltip'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, 'windowControlsOverlay')
})

function fixture(placement = 'top', visible = true) {
  const overlay = Object.assign(new EventTarget(), { visible, getTitlebarAreaRect: () => new DOMRect(0, 0, 800, 36) })
  Object.defineProperty(navigator, 'windowControlsOverlay', { configurable: true, value: overlay })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('panel-slot') ? new DOMRect(0, 36, 1024, 700)
      : this.getAttribute('role') === 'tooltip' ? new DOMRect(0, 0, 160, 30) : new DOMRect(800, 55, 28, 28)
  })
  render(<><GlobalTooltip /><div className="panel-slot" ref={node => { if (node) node.checkVisibility = () => true }} />
    <button data-tooltip="Fold unchanged regions" data-tooltip-placement={placement}>Fold</button></>)
  fireEvent.focusIn(screen.getByRole('button'))
  return overlay
}

it('flips a top tooltip below its trigger when native caption controls occupy the space above', () => {
  fixture()
  const tip = screen.getByRole('tooltip')
  expect(Number.parseFloat(tip.style.top)).toBeGreaterThan(83)
})

it('keeps right-side tooltips outside a resized native titlebar overlay', () => {
  const overlay = fixture('right')
  overlay.getTitlebarAreaRect = () => new DOMRect(0, 0, 800, 80)
  act(() => { overlay.dispatchEvent(new Event('geometrychange')) })
  expect(Number.parseFloat(screen.getByRole('tooltip').style.top)).toBeGreaterThan(80)
})

it('can place a tooltip above its trigger when there is no visible native overlay', () => {
  fixture('top', false)
  expect(Number.parseFloat(screen.getByRole('tooltip').style.top)).toBeLessThan(55)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
})

it('uses ordinary DOM over a panel without changing panel visibility', () => {
  fixture()
  expect(screen.getByRole('tooltip')).toBeVisible()
  expect(document.querySelector('.panel-slot')).toBeVisible()
  fireEvent.pointerDown(screen.getByRole('button'))
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
})

it('refreshes or dismisses the current hint when its content changes without pointer movement', async () => {
  const preview = (label?: string) => <><GlobalTooltip /><span data-tooltip={label}>Rule</span></>
  const { rerender } = render(preview('First template'))
  fireEvent.focusIn(screen.getByText('Rule'))
  expect(screen.getByRole('tooltip')).toHaveTextContent('First template')
  await act(async () => rerender(preview('Second template')))
  expect(screen.getByRole('tooltip')).toHaveTextContent('Second template')
  await act(async () => rerender(preview()))
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
})

it('does not open an empty tooltip when a pending hint disappears', () => {
  vi.useFakeTimers()
  render(<><GlobalTooltip /><span data-tooltip="Template">Rule</span></>)
  const target = screen.getByText('Rule')
  fireEvent.pointerOver(target)
  target.removeAttribute('data-tooltip')
  act(() => { vi.advanceTimersByTime(450) })
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
})

it.each(['pointer', 'ContextMenu', 'Shift+F10'])('dismisses the shared tooltip when opening a %s context menu', method => {
  fixture('top', true)
  const button = screen.getByRole('button')
  if (method === 'pointer') fireEvent.contextMenu(button)
  else fireEvent.keyDown(button, { key: method === 'ContextMenu' ? method : 'F10', shiftKey: method === 'Shift+F10' })
  expect(screen.queryByRole('tooltip', { hidden: true })).not.toBeInTheDocument()
})

it('shows shadow content on hover and focus, follows internal transitions, and dismisses on disconnect', () => {
  vi.useFakeTimers()
  const { unmount } = render(<GlobalTooltip />)
  const host = document.createElement('div')
  document.body.append(host)
  const root = host.attachShadow({ mode: 'open' })
  root.innerHTML = '<span data-tooltip="Quota detail" tabindex="0"><b>68%</b></span><button data-tooltip="Refresh now">Refresh</button>'
  const disconnect = connectShadowTooltips(root)
  const summary = root.querySelector('span')!
  const child = root.querySelector('b')!
  const refresh = root.querySelector('button')!
  const pointer = (target: Element, type: string, relatedTarget: EventTarget | null) => {
    act(() => { target.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true, relatedTarget })) })
  }
  try {
    pointer(summary, 'pointerover', document.body)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(450) })
    expect(screen.getByRole('tooltip')).toHaveTextContent('Quota detail')
    pointer(summary, 'pointerout', child)
    pointer(child, 'pointerover', summary)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Quota detail')
    pointer(child, 'pointerout', refresh)
    pointer(refresh, 'pointerover', child)
    act(() => { vi.advanceTimersByTime(450) })
    expect(screen.getByRole('tooltip')).toHaveTextContent('Refresh now')
    pointer(refresh, 'pointerout', document.body)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    act(() => { summary.focus() })
    expect(screen.getByRole('tooltip')).toHaveTextContent('Quota detail')
    act(() => { disconnect() })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  } finally {
    unmount()
    disconnect()
    host.remove()
  }
})

it('keeps a hovered icon tooltip when its menu row automatically receives focus', () => {
  vi.useFakeTimers()
  render(<><GlobalTooltip /><div role="menuitem" tabIndex={0} data-tooltip="Model summary" aria-label="Model">
    <span data-tooltip="Image limits" aria-label="Vision" />
    <span data-tooltip="Tool use" aria-label="Tools" />
  </div></>)
  const row = screen.getByLabelText('Model')
  const vision = screen.getByLabelText('Vision')
  const tools = screen.getByLabelText('Tools')
  fireEvent.pointerOver(vision)
  fireEvent.focusIn(row)
  fireEvent.scroll(row)
  expect(screen.getByRole('tooltip')).toHaveTextContent('Image limits')
  fireEvent.pointerOut(vision, { relatedTarget: tools })
  fireEvent.pointerOver(tools, { relatedTarget: vision })
  act(() => { vi.advanceTimersByTime(450) })
  expect(screen.getByRole('tooltip')).toHaveTextContent('Tool use')
  fireEvent.pointerOut(tools, { relatedTarget: document.body })
  fireEvent.focusOut(row)
  fireEvent.focusIn(row)
  expect(screen.getByRole('tooltip')).toHaveTextContent('Model summary')
})
