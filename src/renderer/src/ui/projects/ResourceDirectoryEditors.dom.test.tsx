import { fixtureKey } from '../../../../test/resourceFixtures'
import { useState } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultCapabilities } from '@shared/agentCapabilities'
import type { AppConfigSnapshot, Project, ProjectCreateRequest, SkillCatalogInput, SkillSnapshot } from '@shared/types'
import type { ResourceDirectory } from '@shared/resourceIdentity'
import type { ToolSnapshot } from '@shared/toolPackages'
import type { Expert } from '@shared/expert'
import { expertSaveConflict } from '@shared/expertPackages'
import { ProjectDialog } from './ProjectDialog'
import { ExpertSettingsHarness as ExpertSettings } from '../../test/ExpertSettingsHarness'

const translate = vi.hoisted(() => (key: string) => key)
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate }) }))
vi.mock('../plugins/usePlugins', () => ({ usePlugins: () => ({ plugins: [], error: undefined }) }))
vi.mock('../notice', () => ({ notice: { error: vi.fn(), dismiss: vi.fn() } }))
vi.mock('./ProjectAppearancePicker', () => ({ ProjectAppearancePicker: () => null }))
vi.mock('./ProjectPromptPreviews', () => ({ ProjectPromptPreviews: () => null }))
vi.mock('../model/ModelPicker', () => ({ ModelPicker: () => null }))
vi.mock('../model/ModelParameterPresetPicker', () => ({ ModelParameterPresetPicker: () => null }))
vi.mock('../chat/ComposerAccessPicker', () => ({ ComposerAccessPicker: () => null }))

const directories = {
  skill: { id: fixtureKey('library'), name: 'Skills library', path: '/custom/skills' },
  tool: { id: fixtureKey('library'), name: 'Tools library', path: '/custom/tools' }
} satisfies Record<string, ResourceDirectory>
type Host = 'project' | 'expert'
type Kind = 'skill' | 'tool'
const sourceId = (host: Host, kind: Kind, id: string) => host === 'expert' ? `expert:${fixtureKey('reader')}:${kind}:${id}` : `project:${id}`
function catalog(host: Host, kind: Kind, directory: ResourceDirectory): SkillSnapshot | ToolSnapshot {
  const id = sourceId(host, kind, directory.id)
  if (kind === 'skill') return { roots: [{ ...directory, id, kind: host, available: true, removable: false }], skills: [{
    id: `${id}:guide`, rootId: id, name: 'guide', description: 'Read the guide', source: host, rootName: directory.name,
    dirPath: `${directory.path}/guide`, relativePath: 'guide', modelAvailable: true, userAvailable: true, linked: false
  }] }
  return { roots: [{ ...directory, id, source: host }], tools: [{ id: `${id}:lookup`, rootId: id, rootName: directory.name,
    name: 'lookup', description: 'Look up data', directory: `${directory.path}/lookup`, source: host,
    definition: { id: `${id}:lookup`, name: 'lookup', description: 'Look up data', command: 'node run.js', inputSchema: {}, timeoutSeconds: 60, interactive: false }
  }] }
}
function fixture(host: Host) {
  const capabilities = structuredClone(defaultCapabilities)
  capabilities.skills = { mode: 'custom', project: false, entries: [{ id: `${sourceId(host, 'skill', fixtureKey('library'))}:guide`, model: true, shortcut: false }] }
  capabilities.customTools = { mode: 'custom', project: false, entries: [`${sourceId(host, 'tool', fixtureKey('library'))}:lookup`] }
  const fields = { capabilities, skillDirectories: [directories.skill], toolDirectories: [directories.tool] }
  const expert: Expert = { id: 'reader', key: fixtureKey('reader'), name: 'Reader', description: 'Read things', enabled: true, ...fields }
  const project = { id: 'project-one', name: 'Project', sourceFolders: [], prompt: '', codingMode: false,
    pinned: false, collapsed: false, createdAt: '', updatedAt: '', ...fields } satisfies Project
  const config = { experts: [expert], providers: [], subagents: [], mcpServers: [], customTools: [], settings: { language: 'en' } } as unknown as AppConfigSnapshot
  return { config, project }
}
let config: AppConfigSnapshot
const saveProject = vi.fn(async (_request: ProjectCreateRequest) => fixture('project').project)
const getSkills = vi.fn<(input: SkillCatalogInput) => Promise<SkillSnapshot>>()
const getTools = vi.fn<(input: { toolDirectories?: ResourceDirectory[]; expertSources?: { id: string; directories: ResourceDirectory[] }[] }) => Promise<ToolSnapshot>>()
function configure(host: Host) {
  const value = fixture(host)
  config = value.config
  getSkills.mockImplementation(async input => catalog(host, 'skill', input.expertSources?.[0]?.directories[0] ?? input.skillDirectories?.[0] ?? directories.skill) as SkillSnapshot)
  getTools.mockImplementation(async input => catalog(host, 'tool', input.expertSources?.[0]?.directories[0] ?? input.toolDirectories?.[0] ?? directories.tool) as ToolSnapshot)
  vi.stubGlobal('gale', {
    skills: { get: getSkills }, tools: { get: getTools },
    mcp: { status: vi.fn(async () => null), onStatus: vi.fn(() => () => {}) }, app: { getRuntimeTools: vi.fn(async () => ({ tools: [] })) },
    projects: { getDefaultDirectory: vi.fn(async () => '/projects') },
    experts: { roots: vi.fn(async () => [{ id: 'user', kind: 'user', name: 'User', path: '/experts', available: true, errors: [], expertIds: ['reader'] }]),
      save: vi.fn(async (expert: Expert) => { config = { ...config, experts: [expert] }; return expert }) },
    config: { get: vi.fn(async () => config) }
  })
  return value
}
function ExpertHarness() {
  const [snapshot, setSnapshot] = useState(config)
  return <ExpertSettings actionsTarget={null} sectionClass="" config={snapshot} onConfigChange={setSnapshot} />
}
beforeEach(() => { getSkills.mockReset(); getTools.mockReset(); saveProject.mockClear() })
afterEach(() => vi.unstubAllGlobals())

