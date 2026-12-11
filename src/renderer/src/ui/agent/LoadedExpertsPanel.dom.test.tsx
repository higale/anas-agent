import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { LoadedExpertsPanel } from './LoadedExpertsPanel'
const list = vi.fn(), clear = vi.fn()
vi.mock('./PanelViewState', () => ({ usePanelReady: vi.fn(), usePanelScroll: () => undefined }))
vi.mock('react-i18next', () => { const t = (key: string) => key; return { useTranslation: () => ({ t }) } })
const expert = { key: 'aaaaaaaaaaaa', id: 'reader', name: 'Reader', mode: 'retain', errors: ['MCP sample: connection failed'] }
beforeEach(() => {
  vi.clearAllMocks(); list.mockResolvedValue({ busy: false, experts: [expert] }); clear.mockResolvedValue(undefined)
  Object.defineProperty(window, 'gale', { configurable: true, value: { agent: { experts: { list, clear } } } })
})
it('shows retained experts and their errors and clears only the selected conversation instance', async () => {
  const view = render(<LoadedExpertsPanel threadId="thread" />)
  await screen.findByText('Reader')
  expect(screen.getByText('expert.mode_retain')).toBeInTheDocument()
  expect(screen.getByText(expert.errors[0])).toBeInTheDocument()
  list.mockResolvedValue({ busy: false, experts: [] })
  fireEvent.click(screen.getByRole('button', { name: 'expert.clear_one' }))
  await waitFor(() => expect(clear).toHaveBeenCalledExactlyOnceWith({ threadId: 'thread', key: expert.key }))
  await screen.findByText('expert.sessions_empty')
  expect(screen.getByRole('button', { name: 'expert.clear_all' })).toBeDisabled()
  view.unmount()
})
it('disables cleanup during an active task and after a failed refresh', async () => {
  list.mockResolvedValue({ busy: true, experts: [expert] })
  const view = render(<LoadedExpertsPanel threadId="thread" />)
  await screen.findByText('Reader')
  expect(screen.getByRole('button', { name: 'expert.clear_one' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'expert.clear_all' })).toBeDisabled()
  list.mockRejectedValue(new Error('Unavailable'))
  fireEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
  await screen.findByRole('alert')
  expect(screen.getByRole('button', { name: 'expert.clear_one' })).toBeDisabled()
  expect(clear).not.toHaveBeenCalled()
  view.unmount()
})
