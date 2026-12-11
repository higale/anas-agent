import { fixtureKey } from '../../../../test/resourceFixtures'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultCapabilities } from '@shared/agentCapabilities'
import type { AppConfigSnapshot, Project, ProjectCreateRequest, SkillCatalogInput, SkillSnapshot } from '@shared/types'
import type { ResourceDirectory } from '@shared/resourceIdentity'
import type { ToolSnapshot } from '@shared/toolPackages'
import { ProjectDialog } from './ProjectDialog'

const translate = vi.hoisted(() => (key: string) => key)
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate }) }))
vi.mock('../plugins/usePlugins', () => ({ usePlugins: () => ({ plugins: [], error: undefined }) }))
vi.mock('../notice', () => ({ notice: { error: vi.fn(), dismiss: vi.fn() } }))
vi.mock('../icons/IconPicker', () => ({ IconPicker: () => null }))
vi.mock('./ProjectPromptPreviews', () => ({ ProjectPromptPreviews: () => null }))
vi.mock('../model/ModelPicker', () => ({ ModelPicker: () => null }))
vi.mock('../model/ModelParameterPresetPicker', () => ({ ModelParameterPresetPicker: () => null }))
vi.mock('../chat/ComposerAccessPicker', () => ({ ComposerAccessPicker: () => null }))

const directories = {
  skill: { id: fixtureKey('library'), name: 'Skills library', path: '/custom/skills' },
  tool: { id: fixtureKey('library'), name: 'Tools library', path: '/custom/tools' }
} satisfies Record<string, ResourceDirectory>
type Kind = 'skill' | 'tool'
const sourceId = (id: string) => `project:${id}`
function catalog(kind: Kind, directory: ResourceDirectory): SkillSnapshot | ToolSnapshot {
  const id = sourceId(directory.id)
  if (kind === 'skill') return { roots: [{ ...directory, id, kind: 'project', available: true, removable: false }], skills: [{
    id: `${id}:guide`, rootId: id, name: 'guide', description: 'Read the guide', source: 'project', rootName: directory.name,
    dirPath: `${directory.path}/guide`, relativePath: 'guide', modelAvailable: true, userAvailable: true, linked: false
  }] }
  return { roots: [{ ...directory, id, source: 'project' }], tools: [{ id: `${id}:lookup`, rootId: id, rootName: directory.name,
    name: 'lookup', description: 'Look up data', directory: `${directory.path}/lookup`, source: 'project',
    definition: { id: `${id}:lookup`, name: 'lookup', description: 'Look up data', command: 'node run.js', inputSchema: {}, timeoutSeconds: 60, interactive: false }
  }] }
}
function fixture() {
  const capabilities = structuredClone(defaultCapabilities)
  capabilities.skills = { mode: 'custom', project: false, entries: [{ id: `${sourceId(fixtureKey('library'))}:guide`, model: true, shortcut: false }] }
  capabilities.customTools = { mode: 'custom', project: false, entries: [`${sourceId(fixtureKey('library'))}:lookup`] }
  const fields = { capabilities, skillDirectories: [directories.skill], toolDirectories: [directories.tool] }
  const project = { id: 'project-one', name: 'Project', sourceFolders: [], prompt: '', codingMode: false,
    pinned: false, collapsed: false, createdAt: '', updatedAt: '', ...fields } satisfies Project
  const config = { experts: [], providers: [], subagents: [], mcpServers: [], customTools: [], settings: { language: 'en' } } as unknown as AppConfigSnapshot
  return { config, project }
}
const saveProject = vi.fn(async (_request: ProjectCreateRequest) => fixture().project)
const getSkills = vi.fn<(input: SkillCatalogInput) => Promise<SkillSnapshot>>()
const getTools = vi.fn<(input: { toolDirectories?: ResourceDirectory[] }) => Promise<ToolSnapshot>>()
function configure() {
  const value = fixture()
  getSkills.mockImplementation(async input => catalog('skill', input.skillDirectories?.[0] ?? directories.skill) as SkillSnapshot)
  getTools.mockImplementation(async input => catalog('tool', input.toolDirectories?.[0] ?? directories.tool) as ToolSnapshot)
  vi.stubGlobal('gale', {
    skills: { get: getSkills }, tools: { get: getTools },
    mcp: { status: vi.fn(async () => null), onStatus: vi.fn(() => () => {}) }, app: { getRuntimeTools: vi.fn(async () => ({ tools: [] })) },
    projects: { getDefaultDirectory: vi.fn(async () => '/projects') }
  })
  return value
}
beforeEach(() => { getSkills.mockReset(); getTools.mockReset(); saveProject.mockClear() })
afterEach(() => vi.unstubAllGlobals())

