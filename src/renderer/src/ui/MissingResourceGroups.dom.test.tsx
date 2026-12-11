import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { MissingResourceGroups } from './MissingResourceGroups'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

it('groups missing resources by owner without exposing their registration keys', async () => {
  const items = ['expert:111111111111:skill:222222222222:333333333333',
    'expert:444444444444:skill:222222222222:333333333333',
    'expert:111111111111:skill:222222222222:555555555555'].map(id => ({ id }))
  const changed = vi.fn(), removed = vi.fn()
  const { container } = render(<MissingResourceGroups items={items} fallbackLabel="Other skills" isAllSelected={() => true}
    onSelectionChange={changed} onRemove={removed} renderItem={item => <span key={item.id}>{item.name}</span>} />)
  const groups = screen.getAllByRole('region', { name: 'Other skills' })
  expect(groups).toHaveLength(2)
  const first = within(groups[0])
  expect(first.getAllByText('capabilities.deleted')).toHaveLength(2)
  expect(within(groups[1]).getAllByText('capabilities.deleted')).toHaveLength(1)
  for (const item of items) expect(container.innerHTML).not.toContain(item.id)
  await userEvent.click(first.getByRole('button', { name: 'capabilities.clear_group_all' }))
  const expected = [items[0], items[2]].map(item => ({ ...item, name: 'capabilities.deleted' }))
  expect(changed).toHaveBeenCalledWith(expected, false)
  await userEvent.click(first.getByRole('button', { name: 'capabilities.remove_missing_group' }))
  expect(removed).toHaveBeenCalledExactlyOnceWith(expected, 'expert:111111111111:skill:222222222222')
})

it('uses retained display metadata and disables removal during loading', () => {
  render(<MissingResourceGroups items={[{ id: '111111111111:222222222222', name: 'Guide' }, { id: '333333333333:444444444444' }]}
    roots={[{ id: '111111111111', name: 'Shared library' }]} fallbackLabel="Other skills" isAllSelected={() => true}
    onSelectionChange={vi.fn()} onRemove={vi.fn()} selectionDisabled renderItem={item => <span key={item.id}>{item.name}</span>} />)
  const known = within(screen.getByRole('region', { name: 'Shared library' }))
  expect(known.getByText('Guide')).toBeVisible()
  expect(within(screen.getByRole('region', { name: 'Other skills' })).getByText('capabilities.deleted')).toBeVisible()
  for (const button of screen.getAllByRole('button')) expect(button).toBeDisabled()
})

it('removes only confirmed missing entries when catalog metadata is incomplete', async () => {
  const removed = vi.fn()
  render(<MissingResourceGroups items={[{ id: '111111111111:222222222222', missing: false }, { id: '111111111111:333333333333', missing: true }, { id: '444444444444:222222222222', missing: false }]}
    fallbackLabel="Other skills" isAllSelected={() => false} canRemove={item => item.missing} onRemove={removed}
    renderItem={item => <span key={item.id}>{item.name}</span>} />)
  expect(within(screen.getAllByRole('region', { name: 'Other skills' })[1]).queryByRole('button')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'capabilities.remove_missing_group' }))
  expect(removed).toHaveBeenCalledExactlyOnceWith([{ id: '111111111111:333333333333', name: 'capabilities.deleted', missing: true }], '111111111111')
})
