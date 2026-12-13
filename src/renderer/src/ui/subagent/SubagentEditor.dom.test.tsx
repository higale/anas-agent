import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, it, vi } from 'vitest'
import { emptyExpertCapabilities } from '@shared/expert'
import type { TFunction } from 'i18next'
import type { AppConfigSnapshot, SubagentConfigSave } from '@shared/types'
import { SubagentEditor } from './SubagentEditor'
import { SubagentSettings } from './SubagentSettings'
import { createSubagentDraft, subagentSavePayload, type SubagentDraft } from './subagentDraft'
import { useSubagentSettingsState } from './useSubagentSettingsState'
import { notice } from '../notice'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../plugins/usePlugins', () => ({ usePlugins: () => ({ plugins: [], error: undefined }) }))
vi.mock('../notice', () => ({ notice: { error: vi.fn(), dismiss: vi.fn() } }))
vi.mock('../chat/scrollUtils', () => ({ scrollListToBottom: vi.fn() }))
const initial: SubagentDraft = { id: 'reader', name: 'reader', enabled: false, builtIn: false, description: 'Read', systemPrompt: 'Read files', capabilities: emptyExpertCapabilities() }
const config = { settings: {}, experts: [
  { id: 'read', key: 'read', name: 'Reader', description: 'Read files', enabled: true, capabilities: emptyExpertCapabilities() },
  { id: 'disabled', key: 'disabled', name: 'Disabled', description: 'Unavailable', enabled: false, capabilities: emptyExpertCapabilities() }
], providers: [] } as unknown as AppConfigSnapshot

it('reloads package resources when the same selected subagent moves, ignoring a late result from the old directory', async () => {
  const oldAgent = { ...initial, index: 0, directory: '/first/reader' }
  const newAgent = { ...oldAgent, directory: '/next/reader' }
  const resourcesFor = (name: string, directory: string) => ({ tools: [], skills: { roots: [], skills: [{
    id: 'subagent:reader:guide', rootId: 'subagent:reader', name, source: 'subagent' as const, rootName: 'Reader',
    dirPath: `${directory}/skills/guide`, relativePath: 'guide', description: 'Read guide', linked: false, modelAvailable: true, userAvailable: false
  }] } })
  let finishOld!: (resources: ReturnType<typeof resourcesFor>) => void
  const subagentResources = vi.fn<() => Promise<ReturnType<typeof resourcesFor>>>()
    .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve }))
    .mockResolvedValue(resourcesFor('New package guide', newAgent.directory))
  vi.stubGlobal('gale', { config: { subagentResources } })
  const props = { draft: { ...oldAgent, originalId: 'reader' }, config, mcpStatus: undefined, runtimeToolStatus: undefined,
    skills: undefined, onAutosizeInput: vi.fn(), onUpdate: vi.fn() }
  const view = render(<SubagentEditor {...props} subagents={[oldAgent]} />)
  await waitFor(() => expect(subagentResources).toHaveBeenCalledOnce())
  view.rerender(<SubagentEditor {...props} subagents={[newAgent]} />)
  expect(await screen.findByText('New package guide', { exact: true })).toBeInTheDocument()
  expect(subagentResources).toHaveBeenCalledTimes(2)
  expect(subagentResources).toHaveBeenLastCalledWith('reader')
  await act(async () => finishOld(resourcesFor('Old package guide', oldAgent.directory)))
  expect(screen.queryByText('Old package guide', { exact: true })).not.toBeInTheDocument()
  expect(screen.getByText('New package guide', { exact: true })).toBeInTheDocument()
  expect(props.onUpdate).not.toHaveBeenCalled()
})

