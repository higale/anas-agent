import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { UsageContent, UsageLine } from '@shared/usageMeter'
import { UsageMeterContent } from './UsageMeter'

const balance: UsageLine = { label: 'Available', compactRole: 'balance', compactLabel: 'CNY', value: '12.34' }
const quota = (label: string, progress: number): UsageLine => ({
  label, compactLabel: label, value: Math.round(progress * 100) + '%', progress
})
const plan: UsageContent = {
  title: 'Plan', updatedAt: 1000,
  lines: [balance, { ...quota('5h', .89), description: 'Resets at 18:00' }, quota('Week', .53), quota('Month', .13)],
  notes: ['Plan expires tomorrow']
}
const props = (content = plan) => ({ content, language: 'en', onRefresh: vi.fn(), onSettings: vi.fn() })
afterEach(() => vi.useRealTimers())

it.each([
  ['1.005', '1.01'],
  ['12.30', '12.3'],
  ['-1,234.5678', '-1,234.57'],
  ['9007199254740993.995', '9007199254740994'],
  ['1e-7', '<0.01'],
  ['-$0.001', '>-$0.01'],
  ['₽2.789 / 12.345', '₽2.79 / 12.35']
])('shortens sidebar amounts without changing the detail or accessible value of %s', async (value, expected) => {
  const user = userEvent.setup()
  render(<UsageMeterContent {...props({ title: 'Usage', lines: [{ label: 'Key quota', compactRole: 'limit', compactLabel: '', value }] })} />)
  const summary = screen.getByRole('button')
  expect(summary.textContent).toBe(expected)
  expect(summary).toHaveAccessibleName('Usage · Key quota ' + value)
  await user.click(summary)
  expect(within(screen.getByRole('dialog')).getByText(value)).toBeVisible()
})

it('updates the provider icon in pinned details without changing the sidebar reading', async () => {
  const user = userEvent.setup()
  const iconData = 'data:image/svg+xml;base64,PHN2Zy8+'
  const options = props()
  const { rerender } = render(<UsageMeterContent {...options} provider={{ iconData }} />)
  const summary = screen.getByRole('button')
  await user.click(summary)
  const card = screen.getByRole('dialog')
  expect(card.querySelector('img')).toHaveAttribute('src', iconData)
  expect(summary.querySelector('img')).toBeNull()
  rerender(<UsageMeterContent {...options} provider={{ iconEmoji: '🍍' }} />)
  expect(card.querySelector('img')).toBeNull()
  expect(card).toHaveTextContent('🍍Plan')
  expect(summary).toHaveTextContent('￥ 12.34')
  expect(summary).not.toHaveTextContent('🍍')
  expect(options.onRefresh).not.toHaveBeenCalled()
})

it('previews, pins and updates the entire plan with only the first quota on the sidebar', () => {
  vi.useFakeTimers()
  const options = props()
  const { rerender } = render(<UsageMeterContent {...options} />)
  const button = screen.getByRole('button', { name: /Plan.*12.34.*5h 89%.*Week 53%.*Month 13%/ })
  expect(button).toHaveTextContent('￥ 12.34')
  const arcs = () => [...button.querySelectorAll('circle[stroke-dasharray]')].map(el => parseFloat(el.getAttribute('stroke-dasharray')!))
  expect(arcs()).toEqual([.89])
  fireEvent.pointerOver(button, { pointerType: 'mouse' })
  act(() => vi.advanceTimersByTime(500))
  const card = within(screen.getByRole('dialog'))
  for (const text of ['Available', '12.34', '89%', '53%', '13%', 'Resets at 18:00', 'Plan expires tomorrow']) {
    expect(card.getByText(text)).toBeVisible()
  }
  expect(card.getAllByRole('progressbar')).toHaveLength(3)
  expect(card.getByRole('progressbar', { name: '5h' })).toHaveProperty('position', .89)
  expect(card.getByRole('progressbar', { name: 'Week' })).toHaveProperty('position', .53)
  expect(card.getByRole('progressbar', { name: 'Month' })).toHaveProperty('position', .13)
  expect(screen.queryByText('Updated')).toBeNull()
  fireEvent.click(button)
  fireEvent.pointerOut(button)
  act(() => vi.advanceTimersByTime(1000))
  rerender(<UsageMeterContent {...options} content={{ ...plan, lines: [quota('Week', 0), quota('Trial', .75)] }} />)
  expect(arcs()).toEqual([0])
  expect(screen.getByRole('dialog')).toHaveTextContent('0%')
  expect(screen.getByRole('progressbar', { name: 'Week' })).toHaveProperty('position', 0)
  expect(screen.getByRole('dialog')).not.toHaveTextContent('Month')
  fireEvent.click(button)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(options.onRefresh).not.toHaveBeenCalled()
})

