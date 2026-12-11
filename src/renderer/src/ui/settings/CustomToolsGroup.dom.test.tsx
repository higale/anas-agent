import { toolPackageFixture, selectedTools } from '../../../../test/toolPackageFixture'
import type { ToolLoadError, ToolPackage, ToolSnapshot } from '@shared/toolPackages'
import type { AppConfigSnapshot } from '@shared/types'
import { useState, type ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { customToolDefaults, type CustomToolDefinition, type CustomToolSave } from '@shared/customTools'
import { defaultCapabilities, type AgentCapabilities } from '@shared/agentCapabilities'
import { CustomToolsGroup as CustomToolsGroupContent } from './CustomToolsGroup'
import { CustomToolEditor } from './CustomToolEditor'
import { CapabilityEditor } from '../CapabilityEditor'
import { notice } from '../notice'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../plugins/usePlugins', () => ({ usePlugins: () => ({ plugins: [], error: undefined }) }))
vi.mock('../notice', () => ({ notice: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }))
vi.mock('../CodeFileEditor', () => ({ CodeFileEditor: ({ content, onChange }: { content: string; onChange?(value: string): void }) => onChange
  ? <textarea aria-label="Code" defaultValue={content} onChange={event => onChange(event.target.value)} />
  : <pre>{content}</pre> }))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const definition: CustomToolDefinition = { ...customToolDefaults, id: 'stable', name: 'submit_result', description: 'Submit data.', inputSchema: { type: 'object', properties: {} } }

let serverTools: ToolPackage[] = []
const toolApi = { get: vi.fn(async () => ({ roots: [{ id: 'user', name: 'User', source: 'user', path: '/tools' }], tools: serverTools })), refresh: vi.fn(async () => ({ customTools: serverTools })) }
beforeEach(() => { serverTools = []; vi.clearAllMocks(); vi.stubGlobal('gale', { tools: toolApi }) })
function Harness() {
  const [config, setConfig] = useState<AppConfigSnapshot | undefined>({ customTools: [] } as unknown as AppConfigSnapshot)
  return <CustomToolsGroup tools={config!.customTools} onConfigChange={setConfig} />
}

function CustomToolsGroup(props: ComponentProps<typeof CustomToolsGroupContent>) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  return <><header><div ref={setTarget} /></header><CustomToolsGroupContent {...props} actionsTarget={target} /></>
}

async function openGroup(button: HTMLElement): Promise<void> {
  await userEvent.click(button)
  const row = button.closest('.settings-skill-tree-root') as HTMLElement
  const toggle = within(row).queryByRole('button', { expanded: false })
  if (toggle) await userEvent.click(toggle)
}

const capabilityToggle = (name: string | RegExp) => screen.getByRole('checkbox', { name })

function openToolCapabilities() {
  fireEvent.click(screen.getByRole('button', { name: 'custom_tools.title' }))
}

