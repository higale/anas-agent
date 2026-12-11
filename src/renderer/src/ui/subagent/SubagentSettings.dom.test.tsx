import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { defaultCapabilities } from '@shared/agentCapabilities'
import type { SubagentRootSummary } from '@shared/subagentPackages'
import type { AppConfigSnapshot, SubagentConfig } from '@shared/types'
import type { PackageFilePreview } from '@shared/packageFiles'
import { SubagentSettings } from './SubagentSettings'
import { subagentToDraft } from './subagentDraft'
import { notice } from '../notice'
import { fixtureKey } from '../../../../test/resourceFixtures'

vi.mock('../notice', () => ({ notice: { error: vi.fn() } }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, values?: { name: string }) => values?.name ? `${key} ${values.name}` : key }) }))
vi.mock('./SubagentEditor', () => ({ SubagentEditor: ({ draft }: any) => <div>Editor: {draft.name}</div> }))
vi.mock('../CodeFileEditor', () => ({ CodeFileEditor: ({ content, onChange }: { content: string; onChange?(text: string): void }) => onChange
  ? <textarea aria-label="Code" defaultValue={content} onChange={event => onChange(event.target.value)} /> : <pre>{content}</pre> }))
const agents: SubagentConfig[] = [
  { id: 'builtin', index: 0, directory: '/data/subagents/builtin', name: 'builtin', enabled: true, builtIn: true, description: 'Built in', systemPrompt: 'Help', capabilities: defaultCapabilities },
  { id: 'reporter', index: 1, directory: '/external/reporter', name: 'reporter', enabled: true, builtIn: false, description: 'Reports', systemPrompt: 'Read', capabilities: defaultCapabilities }
]
function api() {
  let roots: SubagentRootSummary[] = [
    { id: 'system', kind: 'system', path: '/data/subagents', name: 'System', available: true, agentIds: ['builtin'], errors: [] },
    { id: 'user', kind: 'user', path: '/data/subagents', name: 'User', available: true, agentIds: [], errors: [] },
    { id: 'external', kind: 'external', path: '/external', name: 'Shared agents', available: true, agentIds: ['reporter'], errors: [] }
  ]
  const preview: PackageFilePreview = { name: 'PROMPT.md', relativePath: 'PROMPT.md', path: '/external/reporter/PROMPT.md', resolvedPath: '/external/reporter/PROMPT.md', kind: 'text', size: 4, content: 'Read prompt', revision: 'old', editable: true }
  const config = {
    subagentResources: vi.fn(async (_id: string): Promise<import('@shared/packageResources').PackageResourceCatalog> => ({ skills: { roots: [], skills: [] }, tools: [] })),
    listSubagentRoots: vi.fn(async () => [...roots]), addSubagentDirectory: vi.fn(async () => true),
    updateSubagentDirectory: vi.fn(async (id: string, update: any) => { roots = update.remove ? roots.filter(root => root.id !== id) : roots.map(root => root.id === id ? { ...root, id: update.id ?? root.id, name: update.name ?? root.name } : root) }),
    listSubagentFiles: vi.fn(async () => [preview]), readSubagentFile: vi.fn(async () => preview),
    saveSubagentFile: vi.fn(async () => ({ ...preview, content: 'Saved prompt', revision: 'new' }))
  }
  Object.defineProperty(window, 'gale', { configurable: true, value: { config, files: { showItemInFolder: vi.fn() } } })
  return config
}
function harness(items = agents) {
  const onRefresh = vi.fn(async () => {}), onMove = vi.fn(), onDelete = vi.fn()
  let publishConfig!: (next?: SubagentConfig[]) => void
  function Harness() {
    const [catalog, setCatalog] = useState(items)
    publishConfig = (next = items) => setCatalog([...next])
    const [selected, setSelected] = useState(items[0])
    const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null)
    return <><header><div ref={setActionsTarget} /></header><SubagentSettings actionsTarget={actionsTarget} config={{ subagents: catalog } as AppConfigSnapshot} draft={subagentToDraft(selected)} draftSession={selected.index} identityPending={false} editingIndex={selected.index}
      listRef={{ current: null }} mcpStatus={undefined} runtimeToolStatus={undefined} sectionClass="settings" skills={undefined}
      onRefresh={onRefresh} onAdd={vi.fn()} onAutosizeInput={vi.fn()} onDelete={onDelete} onMove={onMove} onUpdate={vi.fn()}
      onEdit={async index => { setSelected(items[index]) }} /></>
  }
  const rendered = render(<Harness />)
  return { ...rendered, onRefresh, onMove, onDelete, publishConfig: (next?: SubagentConfig[]) => publishConfig(next), tree: within(rendered.container.querySelector('.ui-list-pane')!) }
}

