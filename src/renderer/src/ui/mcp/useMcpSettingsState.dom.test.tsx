import { useState } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { TFunction } from 'i18next'
import type { AppConfigSnapshot, McpServerConfigDetail, McpServerConfigSave } from '@shared/types'
import { mcpSaveConflict } from '@shared/mcpConfigIdentity'
import type { ConfirmDialogRequest } from '../dialogs/AppDialogs'
import { useMcpSettingsState } from './useMcpSettingsState'
import { notice } from '../notice'

vi.mock('../notice', () => ({ notice: { error: vi.fn(), dismiss: vi.fn() } }))
const t = ((key: string) => key) as TFunction
const first: McpServerConfigDetail = { index: 0, id: 'first', name: 'First', enabled: false, type: 'stdio',
  command: 'node', args: [], env: {}, url: '', httpHeaders: {}, workingDir: '' }
const second: McpServerConfigDetail = { ...first, index: 1, id: 'second', name: 'Second' }
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function fixture() {
  let saved = { mcpServers: [first, second], settings: { theme: 'light' }, experts: [], providers: [], subagents: [] } as unknown as AppConfigSnapshot
  let confirm: ConfirmDialogRequest | undefined
  const saveMcpServer = vi.fn(async (value: McpServerConfigSave, expected: McpServerConfigDetail | null) => ({
    ...first, ...value, index: expected?.index ?? saved.mcpServers.length, httpHeaders: value.httpHeaders ?? {}
  }))
  const api = { saveMcpServer, deleteMcpServer: vi.fn(async () => {}), moveMcpServer: vi.fn(async () => ['second', 'first']), get: vi.fn(async () => saved) }
  vi.stubGlobal('gale', { config: api, mcp: { status: vi.fn(async () => undefined), onStatus: () => () => {} } })
  const view = renderHook(() => {
    const [config, setConfig] = useState<AppConfigSnapshot | undefined>(saved)
    return { config, setConfig, state: useMcpSettingsState({ config, setConfig, t, openConfirmDialog: request => { confirm = request } }) }
  })
  return { ...view, api, confirmation: () => confirm!, replace(next: AppConfigSnapshot) { saved = next; view.result.current.setConfig(next) } }
}
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

it('keeps selection and save/delete targeting on the public ID after an external reorder', async () => {
  const view = fixture()
  await waitFor(() => expect(view.result.current.state.mcpDraft.id).toBe(first.id))
  act(() => view.replace({ ...view.result.current.config!, mcpServers: [{ ...second, index: 0 }, { ...first, index: 1 }] }))
  expect(view.result.current.state.editingMcpIndex).toBe(1)
  act(() => view.result.current.state.updateMcpDraft({ name: 'Edited first' }))
  await act(async () => view.result.current.state.flushMcpDraft())
  expect(view.api.saveMcpServer).toHaveBeenCalledWith(expect.objectContaining({ id: 'first', name: 'Edited first' }), first)
  await act(async () => view.result.current.state.deleteEditingMcpServer())
  await act(async () => view.confirmation().onConfirm())
  expect(view.api.deleteMcpServer).toHaveBeenCalledWith('first', expect.objectContaining({ id: 'first', name: 'Edited first' }))
  expect(view.result.current.config?.mcpServers.map(server => server.id)).toEqual(['second'])
})

it('merges a delayed acknowledgement into its own domain without publishing unrelated optimistic settings', async () => {
  const view = fixture()
  const saving = deferred<McpServerConfigDetail>()
  view.api.saveMcpServer.mockReturnValueOnce(saving.promise)
  act(() => view.result.current.state.updateMcpDraft({ name: 'Edited first' }))
  await waitFor(() => expect(view.api.saveMcpServer).toHaveBeenCalledOnce())
  act(() => view.replace({ ...view.result.current.config!, settings: { ...view.result.current.config!.settings, theme: 'dark' } }))
  await act(async () => saving.resolve({ ...first, name: 'Edited first' }))
  expect(view.result.current.config?.settings.theme).toBe('dark')
  expect(view.result.current.config?.mcpServers[0].name).toBe('Edited first')
})