describe('custom tool settings', () => {
  it('marks the source and all-tools rows for a child error before expanding either group', async () => {
    serverTools = [{ ...toolPackageFixture(definition), error: { code: 'invalid_json', path: '/tools/submit_result/TOOL.json' } }]
    render(<CustomToolsGroup tools={serverTools} onConfigChange={vi.fn()} />)
    const tree = within(document.querySelector('.ui-list-pane')!)
    await waitFor(() => expect(tree.getByRole('button', { name: /^custom_tools.all/ })).toHaveTextContent('settings.error'))
    expect(tree.getByRole('button', { name: /^settings.skill_group_user/ })).toHaveTextContent('settings.error')
  })

  it('resets detail scrolling between tools but preserves it after a catalog refresh', async () => {
    serverTools = [toolPackageFixture(definition), toolPackageFixture({ ...definition, id: 'second', name: 'second_tool' })]
    const view = render(<CustomToolsGroup tools={serverTools} onConfigChange={vi.fn()} />)
    const tree = within(view.container.querySelector('.ui-list-pane')!)
    await openGroup(await tree.findByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(tree.getByRole('button', { name: /^submit_result/, pressed: false }))
    const editor = view.container.querySelector<HTMLElement>('.ui-editor')!
    fireEvent.scroll(editor, { target: { scrollTop: 300 } })
    await userEvent.click(tree.getByRole('button', { name: /^second_tool/, pressed: false }))
    expect(editor.scrollTop).toBe(0)
    fireEvent.scroll(editor, { target: { scrollTop: 180 } })
    view.rerender(<CustomToolsGroup tools={[...serverTools]} onConfigChange={vi.fn()} />)
    await waitFor(() => expect(toolApi.get).toHaveBeenCalledTimes(2))
    expect(editor.scrollTop).toBe(180)
  })

  it('applies a delayed tool refresh without replacing newer settings or experts', async () => {
    const old = { customTools: [], settings: { language: 'old' }, experts: [{ id: 'old' }] } as unknown as AppConfigSnapshot
    const updatedTool = toolPackageFixture(definition)
    let finish!: (value: AppConfigSnapshot) => void
    const refresh = vi.fn(() => new Promise<AppConfigSnapshot>(resolve => { finish = resolve }))
    vi.stubGlobal('gale', { tools: { ...toolApi, refresh } })
    let change!: (value: AppConfigSnapshot) => void
    let latest: AppConfigSnapshot | undefined
    function ConfigHarness() {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(old)
      change = setConfig; latest = config
      return <CustomToolsGroup tools={config!.customTools} onConfigChange={setConfig} />
    }
    render(<ConfigHarness />)
    await screen.findByRole('button', { name: /^settings.skill_group_user/ })
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce())
    const newer = { ...old, settings: { ...old.settings, language: 'new' }, experts: [{ id: 'new' }] } as AppConfigSnapshot
    act(() => change(newer))
    await act(async () => finish({ ...old, customTools: [updatedTool] }))
    expect(latest?.settings).toEqual(newer.settings)
    expect(latest?.experts).toEqual(newer.experts)
    expect(latest?.customTools).toEqual([updatedTool])
  })

  it('does not publish a late post-save catalog over a newer source notification', async () => {
    const original: ToolPackage = { ...toolPackageFixture({ ...definition, id: 'user:submit_result', directory: '/tools/original' }), directory: '/tools/original' }
    const replacement: ToolPackage = { ...original, directory: '/tools/replacement', description: 'Replacement from notification',
      definition: { ...original.definition!, directory: '/tools/replacement', description: 'Replacement from notification' } }
    const roots: ToolSnapshot['roots'] = [{ id: 'user', source: 'user', name: 'User', path: '/tools' }]
    let snapshot: ToolSnapshot = { roots, tools: [original] }
    const get = vi.fn(async () => snapshot), refresh = vi.fn(async () => ({ customTools: snapshot.tools })), saveCustomTool = vi.fn().mockResolvedValue(original.id)
    const onConfigChange = vi.fn()
    vi.stubGlobal('gale', { tools: { get, refresh }, config: { saveCustomTool } })
    const view = render(<CustomToolsGroup tools={[original]} onConfigChange={onConfigChange} />)
    await userEvent.click(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(within(screen.getByRole('list')).getByRole('button', { name: /submit_result/ }))
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.edit_information' }))
    fireEvent.change(screen.getByLabelText('custom_tools.description'), { target: { value: 'Saved before source notification.' } })
    let finish!: (value: ToolSnapshot) => void
    get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('button', { name: 'common.save' })).toBeDisabled()
    snapshot = { roots, tools: [replacement] }
    view.rerender(<CustomToolsGroup tools={[replacement]} onConfigChange={onConfigChange} />)
    await waitFor(() => expect(get).toHaveBeenCalledTimes(3))
    await act(async () => finish({ roots, tools: [{ ...original, description: 'Old catalog must not replace the new one.' }] }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByText('Replacement from notification')).toBeVisible()
    expect(screen.queryByText('Old catalog must not replace the new one.')).not.toBeInTheDocument()
    expect(onConfigChange).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.edit_information' }))
    expect(screen.getByLabelText('custom_tools.description')).toHaveValue('Replacement from notification')
  })
  it('keeps the Tool deletion confirmation bound to its original package after a source notification', async () => {
    const tool = { ...toolPackageFixture({ ...definition, id: 'shared:submit_result', directory: '/source-a/submit_result' }), rootId: 'shared', source: 'external' as const, directory: '/source-a/submit_result' }
    let snapshot: ToolSnapshot = { roots: [{ id: 'shared', name: 'Shared', source: 'external', path: '/source-a' }], tools: [tool] }
    const get = vi.fn(async () => snapshot), deleteCustomTool = vi.fn().mockRejectedValue(new Error('This tool changed before deletion.'))
    vi.stubGlobal('gale', { tools: { get }, config: { deleteCustomTool } })
    const view = render(<CustomToolsGroup tools={[tool]} onConfigChange={vi.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: /^Shared/ }))
    await userEvent.click(within(screen.getByRole('list')).getByRole('button', { name: /submit_result/ }))
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.delete' }))
    const replacement = { ...tool, directory: '/source-b/submit_result', definition: { ...tool.definition!, directory: '/source-b/submit_result' } }
    snapshot = { roots: [{ ...snapshot.roots[0], path: '/source-b' }], tools: [replacement] }
    view.rerender(<CustomToolsGroup tools={[replacement]} onConfigChange={vi.fn()} />)
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.confirm' }))
    expect(deleteCustomTool).toHaveBeenCalledExactlyOnceWith(tool.id, { directory: tool.directory, definition: tool.definition, rootPath: '/source-a' })
    expect(notice.error).toHaveBeenCalledWith('This tool changed before deletion.', expect.anything())
    expect(screen.getByRole('button', { name: 'custom_tools.delete' })).toBeEnabled()
  })
  it.each(['source', 'definition', 'removed'] as const)('keeps the opening form baseline and its draft when a %s notification conflicts', async change => {
    const originalDefinition = { ...definition, id: 'shared:submit_result', directory: '/source-a/submit_result' }
    const original: ToolPackage = { ...toolPackageFixture(originalDefinition), rootId: 'shared', rootName: 'Shared', source: 'external', directory: originalDefinition.directory }
    const replacement: ToolPackage = { ...original, directory: change === 'source' ? '/source-b/submit_result' : original.directory,
      definition: { ...originalDefinition, directory: change === 'source' ? '/source-b/submit_result' : original.directory, description: 'Latest definition.' } }
    let snapshot: ToolSnapshot = { roots: [{ id: 'shared', name: 'Shared', source: 'external', path: '/source-a' }], tools: [original] }
    const get = vi.fn(async () => snapshot), saveCustomTool = vi.fn().mockRejectedValue(new Error('This tool or its source changed since editing began.'))
    vi.stubGlobal('gale', { tools: { get }, config: { saveCustomTool } })
    const view = render(<CustomToolsGroup tools={[original]} onConfigChange={vi.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: /^Shared/ }))
    await userEvent.click(within(screen.getByRole('list')).getByRole('button', { name: /submit_result/ }))
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.edit_information' }))
    const description = screen.getByLabelText('custom_tools.description')
    fireEvent.change(description, { target: { value: 'Unsaved opening draft.' } })
    snapshot = { roots: [{ id: 'shared', name: 'Shared', source: 'external', path: change === 'source' ? '/source-b' : '/source-a' }], tools: change === 'removed' ? [] : [replacement] }
    view.rerender(<CustomToolsGroup tools={snapshot.tools} onConfigChange={vi.fn()} />)
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    expect(saveCustomTool).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ originalId: original.id, description: 'Unsaved opening draft.',
      expected: { rootPath: '/source-a', definition: originalDefinition } }))
    expect(screen.getByRole('alert')).toHaveTextContent('changed since editing began')
    expect(description).toHaveValue('Unsaved opening draft.')
    await userEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.cancel' }))
    expect(description).toHaveValue('Unsaved opening draft.')
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    expect(saveCustomTool.mock.calls[1][0].expected).toEqual(saveCustomTool.mock.calls[0][0].expected)
  })
  it('acknowledges a committed rename despite failed catalog reads and uses the new baseline when reopened', async () => {
    let tool: ToolPackage = toolPackageFixture({ ...definition, id: 'user:submit_result', directory: '/tools/submit_result' })
    tool = { ...tool, directory: '/tools/submit_result' }
    const roots: ToolSnapshot['roots'] = [{ id: 'user', name: 'User', source: 'user', path: '/tools' }]
    const get = vi.fn(async () => ({ roots, tools: [tool] })), refresh = vi.fn(async () => ({ customTools: [tool] }))
    const saveCustomTool = vi.fn(async (input: CustomToolSave) => {
      expect(input.expected).toEqual({ rootPath: '/tools', definition: tool.definition })
      const id = tool.id, directory = `/tools/${input.name}`
      tool = { ...tool, id, name: input.name, directory, definition: { ...tool.definition!, id, directory, name: input.name, description: input.description } }
      return id
    })
    vi.stubGlobal('gale', { tools: { get, refresh }, config: { saveCustomTool } })
    render(<CustomToolsGroup tools={[tool]} onConfigChange={vi.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(within(screen.getByRole('list')).getByRole('button', { name: /submit_result/ }))
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.edit_information' }))
    fireEvent.change(screen.getByLabelText('custom_tools.name'), { target: { value: 'renamed' } })
    get.mockRejectedValueOnce(new Error('Catalog unavailable'))
    refresh.mockRejectedValueOnce(new Error('Config unavailable'))
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(saveCustomTool).toHaveBeenCalledTimes(1)
    expect(notice.error).toHaveBeenCalledWith('Catalog unavailable', expect.anything())
    expect(notice.error).toHaveBeenCalledWith('Config unavailable', expect.anything())
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await userEvent.click(await screen.findByRole('button', { name: 'custom_tools.edit_information' }))
    expect(screen.getByLabelText('custom_tools.name')).toHaveValue('renamed')
    fireEvent.change(screen.getByLabelText('custom_tools.description'), { target: { value: 'New edit after successful rename.' } })
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(saveCustomTool).toHaveBeenCalledTimes(2)
    expect(saveCustomTool.mock.calls[1][0].originalId).toBe('user:submit_result')
  })
  async function commandFixture(present = true) {
    const source = 'user' as const
    const tool = { ...toolPackageFixture({ ...definition, command: 'scripts/run.py {{args}}' }), source, rootId: source }
    const file = { name: 'run.py', relativePath: 'scripts/run.py', path: `${tool.directory}/scripts/run.py`, kind: 'text' }
    const fileExists = vi.fn(async () => present)
    const createFile = vi.fn(async () => { present = true })
    const listFiles = vi.fn(async (_id: string, path?: string) => path ? [file] : [{ name: 'scripts', relativePath: 'scripts', path: `${tool.directory}/scripts`, kind: 'directory' }])
    const readFile = vi.fn(async () => ({ ...file, content: 'print(1)', size: 8, resolvedPath: file.path, revision: 'v', editable: true }))
    vi.stubGlobal('gale', { tools: { ...toolApi, fileExists, createFile, listFiles, readFile,
      get: vi.fn(async () => ({ roots: [{ id: source, name: source, source, path: '/tools' }], tools: [tool] })) } })
    const view = render(<CustomToolsGroup tools={[tool]} onConfigChange={vi.fn()} />)
    const group = await screen.findByRole('button', { name: new RegExp(`^settings.skill_group_${source}`) })
    await userEvent.click(group)
    await userEvent.click(within(screen.getByRole('list')).getByRole('button'))
    return { tool, group, fileExists, createFile, listFiles, readFile, view }
  }
  it.each(['replaced', 'removed', 'unrelated'] as const)('preserves an open file draft when a catalog notification reports %s packages', async change => {
    const { tool, view } = await commandFixture()
    await userEvent.click(screen.getByRole('button', { name: 'scripts/run.py' }))
    await userEvent.click(await screen.findByRole('button', { name: 'common.edit' }))
    const code = screen.getByRole('textbox', { name: 'Code' })
    fireEvent.change(code, { target: { value: 'Unsaved script' } })
    const tools = change === 'removed' ? [] : change === 'replaced' ? [{ ...tool, directory: '/replacement' }]
      : [tool, { ...tool, id: 'user:other', name: 'other', directory: '/other' }]
    vi.mocked(window.gale.tools.get).mockResolvedValue({ roots: [{ id: 'user', name: 'User', source: 'user', path: '/tools' }], tools })
    window.gale.tools.saveFile = vi.fn().mockRejectedValue(new Error('The original file has changed'))
    view.rerender(<CustomToolsGroup tools={tools} onConfigChange={vi.fn()} />)
    await waitFor(() => expect(window.gale.tools.get).toHaveBeenCalledTimes(2))
    expect(code).toBeInTheDocument()
    expect(code).toHaveValue('Unsaved script')
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    await screen.findByRole('alert')
    expect(window.gale.tools.saveFile).toHaveBeenCalledExactlyOnceWith(tool.id, 'scripts/run.py', {
      content: 'Unsaved script', revision: 'v', resolvedPath: `${tool.directory}/scripts/run.py`
    })
    expect(code).toHaveValue('Unsaved script')
    await userEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.cancel' }))
    expect(code).toHaveValue('Unsaved script')
  })
  it.each([false, true])('protects file editing during refresh and restores it after the read settles (failed: %s)', async failed => {
    const { tool, group } = await commandFixture()
    await userEvent.click(screen.getByRole('button', { name: 'scripts/run.py' }))
    const edit = await screen.findByRole('button', { name: 'common.edit' })
    let finish!: (value: ToolSnapshot) => void, fail!: (error: Error) => void
    vi.mocked(window.gale.tools.get).mockImplementationOnce(() => new Promise<ToolSnapshot>((resolve, reject) => { finish = resolve; fail = reject }))
    const refresh = screen.getByRole('button', { name: 'common.refresh' })
    await userEvent.click(refresh)
    await waitFor(() => expect(refresh).toBeDisabled())
    expect(edit.closest('[inert]')).not.toBeNull()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await act(async () => {
      if (failed) fail(new Error('Catalog unavailable'))
      else finish({ roots: [{ id: 'user', name: 'User', source: 'user', path: '/tools' }], tools: [tool] })
    })
    await waitFor(() => expect(refresh).toBeEnabled())
    await userEvent.click(group)
    await userEvent.click(within(screen.getByRole('list')).getByRole('button'))
    await userEvent.click(screen.getByRole('button', { name: 'scripts/run.py' }))
    const nextEdit = await screen.findByRole('button', { name: 'common.edit' })
    expect(nextEdit.closest('[inert]')).toBeNull()
    await userEvent.click(nextEdit)
    fireEvent.change(screen.getByRole('textbox', { name: 'Code' }), { target: { value: 'Unsaved script' } })
    await userEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    const confirmation = screen.getByRole('alertdialog')
    expect(confirmation).toHaveTextContent('settings.file_discard_hint')
    await userEvent.click(within(confirmation).getByRole('button', { name: 'common.cancel' }))
    expect(screen.getByRole('textbox', { name: 'Code' })).toHaveValue('Unsaved script')
  })
  it('locates a command script by expanding its ancestors and selecting the preview', async () => {
    const { tool, createFile, readFile } = await commandFixture()
    await userEvent.click(screen.getByRole('button', { name: 'scripts/run.py' }))
    const tree = within(document.querySelector('.settings-skill-tree') as HTMLElement)
    expect(await tree.findByRole('button', { name: 'run.py', current: true })).toBeVisible()
    expect(readFile).toHaveBeenCalledExactlyOnceWith(tool.id, 'scripts/run.py')
    expect(screen.getByRole('button', { name: 'scripts/run.py' })).toBeVisible()
    expect(createFile).not.toHaveBeenCalled()
  })
  it('creates a missing command script only after confirmation, then locates it', async () => {
    const { tool, createFile } = await commandFixture(false)
    await userEvent.click(screen.getByRole('button', { name: 'scripts/run.py' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.cancel' }))
    expect(createFile).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'scripts/run.py' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'custom_tools.command_file_create' }))
    expect(createFile).toHaveBeenCalledExactlyOnceWith(tool.id, 'scripts/run.py', tool.directory)
    expect(await screen.findByRole('button', { name: 'run.py', current: true })).toBeVisible()
  })
  it('keeps a missing command-file confirmation bound to the package opened before a source notification', async () => {
    const { tool, createFile, view } = await commandFixture(false)
    await userEvent.click(screen.getByRole('button', { name: 'scripts/run.py' }))
    const replacement = { ...tool, directory: '/replacement', definition: { ...tool.definition!, directory: '/replacement' } }
    vi.mocked(window.gale.tools.get).mockResolvedValue({ roots: [{ id: 'user', source: 'user', name: 'User', path: '/tools' }], tools: [replacement] })
    createFile.mockRejectedValueOnce(new Error('This tool changed before file creation.'))
    view.rerender(<CustomToolsGroup tools={[replacement]} onConfigChange={vi.fn()} />)
    await waitFor(() => expect(window.gale.tools.get).toHaveBeenCalledTimes(2))
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'custom_tools.command_file_create' }))
    expect(createFile).toHaveBeenCalledExactlyOnceWith(tool.id, 'scripts/run.py', tool.directory)
    expect(notice.error).toHaveBeenCalledWith('custom_tools.command_file_create_failed', expect.objectContaining({ description: 'This tool changed before file creation.' }))
    expect(screen.getByRole('button', { name: 'custom_tools.edit_information' })).toBeEnabled()
  })
  it('reports a failed creation without leaving the tool busy or selecting a nonexistent file', async () => {
    const { createFile } = await commandFixture(false)
    createFile.mockRejectedValueOnce(new Error('File already exists'))
    await userEvent.click(screen.getByRole('button', { name: 'scripts/run.py' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'custom_tools.command_file_create' }))
    expect(notice.error).toHaveBeenLastCalledWith('custom_tools.command_file_create_failed', expect.objectContaining({ description: 'File already exists' }))
    expect(screen.getByRole('button', { name: 'scripts/run.py' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'custom_tools.edit_information' })).toBeEnabled()
  })
  it('does not mistake a filtered file or a filesystem failure for a missing script', async () => {
    const { listFiles, fileExists, createFile } = await commandFixture()
    listFiles.mockResolvedValueOnce([])
    await userEvent.click(screen.getByRole('button', { name: 'scripts/run.py' }))
    expect(notice.error).toHaveBeenLastCalledWith('custom_tools.command_file_unlisted', expect.anything())
    fileExists.mockRejectedValueOnce(new Error('Permission denied'))
    await userEvent.click(screen.getByRole('button', { name: 'scripts/run.py' }))
    expect(notice.error).toHaveBeenLastCalledWith('custom_tools.command_file_failed', expect.objectContaining({ description: 'Permission denied' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(createFile).not.toHaveBeenCalled()
  })
  it('ignores a command lookup completed after navigating away', async () => {
    const { group, fileExists } = await commandFixture()
    let finish!: (present: boolean) => void
    fileExists.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await userEvent.click(screen.getByRole('button', { name: 'scripts/run.py' }))
    await userEvent.click(group)
    await act(async () => finish(false))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.getByRole('list')).toBeVisible()
  })
  it.each(['name'] as const)('keeps the directory editor and list mounted while saving its %s and reloading', async field => {
    let source = { id: 'shared', name: 'Shared', source: 'external' as const, path: '/shared' }
    const tool = { ...toolPackageFixture(definition), rootId: source.id, id: `${source.id}:${definition.name}`, source: 'external' as const }
    let finishUpdate!: () => void, finishRead!: () => void
    const saving = new Promise<void>(resolve => { finishUpdate = resolve })
    const reading = new Promise<void>(resolve => { finishRead = resolve })
    const updateDirectory = vi.fn(async (_id: string, update: { id: string; name: string }) => { await saving; source = { ...source, ...update } })
    const get = vi.fn(async () => {
      if (get.mock.calls.length > 1) await reading
      return { roots: [source], tools: [{ ...tool, rootId: source.id, id: `${source.id}:${definition.name}` }] }
    })
    vi.stubGlobal('gale', { tools: { ...toolApi, get, updateDirectory } })
    const view = render(<CustomToolsGroup tools={[]} onConfigChange={vi.fn()} />)
    await openGroup(await screen.findByRole('button', { name: /^Shared/ }))
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    const input = screen.getByRole('textbox', { name: `resource.${field}` })
    const editor = view.container.querySelector('.settings-detail-heading')
    const list = screen.getByRole('list', { name: 'custom_tools.title' })
    await userEvent.clear(input)
    await userEvent.type(input, 'updated{Enter}')
    expect(input).toHaveAttribute('readonly')
    expect(list).toHaveAttribute('inert')
    expect(within(list).getByRole('button')).toBeEnabled()
    expect(screen.getByRole('button', { name: 'common.refresh' })).toBeEnabled()
    await userEvent.click(within(list).getByRole('button'))
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    expect(get).toHaveBeenCalledTimes(1)
    expect(input).toBeInTheDocument()
    await act(async () => finishUpdate())
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    expect(input).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'custom_tools.title' })).toBe(list)
    await act(async () => finishRead())
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
    expect(screen.queryByRole('textbox', { name: `resource.${field}` })).not.toBeInTheDocument()
    expect(view.container.querySelector('.settings-detail-heading')).toBe(editor)
    expect(screen.getByRole('list', { name: 'custom_tools.title' })).toBe(list)
    expect(input).toHaveValue('updated')
    expect(list).not.toHaveAttribute('inert')
    expect(within(view.container.querySelector('.settings-skill-tree')!).getByRole('button', { expanded: true })).toBeInTheDocument()
  })

  it('keeps a rejected directory name draft and retries against the unchanged source', async () => {
    let source = { id: 'shared', name: 'Shared', source: 'external' as const, path: '/shared' }
    let fail!: () => void
    const pending = new Promise<void>(resolve => { fail = resolve })
    const updateDirectory = vi.fn(async (_id: string, update: { id: string; name: string }) => {
      if (updateDirectory.mock.calls.length === 1) { await pending; throw new Error('Directory update rejected') }
      source = { ...source, ...update }
    })
    vi.stubGlobal('gale', { tools: { ...toolApi, get: vi.fn(async () => ({ roots: [source], tools: [] })), updateDirectory } })
    render(<CustomToolsGroup tools={[]} onConfigChange={vi.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: /^Shared/ }))
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    const input = screen.getByRole('textbox', { name: 'resource.name' })
    await userEvent.clear(input)
    await userEvent.type(input, 'updated{Enter}')
    expect(input).toHaveAttribute('readonly')
    await act(async () => fail())
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
    expect(input).toHaveValue('updated')
    expect(screen.getByRole('textbox', { name: 'resource.name' })).toBe(input)
    expect(notice.error).toHaveBeenLastCalledWith('resource.save_failed', { description: 'Directory update rejected' })
    await userEvent.click(input)
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(updateDirectory).toHaveBeenCalledTimes(2))
    expect(updateDirectory).toHaveBeenLastCalledWith('shared', { id: 'shared', name: 'updated' })
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
    expect(screen.queryByRole('textbox', { name: 'resource.name' })).not.toBeInTheDocument()
  })

  it('retries only the catalog after a committed directory rename, keeping old tool IDs inert until confirmed', async () => {
    let source = { id: 'shared', name: 'Shared', source: 'external' as const, path: '/shared' }
    const tool = { ...toolPackageFixture(definition), rootId: source.id, id: `${source.id}:${definition.name}`, source: 'external' as const }
    let failRead = false
    const get = vi.fn(async () => {
      if (failRead) throw new Error('Catalog unavailable')
      return { roots: [source], tools: [{ ...tool, rootId: source.id, id: `${source.id}:${definition.name}` }] }
    })
    const updateDirectory = vi.fn(async (_id: string, update: { id: string; name: string }) => { source = { ...source, ...update }; failRead = true })
    vi.stubGlobal('gale', { tools: { ...toolApi, get, updateDirectory } })
    render(<CustomToolsGroup tools={[]} onConfigChange={vi.fn()} />)
    await openGroup(await screen.findByRole('button', { name: /^Shared/ }))
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    const input = screen.getByRole('textbox', { name: 'resource.name' })
    const list = screen.getByRole('list', { name: 'custom_tools.title' })
    await userEvent.clear(input); await userEvent.type(input, 'updated{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('Catalog unavailable')
    expect(input).toBeInTheDocument()
    expect(input).toHaveValue('updated')
    expect(input.closest('[inert]')).not.toBeNull()
    expect(list).toHaveAttribute('inert')
    await userEvent.click(within(list).getByRole('button'))
    expect(screen.queryByRole('button', { name: 'custom_tools.edit_information' })).not.toBeInTheDocument()
    failRead = false
    await userEvent.click(screen.getByRole('button', { name: 'common.retry' }))
    await waitFor(() => expect(list).not.toHaveAttribute('inert'))
    expect(updateDirectory).toHaveBeenCalledExactlyOnceWith('shared', { id: 'shared', name: 'updated' })
    expect(screen.queryByRole('textbox', { name: 'resource.name' })).not.toBeInTheDocument()
    await userEvent.click(within(list).getByRole('button'))
    expect(screen.getByRole('button', { name: 'custom_tools.edit_information' })).toBeEnabled()
  })

  it.each(['{Enter}', '{Tab}'])('saves an added directory name with %s without a Save button', async key => {
    const source = { id: 'shared', name: 'Shared', source: 'external', path: '/shared' }
    const updateDirectory = vi.fn(async (_id: string, update: { id: string; name: string }) => { Object.assign(source, update) })
    vi.stubGlobal('gale', { tools: { ...toolApi, get: vi.fn(async () => ({ roots: [source], tools: [] })), updateDirectory } })
    render(<CustomToolsGroup tools={[]} onConfigChange={vi.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: /^Shared/ }))
    expect(screen.queryByRole('button', { name: 'common.save' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    let name = screen.getByRole('textbox', { name: 'resource.name' })
    await userEvent.clear(name)
    await userEvent.type(name, 'Renamed')
    expect(updateDirectory).not.toHaveBeenCalled()
    await userEvent.keyboard(key)
    await waitFor(() => expect(updateDirectory).toHaveBeenCalledExactlyOnceWith('shared', { id: 'shared', name: 'Renamed' }))
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'resource.name' })).not.toBeInTheDocument())
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    await userEvent.tab()
    expect(updateDirectory).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    name = screen.getByRole('textbox', { name: 'resource.name' })
    await userEvent.clear(name)
    await userEvent.keyboard(key)
    expect(updateDirectory).toHaveBeenCalledTimes(1)
  })
  it.each(['manifest_not_found', 'permission_denied'] as const)('localizes %s while retaining the tool path', async code => {
    const path = '/tools/协作转出讲义优化/TOOL.json'
    const tool = { ...toolPackageFixture(definition), definition: undefined,
      error: { code, path, detail: `ENOENT: no such file or directory, open '${path}'` } }
    serverTools = [tool]
    render(<CustomToolsGroup tools={serverTools} onConfigChange={vi.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(within(screen.getByRole('list')).getByRole('button'))
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(`custom_tools.load_error_${code}`)
    expect(alert).toHaveTextContent(path)
    expect(alert).not.toHaveTextContent('ENOENT')
  })

  it('localizes source and import load errors through the same issue codes', async () => {
    const path = '/missing/tools'
    const issue: ToolLoadError = { code: 'path_not_found', path, detail: 'ENOENT: raw system error' }
    const get = vi.fn(async () => ({ roots: [{ id: 'missing', name: 'Missing', source: 'external', path, error: issue },
      { id: 'user', name: 'User', source: 'user', path: '/tools' }], tools: [] }))
    const importDirectories = vi.fn(async () => ({ status: 'error', error: { code: 'invalid_tool', issue } }))
    vi.stubGlobal('gale', { tools: { ...toolApi, get, importDirectories } })
    render(<CustomToolsGroup tools={[]} onConfigChange={vi.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: /^Missing/ }))
    expect(screen.getByRole('alert')).toHaveTextContent('custom_tools.load_error_path_not_found')
    expect(screen.getByRole('alert')).not.toHaveTextContent('ENOENT')
    expect(screen.queryByRole('button', { name: 'custom_tools.import' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.import' }))
    expect(notice.error).toHaveBeenCalledWith(`custom_tools.import_error_invalid_tool\ncustom_tools.load_error_path_not_found\n${path}`, { id: 'settings-tool-status' })
  })
  it.each(['all', 'user', 'external'] as const)('selects %s without toggling and keeps the detail when toggling its disclosure', async group => {
    const source = group === 'all' ? 'user' : group
    const tool = { ...toolPackageFixture(definition), source, rootId: source }
    vi.stubGlobal('gale', { tools: { ...toolApi, get: vi.fn(async () => ({ roots: [{ id: source, source, name: 'Shared', path: '/tools' }], tools: [tool] })) } })
    render(<CustomToolsGroup tools={[tool]} onConfigChange={vi.fn()} />)
    const tree = within(document.querySelector('.settings-skill-tree') as HTMLElement)
    const detail = within(document.querySelector('.settings-skill-viewer') as HTMLElement)
    const name = group === 'all' ? /^custom_tools.all/ : group === 'external' ? /^Shared/ : new RegExp(`^settings.skill_group_${group}`)
    const select = await tree.findByRole('button', { name })
    const row = select.closest('.settings-skill-tree-root') as HTMLElement
    const toggle = within(row).getByRole('button', { expanded: false })
    await userEvent.click(select)
    await userEvent.click(select)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(select).toHaveAttribute('aria-pressed', 'true')
    expect(detail.getByRole('list')).toHaveTextContent('submit_result')
    if (group === 'all') expect(detail.queryByText('settings.tools_count')).not.toBeInTheDocument()
    expect(tree.queryByRole('button', { name: /^submit_result/ })).not.toBeInTheDocument()
    await userEvent.click(toggle)
    await userEvent.click(select)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await userEvent.click(tree.getByRole('button', { name: /^submit_result/ }))
    expect(detail.queryByRole('list')).not.toBeInTheDocument()
    expect(detail.getByRole('button', { name: 'submit_result' })).toBeVisible()
    toggle.focus()
    await userEvent.keyboard('{Enter}')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(tree.queryByRole('button', { name: /^submit_result/ })).not.toBeInTheDocument()
    expect(detail.getByRole('button', { name: 'submit_result' })).toBeVisible()
    expect(select).toHaveAttribute('aria-pressed', 'false')
    await userEvent.keyboard(' ')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(tree.getByRole('button', { name: /^submit_result/, pressed: true })).toBeVisible()
  })
  it('clears a failed file preview on navigation and allows retrying the same file', async () => {
    const tool = toolPackageFixture(definition)
    const file = { name: 'large.txt', path: '/tools/large.txt', relativePath: 'large.txt', kind: 'text' }
    const readFile = vi.fn().mockRejectedValueOnce(new Error('Package file exceeds 1048576 bytes.'))
      .mockResolvedValue({ ...file, resolvedPath: file.path, size: 4, content: 'Recovered preview' })
    vi.stubGlobal('gale', { tools: { ...toolApi, get: vi.fn(async () => ({ roots: [{ id: 'user', name: 'User', source: 'user', path: '/tools' }], tools: [tool] })),
      listFiles: vi.fn(async () => [file]), readFile } })
    render(<CustomToolsGroup tools={[tool]} onConfigChange={vi.fn()} />)
    await openGroup(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.expand' }))
    await userEvent.click(await screen.findByRole('button', { name: 'large.txt' }))
    await waitFor(() => expect(notice.error).toHaveBeenLastCalledWith('Package file exceeds 1048576 bytes.', { id: 'settings-tool-status' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    vi.mocked(notice.dismiss).mockClear()
    await userEvent.click(screen.getByRole('button', { name: 'submit_result' }))
    expect(notice.dismiss).toHaveBeenCalledWith('settings-tool-status')
    readFile.mockRejectedValueOnce(new Error('File is still too large'))
    await userEvent.click(within(document.querySelector('.settings-skill-tree') as HTMLElement).getByRole('button', { name: 'large.txt' }))
    await waitFor(() => expect(notice.error).toHaveBeenLastCalledWith('File is still too large', { id: 'settings-tool-status' }))
    vi.mocked(notice.dismiss).mockClear()
    await userEvent.click(within(document.querySelector('.settings-skill-tree') as HTMLElement).getByRole('button', { name: 'large.txt' }))
    expect(await screen.findByText('Recovered preview')).toBeVisible()
    expect(notice.dismiss).toHaveBeenCalledWith('settings-tool-status')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('loads a file when selecting it from an expanded tree while the built-in catalog is open', async () => {
    const tool = toolPackageFixture(definition)
    const file = { name: 'README.md', path: '/tools/README.md', relativePath: 'README.md', kind: 'text' }
    let resolveRead!: (value: unknown) => void
    vi.stubGlobal('gale', { tools: { ...toolApi, get: vi.fn(async () => ({ roots: [{ id: 'user', name: 'User', source: 'user', path: '/tools' }], tools: [tool] })),
      listFiles: vi.fn(async () => [file]), readFile: vi.fn(() => new Promise(resolve => { resolveRead = resolve })) } })
    const tools = [tool]
    function CatalogHarness() {
      const [catalog, setCatalog] = useState(true)
      return <CustomToolsGroup tools={tools} onConfigChange={vi.fn()} catalogView={catalog ? <div>Built-in tools</div> : undefined}
        onSelectCustom={() => setCatalog(false)} catalogNavigation={<button onClick={() => setCatalog(true)}>Catalog</button>} />
    }
    render(<CatalogHarness />)
    await openGroup(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.expand' }))
    await userEvent.click(screen.getByRole('button', { name: 'Catalog' }))
    await userEvent.click(screen.getByRole('button', { name: 'README.md' }))
    await act(async () => { resolveRead({ ...file, size: 7, content: 'Current preview', resolvedPath: file.path }) })
    expect(await screen.findByText('Current preview')).toBeVisible()
  })

  it.each(['selection', 'catalog', 'refresh'])('ignores a late directory failure after %s changes', async destination => {
    const tool = toolPackageFixture(definition)
    let reject!: (error: Error) => void
    const listFiles = vi.fn(() => new Promise((_resolve, rejectRequest) => { reject = rejectRequest }))
    vi.stubGlobal('gale', { tools: { ...toolApi, get: vi.fn(async () => ({ roots: [{ id: 'user', name: 'User', source: 'user', path: '/tools' }], tools: [tool] })), listFiles } })
    const props = { tools: [tool], onConfigChange: vi.fn() }
    const view = render(<CustomToolsGroup {...props} />)
    await openGroup(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.expand' }))
    if (destination === 'selection') await userEvent.click(screen.getByRole('button', { name: /^custom_tools.all/ }))
    else if (destination === 'catalog') view.rerender(<CustomToolsGroup {...props} catalogView={<div>Built-in tools</div>} />)
    else await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await act(async () => { reject(new Error('Late directory failure')) })
    expect(notice.error).not.toHaveBeenCalled()
  })

  it('clears an existing directory error when retrying or switching to the built-in catalog', async () => {
    const tool = toolPackageFixture(definition)
    const listFiles = vi.fn().mockRejectedValue(new Error('Directory unavailable'))
    vi.stubGlobal('gale', { tools: { ...toolApi, get: vi.fn(async () => ({ roots: [{ id: 'user', name: 'User', source: 'user', path: '/tools' }], tools: [tool] })), listFiles } })
    const props = { tools: [tool], onConfigChange: vi.fn() }
    const view = render(<CustomToolsGroup {...props} />)
    await openGroup(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.expand' }))
    await waitFor(() => expect(notice.error).toHaveBeenLastCalledWith('Directory unavailable', { id: 'settings-tool-status' }))
    vi.mocked(notice.dismiss).mockClear()
    view.rerender(<CustomToolsGroup {...props} catalogView={<div>Built-in tools</div>} />)
    expect(notice.dismiss).toHaveBeenCalledWith('settings-tool-status')
    view.rerender(<CustomToolsGroup {...props} />)
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.expand' }))
    await waitFor(() => expect(notice.error).toHaveBeenLastCalledWith('Directory unavailable', { id: 'settings-tool-status' }))
    vi.mocked(notice.dismiss).mockClear()
    listFiles.mockResolvedValueOnce([])
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.expand' }))
    expect(notice.dismiss).toHaveBeenCalledWith('settings-tool-status')
  })

  it('moves only selected external groups from the sidebar and disables moves in catalog views', async () => {
    const roots = [
      { id: 'user', name: 'User', source: 'user', path: '/user' },
      { id: 'first', name: 'First', source: 'external', path: '/first' },
      { id: 'last', name: 'Last', source: 'external', path: '/last' }
    ]
    const moveDirectory = vi.fn(async () => {})
    vi.stubGlobal('gale', { tools: { ...toolApi, get: vi.fn(async () => ({ roots, tools: [] })), moveDirectory } })
    const props = { tools: [], onConfigChange: vi.fn() }
    const view = render(<CustomToolsGroup {...props} />)
    const sidebar = within(view.container.querySelector('.ui-list-pane') as HTMLElement)
    const up = sidebar.getByRole('button', { name: 'common.move_up' })
    const down = sidebar.getByRole('button', { name: 'common.move_down' })
    expect(up).toBeDisabled(); expect(down).toBeDisabled()
    await userEvent.click(await sidebar.findByRole('button', { name: /^First/ }))
    expect(up).toBeDisabled(); expect(down).toBeEnabled()
    await userEvent.click(down)
    expect(moveDirectory).toHaveBeenCalledWith('first', 1)
    await userEvent.click(sidebar.getByRole('button', { name: /^Last/ }))
    expect(up).toBeEnabled(); expect(down).toBeDisabled()
    expect(within(view.container.querySelector('.settings-skill-viewer') as HTMLElement).queryByRole('button', { name: 'common.move_up' })).not.toBeInTheDocument()
    view.rerender(<CustomToolsGroup {...props} catalogView={<div>Built-in tools</div>} />)
    expect(up).toBeDisabled(); expect(down).toBeDisabled()
  })

  it('routes sidebar item actions by ID and disables them for files and catalog views', async () => {
    serverTools = [toolPackageFixture(definition), toolPackageFixture({ ...definition, id: 'other', name: 'other_tool' })]
    const moveCustomTool = vi.fn(async () => {}), deleteCustomTool = vi.fn(async () => {})
    const file = { name: 'TOOL.json', relativePath: 'TOOL.json', path: '/fixture/tools/stable/TOOL.json', kind: 'text', size: 2 }
    vi.stubGlobal('gale', { config: { moveCustomTool, deleteCustomTool }, tools: { ...toolApi,
      listFiles: vi.fn(async () => [file]), readFile: vi.fn(async () => ({ ...file, content: '{}', editable: false })) } })
    const props = { tools: serverTools, onConfigChange: vi.fn() }
    const view = render(<CustomToolsGroup {...props} />)
    const sidebar = within(view.container.querySelector('.ui-list-pane') as HTMLElement)
    const up = sidebar.getByRole('button', { name: 'common.move_up' })
    const down = sidebar.getByRole('button', { name: 'common.move_down' })
    const remove = sidebar.getByRole('button', { name: 'custom_tools.delete' })
    await openGroup(await sidebar.findByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(sidebar.getByRole('button', { name: 'submit_result' }))
    await userEvent.click(down)
    expect(moveCustomTool).toHaveBeenCalledExactlyOnceWith('stable', 1)
    await waitFor(() => expect(remove).toBeEnabled())
    await userEvent.click(sidebar.getByRole('button', { name: 'other_tool' }))
    expect(up).toBeEnabled(); expect(down).toBeDisabled()
    await userEvent.click(remove)
    expect(screen.getByRole('alertdialog')).toBeVisible()
    expect(deleteCustomTool).not.toHaveBeenCalled()
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.confirm' }))
    await waitFor(() => expect(deleteCustomTool).toHaveBeenCalledExactlyOnceWith('other', { directory: serverTools[1].directory, definition: serverTools[1].definition, rootPath: '/tools' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    await userEvent.click(sidebar.getByRole('button', { name: 'submit_result' }))
    await userEvent.click(within(sidebar.getByRole('button', { name: 'submit_result' }).closest('.settings-skill-tree-row') as HTMLElement).getByRole('button', { name: 'custom_tools.expand' }))
    await userEvent.click(await sidebar.findByRole('button', { name: 'TOOL.json' }))
    expect(up).toBeDisabled(); expect(down).toBeDisabled(); expect(remove).toBeDisabled()
    await userEvent.click(sidebar.getByRole('button', { name: 'submit_result' }))
    expect(down).toBeEnabled(); expect(remove).toBeEnabled()
    view.rerender(<CustomToolsGroup {...props} catalogView={<div>Built-in tools</div>} />)
    expect(up).toBeDisabled(); expect(down).toBeDisabled(); expect(remove).toBeDisabled()
    const detail = within(view.container.querySelector('.settings-skill-viewer') as HTMLElement)
    expect(detail.queryByRole('button', { name: 'custom_tools.delete' })).not.toBeInTheDocument()
  })

  it('lists each group and navigates to the exact tool even when names match', async () => {
    const user = userEvent.setup()
    const roots = [
      { id: 'team', name: 'Team', source: 'external', path: '/team' },
      { id: 'user', name: 'User', source: 'user', path: '/user' },
      { id: 'shared', name: 'Shared', source: 'external', path: '/shared' }
    ]
    const items: ToolPackage[] = [
      { ...toolPackageFixture({ ...definition, id: 'team-tool' }), rootId: 'team', source: 'external', directory: '/team/example' },
      { ...toolPackageFixture({ ...definition, id: 'user-tool' }), directory: '/user/example' },
      { ...toolPackageFixture({ ...definition, id: 'broken-tool', name: 'broken' }), rootId: 'shared', source: 'external', directory: '/shared/broken', definition: undefined, error: { code: 'invalid_definition', path: '/shared/broken/TOOL.json', detail: 'Invalid manifest' } }
    ]
    vi.stubGlobal('gale', { tools: { ...toolApi, get: vi.fn(async () => ({ roots, tools: items })) } })
    const view = render(<CustomToolsGroup tools={items} onConfigChange={vi.fn()} />)
    const tree = within(view.container.querySelector('.settings-skill-tree') as HTMLElement)
    const detail = within(view.container.querySelector('.settings-skill-viewer') as HTMLElement)
    for (const [label, index] of [['Team', 0], ['settings.skill_group_user', 1], ['Shared', 2]] as const) {
      await openGroup(await tree.findByRole('button', { name: new RegExp(`^${label}`) }))
      const list = detail.getByRole('list', { name: 'custom_tools.title' })
      expect(within(list).getAllByRole('listitem')).toHaveLength(1)
      expect(list).toHaveTextContent(items[index].name)
      if (index === 2) {
        expect(list).toHaveTextContent('settings.error')
        expect(within(view.container.querySelector('.ui-list-pane') as HTMLElement).getByRole('button', { name: 'custom_tools.remove_directory' })).toBeEnabled()
      }
    }
    await openGroup(tree.getByRole('button', { name: /^custom_tools.all/ }))
    const list = detail.getByRole('list', { name: 'custom_tools.title' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent('Team · /team/example')
    expect(rows[1]).toHaveTextContent('settings.skill_group_user · /user/example')
    within(rows[1]).getByRole('button').focus()
    await user.keyboard('{Enter}')
    expect(detail.queryByRole('list')).not.toBeInTheDocument()
    expect(detail.getByText('/user/example')).toBeVisible()
    expect(detail.getByRole('button', { name: 'custom_tools.edit_information' })).toBeEnabled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(tree.getAllByRole('button', { pressed: true }).some(button => button.textContent?.includes('submit_result'))).toBe(true)
    await openGroup(tree.getByRole('button', { name: /^Shared/ }))
    await user.click(within(detail.getByRole('list')).getByRole('button'))
    expect(detail.getByRole('alert')).toHaveTextContent('Invalid manifest')
    expect(detail.getByRole('button', { name: 'custom_tools.edit_information' })).toBeDisabled()
  })

  it('shows an empty group and refreshes its list after tools are added', async () => {
    const view = render(<CustomToolsGroup tools={serverTools} onConfigChange={vi.fn()} />)
    const tree = within(view.container.querySelector('.settings-skill-tree') as HTMLElement)
    const detail = within(view.container.querySelector('.settings-skill-viewer') as HTMLElement)
    await openGroup(await tree.findByRole('button', { name: /^settings.skill_group_user/ }))
    expect(detail.getByText('custom_tools.group_empty')).toBeVisible()
    expect(screen.getByRole('button', { name: 'custom_tools.add' })).toBeEnabled()
    serverTools = [toolPackageFixture(definition)]
    view.rerender(<CustomToolsGroup tools={serverTools} onConfigChange={vi.fn()} />)
    expect(await detail.findByRole('list')).toHaveTextContent('submit_result')
    expect(detail.queryByText('custom_tools.group_empty')).not.toBeInTheDocument()
  })

  it.each([true, false])('keeps the parameter view and expanded files while saving availability from %s', async enabled => {
    serverTools = [{ ...toolPackageFixture(definition), enabled }]
    let finish!: () => void
    const setEnabled = vi.fn(async (id: string, next: boolean) => {
      await new Promise<void>(resolve => { finish = resolve })
      serverTools = serverTools.map(tool => tool.id === id ? { ...tool, enabled: next } : tool)
    })
    const file = { name: 'TOOL.json', relativePath: 'TOOL.json', path: '/tools/TOOL.json', kind: 'text' }
    vi.stubGlobal('gale', { tools: { ...toolApi, setEnabled, listFiles: vi.fn(async () => [file]) } })
    render(<Harness />)
    await openGroup(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(within(document.querySelector('.settings-skill-tree') as HTMLElement).getByRole('button', { name: /^submit_result/ }))
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.expand' }))
    const source = screen.getByRole('radio', { name: 'settings.file_source' })
    await userEvent.click(source)
    const checkbox = screen.getByRole('checkbox', { name: 'settings.enabled' })
    await userEvent.click(checkbox)
    expect(setEnabled).toHaveBeenCalledExactlyOnceWith('stable', !enabled)
    expect(checkbox).toBeDisabled()
    expect(source).toBeEnabled()
    expect(source).toBeChecked()
    expect(screen.getByRole('button', { name: 'custom_tools.edit_information' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'TOOL.json' })).toBeVisible()
    await act(async () => finish())
    await waitFor(() => expect(checkbox).toBeEnabled())
    expect(checkbox).toHaveProperty('checked', !enabled)
    expect(source).toBeChecked()
    expect(screen.getByRole('button', { name: 'TOOL.json' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'custom_tools.collapse' })).toHaveAttribute('aria-expanded', 'true')
  })

  it.each([false, true])('retains availability after a failed save and preserves file navigation during a retry (pending read %s)', async pendingRead => {
    serverTools = [{ ...toolPackageFixture(definition), enabled: true }]
    let finish!: () => void
    const setEnabled = vi.fn().mockRejectedValueOnce(new Error('Write failed')).mockImplementation(async (id: string, enabled: boolean) => {
      await new Promise<void>(resolve => { finish = resolve })
      serverTools = serverTools.map(tool => tool.id === id ? { ...tool, enabled } : tool)
    })
    const file = { name: 'TOOL.json', relativePath: 'TOOL.json', path: '/tools/TOOL.json', kind: 'text' }
    let finishRead!: () => void
    vi.stubGlobal('gale', { tools: { ...toolApi, setEnabled, listFiles: vi.fn(async () => [file]),
      readFile: vi.fn(async () => {
        if (pendingRead) await new Promise<void>(resolve => { finishRead = resolve })
        return { ...file, content: 'tool manifest', size: 13, editable: false }
      }) } })
    render(<Harness />)
    await openGroup(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(screen.getByRole('button', { name: 'submit_result' }))
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.expand' }))
    const checkbox = screen.getByRole('checkbox', { name: 'settings.enabled' })
    await userEvent.click(checkbox)
    await waitFor(() => expect(notice.error).toHaveBeenCalledWith('Write failed', { id: 'settings-tool-status' }))
    expect(checkbox).toBeChecked()
    expect(checkbox).toBeEnabled()
    await userEvent.click(checkbox)
    await userEvent.click(screen.getByRole('button', { name: 'TOOL.json' }))
    if (!pendingRead) expect(await screen.findByText('tool manifest')).toBeVisible()
    await act(async () => finish())
    await waitFor(() => expect(toolApi.refresh).toHaveBeenCalled())
    if (pendingRead) await act(async () => finishRead())
    expect(await screen.findByText('tool manifest')).toBeVisible()
    expect(screen.getByRole('button', { name: 'TOOL.json', current: true })).toBeVisible()
    await userEvent.click(within(document.querySelector('.settings-skill-tree') as HTMLElement).getByRole('button', { name: /^submit_result/ }))
    expect(screen.getByRole('checkbox', { name: 'settings.enabled' })).not.toBeChecked()
  })

  it('keeps a committed availability change when the subsequent configuration refresh fails', async () => {
    serverTools = [{ ...toolPackageFixture(definition), enabled: true }]
    const setEnabled = vi.fn(async (id: string, enabled: boolean) => {
      serverTools = serverTools.map(tool => tool.id === id ? { ...tool, enabled } : tool)
    })
    let failRefresh!: (reason: unknown) => void
    toolApi.refresh.mockImplementationOnce(() => new Promise((_resolve, reject) => { failRefresh = reject }))
    vi.stubGlobal('gale', { tools: { ...toolApi, setEnabled } })
    render(<Harness />)
    await userEvent.click(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(within(screen.getByRole('list')).getByRole('button', { name: /^submit_result/ }))
    const checkbox = screen.getByRole('checkbox', { name: 'settings.enabled' })
    await userEvent.click(checkbox)
    await waitFor(() => expect(toolApi.refresh).toHaveBeenCalledOnce())
    expect(checkbox).not.toBeChecked()
    await act(async () => failRefresh(new Error('Unrelated configuration read failed')))
    await waitFor(() => expect(checkbox).toBeEnabled())
    expect(checkbox).not.toBeChecked()
    expect(setEnabled).toHaveBeenCalledExactlyOnceWith('stable', false)
    await userEvent.click(checkbox)
    await waitFor(() => expect(checkbox).toBeChecked())
    expect(setEnabled.mock.calls).toEqual([['stable', false], ['stable', true]])
  })

  it.each(['refresh', 'pending refresh', 'close'] as const)('acknowledges an availability write after a pending %s', async action => {
    serverTools = [{ ...toolPackageFixture(definition), enabled: true }]
    let finish!: () => void
    const setEnabled = vi.fn(async (id: string, enabled: boolean) => {
      await new Promise<void>(resolve => { finish = resolve })
      serverTools = serverTools.map(tool => tool.id === id ? { ...tool, enabled } : tool)
    })
    vi.stubGlobal('gale', { tools: { ...toolApi, setEnabled } })
    let latest: AppConfigSnapshot | undefined
    function ConfigHarness() {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>({ customTools: serverTools } as AppConfigSnapshot)
      const [open, setOpen] = useState(true)
      latest = config
      return <><button onClick={() => setOpen(false)}>Close tools</button>
        {open && <CustomToolsGroup tools={config!.customTools} onConfigChange={setConfig} />}</>
    }
    render(<ConfigHarness />)
    await userEvent.click(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(within(screen.getByRole('list')).getByRole('button', { name: /^submit_result/ }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'settings.enabled' }))
    const oldSnapshot = { roots: [{ id: 'user', name: 'User', source: 'user', path: '/tools' }], tools: serverTools }
    let finishRead: ((value: typeof oldSnapshot) => void) | undefined
    if (action === 'close') await userEvent.click(screen.getByRole('button', { name: 'Close tools' }))
    else {
      if (action === 'pending refresh') toolApi.get.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve }))
      await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
      if (action === 'pending refresh') await waitFor(() => expect(finishRead).toBeTypeOf('function'))
      else await waitFor(() => expect(toolApi.refresh).toHaveBeenCalledOnce())
    }
    await act(async () => finish())
    if (finishRead) await act(async () => finishRead!(oldSnapshot))
    expect(latest?.customTools[0].enabled).toBe(false)
    if (action !== 'close') expect(screen.getByRole('checkbox', { name: 'settings.enabled' })).not.toBeChecked()
  })

  it.each([
    ['read', 'current'], ['read', 'close'], ['read', 'refresh'], ['write', 'close']
  ] as const)('reports only relevant availability failures (%s after %s)', async (phase, action) => {
    serverTools = [{ ...toolPackageFixture(definition), enabled: true }]
    let fail!: (reason: Error) => void
    const setEnabled = vi.fn(async (id: string, enabled: boolean) => {
      if (phase === 'write') await new Promise<void>((_resolve, reject) => { fail = reject })
      serverTools = serverTools.map(tool => tool.id === id ? { ...tool, enabled } : tool)
    })
    if (phase === 'read') toolApi.refresh.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    vi.stubGlobal('gale', { tools: { ...toolApi, setEnabled } })
    const view = render(<CustomToolsGroup tools={serverTools} onConfigChange={vi.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(within(screen.getByRole('list')).getByRole('button', { name: /^submit_result/ }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'settings.enabled' }))
    await waitFor(() => expect(fail).toBeTypeOf('function'))
    if (action === 'close') view.unmount()
    else if (action === 'refresh') {
      await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
      await waitFor(() => expect(toolApi.refresh).toHaveBeenCalledTimes(2))
    }
    vi.mocked(notice.error).mockClear()
    await act(async () => fail(new Error('Delayed failure')))
    if (phase === 'write' || action === 'current') expect(notice.error).toHaveBeenCalledWith('Delayed failure', { id: 'settings-tool-status' })
    else expect(notice.error).not.toHaveBeenCalled()
    if (action !== 'close') expect(screen.getByRole('checkbox', { name: 'settings.enabled' })).not.toBeChecked()
  })

  it.each([
    ['get', false], ['get', true], ['refresh', false], ['refresh', true]
  ] as const)('reports a manual refresh failure only while its view is current (%s, closed: %s)', async (phase, closed) => {
    const view = render(<CustomToolsGroup tools={serverTools} onConfigChange={vi.fn()} />)
    await screen.findByRole('button', { name: /^settings.skill_group_user/ })
    let fail!: (reason: Error) => void
    toolApi[phase].mockImplementationOnce(() => new Promise<never>((_resolve, reject) => { fail = reject }))
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(fail).toBeTypeOf('function'))
    if (closed) view.unmount()
    vi.mocked(notice.error).mockClear()
    await act(async () => fail(new Error('Refresh failed')))
    if (closed) expect(notice.error).not.toHaveBeenCalled()
    else {
      expect(notice.error).toHaveBeenCalledWith('Refresh failed', { id: 'settings-tool-status' })
      expect(screen.getByRole('button', { name: 'common.refresh' })).toBeEnabled()
    }
  })

  it.each(['source', 'definition'] as const)('does not apply an availability acknowledgement to a replacement %s notified while saving', async change => {
    const original = { ...toolPackageFixture(definition), enabled: true }
    const replacement = { ...original, directory: change === 'source' ? '/replacement/submit_result' : original.directory, description: 'Replacement tool',
      definition: change === 'definition' ? { ...definition, description: 'Replacement tool' } : original.definition }
    serverTools = [original]
    let finish!: () => void
    const setEnabled = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
    vi.stubGlobal('gale', { tools: { ...toolApi, setEnabled } })
    let replace!: (value: AppConfigSnapshot) => void
    let latest: AppConfigSnapshot | undefined
    function ConfigHarness() {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>({ customTools: [original] } as AppConfigSnapshot)
      replace = setConfig; latest = config
      return <CustomToolsGroup tools={config!.customTools} onConfigChange={setConfig} />
    }
    render(<ConfigHarness />)
    await userEvent.click(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
    await userEvent.click(within(screen.getByRole('list')).getByRole('button', { name: /^submit_result/ }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'settings.enabled' }))
    serverTools = [replacement]
    act(() => replace({ ...latest!, customTools: [replacement] }))
    await screen.findByText('Replacement tool')
    await act(async () => finish())
    expect(screen.getByRole('checkbox', { name: 'settings.enabled' })).toBeChecked()
    expect(latest?.customTools).toEqual([replacement])
  })

  it.each(['user', 'external'] as const)('shows page import only for writable selections while keeping list creation visible (%s)', async source => {
    const user = userEvent.setup()
    const tool = { ...toolPackageFixture(definition), source, rootId: source }
    const root = { id: source, source, name: 'Shared', path: '/tools' }
    const file = { name: 'asset.bin', path: '/tools/asset.bin', relativePath: 'asset.bin', kind: 'binary' }
    vi.stubGlobal('gale', { tools: { ...toolApi,
      get: vi.fn(async () => ({ roots: [root], tools: [tool] })),
      listFiles: vi.fn(async () => [file]), readFile: vi.fn(async () => ({ ...file, size: 1 }))
    } })
    const props = { tools: [tool], onConfigChange: vi.fn() }
    const view = render(<CustomToolsGroup {...props} />)
    function expectActions(canImport = true) {
      expect(within(view.container.querySelector('.ui-list-pane-header')!).getByRole('button', { name: 'custom_tools.add' })).toBeVisible()
      const header = within(view.container.querySelector('header')!)
      if (canImport) expect(header.getByRole('button', { name: 'custom_tools.import' })).toBeVisible()
      else expect(header.queryByRole('button', { name: 'custom_tools.import' })).not.toBeInTheDocument()
      expect(header.getByRole('button', { name: 'custom_tools.add_directory' })).toBeVisible()
    }
    expectActions(false)
    const label = source === 'external' ? 'Shared' : `settings.skill_group_${source}`
    await openGroup(await screen.findByRole('button', { name: new RegExp(`^${label}`) }))
    expectActions()
    const header = within(view.container.querySelector('header') as HTMLElement)
    expect(header.queryByRole('button', { name: 'custom_tools.add' })).not.toBeInTheDocument()
    expect(header.getByRole('button', { name: 'custom_tools.import' })).toBeVisible()
    expect(within(view.container.querySelector('.settings-skill-tree') as HTMLElement).queryByRole('button', { name: 'custom_tools.add' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'submit_result' }))
    expectActions()
    await user.click(screen.getByRole('button', { name: 'custom_tools.expand' }))
    await user.click(await screen.findByRole('button', { name: 'asset.bin' }))
    await screen.findByText('settings.skill_binary_preview_unavailable')
    expectActions()
    view.rerender(<CustomToolsGroup {...props} catalogView={<div>Catalog</div>} />)
    expectActions(false)
    view.rerender(<CustomToolsGroup {...props} />)
    expectActions()
    await openGroup(screen.getByRole('button', { name: /^custom_tools.all/ }))
    expectActions(false)
  })
  it('opens source and tool directories from their titles and the tool location using the keyboard', async () => {
    const user = userEvent.setup()
    const showItemInFolder = vi.fn(async () => '')
    vi.stubGlobal('gale', { tools: toolApi, files: { showItemInFolder } })
    serverTools = [toolPackageFixture(definition)]
    const view = render(<Harness />)
    await openGroup(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
    const detail = within(view.container.querySelector('.settings-skill-viewer') as HTMLElement)
    const rootTitle = detail.getByRole('button', { name: 'settings.skill_group_user' })
    rootTitle.focus()
    await user.keyboard('{Enter}')
    expect(showItemInFolder).toHaveBeenLastCalledWith('/tools')
    await user.click(screen.getByRole('button', { name: 'submit_result' }))
    detail.getByRole('button', { name: 'submit_result' }).focus()
    await user.keyboard(' ')
    expect(showItemInFolder).toHaveBeenLastCalledWith(serverTools[0].directory)
    expect(showItemInFolder).toHaveBeenCalledTimes(2)
    expect(detail.getByText('custom_tools.path')).toBeVisible()
    detail.getByRole('button', { name: serverTools[0].directory }).focus()
    await user.keyboard('{Enter}')
    expect(showItemInFolder).toHaveBeenLastCalledWith(serverTools[0].directory)
    expect(showItemInFolder).toHaveBeenCalledTimes(3)
    expect(screen.queryByRole('button', { name: 'common.open' })).not.toBeInTheDocument()
  })
  it('captures the selected physical tool source across a pending import and reports a later list failure separately', async () => {
    const root = { id: 'shared', name: 'Shared', source: 'external' as const, path: '/linked-source', resolvedPath: '/source-a' }
    let snapshot: ToolSnapshot = { roots: [root], tools: [] }
    let finish!: (value: Awaited<ReturnType<typeof window.gale.tools.importDirectories>>) => void
    const importDirectories = vi.fn(() => new Promise<Awaited<ReturnType<typeof window.gale.tools.importDirectories>>>(resolve => { finish = resolve }))
    const get = vi.fn(async () => snapshot)
    vi.stubGlobal('gale', { tools: { ...toolApi, get, importDirectories } })
    const view = render(<CustomToolsGroup tools={[]} onConfigChange={vi.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: /^Shared/ }))
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.import' }))
    expect(importDirectories).toHaveBeenCalledExactlyOnceWith(root.id, '/source-a')
    snapshot = { roots: [{ ...root, resolvedPath: '/source-b' }], tools: [] }
    view.rerender(<CustomToolsGroup tools={[]} onConfigChange={vi.fn()} />)
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    await act(async () => finish({ status: 'error', error: { code: 'failed', detail: 'Tool directory changed before import.' } }))
    expect(screen.getByRole('button', { name: 'custom_tools.import' })).toBeEnabled()
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.import' }))
    expect(importDirectories).toHaveBeenLastCalledWith(root.id, '/source-b')
    get.mockRejectedValueOnce(new Error('Catalog unavailable after import'))
    await act(async () => finish({ status: 'imported', ids: ['shared:imported'], names: ['imported'] }))
    expect(notice.success).toHaveBeenCalledWith('custom_tools.imported')
    expect(notice.error).toHaveBeenCalledWith('Catalog unavailable after import', expect.anything())
    expect(importDirectories).toHaveBeenCalledTimes(2)
  })
  it.each(['user', 'external'] as const)('imports into the selected %s group and selects the imported tool', async source => {
    const imported = { ...toolPackageFixture(definition), source, rootId: source }
    const get = vi.fn(async () => ({ roots: [{ id: source, name: 'Shared', source, path: '/tools' }], tools: serverTools }))
    const importDirectories = vi.fn(async () => { serverTools = [imported]; return { status: 'imported', ids: [imported.id], names: [imported.name] } })
    vi.stubGlobal('gale', { tools: { ...toolApi, get, importDirectories } })
    render(<Harness />)
    expect(screen.queryByRole('button', { name: 'custom_tools.import' })).not.toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: source === 'user' ? /^settings.skill_group_user/ : /^Shared/ }))
    fireEvent.click(screen.getByRole('button', { name: 'custom_tools.import' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'submit_result', pressed: true })).toBeVisible())
    expect(importDirectories).toHaveBeenCalledExactlyOnceWith(source, '/tools')
    expect(notice.success).toHaveBeenCalledWith('custom_tools.imported')
    expect(screen.getByRole('button', { name: 'custom_tools.edit_information' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'custom_tools.import' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: /^custom_tools.all/ }))
    expect(screen.queryByRole('button', { name: 'custom_tools.import' })).not.toBeInTheDocument()
  })
  it.each(['cancelled', 'error'])('preserves the current list when import is %s', async status => {
    const change = vi.fn()
    const importDirectories = vi.fn(async () => ({ status, error: { code: 'already_exists', name: 'submit_result' } }))
    vi.stubGlobal('gale', { tools: { ...toolApi, importDirectories } })
    serverTools = [toolPackageFixture(definition)]
    render(<CustomToolsGroup tools={serverTools} onConfigChange={change} />)
    fireEvent.click(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
    fireEvent.click(screen.getByRole('button', { name: 'custom_tools.import' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'custom_tools.import' })).toBeEnabled())
    expect(change).not.toHaveBeenCalled()
    expect(screen.getByRole('list', { name: 'custom_tools.title' })).toHaveTextContent('submit_result')
    if (status === 'error') expect(notice.error).toHaveBeenCalledWith('custom_tools.import_error_already_exists', { id: 'settings-tool-status' })
    else expect(notice.error).not.toHaveBeenCalled()
  })
  it.each([false, true])('edits individual tools only in custom mode and preserves selections through off (%s)', async subagent => {
    function Capabilities() {
      const [value, setValue] = useState(structuredClone(defaultCapabilities))
      return <CapabilityEditor subagent={subagent} value={value} onChange={setValue}
        customTools={[toolPackageFixture(definition), toolPackageFixture({ ...definition, id: 'other', name: 'other_tool' })]} />
    }
    render(<Capabilities />)
    openToolCapabilities()
    const mode = within(screen.getByRole('radiogroup', { name: 'custom_tools.title' }))
    expect(capabilityToggle('User submit_result')).toBeChecked()
    expect(capabilityToggle('User submit_result')).toBeDisabled()
    await userEvent.click(capabilityToggle('User submit_result'))
    expect(capabilityToggle('User submit_result')).toBeChecked()
    await userEvent.click(mode.getByRole('radio', { name: 'capabilities.custom' }))
    expect(capabilityToggle('User submit_result')).not.toBeChecked()
    await userEvent.click(capabilityToggle('User submit_result'))
    expect(capabilityToggle('User submit_result')).toBeChecked()
    expect(capabilityToggle('User other_tool')).not.toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: 'settings.capabilities_disable_all' }))
    expect(capabilityToggle('User submit_result')).not.toBeChecked()
    expect(capabilityToggle('User submit_result')).toBeDisabled()
    await userEvent.click(capabilityToggle('User other_tool'))
    expect(capabilityToggle('User other_tool')).not.toBeChecked()
    await userEvent.click(mode.getByRole('radio', { name: 'capabilities.custom' }))
    expect(capabilityToggle('User submit_result')).toBeChecked()
    expect(capabilityToggle('User other_tool')).not.toBeChecked()
    if (subagent) expect(capabilityToggle('custom_tools.project_tools')).toBeChecked()
  })
  it('shows the project tools grant in the collapsed subagent summary independently of individual tools', () => {
    function Capabilities() {
      const [value, setValue] = useState<AgentCapabilities>({ ...defaultCapabilities, customTools: { mode: 'custom', project: true, entries: [] } })
      return <CapabilityEditor subagent value={value} onChange={setValue} />
    }
    render(<Capabilities />)
    const heading = screen.getByRole('button', { name: 'custom_tools.title' })
    expect(heading).toHaveAttribute('aria-expanded', 'false')
    expect(heading).toHaveTextContent('0/0 + custom_tools.project_tools_summary')
    fireEvent.click(heading)
    fireEvent.click(capabilityToggle('custom_tools.project_tools'))
    fireEvent.click(heading)
    expect(heading).toHaveTextContent(/0\/0$/)
  })
  it.each([false, true])('groups custom tools by source and retains missing selections (%s)', subagent => {
    const tools: ToolPackage[] = [
      { ...toolPackageFixture({ ...definition, id: 'external' }), source: 'external', rootId: 'external', rootName: 'Shared' },
      { ...toolPackageFixture({ ...definition, id: 'project' }), source: 'project', rootId: 'project', rootName: 'Project' },
      toolPackageFixture(definition)
    ]
    function Capabilities() {
      const [value, setValue] = useState<AgentCapabilities>({ ...structuredClone(defaultCapabilities), customTools: selectedTools(['missing']) })
      return <CapabilityEditor subagent={subagent} value={value} onChange={setValue} customTools={tools} />
    }
    render(<Capabilities />)
    fireEvent.click(screen.getByRole('button', { name: 'custom_tools.title' }))
    for (const name of ['settings.skill_group_user', 'Shared', 'capabilities.other_tools']) expect(screen.getByText(name)).toBeVisible()
    expect(Boolean(screen.queryByText('settings.skill_group_project'))).toBe(!subagent)
    expect(capabilityToggle('capabilities.deleted')).toBeChecked()
    fireEvent.click(capabilityToggle('capabilities.deleted'))
    expect(screen.queryByText('capabilities.other_tools')).toBeNull()
  })
  it.each([['', 0], ['0', 0], ['7200', 7200]] as const)('saves the timeout draft %s as %s seconds', async (value, timeoutSeconds) => {
    const onSave = vi.fn(async () => {})
    const onClose = vi.fn()
    render(<CustomToolEditor tool={{ ...definition, timeoutSeconds: 120 }} onSave={onSave} onClose={onClose} />)
    const field = screen.getByRole('spinbutton', { name: 'custom_tools.timeout' })
    expect(field).toHaveValue('120')
    fireEvent.change(field, { target: { value } })
    if (timeoutSeconds === 0) expect(field).toHaveValue('')
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ timeoutSeconds }))
  })
  it('explains the missing background dependency without losing the saved selection', () => {
    const props = { value: { ...defaultCapabilities, backgroundTools: false, customTools: selectedTools(['stable']) },
      customTools: [toolPackageFixture({ ...definition, interactive: true })], onChange: vi.fn() }
    const view = render(<CapabilityEditor {...props} />)
    openToolCapabilities()
    expect(capabilityToggle('User submit_result')).toBeChecked()
    expect(screen.getByText('custom_tools.requires_background')).not.toBeVisible()
    const count = screen.getByRole('button', { name: 'custom_tools.title' }).querySelector('small')
    expect(count).toHaveTextContent(/^1\/1$/)
    view.rerender(<CapabilityEditor {...props} value={{ ...props.value, backgroundTools: true }} />)
    expect(screen.queryByText('custom_tools.requires_background')).toBeNull()
    expect(count).toHaveTextContent(/^1\/1$/)
    expect(capabilityToggle('User submit_result')).toBeChecked()
  })
  it('edits disabled tools and background-dependent tools without making them effective', () => {
    function DisabledTools() {
      const [value, setValue] = useState<AgentCapabilities>({ ...defaultCapabilities, backgroundTools: false,
        customTools: { mode: 'custom', project: false, entries: [] } })
      return <CapabilityEditor value={value} onChange={setValue} customTools={[
        { ...toolPackageFixture(definition), enabled: false },
        toolPackageFixture({ ...definition, id: 'interactive', name: 'interactive', interactive: true })
      ]} />
    }
    render(<DisabledTools />)
    openToolCapabilities()
    for (const name of ['User submit_result', 'User interactive']) {
      const toggle = capabilityToggle(name)
      expect(toggle).toBeEnabled()
      fireEvent.click(toggle)
      expect(toggle).toBeChecked()
    }
    expect(screen.getByRole('button', { name: 'custom_tools.title' }).querySelector('small')).toHaveTextContent(/^2\/2$/)
    expect(capabilityToggle('User submit_result')).toHaveAccessibleDescription('capabilities.globally_disabled')
    expect(screen.queryByText('capabilities.inactive')).toBeNull()
    expect(screen.getByText('custom_tools.requires_background')).not.toBeVisible()
  })
  it('does not mark a usable tool shadowed by an interactive tool whose dependency is disabled', () => {
    const projectTool: ToolPackage = { ...toolPackageFixture({ ...definition, id: 'project:root:stable', interactive: true }),
      source: 'project', rootId: 'project', rootName: 'Project' }
    const props = { value: { ...defaultCapabilities, backgroundTools: false, customTools: selectedTools(['project:root:stable', 'stable']) },
      customTools: [projectTool, toolPackageFixture(definition)], onChange: vi.fn() }
    const view = render(<CapabilityEditor {...props} />)
    openToolCapabilities()
    expect(screen.queryByText('custom_tools.shadowed')).toBeNull()
    expect(capabilityToggle('User submit_result')).toBeChecked()
    view.rerender(<CapabilityEditor {...props} value={{ ...props.value, backgroundTools: true }} />)
    expect(capabilityToggle('User submit_result')).toHaveAccessibleDescription('custom_tools.shadowed_by')
    expect(screen.queryByText('custom_tools.shadowed')).toBeNull()
  })
  it('selects on click and edits only through the edit button or a double click', async () => {
    const user = userEvent.setup()
    const other = toolPackageFixture({ ...definition, id: 'other', name: 'other_tool' })
    serverTools = [toolPackageFixture(definition), other]
    const view = render(<CustomToolsGroup tools={serverTools} onConfigChange={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'custom_tools.edit_information' })).toBeNull()
    await openGroup(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))

    await user.click(screen.getByRole('button', { name: 'submit_result' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'submit_result', pressed: true })).toBeVisible()
    const edit = screen.getByRole('button', { name: 'custom_tools.edit_information' })
    expect(edit).toBeEnabled()
    expect(screen.getByRole('button', { name: 'custom_tools.delete' })).toBeEnabled()
    expect(within(view.container.querySelector('.ui-list-pane') as HTMLElement).getByRole('button', { name: 'common.move_down' })).toBeEnabled()
    expect(within(view.container.querySelector('.ui-list-pane') as HTMLElement).getByRole('button', { name: 'common.move_up' })).toBeDisabled()
    await user.click(edit)
    expect(screen.getByLabelText('custom_tools.name')).toHaveValue('submit_result')
    await user.click(screen.getByRole('button', { name: 'common.cancel' }))

    await user.click(screen.getByRole('button', { name: 'custom_tools.edit_parameters' }))
    expect(within(screen.getByRole('radiogroup', { name: 'custom_tools.editor_section' })).getByRole('radio', { name: 'custom_tools.parameter_form' })).toBeChecked()
    expect(screen.queryByRole('textbox', { name: 'custom_tools.name' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'common.cancel' }))

    await user.dblClick(screen.getByRole('button', { name: 'other_tool' }))
    expect(screen.getByLabelText('custom_tools.name')).toHaveValue('other_tool')
    await user.click(screen.getByRole('button', { name: 'common.cancel' }))
    expect(screen.getByRole('button', { name: 'submit_result', pressed: false })).toBeVisible()
    expect(screen.getByRole('button', { name: 'other_tool', pressed: true })).toBeVisible()

    serverTools = [toolPackageFixture(definition)]
    view.rerender(<CustomToolsGroup tools={serverTools} onConfigChange={vi.fn()} />)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'custom_tools.edit_information' })).toBeNull())
  })
  it('keeps unsaved input when the backdrop is clicked and still allows explicit cancellation', async () => {
    const user = userEvent.setup()
    const save = vi.fn()
    vi.stubGlobal('gale', { tools: toolApi, config: { saveCustomTool: save } })
    render(<Harness />)
    await openGroup(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
    await user.click(screen.getByRole('button', { name: 'custom_tools.add' }))
    await user.type(screen.getByLabelText('custom_tools.name'), 'draft_tool')
    const command = 'python "tools/submit.py"\n --data {{args}}'
    fireEvent.change(screen.getByLabelText('custom_tools.command'), { target: { value: command } })
    await user.click(document.querySelector('.ui-backdrop') as HTMLElement)
    expect(screen.getByRole('dialog')).toBeVisible()
    expect(screen.getByLabelText('custom_tools.name')).toHaveValue('draft_tool')
    expect(screen.getByLabelText('custom_tools.command')).toHaveValue(command)
    expect(save).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'common.cancel' }))
    await user.click(screen.getByRole('button', { name: 'common.confirm' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
  it.each(['user', 'external'] as const)('creates in %s with the current draft and keeps validation failures editable', async source => {
    const save = vi.fn().mockRejectedValueOnce(new Error('Schema required must be an array.')).mockImplementation(async (tool) => { serverTools = [
      { ...toolPackageFixture({ ...definition, id: 'discovered-id', name: 'another_tool' }), source, rootId: source },
      { ...toolPackageFixture({ ...tool, id: `${source}:abcdef123456` }), source, rootId: source }
    ]; return `${source}:abcdef123456` })
    vi.stubGlobal('gale', { tools: { ...toolApi, get: vi.fn(async () => ({ roots: [{ id: source, name: 'Shared', source, path: '/tools' }], tools: serverTools })) }, config: { saveCustomTool: save } })
    render(<Harness />)
    fireEvent.click(await screen.findByRole('button', { name: source === 'user' ? /^settings.skill_group_user/ : /^Shared/ }))
    fireEvent.click(screen.getByRole('button', { name: 'custom_tools.add' }))
    expect(screen.getByRole('checkbox', { name: 'custom_tools.interactive' })).not.toBeChecked()
    fireEvent.click(screen.getByRole('checkbox', { name: 'custom_tools.interactive' }))
    fireEvent.change(screen.getByLabelText('custom_tools.name'), { target: { value: 'submit_result' } })
    fireEvent.change(screen.getByLabelText('custom_tools.description'), { target: { value: '提交结果' } })
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'custom_tools.editor_section' })).getByRole('radio', { name: 'custom_tools.parameter_form' }))
    fireEvent.click(screen.getByRole('radio', { name: 'settings.file_source' }))
    fireEvent.change(screen.getByLabelText('custom_tools.schema'), { target: { value: '{"type":"object","required":"bad"}' } })
    const command = 'python "script with spaces.py"\n  --mode validate --data {{args}} --verbose'
    fireEvent.change(screen.getByLabelText('custom_tools.command'), { target: { value: command } })
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }))
    await waitFor(() => expect(screen.getAllByRole('alert').some(alert => alert.textContent?.includes('Schema required'))).toBe(true))
    expect(screen.getByLabelText('custom_tools.name')).toHaveValue('submit_result')
    fireEvent.change(screen.getByLabelText('custom_tools.schema'), { target: { value: '{"type":"object","properties":{}}' } })
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(save.mock.lastCall?.[0]).toMatchObject({ rootId: source, name: 'submit_result', description: '提交结果', command, interactive: true, inputSchema: { type: 'object', properties: {} } })
    expect(save.mock.lastCall?.[0]).not.toHaveProperty('id')
    expect(screen.getByRole('button', { name: 'submit_result', pressed: true })).toBeVisible()
  })
  it.each([false, true])('preserves explicit capability selection through rename and deletion (subagent %s)', async (subagent) => {
    const onChange = vi.fn()
    const props = { subagent, value: { ...defaultCapabilities, customTools: selectedTools(['stable']) }, onChange }
    const { rerender } = render(<CapabilityEditor {...props} customTools={[toolPackageFixture(definition)]} />)
    openToolCapabilities()
    expect(capabilityToggle('User submit_result')).toBeChecked()
    rerender(<CapabilityEditor {...props} customTools={[toolPackageFixture({ ...definition, name: 'renamed' }), toolPackageFixture({ ...definition, id: 'new', name: 'new_tool' })]} />)
    expect(capabilityToggle('User renamed')).toBeChecked()
    expect(capabilityToggle('User new_tool')).not.toBeChecked()
    rerender(<CapabilityEditor {...props} customTools={[]} />)
    fireEvent.click(capabilityToggle('capabilities.deleted'))
    expect(onChange.mock.lastCall?.[0].customTools).toMatchObject(selectedTools())
  })
})

