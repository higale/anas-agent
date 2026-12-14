import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useLayoutEffect, useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TFunction } from 'i18next'
import type { GaleApi, SkillSnapshot } from '@shared/types'
import { SkillsSettings } from './SkillsSettings'
import { useSkillsSettingsState } from './useSkillsSettingsState'
import { notice } from '../notice'

vi.mock('../notice', () => ({ notice: { error: vi.fn(), info: vi.fn(), success: vi.fn(), dismiss: vi.fn() } }))
vi.mock('../CodeFileEditor', () => ({ CodeFileEditor: ({ content, onChange }: { content: string; onChange?(value: string): void }) => onChange
  ? <textarea aria-label="Code" defaultValue={content} onChange={event => onChange(event.target.value)} /> : <pre>{content}</pre> }))
const translate = ((key: string) => key) as TFunction

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { count?: number; name?: string; length?: number }) => {
      const value = values?.count ?? values?.name ?? values?.length
      return value === undefined ? key : `${key}:${value}`
    }
  })
}))

const listFiles = vi.fn()
const readFile = vi.fn()
const updateAvailability = vi.fn()
const showItemInFolder = vi.fn()

beforeEach(() => {
  listFiles.mockReset()
  readFile.mockReset()
  updateAvailability.mockReset()
  listFiles.mockResolvedValue([{
    name: 'SKILL.md',
    path: '/skills/system/config/SKILL.md',
    relativePath: 'SKILL.md',
    kind: 'text',
    size: 10
  }])
  Object.defineProperty(window, 'gale', {
    configurable: true,
    value: { skills: { listFiles, readFile }, files: { showItemInFolder } } as unknown as GaleApi
  })
})

const snapshot: SkillSnapshot = {

  roots: [
    { id: 'system', kind: 'system', name: 'System',  path: '/skills/system', removable: false, available: true },
    { id: 'user', kind: 'user', name: 'User',  path: '/skills/user', removable: false, available: true }
  ],
  skills: [{
    id: 'system:config',
    rootId: 'system',
    name: 'config',
    description: 'Configure the application.',

    enabled: true,
    dirPath: '/skills/system/config',
    linked: false,
    relativePath: 'config',
    source: 'system',
    rootName: 'System',

    shortcut: '/config'
  }]
}

function renderSkills(skills = snapshot, onMoveDirectory = vi.fn(), onRemoveDirectory = vi.fn(), onDeleteSkill = vi.fn()): void {
  render(
    <SkillsSettings onSaveFile={vi.fn()} onDeleteSkill={onDeleteSkill} actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()}
      sectionClass="settings-section"
      skills={skills}
      composerSkills={skills}
      onMoveDirectory={onMoveDirectory}
      onRefresh={vi.fn()}
      onRemoveDirectory={onRemoveDirectory}
      onUpdateDirectory={vi.fn()}
      onUpdateAvailability={updateAvailability}
    />
  )
}

async function openGroup(button: HTMLElement): Promise<void> {
  await userEvent.click(button)
  const row = button.closest('.settings-skill-tree-root') as HTMLElement
  const toggle = within(row).queryByRole('button', { expanded: false })
  if (toggle) await userEvent.click(toggle)
}

it('resets detail scrolling between skills but keeps it when reselecting the same skill', async () => {
  renderSkills({ ...snapshot, skills: [...snapshot.skills, { ...snapshot.skills[0], id: 'system:review', name: 'review', relativePath: 'review' }] })
  const tree = within(document.querySelector('.ui-list-pane')!)
  await openGroup(tree.getByRole('button', { name: /^settings.skill_group_system/ }))
  await userEvent.click(tree.getByRole('button', { name: 'config', pressed: false }))
  const editor = document.querySelector<HTMLElement>('.ui-editor')!
  fireEvent.scroll(editor, { target: { scrollTop: 300 } })
  await userEvent.click(tree.getByRole('button', { name: 'review', pressed: false }))
  expect(editor.scrollTop).toBe(0)
  fireEvent.scroll(editor, { target: { scrollTop: 180 } })
  await userEvent.click(tree.getByRole('button', { name: 'review', pressed: true }))
  expect(editor.scrollTop).toBe(180)
})

