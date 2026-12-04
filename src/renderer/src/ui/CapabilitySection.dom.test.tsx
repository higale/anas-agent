import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { CapabilitySection, type CapabilityMode } from './CapabilitySection'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

it.each(['all', 'off'] as const)('locks group edits in %s while preserving browsing, mode switching and saved choices', async mode => {
  const user = userEvent.setup(), edit = vi.fn(), addDirectory = vi.fn(), changeMode = vi.fn()
  const section = (mode: CapabilityMode) => <CapabilitySection label="Resources" mode={mode} selected={1} total={2} onChange={changeMode}
    actions={<button onClick={addDirectory}>Add directory</button>}>
    <input type="checkbox" aria-label="Selected" defaultChecked onChange={edit} />
    <input aria-label="Directory name" defaultValue="Saved name" onChange={edit} />
    <button onClick={edit}>Remove reference</button>
    <input type="checkbox" aria-label="Unavailable" disabled />
  </CapabilitySection>
  const view = render(section(mode))
  await user.click(screen.getByRole('button', { name: 'Resources' }))
  const selected = screen.getByRole('checkbox', { name: 'Selected' })
  for (const control of [selected, screen.getByRole('textbox'), screen.getByRole('button', { name: 'Remove reference' })]) {
    expect(control).toBeDisabled()
    await user.click(control)
  }
  expect(edit).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Add directory' }))
  expect(addDirectory).toHaveBeenCalledOnce()
  expect(selected).toBeChecked()
  expect(screen.getByRole('textbox')).toHaveValue('Saved name')
  const custom = within(screen.getByRole('radiogroup')).getByRole('radio', { name: 'capabilities.custom' })
  expect(custom).toBeEnabled()
  await user.click(custom)
  expect(changeMode).toHaveBeenCalledExactlyOnceWith('custom')
  view.rerender(section('custom'))
  expect(screen.getByRole('textbox')).toBeEnabled()
  expect(screen.getByRole('textbox')).toHaveValue('Saved name')
  expect(screen.getByRole('button', { name: 'Add directory' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Remove reference' })).toBeEnabled()
  expect(screen.getByRole('checkbox', { name: 'Unavailable' })).toBeDisabled()
  await user.click(selected)
  expect(selected).not.toBeChecked()
  expect(edit).toHaveBeenCalledOnce()
})
