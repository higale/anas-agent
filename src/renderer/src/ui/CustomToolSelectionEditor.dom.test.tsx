import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { resolveToolSelection, type ToolPackage, type ToolRoot, type ToolSelection } from '@shared/toolPackages'
import { CustomToolSelectionEditor } from './CustomToolSelectionEditor'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
afterEach(() => vi.unstubAllGlobals())
const roots: ToolRoot[] = [
  { id: 'user', name: 'User', source: 'user', path: '/tools' },
  { id: 'project', name: 'Workspace', source: 'project', path: '/workspace/.agents/tools' }
]
function tool(root: ToolRoot, name: string): ToolPackage {
  return { id: `${root.id}:${name}`, rootId: root.id, rootName: root.name, source: root.source, name,
    directory: `${root.path}/${name}`, description: `Description of ${name}`, definition: {
      id: name, name, description: `Description of ${name}`, command: 'node tool.js {{args}}', inputSchema: {}, timeoutSeconds: 0, interactive: false
    } }
}
const tools = [tool(roots[0], 'format'), tool(roots[1], 'inspect')]
const toggle = (name: string) => screen.getByRole('checkbox', { name })

it('keeps empty directory policies, locks new tools and preserves package choices during external bulk edits', async () => {
  const changed = vi.fn()
  function Editor({ catalog }: { catalog: ToolPackage[] }) {
    const [value, setValue] = useState<ToolSelection>({ mode: 'custom', project: false, entries: ['owned:private'] })
    return <CustomToolSelectionEditor value={value} tools={catalog} roots={roots} excludedSources={['owned']} backgroundTools
      onChange={next => { setValue(next); changed(next) }} />
  }
  const view = render(<Editor catalog={[]} />)
  await userEvent.click(screen.getByRole('button', { name: 'custom_tools.title' }))
  const user = within(screen.getByRole('region', { name: 'settings.skill_group_user' }))
  await userEvent.click(user.getByRole('radio', { name: 'capabilities.all' }))
  view.rerender(<Editor catalog={tools} />)
  expect(toggle('User format')).toBeChecked()
  expect(toggle('User format')).toBeDisabled()
  expect(toggle('User format').closest('label')).not.toHaveAttribute('data-tooltip')
  expect(user.getByRole('button', { name: 'capabilities.clear_group_all' })).toBeDisabled()
  expect(toggle('Workspace inspect')).not.toBeChecked()
  const project = within(screen.getByRole('region', { name: 'project.local_tools' }))
  await userEvent.click(project.getByRole('button', { name: 'capabilities.select_group_all' }))
  expect(changed.mock.lastCall![0].entries).toEqual(['owned:private', tools[1].id])
  await userEvent.click(user.getByRole('radio', { name: 'capabilities.custom' }))
  expect(toggle('User format')).not.toBeChecked()
  expect(toggle('User format')).toBeEnabled()
  expect(toggle('Workspace inspect')).toBeChecked()
  await userEvent.click(toggle('User format'))
  for (const mode of ['off', 'all'] as const) {
    await userEvent.click(user.getByRole('radio', { name: `capabilities.${mode}` }))
    expect(toggle('User format')).toBeDisabled()
    expect(toggle('User format')).toHaveProperty('checked', mode === 'all')
    await userEvent.click(project.getByRole('button', { name: 'capabilities.clear_group_all' }))
    expect(changed.mock.lastCall![0].entries).toContain(tools[0].id)
    await userEvent.click(project.getByRole('button', { name: 'capabilities.select_group_all' }))
  }
  await userEvent.click(user.getByRole('radio', { name: 'capabilities.custom' }))
  expect(toggle('User format')).toBeChecked()
  expect(toggle('User format')).toBeEnabled()
})