it('edits independent expert with shared controls, preserves choices through all/off and saves selections immediately', async () => {
  vi.stubGlobal('gale', { config: { subagentResources: vi.fn(async () => ({ skills: { roots: [], skills: [] }, tools: [] })) } })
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

it('keeps invalid identity input on same-item selection and resets it on switch, confirmed fallback, deletion, creation and refresh', async () => {
  let saved = { ...config, subagents: ['reader', 'other', 'third'].map((id, index) => ({
    ...initial, id, name: id, index, directory: `/agents/${id}`
  })), mcpServers: [] } as AppConfigSnapshot
  let replaceConfig!: (next: AppConfigSnapshot) => void
  const openConfirmDialog = vi.fn()
  const saveSubagent = vi.fn(async (payload: SubagentConfigSave) => {
    const agent = { ...initial, ...payload, index: saved.subagents.length, directory: `/agents/${payload.id}` }
    saved = { ...saved, subagents: [...saved.subagents, agent] }
    return agent
  })
  const deleteSubagent = vi.fn(async (id: string) => {
    saved = { ...saved, subagents: saved.subagents.filter(agent => agent.id !== id).map((agent, index) => ({ ...agent, index })) }
  })
  vi.stubGlobal('gale', { config: { saveSubagent, deleteSubagent, get: vi.fn(async () => saved), nextSubagentName: vi.fn(async () => 'fresh'),
    listSubagentRoots: vi.fn(async () => [{ id: 'user', kind: 'user', name: 'User', path: '/agents', available: true, agentIds: saved.subagents.map(agent => agent.id), errors: [] }]),
    subagentResources: vi.fn(async () => ({ skills: { roots: [], skills: [] }, tools: [] })) } })
  const t = ((key: string) => key) as TFunction
  function Settings() {
    const [current, setConfig] = useState<AppConfigSnapshot | undefined>(saved)
    replaceConfig = setConfig
    const state = useSubagentSettingsState({ config: current, setConfig, openConfirmDialog, t })
    return <SubagentSettings actionsTarget={null} sectionClass="settings" config={current} {...state}
      mcpStatus={undefined} runtimeToolStatus={undefined} skills={undefined} onAutosizeInput={vi.fn()}
      onRefresh={state.refreshSubagents} onAdd={state.addSubagent} onEdit={state.editSubagent}
      onDelete={state.deleteSubagent} onMove={state.moveSubagent} onUpdate={state.updateDraft} />
  }
  render(<Settings />)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
  await user.click(within(screen.getByRole('list', { name: 'settings.subagents' })).getByRole('button', { name: /reader/ }))
  const idInput = () => screen.getByRole('textbox', { name: 'resource.id' })
  const first = idInput()
  await user.clear(first)
  await user.click(screen.getByRole('button', { name: /^reader/, pressed: true }))
  expect(idInput()).toBe(first)
  expect(first).toHaveValue('')
  expect(saveSubagent).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: /^other/, pressed: false }))
  expect(idInput()).toHaveValue('other')
  expect(idInput()).not.toBe(first)
  await user.clear(idInput())
  saved = { ...saved, subagents: saved.subagents.filter(agent => agent.id !== 'other').map((agent, index) => ({ ...agent, index })) }
  act(() => replaceConfig(saved))
  expect(idInput()).toHaveValue('')
  await user.click(screen.getByRole('button', { name: 'common.refresh' }))
  await act(async () => { await openConfirmDialog.mock.lastCall![0].onConfirm() })
  await waitFor(() => expect(idInput()).toHaveValue('reader'))
  await user.clear(idInput())
  await user.click(screen.getByRole('button', { name: 'settings.subagent_delete' }))
  await act(async () => { await openConfirmDialog.mock.lastCall![0].onConfirm() })
  expect(deleteSubagent).toHaveBeenCalledExactlyOnceWith('reader', expect.objectContaining({ id: 'reader', directory: '/agents/reader' }))
  expect(idInput()).toHaveValue('third')
  await user.clear(idInput())
  await user.click(screen.getByRole('button', { name: 'settings.subagent_new' }))
  await waitFor(() => expect(idInput()).toHaveValue('fresh'))
  expect(saveSubagent).toHaveBeenCalledOnce()
  await user.clear(idInput())
  await user.click(screen.getByRole('button', { name: 'common.refresh' }))
  await waitFor(() => expect(idInput()).toHaveValue('fresh'))
})