describe('embedded resource directory identity edits', () => {
  it.each((['project', 'expert'] as const).flatMap(host => (['skill', 'tool'] as const).flatMap(kind =>
    (['all', 'off'] as const).map(mode => ({ host, kind, mode })))))(
    'adds and removes $host $kind directories without changing $mode mode', async ({ host, kind, mode }) => {
      const value = configure(host)
      const capabilities = host === 'project' ? value.project.capabilities : config.experts![0].capabilities
      capabilities.skills.mode = mode === 'all' ? 'default' : 'off'
      capabilities.customTools.mode = mode
      getSkills.mockImplementation(async input => {
        const directory = input.expertSources?.[0]?.directories[0] ?? input.skillDirectories?.[0]
        return directory ? catalog(host, 'skill', directory) as SkillSnapshot : { roots: [], skills: [] }
      })
      getTools.mockImplementation(async input => {
        const directory = input.expertSources?.[0]?.directories[0] ?? input.toolDirectories?.[0]
        return directory ? catalog(host, 'tool', directory) as ToolSnapshot : { roots: [], tools: [] }
      })
      window.gale.projects.chooseSkillDirectories = vi.fn(async () => ({ status: 'ok' as const, value: [directories.skill] }))
      window.gale.projects.chooseToolDirectories = vi.fn(async () => ({ status: 'ok' as const, value: [directories.tool] }))
      if (host === 'project') render(<ProjectDialog open project={value.project} config={value.config} onClose={vi.fn()} onSave={saveProject} />)
      else render(<ExpertHarness />)
      const label = kind === 'skill' ? 'settings.capability_skills' : 'custom_tools.title'
      await userEvent.click(screen.getByRole('button', { name: label }))
      const directory = await screen.findByRole('region', { name: directories[kind].path })
      await waitFor(() => expect(within(directory).getByRole('button', { name: `project.remove_${kind}_directory` })).toBeEnabled())
      expect(within(directory).getByRole('checkbox')).toBeDisabled()
      expect(within(directory).getByRole('textbox', { name: 'resource.name' })).toBeDisabled()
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
      if (host === 'project') {
        await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
        expect(saveProject).toHaveBeenCalledWith(expect.objectContaining({
          [field]: [directories[kind]], capabilities: expect.objectContaining({ [selection]: expect.objectContaining({ mode: expectedMode, entries: [] }) })
        }))
      } else await waitFor(() => expect(config.experts![0]).toMatchObject({
        [field]: [directories[kind]], capabilities: { [selection]: { mode: expectedMode, entries: [] } }
      }))
    })

  it('keeps project tool selections read-only until their first catalog is available', async () => {
    const value = configure('project')
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    getTools.mockImplementation(async input => { await pending; return catalog('project', 'tool', input.toolDirectories?.[0] ?? directories.tool) as ToolSnapshot })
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

  it.each((['skill', 'tool'] as const).flatMap(kind => (['source', 'definition', 'removed'] as const).map(change => ({ kind, change }))))('retains a private expert $kind directory draft after an external $change change', async ({ kind, change }) => {
    configure('expert')
    window.gale.experts.resources = vi.fn(async () => ({ skills: { roots: [], skills: [] }, tools: [] }))
    config.experts![0].directory = '/first/reader'
    const original = config.experts![0]
    const props = { actionsTarget: null, sectionClass: '', onConfigChange: vi.fn() }
    const view = render(<ExpertSettings {...props} config={config} />)
    await userEvent.click(screen.getByRole('button', { name: kind === 'skill' ? 'settings.capability_skills' : 'custom_tools.title' }))
    const directory = await screen.findByRole('region', { name: directories[kind].path })
    const input = within(directory).getByRole('textbox', { name: 'resource.name' })
    await userEvent.clear(input); await userEvent.type(input, 'Private directory name')
    config = { ...config, experts: change === 'removed' ? [] : [{ ...original, description: 'External description', directory: change === 'source' ? '/next/reader' : original.directory,
      [kind === 'skill' ? 'skillDirectories' : 'toolDirectories']: [{ ...directories[kind], name: 'External library name' }] }] }
    view.rerender(<ExpertSettings {...props} config={config} />)
    expect(input).toBeInTheDocument()
    expect(input).toHaveValue('Private directory name')
    vi.mocked(window.gale.experts.save).mockRejectedValueOnce(new Error(expertSaveConflict))
    await userEvent.type(input, '{Enter}')
    await waitFor(() => expect(window.gale.experts.save).toHaveBeenCalledOnce())
    expect(vi.mocked(window.gale.experts.save).mock.lastCall![1]).toEqual(original)
    vi.mocked(window.gale.config.get).mockRejectedValueOnce(new Error('Refresh unavailable'))
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(input).toBeInTheDocument()
    expect(input).toHaveValue('Private directory name')
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(input).not.toBeInTheDocument())
    if (change === 'removed') { expect(screen.getByText('expert.empty')).toBeInTheDocument(); return }
    await userEvent.click(screen.getByRole('button', { name: kind === 'skill' ? 'settings.capability_skills' : 'custom_tools.title' }))
    const refreshed = await screen.findByRole('region', { name: directories[kind].path })
    expect(within(refreshed).getByRole('textbox', { name: 'resource.name' })).toHaveValue('External library name')
    expect(screen.getByRole('textbox', { name: 'expert.description' })).toHaveValue('External description')
  })

  it.each([false, true])('drops canceled directory catalogs before reopening a project (existing: %s), even when the next read fails', async existing => {
    const value = configure('project')
    const canceled = { id: fixtureKey('canceled'), name: 'Canceled library', path: '/canceled' }
    getSkills.mockImplementation(async input => input.skillDirectories?.[0]
      ? catalog('project', 'skill', input.skillDirectories[0]) as SkillSnapshot : { roots: [], skills: [] })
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

  it('explicitly reloads the same expert ID from its new package directory and keeps old resources hidden after a failed read', async () => {
    configure('expert')
    config.experts![0].directory = '/first/reader'
    const firstSkills = catalog('expert', 'skill', { id: 'package', name: 'First package', path: '/first/reader/skills' }) as SkillSnapshot
    firstSkills.skills[0].name = 'First package guide'
    const nextSkills = catalog('expert', 'skill', { id: 'package', name: 'Next package', path: '/next/reader/skills' }) as SkillSnapshot
    nextSkills.skills[0].name = 'Next package guide'
    const resources = vi.fn(async () => ({ skills: firstSkills, tools: [] }))
    window.gale.experts.resources = resources
    const props = { actionsTarget: null, sectionClass: '', onConfigChange: vi.fn() }
    const view = render(<ExpertSettings {...props} config={config} />)
    await screen.findByText('First package guide', { exact: true })
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    resources.mockImplementationOnce(async () => { await pending; throw new Error('New package read failed') })
    config = { ...config, experts: [{ ...config.experts![0], directory: '/next/reader' }] }
    view.rerender(<ExpertSettings {...props} config={config} />)
    expect(resources).toHaveBeenCalledOnce()
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(resources).toHaveBeenCalledTimes(2))
    expect(resources).toHaveBeenLastCalledWith('reader')
    expect(screen.queryByText('First package guide', { exact: true })).not.toBeInTheDocument()
    await act(async () => finish())
    expect(await screen.findByRole('alert')).toHaveTextContent('New package read failed')
    expect(screen.queryByText('First package guide', { exact: true })).not.toBeInTheDocument()
    resources.mockResolvedValue({ skills: nextSkills, tools: [] })
    await userEvent.click(screen.getByRole('button', { name: 'common.retry' }))
    expect(await screen.findByText('Next package guide', { exact: true })).toBeInTheDocument()
    expect(resources).toHaveBeenLastCalledWith('reader')
    expect(window.gale.experts.save).not.toHaveBeenCalled()
  })

  it.each((['project', 'expert'] as const).flatMap(host => (['skill', 'tool'] as const).map(kind => ({ host, kind }))))(
    'retains $host $kind drafts and locks stale choices after a failed catalog read until retry succeeds', async ({ host, kind }) => {
      const value = configure(host)
      const user = userEvent.setup()
      if (host === 'project') render(<ProjectDialog open project={value.project} config={value.config} onClose={vi.fn()} onSave={saveProject} />)
      else render(<ExpertHarness />)
      await user.click(screen.getByRole('button', { name: kind === 'skill' ? 'settings.capability_skills' : 'custom_tools.title' }))
      const directory = await screen.findByRole('region', { name: directories[kind].path })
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
      expect(within(directory).getByRole('textbox', { name: 'resource.name' })).toBe(input)
      expect(within(directory).getByRole('checkbox')).toBeChecked()
    })

  it.each([false, true])('refreshes expert package resources without collapsing the directory editor (failed read: %s)', async failRead => {
    configure('expert')
    config.experts![0].directory = '/experts/reader'
    const packageSkills = catalog('expert', 'skill', { id: 'package', name: 'Packaged', path: '/experts/reader/skills' }) as SkillSnapshot
    packageSkills.skills[0].name = 'Package guide'
    const resources = vi.fn(async () => ({ skills: packageSkills, tools: [] }))
    window.gale.experts.resources = resources
    const user = userEvent.setup()
    render(<ExpertHarness />)
    await waitFor(() => expect(resources).toHaveBeenCalledOnce())
    await user.click(screen.getByRole('button', { name: 'settings.capability_skills' }))
    const directory = await screen.findByRole('region', { name: directories.skill.path })
    const input = within(directory).getByRole('textbox', { name: 'resource.name' })
    const choice = screen.getByText('Package guide', { exact: true })
    let finish!: () => void
    const waiting = new Promise<void>(resolve => { finish = resolve })
    resources.mockImplementationOnce(async () => {
      await waiting
      if (failRead) throw new Error('Package catalog unavailable')
      return { skills: packageSkills, tools: [] }
    })
    await user.click(screen.getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(resources).toHaveBeenCalledTimes(2))
    await act(async () => {})
    expect(choice).toBeInTheDocument()
    expect(choice).not.toBeDisabled()
    expect(choice.closest('[inert]')).not.toBeNull()
    await user.click(choice)
    expect(window.gale.experts.save).not.toHaveBeenCalled()
    await act(async () => finish())
    if (failRead) {
      const retry = await screen.findByRole('button', { name: 'common.retry' })
      expect(retry.closest('[inert]')).toBeNull()
      expect(screen.getByRole('alert')).toHaveTextContent('Package catalog unavailable')
      expect(choice).toBeInTheDocument()
      expect(choice.closest('[inert]')).not.toBeNull()
      await user.click(choice)
      await user.click(screen.getByRole('button', { name: 'settings.capabilities_disable_all' }))
      expect(window.gale.experts.save).not.toHaveBeenCalled()
      await user.click(retry)
      await waitFor(() => expect(resources).toHaveBeenCalledTimes(3))
    }
    await waitFor(() => expect(choice.closest('[inert]')).toBeNull())
    expect(input).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'settings.capability_skills' })).toHaveAttribute('aria-expanded', 'true')
  })

  it.each((['project', 'expert'] as const).flatMap(host => (['skill', 'tool'] as const).flatMap(kind => (['name'] as const).map(field => ({ host, kind, field }))))) (
    'keeps $host $kind nodes and selections stable while changing $field', async ({ host, kind, field }) => {
      const value = configure(host)
      const user = userEvent.setup()
      if (host === 'project') render(<ProjectDialog open project={value.project} config={value.config} onClose={vi.fn()} onSave={saveProject} />)
      else render(<ExpertHarness />)
      await waitFor(() => expect(getSkills).toHaveBeenCalled())
      await user.click(screen.getByRole('button', { name: kind === 'skill' ? 'settings.capability_skills' : 'custom_tools.title' }))
      const directory = await screen.findByRole('region', { name: directories[kind].path })
      const input = within(directory).getByRole('textbox', { name: `resource.${field}` })
      const grid = directory.querySelector('.ui-grid-auto')!
      const item = within(directory).getByRole('checkbox')
      expect(item).toBeChecked()
      const callsBefore = (kind === 'skill' ? getSkills : getTools).mock.calls.length
      let release!: () => void
      const waiting = new Promise<void>(resolve => { release = resolve })
      const next = { ...directories[kind], [field]: 'Renamed library' }
      if (kind === 'skill') getSkills.mockImplementationOnce(async () => { await waiting; return catalog(host, kind, next) as SkillSnapshot })
      else getTools.mockImplementationOnce(async () => { await waiting; return catalog(host, kind, next) as ToolSnapshot })
      await user.clear(input); await user.type(input, next[field]); await user.tab()
      await waitFor(() => expect(kind === 'skill' ? getSkills : getTools).toHaveBeenCalledTimes(callsBefore + 1))
      expect(input).toBeInTheDocument()
      expect(directory.querySelector('.ui-grid-auto')).toBe(grid)
      expect(item).toBeInTheDocument()
      expect(item).not.toBeDisabled()
      expect(item).toBeChecked()
      expect(directory.closest('[inert]')).not.toBeNull()
      await act(async () => release())
      await waitFor(() => expect(directory.closest('[inert]')).toBeNull())
      expect(screen.getByRole('region', { name: directories[kind].path })).toBe(directory)
      expect(within(directory).getByRole('textbox', { name: `resource.${field}` })).toBe(input)
      expect(input).toHaveValue(next[field])
      expect(directory.querySelector('.ui-grid-auto')).toBe(grid)
      expect(within(directory).getByRole('checkbox')).toBeChecked()
      expect(screen.queryByText('capabilities.missing_references')).toBeNull()
      const expectedCapabilities = structuredClone(value.project.capabilities)

      if (host === 'project') {
        await user.click(screen.getByRole('button', { name: 'common.save' }))
        await waitFor(() => expect(saveProject).toHaveBeenCalled())
        expect(saveProject.mock.calls[0][0].capabilities).toEqual(expectedCapabilities)
      } else {
        await waitFor(() => expect(config.experts?.[0][kind === 'skill' ? 'skillDirectories' : 'toolDirectories']).toEqual([next]))
        expect(config.experts?.[0].capabilities).toEqual(expectedCapabilities)
      }
    })
})
