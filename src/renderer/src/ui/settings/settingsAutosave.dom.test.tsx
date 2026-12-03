import { act, renderHook, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createInstance, type TFunction } from 'i18next'
import en from '../../../../../data/lang/en.json'
import type { AppConfigSnapshot, EnvFileSnapshot, McpServerConfigSave, SkillRootSummary, SkillSnapshot, SkillSummary, SubagentConfigSave } from '@shared/types'
import { useEnvSettingsState } from './useEnvSettingsState'
import { useSkillsSettingsState } from './useSkillsSettingsState'
import { useMcpSettingsState } from '../mcp/useMcpSettingsState'
import { useSubagentSettingsState } from '../subagent/useSubagentSettingsState'
import { notice } from '../notice'
import { createSubagentDraft } from '../subagent/subagentDraft'
import { nextAgentPackageName } from '@shared/agentPackageNames'
import type { ConfirmDialogRequest } from '../dialogs/AppDialogs'

vi.mock('../notice', () => ({ notice: { error: vi.fn(), info: vi.fn(), success: vi.fn(), dismiss: vi.fn() } }))
const t = ((key: string) => key) as TFunction
const userSkillRoot: SkillRootSummary = { id: 'user', kind: 'user', name: 'User', path: '/skills', resolvedPath: '/physical-skills', removable: false, available: true }
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