it.each([false, true])('keeps identity actions pending in the complete settings page when a queued edit fails=%s', async failQueued => {
  let finishRename!: () => void
  const renaming = new Promise<void>(resolve => { finishRename = resolve })
  let finishDescription!: () => void
  const updatingDescription = new Promise<void>(resolve => { finishDescription = resolve })
  let saved = { ...config, subagents: [
    { ...initial, index: 0, directory: '/agents/reader' },
    { ...initial, id: 'other', name: 'Other', index: 1, directory: '/agents/other' }
  ], mcpServers: [] } as AppConfigSnapshot
  const openConfirmDialog = vi.fn()
  function persist(payload: SubagentConfigSave) {
    saved = { ...saved, subagents: saved.subagents.map(agent => agent.id === payload.originalId ? { ...agent, ...payload, directory: `/agents/${payload.id}` } : agent) }
    return saved.subagents.find(agent => agent.id === payload.id)!
  }
  const saveSubagent = vi.fn(async (payload: SubagentConfigSave) => {
    if (saveSubagent.mock.calls.length === 1) await renaming
    if (saveSubagent.mock.calls.length === 2) { await updatingDescription; if (failQueued) throw new Error('Purpose write failed') }
    return persist(payload)
  })
  vi.stubGlobal('gale', { config: { saveSubagent,
    listSubagentRoots: vi.fn(async () => [{ id: 'user', kind: 'user', name: 'User', path: '/agents', available: true, agentIds: saved.subagents.map(agent => agent.id), errors: [] }]),
    subagentResources: vi.fn(async () => ({ skills: { roots: [], skills: [] }, tools: [] })) } })
  const t = ((key: string) => key) as TFunction
  function Editor() {
    const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null)
    const [current, setConfig] = useState<AppConfigSnapshot | undefined>(saved)
    const state = useSubagentSettingsState({ config: current, setConfig, openConfirmDialog, t })
    return <><header><div ref={setActionsTarget} /></header><SubagentSettings actionsTarget={actionsTarget} sectionClass="settings" config={current} {...state}
      mcpStatus={undefined} runtimeToolStatus={undefined} skills={undefined} onAutosizeInput={vi.fn()}
      onRefresh={state.refreshSubagents} onAdd={state.addSubagent} onEdit={state.editSubagent}
      onDelete={state.deleteSubagent} onMove={state.moveSubagent} onUpdate={state.updateDraft} /></>
  }
  render(<Editor />)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
  await user.click(within(screen.getByRole('list', { name: 'settings.subagents' })).getByRole('button', { name: /reader/ }))
  const id = screen.getByRole('textbox', { name: 'resource.id' })
  await user.clear(id); await user.type(id, 'renamed'); await user.tab()
  await waitFor(() => expect(saveSubagent).toHaveBeenCalledOnce())
  expect(screen.getByRole('textbox', { name: 'resource.name' })).toHaveAttribute('readonly')
  expect(screen.getByRole('textbox', { name: 'resource.id' })).toHaveAttribute('readonly')
  const structuralLabels = ['settings.subagent_delete', 'common.move_down', 'settings.subagent_new', 'settings.subagent_import_package', 'settings.add_subagent_directory']
  for (const name of structuralLabels) expect(screen.getByRole('button', { name })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'common.refresh' })).toBeEnabled()
  expect(document.querySelector('.settings-skill-tree')).toHaveAttribute('inert')
  await user.click(screen.getByRole('button', { name: 'settings.subagent_delete' }))
  expect(openConfirmDialog).not.toHaveBeenCalled()
  const description = screen.getByRole('textbox', { name: /^settings.subagent_selection_description/ })
  await user.clear(description); await user.type(description, 'Updated purpose'); await user.tab()
  await act(async () => finishRename())
  await waitFor(() => expect(saveSubagent).toHaveBeenCalledTimes(2))
  expect(screen.getByRole('textbox', { name: 'resource.name' })).toHaveAttribute('readonly')
  for (const name of structuralLabels) expect(screen.getByRole('button', { name })).toBeDisabled()
  await act(async () => finishDescription())
  if (failQueued) {
    for (const name of structuralLabels) expect(screen.getByRole('button', { name })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'common.refresh' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'settings.subagent_delete' }))
    expect(openConfirmDialog).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: /^settings.subagent_selection_description/ })).toBeEnabled()
    let finishPurposeRetry!: () => void
    const retryingPurpose = new Promise<void>(resolve => { finishPurposeRetry = resolve })
    saveSubagent.mockImplementationOnce(async payload => { await retryingPurpose; return persist(payload) })
    const retry = vi.mocked(notice.error).mock.calls.at(-1)?.[1]?.action as unknown as { onClick(): void }
    act(() => retry.onClick())
    await waitFor(() => expect(saveSubagent).toHaveBeenCalledTimes(3))
    for (const name of structuralLabels) expect(screen.getByRole('button', { name })).toBeDisabled()
    await act(async () => finishPurposeRetry())
  }
  const name = screen.getByRole('textbox', { name: 'resource.name' })
  await waitFor(() => expect(name).toBeEnabled())
  for (const name of structuralLabels) expect(screen.getByRole('button', { name })).toBeEnabled()
  expect(document.querySelector('.settings-skill-tree')).not.toHaveAttribute('inert')
  await user.clear(name); await user.type(name, 'Renamed display'); await user.tab()
  await waitFor(() => expect(saved.subagents[0]).toMatchObject({ id: 'renamed', name: 'Renamed display' }))
  expect(saved.subagents[0].description).toBe('Updated purpose')
  expect(saveSubagent.mock.lastCall![0].originalId).toBe('renamed')
  saveSubagent.mockRejectedValueOnce(new Error('Write failed'))
  const nextId = screen.getByRole('textbox', { name: 'resource.id' })
  await user.clear(nextId); await user.type(nextId, 'retained-draft'); await user.tab()
  await waitFor(() => expect(nextId).toBeEnabled())
  expect(nextId).toHaveValue('retained-draft')
  expect(saved.subagents[0].id).toBe('renamed')
  for (const name of structuralLabels) expect(screen.getByRole('button', { name })).toBeEnabled()
  let finishRetry!: () => void
  const retrying = new Promise<void>(resolve => { finishRetry = resolve })
  saveSubagent.mockImplementationOnce(async payload => { await retrying; return persist(payload) })
  const retry = vi.mocked(notice.error).mock.calls.at(-1)?.[1]?.action as unknown as { onClick(): void }
  const callsBeforeRetry = saveSubagent.mock.calls.length
  act(() => retry.onClick())
  await waitFor(() => expect(saveSubagent).toHaveBeenCalledTimes(callsBeforeRetry + 1))
  for (const name of structuralLabels) expect(screen.getByRole('button', { name })).toBeDisabled()
  expect(document.querySelector('.settings-skill-tree')).toHaveAttribute('inert')
  const nextName = screen.getByRole('textbox', { name: 'resource.name' })
  await user.clear(nextName); await user.type(nextName, 'Typed while retrying')
  await act(async () => finishRetry())
  await waitFor(() => expect(saved.subagents[0].id).toBe('retained-draft'))
  for (const name of structuralLabels) expect(screen.getByRole('button', { name })).toBeEnabled()
  expect(screen.getByRole('textbox', { name: 'resource.name' })).toBe(nextName)
  expect(nextName).toHaveFocus()
  expect(nextName).toHaveValue('Typed while retrying')
  await user.tab()
  await waitFor(() => expect(saved.subagents[0]).toMatchObject({ id: 'retained-draft', name: 'Typed while retrying' }))
  expect(saveSubagent.mock.lastCall![0].originalId).toBe('retained-draft')
})

