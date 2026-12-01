import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { MissingResourceGroups } from './MissingResourceGroups'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

it('keeps same-named directories from different owners separate and clears only the targeted group', async () => {
  const items = ['expert:first:skill:library:guide', 'expert:second:skill:library:guide', 'expert:first:skill:library:notes'].map(id => ({ id }))
  const changed = vi.fn(), removed = vi.fn()
  render(<MissingResourceGroups items={items} fallbackLabel="Other skills" isAllSelected={() => true}
    onSelectionChange={changed} onRemove={removed} renderItem={item => <span key={item.id}>{item.name}</span>} />)
  expect(screen.getAllByText('library · capabilities.missing_references')).toHaveLength(2)
  const first = within(screen.getByRole('region', { name: 'expert:first:skill:library' }))
  expect(first.getByText('guide')).toBeVisible()
  expect(first.getByText('notes')).toBeVisible()
  expect(within(screen.getByRole('region', { name: 'expert:second:skill:library' })).queryByText('notes')).toBeNull()
  await userEvent.click(first.getByRole('button', { name: 'capabilities.clear_group_all' }))
  expect(changed).toHaveBeenCalledWith([
    { ...items[0], name: 'guide' }, { ...items[2], name: 'notes' }
  ], false)
  await userEvent.click(first.getByRole('button', { name: 'capabilities.remove_missing_group' }))
  expect(removed).toHaveBeenCalledExactlyOnceWith([{ ...items[0], name: 'guide' }, { ...items[2], name: 'notes' }])
})

it('uses available directory metadata without guessing renamed roots and preserves ungroupable references', () => {
  render(<MissingResourceGroups items={[{ id: 'library:guide' }, { id: 'old-library:guide' }, { id: 'unscoped' }, { id: 'broken:' }]}
    roots={[{ id: 'library', name: 'Shared library' }]} fallbackLabel="Other skills" isAllSelected={() => true}
    onSelectionChange={vi.fn()} onRemove={vi.fn()} selectionDisabled renderItem={item => <span key={item.id}>{item.name}</span>} />)
  expect(within(screen.getByRole('region', { name: 'library' })).getByText('Shared library · capabilities.missing_references')).toBeVisible()
  expect(within(screen.getByRole('region', { name: 'old-library' })).getByText('old-library · capabilities.missing_references')).toBeVisible()
  const other = within(screen.getByRole('region', { name: 'Other skills' }))
  expect(other.getByText('unscoped')).toBeVisible()
  expect(other.getByText('broken:')).toBeVisible()
  for (const action of screen.getAllByRole('button')) expect(action).toBeDisabled()
})

it('only removes confirmed missing entries when directory metadata is incomplete', async () => {
  const removed = vi.fn()
  render(<MissingResourceGroups items={[{ id: 'library:guide', missing: false }, { id: 'library:gone', missing: true }, { id: 'other:guide', missing: false }]}
    fallbackLabel="Other skills" isAllSelected={() => false} canRemove={item => item.missing} onRemove={removed}
    renderItem={item => <span key={item.id}>{item.name}</span>} />)
  expect(within(screen.getByRole('region', { name: 'other' })).queryByRole('button')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'capabilities.remove_missing_group' }))
  expect(removed).toHaveBeenCalledExactlyOnceWith([{ id: 'library:gone', name: 'gone', missing: true }])
})