it('lets a removed source policy be removed even with no saved individual tool IDs', async () => {
  const changed = vi.fn()
  render(<CustomToolSelectionEditor value={{ mode: 'custom', project: false, entries: [], sourceModes: { gone: 'all' } }} tools={[]} backgroundTools onChange={changed} />)
  await userEvent.click(screen.getByRole('button', { name: 'custom_tools.title' }))
  const missing = within(screen.getByRole('region', { name: 'capabilities.other_tools' }))
  await userEvent.click(missing.getByRole('button', { name: 'capabilities.remove_missing_group' }))
  expect(changed).toHaveBeenLastCalledWith({ mode: 'custom', project: false, entries: [], sourceModes: {} })
})

it.each(['all', 'custom', 'off'] as const)('manages expert tool directories through the shared controls in %s mode', async mode => {
  const add = vi.fn(), remove = vi.fn(), changed = vi.fn()
  const privateRoot: ToolRoot = { id: 'expert:reader:tool:0123456789abcdef', name: 'Private', source: 'expert', path: '/private/tools' }
  const offline: ToolRoot = { id: 'offline', name: 'Offline', source: 'expert', path: '/offline/tools', error: { code: 'path_not_found', path: '/offline/tools' } }
  const privateTool = tool(privateRoot, 'lookup')
  function Harness() {
    const [value, setValue] = useState<ToolSelection>({ mode, project: false, entries: [] })
    return <CustomToolSelectionEditor value={value} tools={[tools[0], privateTool]} roots={[roots[0], privateRoot, offline]} backgroundTools
      expertTools={{ onAddDirectories: add, onRemoveDirectory: remove }} onChange={next => { setValue(next); changed(next) }} />
  }
  render(<Harness />)
  await userEvent.click(screen.getByRole('button', { name: 'project.add_tool_directories' }))
  expect(add).toHaveBeenCalledOnce()
  expect(changed).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'custom_tools.title' }))
  const local = within(screen.getByRole('region', { name: privateRoot.path }))
  expect(local.getByText('settings.skill_group_expert - Private')).toBeVisible()
  expect(screen.getAllByRole('checkbox', { name: 'Private lookup' })).toHaveLength(1)
  const unavailable = within(screen.getByRole('region', { name: offline.path }))
  expect(unavailable.getByRole('button', { name: 'project.open_tools_folder' })).toBeDisabled()
  await userEvent.click(unavailable.getByRole('button', { name: 'project.remove_tool_directory' }))
  expect(remove).toHaveBeenCalledExactlyOnceWith(offline.path)
  expect(changed).not.toHaveBeenCalled()
  if (mode !== 'custom') {
    expect(local.getByRole('checkbox', { name: 'Private lookup' })).toBeDisabled()
    await userEvent.click(within(screen.getByRole('radiogroup', { name: 'custom_tools.title' })).getByRole('radio', { name: 'capabilities.custom' }))
  }
  expect(add).toHaveBeenCalledOnce()
  expect(local.getByRole('checkbox', { name: 'Private lookup' })).toBeEnabled()
  await userEvent.click(local.getByRole('checkbox', { name: 'Private lookup' }))
  expect(changed.mock.lastCall![0]).toMatchObject({ mode: 'custom', entries: expect.arrayContaining([privateTool.id]) })
  expect(screen.getByRole('region', { name: offline.path })).toHaveAccessibleDescription('custom_tools.load_error_path_not_found')
})

it('disables incomplete catalog selections while keeping the expert directory picker available', async () => {
  const add = vi.fn(), changed = vi.fn()
  render(<CustomToolSelectionEditor value={{ mode: 'custom', project: false, entries: ['pending:tool'] }} tools={[]} backgroundTools selectionPending
    expertTools={{ onAddDirectories: add, onRemoveDirectory: vi.fn() }} onChange={changed} />)
  await userEvent.click(screen.getByRole('button', { name: 'custom_tools.title' }))
  expect(screen.getByText('capabilities.loading')).toBeVisible()
  expect(toggle('capabilities.deleted')).toBeDisabled()
  for (const button of screen.getAllByRole('button', { name: /capabilities\.(select|clear)_group_all/ })) expect(button).toBeDisabled()
  expect(within(screen.getByRole('radiogroup', { name: 'custom_tools.title' })).getByRole('radio', { name: 'capabilities.all' })).toBeDisabled()
  await userEvent.click(toggle('capabilities.deleted'))
  expect(changed).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'project.add_tool_directories' }))
  expect(add).toHaveBeenCalledOnce()
})

