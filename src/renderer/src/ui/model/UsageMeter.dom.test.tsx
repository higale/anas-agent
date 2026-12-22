import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { UsageContent } from '@shared/usageMeter'
import { UsageMeterContent } from './UsageMeter'

const content: UsageContent = {
  title: 'Account', updatedAt: 1000,
  lines: [{ label: 'Available', compactRole: 'balance', compactLabel: 'CNY', value: '12.34', description: 'Balance after fees',
    breakdown: [{ label: 'Granted', value: '0.00' }], detail: 'Account balance', explanation: 'Excludes credits' }],
  notes: ['Personal plan'], detailGroups: [{ summary: 'Available', text: 'Total: 15.00\nUsed: 2.66' },
    { summary: 'Subscription', text: 'No renewal' }], notice: 'Cached reading', error: 'Refresh failed'
}

const props = () => ({ content, language: 'en', compact: true, onRefresh: vi.fn(), onToggle: vi.fn(), onSettings: vi.fn() })
afterEach(() => vi.useRealTimers())

it('pins the complete usage preview, retains updates and keeps refresh and expansion separate', () => {
  vi.useFakeTimers()
  const options = props()
  const { rerender } = render(<UsageMeterContent {...options} />)
  const button = screen.getByRole('button', { name: /Account.*12.34/ })
  fireEvent.pointerEnter(button, { pointerType: 'mouse' })
  act(() => vi.advanceTimersByTime(500))
  const card = within(screen.getByRole('tooltip'))
  for (const text of ['Available', '12.34', 'Balance after fees', 'Granted', '0.00', 'Account balance', 'Excludes credits',
    'Total', '15.00', 'Used', '2.66', 'Personal plan', 'Subscription', 'No renewal', 'Cached reading', 'Refresh failed', 'Updated']) {
    expect(card.getByText(text)).toBeVisible()
  }
  fireEvent.click(button)
  fireEvent.pointerLeave(button)
  act(() => vi.advanceTimersByTime(1000))
  expect(screen.getByRole('dialog')).toBeVisible()
  rerender(<UsageMeterContent {...options} content={{ ...content, notes: ['Updated reading'] }} />)
  expect(screen.getByRole('dialog')).toHaveTextContent('Updated reading')
  fireEvent.click(button)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(options.onToggle).not.toHaveBeenCalled()
  expect(options.onRefresh).not.toHaveBeenCalled()
})

it('shows the detailed view and dismisses the pinned reading when clicking outside', async () => {
  const user = userEvent.setup()
  const options = props()
  render(<UsageMeterContent {...options} compact={false} />)
  await user.click(screen.getByRole('button', { name: 'Available 12.34' }))
  expect(screen.getByRole('dialog')).toHaveTextContent('Granted')
  expect(screen.getByRole('dialog')).toHaveTextContent('15.00')
  expect(screen.getByRole('dialog')).not.toHaveTextContent('No renewal')
  await user.click(screen.getByRole('button', { name: 'Refresh now' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(options.onRefresh).toHaveBeenCalledOnce()
})

it.each(['Available 12.34', 'Weekly 75%'])('keeps only the matching pin after a refresh of %s', name => {
  const options = { ...props(), compact: false }
  const weekly = { label: 'Weekly', compactLabel: 'Week', value: '75%', detail: 'Weekly quota' }
  const { rerender } = render(<UsageMeterContent {...options} content={{ ...content, lines: [...content.lines, weekly] }} />)
  fireEvent.click(screen.getByRole('button', { name }))
  expect(screen.getByRole('dialog')).toBeVisible()
  rerender(<UsageMeterContent {...options} content={{ ...content, lines: [{ ...weekly, value: '70%' }] }} />)
  if (name === 'Weekly 75%') expect(screen.getByRole('dialog')).toHaveTextContent('70%')
  else expect(screen.queryByRole('dialog')).toBeNull()
})

it('follows a renumbered credit source and dismisses the pin when the identity becomes ambiguous', () => {
  const options = { ...props(), compact: false }
  const credits = (metricId: string, label: string) => ({ metricId, label, compactLabel: label, value: '50%', detail: metricId })
  const view = (lines: UsageContent['lines']) => <UsageMeterContent {...options} content={{ title: 'Plan', lines }} />
  const { rerender } = render(view([credits('plan', 'Credit 1'), credits('bonus', 'Credit 2')]))
  fireEvent.click(screen.getByRole('button', { name: 'Credit 2 50%' }))
  rerender(view([credits('bonus', 'Credit 1'), credits('plan', 'Credit 2')]))
  expect(screen.getByRole('dialog')).toHaveTextContent('bonus')
  expect(screen.getByRole('dialog')).toHaveTextContent('Credit 1')
  rerender(view([credits('bonus', 'Credit 1'), credits('bonus', 'Credit 2')]))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps a pinned account visible while hovering another reading', () => {
  vi.useFakeTimers()
  render(<UsageMeterContent {...props()} compact={false} />)
  fireEvent.click(screen.getByRole('button', { name: /Account.*12.34/ }))
  fireEvent.pointerOver(screen.getByRole('button', { name: 'Available 12.34' }), { pointerType: 'mouse' })
  act(() => vi.advanceTimersByTime(500))
  expect(screen.getByRole('dialog')).toHaveTextContent('No renewal')
  expect(screen.queryByRole('tooltip')).toBeNull()
})

it('renders an empty account with its explanation and no fabricated readings', async () => {
  const user = userEvent.setup()
  render(<UsageMeterContent {...props()} content={{ title: 'Plan', lines: [], emptyLabel: 'No quota' }} />)
  await user.click(screen.getByRole('button', { name: /Plan.*No quota/ }))
  expect(screen.getByRole('dialog')).toHaveTextContent('No quota')
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
})