describe('autosave page boundaries', () => {
  it('saves an independent Skill after another package becomes unavailable and retries only the failed draft', async () => {
    const first: SkillSummary = { id: 'user:first', rootId: 'user', source: 'user', name: 'first', description: '',
      dirPath: '/skills/first', linked: false, relativePath: 'first', rootName: 'User', modelAvailable: true, userAvailable: true }
    const second = { ...first, id: 'user:second', name: 'second', dirPath: '/skills/second' }
    const original: SkillSnapshot = { roots: [userSkillRoot], skills: [first, second] }
    let restored = false
    const updateAvailability = vi.fn(async (_project, id: string, patch) => {
      if (id === first.id && !restored) throw new Error('Skill not found')
      return { modelAvailable: true, userAvailable: true, ...patch }
    })
    const get = vi.fn().mockResolvedValueOnce(original).mockRejectedValue(new Error('Catalog unavailable'))
    vi.stubGlobal('gale', { plugins: { onChanged: () => () => {} }, skills: { get, updateAvailability } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: vi.fn(), settingsOpen: false, settingsTab: 'skills', t }))
    await waitFor(() => expect(result.current.skills).toEqual(original))
    await act(async () => result.current.updateAvailability(first.id, { modelAvailable: false }))
    await act(async () => result.current.updateAvailability(second.id, { modelAvailable: false }))
    expect(updateAvailability).toHaveBeenCalledWith(undefined, second.id, { modelAvailable: false })
    expect(result.current.skills?.skills.map(skill => skill.modelAvailable)).toEqual([false, false])
    expect(notice.dismiss).not.toHaveBeenCalledWith('settings-skill-status')
    const retry = vi.mocked(notice.error).mock.calls.filter(([, options]) => options?.id === 'settings-skill-status').at(-1)![1]!.action as unknown as { onClick(): void }
    restored = true
    await act(async () => retry.onClick())
    expect(updateAvailability.mock.calls.filter(([, id]) => id === second.id)).toHaveLength(1)
    expect(updateAvailability.mock.lastCall).toEqual([undefined, first.id, { modelAvailable: false }])
    expect(result.current.skills?.skills.map(skill => skill.modelAvailable)).toEqual([false, false])
    expect(notice.dismiss).toHaveBeenCalledWith('settings-skill-status')
  })

  it.each(['add', 'move', 'remove'] as const)('does not replay a committed Skill directory %s when catalog reload fails', async operation => {
    const first: SkillRootSummary = { id: 'first', name: 'First', kind: 'external', path: '/first', available: true, removable: true }
    const second = { ...first, id: 'second', name: 'Second', path: '/second' }
    const added = { ...first, id: 'added', name: 'Added', path: '/added' }
    const initial: SkillSnapshot = { roots: [first, second], skills: [] }
    const final = { ...initial, roots: operation === 'add' ? [first, second, added] : operation === 'move' ? [second, first] : [second] }
    const get = vi.fn().mockResolvedValueOnce(initial).mockRejectedValueOnce(new Error('Post-commit catalog failed')).mockResolvedValue(final)
    const addDirectory = vi.fn().mockResolvedValue({ status: 'added', directory: added })
    const moveDirectory = vi.fn().mockResolvedValue(final.roots)
    const removeDirectory = vi.fn().mockResolvedValue(undefined)
    let confirmation!: ConfirmDialogRequest
    vi.stubGlobal('gale', { plugins: { onChanged: () => () => {} }, skills: { get, addDirectory, moveDirectory, removeDirectory } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: request => { confirmation = request }, settingsOpen: false, settingsTab: 'skills', t }))
    await waitFor(() => expect(result.current.skills).toEqual(initial))
    await act(async () => {
      if (operation === 'add') await result.current.addDirectory()
      else if (operation === 'move') await result.current.moveDirectory(first.id, 1)
      else { result.current.removeDirectory(first); await confirmation.onConfirm() }
    })
    expect(notice.error).toHaveBeenCalledExactlyOnceWith('chat.failed_load_skill', { id: 'settings-skill-load' })
    if (operation !== 'add') expect(result.current.skills).toEqual(final)
    await act(async () => result.current.refreshSkills())
    expect(result.current.skills).toEqual(final)
    expect(operation === 'add' ? addDirectory : operation === 'move' ? moveDirectory : removeDirectory).toHaveBeenCalledOnce()
  })

  it.each([false, true])('discards renamed Skill usage drafts while retaining other failed edits=%s', async keepOther => {
    const skill = { id: 'user:guide', source: 'user', modelAvailable: true, userAvailable: true } as SkillSummary
    const survivor = { ...skill, id: 'user:survivor' }
    let snapshot: SkillSnapshot = { roots: [], skills: [skill, ...(keepOther ? [survivor] : [])] }
    const preview = { skillId: skill.id, rootPath: '/skills', relativePath: 'SKILL.md', path: '/guide/SKILL.md', resolvedPath: '/guide/SKILL.md', revision: 'old', content: 'old' } as import('@shared/types').SkillFilePreview
    const renamed = { ...preview, skillId: 'user:renamed', path: '/renamed/SKILL.md', resolvedPath: '/renamed/SKILL.md', revision: 'new', content: 'new' }
    const pending = deferred<void>()
    let usageFailing = true
    const updateAvailability = vi.fn(async (_project, _id, update) => {
      await pending.promise
      if (usageFailing) throw new Error('Usage write failed')
      snapshot = { ...snapshot, skills: snapshot.skills.map(item => item.id === _id ? { ...item, ...update } : item) }
      return { modelAvailable: false, userAvailable: true }
    })
    const saveFile = vi.fn(async () => {
      snapshot = { ...snapshot, skills: snapshot.skills.map(item => item.id === skill.id ? { ...skill, id: renamed.skillId } : item) }
      return renamed
    })
    vi.stubGlobal('gale', { plugins: { onChanged: vi.fn(() => () => {}) }, skills: { get: vi.fn(async () => snapshot), saveFile, updateAvailability } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: vi.fn(), settingsOpen: false, settingsTab: 'skills', t }))
    await waitFor(() => expect(result.current.skills).toBeDefined())
    act(() => { void result.current.updateAvailability(keepOther ? [skill.id, survivor.id] : skill.id, { modelAvailable: false }) })
    let saving!: Promise<unknown>
    act(() => { saving = result.current.saveFile(preview, { content: 'new', revision: 'old', resolvedPath: preview.resolvedPath }) })
    expect(saveFile).not.toHaveBeenCalled()
    await act(async () => { pending.resolve(); await saving })
    expect(saveFile).toHaveBeenCalledExactlyOnceWith(undefined, skill.id, 'SKILL.md', { content: 'new', revision: 'old', resolvedPath: preview.resolvedPath, rootPath: preview.rootPath })
    expect(result.current.skills?.skills).toEqual([{ ...skill, id: renamed.skillId }, ...(keepOther ? [{ ...survivor, modelAvailable: false }] : [])])
    if (keepOther) expect(notice.dismiss).not.toHaveBeenCalled()
    else expect(notice.dismiss).toHaveBeenCalledWith('settings-skill-status')
    const retry = vi.mocked(notice.error).mock.calls.at(-1)?.[1]?.action as unknown as { onClick: () => void }
    usageFailing = false
    await act(async () => retry.onClick())
    expect(updateAvailability).toHaveBeenCalledTimes(keepOther ? 3 : 1)
    if (keepOther) expect(updateAvailability).toHaveBeenLastCalledWith(undefined, survivor.id, { modelAvailable: false })
    expect(updateAvailability.mock.calls.every(([, id]) => id !== renamed.skillId)).toBe(true)
  })

  it.each(['success', 'failure'] as const)('keeps a committed directory ID after an obsolete %s and a failed newer read', async obsoleteResult => {
    const root: SkillRootSummary = { id: 'shared', name: 'Shared', kind: 'external', path: '/shared', available: true, removable: true }
    const skill = { id: 'shared:guide', rootId: root.id, source: 'external', modelAvailable: true, userAvailable: true } as SkillSummary
    const initial: SkillSnapshot = { roots: [root], skills: [skill] }
    const first = deferred<SkillSnapshot>()
    const second = deferred<SkillSnapshot>()
    const get = vi.fn().mockResolvedValueOnce(initial).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const updateDirectory = vi.fn(async () => ({ id: 'renamed', name: root.name, path: root.path }))
    let pluginChanged!: () => void
    vi.stubGlobal('gale', { plugins: { onChanged: (listener: () => void) => { pluginChanged = listener; return () => {} } }, skills: { get, updateDirectory } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: vi.fn(), settingsOpen: false, settingsTab: 'skills', t }))
    await waitFor(() => expect(result.current.skills).toEqual(initial))
    let saving!: Promise<void>
    act(() => { saving = result.current.updateDirectory(root.id, { id: 'renamed', name: root.name }) })
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    act(() => pluginChanged())
    await waitFor(() => expect(get).toHaveBeenCalledTimes(3))
    await act(async () => second.reject(new Error('Newer catalog unavailable')))
    await act(async () => {
      if (obsoleteResult === 'success') first.resolve(initial)
      else first.reject(new Error('Obsolete catalog unavailable'))
      await saving
    })
    expect(result.current.skills).toEqual({ roots: [{ ...root, id: 'renamed' }], skills: [] })
    expect(updateDirectory).toHaveBeenCalledExactlyOnceWith('shared', { id: 'renamed', name: 'Shared' })
    expect(notice.error).toHaveBeenCalledExactlyOnceWith('chat.failed_load_skill', { id: 'settings-skill-load' })
  })

  it.each(['before', 'after'] as const)('preserves a newer source read that completes %s the obsolete directory reload', async finishOrder => {
    const root: SkillRootSummary = { id: 'shared', name: 'Shared', kind: 'external', path: '/shared', available: true, removable: true }
    const initial: SkillSnapshot = { roots: [root], skills: [] }
    const newer: SkillSnapshot = { roots: [{ ...root, name: 'Replaced source', path: '/replacement' }], skills: [] }
    const first = deferred<SkillSnapshot>()
    const second = deferred<SkillSnapshot>()
    const get = vi.fn().mockResolvedValueOnce(initial).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const updateDirectory = vi.fn(async () => ({ id: 'renamed', name: root.name, path: root.path }))
    let pluginChanged!: () => void
    vi.stubGlobal('gale', { plugins: { onChanged: (listener: () => void) => { pluginChanged = listener; return () => {} } }, skills: { get, updateDirectory } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: vi.fn(), settingsOpen: false, settingsTab: 'skills', t }))
    await waitFor(() => expect(result.current.skills).toEqual(initial))
    let saving!: Promise<void>
    act(() => { saving = result.current.updateDirectory(root.id, { id: 'renamed', name: root.name }) })
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    act(() => pluginChanged())
    await waitFor(() => expect(get).toHaveBeenCalledTimes(3))
    if (finishOrder === 'before') await act(async () => second.resolve(newer))
    await act(async () => { first.reject(new Error('Obsolete read unavailable')); await saving })
    if (finishOrder === 'after') {
      expect(result.current.skills).toEqual({ roots: [{ ...root, id: 'renamed' }], skills: [] })
      await act(async () => second.resolve(newer))
    }
    expect(result.current.skills).toEqual(newer)
    expect(updateDirectory).toHaveBeenCalledOnce()
    expect(notice.error).not.toHaveBeenCalled()
  })

  it.each(['none', 'available', 'offline'])('discards usage drafts for a renamed directory while retaining %s other sources', async otherState => {
    const keepOther = otherState !== 'none'
    const root: SkillRootSummary = { id: 'shared', kind: 'external', name: 'Shared', path: '/shared', removable: true, available: true }
    const otherRoot = { ...root, id: 'other', name: 'Other', path: '/other' }
    const skill = { id: 'shared:guide', rootId: root.id, source: 'external', modelAvailable: true, userAvailable: true } as SkillSummary
    const survivor = { ...skill, id: 'other:guide', rootId: 'other' }
    let snapshot: SkillSnapshot = { roots: [root, ...(keepOther ? [otherRoot] : [])], skills: [skill, ...(keepOther ? [survivor] : [])] }
    const pending = deferred<void>()
    let usageFailing = true
    const updateAvailability = vi.fn(async (_project, id, update) => {
      await pending.promise
      if (usageFailing) throw new Error('Usage write failed')
      snapshot = { ...snapshot, skills: snapshot.skills.map(item => item.id === id ? { ...item, ...update } : item) }
      return { modelAvailable: false, userAvailable: true }
    })
    const updateDirectory = vi.fn(async () => {
      snapshot = { roots: [{ ...root, id: 'renamed' }, ...(keepOther ? [{ ...otherRoot, available: otherState !== 'offline' }] : [])],
        skills: [{ ...skill, id: 'renamed:guide', rootId: 'renamed' }, ...(otherState === 'available' ? [survivor] : [])] }
      return { id: 'renamed', name: 'Shared', path: root.path }
    })
    vi.stubGlobal('gale', { plugins: { onChanged: vi.fn(() => () => {}) },
      skills: { get: vi.fn(async () => snapshot), updateDirectory, updateAvailability } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: vi.fn(), settingsOpen: false, settingsTab: 'skills', t }))
    await waitFor(() => expect(result.current.skills).toBeDefined())
    act(() => { void result.current.updateAvailability(keepOther ? [skill.id, survivor.id] : skill.id, { modelAvailable: false }) })
    let saving!: Promise<void>
    act(() => { saving = result.current.updateDirectory(root.id, { id: 'renamed', name: 'Shared' }) })
    expect(updateDirectory).not.toHaveBeenCalled()
    await act(async () => { pending.resolve(); await saving })
    expect(updateDirectory).toHaveBeenCalledExactlyOnceWith('shared', { id: 'renamed', name: 'Shared' })
    expect(result.current.skills?.skills).toEqual([{ ...skill, id: 'renamed:guide', rootId: 'renamed' },
      ...(otherState === 'available' ? [{ ...survivor, modelAvailable: false }] : [])])
    if (keepOther) expect(notice.dismiss).not.toHaveBeenCalled()
    else expect(notice.dismiss).toHaveBeenCalledWith('settings-skill-status')
    const retry = vi.mocked(notice.error).mock.calls.at(-1)?.[1]?.action as unknown as { onClick: () => void }
    if (otherState === 'offline') snapshot = { roots: [{ ...root, id: 'renamed' }, otherRoot], skills: [...snapshot.skills, survivor] }
    usageFailing = false
    await act(async () => retry.onClick())
    expect(updateAvailability).toHaveBeenCalledTimes(keepOther ? 3 : 1)
    if (keepOther) expect(updateAvailability).toHaveBeenLastCalledWith(undefined, survivor.id, { modelAvailable: false })
  })

  it('confirms Skill deletion, waits for usage saves, and discards only deleted Skill drafts', async () => {
    const skill: SkillSummary = { id: 'user:guide', rootId: 'user', source: 'user', name: 'guide', description: '',
      dirPath: '/skills/guide', linked: false, relativePath: 'guide', rootName: 'User',  modelAvailable: true, userAvailable: true }
    const survivor = { ...skill, id: 'user:survivor', name: 'survivor' }
    const initial: SkillSnapshot = { roots: [userSkillRoot], skills: [skill, survivor] }
    const pending = deferred<void>()
    const updateAvailability = vi.fn(async () => { await pending.promise; throw new Error('write failed') })
    let snapshot = initial
    const deleteSkill = vi.fn(async () => { snapshot = { roots: [], skills: [survivor] } })
    let confirmation: ConfirmDialogRequest | undefined
    vi.stubGlobal('gale', { plugins: { onChanged: vi.fn(() => () => {}) }, skills: { get: vi.fn(async () => snapshot), updateAvailability, delete: deleteSkill } })
    const { result } = renderHook(() => useSkillsSettingsState({
      openConfirmDialog: request => { confirmation = request }, settingsOpen: false, settingsTab: 'skills', t
    }))
    await waitFor(() => expect(result.current.skills).toBeDefined())
    act(() => { void result.current.updateAvailability([skill.id, survivor.id], { modelAvailable: false }) })
    act(() => result.current.deleteSkill(skill))
    expect(confirmation).toMatchObject({ title: 'settings.delete_skill_title', description: 'settings.delete_skill_description', variant: 'danger' })
    expect(deleteSkill).not.toHaveBeenCalled()
    let deleting!: Promise<unknown>
    act(() => { deleting = Promise.resolve(confirmation!.onConfirm()) })
    expect(result.current.deletingSkill).toBe(true)
    expect(deleteSkill).not.toHaveBeenCalled()
    await act(async () => { pending.resolve(); await deleting })
    expect(deleteSkill).toHaveBeenCalledExactlyOnceWith(skill.id, { dirPath: skill.dirPath, linked: false, linkTarget: undefined, resolvedDirPath: undefined, rootPath: userSkillRoot.resolvedPath })
    expect(result.current.deletingSkill).toBe(false)
    expect(result.current.skills?.skills).toEqual([{ ...survivor, modelAvailable: false }])
    updateAvailability.mockImplementationOnce(async () => {
      snapshot = { ...snapshot, skills: [{ ...survivor, modelAvailable: false }] }
      return { modelAvailable: false, userAvailable: true } as never
    })
    const retry = vi.mocked(notice.error).mock.calls.at(-1)?.[1]?.action as unknown as { onClick: () => void }
    await act(async () => retry.onClick())
    expect(updateAvailability).toHaveBeenCalledTimes(3)
    expect(updateAvailability).toHaveBeenLastCalledWith(undefined, survivor.id, { modelAvailable: false })
  })

  it('keeps an unrelated failed Skill usage retry when deletion commits but the catalog refresh fails', async () => {
    const removed = { id: 'user:remove', rootId: 'user', source: 'user', name: 'remove', dirPath: '/skills/remove', linked: false, modelAvailable: true, userAvailable: true } as SkillSummary
    const survivor = { ...removed, id: 'other:guide', name: 'guide', dirPath: '/other/guide' }
    let snapshot: SkillSnapshot = { roots: [userSkillRoot], skills: [removed, survivor] }
    const get = vi.fn(async () => snapshot)
    let usageFailing = true
    const updateAvailability = vi.fn(async (_project, id, patch) => {
      if (usageFailing) throw new Error('Usage write failed')
      snapshot = { ...snapshot, skills: snapshot.skills.map(skill => skill.id === id ? { ...skill, ...patch } : skill) }
      return { modelAvailable: false, userAvailable: true }
    })
    const remove = vi.fn(async () => { snapshot = { roots: [], skills: [survivor] } })
    let confirmation: ConfirmDialogRequest | undefined
    vi.stubGlobal('gale', { plugins: { onChanged: vi.fn(() => () => {}) }, skills: { get, updateAvailability, delete: remove } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: request => { confirmation = request }, settingsOpen: false, settingsTab: 'skills', t }))
    await waitFor(() => expect(result.current.skills).toBeDefined())
    await act(async () => result.current.updateAvailability([removed.id, survivor.id], { modelAvailable: false }))
    const failure = vi.mocked(notice.error).mock.calls.at(-1)!
    expect(failure[1]?.action).toBeDefined()
    act(() => result.current.deleteSkill(removed))
    get.mockRejectedValueOnce(new Error('Catalog unavailable'))
    await act(async () => confirmation!.onConfirm())
    expect(result.current.skills?.skills).toEqual([{ ...survivor, modelAvailable: false }])
    expect(result.current.deletingSkill).toBe(false)
    expect(notice.error).toHaveBeenLastCalledWith('chat.failed_load_skill', expect.objectContaining({ id: expect.any(String) }))
    const usageNotice = vi.mocked(notice.error).mock.calls.filter(([, options]) => options?.id === failure[1]?.id).at(-1)!
    expect(usageNotice[1]?.action).toBeDefined()
    const retry = usageNotice[1]?.action as unknown as { onClick(): void }
    usageFailing = false
    await act(async () => retry.onClick())
    expect(updateAvailability).toHaveBeenCalledTimes(3)
    expect(updateAvailability).toHaveBeenLastCalledWith(undefined, survivor.id, { modelAvailable: false })
    expect(remove).toHaveBeenCalledTimes(1)
    expect(notice.dismiss).toHaveBeenCalledWith(failure[1]?.id)
  })

  it.each([
    { action: 'skill', keepOther: false }, { action: 'skill', keepOther: true },
    { action: 'directory', keepOther: false }, { action: 'directory', keepOther: true }
  ] as const)('removes only $action usage drafts and retains unrelated offline edits=$keepOther', async ({ action, keepOther }) => {
    const root: SkillRootSummary = { id: 'shared', kind: 'external', name: 'Shared', path: '/shared', removable: true, available: true }
    const otherRoot = { ...root, id: 'other', name: 'Other', path: '/other' }
    const skill = { id: 'shared:guide', rootId: root.id, source: 'external', name: 'guide', modelAvailable: true, userAvailable: true } as SkillSummary
    const other = { ...skill, id: 'other:guide', rootId: otherRoot.id }
    let snapshot: SkillSnapshot = { roots: [root, ...(keepOther ? [otherRoot] : [])], skills: [skill, ...(keepOther ? [other] : [])] }
    let confirmation: ConfirmDialogRequest | undefined
    let usageFailing = true
    const updateAvailability = vi.fn(async (_project, id, patch) => {
      if (usageFailing) throw new Error('Usage write failed')
      snapshot = { ...snapshot, skills: snapshot.skills.map(item => item.id === id ? { ...item, ...patch } : item) }
      return { modelAvailable: false, userAvailable: true }
    })
    const remove = vi.fn(async () => {
      snapshot = { roots: keepOther ? [{ ...otherRoot, available: false }] : [], skills: [] }
    })
    vi.stubGlobal('gale', { plugins: { onChanged: vi.fn(() => () => {}) }, skills: {
      get: vi.fn(async () => snapshot), updateAvailability, delete: remove, removeDirectory: remove
    } })
    const { result } = renderHook(() => useSkillsSettingsState({
      openConfirmDialog: request => { confirmation = request }, settingsOpen: false, settingsTab: 'skills', t
    }))
    await waitFor(() => expect(result.current.skills).toBeDefined())
    await act(async () => result.current.updateAvailability(keepOther ? [skill.id, other.id] : skill.id, { modelAvailable: false }))
    const retry = vi.mocked(notice.error).mock.calls.at(-1)?.[1]?.action as unknown as { onClick(): void }
    act(() => { if (action === 'skill') result.current.deleteSkill(skill); else result.current.removeDirectory(root) })
    await act(async () => { await confirmation!.onConfirm() })
    if (action === 'skill') expect(remove).toHaveBeenCalledExactlyOnceWith(skill.id, { dirPath: skill.dirPath, linked: skill.linked, linkTarget: skill.linkTarget, resolvedDirPath: skill.resolvedDirPath, rootPath: root.path })
    else expect(remove).toHaveBeenCalledExactlyOnceWith(root.id)
    if (keepOther) expect(notice.dismiss).not.toHaveBeenCalled()
    else expect(notice.dismiss).toHaveBeenCalledWith('settings-skill-status')
    snapshot = { roots: keepOther ? [otherRoot] : [], skills: keepOther ? [other] : [] }
    usageFailing = false
    await act(async () => retry.onClick())
    expect(updateAvailability).toHaveBeenCalledTimes(keepOther ? 3 : 1)
    if (keepOther) expect(updateAvailability).toHaveBeenLastCalledWith(undefined, other.id, { modelAvailable: false })
  })

  it('binds Skill deletion to the source shown before confirmation and retains a replacement on conflict', async () => {
    const skill = { id: 'shared:guide', rootId: 'shared', source: 'external', linked: false, name: 'guide', dirPath: '/source-a/guide', resolvedDirPath: '/source-a/guide' } as SkillSummary
    const root: SkillRootSummary = { id: 'shared', kind: 'external', name: 'Shared', path: '/source-link', resolvedPath: '/source-a', available: true, removable: true }
    let snapshot: SkillSnapshot = { roots: [root], skills: [skill] }
    let confirmation: ConfirmDialogRequest | undefined
    const remove = vi.fn().mockRejectedValue(new Error('This skill changed before deletion.'))
    vi.stubGlobal('gale', { plugins: { onChanged: vi.fn(() => () => {}) }, skills: { get: vi.fn(async () => snapshot), delete: remove } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: request => { confirmation = request }, settingsOpen: false, settingsTab: 'skills', t }))
    await waitFor(() => expect(result.current.skills?.skills).toEqual([skill]))
    act(() => result.current.deleteSkill(skill))
    const replacement = { ...skill, dirPath: '/source-b/guide', resolvedDirPath: '/source-b/guide' }
    snapshot = { roots: [{ ...root, resolvedPath: '/source-b' }], skills: [replacement] }
    await act(async () => result.current.refreshSkills())
    await act(async () => confirmation!.onConfirm())
    expect(remove).toHaveBeenCalledExactlyOnceWith(skill.id, { dirPath: skill.dirPath, linked: false, linkTarget: undefined, resolvedDirPath: skill.resolvedDirPath, rootPath: '/source-a' })
    expect(result.current.skills?.skills).toEqual([replacement])
    expect(result.current.deletingSkill).toBe(false)
  })
  it.each(['source', 'definition'] as const)('retains a newer Skill %s notification received before an earlier deletion acknowledgement', async change => {
    const skill = { id: 'user:guide', rootId: 'user', source: 'user', name: 'guide', description: 'Original', dirPath: '/skills/guide', linked: false } as SkillSummary
    let snapshot: SkillSnapshot = { roots: [userSkillRoot], skills: [skill] }
    const pending = deferred<void>(), remove = vi.fn(() => pending.promise), get = vi.fn(async () => snapshot)
    let confirmation: ConfirmDialogRequest | undefined
    vi.stubGlobal('gale', { plugins: { onChanged: vi.fn(() => () => {}) }, skills: { get, delete: remove } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: request => { confirmation = request }, settingsOpen: false, settingsTab: 'skills', t }))
    await waitFor(() => expect(result.current.skills).toEqual(snapshot))
    act(() => result.current.deleteSkill(skill))
    let deleting!: Promise<unknown>
    act(() => { deleting = Promise.resolve(confirmation!.onConfirm()) })
    await waitFor(() => expect(remove).toHaveBeenCalledTimes(1))
    snapshot = change === 'source'
      ? { roots: [{ ...userSkillRoot, resolvedPath: '/replacement' }], skills: [skill] }
      : { roots: [userSkillRoot], skills: [{ ...skill, description: 'New package after deletion' }] }
    await act(async () => result.current.refreshSkills())
    get.mockRejectedValueOnce(new Error('Catalog unavailable after deletion'))
    await act(async () => { pending.resolve(); await deleting })
    expect(result.current.skills).toEqual(snapshot)
    expect(result.current.deletingSkill).toBe(false)
    expect(notice.error).toHaveBeenCalledWith('chat.failed_load_skill', expect.anything())
    expect(notice.error).not.toHaveBeenCalledWith('settings.failed_delete_skill', expect.anything())
    expect(remove).toHaveBeenCalledExactlyOnceWith(skill.id, { dirPath: skill.dirPath, linked: false, linkTarget: undefined, resolvedDirPath: undefined, rootPath: userSkillRoot.resolvedPath })
  })
  it('keeps a committed Skill deletion acknowledged when its following catalog read fails', async () => {
    const skill = { id: 'user:guide', rootId: 'user', source: 'user', linked: false, name: 'guide', dirPath: '/skills/guide' } as SkillSummary
    const get = vi.fn().mockResolvedValue({ roots: [userSkillRoot], skills: [skill] }), remove = vi.fn().mockResolvedValue(undefined)
    let confirmation: ConfirmDialogRequest | undefined
    vi.stubGlobal('gale', { plugins: { onChanged: vi.fn(() => () => {}) }, skills: { get, delete: remove } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: request => { confirmation = request }, settingsOpen: false, settingsTab: 'skills', t }))
    await waitFor(() => expect(result.current.skills?.skills).toEqual([skill]))
    act(() => result.current.deleteSkill(skill))
    get.mockRejectedValueOnce(new Error('Catalog unavailable'))
    await act(async () => confirmation!.onConfirm())
    expect(remove).toHaveBeenCalledTimes(1)
    expect(result.current.skills?.skills).toEqual([])
    expect(result.current.deletingSkill).toBe(false)
    expect(notice.error).toHaveBeenCalledWith('chat.failed_load_skill', expect.anything())
    expect(notice.error).not.toHaveBeenCalledWith('settings.failed_delete_skill', expect.anything())
    get.mockResolvedValue({ roots: [], skills: [] })
    await act(async () => result.current.refreshSkills())
    expect(remove).toHaveBeenCalledTimes(1)
  })
  it('keeps Skill state after failed deletion and uses a distinct confirmation for links', async () => {
    const skill = { id: 'user:guide', rootId: 'user', source: 'user', linked: true, name: 'guide', dirPath: '/skills/guide' } as SkillSummary
    let snapshot: SkillSnapshot = { roots: [userSkillRoot], skills: [skill] }
    const deleteSkill = vi.fn().mockRejectedValueOnce(new Error('Recycle bin unavailable')).mockImplementation(async () => { snapshot = { roots: [], skills: [] } })
    let confirmation: ConfirmDialogRequest | undefined
    vi.stubGlobal('gale', { plugins: { onChanged: vi.fn(() => () => {}) }, skills: { get: vi.fn(async () => snapshot), delete: deleteSkill } })
    const { result } = renderHook(() => useSkillsSettingsState({
      openConfirmDialog: request => { confirmation = request }, settingsOpen: false, settingsTab: 'skills', t
    }))
    await waitFor(() => expect(result.current.skills).toEqual(snapshot))
    act(() => result.current.deleteSkill({ ...skill, source: 'system' }))
    expect(confirmation).toBeUndefined()
    act(() => result.current.deleteSkill(skill))
    expect(confirmation?.description).toBe('settings.delete_skill_link_description')
    await act(async () => confirmation!.onConfirm())
    expect(result.current.skills).toEqual(snapshot)
    expect(result.current.deletingSkill).toBe(false)
    expect(notice.error).toHaveBeenCalledWith('settings.failed_delete_skill', expect.objectContaining({ description: 'Recycle bin unavailable' }))
    act(() => result.current.deleteSkill(skill))
    await act(async () => confirmation!.onConfirm())
    expect(result.current.skills?.skills).toEqual([])
  })

  it('keeps disabled plugin skill usage edits selected before and after persistence and refresh', async () => {
    const skill = { id: 'plugin:skill:guide', rootId: 'plugin:example', source: 'plugin', name: 'guide', description: '',
      dirPath: '', linked: false, relativePath: 'guide', rootName: 'Example',
      modelAvailable: false, userAvailable: false, configuredAvailability: { modelAvailable: false, userAvailable: false } } as const
    let saved: SkillSnapshot = { roots: [], skills: [skill, { ...skill, id: 'plugin:skill:second' }] }
    const pending = deferred<void>()
    const updateAvailability = vi.fn(async (_project, _id, update) => {
      await pending.promise
      saved = { ...saved, skills: saved.skills.map(item => item.id === _id
        ? { ...item, configuredAvailability: { ...item.configuredAvailability!, ...update } } : item) }
      return saved.skills.find(item => item.id === _id)!.configuredAvailability
    })
    vi.stubGlobal('gale', { plugins: { onChanged: vi.fn(() => () => {}) }, skills: { get: vi.fn(async () => saved), updateAvailability } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: vi.fn(), settingsOpen: false, settingsTab: 'skills', t }))
    await waitFor(() => expect(result.current.skills).toBeDefined())
    act(() => { void result.current.updateAvailability(skill.id, { userAvailable: true }) })
    await waitFor(() => expect(updateAvailability).toHaveBeenCalledOnce())
    act(() => { void result.current.updateAvailability(skill.id, { modelAvailable: true }) })
    const expected = { modelAvailable: false, userAvailable: false, configuredAvailability: { modelAvailable: true, userAvailable: true } }
    expect(result.current.skills?.skills[0]).toMatchObject(expected)
    await act(async () => pending.resolve())
    await waitFor(() => expect(updateAvailability).toHaveBeenCalledTimes(2))
    await act(async () => result.current.refreshSkills())
    expect(result.current.skills?.skills[0]).toMatchObject(expected)
    expect(saved.skills[0]).toMatchObject(expected)
    await act(async () => result.current.updateAvailability([skill.id, 'plugin:skill:second'], { userAvailable: true, modelAvailable: true }))
    expect(updateAvailability).toHaveBeenCalledTimes(4)
    expect(saved.skills.every(item => item.configuredAvailability?.userAvailable && item.configuredAvailability.modelAvailable)).toBe(true)
  })

  it.each(['completes', 'fails'])('keeps the newer catalog without selecting a stale import result when a superseded refresh %s', async outcome => {
    const initial = { roots: [], skills: [] } satisfies SkillSnapshot
    const skill = { id: 'user:z-first', name: 'z-first', source: 'user', rootId: 'user', description: '',
      modelAvailable: true, userAvailable: true, dirPath: '', linked: false,
      relativePath: 'z-first', rootName: 'User',  } as const
    const imported = { ...initial, skills: [
      { ...skill, id: 'external:z-first', source: 'external' as const },
      { ...skill, id: 'user:a-second', name: 'a-second' }, skill
    ] }
    let pluginChanged!: () => void
    const importRefresh = deferred<SkillSnapshot>()
    vi.stubGlobal('gale', { plugins: { onChanged: (notify: () => void) => { pluginChanged = notify; return () => {} } }, skills: {
      get: vi.fn().mockResolvedValueOnce(initial).mockReturnValueOnce(importRefresh.promise).mockResolvedValue(imported),
      importDirectories: vi.fn().mockResolvedValue({ status: 'completed', names: ['z-first', 'a-second'], failures: [] })
    } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: vi.fn(), settingsOpen: false, settingsTab: 'skills', t }))
    await waitFor(() => expect(result.current.skills).toBeDefined())
    let importing!: Promise<string | undefined>
    await act(async () => { importing = result.current.importDirectories('user', '/skills') })
    expect(window.gale.skills.importDirectories).toHaveBeenCalledExactlyOnceWith('user', '/skills')
    await act(async () => pluginChanged())
    await act(async () => {
      if (outcome === 'fails') importRefresh.reject(new Error('Stale request failed'))
      else importRefresh.resolve(initial)
      expect(await importing).toBeUndefined()
    })
    expect(result.current.skills).toEqual(imported)
    expect(notice.success).toHaveBeenCalledWith('settings.skills_imported', expect.anything())
    expect(notice.error).not.toHaveBeenCalled()
  })

  it.each(['cancelled', 'error', 'rejected'])('keeps the skill catalog and returns no selection after an import is %s', async status => {
    const initial = { roots: [], skills: [] } satisfies SkillSnapshot
    const importDirectories = status === 'rejected' ? vi.fn().mockRejectedValue(new Error('Failed'))
      : vi.fn().mockResolvedValue({ status, error: { code: 'already_exists', name: 'existing' } })
    vi.stubGlobal('gale', { plugins: { onChanged: vi.fn(() => () => {}) }, skills: {
      get: vi.fn().mockResolvedValue(initial), importDirectories
    } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: vi.fn(), settingsOpen: false, settingsTab: 'skills', t }))
    await waitFor(() => expect(result.current.skills).toBeDefined())
    await act(async () => expect(await result.current.importDirectories('user', '/skills')).toBeUndefined())
    expect(result.current.skills).toBe(initial)
    expect(notice.success).not.toHaveBeenCalled()
  })

  it('shows the committed names, individual failures and remaining staging paths after import', async () => {
    const paths = ['/skills/restored', '/skills/.import.tmp']
    const i18n = createInstance()
    await i18n.init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
    const initial: SkillSnapshot = { roots: [], skills: [] }
    const restored = { id: 'user:0123456789ab', name: 'restored', source: 'user', rootId: 'user', description: '',
      modelAvailable: true, userAvailable: true, dirPath: paths[0], linked: false,
      relativePath: 'restored', rootName: 'User',  } as const
    const refreshed: SkillSnapshot = { roots: [], skills: [restored] }
    vi.stubGlobal('gale', { plugins: { onChanged: () => () => {} }, skills: {
      get: vi.fn().mockResolvedValueOnce(initial).mockResolvedValue(refreshed),
      importDirectories: vi.fn().mockResolvedValue({ status: 'completed', names: ['restored'], failures: [
        { name: 'second', error: { code: 'failed', detail: 'Disk full' }, stagingPath: paths[1] }
      ] })
    } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: vi.fn(), settingsOpen: false, settingsTab: 'skills', t: i18n.t }))
    await waitFor(() => expect(result.current.skills).toBeDefined())
    await act(async () => expect(await result.current.importDirectories('user', '/skills')).toBe(restored.id))
    expect(result.current.skills?.skills).toEqual([restored])
    expect(notice.error).toHaveBeenCalledWith('Imported 1. Failed 1.', expect.objectContaining({
      description: `Imported: restored\nsecond — Disk full\nCheck this temporary copy: ${paths[1]}`, duration: Infinity
    }))
  })

  it('reports a list refresh failure separately from a committed import', async () => {
    vi.stubGlobal('gale', { plugins: { onChanged: () => () => {} }, skills: {
      get: vi.fn().mockResolvedValueOnce({ roots: [], skills: [] }).mockRejectedValue(new Error('Offline')),
      importDirectories: vi.fn().mockResolvedValue({ status: 'completed', names: ['saved'], failures: [] })
    } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: vi.fn(), settingsOpen: false, settingsTab: 'skills', t }))
    await waitFor(() => expect(result.current.skills).toBeDefined())
    await act(async () => expect(await result.current.importDirectories('user', '/skills')).toBeUndefined())
    expect(notice.success).toHaveBeenCalledWith('settings.skills_imported', expect.anything())
    expect(notice.error).toHaveBeenCalledWith('chat.failed_load_skill', expect.anything())
    expect(notice.error).not.toHaveBeenCalledWith('settings.failed_import_skill', expect.anything())
  })

  it('loads the surviving subagent draft after deletion reuses the selected index', async () => {
    const base = createSubagentDraft(undefined, t)
    const initial = { providers: [], mcpServers: [], subagents: [
      { ...base, index: 0, id: 'first', name: 'first', description: 'First description', builtIn: false },
      { ...base, index: 1, id: 'second', name: 'second', description: 'Second description', builtIn: false }
    ] } as unknown as AppConfigSnapshot
    const removed = { ...initial, subagents: [{ ...initial.subagents[1], index: 0 }] }
    let confirmation: ConfirmDialogRequest | undefined
    const saveSubagent = vi.fn(async (payload: SubagentConfigSave) => ({ ...removed.subagents[0], ...payload, index: 0 }))
    vi.stubGlobal('gale', { config: { deleteSubagent: vi.fn().mockResolvedValue(undefined), saveSubagent } })
    const { result } = renderHook(() => {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(initial)
      return useSubagentSettingsState({ config, setConfig, openConfirmDialog: (request) => { confirmation = request }, t })
    })
    await waitFor(() => expect(result.current.draft.name).toBe('first'))
    act(() => result.current.deleteSubagent())
    await act(async () => { await confirmation!.onConfirm() })
    expect(result.current.draft).toMatchObject({ name: 'second', description: 'Second description', index: 0 })
    await act(async () => result.current.updateDraft({ description: 'Updated second' }))
    expect(saveSubagent).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'second', description: 'Updated second', index: 0 }), removed.subagents[0], undefined)
  })

  it('uses the latest catalog for three MCP Add clicks while the first creation is pending', async () => {
    const first = deferred<void>()
    const empty = { mcpServers: [], providers: [], subagents: [] } as unknown as AppConfigSnapshot
    let saved = empty
    const saveMcpServer = vi.fn(async (payload: McpServerConfigSave) => {
      if (saveMcpServer.mock.calls.length === 1) await first.promise
      if (saved.mcpServers.some((server) => server.id === payload.id)) throw new Error('Duplicate ID')
      saved = { ...saved, mcpServers: [...saved.mcpServers, {
        url: '', command: '', workingDir: '', ...payload, index: saved.mcpServers.length, httpHeaders: payload.httpHeaders ?? {}
      }] }
      return saved.mcpServers.at(-1)!
    })
    vi.stubGlobal('gale', { config: { saveMcpServer }, mcp: { status: vi.fn().mockResolvedValue(undefined), onStatus: () => () => {} } })
    const { result } = renderHook(() => {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(empty)
      return useMcpSettingsState({ config, setConfig, openConfirmDialog: vi.fn(), t })
    })
    act(() => { void result.current.addMcpServer() })
    await waitFor(() => expect(saveMcpServer).toHaveBeenCalledOnce())
    act(() => { void result.current.addMcpServer(); void result.current.addMcpServer() })
    await act(async () => first.resolve())
    await waitFor(() => expect(saved.mcpServers).toHaveLength(3))
    expect(new Set(saved.mcpServers.map((server) => server.id)).size).toBe(3)
    expect(notice.error).not.toHaveBeenCalled()
  })

  it('uses the latest catalog for three subagent Add clicks while the first creation is pending', async () => {
    const first = deferred<void>()
    const empty = { mcpServers: [], providers: [], subagents: [] } as unknown as AppConfigSnapshot
    let saved = empty
    const saveSubagent = vi.fn(async (payload: SubagentConfigSave) => {
      if (saveSubagent.mock.calls.length === 1) await first.promise
      if (saved.subagents.some((agent) => agent.id === payload.id)) throw new Error('Duplicate name')
      saved = { ...saved, subagents: [...saved.subagents, { ...payload, index: saved.subagents.length, builtIn: false }] }
      return saved.subagents.find(agent => agent.id === payload.id)!
    })
    vi.stubGlobal('gale', { config: { saveSubagent, nextSubagentName: vi.fn(async () => nextAgentPackageName(saved.subagents.map(item => ({ name: item.id })), 'custom-agent')) } })
    const { result } = renderHook(() => {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(empty)
      return useSubagentSettingsState({ config, setConfig, openConfirmDialog: vi.fn(), t })
    })
    act(() => { void result.current.addSubagent({ id: 'user', path: '/agents' }) })
    await waitFor(() => expect(saveSubagent).toHaveBeenCalledOnce())
    act(() => { void result.current.addSubagent({ id: 'user', path: '/agents' }); void result.current.addSubagent({ id: 'user', path: '/agents' }) })
    await act(async () => first.resolve())
    await waitFor(() => expect(saved.subagents).toHaveLength(3))
    expect(new Set(saved.subagents.map((agent) => agent.id)).size).toBe(3)
    expect(notice.error).not.toHaveBeenCalled()
  })

  it('does not retry failed edits for skills from a removed directory', async () => {
    const root = { id: 'root', name: 'Root', removable: true } as SkillRootSummary
    const initial = { roots: [root], skills: [] } satisfies SkillSnapshot
    const removed = { roots: [], skills: [] } satisfies SkillSnapshot
    let confirmation: ConfirmDialogRequest | undefined
    const updateAvailability = vi.fn().mockRejectedValue(new Error('write failed'))
    let snapshot = initial
    vi.stubGlobal('gale', { plugins: { onChanged: vi.fn(() => () => {}) }, skills: {
      get: vi.fn(async () => snapshot), updateAvailability,
      removeDirectory: vi.fn(async () => { snapshot = removed })
    } })
    const { result } = renderHook(() => useSkillsSettingsState({
      openConfirmDialog: (request) => { confirmation = request }, settingsOpen: false, settingsTab: 'skills', t
    }))
    await waitFor(() => expect(result.current.skills).toBeDefined())
    await act(async () => result.current.updateAvailability('root:removed-skill', { modelAvailable: false }))
    const retry = vi.mocked(notice.error).mock.calls.at(-1)?.[1]?.action as unknown as { onClick: () => void }
    act(() => result.current.removeDirectory(root))
    await act(async () => { await confirmation!.onConfirm() })
    await act(async () => retry.onClick())
    expect(updateAvailability).toHaveBeenCalledOnce()
  })

  it.each([
    { type: 'stdio' as const, invalid: { argsText: '"unfinished' }, fixed: { argsText: '"corrected path"' },
      expected: { args: ['corrected path'] }, message: 'settings.mcp_arguments_invalid' },
    { type: 'http' as const, invalid: { headersText: 'X-Key=a\nx-key=b' }, fixed: { headersText: 'X-Key=a=b' },
      expected: { httpHeaders: { 'x-key': 'a=b' } }, message: 'settings.mcp_headers_invalid' }
  ])('keeps invalid $type connection fields as a failed draft and blocks startup after a pending save', async scenario => {
    const pending = deferred<void>()
    const server = { index: 0, id: 'server', name: 'Server', enabled: false, type: scenario.type,
      url: '', command: 'node', args: ['original'], httpHeaders: {}, env: {}, workingDir: '' }
    const initial = { mcpServers: [server], providers: [], subagents: [] } as unknown as AppConfigSnapshot
    const saveMcpServer = vi.fn(async (payload: McpServerConfigSave) => {
      if (saveMcpServer.mock.calls.length === 1) await pending.promise
      return { ...server, ...payload, index: 0, httpHeaders: payload.httpHeaders ?? {} }
    })
    vi.stubGlobal('gale', { config: { saveMcpServer }, mcp: { status: vi.fn().mockResolvedValue(undefined), onStatus: () => () => {} } })
    const { result } = renderHook(() => {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(initial)
      return useMcpSettingsState({ config, setConfig, openConfirmDialog: vi.fn(), t })
    })
    await waitFor(() => expect(result.current.mcpDraft.index).toBe(0))
    act(() => result.current.updateMcpDraft({ name: 'Pending' }))
    await waitFor(() => expect(saveMcpServer).toHaveBeenCalledOnce())
    act(() => result.current.updateMcpDraft(scenario.invalid))
    await act(async () => {
      pending.resolve()
      await expect(result.current.flushMcpDraft()).rejects.toThrow('settings.failed_save_mcp')
    })
    expect(saveMcpServer).toHaveBeenCalledOnce()
    expect(result.current.mcpDraft).toMatchObject(scenario.invalid)
    expect(notice.error).toHaveBeenLastCalledWith('settings.failed_save_mcp', expect.objectContaining({ description: scenario.message }))
    await act(async () => {
      result.current.updateMcpDraft(scenario.fixed)
      await expect(result.current.flushMcpDraft()).resolves.toBe('server')
    })
    expect(saveMcpServer).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Pending', ...scenario.expected }), expect.objectContaining({ id: 'server', name: 'Pending' }))
  })

  it('finishes all queued MCP edits before deleting the server', async () => {
    const first = deferred<void>()
    const order: string[] = []
    const server = { index: 0, id: 'server', name: 'Server', enabled: false, type: 'stdio' as const, url: '', command: 'node', args: [], httpHeaders: {}, env: {}, workingDir: '' }
    const survivor = { ...server, index: 1, id: 'survivor', name: 'Survivor' }
    const initial = { mcpServers: [server, survivor], providers: [], subagents: [] } as unknown as AppConfigSnapshot
    let saved = initial
    let confirmation: ConfirmDialogRequest | undefined
    const saveMcpServer = vi.fn(async (payload: McpServerConfigSave) => {
      if (saveMcpServer.mock.calls.length === 1) await first.promise
      order.push(payload.name)
      saved = { ...saved, mcpServers: [{ ...server, ...payload, index: 0, httpHeaders: payload.httpHeaders ?? {} }] }
      return saved.mcpServers[0]
    })
    const deleteMcpServer = vi.fn(async () => { order.push('delete') })
    vi.stubGlobal('gale', { config: { saveMcpServer, deleteMcpServer }, mcp: { status: vi.fn().mockResolvedValue(undefined), onStatus: () => () => {} } })
    const { result } = renderHook(() => {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(initial)
      return useMcpSettingsState({ config, setConfig, openConfirmDialog: (request) => { confirmation = request }, t })
    })
    await waitFor(() => expect(result.current.mcpDraft.index).toBe(0))
    act(() => result.current.updateMcpDraft({ name: 'First' }))
    await waitFor(() => expect(saveMcpServer).toHaveBeenCalledOnce())
    act(() => result.current.updateMcpDraft({ name: 'Second' }))
    act(() => { void result.current.deleteEditingMcpServer() })
    let deletion!: Promise<unknown>
    act(() => { deletion = Promise.resolve(confirmation!.onConfirm()) })
    expect(deleteMcpServer).not.toHaveBeenCalled()
    await act(async () => { first.resolve(); await deletion })
    expect(order).toEqual(['First', 'Second', 'delete'])
    expect(result.current.mcpDraft).toMatchObject({ index: 0, id: 'survivor', name: 'Survivor' })
    await act(async () => result.current.updateMcpDraft({ name: 'Updated survivor' }))
    expect(saveMcpServer).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'survivor', name: 'Updated survivor' }), expect.objectContaining({ id: 'survivor' }))
  })

  it('does not replace an edited env draft with a late read or a reload after failure', async () => {
    const load = deferred<EnvFileSnapshot>()
    const write = deferred<EnvFileSnapshot>()
    const saved = { path: 'test.env', content: 'NEW=1' } as EnvFileSnapshot
    const saveEnvFile = vi.fn().mockReturnValueOnce(write.promise).mockResolvedValue(saved)
    vi.stubGlobal('gale', { app: { readEnvFile: vi.fn().mockReturnValueOnce(load.promise).mockResolvedValue({ ...saved, content: 'OLD=1' }), saveEnvFile } })
    const { result, rerender } = renderHook(({ open }) => useEnvSettingsState({ settingsOpen: open, settingsTab: 'environment', t }), { initialProps: { open: true } })
    act(() => result.current.updateEnvDraft('NEW=1'))
    await waitFor(() => expect(saveEnvFile).toHaveBeenCalledOnce())
    await act(async () => load.resolve({ ...saved, content: 'OLD=1' }))
    expect(result.current.envDraft).toBe('NEW=1')
    await act(async () => write.reject(new Error('disk unavailable')))
    rerender({ open: false })
    rerender({ open: true })
    await act(async () => {})
    expect(result.current.envDraft).toBe('NEW=1')
    const action = vi.mocked(notice.error).mock.calls.at(-1)?.[1]?.action as unknown as { onClick: () => void }
    await act(async () => action.onClick())
    expect(saveEnvFile).toHaveBeenLastCalledWith('NEW=1')
    expect(result.current.envDraft).toBe('NEW=1')
  })

  it.each(['manual', 'plugin'] as const)('waits for a successful usage save before a %s Skill refresh', async trigger => {
    const skill: SkillSummary = { id: 'shared:guide', rootId: 'shared', source: 'external', name: 'guide', description: '',
      dirPath: '/first/guide', linked: false, relativePath: 'guide', rootName: 'Shared', modelAvailable: true, userAvailable: true }
    const original: SkillSnapshot = { roots: [{ ...userSkillRoot, id: 'shared', kind: 'external', path: '/first', resolvedPath: '/first' }], skills: [skill] }
    const acknowledged = { ...original, skills: [{ ...skill, modelAvailable: false }] }
    const latest: SkillSnapshot = { roots: [{ ...original.roots[0], path: '/second', resolvedPath: '/second' }],
      skills: [{ ...acknowledged.skills[0], dirPath: '/second/guide' }] }
    const save = deferred<{ modelAvailable: boolean; userAvailable: boolean }>()
    const get = vi.fn().mockResolvedValueOnce(original).mockResolvedValue(latest)
    const updateAvailability = vi.fn().mockReturnValue(save.promise)
    let pluginChanged!: () => void
    vi.stubGlobal('gale', { plugins: { onChanged: (notify: () => void) => { pluginChanged = notify; return () => {} } }, skills: { get, updateAvailability } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: vi.fn(), settingsOpen: false, settingsTab: 'skills', t }))
    await waitFor(() => expect(result.current.skills).toEqual(original))
    act(() => { void result.current.updateAvailability(skill.id, { modelAvailable: false }) })
    await waitFor(() => expect(updateAvailability).toHaveBeenCalledOnce())
    await act(async () => { if (trigger === 'plugin') pluginChanged(); else void result.current.refreshSkills() })
    expect(get).toHaveBeenCalledOnce()
    await act(async () => save.resolve({ modelAvailable: false, userAvailable: true }))
    await waitFor(() => expect(result.current.skills).toEqual(latest))
    expect(get).toHaveBeenCalledTimes(3)
    expect(notice.error).not.toHaveBeenCalled()
  })

  it('refreshes after a failed Skill usage save without dropping its draft or Retry action', async () => {
    const skill: SkillSummary = { id: 'user:guide', rootId: 'user', source: 'user', name: 'guide', description: '',
      dirPath: '/skills/guide', linked: false, relativePath: 'guide', rootName: 'User', modelAvailable: true, userAvailable: true }
    const original: SkillSnapshot = { roots: [userSkillRoot], skills: [skill] }
    const latest = { ...original, skills: [{ ...skill, description: 'Updated on disk' }] }
    const save = deferred<{ modelAvailable: boolean; userAvailable: boolean }>()
    const get = vi.fn().mockResolvedValueOnce(original).mockResolvedValue(latest)
    const updateAvailability = vi.fn().mockReturnValueOnce(save.promise)
      .mockImplementation(async () => {
        get.mockResolvedValue({ ...latest, skills: [{ ...latest.skills[0], modelAvailable: false }] })
        return { modelAvailable: false, userAvailable: true }
      })
    vi.stubGlobal('gale', { plugins: { onChanged: () => () => {} }, skills: { get, updateAvailability } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: vi.fn(), settingsOpen: false, settingsTab: 'skills', t }))
    await waitFor(() => expect(result.current.skills).toEqual(original))
    act(() => { void result.current.updateAvailability(skill.id, { modelAvailable: false }) })
    await waitFor(() => expect(updateAvailability).toHaveBeenCalledOnce())
    await act(async () => { void result.current.refreshSkills() })
    expect(get).toHaveBeenCalledOnce()
    await act(async () => save.reject(new Error('Usage write failed')))
    await waitFor(() => expect(result.current.skills?.skills[0]).toMatchObject({ description: 'Updated on disk', modelAvailable: false }))
    expect(get).toHaveBeenCalledTimes(3)
    expect(notice.error).toHaveBeenCalledWith('settings.failed_save_skill', expect.objectContaining({ id: 'settings-skill-status' }))
    expect(notice.dismiss).not.toHaveBeenCalledWith('settings-skill-status')
    const retry = vi.mocked(notice.error).mock.calls.at(-1)?.[1]?.action as unknown as { onClick: () => void }
    await act(async () => retry.onClick())
    expect(updateAvailability).toHaveBeenLastCalledWith(undefined, skill.id, { modelAvailable: false })
    expect(result.current.skills?.skills[0]).toMatchObject({ description: 'Updated on disk', modelAvailable: false })
    expect(notice.dismiss).toHaveBeenCalledWith('settings-skill-status')
  })

  it('shows skill toggles immediately and ignores a stale refresh after a save', async () => {
    const snapshot = { roots: [], skills: [
      { id: 'skill', modelAvailable: true, userAvailable: true,
        rootId: 'root', name: 'skill', description: '', dirPath: '', linked: false,
        relativePath: 'skill', source: 'user', rootName: 'root',  }
    ] } satisfies SkillSnapshot
    const first = deferred<SkillSnapshot>()
    const reload = deferred<SkillSnapshot>()
    let persisted = structuredClone(snapshot)
    const updateAvailability = vi.fn(async (_project, id, patch) => {
      if (updateAvailability.mock.calls.length === 1) await first.promise
      persisted = { ...persisted, skills: persisted.skills.map((skill) => skill.id === id ? { ...skill, ...patch } : skill) }
      const saved = persisted.skills.find(skill => skill.id === id)!
      return { modelAvailable: saved.modelAvailable, userAvailable: saved.userAvailable }
    })
    const get = vi.fn().mockResolvedValueOnce(snapshot).mockReturnValueOnce(reload.promise).mockImplementation(async () => persisted)
    vi.stubGlobal('gale', { plugins: { onChanged: vi.fn(() => () => {}) }, skills: { get, updateAvailability } })
    const { result } = renderHook(() => useSkillsSettingsState({ openConfirmDialog: vi.fn(), settingsOpen: false, settingsTab: 'skills', t }))
    await waitFor(() => expect(result.current.skills).toBeDefined())
    await act(async () => { void result.current.refreshSkills() })
    expect(get).toHaveBeenCalledTimes(2)
    act(() => { void result.current.updateAvailability('skill', { modelAvailable: false }) })
    await waitFor(() => expect(updateAvailability).toHaveBeenCalledOnce())
    act(() => { void result.current.updateAvailability('skill', { userAvailable: false }) })
    expect(result.current.skills?.skills[0]).toMatchObject({ modelAvailable: false, userAvailable: false })
    await waitFor(() => expect(updateAvailability).toHaveBeenCalledTimes(1))
    await act(async () => first.resolve(snapshot))
    await waitFor(() => expect(updateAvailability).toHaveBeenCalledTimes(2))
    await act(async () => reload.resolve(snapshot))
    expect(result.current.skills?.skills[0]).toMatchObject({ modelAvailable: false, userAvailable: false })
    expect(persisted.skills[0]).toMatchObject({ modelAvailable: false, userAvailable: false })
  })

  it('keeps edits during MCP creation attached to the one created server', async () => {
    const first = deferred<void>()
    const empty = { mcpServers: [], providers: [], subagents: [] } as unknown as AppConfigSnapshot
    let saved = empty
    const saveMcpServer = vi.fn(async (payload: McpServerConfigSave, expected: import('@shared/types').McpServerConfigDetail | null) => {
      if (saveMcpServer.mock.calls.length === 1) await first.promise
      const index = expected ? saved.mcpServers.findIndex(server => server.id === expected.id) : saved.mcpServers.length
      const server = { url: '', command: '', workingDir: '', ...payload, index, httpHeaders: payload.httpHeaders ?? {} }
      saved = { ...saved, mcpServers: [...saved.mcpServers.filter((item) => item.index !== index), server] }
      return server
    })
    vi.stubGlobal('gale', { config: { saveMcpServer }, mcp: { status: vi.fn().mockResolvedValue(undefined), onStatus: () => () => {} } })
    const { result } = renderHook(() => {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(empty)
      return useMcpSettingsState({ config, setConfig, openConfirmDialog: vi.fn(), t })
    })
    act(() => { void result.current.addMcpServer() })
    await waitFor(() => expect(saveMcpServer).toHaveBeenCalledOnce())
    act(() => result.current.updateMcpDraft({ name: 'Edited while creating' }))
    await act(async () => first.resolve())
    await waitFor(() => expect(saveMcpServer).toHaveBeenCalledTimes(2))
    expect(saveMcpServer.mock.calls[1][1]).toMatchObject({ index: 0, id: saved.mcpServers[0].id })
    expect(saved.mcpServers).toHaveLength(1)
    expect(result.current.mcpDraft).toMatchObject({ index: 0, name: 'Edited while creating' })
  })

  it.each([false, true])('keeps the selected subagent draft when configuration refreshes during an ID save (reordered %s)', async reordered => {
    const pending = deferred<void>()
    const base = createSubagentDraft(undefined, t)
    const initial = { providers: [], mcpServers: [], subagents: [
      { ...base, id: 'first', name: 'First', index: 0 },
      { ...base, id: 'second', name: 'Second', index: 1 }
    ] } as unknown as AppConfigSnapshot
    const saveSubagent = vi.fn(async (payload: SubagentConfigSave) => {
      await pending.promise
      return { ...initial.subagents[1], ...payload, index: 1 }
    })
    vi.stubGlobal('gale', { config: { saveSubagent } })
    let refresh!: () => void
    const { result } = renderHook(() => {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(initial)
      refresh = () => setConfig({ ...initial, subagents: reordered ? [...initial.subagents].reverse().map((agent, index) => ({ ...agent, index })) : initial.subagents })
      return useSubagentSettingsState({ config, setConfig, openConfirmDialog: vi.fn(), t })
    })
    await act(async () => result.current.editSubagent(1))
    act(() => { void result.current.updateDraft({ id: 'renamed' }) })
    await waitFor(() => expect(saveSubagent).toHaveBeenCalledOnce())
    act(() => refresh())
    expect(result.current.draft).toMatchObject({ id: 'renamed', name: 'Second' })
    await act(async () => pending.resolve())
    expect(result.current.draft).toMatchObject({ id: 'renamed', originalId: 'renamed', name: 'Second' })
    expect(result.current.editingIndex).toBe(reordered ? 0 : 1)
  })

  it('keeps the original subagent selected when a refreshed entry occupies its pending ID', async () => {
    const pending = deferred<void>()
    const base = createSubagentDraft(undefined, t)
    const initial = { providers: [], mcpServers: [], subagents: [
      { ...base, id: 'first', name: 'First', index: 0 },
      { ...base, id: 'second', name: 'Second', index: 1 }
    ] } as unknown as AppConfigSnapshot
    const saveSubagent = vi.fn(async () => {
      await pending.promise
      throw new Error('Agent ID is already occupied')
    })
    vi.stubGlobal('gale', { config: { saveSubagent } })
    let refresh!: () => void
    const { result } = renderHook(() => {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(initial)
      refresh = () => setConfig({ ...initial, subagents: [{ ...initial.subagents[0], id: 'renamed' }, initial.subagents[1]] })
      return useSubagentSettingsState({ config, setConfig, openConfirmDialog: vi.fn(), t })
    })
    await act(async () => result.current.editSubagent(1))
    act(() => { void result.current.updateDraft({ id: 'renamed' }) })
    await waitFor(() => expect(saveSubagent).toHaveBeenCalledOnce())
    act(() => refresh())
    expect(result.current.draft).toMatchObject({ id: 'renamed', originalId: 'second', name: 'Second', index: 1 })
    expect(result.current.editingIndex).toBe(1)
    await act(async () => pending.resolve())
    expect(result.current.draft).toMatchObject({ id: 'renamed', originalId: 'second', name: 'Second', index: 1 })
    expect(result.current.editingIndex).toBe(1)
  })

  it('can rename a subagent back to its original ID and continue editing', async () => {
    const initial = { mcpServers: [], providers: [], subagents: [{
      ...createSubagentDraft(undefined, t), id: 'original', name: 'Display name', index: 0
    }] } as unknown as AppConfigSnapshot
    let saved = initial
    const saveSubagent = vi.fn(async (payload: SubagentConfigSave) => {
      if (payload.originalId !== saved.subagents[0].id) throw new Error('Agent package is unavailable')
      saved = { ...saved, subagents: [{ ...saved.subagents[0], ...payload, index: 0 }] }
      return saved.subagents[0]
    })
    vi.stubGlobal('gale', { config: { saveSubagent } })
    const { result } = renderHook(() => {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(initial)
      return useSubagentSettingsState({ config, setConfig, openConfirmDialog: vi.fn(), t })
    })
    await act(async () => result.current.updateDraft({ id: 'renamed' }))
    await act(async () => result.current.updateDraft({ id: 'original' }))
    await act(async () => result.current.updateDraft({ description: 'Still editable' }))
    expect(saved.subagents[0]).toMatchObject({ id: 'original', name: 'Display name', description: 'Still editable' })
    expect(notice.error).not.toHaveBeenCalled()
  })

  it('selects the created subagent by ID when another source sorts after it', async () => {
    const other = { ...createSubagentDraft(undefined, t), id: 'other', name: 'Other source agent', index: 0 }
    const initial = { mcpServers: [], providers: [], subagents: [other] } as unknown as AppConfigSnapshot
    const saveSubagent = vi.fn(async (payload: SubagentConfigSave) => ({ ...payload, index: 0, builtIn: false }))
    vi.stubGlobal('gale', { config: { saveSubagent, nextSubagentName: vi.fn(async () => 'custom-agent-1') } })
    const { result } = renderHook(() => {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(initial)
      return useSubagentSettingsState({ config, setConfig, openConfirmDialog: vi.fn(), t })
    })
    await act(async () => result.current.addSubagent({ id: 'user', path: '/agents' }))
    expect(result.current.draft).toMatchObject({ id: 'custom-agent-1', originalId: 'custom-agent-1', index: 0 })
    await act(async () => result.current.updateDraft({ description: 'Edit the new agent' }))
    await waitFor(() => expect(saveSubagent).toHaveBeenCalledTimes(2))
    expect(saveSubagent.mock.calls[1][0]).toMatchObject({ id: 'custom-agent-1', originalId: 'custom-agent-1' })
  })

  it('does not attach a failed new subagent draft to an independently created entry with the same ID', async () => {
    const pending = deferred<void>()
    const initial = { mcpServers: [], providers: [], subagents: [] } as unknown as AppConfigSnapshot
    let saved = initial
    const saveSubagent = vi.fn(async (payload: SubagentConfigSave) => {
      if (saveSubagent.mock.calls.length === 1) {
        await pending.promise
        throw new Error('Agent ID is already occupied')
      }
      saved = { ...saved, subagents: saved.subagents.map(agent => agent.index === payload.index ? { ...agent, ...payload } : agent) }
      return saved.subagents.find(agent => agent.id === payload.id)!
    })
    vi.stubGlobal('gale', { config: { saveSubagent, nextSubagentName: vi.fn(async () => 'new-agent') } })
    let refresh!: () => void
    const { result } = renderHook(() => {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(initial)
      refresh = () => {
        saved = { ...initial, subagents: [{ ...createSubagentDraft(undefined, t), id: 'new-agent', name: 'Other entry', description: 'Other purpose', index: 0 }] }
        setConfig(saved)
      }
      return useSubagentSettingsState({ config, setConfig, openConfirmDialog: vi.fn(), t })
    })
    let creating!: Promise<void>
    act(() => { creating = result.current.addSubagent({ id: 'user', path: '/agents' }) })
    await waitFor(() => expect(saveSubagent).toHaveBeenCalledOnce())
    act(() => refresh())
    await act(async () => { pending.resolve(); await creating })
    await act(async () => result.current.updateDraft({ description: 'My unsaved purpose' }))
    expect(saveSubagent).toHaveBeenCalledOnce()
    expect(saved.subagents[0]).toMatchObject({ name: 'Other entry', description: 'Other purpose' })
    expect(result.current.draft.index).toBeUndefined()
    expect(result.current.draft.originalId).toBeUndefined()
  })

  it('keeps edits during subagent creation attached to the one created subagent', async () => {
    const first = deferred<void>()
    const empty = { mcpServers: [], providers: [], subagents: [] } as unknown as AppConfigSnapshot
    let saved = empty
    const saveSubagent = vi.fn(async (payload: SubagentConfigSave) => {
      if (saveSubagent.mock.calls.length === 1) await first.promise
      const index = payload.index ?? saved.subagents.length
      saved = { ...saved, subagents: [...saved.subagents.filter((item) => item.index !== index), { ...payload, index, builtIn: false }] }
      return saved.subagents.find(agent => agent.id === payload.id)!
    })
    vi.stubGlobal('gale', { config: { saveSubagent, nextSubagentName: vi.fn(async () => nextAgentPackageName(saved.subagents, 'custom-agent')) } })
    const { result } = renderHook(() => {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(empty)
      return useSubagentSettingsState({ config, setConfig, openConfirmDialog: vi.fn(), t })
    })
    act(() => { void result.current.addSubagent({ id: 'user', path: '/agents' }) })
    await waitFor(() => expect(saveSubagent).toHaveBeenCalledOnce())
    act(() => { void result.current.updateDraft({ description: 'Edited while creating' }) })
    await act(async () => first.resolve())
    await waitFor(() => expect(saveSubagent).toHaveBeenCalledTimes(2))
    expect(saveSubagent.mock.calls[1][0].index).toBe(0)
    expect(saved.subagents).toHaveLength(1)
    expect(result.current.draft).toMatchObject({ index: 0, description: 'Edited while creating' })
  })
})