it('applies group actions once, preserves other directories and never enables an invalid tool', async () => {
  const changed = vi.fn()
  const another = tool(roots[0], 'another')
  const broken = { ...tool(roots[0], 'broken'), definition: undefined, error: { code: 'invalid_json' as const, path: '/tools/broken/TOOL.json' } }
  function Harness() {
    const [value, setValue] = useState<ToolSelection>({ mode: 'custom', project: true, entries: [tools[1].id, another.id] })
    return <CustomToolSelectionEditor value={value} tools={[...tools, another, broken]} roots={roots} backgroundTools
      projectTools={{ onAddDirectories: vi.fn(), onRemoveDirectory: vi.fn() }}
      onChange={next => { setValue(next); changed(next) }} />
  }
  render(<Harness />)
  await userEvent.click(screen.getByRole('button', { name: 'custom_tools.title' }))
  const group = within(screen.getByRole('region', { name: 'settings.skill_group_user' }))
  const select = group.getByRole('button', { name: 'capabilities.select_group_all' })
  expect(group.getByRole('radio', { name: 'capabilities.custom' })).toBeChecked()
  expect(select).not.toHaveAttribute('aria-pressed')
  await userEvent.click(select)
  expect(changed).toHaveBeenCalledTimes(1)
  expect(toggle('User format')).toBeChecked()
  expect(toggle('User another')).toBeChecked()
  expect(toggle('User broken')).not.toBeChecked()
  expect(toggle('Workspace inspect')).toBeChecked()
  expect(select).toHaveAccessibleName('capabilities.clear_group_all')
  await userEvent.click(select)
  expect(changed).toHaveBeenCalledTimes(2)
  expect(toggle('User another')).not.toBeChecked()
  expect(select).toHaveAccessibleName('capabilities.select_group_all')
  expect(changed).toHaveBeenLastCalledWith({ mode: 'custom', project: true, entries: [tools[1].id] })
  const project = within(screen.getByRole('region', { name: roots[1].path }))
  await userEvent.click(project.getByRole('button', { name: 'capabilities.clear_group_all' }))
  expect(toggle('Workspace inspect')).not.toBeChecked()
  expect(toggle('User format')).not.toBeChecked()
  await userEvent.click(project.getByRole('button', { name: 'capabilities.select_group_all' }))
  expect(toggle('Workspace inspect')).toBeChecked()
  expect(toggle('User format')).not.toBeChecked()
})

it.each(['all', 'off'] as const)('omits subgroup bulk actions outside Custom mode: %s', async mode => {
  render(<CustomToolSelectionEditor value={{ mode, project: false, entries: [] }} tools={tools} roots={roots} backgroundTools onChange={vi.fn()} />)
  await userEvent.click(screen.getByRole('button', { name: 'custom_tools.title' }))
  expect(screen.queryByRole('button', { name: 'capabilities.select_group_all' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'capabilities.clear_group_all' })).toBeNull()
})

it('keeps project bulk actions disabled while its directory controls are locked', async () => {
  const changed = vi.fn()
  render(<CustomToolSelectionEditor value={{ mode: 'custom', project: false, entries: [] }} tools={tools} roots={roots} backgroundTools
    projectTools={{ disabled: true, onAddDirectories: vi.fn(), onRemoveDirectory: vi.fn() }} onChange={changed} />)
  await userEvent.click(screen.getByRole('button', { name: 'capabilities.select_group_all' }))
  expect(changed).toHaveBeenLastCalledWith({ mode: 'custom', project: false, entries: [tools[0].id] })
  changed.mockClear()
  await userEvent.click(screen.getByRole('button', { name: 'custom_tools.title' }))
  const project = within(screen.getByRole('region', { name: roots[1].path }))
  const select = project.getByRole('button', { name: 'capabilities.select_group_all' })
  expect(select).toBeDisabled()
  await userEvent.click(select)
  expect(changed).not.toHaveBeenCalled()
  expect(within(screen.getByRole('region', { name: 'settings.skill_group_user' })).getByRole('button', { name: 'capabilities.select_group_all' })).toBeEnabled()
})