it('preserves uncommitted description through an ID acknowledgement and resets it when selecting another package', async () => {
  let finishRename!: () => void
  const renaming = new Promise<void>(resolve => { finishRename = resolve })
  let saved = { ...config, subagents: [
    { ...initial, index: 0, directory: '/agents/reader' },
    { ...initial, id: 'other', name: 'Other', index: 1, directory: '/agents/other' }
  ], mcpServers: [] } as AppConfigSnapshot
  const saveSubagent = vi.fn(async (payload: SubagentConfigSave) => {
    if (saveSubagent.mock.calls.length === 1) await renaming
    saved = { ...saved, subagents: saved.subagents.map(agent => agent.id === payload.originalId ? { ...agent, ...payload, directory: `/agents/${payload.id}` } : agent) }
    return saved.subagents.find(agent => agent.id === payload.id)!
  })
  vi.stubGlobal('gale', { config: { saveSubagent,
    listSubagentRoots: vi.fn(async () => [{ id: 'user', kind: 'user', name: 'User', path: '/agents', available: true, agentIds: saved.subagents.map(agent => agent.id), errors: [] }]),
    subagentResources: vi.fn(async () => ({ skills: { roots: [], skills: [] }, tools: [] })) } })
  const t = ((key: string) => key) as TFunction
  function Settings() {
    const [current, setConfig] = useState<AppConfigSnapshot | undefined>(saved)
    const state = useSubagentSettingsState({ config: current, setConfig, openConfirmDialog: vi.fn(), t })
    return <SubagentSettings actionsTarget={null} sectionClass="settings" config={current} {...state}
      mcpStatus={undefined} runtimeToolStatus={undefined} skills={undefined} onAutosizeInput={vi.fn()}
      onRefresh={state.refreshSubagents} onAdd={state.addSubagent} onEdit={state.editSubagent}
      onDelete={state.deleteSubagent} onMove={state.moveSubagent} onUpdate={state.updateDraft} />
  }
  render(<Settings />)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
  await user.click(within(screen.getByRole('list', { name: 'settings.subagents' })).getByRole('button', { name: /reader/ }))
  const id = screen.getByRole('textbox', { name: 'resource.id' })
  await user.clear(id); await user.type(id, 'renamed'); await user.tab()
  await waitFor(() => expect(saveSubagent).toHaveBeenCalledOnce())
  const description = screen.getByRole('textbox', { name: /^settings.subagent_selection_description/ })
  await user.clear(description); await user.type(description, 'Still typing a purpose')
  await act(async () => finishRename())
  await waitFor(() => expect(saved.subagents[0].id).toBe('renamed'))
  expect(screen.getByRole('textbox', { name: /^settings.subagent_selection_description/ })).toBe(description)
  expect(description).toHaveFocus()
  expect(description).toHaveValue('Still typing a purpose')
  await user.click(await screen.findByRole('button', { name: /^Other/, pressed: false }))
  expect(screen.getByRole('textbox', { name: 'resource.name' })).toHaveValue('Other')
  expect(screen.getByRole('textbox', { name: /^settings.subagent_selection_description/ })).toHaveValue(initial.description)
  expect(saved.subagents[0].description).toBe('Still typing a purpose')
  expect(saveSubagent.mock.calls[1][0].originalId).toBe('renamed')
})