it('retains a conflict draft until a confirmed successful reload and then saves against the new definition', async () => {
  const view = fixture()
  view.api.saveMcpServer.mockRejectedValueOnce(new Error(mcpSaveConflict))
  act(() => view.result.current.state.updateMcpDraft({ name: 'Private edit' }))
  await waitFor(() => expect(notice.error).toHaveBeenCalledWith('settings.mcp_save_conflict', expect.anything()))
  await act(async () => view.result.current.state.refreshMcpServers())
  expect(view.api.get).not.toHaveBeenCalled()
  expect(view.result.current.state.mcpDraft.name).toBe('Private edit')
  view.api.get.mockRejectedValueOnce(new Error('Read unavailable'))
  await act(async () => view.confirmation().onConfirm())
  expect(view.result.current.state.mcpDraft.name).toBe('Private edit')
  expect(view.result.current.state.mcpPending).toBe(false)
  const replacement = { ...first, command: 'new-command', name: 'New definition' }
  view.api.get.mockResolvedValue({ ...view.result.current.config!, mcpServers: [replacement, second] })
  await act(async () => view.result.current.state.refreshMcpServers())
  await act(async () => view.confirmation().onConfirm())
  expect(view.result.current.state.mcpDraft.name).toBe('New definition')
  act(() => view.result.current.state.updateMcpDraft({ name: 'Current edit' }))
  await act(async () => view.result.current.state.flushMcpDraft())
  expect(view.api.saveMcpServer).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Current edit' }), replacement)
})

it('does not replace a newer same-ID definition with a delayed acknowledgement', async () => {
  const view = fixture()
  const saving = deferred<McpServerConfigDetail>()
  view.api.saveMcpServer.mockReturnValueOnce(saving.promise)
  act(() => view.result.current.state.updateMcpDraft({ name: 'Private edit' }))
  await waitFor(() => expect(view.api.saveMcpServer).toHaveBeenCalledOnce())
  const replacement = { ...first, command: 'replacement' }
  act(() => view.replace({ ...view.result.current.config!, mcpServers: [replacement, second] }))
  await act(async () => saving.resolve({ ...first, name: 'Private edit' }))
  expect(view.result.current.config?.mcpServers[0]).toEqual(replacement)
  expect(view.result.current.state.mcpDraft.name).toBe('Private edit')
  expect(notice.error).toHaveBeenCalledWith('settings.mcp_save_conflict', expect.anything())
})

it('lets a failed creation be discarded and does not replay the interrupted Add operation', async () => {
  const view = fixture()
  view.api.saveMcpServer.mockRejectedValueOnce(new Error('Write unavailable'))
  await act(async () => view.result.current.state.addMcpServer())
  const id = view.result.current.state.mcpDraft.id
  expect(id).not.toBe(first.id)
  await act(async () => view.result.current.state.addMcpServer())
  expect(view.result.current.state.mcpDraft.id).toBe(id)
  await act(async () => view.confirmation().onConfirm())
  expect(view.result.current.state.mcpDraft.id).toBe(first.id)
  expect(view.api.saveMcpServer).toHaveBeenCalledOnce()
})

it('moves the acknowledged public ID after its own pending rename completes', async () => {
  const view = fixture(), saving = deferred<McpServerConfigDetail>()
  view.api.saveMcpServer.mockReturnValueOnce(saving.promise)
  act(() => view.result.current.state.updateMcpDraft({ id: 'renamed' }))
  await waitFor(() => expect(view.api.saveMcpServer).toHaveBeenCalledOnce())
  let moving!: Promise<void>
  act(() => { moving = view.result.current.state.moveEditingMcpServer(1) })
  await act(async () => saving.resolve({ ...first, id: 'renamed' }))
  await act(async () => moving)
  expect(view.api.moveMcpServer).toHaveBeenCalledWith('renamed', 1)
  expect(view.result.current.state.mcpDraft.id).toBe('renamed')
})

