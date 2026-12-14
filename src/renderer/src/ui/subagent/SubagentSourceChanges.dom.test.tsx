import { useState } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { TFunction } from 'i18next'
import type { AppConfigSnapshot, SubagentConfig, SubagentConfigSave } from '@shared/types'
import { subagentSaveConflict } from '@shared/subagentPackages'
import type { PackageFilePreview } from '@shared/packageFiles'
import { emptyExpertCapabilities } from '@shared/expert'
import { SubagentSettings } from './SubagentSettings'
import { useSubagentSettingsState } from './useSubagentSettingsState'
import { ConfirmDialog } from '../dialogs/ConfirmDialog'
import type { ConfirmDialogRequest } from '../dialogs/dialogTypes'
import { notice } from '../notice'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../notice', () => ({ notice: { error: vi.fn(), dismiss: vi.fn(), success: vi.fn() } }))
vi.mock('../plugins/usePlugins', () => ({ usePlugins: () => ({ plugins: [], error: undefined }) }))
vi.mock('../chat/scrollUtils', () => ({ scrollListToBottom: vi.fn() }))
vi.mock('../CodeFileEditor', () => ({ CodeFileEditor: ({ content, onChange }: { content: string; onChange?(text: string): void }) => onChange
  ? <textarea aria-label="Code" defaultValue={content} onChange={event => onChange(event.target.value)} /> : <pre>{content}</pre> }))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const t = ((key: string) => key) as TFunction