it('tracks a rename back to the original ID after a later queued edit failed', async () => {
  let finishRename!: () => void, failDescription!: () => void, finishRevert!: () => void
  const renaming = new Promise<void>(resolve => { finishRename = resolve })
  const describing = new Promise<void>(resolve => { failDescription = resolve })
  const reverting = new Promise<void>(resolve => { finishRevert = resolve })
  let saved = { ...config, subagents: [{ ...initial, index: 0, directory: '/agents/reader' }], mcpServers: [] } as AppConfigSnapshot
  const saveSubagent = vi.fn(async (payload: SubagentConfigSave) => {
    const call = saveSubagent.mock.calls.length
    if (call === 1) await renaming
    if (call === 2) { await describing; throw new Error('Description write failed') }
    if (call === 3) await reverting
    expect(payload.originalId).toBe(saved.subagents[0].id)
    saved = { ...saved, subagents: [{ ...saved.subagents[0], ...payload, index: 0, directory: `/agents/${payload.id}` }] }
    return saved.subagents.find(agent => agent.id === payload.id)!
  })
  vi.stubGlobal('gale', { config: { saveSubagent } })
  const t = ((key: string) => key) as TFunction
  const { result } = renderHook(() => {
    const [current, setConfig] = useState<AppConfigSnapshot | undefined>(saved)
    return useSubagentSettingsState({ config: current, setConfig, openConfirmDialog: vi.fn(), t })
  })
  act(() => { void result.current.updateDraft({ id: 'renamed' }) })
  await waitFor(() => expect(saveSubagent).toHaveBeenCalledOnce())
  act(() => { void result.current.updateDraft({ description: 'Retained purpose' }) })
  await act(async () => finishRename())
  await waitFor(() => expect(saveSubagent).toHaveBeenCalledTimes(2))
  await act(async () => failDescription())
  expect(result.current.identityPending).toBe(true)
  expect(result.current.draft).toMatchObject({ id: 'renamed', originalId: 'reader' })
  expect(saved.subagents[0].id).toBe('renamed')
  act(() => { void result.current.updateDraft({ id: 'reader' }) })
  await waitFor(() => expect(saveSubagent).toHaveBeenCalledTimes(3))
  expect(result.current.identityPending).toBe(true)
  expect(saveSubagent.mock.calls[2][0].originalId).toBe('renamed')
  await act(async () => finishRevert())
  await waitFor(() => expect(result.current.identityPending).toBe(false))
  expect(saved.subagents[0]).toMatchObject({ id: 'reader', description: 'Retained purpose' })
})