it.each(['all', 'custom', 'off'] as const)('allows project directory management in every mode with empty and offline roots (%s)', async mode => {
  const add = vi.fn(), remove = vi.fn(), openDirectory = vi.fn().mockResolvedValue(undefined), changed = vi.fn()
  vi.stubGlobal('gale', { files: { openDirectory } })
  const offline: ToolRoot = { id: 'offline', name: 'Offline', source: 'project', path: '/offline', error: { code: 'path_not_found', path: '/offline' } }
  const view = render(<CustomToolSelectionEditor value={{ mode, project: false, entries: [] }} tools={[]} roots={[]} backgroundTools
    projectTools={{ onAddDirectories: add, onRemoveDirectory: remove }} onChange={changed} />)
  const disclosure = screen.getByRole('button', { name: 'custom_tools.title' })
  await userEvent.click(screen.getByRole('button', { name: 'project.add_tool_directories' }))
  expect(disclosure).toHaveAttribute('aria-expanded', 'false')
  await userEvent.click(disclosure)
  expect(add).toHaveBeenCalledOnce()
  expect(changed).not.toHaveBeenCalled()
  view.rerender(<CustomToolSelectionEditor value={{ mode, project: false, entries: [] }} tools={[tools[1]]} roots={[roots[1], offline]} backgroundTools
    projectTools={{ onAddDirectories: add, onRemoveDirectory: remove }} onChange={changed} />)
  expect(screen.queryByRole('button', { name: 'settings.skill_group_project' })).not.toBeInTheDocument()
  const liveGroup = within(screen.getByRole('region', { name: roots[1].path }))
  await userEvent.click(liveGroup.getByRole('button', { name: 'project.open_tools_folder' }))
  expect(openDirectory).toHaveBeenCalledExactlyOnceWith(roots[1].path)
  if (mode === 'custom') expect(toggle('Workspace inspect')).toBeEnabled()
  else expect(toggle('Workspace inspect')).toBeDisabled()
  const missing = within(screen.getByRole('region', { name: '/offline' }))
  expect(screen.getByRole('region', { name: '/offline' })).toHaveAccessibleDescription('custom_tools.load_error_path_not_found')
  expect(missing.getByRole('button', { name: 'project.open_tools_folder' })).toBeDisabled()
  await userEvent.click(missing.getByRole('button', { name: 'project.remove_tool_directory' }))
  expect(remove).toHaveBeenCalledExactlyOnceWith('/offline')
  expect(changed).not.toHaveBeenCalled()
})