describe('Skills settings tree', () => {
  it('marks the source and all-skills rows while the failed skill remains collapsed', () => {
    renderSkills({ ...snapshot, skills: [{ ...snapshot.skills[0], loadError: { code: 'missing_description' } }] })
    const tree = within(document.querySelector('.ui-list-pane')!)
    expect(tree.getByRole('button', { name: /^settings.skill_group_all/ })).toHaveTextContent('settings.error')
    expect(tree.getByRole('button', { name: /^settings.skill_group_system/ })).toHaveTextContent('settings.error')
    expect(tree.getByRole('button', { name: /^settings.skill_group_user/ })).not.toHaveTextContent('settings.error')
  })

  it.each([false, true])('clears the previous file edit target while another file loads (failed: %s)', async failed => {
    const skill = { ...snapshot.skills[0], id: 'user:guide', rootId: 'user', name: 'guide', source: 'user' as const }
    const first = { skillId: skill.id, rootPath: '/skills/user', name: 'one.txt', relativePath: 'one.txt', path: '/skills/user/guide/one.txt',
      resolvedPath: '/skills/user/guide/one.txt', kind: 'text' as const, size: 8, content: 'Old file', revision: 'first', editable: true }
    const second = { ...first, name: 'two.txt', relativePath: 'two.txt', path: '/skills/user/guide/two.txt',
      resolvedPath: '/skills/user/guide/two.txt', content: 'New file', revision: 'second' }
    let finish!: (value: typeof second) => void, fail!: (error: Error) => void
    listFiles.mockResolvedValue([first, second])
    readFile.mockResolvedValueOnce(first).mockImplementationOnce(() => new Promise((resolve, reject) => { finish = resolve; fail = reject }))
    const onSaveFile = vi.fn().mockResolvedValue(second)
    render(<SkillsSettings actionsTarget={null} sectionClass="settings" skills={{ ...snapshot, skills: [skill] }}
      onSaveFile={onSaveFile} onRefresh={vi.fn()} onAddDirectory={vi.fn()} onImport={vi.fn()} onDeleteSkill={vi.fn()}
      onMoveDirectory={vi.fn()} onRemoveDirectory={vi.fn()} onUpdateDirectory={vi.fn()} onUpdateAvailability={vi.fn()} />)
    const sidebar = within(document.querySelector('.ui-list-pane')!)
    await openGroup(sidebar.getByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(sidebar.getByRole('button', { name: 'settings.skill_expand:guide' }))
    await userEvent.click(await sidebar.findByRole('button', { name: 'one.txt' }))
    expect(await screen.findByText('Old file')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'common.edit' })).toBeEnabled()
    await userEvent.click(sidebar.getByRole('button', { name: 'two.txt' }))
    expect(sidebar.getByRole('button', { name: 'two.txt' })).toHaveAttribute('aria-current', 'true')
    expect(screen.queryByText('Old file')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'common.edit' })).not.toBeInTheDocument()
    await act(async () => { if (failed) fail(new Error('File unavailable')); else finish(second) })
    expect(screen.queryByText('Old file')).not.toBeInTheDocument()
    if (failed) {
      expect(screen.queryByRole('button', { name: 'common.edit' })).not.toBeInTheDocument()
      expect(notice.error).toHaveBeenCalledWith('settings.failed_read_skill_file', { id: 'settings-skill-file-status' })
      expect(onSaveFile).not.toHaveBeenCalled()
    } else {
      expect(screen.getByText('New file')).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
      const code = screen.getByRole('textbox', { name: 'Code' })
      expect(code).toHaveValue('New file')
      fireEvent.change(code, { target: { value: 'Changed new file' } })
      await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
      expect(onSaveFile).toHaveBeenCalledExactlyOnceWith(second, { content: 'Changed new file', revision: 'second', resolvedPath: second.resolvedPath })
    }
  })

  it('does not report a pending preview failure after leaving the Skill page', async () => {
    let fail!: (reason: Error) => void
    readFile.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    const props = { actionsTarget: null, sectionClass: 'settings', onRefresh: vi.fn(), onSaveFile: vi.fn(),
      onAddDirectory: vi.fn(), onImport: vi.fn(), onDeleteSkill: vi.fn(), onMoveDirectory: vi.fn(), onRemoveDirectory: vi.fn(),
      onUpdateDirectory: vi.fn(), onUpdateAvailability: vi.fn() }
    const view = render(<SkillsSettings {...props} skills={snapshot} />)
    await openGroup(screen.getByRole('button', { name: /^settings.skill_group_system/ }))
    await userEvent.click(screen.getByRole('button', { name: 'settings.skill_expand:config' }))
    await userEvent.click(await screen.findByRole('button', { name: 'SKILL.md' }))
    await waitFor(() => expect(readFile).toHaveBeenCalledOnce())
    view.unmount()
    await act(async () => fail(new Error('Obsolete preview failed')))
    expect(notice.error).not.toHaveBeenCalled()
  })
  it.each(['refresh', 'catalog'] as const)('ignores late file listings invalidated by %s', async invalidation => {
    let finish!: (files: { name: string; path: string; relativePath: string; kind: string; size: number }[]) => void
    listFiles.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const props = { actionsTarget: null, sectionClass: 'settings', onRefresh: vi.fn(), onSaveFile: vi.fn(),
      onAddDirectory: vi.fn(), onImport: vi.fn(), onDeleteSkill: vi.fn(), onMoveDirectory: vi.fn(), onRemoveDirectory: vi.fn(),
      onUpdateDirectory: vi.fn(), onUpdateAvailability: vi.fn() }
    const view = render(<SkillsSettings {...props} skills={snapshot} />)
    await openGroup(screen.getByRole('button', { name: /^settings.skill_group_system/ }))
    await userEvent.click(screen.getByRole('button', { name: 'settings.skill_expand:config' }))
    await waitFor(() => expect(listFiles).toHaveBeenCalledOnce())
    if (invalidation === 'refresh') {
      await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
      await waitFor(() => expect(screen.getByRole('button', { name: 'common.refresh' })).toBeEnabled())
    } else view.rerender(<SkillsSettings {...props} skills={{ ...snapshot, skills: snapshot.skills.map(skill => ({ ...skill, dirPath: '/replacement/config' })) }} />)
    await act(async () => finish([{ name: 'OLD.md', path: '/skills/system/config/OLD.md', relativePath: 'OLD.md', kind: 'text', size: 1 }]))
    expect(screen.queryByRole('button', { name: 'OLD.md' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'settings.skill_expand:config' })).toHaveAttribute('aria-expanded', 'false')
    listFiles.mockResolvedValueOnce([{ name: 'CURRENT.md', path: '/replacement/config/CURRENT.md', relativePath: 'CURRENT.md', kind: 'text', size: 1 }])
    await userEvent.click(screen.getByRole('button', { name: 'settings.skill_expand:config' }))
    expect(await screen.findByRole('button', { name: 'CURRENT.md' })).toBeInTheDocument()
  })

  it.each(['refresh', 'catalog', 'unmount'] as const)('does not report an obsolete file-list failure after %s', async invalidation => {
    let fail!: (reason: Error) => void
    listFiles.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    const props = { actionsTarget: null, sectionClass: 'settings', onRefresh: vi.fn(), onSaveFile: vi.fn(),
      onAddDirectory: vi.fn(), onImport: vi.fn(), onDeleteSkill: vi.fn(), onMoveDirectory: vi.fn(), onRemoveDirectory: vi.fn(),
      onUpdateDirectory: vi.fn(), onUpdateAvailability: vi.fn() }
    const view = render(<SkillsSettings {...props} skills={snapshot} />)
    await openGroup(screen.getByRole('button', { name: /^settings.skill_group_system/ }))
    await userEvent.click(screen.getByRole('button', { name: 'settings.skill_expand:config' }))
    await waitFor(() => expect(listFiles).toHaveBeenCalledOnce())
    if (invalidation === 'refresh') {
      await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
      await waitFor(() => expect(screen.getByRole('button', { name: 'common.refresh' })).toBeEnabled())
    } else if (invalidation === 'catalog') view.rerender(<SkillsSettings {...props} skills={{ ...snapshot, skills: snapshot.skills.map(skill => ({ ...skill, dirPath: '/replacement/config' })) }} />)
    else view.unmount()
    await act(async () => fail(new Error('Obsolete listing failed')))
    expect(notice.error).not.toHaveBeenCalled()
  })

  it.each(['replaced', 'removed', 'unrelated'] as const)('preserves an open file draft when a catalog notification reports %s Skills', async change => {
    const skill = { ...snapshot.skills[0], id: 'user:guide', rootId: 'user', name: 'guide', source: 'user' as const }
    const file = { skillId: skill.id, name: 'SKILL.md', relativePath: 'SKILL.md', path: '/guide/SKILL.md', resolvedPath: '/guide/SKILL.md',
      kind: 'text', size: 5, content: 'Guide', revision: 'before', editable: true }
    listFiles.mockResolvedValue([file]); readFile.mockResolvedValue(file)
    const props = { actionsTarget: null, sectionClass: 'settings', onRefresh: vi.fn(),
      onSaveFile: vi.fn().mockRejectedValue(new Error('The original file has changed')), onAddDirectory: vi.fn(), onImport: vi.fn(), onDeleteSkill: vi.fn(),
      onMoveDirectory: vi.fn(), onRemoveDirectory: vi.fn(), onUpdateDirectory: vi.fn(), onUpdateAvailability: vi.fn() }
    const view = render(<SkillsSettings {...props} skills={{ ...snapshot, skills: [skill] }} />)
    const sidebar = within(view.container.querySelector('.ui-list-pane')!)
    await openGroup(sidebar.getByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(sidebar.getByRole('button', { name: 'settings.skill_expand:guide' }))
    await userEvent.click(await sidebar.findByRole('button', { name: 'SKILL.md' }))
    await userEvent.click(await screen.findByRole('button', { name: 'common.edit' }))
    const code = screen.getByRole('textbox', { name: 'Code' })
    fireEvent.change(code, { target: { value: 'Unsaved Skill' } })
    const skills = change === 'removed' ? [] : change === 'replaced' ? [{ ...skill, dirPath: '/replacement' }]
      : [skill, { ...skill, id: 'user:other', name: 'other', dirPath: '/other' }]
    view.rerender(<SkillsSettings {...props} skills={{ ...snapshot, skills }} />)
    expect(code).toBeInTheDocument()
    expect(code).toHaveValue('Unsaved Skill')
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    await screen.findByRole('alert')
    expect(props.onSaveFile).toHaveBeenCalledExactlyOnceWith(file, { content: 'Unsaved Skill', revision: 'before', resolvedPath: file.resolvedPath })
    expect(code).toHaveValue('Unsaved Skill')
    await userEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.cancel' }))
    expect(code).toHaveValue('Unsaved Skill')
  })
  it.each([false, true])('prevents opening a file draft during refresh and releases controls afterwards (failed: %s)', async failed => {
    const skill = { ...snapshot.skills[0], id: 'user:guide', rootId: 'user', name: 'guide', source: 'user' as const }
    const file = { skillId: skill.id, name: 'SKILL.md', relativePath: 'SKILL.md', path: '/guide/SKILL.md', resolvedPath: '/guide/SKILL.md',
      kind: 'text', size: 5, content: 'Guide', revision: 'before', editable: true }
    listFiles.mockResolvedValue([file]); readFile.mockResolvedValue(file)
    let finish!: () => void, fail!: (error: Error) => void
    const onRefresh = vi.fn(() => new Promise<void>((resolve, reject) => { finish = resolve; fail = reject }))
    const view = render(<SkillsSettings actionsTarget={null} sectionClass="settings" skills={{ ...snapshot, skills: [skill] }}
      onRefresh={onRefresh} onSaveFile={vi.fn()} onAddDirectory={vi.fn()} onImport={vi.fn()} onDeleteSkill={vi.fn()}
      onMoveDirectory={vi.fn()} onRemoveDirectory={vi.fn()} onUpdateDirectory={vi.fn()} onUpdateAvailability={vi.fn()} />)
    const sidebar = within(view.container.querySelector('.ui-list-pane')!)
    await openGroup(sidebar.getByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(sidebar.getByRole('button', { name: /^guide/ }))
    const refresh = sidebar.getByRole('button', { name: 'common.refresh' })
    await userEvent.click(refresh)
    expect(refresh).toBeDisabled()
    expect(view.container.querySelector('.settings-skill-tree')).toHaveAttribute('inert')
    expect(view.container.querySelector('.ui-editor')).toHaveAttribute('inert')
    await userEvent.click(refresh)
    expect(onRefresh).toHaveBeenCalledOnce()
    await act(async () => { if (failed) fail(new Error('Catalog unavailable')); else finish() })
    expect(refresh).toBeEnabled()
    await userEvent.click(sidebar.getByRole('button', { name: 'settings.skill_expand:guide' }))
    await userEvent.click(await sidebar.findByRole('button', { name: 'SKILL.md' }))
    const edit = await screen.findByRole('button', { name: 'common.edit' })
    expect(edit.closest('[inert]')).toBeNull()
  })
  it.each(['system', 'user', 'external', 'plugin'] as const)('offers deletion only for editable %s Skill entries, not files', async source => {
    const skill = { ...snapshot.skills[0], id: `${source}:guide`, rootId: source, name: 'guide', source }
    const root = { ...snapshot.roots[0], id: source, kind: source, name: 'Library', removable: source === 'external' }
    const onDeleteSkill = vi.fn(), onRemoveDirectory = vi.fn()
    renderSkills({ roots: [root], skills: [skill] }, vi.fn(), onRemoveDirectory, onDeleteSkill)
    const sidebar = within(document.querySelector('.ui-list-pane') as HTMLElement)
    expect(sidebar.getByRole('button', { name: 'common.delete' })).toBeDisabled()
    await openGroup(sidebar.getByRole('button', { name: /^settings.skill_group_all/ }))
    await userEvent.click(sidebar.getByRole('button', { name: /^guide/ }))
    const deleteButton = sidebar.getByRole('button', { name: 'common.delete' })
    if (source === 'user' || source === 'external') {
      expect(deleteButton).toBeEnabled()
      await userEvent.click(deleteButton)
      expect(onDeleteSkill).toHaveBeenCalledExactlyOnceWith(skill)
      expect(onRemoveDirectory).not.toHaveBeenCalled()
    } else expect(deleteButton).toBeDisabled()
    expect(sidebar.getByRole('button', { name: 'common.move_up' })).toBeDisabled()
    readFile.mockResolvedValue({ skillId: skill.id, name: 'SKILL.md', relativePath: 'SKILL.md', path: '/guide/SKILL.md', kind: 'text', size: 5, content: 'Guide' })
    await userEvent.click(sidebar.getByRole('button', { name: 'settings.skill_expand:guide' }))
    await userEvent.click(await sidebar.findByRole('button', { name: 'SKILL.md' }))
    expect(deleteButton).toBeDisabled()
  })

  it('clears a deleted Skill selection and disables all actions during deletion', async () => {
    const skill = { ...snapshot.skills[0], id: 'user:guide', rootId: 'user', name: 'guide', source: 'user' as const }
    const props = { actionsTarget: null, sectionClass: 'settings', onAddDirectory: vi.fn(), onImport: vi.fn(), onDeleteSkill: vi.fn(),
      onRemoveDirectory: vi.fn(), onMoveDirectory: vi.fn(), onRefresh: vi.fn(), onUpdateDirectory: vi.fn(), onUpdateAvailability: vi.fn() }
    const skills = { ...snapshot, skills: [skill] }
    const view = render(<SkillsSettings onSaveFile={vi.fn()} {...props} skills={skills} />)
    const sidebar = within(view.container.querySelector('.ui-list-pane')!)
    await openGroup(sidebar.getByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(sidebar.getByRole('button', { name: /^guide/ }))
    view.rerender(<SkillsSettings onSaveFile={vi.fn()} {...props} skills={skills} disabled />)
    expect(view.container.querySelector('section')).toHaveAttribute('inert')
    for (const button of ['common.delete', 'common.refresh', 'settings.new_skill']) expect(sidebar.getByRole('button', { name: button })).toBeDisabled()
    view.rerender(<SkillsSettings onSaveFile={vi.fn()} {...props} skills={{ ...snapshot, skills: [] }} />)
    expect(screen.getByText('settings.select_skill_tree_item')).toBeVisible()
    expect(sidebar.getByRole('button', { name: 'common.delete' })).toBeDisabled()
  })

  it('keeps a new Skill draft bound to its opening directory across catalog changes and rejected saves', async () => {
    const root = { id: 'library', kind: 'external' as const, name: 'Library', path: '/source-a', removable: true, available: true }
    const draft = { name: 'SKILL.md', relativePath: 'SKILL.md', path: '/source-a/custom-skill/SKILL.md', resolvedPath: '/source-a', kind: 'text' as const,
      size: 14, content: 'Opening Skill draft', editable: true }
    const create = vi.fn().mockRejectedValue(new Error('Skill directory changed since the draft was opened.'))
    Object.assign(window.gale.skills, { newDraft: vi.fn(async () => draft), create })
    const props = { onSaveFile: vi.fn(), onDeleteSkill: vi.fn(), actionsTarget: document.body, onAddDirectory: vi.fn(), onImport: vi.fn(), sectionClass: 'settings',
      onMoveDirectory: vi.fn(), onRefresh: vi.fn(), onRemoveDirectory: vi.fn(), onUpdateDirectory: vi.fn(), onUpdateAvailability: vi.fn() }
    const view = render(<SkillsSettings {...props} skills={{ roots: [root], skills: [] }} />)
    await userEvent.click(screen.getByRole('button', { name: /^Library/ }))
    await userEvent.click(screen.getByRole('button', { name: 'settings.new_skill' }))
    const code = await screen.findByRole('textbox', { name: 'Code' })
    fireEvent.change(code, { target: { value: 'Unsaved Skill draft for A' } })
    view.rerender(<SkillsSettings {...props} skills={{ roots: [{ ...root, path: '/source-b' }], skills: [] }} />)
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    expect(create).toHaveBeenCalledExactlyOnceWith('library', 'Unsaved Skill draft for A', '/source-a')
    expect(screen.getByRole('alert')).toHaveTextContent('directory changed')
    expect(code).toHaveValue('Unsaved Skill draft for A')
    await userEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.cancel' }))
    expect(code).toHaveValue('Unsaved Skill draft for A')
  })
  it('captures the selected physical directory before the import dialog waits for a choice', async () => {
    const root = { id: 'library', name: 'Library', kind: 'external' as const, path: '/linked-source', resolvedPath: '/source-a', removable: true, available: true }
    let fail!: (reason: Error) => void
    const onImport = vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject }))
    const props = { onSaveFile: vi.fn(), onDeleteSkill: vi.fn(), actionsTarget: document.body, onAddDirectory: vi.fn(), onImport, sectionClass: 'settings',
      onMoveDirectory: vi.fn(), onRefresh: vi.fn(), onRemoveDirectory: vi.fn(), onUpdateDirectory: vi.fn(), onUpdateAvailability: vi.fn() }
    const view = render(<SkillsSettings {...props} skills={{ roots: [root], skills: [] }} />)
    await userEvent.click(screen.getByRole('button', { name: /^Library/ }))
    await userEvent.click(screen.getByRole('button', { name: 'settings.import_skill' }))
    expect(onImport).toHaveBeenCalledExactlyOnceWith(root.id, '/source-a')
    view.rerender(<SkillsSettings {...props} skills={{ roots: [{ ...root, resolvedPath: '/source-b' }], skills: [] }} />)
    await act(async () => fail(new Error('Skill directory changed before import.')))
    expect(screen.getByRole('button', { name: 'settings.import_skill' })).toBeEnabled()
    await userEvent.click(screen.getByRole('button', { name: 'settings.import_skill' }))
    expect(onImport).toHaveBeenLastCalledWith(root.id, '/source-b')
    await act(async () => fail(new Error('Cancelled')))
  })
  it('creates and imports only in the selected writable source, inheriting the source of package files', async () => {
    const onImport = vi.fn().mockResolvedValue(undefined), onAddDirectory = vi.fn()
    const newDraft = vi.fn(() => new Promise(() => {}))
    Object.assign(window.gale.skills, { newDraft })
    const skills: SkillSnapshot = { roots: [...snapshot.roots,
      { id: 'library', kind: 'external', name: 'Library',  path: '/library', removable: true, available: true },
      { id: 'offline', kind: 'external', name: 'Offline',  path: '/offline', removable: true, available: false, issue: 'not_found' },
      { id: 'plugin:example', kind: 'plugin', name: 'Plugin',  path: '/plugin', removable: false, available: true }
    ], skills: [{ ...snapshot.skills[0], id: 'library:config', rootId: 'library', source: 'external', rootName: 'Library', dirPath: '/library/config' }] }
    readFile.mockResolvedValue({ name: 'SKILL.md', path: '/library/config/SKILL.md', relativePath: 'SKILL.md',
      resolvedPath: '/library/config/SKILL.md', kind: 'text', content: '# Instructions', size: 14, editable: true, revision: 'original' })
    const view = render(<SkillsSettings onSaveFile={vi.fn()} onDeleteSkill={vi.fn()} actionsTarget={document.body} onAddDirectory={onAddDirectory} onImport={onImport}
      sectionClass="settings" skills={skills} onMoveDirectory={vi.fn()} onRefresh={vi.fn()} onRemoveDirectory={vi.fn()}
      onUpdateDirectory={vi.fn()} onUpdateAvailability={updateAvailability} />)
    const tree = within(view.container.querySelector('.ui-list-pane')!)
    const create = tree.getByRole('button', { name: 'settings.new_skill' })
    expect(create).toBeDisabled(); expect(screen.queryByRole('button', { name: 'settings.import_skill' })).not.toBeInTheDocument()
    for (const name of [/^settings.skill_group_all/, /^settings.skill_group_system/, /^Plugin/, /^Offline/]) {
      await userEvent.click(tree.getByRole('button', { name }))
      expect(create).toBeDisabled(); expect(screen.queryByRole('button', { name: 'settings.import_skill' })).not.toBeInTheDocument()
    }
    await userEvent.click(screen.getByRole('button', { name: 'settings.add_skill_directory' }))
    expect(onAddDirectory).toHaveBeenCalledOnce()
    await userEvent.click(tree.getByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(screen.getByRole('button', { name: 'settings.import_skill' }))
    expect(onImport).toHaveBeenLastCalledWith('user', '/skills/user')
    await openGroup(tree.getByRole('button', { name: /^Library/ }))
    await userEvent.click(tree.getByRole('button', { name: /^config/ }))
    await userEvent.click(tree.getByRole('button', { name: 'settings.skill_expand:config' }))
    await userEvent.click(await tree.findByRole('button', { name: 'SKILL.md' }))
    await userEvent.click(screen.getByRole('button', { name: 'settings.import_skill' }))
    expect(onImport).toHaveBeenLastCalledWith('library', '/library')
    await userEvent.click(create)
    expect(newDraft).toHaveBeenCalledExactlyOnceWith('library')
  })

  it('previews disabled plugin skills with read-only uses and opens their plugin settings', async () => {
    const openPlugin = vi.fn()
    readFile.mockResolvedValue({ skillId: 'example:skill:config', name: 'SKILL.md', path: '/plugins/example/SKILL.md',
      relativePath: 'SKILL.md', resolvedPath: '/plugins/example/SKILL.md', kind: 'text', content: '# Plugin skill body', size: 19 })
    render(<SkillsSettings onSaveFile={vi.fn()} onDeleteSkill={vi.fn()} actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} sectionClass="settings-section" skills={{ ...snapshot, skills: [{ ...snapshot.skills[0],
      id: 'example:skill:config', rootId: 'plugin:example', source: 'plugin', enabled: false,
      configuredEnabled: true }], roots: [{
      id: 'plugin:example', kind: 'plugin', name: 'Example',  path: '/plugins/example', removable: false, available: true
    }] }} onMoveDirectory={vi.fn()} onRefresh={vi.fn()} onRemoveDirectory={vi.fn()} onUpdateDirectory={vi.fn()}
      onUpdateAvailability={updateAvailability} onOpenPluginSettings={openPlugin} />)
    await openGroup(screen.getByRole('button', { name: /^Example/ }))
    await userEvent.click(within(document.querySelector('.settings-skill-tree') as HTMLElement).getByRole('button', { name: /^config/ }))
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(screen.getByText('settings.enabled')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'settings.skill_expand:config' }))
    await userEvent.click(await screen.findByRole('button', { name: 'SKILL.md' }))
    expect(await screen.findByRole('heading', { name: 'Plugin skill body' })).toBeVisible()
    expect(readFile).toHaveBeenCalledWith(undefined, 'example:skill:config', 'SKILL.md')
    await userEvent.click(within(document.querySelector('.settings-skill-tree') as HTMLElement).getByRole('button', { name: /^config/ }))
    await userEvent.click(screen.getByRole('button', { name: 'plugins.manage' }))
    expect(openPlugin).toHaveBeenCalledWith('example')
    expect(updateAvailability).not.toHaveBeenCalled()
  })

  it.each([1024, 1025, 1510])('warns only above 1024 characters and keeps a %i-character skill selectable', async length => {
    renderSkills({ ...snapshot, skills: [{ ...snapshot.skills[0], description: '长'.repeat(length) }] })
    await openGroup(screen.getByRole('button', { name: /^settings.skill_group_system/ }))
    const warning = `settings.skill_description_too_long:${length}`
    if (length > 1024) expect(screen.getAllByRole('img', { name: warning }).length).toBeGreaterThan(0)
    else expect(screen.queryByRole('img', { name: warning })).not.toBeInTheDocument()
    const tree = within(document.querySelector('.settings-skill-tree') as HTMLElement)
    await userEvent.click(tree.getByRole('button', { name: /^config/ }))
    const viewer = within(document.querySelector('.settings-skill-viewer') as HTMLElement)
    if (length > 1024) expect(viewer.getByRole('img', { name: warning })).toHaveAttribute('data-tooltip', warning)
    expect(viewer.getByText('长'.repeat(length))).toBeVisible()
    const toggle = viewer.getByRole('checkbox', { name: 'settings.enabled' })
    expect(toggle).toBeEnabled()
    expect(toggle).toBeChecked()
    await userEvent.click(toggle)
    expect(updateAvailability).toHaveBeenCalledWith('system:config', { enabled: false })
    expect(screen.queryByText('settings.error')).not.toBeInTheDocument()
  })

  it('updates the enabled switch through its existing save callback', async () => {
    renderSkills()
    await openGroup(screen.getByRole('button', { name: /^settings.skill_group_system/ }))
    await userEvent.click(within(document.querySelector('.settings-skill-tree') as HTMLElement).getByRole('button', { name: 'config' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'settings.enabled' }))
    expect(updateAvailability).toHaveBeenLastCalledWith('system:config', { enabled: false })
    expect(updateAvailability).toHaveBeenCalledTimes(1)
  })

  it.each(['name'] as const)('keeps the directory editor and list mounted while saving its %s', async field => {
    const root = { ...snapshot.roots[1], id: 'shared', kind: 'external' as const, name: 'Shared', path: '/shared', removable: true }
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    let saved: SkillSnapshot = { roots: [root], skills: [{ ...snapshot.skills[0], id: 'shared:guide', rootId: 'shared', name: 'guide', source: 'external' }] }
    const updateDirectory = vi.fn(async (_id, update) => {
      await pending
      saved = { roots: [{ ...root, ...update }], skills: [{ ...saved.skills[0], id: `${update.id}:guide`, rootId: update.id }] }
      return { ...root, ...update }
    })
    Object.assign(window.gale, { plugins: { onChanged: vi.fn(() => () => {}) } })
    Object.assign(window.gale.skills, { get: vi.fn(async () => saved), updateDirectory })
    const acknowledgements: boolean[] = []
    function Harness() {
      const state = useSkillsSettingsState({ settingsOpen: false, settingsTab: 'skills', openConfirmDialog: vi.fn(), t: translate })
      useLayoutEffect(() => {
        if (updateDirectory.mock.calls.length) acknowledgements.push(Boolean(document.querySelector('.settings-skill-tree-root.active button[aria-expanded="true"]')))
      })
      return <SkillsSettings actionsTarget={null} sectionClass="settings-section" skills={state.skills} onAddDirectory={state.addDirectory}
        onImport={vi.fn()} onSaveFile={state.saveFile} onDeleteSkill={state.deleteSkill} onMoveDirectory={state.moveDirectory}
        onRefresh={state.refreshSkills} onRemoveDirectory={state.removeDirectory} onUpdateDirectory={state.updateDirectory} onUpdateAvailability={state.updateAvailability} />
    }
    const view = render(<Harness />)
    await openGroup(await screen.findByRole('button', { name: /^Shared/ }))
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    const input = screen.getByRole('textbox', { name: `resource.${field}` })
    const editor = view.container.querySelector('.settings-detail-heading')
    const list = screen.getByRole('list', { name: 'settings.skills' })
    await userEvent.clear(input)
    await userEvent.type(input, 'updated{Enter}')
    await waitFor(() => expect(updateDirectory).toHaveBeenCalledTimes(1))
    expect(input).toHaveAttribute('readonly')
    expect(list).toHaveAttribute('inert')
    expect(within(list).getByRole('button')).toBeEnabled()
    expect(screen.getByRole('button', { name: 'common.refresh' })).toBeEnabled()
    await userEvent.click(within(list).getByRole('button'))
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    expect(window.gale.skills.get).toHaveBeenCalledTimes(1)
    expect(input).toBeInTheDocument()
    await act(async () => finish())
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
    expect(screen.queryByRole('textbox', { name: `resource.${field}` })).not.toBeInTheDocument()
    expect(view.container.querySelector('.settings-detail-heading')).toBe(editor)
    expect(screen.getByRole('list', { name: 'settings.skills' })).toBe(list)
    expect(input).toHaveValue('updated')
    expect(list).not.toHaveAttribute('inert')
    expect(within(view.container.querySelector('.settings-skill-tree')!).getByRole('button', { expanded: true })).toBeInTheDocument()
    expect(acknowledgements.length).toBeGreaterThan(0)
    expect(acknowledgements.every(Boolean)).toBe(true)
  })

  it('saves directory name on blur and keeps both fields read-only until completion', async () => {
    const root = { ...snapshot.roots[1], id: 'shared', kind: 'external' as const, name: 'Shared', removable: true }
    let finish!: () => void
    const update = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
    render(<SkillsSettings onSaveFile={vi.fn()} onDeleteSkill={vi.fn()} actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} sectionClass="settings-section" skills={{ ...snapshot, roots: [...snapshot.roots, root] }}
      onMoveDirectory={vi.fn()} onRefresh={vi.fn()} onRemoveDirectory={vi.fn()} onUpdateDirectory={update} onUpdateAvailability={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /^Shared/ }))
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    const id = screen.getByRole('textbox', { name: 'resource.name' })
    await userEvent.clear(id)
    await userEvent.type(id, 'new-root{Enter}')
    expect(update).toHaveBeenCalledExactlyOnceWith('shared', { id: 'shared', name: 'new-root' })
    expect(id).toHaveAttribute('readonly')
    expect(screen.getByRole('textbox', { name: 'resource.name' })).toHaveAttribute('readonly')
    await act(async () => finish())
    expect(update).toHaveBeenCalledTimes(1)
  })

  it.each(['available', 'occupied'])('retains directory selection and name draft when saving %s fails, then allows correction', async attempted => {
    const root = { ...snapshot.roots[1], id: 'shared', kind: 'external' as const, name: 'Shared', path: '/shared', removable: true }
    const other = { ...root, id: 'occupied', name: 'Other', path: '/other' }
    let saved: SkillSnapshot = { roots: [root, other], skills: [{
      ...snapshot.skills[0], id: 'shared:guide', rootId: 'shared', source: 'external', name: 'guide',
      rootName: 'Shared', dirPath: '/shared/guide', relativePath: 'guide'
    }] }
    let failUpdate!: () => void, finishUpdate!: () => void
    const failing = new Promise<void>(resolve => { failUpdate = resolve })
    const succeeding = new Promise<void>(resolve => { finishUpdate = resolve })
    const openConfirmDialog = vi.fn()
    const updateDirectory = vi.fn(async (id, update) => {
      if (updateDirectory.mock.calls.length === 1) { await failing; throw new Error('Directory update rejected') }
      await succeeding
      saved = { ...saved, roots: saved.roots.map(item => item.id === id ? { ...item, ...update } : item) }
      return { ...root, ...update }
    })
    Object.assign(window.gale, { plugins: { onChanged: vi.fn(() => () => {}) } })
    Object.assign(window.gale.skills, { get: vi.fn(async () => saved), updateDirectory })
    function Harness() {
      const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null)
      const state = useSkillsSettingsState({ settingsOpen: false, settingsTab: 'skills', openConfirmDialog, t: translate })
      return <><header><div ref={setActionsTarget} /></header><SkillsSettings actionsTarget={actionsTarget} sectionClass="settings-section" skills={state.skills} onAddDirectory={state.addDirectory}
        onImport={vi.fn()} onSaveFile={state.saveFile} onDeleteSkill={state.deleteSkill} onMoveDirectory={state.moveDirectory}
        onRefresh={state.refreshSkills} onRemoveDirectory={state.removeDirectory} onUpdateDirectory={state.updateDirectory}
        onUpdateAvailability={state.updateAvailability} /></>
    }
    const view = render(<Harness />)
    const tree = within(view.container.querySelector('.ui-list-pane')!)
    await userEvent.click(await tree.findByRole('button', { name: /^Shared/ }))
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    const id = screen.getByRole('textbox', { name: 'resource.name' })
    await userEvent.clear(id)
    await userEvent.type(id, `${attempted}{Enter}`)
    await waitFor(() => expect(updateDirectory).toHaveBeenCalledExactlyOnceWith('shared', { id: 'shared', name: attempted }))
    const structuralLabels = ['settings.remove_skill_directory', 'common.move_down', 'common.refresh', 'settings.new_skill', 'settings.import_skill', 'settings.add_skill_directory']
    for (const name of structuralLabels) expect(screen.getByRole('button', { name }).closest('[inert]')).not.toBeNull()
    expect(view.container.querySelector('.settings-skill-tree')).toHaveAttribute('inert')
    const packageButton = within(screen.getByRole('list', { name: 'settings.skills' })).getByRole('button', { name: /^guide/ })
    expect(packageButton.closest('[inert]')).not.toBeNull()
    await userEvent.click(packageButton)
    expect(id).toBeInTheDocument()
    expect(id).toHaveValue(attempted)
    expect(screen.queryByRole('checkbox', { name: 'settings.enabled' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'settings.remove_skill_directory' }))
    expect(openConfirmDialog).not.toHaveBeenCalled()
    await act(async () => failUpdate())
    await waitFor(() => expect(tree.getByRole('button', { name: /^Shared/ })).toHaveAttribute('aria-pressed', 'true'))
    expect(id).toBeInTheDocument()
    expect(id).toHaveValue(attempted)
    expect(screen.getByRole('textbox', { name: 'resource.name' })).toHaveValue(attempted)
    expect(notice.error).toHaveBeenCalledExactlyOnceWith('resource.save_failed', { description: 'Directory update rejected' })
    for (const name of structuralLabels) expect(screen.getByRole('button', { name })).toBeEnabled()
    expect(packageButton).toBeEnabled()
    expect(view.container.querySelector('.settings-skill-tree')).not.toHaveAttribute('inert')
    await userEvent.clear(id)
    await userEvent.type(id, 'renamed{Enter}')
    await waitFor(() => expect(updateDirectory).toHaveBeenLastCalledWith('shared', { id: 'shared', name: 'renamed' }))
    for (const name of structuralLabels) expect(screen.getByRole('button', { name }).closest('[inert]')).not.toBeNull()
    await act(async () => finishUpdate())
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'resource.name' })).not.toBeInTheDocument())
    expect(tree.getByRole('button', { name: /^renamed/ })).toHaveAttribute('aria-pressed', 'true')
    expect(saved.roots).toEqual([{ ...root, name: 'renamed' }, other])
    expect(updateDirectory).toHaveBeenCalledTimes(2)
    for (const name of structuralLabels) expect(screen.getByRole('button', { name })).toBeEnabled()
  })

  it.each(['name'] as const)('keeps a committed directory %s when the following catalog read fails', async field => {
    const root = { ...snapshot.roots[1], id: 'shared', kind: 'external' as const, name: 'Shared', path: '/shared', removable: true }
    let saved: SkillSnapshot = { roots: [root], skills: [] }
    const updateDirectory = vi.fn(async (id, update) => {
      const current = saved.roots.find(item => item.id === id)
      if (!current) throw new Error('External Skill directory was not found.')
      saved = { ...saved, roots: [{ ...current, ...update }] }
      return { ...current, ...update }
    })
    const get = vi.fn(async () => {
      if (get.mock.calls.length === 2) throw new Error('Catalog failed after commit')
      return saved
    })
    Object.assign(window.gale, { plugins: { onChanged: vi.fn(() => () => {}) } })
    Object.assign(window.gale.skills, { get, updateDirectory })
    function Harness() {
      const state = useSkillsSettingsState({ settingsOpen: false, settingsTab: 'skills', openConfirmDialog: vi.fn(), t: translate })
      return <SkillsSettings actionsTarget={null} sectionClass="settings-section" skills={state.skills} onAddDirectory={state.addDirectory}
        onImport={vi.fn()} onSaveFile={state.saveFile} onDeleteSkill={state.deleteSkill} onMoveDirectory={state.moveDirectory}
        onRefresh={state.refreshSkills} onRemoveDirectory={state.removeDirectory} onUpdateDirectory={state.updateDirectory}
        onUpdateAvailability={state.updateAvailability} />
    }
    render(<Harness />)
    await userEvent.click(await screen.findByRole('button', { name: /^Shared/ }))
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    const input = screen.getByRole('textbox', { name: `resource.${field}` })
    await userEvent.clear(input)
    await userEvent.type(input, 'updated{Enter}')
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
    expect(get).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('textbox', { name: `resource.${field}` })).not.toBeInTheDocument()
    expect(input).toHaveValue('updated')
    expect(notice.error).toHaveBeenCalledExactlyOnceWith('chat.failed_load_skill', { id: 'settings-skill-load' })
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    const name = screen.getByRole('textbox', { name: 'resource.name' })
    await userEvent.clear(name)
    await userEvent.type(name, 'Follow-up{Enter}')
    await waitFor(() => expect(updateDirectory).toHaveBeenCalledTimes(2))
    expect(updateDirectory).toHaveBeenLastCalledWith('shared', { id: 'shared', name: 'Follow-up' })
  })

  it('retains a rejected directory draft without trying to infer a commit from another catalog read', async () => {
    const root = { ...snapshot.roots[1], id: 'shared', kind: 'external' as const, name: 'Shared', path: '/shared', removable: true }
    const saved: SkillSnapshot = { roots: [root], skills: [] }
    const get = vi.fn(async () => saved)
    const updateDirectory = vi.fn(async () => { throw new Error('Directory update failed') })
    Object.assign(window.gale, { plugins: { onChanged: vi.fn(() => () => {}) } })
    Object.assign(window.gale.skills, { get, updateDirectory })
    function Harness() {
      const state = useSkillsSettingsState({ settingsOpen: false, settingsTab: 'skills', openConfirmDialog: vi.fn(), t: translate })
      return <SkillsSettings actionsTarget={null} sectionClass="settings-section" skills={state.skills} onAddDirectory={state.addDirectory}
        onImport={vi.fn()} onSaveFile={state.saveFile} onDeleteSkill={state.deleteSkill} onMoveDirectory={state.moveDirectory}
        onRefresh={state.refreshSkills} onRemoveDirectory={state.removeDirectory} onUpdateDirectory={state.updateDirectory}
        onUpdateAvailability={state.updateAvailability} />
    }
    render(<Harness />)
    await userEvent.click(await screen.findByRole('button', { name: /^Shared/ }))
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    const input = screen.getByRole('textbox', { name: 'resource.name' })
    await userEvent.clear(input)
    await userEvent.type(input, 'updated{Enter}')
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
    expect(get).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('textbox', { name: 'resource.name' })).toBe(input)
    expect(input).toHaveValue('updated')
    expect(screen.getByRole('button', { name: /^Shared/, pressed: true })).toBeVisible()
    expect(notice.error).toHaveBeenLastCalledWith('resource.save_failed', { description: 'Directory update failed' })
  })

  it.each(['all', 'system', 'user', 'external'])('selects %s without toggling and toggles only with its disclosure button', async group => {
    const external = { ...snapshot.roots[1], id: 'external', kind: 'external' as const, name: 'Shared', removable: true }
    renderSkills({ ...snapshot, roots: [...snapshot.roots, external], skills: [
      ...snapshot.skills, { ...snapshot.skills[0], id: 'user:example', rootId: 'user', name: 'user-example' },
      { ...snapshot.skills[0], id: 'external:example', rootId: 'external', name: 'external-example' }
    ] })
    const tree = within(document.querySelector('.settings-skill-tree') as HTMLElement)
    const name = group === 'external' ? /^Shared/ : new RegExp(`^settings.skill_group_${group}`)
    const select = tree.getByRole('button', { name })
    const row = select.closest('.settings-skill-tree-root') as HTMLElement
    const toggle = within(row).getByRole('button', { expanded: false })
    const itemName = group === 'all' || group === 'system' ? 'config' : `${group}-example`
    expect(tree.queryByRole('button', { name: itemName })).not.toBeInTheDocument()
    await userEvent.click(select)
    await userEvent.click(select)
    expect(select).toHaveAttribute('aria-pressed', 'true')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    const list = screen.getByRole('list', { name: 'settings.skills' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(group === 'all' ? 3 : 1)
    expect(list).toHaveTextContent(group === 'all' || group === 'system' ? 'config' : `${group}-example`)
    await userEvent.click(toggle)
    const item = tree.getByRole('button', { name: itemName })
    expect(item).toBeVisible()
    await userEvent.click(select)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await userEvent.click(item)
    expect(screen.getByText('Configure the application.')).toBeVisible()
    toggle.focus()
    await userEvent.keyboard('{Enter}')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(tree.queryByRole('button', { name: itemName })).not.toBeInTheDocument()
    expect(screen.getByText('Configure the application.')).toBeVisible()
    expect(select).toHaveAttribute('aria-pressed', 'false')
    await userEvent.keyboard(' ')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(tree.getByRole('button', { name: itemName, pressed: true })).toBeVisible()
    expect(listFiles).not.toHaveBeenCalled()
  })
  it('opens the exact Skill from a collapsed group list even when names match', async () => {
    renderSkills({ ...snapshot, skills: [...snapshot.skills, {
      ...snapshot.skills[0], id: 'user:config', rootId: 'user', source: 'user',
      dirPath: '/skills/user/config', enabled: false
    }] })
    const tree = within(document.querySelector('.settings-skill-tree') as HTMLElement)
    await userEvent.click(tree.getByRole('button', { name: /^settings.skill_group_all/ }))
    const list = screen.getByRole('list', { name: 'settings.skills' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('settings.skill_group_system · /skills/system/config')
    expect(rows[1]).toHaveTextContent('settings.skill_group_user · /skills/user/config')
    expect(rows[1]).toHaveTextContent('settings.disabled')
    within(rows[1]).getByRole('button').focus()
    await userEvent.keyboard('{Enter}')
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '/skills/user/config' })).toBeVisible()
    expect(tree.getByRole('button', { name: /^config\s*settings.disabled$/, pressed: true })).toBeVisible()
    expect(screen.getByRole('checkbox', { name: 'settings.enabled' })).not.toBeChecked()
    expect(listFiles).not.toHaveBeenCalled()
  })

  it('shows an empty group and updates its list when the catalog changes', async () => {
    const props = { sectionClass: 'settings-section', skills: snapshot,
      onMoveDirectory: vi.fn(), onRefresh: vi.fn(), onUpdateDirectory: vi.fn(), onRemoveDirectory: vi.fn(),
      onUpdateAvailability: vi.fn() }
    const view = render(<SkillsSettings onSaveFile={vi.fn()} onDeleteSkill={vi.fn()} actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} />)
    const group = screen.getByRole('button', { name: /^settings.skill_group_user/ })
    await userEvent.click(group)
    expect(screen.getByText('settings.skill_group_empty')).toBeVisible()
    view.rerender(<SkillsSettings onSaveFile={vi.fn()} onDeleteSkill={vi.fn()} actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} skills={{ ...snapshot, skills: [...snapshot.skills, {
      ...snapshot.skills[0], id: 'user:broken', rootId: 'user', name: 'broken', loadError: { code: 'missing_frontmatter' }
    }] }} />)
    const list = screen.getByRole('list', { name: 'settings.skills' })
    expect(list).toHaveTextContent('settings.error')
    await userEvent.click(within(list).getByRole('button'))
    expect(screen.getByText(/^settings.skill_issue_missing_frontmatter/)).toBeVisible()
  })
  it('moves external groups from the sidebar with selection and boundary checks', async () => {
    const moveDirectory = vi.fn()
    const removeDirectory = vi.fn()
    renderSkills({ ...snapshot, roots: [...snapshot.roots,
      { id: 'first', kind: 'external', name: 'First',  path: '/first', removable: true, available: true },
      { id: 'last', kind: 'external', name: 'Last',  path: '/last', removable: true, available: true }
    ] }, moveDirectory, removeDirectory)
    const sidebar = within(document.querySelector('.ui-list-pane') as HTMLElement)
    const up = sidebar.getByRole('button', { name: 'common.move_up' })
    const down = sidebar.getByRole('button', { name: 'common.move_down' })
    expect(up).toBeDisabled(); expect(down).toBeDisabled()
    await userEvent.click(sidebar.getByRole('button', { name: /^First/ }))
    expect(up).toBeDisabled(); expect(down).toBeEnabled()
    await userEvent.click(down)
    expect(moveDirectory).toHaveBeenCalledExactlyOnceWith('first', 1)
    await userEvent.click(sidebar.getByRole('button', { name: /^Last/ }))
    expect(up).toBeEnabled(); expect(down).toBeDisabled()
    await userEvent.click(up)
    expect(moveDirectory).toHaveBeenLastCalledWith('last', -1)
    await userEvent.click(sidebar.getByRole('button', { name: 'settings.remove_skill_directory' }))
    expect(removeDirectory).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'last' }))
    expect(within(document.querySelector('.settings-skill-viewer') as HTMLElement).queryByRole('button', { name: 'common.move_up' })).not.toBeInTheDocument()
    expect(within(document.querySelector('.settings-skill-viewer') as HTMLElement).queryByRole('button', { name: 'settings.remove_skill_directory' })).not.toBeInTheDocument()
    await openGroup(sidebar.getByRole('button', { name: /^settings.skill_group_system/ }))
    expect(up).toBeDisabled(); expect(down).toBeDisabled()
    expect(sidebar.getByRole('button', { name: 'common.delete' })).toBeDisabled()
    await userEvent.click(sidebar.getByRole('button', { name: /^config/ }))
    expect(up).toBeDisabled(); expect(down).toBeDisabled()
    expect(sidebar.getByRole('button', { name: 'common.delete' })).toBeDisabled()
  })

  it.each([true, false])('opens source titles only when the directory is available (%s)', async available => {
    renderSkills({ ...snapshot, roots: [{ ...snapshot.roots[0], available }] })
    await openGroup(screen.getByRole('button', { name: /^settings\.skill_group_system/ }))
    const title = within(document.querySelector('.settings-skill-viewer') as HTMLElement).getByRole('button', { name: 'settings.skill_group_system' })
    expect(title).toHaveProperty('disabled', !available)
    const heading = title.closest('.settings-detail-heading') as HTMLElement
    expect(within(heading).queryByText('@system')).not.toBeInTheDocument()
    expect(screen.queryByText('settings.skill_source')).not.toBeInTheDocument()
    expect(screen.queryByText('settings.skill_shortcut_alias')).not.toBeInTheDocument()
    showItemInFolder.mockClear()
    await userEvent.click(title)
    if (available) expect(showItemInFolder).toHaveBeenCalledExactlyOnceWith('/skills/system')
    else expect(showItemInFolder).not.toHaveBeenCalled()
  })
  it('shows the active project command for the selected global skill without changing its switch', async () => {
    const props = { sectionClass: 'settings-section', skills: snapshot, actionsTarget: null, onAddDirectory: vi.fn(),
      onImport: vi.fn(), onSaveFile: vi.fn(), onDeleteSkill: vi.fn(), onMoveDirectory: vi.fn(), onRefresh: vi.fn(),
      onUpdateDirectory: vi.fn(), onRemoveDirectory: vi.fn(), onUpdateAvailability: vi.fn() }
    const composerSkills: SkillSnapshot = { roots: [], skills: [
      { ...snapshot.skills[0], id: 'project:config', source: 'project', enabled: false, shortcut: undefined, manualShortcut: '/!config' },
      { ...snapshot.skills[0], enabled: false, shortcut: undefined, manualShortcut: '/!config@2' }
    ] }
    const view = render(<SkillsSettings {...props} composerSkills={composerSkills} />)
    await openGroup(screen.getByRole('button', { name: /^settings\.skill_group_system/ }))
    await userEvent.click(screen.getByText('config', { selector: '.settings-skill-tree-select > span' }))
    expect(screen.getByText('/!config@2')).toBeVisible()
    expect(screen.getByRole('checkbox', { name: 'settings.enabled' })).toBeChecked()
    view.rerender(<SkillsSettings {...props} composerSkills={{ roots: [], skills: [] }} />)
    expect(screen.getByText('settings.skill_shortcut_unavailable')).toBeVisible()
    expect(screen.queryByText('/config')).not.toBeInTheDocument()
  })

  it('opens Skill titles and locations while preserving availability controls', async () => {
    const user = userEvent.setup()
    renderSkills({ ...snapshot, })
    await openGroup(screen.getByRole('button', { name: /^settings\.skill_group_all/ }))
    await user.click(screen.getByText('config', { selector: '.settings-skill-tree-select > span' }))
    expect(screen.queryByRole('button', { name: 'common.open' })).not.toBeInTheDocument()
    const detail = within(document.querySelector('.settings-skill-viewer') as HTMLElement)
    await user.click(detail.getByRole('button', { name: 'config' }))
    expect(showItemInFolder).toHaveBeenCalledWith('/skills/system/config')
    await user.click(screen.getByRole('button', { name: '/skills/system/config' }))
    expect(showItemInFolder).toHaveBeenCalledWith('/skills/system/config')
    expect(screen.getByText('/config')).toBeVisible()
  })

  it('disables both title and location for a broken Skill link', async () => {
    renderSkills({ ...snapshot, skills: [{ ...snapshot.skills[0], linked: true }] })
    await openGroup(screen.getByRole('button', { name: /^settings\.skill_group_all/ }))
    await userEvent.click(screen.getByText('config', { selector: '.settings-skill-tree-select > span' }))
    const detail = within(document.querySelector('.settings-skill-viewer') as HTMLElement)
    expect(detail.getByRole('button', { name: 'config' })).toBeDisabled()
    expect(detail.getByRole('button', { name: '/skills/system/config' })).toBeDisabled()
  })

  it('shows global sources without a project placeholder', () => {
    renderSkills()
    expect(screen.queryByRole('button', { name: /^settings\.skill_group_project/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^settings\.skill_group_system/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^settings\.skill_group_user/ })).toBeInTheDocument()
  })

  it('shows Skill counts for every group', () => {
    renderSkills()

    const systemRoot = screen.getByRole('button', { name: /^settings\.skill_group_system/ })
    const userRoot = screen.getByRole('button', { name: /^settings\.skill_group_user/ })

    expect(within(systemRoot).getByText('1')).toBeInTheDocument()
    expect(within(userRoot).getByText('0')).toBeInTheDocument()
    expect(systemRoot).not.toHaveTextContent('@system')
    expect(userRoot).not.toHaveTextContent('@user')
  })

  it('selects a Skill from its label and expands it only from the disclosure button', async () => {
    const user = userEvent.setup()
    renderSkills()

    await openGroup(screen.getByRole('button', { name: /^settings\.skill_group_all/ }))
    const skill = screen.getByText('config', { selector: '.settings-skill-tree-select > span' }).closest('button')
    if (!skill) throw new Error('Skill selection button was not rendered.')
    await user.click(skill)

    expect(listFiles).not.toHaveBeenCalled()
    expect(skill.parentElement).toHaveClass('active')
    expect(screen.getByText('Configure the application.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'SKILL.md' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'settings.skill_expand:config' }))

    expect(listFiles).toHaveBeenCalledWith(undefined, 'system:config', undefined)
    expect(screen.getByRole('button', { name: 'SKILL.md' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'settings.skill_collapse:config' })).toBeInTheDocument()
  })

  it('reveals the imported user skill even when All Skills is expanded and an old file read is pending', async () => {
    const onSkillRevealed = vi.fn()
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
    let resolvePreview!: (value: unknown) => void
    readFile.mockReturnValue(new Promise(resolve => { resolvePreview = resolve }))
    const props = { sectionClass: 'settings-section', skills: snapshot,
      onMoveDirectory: vi.fn(), onRefresh: vi.fn(), onUpdateDirectory: vi.fn(), onRemoveDirectory: vi.fn(),
      onUpdateAvailability: vi.fn(), onSkillRevealed }
    const view = render(<SkillsSettings onSaveFile={vi.fn()} onDeleteSkill={vi.fn()} actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} />)
    await openGroup(screen.getByRole('button', { name: /^settings.skill_group_all/ }))
    await userEvent.click(screen.getByRole('button', { name: 'settings.skill_expand:config' }))
    await userEvent.click(await screen.findByRole('button', { name: 'SKILL.md' }))
    const imported = { ...snapshot.skills[0], id: 'user:config', source: 'user' as const, rootId: 'user',
      rootName: 'User',  dirPath: '/skills/user/config', description: 'Imported user skill' }
    view.rerender(<SkillsSettings onSaveFile={vi.fn()} onDeleteSkill={vi.fn()} actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} skills={{ ...snapshot, skills: [...snapshot.skills, imported] }} revealSkillId={imported.id} />)
    expect(screen.getByRole('button', { name: 'settings.package_group_collapse:settings.skill_group_user' })).toHaveAttribute('aria-expanded', 'true')
    const selected = within(document.querySelector('.settings-skill-tree') as HTMLElement).getAllByRole('button', { name: 'config', pressed: true })
    expect(selected).toContain(scroll.mock.instances.at(-1))
    expect(scroll).toHaveBeenLastCalledWith({ block: 'nearest' })
    expect(screen.getByText('Imported user skill')).toBeVisible()
    expect(onSkillRevealed).toHaveBeenCalledOnce()
    await act(async () => resolvePreview({ skillId: 'system:config', name: 'SKILL.md', path: '/old/SKILL.md',
      relativePath: 'SKILL.md', resolvedPath: '/old/SKILL.md', size: 3, kind: 'text', content: 'Late old preview' }))
    expect(screen.queryByText('Late old preview')).not.toBeInTheDocument()
    view.rerender(<SkillsSettings onSaveFile={vi.fn()} onDeleteSkill={vi.fn()} actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} skills={{ ...snapshot, skills: [...snapshot.skills, imported] }} />)
    await userEvent.click(screen.getByRole('button', { name: /^settings.skill_group_system/ }))
    expect(screen.getByRole('list', { name: 'settings.skills' })).toBeVisible()
    expect(onSkillRevealed).toHaveBeenCalledOnce()
    scroll.mockRestore()
  })

  it('waits for the imported skill to arrive in the catalog before revealing it', () => {
    const onSkillRevealed = vi.fn()
    const props = { sectionClass: 'settings-section', skills: snapshot,
      onMoveDirectory: vi.fn(), onRefresh: vi.fn(), onUpdateDirectory: vi.fn(), onRemoveDirectory: vi.fn(),
      onUpdateAvailability: vi.fn(), revealSkillId: 'user:new', onSkillRevealed }
    const view = render(<SkillsSettings onSaveFile={vi.fn()} onDeleteSkill={vi.fn()} actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} />)
    expect(onSkillRevealed).not.toHaveBeenCalled()
    const imported = { ...snapshot.skills[0], id: 'user:new', source: 'user' as const, rootId: 'user', name: 'new' }
    view.rerender(<SkillsSettings onSaveFile={vi.fn()} onDeleteSkill={vi.fn()} actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} skills={{ ...snapshot, skills: [...snapshot.skills, imported] }} />)
    expect(within(document.querySelector('.settings-skill-tree') as HTMLElement).getByRole('button', { name: 'new', pressed: true })).toBeVisible()
    expect(onSkillRevealed).toHaveBeenCalledOnce()
  })

  it('orders All Skills by root order and then by name within each root', async () => {
    const groupedSnapshot: SkillSnapshot = {

      roots: [
        ...snapshot.roots,
        { id: 'external', kind: 'external', name: 'External',  path: '/skills/external', removable: true, available: true }
      ],
      skills: [
        { ...snapshot.skills[0], id: 'external:alpha', rootId: 'external', name: 'alpha', source: 'external', rootName: 'External',  },
        { ...snapshot.skills[0], id: 'user:zeta', rootId: 'user', name: 'zeta', source: 'user', rootName: 'User',  },
        { ...snapshot.skills[0], id: 'system:zulu', name: 'zulu' },
        { ...snapshot.skills[0], id: 'user:beta', rootId: 'user', name: 'beta', source: 'user', rootName: 'User',  },
        { ...snapshot.skills[0], id: 'system:alpha', name: 'alpha' }
      ]
    }
    renderSkills(groupedSnapshot)

    await openGroup(screen.getByRole('button', { name: /^settings\.skill_group_all/ }))

    const labels = [...document.querySelectorAll('.settings-skill-tree-split:not(.settings-skill-tree-root) .settings-skill-tree-select > span')].map((node) => node.textContent)
    expect(labels).toEqual(['alpha', 'zulu', 'beta', 'zeta', 'alpha'])
    const list = screen.getByRole('list', { name: 'settings.skills' })
    expect(within(list).getAllByRole('listitem').map(row => row.querySelector('strong')?.textContent)).toEqual(labels)
  })

  it.each([false, true])('ignores an older file read after the selected preview loads (failed: %s)', async failed => {
    const user = userEvent.setup()
    let resolveFirst: ((value: unknown) => void) | undefined
    let rejectFirst: ((reason: Error) => void) | undefined
    let resolveSecond: ((value: unknown) => void) | undefined
    const firstPreview = new Promise((resolve, reject) => { resolveFirst = resolve; rejectFirst = reject })
    const secondPreview = new Promise((resolve) => { resolveSecond = resolve })
    const twoSkills: SkillSnapshot = {

      roots: snapshot.roots,
      skills: [
        { ...snapshot.skills[0], id: 'system:first', name: 'first' },
        { ...snapshot.skills[0], id: 'system:second', name: 'second' }
      ]
    }
    listFiles.mockImplementation(async (_projectId, skillId: string) => [{
      name: 'notes.md',
      path: `/skills/${skillId}/notes.md`,
      relativePath: 'notes.md',
      kind: 'text',
      size: 10
    }])
    readFile.mockImplementation(async (_projectId, skillId: string) => (
      skillId === 'system:first' ? firstPreview : secondPreview
    ))
    renderSkills(twoSkills)
    await openGroup(screen.getByRole('button', { name: /^settings\.skill_group_all/ }))
    await user.click(screen.getByRole('button', { name: 'settings.skill_expand:first' }))
    await user.click(screen.getByRole('button', { name: 'settings.skill_expand:second' }))
    const files = screen.getAllByRole('button', { name: 'notes.md' })

    await user.click(files[0])
    await user.click(files[1])
    await act(async () => resolveSecond?.({
      skillId: 'system:second', name: 'notes.md', path: '/second/notes.md', relativePath: 'notes.md',
      resolvedPath: '/second/notes.md', size: 10, kind: 'text', content: 'second content'
    }))
    expect(screen.getByText('second content')).toBeInTheDocument()

    await act(async () => {
      if (failed) rejectFirst?.(new Error('Obsolete file read failed'))
      else resolveFirst?.({
        skillId: 'system:first', name: 'notes.md', path: '/first/notes.md', relativePath: 'notes.md',
        resolvedPath: '/first/notes.md', size: 10, kind: 'text', content: 'first content'
      })
    })
    expect(screen.getByText('second content')).toBeInTheDocument()
    expect(screen.queryByText('first content')).not.toBeInTheDocument()
    expect(files[1]).toHaveAttribute('aria-current', 'true')
    expect(notice.error).not.toHaveBeenCalled()
  })
})