it('starts a newly created subagent draft with every capability section off, including MCP', async () => {
  vi.stubGlobal('gale', { config: { subagentResources: vi.fn(async () => ({ skills: { roots: [], skills: [] }, tools: [] })) } })
  const t = ((key: string) => key) as TFunction
  const mcpServer = { id: 'docs', key: 'aaaaaaaaaaaa', index: 0, name: 'Docs', enabled: true, type: 'stdio' as const, command: 'node', args: [], env: {}, workingDir: '', httpHeaders: {}, url: '' }
  const customTool = { id: 'user:lint', rootId: 'user', rootName: 'User', source: 'user' as const, name: 'lint', description: 'Lint code', directory: '/tools/lint',
    definition: { id: 'lint', name: 'lint', description: 'Lint code', command: 'node lint.js', inputSchema: {}, timeoutSeconds: 15, interactive: false } }
  const saved = vi.fn()
  function Editor() {
    const [draft, setDraft] = useState(() => createSubagentDraft(config, t))
    return <SubagentEditor draft={draft} config={config} customTools={[customTool]} mcpServers={[mcpServer]}
      subagents={[{ ...initial, index: 0, id: 'helper', key: 'bbbbbbbbbbbb', name: 'Helper', enabled: true }]}
      mcpStatus={undefined}
      runtimeToolStatus={undefined} skills={{ roots: [], skills: [] }}
      onAutosizeInput={vi.fn()} onUpdate={update => { const next = { ...draft, ...update }; setDraft(next); saved(subagentSavePayload(next)) }} />
  }
  render(<Editor />)
  for (const label of ['expert.title', 'custom_tools.title', 'settings.capability_mcp', 'settings.capability_subagents', 'settings.capability_skills']) {
    expect(within(screen.getByRole('radiogroup', { name: label })).getByRole('radio', { name: 'capabilities.off' })).toBeChecked()
  }
  const user = userEvent.setup()
  await user.click(within(screen.getByRole('radiogroup', { name: 'settings.capability_mcp' })).getByRole('radio', { name: 'capabilities.custom' }))
  await user.click(screen.getByRole('button', { name: 'settings.capability_mcp' }))
  const docs = screen.getByRole('checkbox', { name: 'Docs' })
  expect(docs).toBeEnabled()
  expect(docs).not.toBeChecked()
  await user.click(docs)
  expect(saved.mock.lastCall![0].capabilities.mcp).toEqual({ mode: 'custom', defaultMode: 'selected', servers: [{ id: 'aaaaaaaaaaaa', mode: 'all', tools: [] }] })
})