function fixture() {
  const original = { id: 'reader', name: 'Original', index: 0, directory: '/first/reader', enabled: false, builtIn: false,
    description: 'Old description', systemPrompt: 'Old prompt', capabilities: emptyExpertCapabilities() }
  const replacement = { ...original, directory: '/next/reader', name: 'Replacement', description: 'New description', systemPrompt: 'New prompt' }
  let snapshot = { providers: [], settings: {}, experts: [], mcpServers: [], customTools: [], subagents: [original,
    { ...original, id: 'other', name: 'Other', index: 1, directory: '/other' }] } as unknown as AppConfigSnapshot
  let publish!: (next: AppConfigSnapshot) => void
  let state!: ReturnType<typeof useSubagentSettingsState>
  const saveSubagent = vi.fn(async (input: SubagentConfigSave, _expected: SubagentConfig | null) => {
    snapshot = { ...snapshot, subagents: snapshot.subagents.map(agent => agent.id === input.originalId
      ? { ...agent, ...input, directory: `/first/${input.id}` } : agent) }
    return snapshot.subagents.find(agent => agent.id === input.id)!
  })
  const api = { saveSubagent, get: vi.fn(async () => snapshot), deleteSubagent: vi.fn(), moveSubagent: vi.fn(),
    nextSubagentName: vi.fn(async () => 'new-agent'), importSubagentPackage: vi.fn(),
    listSubagentRoots: vi.fn(async () => [{ id: 'user', kind: 'user', name: 'User', path: '/agents', available: true, agentIds: snapshot.subagents.map(agent => agent.id), errors: [] }]),
    subagentResources: vi.fn(async () => ({ skills: { roots: [], skills: [] }, tools: [] })) }
  vi.stubGlobal('gale', { config: api })
  function Harness() {
    const [config, setConfig] = useState<AppConfigSnapshot | undefined>(snapshot)
    const [confirmation, setConfirmation] = useState<ConfirmDialogRequest>()
    publish = setConfig
    state = useSubagentSettingsState({ config, setConfig, openConfirmDialog: setConfirmation, t })
    return <><SubagentSettings actionsTarget={null} sectionClass="settings" config={config} {...state}
      mcpStatus={undefined} runtimeToolStatus={undefined} skills={undefined} onAutosizeInput={vi.fn()}
      onRefresh={state.refreshSubagents} onAdd={state.addSubagent} onEdit={state.editSubagent}
      onDelete={state.deleteSubagent} onMove={state.moveSubagent} onUpdate={state.updateDraft} />
      <ConfirmDialog request={confirmation} onClose={() => setConfirmation(undefined)} /></>
  }
  const view = render(<Harness />)
  return { ...view, original, replacement, api, state: () => state, snapshot: () => snapshot,
    replace: () => { snapshot = { ...snapshot, subagents: [replacement, snapshot.subagents[1]] }; publish(snapshot) },
    publish: (next: AppConfigSnapshot) => { snapshot = next; publish(next) } }
}
async function selectOriginal() {
  await userEvent.click(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
  await userEvent.click(within(screen.getByRole('list', { name: 'settings.subagents' })).getByRole('button', { name: /Original/ }))
}
const idInput = () => screen.getByRole('textbox', { name: 'resource.id' })
const nameInput = () => screen.getByRole('textbox', { name: 'resource.name' })
const descriptionInput = () => screen.getByRole('textbox', { name: /^settings.subagent_selection_description/ })

it('does not promote another settings domain draft into acknowledged config when saving an Agent', async () => {
  const original = { id: 'reader', name: 'Reader', index: 0, directory: '/reader', enabled: false, builtIn: false,
    description: 'Before', systemPrompt: '', capabilities: emptyExpertCapabilities() }
  const initial = { providers: [], settings: { theme: 'light' }, experts: [], mcpServers: [], customTools: [], subagents: [original] } as unknown as AppConfigSnapshot
  const saveSubagent = vi.fn(async () => ({ ...original, description: 'Saved' }))
  vi.stubGlobal('gale', { config: { saveSubagent } })
  const { result } = renderHook(() => {
    const [saved, setConfig] = useState<AppConfigSnapshot | undefined>(initial)
    const displayed = { ...saved!, settings: { ...saved!.settings, theme: 'dark' as const } }
    return { saved, state: useSubagentSettingsState({ config: displayed, setConfig, openConfirmDialog: vi.fn(), t }) }
  })
  await act(async () => result.current.state.updateDraft({ description: 'Saved' }))
  expect(result.current.saved!.subagents[0].description).toBe('Saved')
  expect(result.current.saved!.settings.theme).toBe('light')
})

it.each([
  ['name', false], ['name', true], ['id', false], ['id', true]
] as const)('publishes each committed Agent %s edit when a later queued edit fails=%s', async (field, failQueued) => {
  const original = { id: 'reader', name: 'Original', index: 0, directory: '/first/reader', enabled: false, builtIn: false,
    description: 'Old description', systemPrompt: '', capabilities: emptyExpertCapabilities() }
  const initial = { providers: [], settings: { theme: 'light' }, experts: [], mcpServers: [], customTools: [], subagents: [original] } as unknown as AppConfigSnapshot
  let finishFirst!: (agent: SubagentConfig) => void, finishSecond!: (agent: SubagentConfig) => void, failSecond!: (reason: Error) => void
  const saveSubagent = vi.fn()
    .mockImplementationOnce(() => new Promise<SubagentConfig>(resolve => { finishFirst = resolve }))
    .mockImplementationOnce(() => new Promise<SubagentConfig>((resolve, reject) => { finishSecond = resolve; failSecond = reject }))
  vi.stubGlobal('gale', { config: { saveSubagent } })
  const { result } = renderHook(() => {
    const [config, setConfig] = useState<AppConfigSnapshot | undefined>(initial)
    return { config, setConfig, state: useSubagentSettingsState({ config, setConfig, openConfirmDialog: vi.fn(), t }) }
  })
  let first!: Promise<void>, second!: Promise<void>
  const update = field === 'id' ? { id: 'renamed' } : { name: 'Saved name' }
  act(() => { first = result.current.state.updateDraft(update) })
  await waitFor(() => expect(saveSubagent).toHaveBeenCalledOnce())
  act(() => { second = result.current.state.updateDraft({ description: 'Queued description' }) })
  const acknowledged = { ...original, ...update, directory: field === 'id' ? '/first/renamed' : original.directory }
  await act(async () => finishFirst(acknowledged))
  await waitFor(() => expect(saveSubagent).toHaveBeenCalledTimes(2))
  const intermediate = result.current.config!.subagents[0]
  act(() => result.current.setConfig(current => ({ ...current!, settings: { ...current!.settings, theme: 'dark' } })))
  await act(async () => {
    if (failQueued) failSecond(new Error('Queued write failed'))
    else finishSecond({ ...acknowledged, description: 'Queued description' })
    await Promise.all([first, second])
  })
  expect(intermediate).toEqual(acknowledged)
  expect(saveSubagent.mock.calls[1][1]).toEqual(acknowledged)
  expect(result.current.config!.subagents[0]).toEqual({ ...acknowledged, description: failQueued ? 'Old description' : 'Queued description' })
  expect(result.current.config!.settings.theme).toBe('dark')
  expect(result.current.state.draft).toMatchObject({ ...update, description: 'Queued description' })
  expect(notice.error).not.toHaveBeenCalledWith('settings.subagent_source_changed', expect.anything())
})

it.each(['common.refresh', 'settings.subagent_new'])('can discard an ordinary failed save from %s without replaying the interrupted action', async action => {
  const view = fixture()
  await selectOriginal()
  view.api.saveSubagent.mockRejectedValueOnce(new Error('EPERM: package is read-only'))
  const name = nameInput()
  fireEvent.change(name, { target: { value: 'Failed local name' } }); fireEvent.blur(name)
  await waitFor(() => expect(notice.error).toHaveBeenCalledWith('settings.subagent_failed_save', expect.anything()))
  await userEvent.click(screen.getByRole('button', { name: /^Other/, pressed: false }))
  expect(name).toHaveValue('Failed local name')
  await userEvent.click(screen.getByRole('button', { name: action }))
  const confirmation = await screen.findByRole('alertdialog')
  expect(view.api.get).not.toHaveBeenCalled()
  await userEvent.click(within(confirmation).getByRole('button', { name: 'common.cancel' }))
  expect(nameInput()).toBe(name)
  expect(name).toHaveValue('Failed local name')
  view.api.get.mockRejectedValueOnce(new Error('Temporary read failure'))
  await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
  await waitFor(() => expect(notice.error).toHaveBeenCalledWith('settings.subagent_failed_refresh', expect.anything()))
  expect(notice.error).not.toHaveBeenCalledWith('settings.subagent_source_changed', expect.anything())
  expect(nameInput()).toBe(name)
  expect(name).toHaveValue('Failed local name')
  expect(screen.getByRole('button', { name: 'common.refresh' })).toBeEnabled()
  await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
  await waitFor(() => expect(nameInput()).toHaveValue('Original'))
  await userEvent.click(screen.getByRole('button', { name: /^Other/, pressed: false }))
  expect(nameInput()).toHaveValue('Other')
  expect(view.api.nextSubagentName).not.toHaveBeenCalled()
  expect(view.api.saveSubagent).toHaveBeenCalledOnce()
})

it('ends a failed creation after confirmed reload and continues noticing source changes', async () => {
  const view = fixture()
  await selectOriginal()
  view.api.saveSubagent.mockRejectedValueOnce(new Error('Destination is read-only'))
  await userEvent.click(screen.getByRole('button', { name: 'settings.subagent_new' }))
  await waitFor(() => expect(notice.error).toHaveBeenCalledWith('settings.subagent_failed_save', expect.anything()))
  await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.cancel' }))
  expect(view.state().draft.id).toBe('new-agent')
  await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
  await waitFor(() => expect(nameInput()).toHaveValue('Original'))
  expect(view.api.saveSubagent).toHaveBeenCalledOnce()
  await act(async () => view.replace())
  await waitFor(() => expect(notice.error).toHaveBeenCalledWith('settings.subagent_source_changed', expect.anything()))
  expect(nameInput()).toHaveValue('Original')
})

it('waits for an in-flight rename before offering to discard a later failed edit and reloads the committed ID', async () => {
  const view = fixture()
  await selectOriginal()
  let finish!: (agent: SubagentConfig) => void
  view.api.saveSubagent.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  view.api.saveSubagent.mockRejectedValueOnce(new Error('Queued description could not be written'))
  act(() => { void view.state().updateDraft({ id: 'renamed' }) })
  await waitFor(() => expect(view.api.saveSubagent).toHaveBeenCalledOnce())
  act(() => { void view.state().updateDraft({ description: 'Unwritten description' }) })
  const refresh = screen.getByRole('button', { name: 'common.refresh' })
  expect(refresh).toBeEnabled()
  expect(screen.getByRole('button', { name: 'settings.subagent_delete' })).toBeDisabled()
  await userEvent.click(refresh)
  expect(refresh).toBeDisabled()
  expect(view.container.querySelector('.ui-editor')).toHaveAttribute('inert')
  expect(view.api.get).not.toHaveBeenCalled()
  const acknowledged = { ...view.original, id: 'renamed', directory: '/first/renamed' }
  await act(async () => finish(acknowledged))
  await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.cancel' }))
  expect(view.state().draft).toMatchObject({ id: 'renamed', description: 'Unwritten description' })
  expect(view.state().identityPending).toBe(true)
  expect(refresh).toBeEnabled()
  expect(view.api.get).not.toHaveBeenCalled()
  view.api.get.mockResolvedValue({ ...view.snapshot(), subagents: [acknowledged, view.snapshot().subagents[1]] })
  await userEvent.click(refresh)
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
  await waitFor(() => expect(view.state().identityPending).toBe(false))
  expect(view.state().draft).toMatchObject({ id: 'renamed', originalId: 'renamed', description: view.original.description })
  expect(screen.getByRole('button', { name: 'settings.subagent_delete' })).toBeEnabled()
  view.api.saveSubagent.mockImplementationOnce(async input => ({ ...acknowledged, ...input }))
  await act(async () => view.state().updateDraft({ description: 'New edit after reload' }))
  expect(view.api.saveSubagent.mock.lastCall![1]).toEqual(acknowledged)
  expect(view.api.saveSubagent.mock.lastCall![0]).toMatchObject({ originalId: 'renamed' })
  expect(notice.error).not.toHaveBeenCalledWith('settings.subagent_source_changed', expect.anything())
})

it.each(['other-agent', 'other-settings'] as const)('preserves a newer %s notification while refreshing the Agent catalog', async change => {
  const original = { id: 'reader', name: 'Reader', index: 0, directory: '/first/reader', enabled: false, builtIn: false,
    description: 'Old description', systemPrompt: 'Old prompt', capabilities: emptyExpertCapabilities() }
  const initial = { providers: [], settings: { theme: 'light' }, experts: [], mcpServers: [], customTools: [],
    subagents: [original, { ...original, id: 'other', index: 1 }] } as unknown as AppConfigSnapshot
  let finish!: (snapshot: AppConfigSnapshot) => void
  const get = vi.fn(() => new Promise<AppConfigSnapshot>(resolve => { finish = resolve }))
  vi.stubGlobal('gale', { config: { get } })
  const { result } = renderHook(() => {
    const [config, setConfig] = useState<AppConfigSnapshot | undefined>(initial)
    return { config, setConfig, state: useSubagentSettingsState({ config, setConfig, openConfirmDialog: vi.fn(), t }) }
  })
  let refresh!: Promise<void>
  act(() => { refresh = result.current.state.refreshSubagents().catch(() => undefined) })
  await waitFor(() => expect(get).toHaveBeenCalledOnce())
  act(() => result.current.setConfig(change === 'other-agent'
    ? { ...initial, subagents: [original, { ...initial.subagents[1], description: 'New other definition' }] }
    : { ...initial, settings: { ...initial.settings, theme: 'dark' } }))
  await act(async () => { finish(initial); await refresh })
  if (change === 'other-agent') expect(result.current.config!.subagents[1].description).toBe('New other definition')
  else expect(result.current.config!.settings.theme).toBe('dark')
})

it.each(['definition', 'reused-id'] as const)('preserves a newer %s notification when an earlier save acknowledgement arrives', async change => {
  const original = { id: 'reader', name: 'Reader', index: 0, directory: '/first/reader', enabled: false, builtIn: false,
    description: 'Old description', systemPrompt: 'Old prompt', capabilities: emptyExpertCapabilities() }
  const initial = { providers: [], settings: {}, experts: [], mcpServers: [], customTools: [], subagents: [original] } as unknown as AppConfigSnapshot
  let finish!: (agent: SubagentConfig) => void
  const saveSubagent = vi.fn(() => new Promise<SubagentConfig>(resolve => { finish = resolve }))
  vi.stubGlobal('gale', { config: { saveSubagent } })
  const { result } = renderHook(() => {
    const [config, setConfig] = useState<AppConfigSnapshot | undefined>(initial)
    return { config, setConfig, state: useSubagentSettingsState({ config, setConfig, openConfirmDialog: vi.fn(), t }) }
  })
  await waitFor(() => expect(result.current.state.draft.originalId).toBe('reader'))
  let saving!: Promise<void>
  const acknowledged = { ...original, description: 'Our description', ...(change === 'reused-id' ? { id: 'renamed', directory: '/first/renamed' } : {}) }
  act(() => { saving = result.current.state.updateDraft({ id: acknowledged.id, description: acknowledged.description }) })
  await waitFor(() => expect(saveSubagent).toHaveBeenCalledOnce())
  const changed = { ...original, description: 'Our description', systemPrompt: 'External prompt' }
  act(() => result.current.setConfig({ ...initial, subagents: change === 'reused-id' ? [changed, { ...acknowledged, index: 1 }] : [changed] }))
  await act(async () => { finish(acknowledged); await saving })
  expect(result.current.config!.subagents[0].systemPrompt).toBe('External prompt')
  if (change === 'reused-id') expect(result.current.config!.subagents.map(agent => agent.id)).toEqual(['reader', 'renamed'])
  expect(result.current.state.draft.description).toBe('Our description')
  expect(notice.error).toHaveBeenCalledWith('settings.subagent_source_changed', expect.anything())
  await act(async () => result.current.state.updateDraft({ description: 'Continued local draft' }))
  expect(saveSubagent).toHaveBeenCalledOnce()
})

it('keeps a successful deletion acknowledged when an unrelated catalog read would fail', async () => {
  const view = fixture()
  await selectOriginal()
  view.api.get.mockRejectedValue(new Error('Unrelated catalog unavailable'))
  view.api.deleteSubagent.mockResolvedValue(undefined)
  await userEvent.click(screen.getByRole('button', { name: 'settings.subagent_delete' }))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.delete' }))
  await waitFor(() => expect(nameInput()).toHaveValue('Other'))
  expect(view.api.deleteSubagent).toHaveBeenCalledExactlyOnceWith('reader', view.original)
  expect(view.api.get).not.toHaveBeenCalled()
  expect(notice.error).not.toHaveBeenCalledWith('settings.subagent_failed_delete', expect.anything())
})

it('keeps a replacement package notified before the earlier deletion acknowledgement', async () => {
  const view = fixture()
  await selectOriginal()
  let finish!: () => void
  view.api.deleteSubagent.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  await userEvent.click(screen.getByRole('button', { name: 'settings.subagent_delete' }))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.delete' }))
  await waitFor(() => expect(view.api.deleteSubagent).toHaveBeenCalledOnce())
  await act(async () => view.replace())
  await act(async () => finish())
  expect(nameInput()).toHaveValue('Replacement')
  expect(screen.getByRole('button', { name: 'Replacement', pressed: true })).toBeInTheDocument()
})

it('locks the page during deletion and preserves any independently selected editing session', async () => {
  const view = fixture()
  await selectOriginal()
  let finish!: () => void
  view.api.deleteSubagent.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  await userEvent.click(screen.getByRole('button', { name: 'settings.subagent_delete' }))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.delete' }))
  await waitFor(() => expect(view.api.deleteSubagent).toHaveBeenCalledOnce())
  expect(view.container.querySelector('.settings-skill-tree')).toHaveAttribute('inert')
  expect(view.container.querySelector('.ui-editor')).toHaveAttribute('inert')
  expect(screen.getByRole('button', { name: 'settings.subagent_new' })).toBeDisabled()
  // Also preserve a session changed by its owner, independently of the locked tree.
  await act(async () => view.state().editSubagent(1))
  const input = descriptionInput(), session = view.state().draftSession
  fireEvent.change(input, { target: { value: 'Uncommitted Other draft' } })
  await act(async () => finish())
  expect(descriptionInput()).toBe(input)
  expect(input).toHaveValue('Uncommitted Other draft')
  expect(view.state().draftSession).toBe(session)
  expect(view.container.querySelector('.settings-skill-tree')).not.toHaveAttribute('inert')
})

it('reports committed imports separately from a failed catalog refresh', async () => {
  const view = fixture()
  await selectOriginal()
  const source = { id: 'user', path: '/agents' }
  view.api.importSubagentPackage.mockResolvedValue(['imported'])
  view.api.get.mockRejectedValueOnce(new Error('Unrelated catalog unavailable'))
  await act(async () => view.state().refreshSubagents(source))
  expect(view.api.importSubagentPackage).toHaveBeenCalledExactlyOnceWith(source)
  expect(notice.success).toHaveBeenCalledWith('settings.subagents_imported', expect.anything())
  expect(notice.error).toHaveBeenCalledWith('settings.subagent_failed_refresh', expect.anything())
  expect(view.state().draft.originalId).toBe('reader')
})

it('selects the acknowledged imported ID instead of an unrelated new catalog entry', async () => {
  const view = fixture()
  await selectOriginal()
  view.api.importSubagentPackage.mockResolvedValue(['imported'])
  view.api.get.mockResolvedValue({ ...view.snapshot(), subagents: [...view.snapshot().subagents,
    { ...view.original, id: 'independent', name: 'Independent', index: 2 },
    { ...view.original, id: 'imported', name: 'Imported', index: 3 }] })
  await act(async () => view.state().refreshSubagents({ id: 'user', path: '/agents' }))
  expect(view.state().draft.originalId).toBe('imported')
})

it('retains the selected creation source while a default ID is being allocated', async () => {
  const view = fixture()
  await selectOriginal()
  let finish!: (id: string) => void
  view.api.nextSubagentName.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  view.api.saveSubagent.mockRejectedValueOnce(new Error(subagentSaveConflict))
  const source = { id: 'external', path: '/original-source' }
  let creating!: Promise<void>
  act(() => { creating = view.state().addSubagent(source) })
  await waitFor(() => expect(view.api.nextSubagentName).toHaveBeenCalledWith('external'))
  await act(async () => { finish('new-agent'); await creating })
  expect(view.api.saveSubagent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'new-agent' }), null, source)
  expect(view.state().draft.id).toBe('new-agent')
  expect(notice.error).toHaveBeenCalledWith('settings.subagent_source_changed', expect.anything())
})