it('preserves the open file when the same catalog refreshes its metadata', async () => {
  readFile.mockResolvedValue({skillId:'system:config',name:'SKILL.md',path:'/skills/system/config/SKILL.md',relativePath:'SKILL.md',resolvedPath:'/skills/system/config/SKILL.md',kind:'text',content:'Keep this preview',size:17})
  const props = {sectionClass:'settings-section',skills:snapshot,onMoveDirectory:vi.fn(),onRefresh:vi.fn(),onUpdateDirectory:vi.fn(),onRemoveDirectory:vi.fn(),onUpdateAvailability:vi.fn()}
  const view=render(<SkillsSettings onSaveFile={vi.fn()} onDeleteSkill={vi.fn()} actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} />)
  await openGroup(screen.getByRole('button',{name:/^settings\.skill_group_all/}))
  await userEvent.click(screen.getByRole('button',{name:'settings.skill_expand:config'}))
  await userEvent.click(screen.getByRole('button',{name:'SKILL.md'}))
  expect(await screen.findByText('Keep this preview')).toBeInTheDocument()
  view.rerender(<SkillsSettings onSaveFile={vi.fn()} onDeleteSkill={vi.fn()} actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} skills={{...snapshot, skills:snapshot.skills.map(skill=>({...skill,description:'Refreshed'}))}} />)
  expect(screen.getByText('Keep this preview')).toBeInTheDocument()
  expect(within(view.container.querySelector('.settings-skill-tree') as HTMLElement).getByRole('button', { name: 'SKILL.md' })).toBeInTheDocument()
})
