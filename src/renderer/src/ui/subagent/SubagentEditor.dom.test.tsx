import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, it, vi } from 'vitest'
import { emptyExpertCapabilities } from '@shared/expert'
import type { AppConfigSnapshot } from '@shared/types'
import { SubagentEditor } from './SubagentEditor'
import { subagentSavePayload, type SubagentDraft } from './subagentDraft'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../plugins/usePlugins', () => ({ usePlugins: () => ({ plugins: [], error: undefined }) }))
const initial: SubagentDraft = { name: 'reader', enabled: false, builtIn: false, description: 'Read', systemPrompt: 'Read files', capabilities: emptyExpertCapabilities() }
const config = { settings: {}, experts: [
  { id: 'read', name: 'Reader', description: 'Read files', enabled: true, capabilities: emptyExpertCapabilities() },
  { id: 'disabled', name: 'Disabled', description: 'Unavailable', enabled: false, capabilities: emptyExpertCapabilities() }
], providers: [] } as unknown as AppConfigSnapshot

it('edits independent expert with shared controls, preserves choices through all/off and saves selections immediately', async () => {
  const user = userEvent.setup(), saved = vi.fn()
  function Editor() {
    const [draft, setDraft] = useState(initial)
    return <SubagentEditor draft={draft} config={config} mcpStatus={undefined} runtimeToolStatus={undefined} skills={undefined}
      onAutosizeInput={vi.fn()} onUpdate={update => { const next = { ...draft, ...update }; setDraft(next); saved(subagentSavePayload(next)) }} />
  }
  render(<Editor />)
  const section = within(screen.getByRole('region', { name: 'expert.title' }))
  expect(section.getByRole('radio', { name: 'capabilities.off' })).toBeChecked()
  await user.click(section.getByRole('radio', { name: 'capabilities.custom' }))
  await user.click(section.getByRole('button', { name: 'expert.title' }))
  expect(section.getByText('expert.subagent_hint')).toBeVisible()
  await user.click(section.getByRole('checkbox', { name: 'Reader' }))
  expect(saved.mock.lastCall![0].expert).toEqual({ mode: 'custom', ids: ['read'] })
  for (const mode of ['all', 'off', 'custom']) await user.click(section.getByRole('radio', { name: `capabilities.${mode}` }))
  expect(section.getByRole('checkbox', { name: 'Reader' })).toBeChecked()
  await user.click(screen.getByRole('button', { name: 'settings.capabilities_enable_all' }))
  expect(saved.mock.lastCall![0].expert).toEqual({ mode: 'all', ids: ['read'] })
  await user.click(screen.getByRole('button', { name: 'settings.capabilities_disable_all' }))
  expect(saved.mock.lastCall![0].expert).toEqual({ mode: 'off', ids: ['read'] })
  expect(screen.queryByRole('button', { name: 'common.save' })).not.toBeInTheDocument()
})

it('keeps the built-in subagent readonly', () => {
  render(<SubagentEditor draft={{ ...initial, builtIn: true }} config={config} mcpStatus={undefined} runtimeToolStatus={undefined} skills={undefined}
    onAutosizeInput={vi.fn()} onUpdate={vi.fn()} />)
  expect(screen.getByText('settings.subagent_builtin_readonly_hint')).toBeVisible()
  expect(screen.queryByRole('region', { name: 'expert.title' })).not.toBeInTheDocument()
})