it('browses external packages and removes only their source reference', async () => {
  const user = userEvent.setup()
  const externalTool = { ...toolPackageFixture(definition), rootId: 'external-test', rootName: 'Shared', source: 'external' as const }
  const root = { id: 'external-test', name: 'Shared', source: 'external', path: '/shared' }
  const listFiles = vi.fn(async () => [{ name: 'TOOL.json', path: '/shared/tool/TOOL.json', relativePath: 'TOOL.json', kind: 'text' }])
  const readFile = vi.fn(async () => ({ name: 'TOOL.json', path: '/shared/tool/TOOL.json', relativePath: 'TOOL.json', resolvedPath: '/shared/tool/TOOL.json', size: 4, kind: 'text', content: 'manifest preview' }))
  const removeDirectory = vi.fn(async () => {})
  const api = { ...toolApi, get: vi.fn(async () => ({ roots: [root], tools: [externalTool] })), listFiles, readFile, removeDirectory }
  vi.stubGlobal('gale', { tools: api })
  render(<CustomToolsGroup tools={[externalTool]} onConfigChange={vi.fn()} />)
  await openGroup(await screen.findByRole('button', { name: /^Shared/ }))
  await user.click(screen.getByRole('button', { name: 'submit_result' }))
  expect(screen.getByRole('button', { name: 'custom_tools.import' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'custom_tools.edit_information' })).toBeEnabled()
  await user.click(screen.getByRole('button', { name: 'custom_tools.edit_information' }))
  expect(screen.getByLabelText('custom_tools.name')).toHaveValue('submit_result')
  await user.click(screen.getByRole('button', { name: 'common.cancel' }))
  expect(screen.getByRole('button', { name: 'custom_tools.delete' })).toBeEnabled()
  await user.click(screen.getByRole('button', { name: 'custom_tools.expand' }))
  await user.click(await screen.findByRole('button', { name: 'TOOL.json' }))
  expect(await screen.findByText('manifest preview')).toBeVisible()
  expect(screen.getByRole('button', { name: 'custom_tools.import' })).toBeVisible()
  expect(readFile).toHaveBeenCalledWith('stable', 'TOOL.json')
  await openGroup(screen.getByRole('button', { name: /^Shared/ }))
  await user.click(screen.getByRole('button', { name: 'custom_tools.remove_directory' }))
  expect(screen.getByRole('alertdialog')).toHaveTextContent('custom_tools.remove_directory_hint')
  expect(removeDirectory).not.toHaveBeenCalled()
})