describe('project resource directory name edits', () => {
  it.each((['skill', 'tool'] as const).flatMap(kind => (['all', 'off'] as const).map(mode => ({ kind, mode }))))(
    'adds and removes $kind directories without changing $mode mode', async ({ kind, mode }) => {
      const value = configure()
      const capabilities = value.project.capabilities
      capabilities.skills.mode = mode === 'all' ? 'default' : 'off'
      capabilities.customTools.mode = mode
      getSkills.mockImplementation(async input => {
        const directory = input.skillDirectories?.[0]
        return directory ? catalog('skill', directory) as SkillSnapshot : { roots: [], skills: [] }
      })
      getTools.mockImplementation(async input => {
        const directory = input.toolDirectories?.[0]
        return directory ? catalog('tool', directory) as ToolSnapshot : { roots: [], tools: [] }
      })
      window.gale.projects.chooseSkillDirectories = vi.fn(async () => ({ status: 'ok' as const, value: [directories.skill] }))
      window.gale.projects.chooseToolDirectories = vi.fn(async () => ({ status: 'ok' as const, value: [directories.tool] }))
      render(<ProjectDialog open project={value.project} config={value.config} onClose={vi.fn()} onSave={saveProject} />)
      const label = kind === 'skill' ? 'settings.capability_skills' : 'custom_tools.title'
      await userEvent.click(screen.getByRole('button', { name: label }))
      const directory = await screen.findByRole('region', { name: directories[kind].path })
      await waitFor(() => expect(within(directory).getByRole('button', { name: `project.remove_${kind}_directory` })).toBeEnabled())
      expect(within(directory).getByRole('checkbox')).toBeDisabled()
      expect(within(directory).queryByRole('textbox', { name: 'resource.name' })).not.toBeInTheDocument()
      expect(within(directory).getByRole('button', { name: 'common.edit' })).toBeEnabled()
      await userEvent.click(within(directory).getByRole('button', { name: `project.remove_${kind}_directory` }))
      await waitFor(() => expect(screen.queryByRole('region', { name: directories[kind].path })).not.toBeInTheDocument())
      await userEvent.click(screen.getByRole('button', { name: `project.add_${kind}_directories` }))
      const restored = await screen.findByRole('region', { name: directories[kind].path })
      expect(within(restored).getByRole('checkbox')).toBeDisabled()
      expect(within(restored).getByRole('checkbox')).toHaveProperty('checked', mode === 'all')
      expect(within(screen.getByRole('radiogroup', { name: label })).getByRole('radio', { name: `capabilities.${mode}` })).toBeChecked()
      const field = kind === 'skill' ? 'skillDirectories' : 'toolDirectories'
      const selection = kind === 'skill' ? 'skills' : 'customTools'
      const expectedMode = kind === 'skill' && mode === 'all' ? 'default' : mode
      await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
      expect(saveProject).toHaveBeenCalledWith(expect.objectContaining({
        [field]: [directories[kind]], capabilities: expect.objectContaining({ [selection]: expect.objectContaining({ mode: expectedMode, entries: [] }) })
      }))
    })

  it('keeps project tool selections read-only until their first catalog is available', async () => {
    const value = configure()
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    getTools.mockImplementation(async input => { await pending; return catalog('tool', input.toolDirectories?.[0] ?? directories.tool) as ToolSnapshot })
    render(<ProjectDialog open project={value.project} config={value.config} onClose={vi.fn()} onSave={saveProject} />)
    await userEvent.click(screen.getByRole('button', { name: 'custom_tools.title' }))
    const selection = await screen.findByRole('checkbox', { name: 'capabilities.deleted' })
    expect(selection).toBeChecked()
    expect(selection).toBeDisabled()
    await userEvent.click(selection)
    await act(async () => finish())
    const directory = await screen.findByRole('region', { name: directories.tool.path })
    expect(within(directory).getByRole('checkbox')).toBeChecked()
    expect(within(directory).getByRole('checkbox')).toBeEnabled()
  })

  it.each([false, true])('drops canceled directory catalogs before reopening a project (existing: %s), even when the next read fails', async existing => {
    const value = configure()
    const canceled = { id: fixtureKey('canceled'), name: 'Canceled library', path: '/canceled' }
    getSkills.mockImplementation(async input => input.skillDirectories?.[0]
      ? catalog('skill', input.skillDirectories[0]) as SkillSnapshot : { roots: [], skills: [] })
    getTools.mockResolvedValue({ roots: [], tools: [] })
    window.gale.projects.chooseSkillDirectories = vi.fn(async () => ({ status: 'ok' as const, value: [canceled] }))
    const project = existing ? { ...value.project, skillDirectories: [], toolDirectories: [] } : undefined
    const props = { project, config: value.config, onClose: vi.fn(), onSave: saveProject }
    const view = render(<ProjectDialog {...props} open />)
    await userEvent.click(screen.getByRole('button', { name: 'settings.capability_skills' }))
    await userEvent.click(within(screen.getByRole('radiogroup', { name: 'settings.capability_skills' })).getByRole('radio', { name: 'capabilities.custom' }))
    await userEvent.click(screen.getByRole('button', { name: 'project.add_skill_directories' }))
    await screen.findByRole('region', { name: canceled.path })
    await userEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    expect(saveProject).not.toHaveBeenCalled()
    view.rerender(<ProjectDialog {...props} open={false} />)
    getSkills.mockRejectedValue(new Error('Catalog unavailable'))
    view.rerender(<ProjectDialog {...props} open />)
    await screen.findByRole('alert')
    expect(getSkills.mock.lastCall?.[0].skillDirectories).toEqual([])
    expect(screen.queryByRole('region', { name: canceled.path, hidden: true })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'settings.capability_skills' }).closest('[inert]')).toBeNull()
    expect(screen.getByRole('button', { name: 'common.retry' }).closest('[inert]')).toBeNull()
  })

  it.each(['skill', 'tool'] as const)(
    'retains %s drafts and locks stale choices after a failed catalog read until retry succeeds', async kind => {
      const value = configure()
      const user = userEvent.setup()
      render(<ProjectDialog open project={value.project} config={value.config} onClose={vi.fn()} onSave={saveProject} />)
      await user.click(screen.getByRole('button', { name: kind === 'skill' ? 'settings.capability_skills' : 'custom_tools.title' }))
      const directory = await screen.findByRole('region', { name: directories[kind].path })
      await user.click(within(directory).getByRole('button', { name: 'common.edit' }))
      const input = within(directory).getByRole('textbox', { name: 'resource.name' })
      const item = within(directory).getByRole('checkbox')
      if (kind === 'skill') getSkills.mockRejectedValueOnce(new Error('Directory read failed'))
      else getTools.mockRejectedValueOnce(new Error('Directory read failed'))
      await user.clear(input); await user.type(input, 'renamed'); await user.tab()
      const retry = await screen.findByRole('button', { name: 'common.retry' })
      expect(input).toBeInTheDocument()
      expect(input).toHaveValue('renamed')
      expect(item).toBeInTheDocument()
      expect(item).not.toBeDisabled()
      expect(item.closest('[inert]')).not.toBeNull()
      await user.click(retry)
      await waitFor(() => expect(directory.closest('[inert]')).toBeNull())
      expect(screen.getByRole('region', { name: directories[kind].path })).toBe(directory)
      expect(within(directory).queryByRole('textbox', { name: 'resource.name' })).not.toBeInTheDocument()
      expect(within(directory).getByText('renamed')).toBeVisible()
      expect(within(directory).getByRole('checkbox')).toBeChecked()
    })

  it.each((['skill', 'tool'] as const).flatMap(kind => (['all', 'custom', 'off'] as const).map(mode => ({ kind, mode }))))(
    'keeps $kind nodes, selections and $mode mode stable while changing the directory name', async ({ kind, mode }) => {
      const value = configure()
      value.project.capabilities.skills.mode = mode === 'all' ? 'default' : mode
      value.project.capabilities.customTools.mode = mode
      const user = userEvent.setup()
      render(<ProjectDialog open project={value.project} config={value.config} onClose={vi.fn()} onSave={saveProject} />)
      await waitFor(() => expect(getSkills).toHaveBeenCalled())
      await user.click(screen.getByRole('button', { name: kind === 'skill' ? 'settings.capability_skills' : 'custom_tools.title' }))
      const directory = await screen.findByRole('region', { name: directories[kind].path })
      expect(within(directory).queryByRole('textbox', { name: 'resource.name' })).not.toBeInTheDocument()
      await user.click(within(directory).getByRole('button', { name: 'common.edit' }))
      const input = within(directory).getByRole('textbox', { name: 'resource.name' })
      expect(input).toHaveFocus()
      const grid = directory.querySelector('.ui-grid-auto')!
      const item = within(directory).getByRole('checkbox')
      expect(item).toHaveProperty('checked', mode !== 'off')
      expect(item).toHaveProperty('disabled', mode !== 'custom')
      const callsBefore = (kind === 'skill' ? getSkills : getTools).mock.calls.length
      let release!: () => void
      const waiting = new Promise<void>(resolve => { release = resolve })
      const next = { ...directories[kind], name: 'Renamed library' }
      if (kind === 'skill') getSkills.mockImplementationOnce(async () => { await waiting; return catalog(kind, next) as SkillSnapshot })
      else getTools.mockImplementationOnce(async () => { await waiting; return catalog(kind, next) as ToolSnapshot })
      await user.clear(input); await user.type(input, next.name); await user.tab()
      await waitFor(() => expect(kind === 'skill' ? getSkills : getTools).toHaveBeenCalledTimes(callsBefore + 1))
      expect(input).toBeInTheDocument()
      expect(directory.querySelector('.ui-grid-auto')).toBe(grid)
      expect(item).toBeInTheDocument()
      expect(item).toHaveProperty('disabled', mode !== 'custom')
      expect(item).toHaveProperty('checked', mode !== 'off')
      expect(directory.closest('[inert]')).not.toBeNull()
      await act(async () => release())
      await waitFor(() => expect(directory.closest('[inert]')).toBeNull())
      expect(screen.getByRole('region', { name: directories[kind].path })).toBe(directory)
      expect(within(directory).queryByRole('textbox', { name: 'resource.name' })).not.toBeInTheDocument()
      expect(within(directory).getByText(next.name)).toBeVisible()
      expect(directory.querySelector('.ui-grid-auto')).toBe(grid)
      expect(within(directory).getByRole('checkbox')).toHaveProperty('checked', mode !== 'off')
      expect(within(directory).getByRole('checkbox')).toHaveProperty('disabled', mode !== 'custom')
      expect(screen.queryByText('capabilities.missing_references')).toBeNull()
      const expectedCapabilities = structuredClone(value.project.capabilities)

      await user.click(screen.getByRole('button', { name: 'common.save' }))
      await waitFor(() => expect(saveProject).toHaveBeenCalled())
      expect(saveProject.mock.calls[0][0].capabilities).toEqual(expectedCapabilities)
      expect(saveProject.mock.calls[0][0][kind === 'skill' ? 'skillDirectories' : 'toolDirectories']).toEqual([next])
    })
})