it('warns only below the quota thresholds, including fractions derived from usage', () => {
  const meter = (progress: number) => <UsageMeterContent {...props({ ...plan, lines: [quota('5h', progress)] })} />
  const { rerender } = render(meter(1 - .8))
  const ring = () => screen.getByRole('button').querySelector('svg g')
  expect(ring()).not.toHaveAttribute('data-tone')
  rerender(meter(.19))
  expect(ring()).toHaveAttribute('data-tone', 'warning')
  rerender(meter(1 - .9))
  expect(ring()).toHaveAttribute('data-tone', 'warning')
  rerender(meter(0))
  expect(ring()).toHaveAttribute('data-tone', 'danger')
})

it('keeps manual refresh in the pinned card and shows the time only for stale data', async () => {
  const user = userEvent.setup()
  const options = props()
  const { rerender } = render(<UsageMeterContent {...options} />)
  const trigger = screen.getByRole('button')
  await user.tab()
  await user.keyboard('{Enter}')
  await user.tab()
  const refresh = screen.getByRole('button', { name: 'Refresh now' })
  expect(refresh).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(options.onRefresh).toHaveBeenCalledOnce()
  rerender(<UsageMeterContent {...options} pending="refreshing" />)
  expect(trigger).toHaveTextContent('￥ 12.34')
  expect(trigger).toHaveAccessibleName(/5h 89%/)
  expect(refresh).toHaveAttribute('aria-disabled', 'true')
  await user.keyboard('{Enter}')
  await user.click(refresh)
  expect(options.onRefresh).toHaveBeenCalledOnce()
  rerender(<UsageMeterContent {...options} content={{ ...plan, error: 'Refresh failed', stale: true }} />)
  expect(refresh).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(options.onRefresh).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('status')).toHaveAccessibleName('Refresh failed')
  const card = screen.getByRole('dialog')
  expect(card).toHaveTextContent('Cached at')
  expect(card).toHaveTextContent('Refresh failed')
  expect(card).toHaveTextContent('89%')
  rerender(<UsageMeterContent {...options} content={{ ...plan, error: 'Refresh failed', stale: true }} pending="refreshing" />)
  expect(within(card).getByRole('status')).toHaveTextContent('Retrying')
  expect(card).not.toHaveTextContent('Refresh failed')
  expect(trigger).not.toHaveAccessibleName(/Refresh failed/)
  expect(card).toHaveTextContent('Cached at')
  expect(card).toHaveTextContent('89%')
  expect(trigger).toHaveTextContent('￥ 12.34')
  expect(refresh).toHaveFocus()
  rerender(<UsageMeterContent {...options} />)
  expect(card).not.toHaveTextContent(/Retrying|Cached at|Refresh failed/)
  expect(refresh).toHaveAttribute('aria-disabled', 'false')
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(trigger).toHaveFocus()
})

it('keeps plan warnings visible with a wallet or another active plan', () => {
  const stopped = { label: 'Personal', compactLabel: 'Plan', value: 'Expired', planUnavailable: true }
  const { rerender } = render(<UsageMeterContent {...props({ ...plan, lines: [balance, stopped] })} />)
  const summary = screen.getByRole('button')
  expect(summary).toHaveTextContent('￥ 12.34 · Expired')
  expect(screen.getByRole('status')).toHaveAccessibleName('Expired')
  expect(summary.querySelector('circle')).toBeNull()
  rerender(<UsageMeterContent {...props({ ...plan, lines: [balance, stopped, quota('Week', .5)] })} />)
  expect(summary.querySelectorAll('circle[stroke-dasharray]')).toHaveLength(1)
  expect(screen.getByRole('status')).toHaveAccessibleName('Expired')
  rerender(<UsageMeterContent {...props()} />)
  expect(screen.queryByRole('status')).toBeNull()
})

it('preserves free or unknown readings without manufacturing progress and links to missing settings', async () => {
  const user = userEvent.setup()
  const options = props({ title: 'Account', configurationRequired: true, error: 'Check key',
    lines: [{ ...balance, value: '0' }, { label: 'Plan', value: 'Unknown', compactLabel: 'Plan' }] })
  render(<UsageMeterContent {...options} />)
  const summary = screen.getByRole('button')
  expect(summary).toHaveTextContent('￥ 0')
  expect(summary.querySelector('circle[stroke-dasharray]')).toBeNull()
  await user.click(summary)
  expect(screen.getByRole('dialog')).toHaveTextContent('Unknown')
  expect(screen.queryByRole('progressbar')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Configure' }))
  expect(options.onSettings).toHaveBeenCalledOnce()
  await user.click(document.body)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('shows the empty state in the card and does not leave an unpinned preview open', () => {
  vi.useFakeTimers()
  render(<UsageMeterContent {...props({ title: 'Plan', lines: [], emptyLabel: 'No quota' })} />)
  const button = screen.getByRole('button', { name: /Plan.*No quota/ })
  fireEvent.pointerOver(button, { pointerType: 'mouse' })
  act(() => vi.advanceTimersByTime(500))
  expect(screen.getByRole('dialog')).toHaveTextContent('No quota')
  fireEvent.pointerOut(button)
  act(() => vi.advanceTimersByTime(500))
  expect(screen.queryByRole('dialog')).toBeNull()
})