it('deletes the acknowledged public ID when confirmation waits for its own rename', async () => {
  const view = fixture(), saving = deferred<McpServerConfigDetail>()
  view.api.saveMcpServer.mockReturnValueOnce(saving.promise)
  act(() => view.result.current.state.updateMcpDraft({ id: 'renamed' }))
  await waitFor(() => expect(view.api.saveMcpServer).toHaveBeenCalledOnce())
  await act(async () => view.result.current.state.deleteEditingMcpServer())
  let deleting!: void | Promise<void>
  act(() => { deleting = view.confirmation().onConfirm() })
  expect(view.result.current.state.mcpPending).toBe(true)
  const acknowledged = { ...first, id: 'renamed' }
  await act(async () => saving.resolve(acknowledged))
  await act(async () => deleting)
  expect(view.api.deleteMcpServer).toHaveBeenCalledWith('renamed', acknowledged)
  expect(view.result.current.config?.mcpServers.map(server => server.id)).toEqual(['second'])
  expect(view.result.current.state.mcpPending).toBe(false)
})

it('cancels a queued move when a preceding selection opens a different editing session', async () => {
  const view = fixture(), saving = deferred<McpServerConfigDetail>()
  view.api.saveMcpServer.mockReturnValueOnce(saving.promise)
  act(() => view.result.current.state.updateMcpDraft({ name: 'Edited first' }))
  await waitFor(() => expect(view.api.saveMcpServer).toHaveBeenCalledOnce())
  let selecting!: Promise<void>, moving!: Promise<void>
  act(() => {
    selecting = view.result.current.state.editMcpServer(1)
    moving = view.result.current.state.moveEditingMcpServer(1)
  })
  await act(async () => saving.resolve({ ...first, name: 'Edited first' }))
  await act(async () => Promise.all([selecting, moving]))
  expect(view.result.current.state.mcpDraft.id).toBe('second')
  expect(view.api.moveMcpServer).not.toHaveBeenCalled()
})

it('cancels an old delete confirmation after a different editing session opens', async () => {
  const view = fixture()
  await act(async () => view.result.current.state.deleteEditingMcpServer())
  const oldConfirmation = view.confirmation()
  await act(async () => view.result.current.state.editMcpServer(1))
  await act(async () => oldConfirmation.onConfirm())
  expect(view.result.current.state.mcpDraft.id).toBe('second')
  expect(view.api.deleteMcpServer).not.toHaveBeenCalled()
  expect(view.result.current.state.mcpPending).toBe(false)
})

it('flushes a pending rename to the acknowledged ID of the same editing session', async () => {
  const view = fixture(), saving = deferred<McpServerConfigDetail>()
  view.api.saveMcpServer.mockReturnValueOnce(saving.promise)
  act(() => view.result.current.state.updateMcpDraft({ id: 'renamed' }))
  await waitFor(() => expect(view.api.saveMcpServer).toHaveBeenCalledOnce())
  const flushing = view.result.current.state.flushMcpDraft()
  await act(async () => saving.resolve({ ...first, id: 'renamed' }))
  await expect(flushing).resolves.toBe('renamed')
})

it('rejects an in-flight runtime flush when a preceding selection opens another session', async () => {
  const view = fixture(), saving = deferred<McpServerConfigDetail>()
  view.api.saveMcpServer.mockReturnValueOnce(saving.promise)
  act(() => view.result.current.state.updateMcpDraft({ name: 'Edited first' }))
  await waitFor(() => expect(view.api.saveMcpServer).toHaveBeenCalledOnce())
  let selecting!: Promise<void>
  act(() => { selecting = view.result.current.state.editMcpServer(1) })
  // A later click still sees the old editor while selection waits for its save.
  await act(async () => {})
  const flushing = view.result.current.state.flushMcpDraft().catch(reason => reason)
  await act(async () => saving.resolve({ ...first, name: 'Edited first' }))
  await act(async () => selecting)
  expect(await flushing).toEqual(new Error(mcpSaveConflict))
  expect(view.result.current.state.mcpDraft.id).toBe('second')
  await expect(view.result.current.state.flushMcpDraft()).resolves.toBe('second')
})