describe('subagent source tree', () => {
  it('marks collapsed roots for package resource failures and clears ancestors after correction', async () => {
    const config = api()
    config.subagentResources.mockImplementation(async id => ({ skills: { roots: [], skills: [] }, tools: [],
      loadErrors: id === 'reporter' ? [{ path: '/external/reporter/skills/guide/SKILL.md', message: 'Missing description' }] : [] }))
    const { tree } = harness()
    const source = await tree.findByRole('button', { name: /^Shared agents/ })
    await waitFor(() => expect(source).toHaveTextContent('settings.error'))
    expect(tree.getByRole('button', { name: /^settings.subagent_group_all/ })).toHaveTextContent('settings.error')
    expect(tree.getByRole('button', { name: /^settings.skill_group_system/ })).not.toHaveTextContent('settings.error')
    await userEvent.click(within(source.parentElement!).getByRole('button', { expanded: false }))
    expect(tree.getByRole('button', { name: 'reporter' })).toHaveTextContent('settings.error')
    config.subagentResources.mockResolvedValue({ skills: { roots: [], skills: [] }, tools: [] })
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(source).not.toHaveTextContent('settings.error'))
    expect(tree.getByRole('button', { name: /^settings.subagent_group_all/ })).not.toHaveTextContent('settings.error')
  })

  it('isolates definition errors from healthy files and selects unreadable packages individually', async () => {
    const config = api(), roots = await config.listSubagentRoots()
    roots[2].errors = [{ path: '/external/reporter/AGENT.json', packageId: 'reporter', message: 'Invalid skill selection' },
      { path: '/external/broken', message: 'Invalid JSON' }]
    config.listSubagentRoots.mockResolvedValue(roots)
    const view = harness()
    await userEvent.click(await view.tree.findByRole('button', { name: 'settings.package_group_expand Shared agents' }))
    await userEvent.click(view.tree.getByRole('button', { name: 'reporter', pressed: false }))
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('Invalid skill selection')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'settings.package_edit_file AGENT.json' }))
    expect(config.readSubagentFile).toHaveBeenCalledWith('reporter', 'AGENT.json')
    await screen.findByRole('dialog')
    await userEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    await userEvent.click(view.tree.getByRole('button', { name: 'settings.package_group_expand reporter' }))
    await userEvent.click(view.tree.getByRole('button', { name: 'PROMPT.md' }))
    expect(await screen.findByText('Read prompt')).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await userEvent.click(view.tree.getByRole('button', { name: /^broken/, pressed: false }))
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid JSON')
    expect(screen.queryByText('Invalid skill selection')).not.toBeInTheDocument()
    vi.mocked(window.gale.files.showItemInFolder).mockResolvedValue('')
    await userEvent.click(screen.getByRole('button', { name: 'chat.show_in_folder' }))
    expect(window.gale.files.showItemInFolder).toHaveBeenCalledWith('/external/broken')
  })

  it('resets detail scrolling between subagents but preserves it after catalog updates', async () => {
    api()
    const registered = agents.map(agent => ({ ...agent, key: fixtureKey(agent.id!) }))
    const view = harness(registered)
    await userEvent.click(await view.tree.findByRole('button', { name: 'settings.package_group_expand Shared agents' }))
    const editor = view.container.querySelector<HTMLElement>('.ui-editor')!
    fireEvent.scroll(editor, { target: { scrollTop: 300 } })
    await userEvent.click(view.tree.getByRole('button', { name: /^reporter/, pressed: false }))
    await screen.findByText('Editor: reporter')
    expect(editor.scrollTop).toBe(0)
    fireEvent.scroll(editor, { target: { scrollTop: 180 } })
    act(() => view.publishConfig(registered.map(agent => ({ ...agent, description: 'Updated description' }))))
    expect(editor.scrollTop).toBe(180)
    await userEvent.click(view.tree.getByRole('button', { name: 'settings.package_group_expand settings.skill_group_system' }))
    await userEvent.click(view.tree.getByRole('button', { name: /^builtin/, pressed: false }))
    await screen.findByText('Editor: builtin')
    expect(editor.scrollTop).toBe(0)
  })

  it('keeps a newer automatic source catalog when an older manual refresh finishes later', async () => {
    const config = api()
    const original = await config.listSubagentRoots()
    const newest = original.map(root => root.id === 'external' ? { ...root, name: 'New library', path: '/new' } : root)
    let finish!: (roots: SubagentRootSummary[]) => void
    config.listSubagentRoots.mockClear()
    config.listSubagentRoots.mockResolvedValueOnce(original)
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce(newest)
      .mockRejectedValueOnce(new Error('Temporary read failure'))
    const view = harness()
    await screen.findByRole('button', { name: /^Shared agents/, pressed: false })
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(config.listSubagentRoots).toHaveBeenCalledTimes(2))
    act(() => view.publishConfig(agents.map(agent => agent.id === 'reporter' ? { ...agent, directory: '/new/reporter' } : agent)))
    await screen.findByRole('button', { name: /^New library/, pressed: false })
    await act(async () => finish(original))
    await waitFor(() => expect(notice.error).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: /^New library/, pressed: false })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Shared agents/, pressed: false })).not.toBeInTheDocument()
  })

  it('acknowledges a saved file when its catalog refresh fails and uses the new revision for the next edit', async () => {
    const config = api()
    const view = harness()
    await userEvent.click(await view.tree.findByRole('button', { name: 'settings.package_group_expand Shared agents' }))
    await userEvent.click(view.tree.getByRole('button', { name: 'settings.package_group_expand reporter' }))
    await userEvent.click(await view.tree.findByRole('button', { name: 'PROMPT.md' }))
    await userEvent.click(await screen.findByRole('button', { name: 'common.edit' }))
    view.onRefresh.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Catalog unavailable'))
    fireEvent.change(screen.getByRole('textbox', { name: 'Code' }), { target: { value: 'Saved prompt' } })
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(notice.error).toHaveBeenCalledWith(expect.stringContaining('Catalog unavailable'), expect.anything())
    expect(config.saveSubagentFile).toHaveBeenCalledExactlyOnceWith('reporter', 'PROMPT.md', { content: 'Saved prompt', revision: 'old', resolvedPath: '/external/reporter/PROMPT.md' })
    expect(screen.getByText('Saved prompt')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Code' }), { target: { value: 'Next edit' } })
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(config.saveSubagentFile).toHaveBeenCalledTimes(2)
    expect(config.saveSubagentFile).toHaveBeenLastCalledWith('reporter', 'PROMPT.md', { content: 'Next edit', revision: 'new', resolvedPath: '/external/reporter/PROMPT.md' })
  })

  it.each(['success', 'failure'])('blocks file editing during refresh and releases it after %s', async outcome => {
    api()
    const view = harness()
    await userEvent.click(await view.tree.findByRole('button', { name: 'settings.package_group_expand Shared agents' }))
    async function openFile() {
      await userEvent.click(view.tree.getByRole('button', { name: 'settings.package_group_expand reporter' }))
      await userEvent.click(await view.tree.findByRole('button', { name: 'PROMPT.md' }))
      return screen.findByRole('button', { name: 'common.edit' })
    }
    const edit = await openFile()
    let finish!: () => void, fail!: (reason: Error) => void
    view.onRefresh.mockImplementationOnce(() => new Promise<void>((resolve, reject) => { finish = resolve; fail = reject }))
    const refresh = view.tree.getByRole('button', { name: 'common.refresh' })
    await userEvent.click(refresh)
    await waitFor(() => expect(view.onRefresh).toHaveBeenCalledOnce())
    expect(refresh).toBeDisabled()
    expect(edit.closest('[inert]')).not.toBeNull()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await act(async () => { if (outcome === 'failure') fail(new Error('Refresh failed')); else finish() })
    await waitFor(() => expect(refresh).toBeEnabled())
    expect(view.container.querySelector('.ui-editor')).not.toHaveAttribute('inert')
    if (outcome === 'failure') {
      expect(notice.error).toHaveBeenCalled()
      await userEvent.click(refresh)
      await waitFor(() => expect(view.onRefresh).toHaveBeenCalledTimes(3))
      await waitFor(() => expect(refresh).toBeEnabled())
    }
    await userEvent.click(await openFile())
    fireEvent.change(screen.getByRole('textbox', { name: 'Code' }), { target: { value: 'Unsaved draft' } })
    await userEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    const confirmation = screen.getByRole('alertdialog')
    expect(confirmation).toHaveTextContent('settings.file_discard_hint')
    await userEvent.click(within(confirmation).getByRole('button', { name: 'common.cancel' }))
    expect(screen.getByRole('textbox', { name: 'Code' })).toHaveValue('Unsaved draft')
  })

  it.each((['directory change', 'refresh'] as const).flatMap(change => ['success', 'failure'].map(outcome => ({ change, outcome }))))('ignores a late file tree $outcome after $change', async ({ change, outcome }) => {
    const config = api()
    let finish!: (files: PackageFilePreview[]) => void, fail!: (reason: Error) => void
    config.listSubagentFiles.mockImplementationOnce(() => new Promise((resolve, reject) => { finish = resolve; fail = reject }))
    const view = harness()
    await userEvent.click(await view.tree.findByRole('button', { name: 'settings.package_group_expand Shared agents' }))
    await userEvent.click(view.tree.getByRole('button', { name: 'settings.package_group_expand reporter' }))
    await waitFor(() => expect(config.listSubagentFiles).toHaveBeenCalledOnce())
    if (change === 'directory change') await act(async () => view.publishConfig(agents.map(agent => agent.id === 'reporter' ? { ...agent, directory: '/new/reporter' } : agent)))
    else {
      await userEvent.click(view.tree.getByRole('button', { name: 'common.refresh' }))
      await waitFor(() => expect(view.onRefresh).toHaveBeenCalledTimes(2))
      await waitFor(() => expect(view.tree.getByRole('button', { name: 'common.refresh' })).toBeEnabled())
    }
    await act(async () => {
      if (outcome === 'failure') fail(new Error('Old package unavailable'))
      else finish([{ name: 'OLD.md', path: '/external/reporter/OLD.md', resolvedPath: '/external/reporter/OLD.md', relativePath: 'OLD.md', kind: 'text', size: 0, content: '' }])
    })
    expect(view.tree.queryByRole('button', { name: 'OLD.md' })).not.toBeInTheDocument()
    expect(notice.error).not.toHaveBeenCalled()
  })

  it.each(['name'] as const)('keeps the selected directory and inputs mounted through delayed %s saves and config refreshes', async field => {
    const config = api()
    let roots = await config.listSubagentRoots()
    let finishUpdate!: () => void, finishRead!: () => void
    const saving = new Promise<void>(resolve => { finishUpdate = resolve })
    const reading = new Promise<void>(resolve => { finishRead = resolve })
    let committed = false
    config.updateSubagentDirectory.mockImplementation(async (id, update) => {
      await saving
      roots = roots.map(root => root.id === id ? { ...root, ...update } : root)
      committed = true
    })
    config.listSubagentRoots.mockImplementation(async () => { if (committed) await reading; return roots })
    const view = harness()
    view.onRefresh.mockImplementation(async () => view.publishConfig())
    await userEvent.click(await view.tree.findByRole('button', { name: /^Shared agents/ }))
    await userEvent.click(view.tree.getByRole('button', { name: 'settings.package_group_expand Shared agents' }))
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    const input = screen.getByRole('textbox', { name: `resource.${field}` })
    const editor = view.container.querySelector('.settings-detail-heading')
    const list = screen.getByRole('list', { name: 'settings.subagents' })
    await userEvent.clear(input)
    await userEvent.type(input, 'updated{Enter}')
    await waitFor(() => expect(config.updateSubagentDirectory).toHaveBeenCalledOnce())
    expect(input).toBeEnabled()
    expect(input).toHaveAttribute('readonly')
    expect(list).toHaveAttribute('inert')
    const calls = config.listSubagentRoots.mock.calls.length
    expect(within(list).getByRole('button')).toBeEnabled()
    expect(view.tree.getByRole('button', { name: 'common.refresh' })).toBeEnabled()
    await userEvent.click(within(list).getByRole('button'))
    await userEvent.click(view.tree.getByRole('button', { name: 'common.refresh' }))
    expect(config.listSubagentRoots).toHaveBeenCalledTimes(calls)
    expect(screen.getByRole('textbox', { name: `resource.${field}` })).toBe(input)
    await act(async () => finishUpdate())
    await waitFor(() => expect(config.listSubagentRoots.mock.calls.length).toBeGreaterThan(calls))
    expect(screen.getByRole('textbox', { name: `resource.${field}` })).toBe(input)
    expect(screen.getByRole('list', { name: 'settings.subagents' })).toBe(list)
    await act(async () => finishRead())
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
    expect(screen.queryByRole('textbox', { name: `resource.${field}` })).not.toBeInTheDocument()
    expect(input).toHaveValue('updated')
    expect(view.container.querySelector('.settings-detail-heading')).toBe(editor)
    expect(screen.getByRole('list', { name: 'settings.subagents' })).toBe(list)
    expect(list).not.toHaveAttribute('inert')
    const name = field === 'name' ? 'updated' : 'Shared agents'
    expect(view.tree.getByRole('button', { name: `settings.package_group_collapse ${name}` })).toHaveAttribute('aria-expanded', 'true')
    expect(view.tree.getByRole('button', { name: new RegExp(`^${name}`) })).toHaveAttribute('aria-pressed', 'true')
  })

  it('ignores a directory read started before a successful name change', async () => {
    const config = api()
    const oldRoots = await config.listSubagentRoots()
    const view = harness()
    await userEvent.click(await view.tree.findByRole('button', { name: /^Shared agents/ }))
    let finishOldRead!: (roots: SubagentRootSummary[]) => void
    const calls = config.listSubagentRoots.mock.calls.length
    config.listSubagentRoots.mockImplementationOnce(() => new Promise(resolve => { finishOldRead = resolve }))
    await act(async () => view.publishConfig())
    await waitFor(() => expect(config.listSubagentRoots).toHaveBeenCalledTimes(calls + 1))
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    const input = screen.getByRole('textbox', { name: 'resource.name' })
    await userEvent.clear(input)
    await userEvent.type(input, 'updated{Enter}')
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
    expect(screen.queryByRole('textbox', { name: 'resource.name' })).not.toBeInTheDocument()
    await act(async () => finishOldRead(oldRoots))
    expect(screen.queryByRole('textbox', { name: 'resource.name' })).not.toBeInTheDocument()
    expect(input).toHaveValue('updated')
    expect(view.tree.getByRole('button', { name: /^updated/ })).toHaveAttribute('aria-pressed', 'true')
  })

  it.each(['config', 'roots'] as const)('keeps a confirmed directory name when the following %s refresh fails', async target => {
    const config = api()
    const view = harness()
    await userEvent.click(await view.tree.findByRole('button', { name: /^Shared agents/ }))
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    const input = screen.getByRole('textbox', { name: 'resource.name' })
    if (target === 'config') view.onRefresh.mockResolvedValueOnce().mockRejectedValueOnce(new Error('Refresh unavailable'))
    else {
      const update = config.updateSubagentDirectory.getMockImplementation()!
      config.updateSubagentDirectory.mockImplementationOnce(async (id, values) => {
        await update(id, values)
        config.listSubagentRoots.mockRejectedValueOnce(new Error('Refresh unavailable'))
      })
    }
    await userEvent.clear(input)
    await userEvent.type(input, 'updated{Enter}')
    await waitFor(() => expect(notice.error).toHaveBeenCalled())
    await act(async () => {})
    expect(screen.queryByRole('textbox', { name: 'resource.name' })).not.toBeInTheDocument()
    expect(input).toHaveValue('updated')
    expect(input).not.toHaveAttribute('readonly')
    expect(view.tree.getByRole('button', { name: /^updated/ })).toHaveAttribute('aria-pressed', 'true')
    expect(config.updateSubagentDirectory).toHaveBeenCalledOnce()
  })

  it('preserves rejected directory drafts for retry and clears them when selecting another directory', async () => {
    const config = api()
    const roots = await config.listSubagentRoots()
    roots.push({ id: 'other', kind: 'external', path: '/other', name: 'Other', available: true, agentIds: [], errors: [] })
    config.listSubagentRoots.mockResolvedValue(roots)
    let fail!: () => void
    const pending = new Promise<void>(resolve => { fail = resolve })
    config.updateSubagentDirectory.mockImplementationOnce(async () => { await pending; throw new Error('Directory update rejected') })
    const { tree } = harness()
    await userEvent.click(await tree.findByRole('button', { name: /^Shared agents/ }))
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    const input = screen.getByRole('textbox', { name: 'resource.name' })
    await userEvent.clear(input)
    await userEvent.type(input, 'updated{Enter}')
    expect(input).toBeEnabled()
    expect(input).toHaveAttribute('readonly')
    await act(async () => fail())
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
    expect(input).toHaveValue('updated')
    expect(screen.getByRole('textbox', { name: 'resource.name' })).toBe(input)
    expect(notice.error).toHaveBeenLastCalledWith('resource.save_failed', { description: 'Directory update rejected' })
    await userEvent.click(tree.getByRole('button', { name: /^Other/ }))
    expect(screen.queryByRole('textbox', { name: 'resource.name' })).not.toBeInTheDocument()
    await userEvent.click(tree.getByRole('button', { name: /^Shared agents/ }))
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    const retry = screen.getByRole('textbox', { name: 'resource.name' })
    expect(retry).toHaveValue('Shared agents')
    config.listSubagentRoots.mockImplementation(async () => roots.map(root => root.id === 'external' ? { ...root, name: 'updated' } : root))
    await userEvent.clear(retry)
    await userEvent.type(retry, 'updated{Enter}')
    await waitFor(() => expect(retry).not.toHaveAttribute('readonly'))
    expect(config.updateSubagentDirectory).toHaveBeenLastCalledWith('external', { id: 'external', name: 'updated' })
    expect(screen.queryByRole('textbox', { name: 'resource.name' })).not.toBeInTheDocument()
  })

  it('ignores a delayed catalog failure after leaving settings', async () => {
    const config = api()
    let rejectRead!: (reason: Error) => void
    config.listSubagentRoots.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectRead = reject }))
    const { unmount } = harness()
    unmount()
    await act(async () => rejectRead(new Error('Catalog unavailable')))
    expect(notice.error).not.toHaveBeenCalled()
  })

  it('routes sidebar actions to the selected group or Agent and disables them for files and built-ins', async () => {
    const config = api()
    const roots = await config.listSubagentRoots()
    roots[2].agentIds.push('reviewer')
    config.listSubagentRoots.mockResolvedValue([...roots, { id: 'other', kind: 'external', path: '/other', name: 'Other', available: true, agentIds: [], errors: [] }])
    const { tree, container, onMove, onDelete } = harness([...agents, { ...agents[1], index: 2, id: 'reviewer', name: 'reviewer' }])
    const up = tree.getByRole('button', { name: 'common.move_up' }), down = tree.getByRole('button', { name: 'common.move_down' })
    expect(up).toBeDisabled(); expect(down).toBeDisabled()
    expect(tree.getByRole('button', { name: 'settings.subagent_delete' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'settings.subagent_import_package' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'settings.add_subagent_directory' })).toBeEnabled()
    await userEvent.click(await tree.findByRole('button', { name: /^Shared agents/ }))
    expect(screen.getByRole('button', { name: 'settings.subagent_import_package' })).toBeEnabled()
    expect(up).toBeDisabled(); expect(down).toBeEnabled()
    expect(tree.getByRole('button', { name: 'settings.remove_subagent_directory' })).toBeEnabled()
    await userEvent.click(down)
    await waitFor(() => expect(config.updateSubagentDirectory).toHaveBeenCalledWith('external', { direction: 1 }))
    await waitFor(() => expect(down).toBeEnabled())
    await userEvent.click(tree.getByRole('button', { name: 'settings.package_group_expand Shared agents' }))
    await userEvent.click(tree.getByRole('button', { name: 'reporter' }))
    expect(up).toBeDisabled(); expect(down).toBeEnabled()
    await userEvent.click(down)
    await waitFor(() => expect(onMove).toHaveBeenCalledWith(1))
    await waitFor(() => expect(tree.getByRole('button', { name: 'settings.subagent_delete' })).toBeEnabled())
    await userEvent.click(tree.getByRole('button', { name: 'settings.subagent_delete' }))
    expect(onDelete).toHaveBeenCalledOnce()
    expect(config.updateSubagentDirectory).toHaveBeenCalledTimes(1)
    const detail = within(container.querySelector('.settings-skill-viewer')!)
    expect(detail.queryByRole('button', { name: 'common.move_down' })).not.toBeInTheDocument()
    expect(detail.queryByRole('button', { name: 'settings.subagent_delete' })).not.toBeInTheDocument()
    await userEvent.click(tree.getByRole('button', { name: 'settings.package_group_expand reporter' }))
    await userEvent.click(await tree.findByRole('button', { name: 'PROMPT.md' }))
    expect(up).toBeDisabled(); expect(down).toBeDisabled()
    expect(tree.getByRole('button', { name: 'settings.subagent_delete' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'settings.subagent_import_package' })).toBeEnabled()
    await userEvent.click(tree.getByRole('button', { name: 'settings.package_group_expand settings.skill_group_system' }))
    await userEvent.click(tree.getByRole('button', { name: 'builtin' }))
    expect(up).toBeDisabled(); expect(down).toBeDisabled()
    expect(tree.getByRole('button', { name: 'settings.subagent_delete' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'settings.subagent_import_package' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'settings.add_subagent_directory' })).toBeEnabled()
  })

  it('shows sources, updates display names and requires confirmation before removing the source reference', async () => {
    const config = api()
    const { tree, onRefresh } = harness()
    await userEvent.click(await tree.findByRole('button', { name: /^Shared agents/ }))
    expect(screen.getByText('/external', { exact: true })).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    const input = screen.getByRole('textbox', { name: 'resource.name' })
    await userEvent.clear(input); await userEvent.type(input, 'Team'); await userEvent.tab()
    await waitFor(() => expect(config.updateSubagentDirectory).toHaveBeenCalledWith('external', { id: 'external', name: 'Team' }))
    expect(onRefresh.mock.invocationCallOrder[0]).toBeLessThan(config.updateSubagentDirectory.mock.invocationCallOrder[0])
    await waitFor(() => expect(screen.getByRole('button', { name: 'settings.remove_subagent_directory' })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: 'settings.remove_subagent_directory' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'settings.remove_subagent_directory_title Team' })
    expect(within(dialog).getByText('settings.remove_subagent_directory_description')).toBeVisible()
    expect(config.updateSubagentDirectory).not.toHaveBeenCalledWith('external', { remove: true })
    await userEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(tree.getByRole('button', { name: /^Team/ })).toBeVisible()
    expect(config.updateSubagentDirectory).not.toHaveBeenCalledWith('external', { remove: true })
    await userEvent.click(tree.getByRole('button', { name: 'settings.remove_subagent_directory' }))
    onRefresh.mockClear()
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.remove' }))
    await waitFor(() => expect(config.updateSubagentDirectory).toHaveBeenCalledWith('external', { remove: true }))
    expect(onRefresh.mock.invocationCallOrder[0]).toBeLessThan(config.updateSubagentDirectory.mock.invocationCallOrder[1])
    await waitFor(() => expect(tree.queryByRole('button', { name: /^Team/ })).not.toBeInTheDocument())
    expect(config.saveSubagentFile).not.toHaveBeenCalled()
  })

  it('starts collapsed and unselected, reveals overview selections, and saves files after pending settings', async () => {
    const config = api()
    const { tree, onRefresh } = harness()
    await tree.findByRole('button', { name: /^Shared agents/ })
    expect(screen.getByText('settings.select_subagent_tree_item')).toBeVisible()
    expect(tree.getAllByRole('button', { expanded: false })).toHaveLength(4)
    expect(tree.queryByRole('button', { expanded: true })).not.toBeInTheDocument()
    expect(tree.queryByRole('button', { pressed: true })).not.toBeInTheDocument()
    expect(tree.queryByRole('button', { name: 'reporter' })).not.toBeInTheDocument()
    await userEvent.click(tree.getByRole('button', { name: /^settings.subagent_group_all/ }))
    await userEvent.click(within(screen.getByRole('list', { name: 'settings.subagents' })).getByRole('button', { name: /^reporter/ }))
    expect(await tree.findByRole('button', { name: 'reporter' })).toHaveAttribute('aria-pressed', 'true')
    expect(tree.getByRole('button', { name: 'settings.package_group_collapse Shared agents' })).toHaveAttribute('aria-expanded', 'true')
    expect(await screen.findByText('Editor: reporter')).toBeVisible()
    await userEvent.click(tree.getByRole('button', { name: 'settings.package_group_expand reporter' }))
    await userEvent.click(await tree.findByRole('button', { name: 'PROMPT.md' }))
    expect(await screen.findByText('Read prompt')).toBeVisible()
    expect(screen.queryByText('Editor: reporter')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Code' }), { target: { value: 'Saved prompt' } })
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    await waitFor(() => expect(config.saveSubagentFile).toHaveBeenCalledWith('reporter', 'PROMPT.md', { content: 'Saved prompt', revision: 'old', resolvedPath: '/external/reporter/PROMPT.md' }))
    expect(onRefresh.mock.invocationCallOrder[0]).toBeLessThan(config.saveSubagentFile.mock.invocationCallOrder[0])
    expect(await screen.findByText('Saved prompt')).toBeVisible()
  })

  it('ignores a delayed file preview after selecting another Agent', async () => {
    const config = api()
    let resolveRead!: (value: PackageFilePreview) => void
    config.readSubagentFile.mockImplementationOnce(() => new Promise(resolve => { resolveRead = resolve }))
    const { tree } = harness()
    await userEvent.click(await tree.findByRole('button', { name: 'settings.package_group_expand settings.skill_group_system' }))
    await userEvent.click(tree.getByRole('button', { name: 'settings.package_group_expand builtin' }))
    await userEvent.click(await tree.findByRole('button', { name: 'PROMPT.md' }))
    await userEvent.click(tree.getByRole('button', { name: 'builtin' }))
    await act(async () => resolveRead({ name: 'PROMPT.md', relativePath: 'PROMPT.md', path: '/old', resolvedPath: '/old', content: 'Stale preview', kind: 'text', size: 0 }))
    expect(screen.queryByText('Stale preview')).not.toBeInTheDocument()
    expect(screen.getByText('Editor: builtin')).toBeVisible()
  })
})