it('applies acknowledged ordering without replacing newer definitions or resurrecting deleted packages', async () => {
  const view = fixture()
  await selectOriginal()
  const before = view.snapshot()
  let finish!: (agents: SubagentConfig[]) => void
  view.api.moveSubagent.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  let moving!: Promise<void>
  act(() => { moving = view.state().moveSubagent(1) })
  await waitFor(() => expect(view.api.moveSubagent).toHaveBeenCalledOnce())
  const newest = { ...before, subagents: [{ ...view.original, description: 'External definition' },
    { ...view.original, id: 'new', name: 'New item', index: 1 }] }
  await act(async () => view.publish(newest))
  await act(async () => { finish([before.subagents[1], before.subagents[0]].map((agent, index) => ({ ...agent, index }))); await moving })
  expect(screen.getByRole('button', { name: 'New item', pressed: false })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Other', pressed: false })).not.toBeInTheDocument()
  expect(view.state().draft.originalId).toBe('reader')
  await act(async () => view.state().editSubagent(1))
  await act(async () => view.state().editSubagent(0))
  expect(descriptionInput()).toHaveValue('External definition')
})

it('preserves the current form when its package disappears until a reload is confirmed', async () => {
  const view = fixture()
  await selectOriginal()
  const input = descriptionInput()
  fireEvent.change(input, { target: { value: 'Draft for the removed package' } })
  await act(async () => view.publish({ ...view.snapshot(), subagents: [{ ...view.snapshot().subagents[1], index: 0 }] }))
  expect(descriptionInput()).toBe(input)
  expect(input).toHaveValue('Draft for the removed package')
  await act(async () => { await view.state().updateDraft({ enabled: true }) })
  expect(view.api.saveSubagent).not.toHaveBeenCalled()
  await act(async () => { await expect(view.state().refreshSubagents()).rejects.toThrow() })
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.cancel' }))
  expect(input).toHaveValue('Draft for the removed package')
  await act(async () => { await expect(view.state().refreshSubagents()).rejects.toThrow() })
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
  await waitFor(() => expect(nameInput()).toHaveValue('Other'))
})

it('keeps the confirmed delete tied to the opening definition after an external same-directory edit', async () => {
  const view = fixture()
  await selectOriginal()
  await userEvent.click(screen.getByRole('button', { name: 'settings.subagent_delete' }))
  await act(async () => view.publish({ ...view.snapshot(), subagents: [{ ...view.original, systemPrompt: 'New external prompt' }, view.snapshot().subagents[1]] }))
  view.api.deleteSubagent.mockRejectedValueOnce(new Error(subagentSaveConflict))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.delete' }))
  expect(view.api.deleteSubagent).toHaveBeenCalledExactlyOnceWith('reader', view.original)
  expect(view.snapshot().subagents[0].systemPrompt).toBe('New external prompt')
  expect(notice.error).toHaveBeenCalledWith('settings.subagent_source_changed', expect.anything())
})

it('keeps the opening baseline after a same-directory notification and reloads it only after confirmation', async () => {
  const view = fixture()
  await selectOriginal()
  fireEvent.change(descriptionInput(), { target: { value: 'Uncommitted local description' } })
  const changed = { ...view.original, systemPrompt: 'Externally changed prompt' }
  await act(async () => view.publish({ ...view.snapshot(), subagents: [changed, view.snapshot().subagents[1]] }))
  view.api.saveSubagent.mockRejectedValueOnce(new Error(subagentSaveConflict))
  fireEvent.blur(descriptionInput())
  await waitFor(() => expect(view.api.saveSubagent).toHaveBeenCalledOnce())
  expect(view.api.saveSubagent.mock.lastCall![1]).toEqual(view.original)
  expect(descriptionInput()).toHaveValue('Uncommitted local description')
  await act(async () => { await expect(view.state().refreshSubagents()).rejects.toThrow() })
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.cancel' }))
  expect(descriptionInput()).toHaveValue('Uncommitted local description')
  await act(async () => { await expect(view.state().refreshSubagents()).rejects.toThrow() })
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
  await waitFor(() => expect(view.state().draft.systemPrompt).toBe('Externally changed prompt'))
  await act(async () => { await view.state().updateDraft({ description: 'After confirmed reload' }) })
  expect(view.api.saveSubagent.mock.lastCall![1]).toEqual(changed)
})

it('does not accept an old refresh after a newer definition is notified in the same directory', async () => {
  const view = fixture()
  await selectOriginal()
  const before = view.snapshot()
  const input = descriptionInput()
  fireEvent.change(input, { target: { value: 'Uncommitted description' } })
  let finish!: (snapshot: AppConfigSnapshot) => void
  view.api.get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  let refresh!: Promise<void>
  act(() => { refresh = view.state().refreshSubagents() })
  await waitFor(() => expect(view.api.get).toHaveBeenCalledOnce())
  await act(async () => view.publish({ ...before, subagents: [{ ...view.original, systemPrompt: 'Newer prompt' }, before.subagents[1]] }))
  await act(async () => { finish(before); await expect(refresh).rejects.toThrow('settings.subagent_source_changed') })
  expect(view.snapshot().subagents[0].systemPrompt).toBe('Newer prompt')
  expect(input).toHaveValue('Uncommitted description')
})

it('advances the save baseline through acknowledged queued edits and an ID rename', async () => {
  const view = fixture()
  await selectOriginal()
  await act(async () => { await view.state().updateDraft({ id: 'renamed' }) })
  const renamed = view.snapshot().subagents[0]
  await act(async () => { await view.state().updateDraft({ description: 'Next edit' }) })
  expect(view.api.saveSubagent.mock.calls[0][1]).toEqual(view.original)
  expect(view.api.saveSubagent.mock.calls[1][1]).toEqual(renamed)
  expect(view.api.saveSubagent.mock.calls[1][0]).toMatchObject({ originalId: 'renamed', id: 'renamed' })
})

it('cannot overwrite a saved prompt from an old form after the file refresh failed', async () => {
  const view = fixture()
  const file: PackageFilePreview = { name: 'PROMPT.md', relativePath: 'PROMPT.md', path: '/first/reader/PROMPT.md', resolvedPath: '/first/reader/PROMPT.md',
    content: 'Old prompt', kind: 'text', size: 10, editable: true, revision: 'old' }
  window.gale.config.listSubagentFiles = vi.fn(async () => [file])
  window.gale.config.readSubagentFile = vi.fn(async () => file)
  window.gale.config.saveSubagentFile = vi.fn(async (_id, _path, update) => {
    view.publish({ ...view.snapshot(), subagents: [{ ...view.original, systemPrompt: update.content }, view.snapshot().subagents[1]] })
    view.api.get.mockRejectedValueOnce(new Error('Refresh unavailable'))
    return { ...file, content: update.content, revision: 'new' }
  })
  await selectOriginal()
  const row = screen.getByRole('button', { name: 'Original', pressed: true }).closest('.settings-skill-tree-row') as HTMLElement
  await userEvent.click(within(row).getByRole('button', { expanded: false }))
  await userEvent.click(await screen.findByRole('button', { name: file.name }))
  await userEvent.click(await screen.findByRole('button', { name: 'common.edit' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Code' }), { target: { value: 'Saved prompt' } })
  await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await userEvent.click(screen.getByRole('button', { name: 'Original', pressed: false }))
  view.api.saveSubagent.mockImplementationOnce(async (_input, expected) => {
    expect(expected?.systemPrompt).toBe('Old prompt')
    throw new Error(subagentSaveConflict)
  })
  await act(async () => { await view.state().updateDraft({ description: 'New description' }) })
  expect(view.snapshot().subagents[0].systemPrompt).toBe('Saved prompt')
  expect(descriptionInput()).toHaveValue('New description')
  expect(notice.error).toHaveBeenCalledWith('settings.subagent_source_changed', expect.anything())
  await act(async () => { await expect(view.state().refreshSubagents()).rejects.toThrow() })
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
  await waitFor(() => expect(view.state().draft.systemPrompt).toBe('Saved prompt'))
  await act(async () => { await view.state().updateDraft({ description: 'After refresh' }) })
  expect(view.api.saveSubagent.mock.lastCall![1]?.systemPrompt).toBe('Saved prompt')
  expect(view.snapshot().subagents[0].systemPrompt).toBe('Saved prompt')
})

it.each(['select', 'move'] as const)('keeps the public ID targeted by %s when the catalog reorders while waiting for autosave', async action => {
  const view = fixture()
  await selectOriginal()
  let finish!: (agent: SubagentConfig) => void
  view.api.saveSubagent.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  act(() => { void view.state().updateDraft({ description: 'Pending edit' }) })
  await waitFor(() => expect(view.api.saveSubagent).toHaveBeenCalledOnce())
  view.api.moveSubagent.mockImplementation(async () => view.snapshot().subagents)
  let operation!: Promise<void>
  act(() => { operation = action === 'select' ? view.state().editSubagent(1) : view.state().moveSubagent(1) })
  const reordered = { ...view.snapshot(), subagents: [...view.snapshot().subagents].reverse().map((agent, index) => ({ ...agent, index })) }
  await act(async () => view.publish(reordered))
  await act(async () => { finish(reordered.subagents[1]); await operation })
  if (action === 'select') expect(view.state().draft.originalId).toBe('other')
  else expect(view.api.moveSubagent).toHaveBeenCalledExactlyOnceWith('reader', 1)
})

it.each(['cancel', 'failure', 'success'] as const)('keeps an open file draft after a source notification until reload %s', async outcome => {
  const view = fixture()
  const file: PackageFilePreview = { name: 'PROMPT.md', relativePath: 'PROMPT.md', path: '/first/reader/PROMPT.md', resolvedPath: '/first/reader/PROMPT.md', content: 'Original', kind: 'text', size: 8, editable: true, revision: 'old' }
  window.gale.config.listSubagentFiles = vi.fn(async () => [file])
  window.gale.config.readSubagentFile = vi.fn(async () => file)
  window.gale.config.saveSubagentFile = vi.fn()
  await selectOriginal()
  const row = screen.getByRole('button', { name: 'Original', pressed: true }).closest('.settings-skill-tree-row') as HTMLElement
  await userEvent.click(within(row).getByRole('button', { expanded: false }))
  await userEvent.click(await screen.findByRole('button', { name: file.name }))
  await userEvent.click(await screen.findByRole('button', { name: 'common.edit' }))
  const code = screen.getByRole('textbox', { name: 'Code' })
  fireEvent.change(code, { target: { value: 'Uncommitted file draft' } })
  await act(async () => view.replace())
  expect(code).toBeInTheDocument()
  expect(code).toHaveValue('Uncommitted file draft')
  if (outcome === 'failure') view.api.get.mockRejectedValueOnce(new Error('Unavailable source'))
  await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
  const confirmation = await screen.findByRole('alertdialog')
  await userEvent.click(within(confirmation).getByRole('button', { name: outcome === 'cancel' ? 'common.cancel' : 'common.refresh' }))
  expect(window.gale.config.saveSubagentFile).not.toHaveBeenCalled()
  if (outcome === 'success') {
    await waitFor(() => expect(code).not.toBeInTheDocument())
    expect(nameInput()).toHaveValue('Replacement')
  } else {
    expect(code).toBeInTheDocument()
    expect(code).toHaveValue('Uncommitted file draft')
    await waitFor(() => expect(screen.getByRole('button', { name: 'common.save' })).toBeEnabled())
    if (outcome === 'cancel') expect(view.api.get).not.toHaveBeenCalled()
  }
})

it('protects the file owner when it differs from the previously selected Agent', async () => {
  const view = fixture()
  const file: PackageFilePreview = { name: 'README.md', relativePath: 'README.md', path: '/other/README.md', resolvedPath: '/other/README.md', content: 'Other file', kind: 'text', size: 10, editable: true, revision: 'old' }
  window.gale.config.listSubagentFiles = vi.fn(async () => [file])
  window.gale.config.readSubagentFile = vi.fn(async () => file)
  window.gale.config.saveSubagentFile = vi.fn()
  await selectOriginal()
  const row = screen.getByRole('button', { name: 'Other' }).closest('.settings-skill-tree-row') as HTMLElement
  await userEvent.click(within(row).getByRole('button', { expanded: false }))
  await userEvent.click(await screen.findByRole('button', { name: file.name }))
  await userEvent.click(await screen.findByRole('button', { name: 'common.edit' }))
  const code = screen.getByRole('textbox', { name: 'Code' })
  fireEvent.change(code, { target: { value: 'Other file draft' } })
  expect(view.state().draft.originalId).toBe('other')
  await act(async () => view.publish({ ...view.snapshot(), subagents: [view.original, { ...view.snapshot().subagents[1], directory: '/other-new' }] }))
  expect(code).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
  expect(await screen.findByRole('alertdialog')).toHaveTextContent('settings.subagent_source_refresh_confirm')
  expect(window.gale.config.saveSubagentFile).not.toHaveBeenCalled()
})

it('keeps the selected file and its draft while another package source changes', async () => {
  const view = fixture()
  const file: PackageFilePreview = { name: 'README.txt', relativePath: 'README.txt', path: '/first/reader/README.txt', resolvedPath: '/first/reader/README.txt', content: 'Original', kind: 'text', size: 8, editable: true, revision: 'old' }
  window.gale.config.listSubagentFiles = vi.fn(async () => [file])
  let finish!: (preview: PackageFilePreview) => void
  window.gale.config.readSubagentFile = vi.fn(() => new Promise<PackageFilePreview>(resolve => { finish = resolve }))
  await selectOriginal()
  const row = screen.getByRole('button', { name: 'Original', pressed: true }).closest('.settings-skill-tree-row') as HTMLElement
  await userEvent.click(within(row).getByRole('button', { expanded: false }))
  await userEvent.click(await screen.findByRole('button', { name: file.name }))
  await waitFor(() => expect(window.gale.config.readSubagentFile).toHaveBeenCalledOnce())
  await act(async () => view.publish({ ...view.snapshot(), subagents: [view.original, { ...view.snapshot().subagents[1], directory: '/other-new' }] }))
  await act(async () => finish(file))
  await userEvent.click(await screen.findByRole('button', { name: 'common.edit' }))
  const code = screen.getByRole('textbox', { name: 'Code' })
  fireEvent.change(code, { target: { value: 'Unrelated to other package' } })
  await act(async () => view.publish({ ...view.snapshot(), subagents: [view.original, { ...view.snapshot().subagents[1], directory: '/other-newer' }] }))
  expect(code).toBeInTheDocument()
  expect(code).toHaveValue('Unrelated to other package')
})

it.each(['success', 'failure'] as const)('protects an open file editor during a confirmed source reload and handles %s', async outcome => {
  const view = fixture()
  const file: PackageFilePreview = { name: 'PROMPT.md', relativePath: 'PROMPT.md', path: '/first/reader/PROMPT.md', resolvedPath: '/first/reader/PROMPT.md', content: 'Original', kind: 'text', size: 8, editable: true, revision: 'old' }
  window.gale.config.listSubagentFiles = vi.fn(async () => [file])
  window.gale.config.readSubagentFile = vi.fn(async () => file)
  window.gale.config.saveSubagentFile = vi.fn()
  await selectOriginal()
  const row = screen.getByRole('button', { name: 'Original', pressed: true }).closest('.settings-skill-tree-row') as HTMLElement
  await userEvent.click(within(row).getByRole('button', { expanded: false }))
  await userEvent.click(await screen.findByRole('button', { name: file.name }))
  await userEvent.click(await screen.findByRole('button', { name: 'common.edit' }))
  const code = screen.getByRole('textbox', { name: 'Code' })
  fireEvent.change(code, { target: { value: 'Uncommitted file draft' } })
  const next = { ...view.snapshot(), subagents: [view.replacement, view.snapshot().subagents[1]] }
  let finish!: (snapshot: AppConfigSnapshot) => void, fail!: (reason: Error) => void
  view.api.get.mockResolvedValueOnce(next).mockImplementationOnce(() => new Promise((resolve, reject) => { finish = resolve; fail = reject }))
  await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
  const confirmation = await screen.findByRole('alertdialog')
  expect(confirmation).toHaveTextContent('settings.subagent_source_refresh_confirm')
  await userEvent.click(within(confirmation).getByRole('button', { name: 'common.refresh' }))
  await waitFor(() => expect(view.state().sourceRefreshPending).toBe(true))
  expect(code.closest('[inert]')).not.toBeNull()
  expect(screen.getByRole('button', { name: 'common.save' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'common.cancel' })).toBeDisabled()
  await userEvent.keyboard('{Escape}')
  expect(code).toBeInTheDocument()
  expect(code).toHaveValue('Uncommitted file draft')
  await act(async () => { if (outcome === 'failure') fail(new Error('Read failed')); else finish(next) })
  await waitFor(() => expect(view.state().sourceRefreshPending).toBe(false))
  expect(window.gale.config.saveSubagentFile).not.toHaveBeenCalled()
  if (outcome === 'success') {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(nameInput()).toHaveValue('Replacement')
  } else {
    expect(code.closest('[inert]')).toBeNull()
    expect(code).toHaveValue('Uncommitted file draft')
    expect(screen.getByRole('button', { name: 'common.save' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'common.cancel' })).toBeEnabled()
    fireEvent.change(code, { target: { value: 'Continued file draft' } })
    await userEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    const discard = screen.getByRole('alertdialog')
    expect(discard).toHaveTextContent('settings.file_discard_hint')
    await userEvent.click(within(discard).getByRole('button', { name: 'common.cancel' }))
    expect(code).toHaveValue('Continued file draft')
  }
})

it('keeps uncommitted drafts and blocks every old-source operation until an explicit reload is confirmed', async () => {
  const view = fixture()
  await selectOriginal()
  const description = descriptionInput(), session = view.state().draftSession
  fireEvent.change(description, { target: { value: 'Uncommitted description' } })
  await act(async () => view.replace())
  expect(descriptionInput()).toBe(description)
  expect(description).toHaveValue('Uncommitted description')
  expect(view.state().draftSession).toBe(session)
  expect(notice.error).toHaveBeenCalledWith('settings.subagent_source_changed', expect.anything())
  await act(async () => { await view.state().updateDraft({ enabled: true }) })
  await act(async () => view.state().deleteSubagent())
  await act(async () => { await view.state().moveSubagent(1); await view.state().addSubagent({ id: 'user', path: '/agents' }) })
  await act(async () => { await expect(view.state().editSubagent(0)).rejects.toThrow('settings.subagent_source_changed') })
  expect(view.api.saveSubagent).not.toHaveBeenCalled()
  expect(view.api.deleteSubagent).not.toHaveBeenCalled()
  expect(view.api.moveSubagent).not.toHaveBeenCalled()
  expect(view.api.nextSubagentName).not.toHaveBeenCalled()
  await act(async () => { await expect(view.state().refreshSubagents({ id: 'user', path: '/agents' })).rejects.toThrow('settings.subagent_source_changed') })
  expect(screen.getByRole('alertdialog')).toHaveTextContent('settings.subagent_source_refresh_confirm')
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.cancel' }))
  expect(view.api.importSubagentPackage).not.toHaveBeenCalled()
  expect(view.api.get).not.toHaveBeenCalled()
  expect(descriptionInput()).toBe(description)
  expect(description).toHaveValue('Uncommitted description')
  await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
  await waitFor(() => expect(nameInput()).toHaveValue('Replacement'))
  expect(descriptionInput()).toHaveValue('New description')
  expect(view.state().draftSession).toBeGreaterThan(session)
  expect(view.api.importSubagentPackage).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('checkbox', { name: 'settings.enabled' }))
  await waitFor(() => expect(view.api.saveSubagent).toHaveBeenCalledOnce())
  expect(view.api.saveSubagent.mock.lastCall![0]).toMatchObject({ name: 'Replacement', description: 'New description', systemPrompt: 'New prompt' })
})

it('does not publish an old save response or send queued edits after the source is replaced', async () => {
  const view = fixture()
  await selectOriginal()
  const before = view.snapshot()
  let finish!: (agent: SubagentConfig) => void
  view.api.saveSubagent.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  act(() => { void view.state().updateDraft({ name: 'Pending name' }) })
  await waitFor(() => expect(view.api.saveSubagent).toHaveBeenCalledOnce())
  act(() => { void view.state().updateDraft({ description: 'Queued description' }) })
  await act(async () => view.replace())
  await act(async () => finish({ ...before.subagents[0], name: 'Pending name' }))
  expect(view.api.saveSubagent).toHaveBeenCalledOnce()
  expect(nameInput()).toHaveValue('Pending name')
  expect(descriptionInput()).toHaveValue('Queued description')
  expect(view.snapshot().subagents[0].name).toBe('Replacement')
  expect(screen.getByRole('button', { name: 'common.refresh' })).toBeEnabled()
})

it.each(['refresh', 'create'] as const)('stops an in-progress %s before it can discard a newly detected source conflict', async operation => {
  const view = fixture()
  await selectOriginal()
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  const before = view.snapshot()
  if (operation === 'refresh') view.api.get.mockImplementationOnce(async () => { await pending; return before })
  else view.api.nextSubagentName.mockImplementationOnce(async () => { await pending; return 'new-agent' })
  let action!: Promise<void>
  act(() => { action = operation === 'refresh' ? view.state().refreshSubagents().catch(() => undefined) : view.state().addSubagent({ id: 'user', path: '/agents' }) })
  await waitFor(() => expect(operation === 'refresh' ? view.api.get : view.api.nextSubagentName).toHaveBeenCalledOnce())
  await act(async () => view.replace())
  await act(async () => { finish(); await action })
  expect(view.api.saveSubagent).not.toHaveBeenCalled()
  expect(view.state().draft).toMatchObject({ id: 'reader', name: 'Original', directory: '/first/reader' })
  expect(view.snapshot().subagents[0].name).toBe('Replacement')
  if (operation === 'refresh') expect(screen.getByRole('alertdialog')).toHaveTextContent('settings.subagent_source_refresh_confirm')
})

it.each(['common.refresh', 'settings.subagent_new'])('confirms a new source first discovered by the %s snapshot without replaying the action', async action => {
  const view = fixture()
  await selectOriginal()
  const id = idInput()
  await userEvent.clear(id)
  const next = { ...view.snapshot(), subagents: [view.replacement, view.snapshot().subagents[1]] }
  view.api.get.mockResolvedValue(next)
  await userEvent.click(screen.getByRole('button', { name: action }))
  const confirm = await screen.findByRole('alertdialog')
  expect(confirm).toHaveTextContent('settings.subagent_source_refresh_confirm')
  expect(view.api.nextSubagentName).not.toHaveBeenCalled()
  expect(id).toBeInTheDocument()
  expect(id).toHaveValue('')
  await userEvent.click(within(confirm).getByRole('button', { name: 'common.cancel' }))
  expect(idInput()).toBe(id)
  await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
  await waitFor(() => expect(nameInput()).toHaveValue('Replacement'))
  expect(view.api.nextSubagentName).not.toHaveBeenCalled()
  expect(view.api.saveSubagent).not.toHaveBeenCalled()
})

it('keeps a newer source snapshot when an older confirmed reload finishes later', async () => {
  const view = fixture()
  await selectOriginal()
  await act(async () => view.replace())
  const next = view.snapshot()
  let finish!: (snapshot: AppConfigSnapshot) => void
  view.api.get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
  await waitFor(() => expect(view.api.get).toHaveBeenCalledOnce())
  const newest = { ...next, subagents: [{ ...view.replacement, name: 'Newest', directory: '/newest/reader' }, next.subagents[1]] }
  await act(async () => view.publish(newest))
  await act(async () => finish(next))
  expect(view.state().draft).toMatchObject({ name: 'Original', directory: '/first/reader' })
  expect(screen.getByRole('button', { name: 'Newest', pressed: true })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'common.refresh' })).toBeEnabled()
  await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
  await waitFor(() => expect(nameInput()).toHaveValue('Newest'))
})

it('keeps a source-conflict draft after reload fails and allows a later explicit reload', async () => {
  const view = fixture()
  await selectOriginal()
  await act(async () => view.replace())
  view.api.get.mockRejectedValueOnce(new Error('Source unavailable'))
  await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
  await waitFor(() => expect(view.api.get).toHaveBeenCalledOnce())
  expect(nameInput()).toHaveValue('Original')
  expect(screen.getByRole('button', { name: 'common.refresh' })).toBeEnabled()
  await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
  await waitFor(() => expect(nameInput()).toHaveValue('Replacement'))
})

it('locks the whole editor during a confirmed reload and releases it after a failed read', async () => {
  const view = fixture()
  await selectOriginal()
  await act(async () => view.replace())
  let fail!: (reason: Error) => void
  view.api.get.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
  await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
  await waitFor(() => expect(view.api.get).toHaveBeenCalledOnce())
  expect(view.container.querySelector('.ui-editor')).toHaveAttribute('inert')
  expect(view.container.querySelector('.settings-skill-tree')).toHaveAttribute('inert')
  expect(screen.getByRole('button', { name: 'common.refresh' })).toBeDisabled()
  await act(async () => { await view.state().addSubagent({ id: 'user', path: '/agents' }); view.state().deleteSubagent(); await view.state().moveSubagent(1) })
  expect(view.api.saveSubagent).not.toHaveBeenCalled()
  expect(view.api.nextSubagentName).not.toHaveBeenCalled()
  expect(view.api.deleteSubagent).not.toHaveBeenCalled()
  expect(view.api.moveSubagent).not.toHaveBeenCalled()
  await act(async () => fail(new Error('Read failed')))
  expect(view.container.querySelector('.ui-editor')).not.toHaveAttribute('inert')
  expect(screen.getByRole('button', { name: 'common.refresh' })).toBeEnabled()
  expect(nameInput()).toHaveValue('Original')
})

it('acknowledges an in-page ID rename without resetting a newer uncommitted description', async () => {
  const view = fixture()
  await selectOriginal()
  const session = view.state().draftSession
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  view.api.saveSubagent.mockImplementationOnce(async input => {
    await pending
    const next = { ...view.snapshot(), subagents: [{ ...view.original, ...input, directory: `/first/${input.id}` }, view.snapshot().subagents[1]] }
    view.publish(next)
    return next.subagents[0]
  })
  await userEvent.clear(idInput()); await userEvent.type(idInput(), 'renamed{Enter}')
  await waitFor(() => expect(view.api.saveSubagent).toHaveBeenCalledOnce())
  const description = descriptionInput()
  fireEvent.change(description, { target: { value: 'Uncommitted after rename' } })
  await act(async () => finish())
  expect(view.state().draft).toMatchObject({ id: 'renamed', originalId: 'renamed', directory: '/first/renamed' })
  expect(view.state().draftSession).toBe(session)
  expect(descriptionInput()).toBe(description)
  expect(description).toHaveValue('Uncommitted after rename')
  fireEvent.blur(description)
  await waitFor(() => expect(view.api.saveSubagent).toHaveBeenCalledTimes(2))
  expect(view.api.saveSubagent.mock.lastCall![0]).toMatchObject({ originalId: 'renamed', description: 'Uncommitted after rename' })
  expect(notice.error).not.toHaveBeenCalled()
})

it('does not reset a partially acknowledged rename when an old unrelated snapshot arrives', async () => {
  const view = fixture()
  await selectOriginal()
  const before = view.snapshot()
  let finishFirst!: (agent: SubagentConfig) => void
  let finishSecond!: (agent: SubagentConfig) => void
  view.api.saveSubagent.mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve }))
  view.api.saveSubagent.mockImplementationOnce(() => new Promise(resolve => { finishSecond = resolve }))
  act(() => { void view.state().updateDraft({ id: 'renamed' }) })
  await waitFor(() => expect(view.api.saveSubagent).toHaveBeenCalledOnce())
  act(() => { void view.state().updateDraft({ description: 'Queued description' }) })
  const acknowledged = { ...view.original, id: 'renamed', directory: '/first/renamed' }
  await act(async () => finishFirst(acknowledged))
  await waitFor(() => expect(view.api.saveSubagent).toHaveBeenCalledTimes(2))
  const session = view.state().draftSession
  await act(async () => view.publish({ ...before, settings: { ...before.settings, theme: 'dark' } }))
  try {
    expect(view.state().draft).toMatchObject({ id: 'renamed', description: 'Queued description' })
    expect(view.state().draftSession).toBe(session)
  } finally { await act(async () => finishSecond({ ...acknowledged, description: 'Queued description' })) }
})
