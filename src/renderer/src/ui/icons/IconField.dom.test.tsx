import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ICON_NAMES } from '@shared/iconAppearance'
import { IconField } from './IconField'
import { ResourceActivityIcon, ResourceIcons } from '../agent/ResourceActivityIcon'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }))

it('commits shared picker choices only on Done and allows restoring the category default', async () => {
  const onChange = vi.fn(), props = { onChange, fallback: <span>Default artwork</span> }
  const view = render(<IconField {...props} />)
  expect(screen.queryByRole('button', { name: 'common.delete' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'icon_picker.icon' }))
  fireEvent.click(screen.getAllByRole('button', { name: 'icon_picker.icon_option' })[ICON_NAMES.indexOf('heart')])
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'common.done' }))
  await waitFor(() => expect(onChange).toHaveBeenCalledWith({ type: 'icon', name: 'heart', color: undefined }))
  view.rerender(<IconField {...props} value={{ type: 'icon', name: 'heart' }} />)
  fireEvent.click(screen.getByRole('button', { name: 'common.delete' }))
  await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(undefined))
})

it('resolves activity icons by stable key, follows edits and defaults removed resources', () => {
  const view = render(<ResourceIcons value={{ subagents: { agent: { type: 'emoji', emoji: '🍍' } }, experts: {} }}>
    <ResourceActivityIcon kind="subagents" resourceKey="agent" size={16} />
  </ResourceIcons>)
  expect(screen.getByText('🍍')).toBeVisible()
  view.rerender(<ResourceIcons value={{ subagents: { agent: { type: 'icon', name: 'heart', color: 'red' } }, experts: {} }}>
    <ResourceActivityIcon kind="subagents" resourceKey="agent" size={16} />
  </ResourceIcons>)
  expect(view.container.querySelector('[data-icon-color="red"]')).toBeVisible()
  view.rerender(<ResourceIcons value={{ subagents: {}, experts: {} }}><ResourceActivityIcon kind="subagents" resourceKey="agent" size={16} /></ResourceIcons>)
  expect(view.container.querySelector('.lucide-bot')).toBeVisible()
})