it.each((['all', 'custom', 'off'] as const).flatMap(mode => ['editor', 'directory'].map(locked => ({ mode, locked }))))(
  'keeps directory mutations disabled by the $locked lock in $mode mode', async ({ mode, locked }) => {
    const add = vi.fn(), remove = vi.fn()
    render(<CustomToolSelectionEditor value={{ mode, project: false, entries: [] }} tools={[tools[1]]} roots={[roots[1]]}
      backgroundTools disabled={locked === 'editor'} projectTools={{ disabled: locked === 'directory', onAddDirectories: add, onRemoveDirectory: remove }} onChange={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.title' }))
    for (const label of ['project.add_tool_directories', 'project.remove_tool_directory']) {
      const button = screen.getByRole('button', { name: label })
      expect(button).toBeDisabled()
      await userEvent.click(button)
    }
    expect(add).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

it('shows all inner sources immediately and preserves selections when the top-level section folds', async () => {
  const openDirectory = vi.fn().mockResolvedValue(undefined), changed = vi.fn(), user = userEvent.setup()
  vi.stubGlobal('gale', { files: { openDirectory } })
  function Harness() {
    const [value, setValue] = useState<ToolSelection>({ mode: 'all', project: false, entries: [tools[1].id] })
    return <CustomToolSelectionEditor value={value} tools={tools} roots={roots} backgroundTools
      onChange={next => { setValue(next); changed(next) }} />
  }
  render(<Harness />)
  await user.click(screen.getByRole('button', { name: 'custom_tools.title' }))
  const userGroup = screen.getByRole('region', { name: 'settings.skill_group_user' })
  const projectGroup = screen.getByRole('region', { name: 'project.local_tools' })
  expect(userGroup).toBeVisible()
  expect(projectGroup).toBeVisible()
  expect(screen.queryByRole('button', { name: 'settings.skill_group_user' })).toBeNull()
  expect(screen.getAllByText('inspect')).toHaveLength(1)
  expect(screen.getByText('format').compareDocumentPosition(projectGroup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  for (const item of tools) {
    expect(toggle(`${item.rootName} ${item.name}`)).toBeChecked()
    expect(toggle(`${item.rootName} ${item.name}`)).toBeDisabled()
  }
  expect(changed).not.toHaveBeenCalled()
  await user.click(within(screen.getByRole('radiogroup', { name: 'custom_tools.title' })).getByRole('radio', { name: 'capabilities.custom' }))
  expect(toggle('User format')).not.toBeChecked()
  expect(toggle('Workspace inspect')).toBeChecked()
  expect(changed).toHaveBeenLastCalledWith({ mode: 'custom', project: false, entries: [tools[1].id] })
  await user.click(screen.getByRole('button', { name: 'custom_tools.title' }))
  expect(projectGroup).not.toBeVisible()
  await user.click(screen.getByRole('button', { name: 'custom_tools.title' }))
  expect(toggle('Workspace inspect')).toBeChecked()
  expect(screen.getByRole('radiogroup', { name: 'custom_tools.title' })).toBeVisible()
})

it('retains unavailable choices for removal and displays project root and package errors', async () => {
  const broken = { ...tools[0], definition: undefined, error: { code: 'invalid_json' as const, path: '/tools/format/TOOL.json' } }
  const failedRoot = { ...roots[1], error: { code: 'permission_denied' as const, path: roots[1].path } }
  const changed = vi.fn()
  function Harness() {
    const [value, setValue] = useState<ToolSelection>({ mode: 'custom', project: false, entries: [broken.id, 'gone:tool'] })
    return <CustomToolSelectionEditor value={value} tools={[broken]} roots={[roots[0], failedRoot]} backgroundTools
      onChange={next => { setValue(next); changed(next) }} />
  }
  render(<Harness />)
  for (const label of ['custom_tools.title']) await userEvent.click(screen.getByRole('button', { name: label }))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(toggle('User format')).toHaveAccessibleDescription('custom_tools.load_error_invalid_json')
  expect(toggle('User format').closest('label')).toHaveAttribute('data-tooltip', 'custom_tools.load_error_invalid_json')
  expect(screen.getByRole('region', { name: 'project.local_tools' })).toHaveAccessibleDescription(expect.stringContaining('custom_tools.load_error_permission_denied'))
  expect(screen.queryByRole('button', { name: 'gone:tool' })).not.toBeInTheDocument()
  await userEvent.click(toggle('capabilities.deleted'))
  expect(screen.queryByRole('checkbox', { name: 'capabilities.deleted' })).not.toBeInTheDocument()
  expect(toggle('User format')).toBeEnabled()
  await userEvent.click(toggle('User format'))
  expect(toggle('User format')).toBeDisabled()
  expect(changed.mock.lastCall![0].entries).toEqual([])
})

it.each([
  ['external', 'library', 'renamed-library', false],
  ['project', 'project:library', 'project:renamed-library', false],
  ['expert', 'expert:reader:tool:library', 'expert:reader:tool:renamed-library', false],
  ['external', 'library', 'renamed-library', true]
] as const)('groups references to removed tool sources (%s, %s → %s, subagent %s)', async (source, oldRootId, newRootId, subagent) => {
  const root: ToolRoot = { id: oldRootId, name: 'Reference library', source, path: '/reference' }
  const previous = tool(root, 'lookup')
  const initial: ToolSelection = { mode: 'custom', project: false, entries: [tools[0].id, previous.id, `${oldRootId}:second`] }
  const changed = vi.fn()
  function Editor({ currentRoot }: { currentRoot: ToolRoot }) {
    const [value, setValue] = useState(initial)
    const controls = { onAddDirectories: vi.fn(), onRemoveDirectory: vi.fn() }
    return <CustomToolSelectionEditor value={value} tools={[tools[0], tool(currentRoot, 'lookup')]} roots={[roots[0], currentRoot]} backgroundTools subagent={subagent}
      projectTools={source === 'project' ? controls : undefined} expertTools={source === 'expert' ? controls : undefined}
      onChange={next => { setValue(next); changed(next) }} />
  }
  const view = render(<Editor currentRoot={root} />)
  await userEvent.click(screen.getByRole('button', { name: 'custom_tools.title' }))
  const currentRoot = { ...root, id: newRootId }
  view.rerender(<Editor currentRoot={currentRoot} />)
  const missing = within(screen.getByRole('region', { name: 'capabilities.other_tools' }))
  expect(missing.getByText('capabilities.other_tools')).toBeVisible()
  expect(missing.getAllByRole('checkbox')).toHaveLength(2)
  expect(missing.getAllByRole('checkbox', { name: 'capabilities.deleted' })[0]).toBeChecked()
  expect(missing.getAllByRole('checkbox', { name: 'capabilities.deleted' })[0].closest('label')).not.toHaveAttribute('data-tooltip', expect.stringContaining(previous.id))
  expect(screen.queryByText(previous.id)).toBeNull()
  expect(screen.getByText('capabilities.other_tools')).toBeVisible()
  expect(toggle('Reference library lookup')).not.toBeChecked()
  expect(resolveToolSelection(initial, [tool(currentRoot, 'lookup')], subagent).entries).toEqual([])
  expect(changed).not.toHaveBeenCalled()
  await userEvent.click(missing.getByRole('button', { name: 'capabilities.clear_group_all' }))
  expect(screen.queryByRole('region', { name: 'capabilities.other_tools' })).toBeNull()
  expect(changed.mock.lastCall![0].entries).toEqual([tools[0].id])
})

it.each(['all', 'custom', 'off'] as const)('removes only the targeted missing tool group after choosing Custom from %s', async mode => {
  const changed = vi.fn()
  function Editor() {
    const [value, setValue] = useState<ToolSelection>({ mode, project: true,
      entries: [tools[0].id, 'expert:first:tool:docs:lookup', 'expert:first:tool:docs:second', 'expert:second:tool:docs:lookup'] })
    return <CustomToolSelectionEditor value={value} tools={[tools[0]]} roots={[roots[0]]} backgroundTools
      onChange={next => { setValue(next); changed(next) }} />
  }
  render(<Editor />)
  await userEvent.click(screen.getByRole('button', { name: 'custom_tools.title' }))
  const remove = within(screen.getAllByRole('region', { name: 'capabilities.other_tools' })[0]).getByRole('button', { name: 'capabilities.remove_missing_group' })
  if (mode !== 'custom') {
    expect(remove).toBeDisabled()
    await userEvent.click(remove)
    expect(changed).not.toHaveBeenCalled()
    await userEvent.click(within(screen.getByRole('radiogroup', { name: 'custom_tools.title' })).getByRole('radio', { name: 'capabilities.custom' }))
  }
  await userEvent.click(remove)
  expect(screen.getAllByRole('region', { name: 'capabilities.other_tools' })).toHaveLength(1)
  expect(changed.mock.lastCall![0]).toEqual({ mode: 'custom', project: true, entries: [tools[0].id, 'expert:second:tool:docs:lookup'] })
})

it('shows all entries as on in all mode while retaining availability warnings and custom choices', async () => {
  const duplicate = tool(roots[1], 'format')
  const disabled = { ...tool(roots[0], 'disabled'), enabled: false }
  const interactive = tool(roots[0], 'interactive')
  interactive.definition!.interactive = true
  const fixture = [tools[0], duplicate, disabled, interactive]
  const value: ToolSelection = { mode: 'all', entries: [], project: false }
  const changed = vi.fn()
  const view = render(<CustomToolSelectionEditor value={value} tools={fixture} roots={roots} backgroundTools={false} onChange={changed} />)
  for (const label of ['custom_tools.title']) await userEvent.click(screen.getByRole('button', { name: label }))
  expect(toggle('User format')).toBeChecked()
  expect(toggle('Workspace format')).toBeChecked()
  expect(toggle('Workspace format')).toHaveAccessibleDescription('custom_tools.shadowed_by')
  expect(screen.queryByText('custom_tools.shadowed')).toBeNull()
  expect(toggle('User disabled')).toBeChecked()
  expect(toggle('User disabled')).toBeDisabled()
  expect(toggle('User interactive')).toBeChecked()
  expect(toggle('User interactive')).toBeDisabled()
  expect(toggle('User disabled')).toHaveAccessibleDescription('capabilities.globally_disabled')
  expect(toggle('User disabled').closest('label')).toHaveAttribute('data-tooltip', 'capabilities.globally_disabled')
  expect(screen.queryByText('capabilities.inactive')).toBeNull()
  expect(toggle('User interactive')).toHaveAccessibleDescription('custom_tools.requires_background')
  expect(screen.getByText('custom_tools.requires_background')).not.toBeVisible()
  await userEvent.click(toggle('User disabled'))
  expect(changed).not.toHaveBeenCalled()
  for (const mode of ['off', 'custom'] as const) {
    view.rerender(<CustomToolSelectionEditor value={{ ...value, mode }} tools={fixture} roots={roots} backgroundTools={false} onChange={changed} />)
    expect(toggle('User disabled')).not.toBeChecked()
    expect(toggle('User interactive')).not.toBeChecked()
  }
})

it('keeps inherited project tools independent in subagent settings', async () => {
  const changed = vi.fn()
  const value: ToolSelection = { mode: 'custom', entries: [], project: false }
  render(<CustomToolSelectionEditor value={value} tools={tools} roots={roots} subagent backgroundTools onChange={changed} />)
  await userEvent.click(screen.getByRole('button', { name: 'custom_tools.title' }))
  expect(screen.queryByRole('button', { name: 'settings.skill_group_project' })).not.toBeInTheDocument()
  await userEvent.click(toggle('custom_tools.project_tools'))
  expect(changed).toHaveBeenLastCalledWith({ ...value, project: true })
})

it.each([false, true])('bulk selects the main tool section including project inheritance for a subagent: %s', async subagent => {
  const changed = vi.fn()
  function Editor() {
    const [value, setValue] = useState<ToolSelection>({ mode: 'custom', entries: [], project: false })
    return <CustomToolSelectionEditor value={value} tools={tools} roots={roots} subagent={subagent} backgroundTools
      onChange={next => { setValue(next); changed(next) }} />
  }
  render(<Editor />)
  const button = screen.getByRole('button', { name: 'capabilities.select_group_all' })
  await userEvent.click(button)
  expect(changed).toHaveBeenLastCalledWith({ mode: 'custom', entries: subagent ? [tools[0].id] : tools.map(tool => tool.id), project: subagent })
  await userEvent.click(button)
  expect(changed).toHaveBeenLastCalledWith({ mode: 'custom', entries: [], project: false })
})
