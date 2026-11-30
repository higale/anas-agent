import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GaleApi, SkillSnapshot } from '@shared/types'
import { SkillsSettings } from './SkillsSettings'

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
    { id: 'system', kind: 'system', name: 'System', shortcutAlias: 'system', path: '/skills/system', removable: false, available: true },
    { id: 'user', kind: 'user', name: 'User', shortcutAlias: 'user', path: '/skills/user', removable: false, available: true }
  ],
  skills: [{
    id: 'system:config',
    rootId: 'system',
    name: 'config',
    description: 'Configure the application.',

    modelAvailable: true,
    userAvailable: true,
    dirPath: '/skills/system/config',
    linked: false,
    relativePath: 'config',
    source: 'system',
    rootName: 'System',
    shortcutAlias: 'system',
    shortcut: '/config'
  }]
}

function renderSkills(skills = snapshot, onMoveDirectory = vi.fn(), onRemoveDirectory = vi.fn()): void {
  render(
    <SkillsSettings actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()}
      sectionClass="settings-section"
      skills={skills}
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

describe('Skills settings tree', () => {
  it('creates and imports only in the selected writable source, inheriting the source of package files', async () => {
    const onImport = vi.fn().mockResolvedValue(undefined), onAddDirectory = vi.fn()
    const newDraft = vi.fn(() => new Promise(() => {}))
    Object.assign(window.gale.skills, { newDraft })
    const skills: SkillSnapshot = { roots: [...snapshot.roots,
      { id: 'library', kind: 'external', name: 'Library', shortcutAlias: 'library', path: '/library', removable: true, available: true },
      { id: 'offline', kind: 'external', name: 'Offline', shortcutAlias: 'offline', path: '/offline', removable: true, available: false, issue: 'not_found' },
      { id: 'plugin:example', kind: 'plugin', name: 'Plugin', shortcutAlias: 'plugin:example', path: '/plugin', removable: false, available: true }
    ], skills: [{ ...snapshot.skills[0], id: 'library:config', rootId: 'library', source: 'external', rootName: 'Library', dirPath: '/library/config' }] }
    readFile.mockResolvedValue({ name: 'SKILL.md', path: '/library/config/SKILL.md', relativePath: 'SKILL.md',
      resolvedPath: '/library/config/SKILL.md', kind: 'text', content: '# Instructions', size: 14, editable: true, revision: 'original' })
    const view = render(<SkillsSettings actionsTarget={document.body} onAddDirectory={onAddDirectory} onImport={onImport}
      sectionClass="settings" skills={skills} onMoveDirectory={vi.fn()} onRefresh={vi.fn()} onRemoveDirectory={vi.fn()}
      onUpdateDirectory={vi.fn()} onUpdateAvailability={updateAvailability} />)
    const tree = within(view.container.querySelector('.ui-list-pane')!)
    const create = tree.getByRole('button', { name: 'settings.new_skill' })
    const importButton = screen.getByRole('button', { name: 'settings.import_skill' })
    expect(create).toBeDisabled(); expect(importButton).toBeDisabled()
    for (const name of [/^settings.skill_group_all/, /^settings.skill_group_system/, /^Plugin/, /^Offline/]) {
      await userEvent.click(tree.getByRole('button', { name }))
      expect(create).toBeDisabled(); expect(importButton).toBeDisabled()
    }
    await userEvent.click(screen.getByRole('button', { name: 'settings.add_skill_directory' }))
    expect(onAddDirectory).toHaveBeenCalledOnce()
    await userEvent.click(tree.getByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(importButton)
    expect(onImport).toHaveBeenLastCalledWith('user')
    await openGroup(tree.getByRole('button', { name: /^Library/ }))
    await userEvent.click(tree.getByRole('button', { name: /^config/ }))
    await userEvent.click(tree.getByRole('button', { name: 'settings.skill_expand:config' }))
    await userEvent.click(await tree.findByRole('button', { name: 'SKILL.md' }))
    await userEvent.click(importButton)
    expect(onImport).toHaveBeenLastCalledWith('library')
    await userEvent.click(create)
    expect(newDraft).toHaveBeenCalledExactlyOnceWith('library')
  })

  it('previews disabled plugin skills with read-only uses and opens their plugin settings', async () => {
    const openPlugin = vi.fn()
    readFile.mockResolvedValue({ skillId: 'example:skill:config', name: 'SKILL.md', path: '/plugins/example/SKILL.md',
      relativePath: 'SKILL.md', resolvedPath: '/plugins/example/SKILL.md', kind: 'text', content: '# Plugin skill body', size: 19 })
    render(<SkillsSettings actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} sectionClass="settings-section" skills={{ ...snapshot, skills: [{ ...snapshot.skills[0],
      id: 'example:skill:config', rootId: 'plugin:example', source: 'plugin', modelAvailable: false, userAvailable: false,
      configuredAvailability: { modelAvailable: true, userAvailable: false } }], roots: [{
      id: 'plugin:example', kind: 'plugin', name: 'Example', shortcutAlias: 'plugin:example', path: '/plugins/example', removable: false, available: true
    }] }} onMoveDirectory={vi.fn()} onRefresh={vi.fn()} onRemoveDirectory={vi.fn()} onUpdateDirectory={vi.fn()}
      onUpdateAvailability={updateAvailability} onOpenPluginSettings={openPlugin} />)
    await openGroup(screen.getByRole('button', { name: /^Example/ }))
    await userEvent.click(within(document.querySelector('.settings-skill-tree') as HTMLElement).getByRole('button', { name: /^config/ }))
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(screen.getByText('settings.skill_model_available')).toBeVisible()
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
    for (const name of ['settings.skill_model_available', 'settings.skill_user_available']) {
      const toggle = viewer.getByRole('checkbox', { name })
      expect(toggle).toBeEnabled()
      expect(toggle).toBeChecked()
      await userEvent.click(toggle)
    }
    expect(updateAvailability).toHaveBeenCalledWith('system:config', { modelAvailable: false })
    expect(updateAvailability).toHaveBeenCalledWith('system:config', { userAvailable: false })
    expect(screen.queryByText('settings.error')).not.toBeInTheDocument()
  })

  it('updates each segmented availability option through its existing save callback', async () => {
    renderSkills()
    await openGroup(screen.getByRole('button', { name: /^settings.skill_group_system/ }))
    await userEvent.click(within(document.querySelector('.settings-skill-tree') as HTMLElement).getByRole('button', { name: 'config' }))
    const group = within(screen.getByRole('group', { name: 'config' }))
    await userEvent.click(group.getByRole('checkbox', { name: 'settings.skill_model_available' }))
    expect(updateAvailability).toHaveBeenLastCalledWith('system:config', { modelAvailable: false })
    await userEvent.click(group.getByRole('checkbox', { name: 'settings.skill_user_available' }))
    expect(updateAvailability).toHaveBeenLastCalledWith('system:config', { userAvailable: false })
    expect(updateAvailability).toHaveBeenCalledTimes(2)
  })

  it('saves directory fields on Enter or blur, preserves pending edits, and rejects invalid or unchanged input', async () => {
    const root = { ...snapshot.roots[1], id: 'shared', kind: 'external' as const, name: 'Shared', shortcutAlias: 'shared', removable: true }
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    const update = vi.fn(() => pending)
    render(<SkillsSettings actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} sectionClass="settings-section" skills={{ ...snapshot, roots: [...snapshot.roots, root] }}
      onMoveDirectory={vi.fn()} onRefresh={vi.fn()}
      onRemoveDirectory={vi.fn()} onUpdateDirectory={update} onUpdateAvailability={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /^Shared/ }))
    expect(screen.queryByRole('button', { name: 'common.save' })).not.toBeInTheDocument()
    const name = screen.getByRole('textbox', { name: 'settings.skill_directory_display_name' })
    const alias = screen.getByRole('textbox', { name: /^settings.skill_shortcut_alias/ })
    await userEvent.clear(name)
    await userEvent.type(name, 'Renamed')
    expect(update).not.toHaveBeenCalled()
    await userEvent.keyboard('{Enter}')
    expect(update).toHaveBeenCalledExactlyOnceWith('shared', { name: 'Renamed', shortcutAlias: 'shared' })
    await userEvent.clear(alias)
    await userEvent.type(alias, 'renamed')
    await userEvent.tab()
    expect(update).toHaveBeenLastCalledWith('shared', { name: 'Renamed', shortcutAlias: 'renamed' })
    expect(update).toHaveBeenCalledTimes(2)
    await userEvent.click(alias)
    await userEvent.tab()
    expect(update).toHaveBeenCalledTimes(2)
    await userEvent.clear(alias)
    await userEvent.type(alias, 'INVALID ALIAS{Enter}')
    await userEvent.clear(name)
    await userEvent.keyboard('{Enter}')
    expect(update).toHaveBeenCalledTimes(2)
    await act(async () => finish())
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
    const itemName = group === 'all' ? /^config\s*@system$/ : group === 'system' ? 'config' : `${group}-example`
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
      dirPath: '/skills/user/config', modelAvailable: false, userAvailable: false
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
    expect(screen.getByRole('checkbox', { name: 'settings.skill_model_available' })).not.toBeChecked()
    expect(listFiles).not.toHaveBeenCalled()
  })

  it('shows an empty group and updates its list when the catalog changes', async () => {
    const props = { sectionClass: 'settings-section', skills: snapshot,
      onMoveDirectory: vi.fn(), onRefresh: vi.fn(), onUpdateDirectory: vi.fn(), onRemoveDirectory: vi.fn(),
      onUpdateAvailability: vi.fn() }
    const view = render(<SkillsSettings actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} />)
    const group = screen.getByRole('button', { name: /^settings.skill_group_user/ })
    await userEvent.click(group)
    expect(screen.getByText('settings.skill_group_empty')).toBeVisible()
    view.rerender(<SkillsSettings actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} skills={{ ...snapshot, skills: [...snapshot.skills, {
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
      { id: 'first', kind: 'external', name: 'First', shortcutAlias: 'first', path: '/first', removable: true, available: true },
      { id: 'last', kind: 'external', name: 'Last', shortcutAlias: 'last', path: '/last', removable: true, available: true }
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
    expect(within(heading).getByText('@system')).toBeVisible()
    expect(screen.queryByText('settings.skill_source')).not.toBeInTheDocument()
    expect(screen.queryByText('settings.skill_shortcut_alias')).not.toBeInTheDocument()
    showItemInFolder.mockClear()
    await userEvent.click(title)
    if (available) expect(showItemInFolder).toHaveBeenCalledExactlyOnceWith('/skills/system')
    else expect(showItemInFolder).not.toHaveBeenCalled()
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
    const view = render(<SkillsSettings actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} />)
    await openGroup(screen.getByRole('button', { name: /^settings.skill_group_all/ }))
    await userEvent.click(screen.getByRole('button', { name: 'settings.skill_expand:config' }))
    await userEvent.click(await screen.findByRole('button', { name: 'SKILL.md' }))
    const imported = { ...snapshot.skills[0], id: 'user:config', source: 'user' as const, rootId: 'user',
      rootName: 'User', shortcutAlias: 'user', dirPath: '/skills/user/config', description: 'Imported user skill' }
    view.rerender(<SkillsSettings actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} skills={{ ...snapshot, skills: [...snapshot.skills, imported] }} revealSkillId={imported.id} />)
    expect(screen.getByRole('button', { name: 'settings.package_group_collapse:settings.skill_group_user' })).toHaveAttribute('aria-expanded', 'true')
    const selected = within(document.querySelector('.settings-skill-tree') as HTMLElement).getByRole('button', { name: 'config', pressed: true })
    expect(scroll.mock.instances).toContain(selected)
    expect(scroll).toHaveBeenLastCalledWith({ block: 'nearest' })
    expect(screen.getByText('Imported user skill')).toBeVisible()
    expect(onSkillRevealed).toHaveBeenCalledOnce()
    await act(async () => resolvePreview({ skillId: 'system:config', name: 'SKILL.md', path: '/old/SKILL.md',
      relativePath: 'SKILL.md', resolvedPath: '/old/SKILL.md', size: 3, kind: 'text', content: 'Late old preview' }))
    expect(screen.queryByText('Late old preview')).not.toBeInTheDocument()
    view.rerender(<SkillsSettings actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} skills={{ ...snapshot, skills: [...snapshot.skills, imported] }} />)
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
    const view = render(<SkillsSettings actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} />)
    expect(onSkillRevealed).not.toHaveBeenCalled()
    const imported = { ...snapshot.skills[0], id: 'user:new', source: 'user' as const, rootId: 'user', name: 'new' }
    view.rerender(<SkillsSettings actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} skills={{ ...snapshot, skills: [...snapshot.skills, imported] }} />)
    expect(within(document.querySelector('.settings-skill-tree') as HTMLElement).getByRole('button', { name: 'new', pressed: true })).toBeVisible()
    expect(onSkillRevealed).toHaveBeenCalledOnce()
  })

  it('orders All Skills by root order and then by name within each root', async () => {
    const groupedSnapshot: SkillSnapshot = {

      roots: [
        ...snapshot.roots,
        { id: 'external', kind: 'external', name: 'External', shortcutAlias: 'external', path: '/skills/external', removable: true, available: true }
      ],
      skills: [
        { ...snapshot.skills[0], id: 'external:alpha', rootId: 'external', name: 'alpha', source: 'external', rootName: 'External', shortcutAlias: 'external' },
        { ...snapshot.skills[0], id: 'user:zeta', rootId: 'user', name: 'zeta', source: 'user', rootName: 'User', shortcutAlias: 'user' },
        { ...snapshot.skills[0], id: 'system:zulu', name: 'zulu' },
        { ...snapshot.skills[0], id: 'user:beta', rootId: 'user', name: 'beta', source: 'user', rootName: 'User', shortcutAlias: 'user' },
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

  it('keeps an older file read from replacing the currently selected preview', async () => {
    const user = userEvent.setup()
    let resolveFirst: ((value: unknown) => void) | undefined
    let resolveSecond: ((value: unknown) => void) | undefined
    const firstPreview = new Promise((resolve) => { resolveFirst = resolve })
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

    await act(async () => resolveFirst?.({
      skillId: 'system:first', name: 'notes.md', path: '/first/notes.md', relativePath: 'notes.md',
      resolvedPath: '/first/notes.md', size: 10, kind: 'text', content: 'first content'
    }))
    expect(screen.getByText('second content')).toBeInTheDocument()
    expect(screen.queryByText('first content')).not.toBeInTheDocument()
  })
})

it('preserves the open file when the same catalog refreshes its metadata', async () => {
  readFile.mockResolvedValue({skillId:'system:config',name:'SKILL.md',path:'/skills/system/config/SKILL.md',relativePath:'SKILL.md',resolvedPath:'/skills/system/config/SKILL.md',kind:'text',content:'Keep this preview',size:17})
  const props = {sectionClass:'settings-section',skills:snapshot,onMoveDirectory:vi.fn(),onRefresh:vi.fn(),onUpdateDirectory:vi.fn(),onRemoveDirectory:vi.fn(),onUpdateAvailability:vi.fn()}
  const view=render(<SkillsSettings actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} />)
  await openGroup(screen.getByRole('button',{name:/^settings\.skill_group_all/}))
  await userEvent.click(screen.getByRole('button',{name:'settings.skill_expand:config'}))
  await userEvent.click(screen.getByRole('button',{name:'SKILL.md'}))
  expect(await screen.findByText('Keep this preview')).toBeInTheDocument()
  view.rerender(<SkillsSettings actionsTarget={null} onAddDirectory={vi.fn()} onImport={vi.fn()} {...props} skills={{...snapshot, skills:snapshot.skills.map(skill=>({...skill,description:'Refreshed'}))}} />)
  expect(screen.getByText('Keep this preview')).toBeInTheDocument()
  expect(within(view.container.querySelector('.settings-skill-tree') as HTMLElement).getByRole('button', { name: 'SKILL.md' })).toBeInTheDocument()
})
