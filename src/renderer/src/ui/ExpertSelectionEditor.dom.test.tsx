import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, it, vi } from 'vitest'
import { emptyExpertCapabilities, type ExpertSelection } from '@shared/expert'
import { ExpertSelectionEditor } from './ExpertSelectionEditor'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
const expert = { key: 'aaaaaaaaaaaa', id: 'reader', name: 'Reader', enabled: true, defaultLoadMode: 'release' as const, description: 'Read', capabilities: emptyExpertCapabilities() }

it('uses compact project loading controls and preserves the mode when the group is disabled', async () => {
  const changed = vi.fn(), user = userEvent.setup()
  function Harness() {
    const [value, setValue] = useState<ExpertSelection>({ mode: 'custom', ids: [expert.key] })
    return <ExpertSelectionEditor entries={[expert]} value={value} onChange={next => { changed(next); setValue(next) }} />
  }
  render(<Harness />)
  await user.click(screen.getByRole('button', { name: 'expert.title' }))
  const control = screen.getByRole('radiogroup', { name: expert.name })
  expect(control).toHaveAttribute('data-embedded', 'true')
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(within(control).getByRole('radio', { name: 'expert.mode_release' })).toBeChecked()
  await user.click(within(control).getByRole('radio', { name: 'expert.mode_retain' }))
  expect(changed).toHaveBeenLastCalledWith({ mode: 'custom', ids: [expert.key], lifecycles: { [expert.key]: 'retain' } })
  const group = screen.getByRole('radiogroup', { name: 'expert.title' })
  await user.click(within(group).getByRole('radio', { name: 'capabilities.off' }))
  expect(within(control).getByRole('radio', { name: 'expert.mode_off' })).toBeChecked()
  expect(within(control).getByRole('radio', { name: 'expert.mode_retain' })).toBeDisabled()
  await user.click(within(group).getByRole('radio', { name: 'capabilities.custom' }))
  expect(within(control).getByRole('radio', { name: 'expert.mode_retain' })).toBeChecked()
  await user.click(within(control).getByRole('radio', { name: 'expert.mode_always' }))
  expect(changed.mock.lastCall![0].lifecycles).toEqual({ [expert.key]: 'always' })
  await user.click(within(control).getByRole('radio', { name: 'expert.mode_off' }))
  expect(changed.mock.lastCall![0].ids).toEqual([])
})

it('keeps subagent expert selection as ordinary checkboxes', async () => {
  render(<ExpertSelectionEditor subagent entries={[expert]} value={{ mode: 'custom', ids: [expert.key] }} onChange={() => {}} />)
  await userEvent.click(screen.getByRole('button', { name: 'expert.title' }))
  expect(screen.getByRole('checkbox', { name: expert.name })).toBeChecked()
  expect(screen.queryByRole('radio', { name: 'expert.mode_retain' })).toBeNull()
})

it('shows expert defaults in All while preserving independent Custom choices', async () => {
  const view = render(<ExpertSelectionEditor entries={[{ ...expert, defaultLoadMode: 'always' }]} value={{ mode: 'all', ids: [expert.key], lifecycles: { [expert.key]: 'retain' } }} onChange={() => {}} />)
  await userEvent.click(screen.getByRole('button', { name: 'expert.title' }))
  const control = screen.getByRole('radiogroup', { name: expert.name })
  expect(within(control).getByRole('radio', { name: 'expert.mode_always' })).toBeChecked()
  expect(within(control).getByRole('radio', { name: 'expert.mode_always' })).toBeDisabled()
  view.rerender(<ExpertSelectionEditor entries={[{ ...expert, defaultLoadMode: 'release' }]} value={{ mode: 'custom', ids: [expert.key], lifecycles: { [expert.key]: 'retain' } }} onChange={() => {}} />)
  expect(within(control).getByRole('radio', { name: 'expert.mode_retain' })).toBeChecked()
  expect(within(control).getByRole('radio', { name: 'expert.mode_retain' })).toBeEnabled()
})
