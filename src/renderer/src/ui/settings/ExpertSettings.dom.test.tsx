import { useState } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppConfigSnapshot, SkillSnapshot } from '@shared/types'
import type { ToolPackage, ToolRoot, ToolSnapshot } from '@shared/toolPackages'
import { emptyExpertCapabilities, type Expert, type ExpertSave } from '@shared/expert'
import { expertSaveConflict } from '@shared/expertPackages'
import { nextAgentPackageName } from '@shared/agentPackageNames'
import { ExpertSettings } from './ExpertSettings'
import { notice } from '../notice'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, options?: { index?: number }) => options?.index ? `${key} ${options.index}` : key }) }))
vi.mock('../notice', () => ({ notice: { error: vi.fn(), dismiss: vi.fn() } }))
vi.mock('../CapabilityEditor', () => ({ CapabilityEditor: ({ value, skills, expertSkills, customTools, customToolRoots, expertTools, onChange }: { value: Expert['capabilities']; skills?: SkillSnapshot
  customTools?: ToolPackage[]; customToolRoots?: ToolRoot[]
  expertSkills?: { disabled?: boolean; onAddDirectories(): void; onRemoveDirectory(path: string): void }
  expertTools?: { disabled?: boolean; onAddDirectories(): void; onRemoveDirectory(path: string): void }; onChange(value: Expert['capabilities']): void }) => <>
  <label>Memory<input type="checkbox" checked={value.memory} onChange={event => onChange({ ...value, memory: event.target.checked })} /></label>
  {expertSkills && <button disabled={expertSkills.disabled} onClick={expertSkills.onAddDirectories}>Add skill directory</button>}
  {skills?.roots.map(root => <div key={root.id}><span>{root.name}</span><button aria-label={`Remove ${root.path}`} onClick={() => expertSkills?.onRemoveDirectory(root.path)}>Remove</button></div>)}
  {skills?.skills.map(skill => <button key={skill.id} onClick={() => onChange({ ...value, skills: { ...value.skills, mode: 'custom', entries: [...value.skills.entries, { id: skill.id, model: true, shortcut: false }] } })}>Select {skill.name}</button>)}
  {expertTools && <button disabled={expertTools.disabled} onClick={expertTools.onAddDirectories}>Add tool directory</button>}
  {!customToolRoots && <span>Tools loading</span>}
  {customToolRoots?.map(root => <div key={root.id}><span>{root.name}</span><button aria-label={`Remove tool ${root.path}`} onClick={() => expertTools?.onRemoveDirectory(root.path)}>Remove</button></div>)}
  {customTools?.map(tool => <button key={tool.id} onClick={() => onChange({ ...value, customTools: { ...value.customTools, mode: 'custom', entries: [...value.customTools.entries, tool.id] } })}>Select {tool.name}</button>)}
  </> }))

const entry = (id: string): Expert => ({ id, name: id, description: `Use ${id}`, enabled: false, capabilities: emptyExpertCapabilities() })
let server: AppConfigSnapshot
function persist(input: ExpertSave, expected: Expert | null) {
  const update: Expert = { ...input, id: input.id ?? 'created-' + input.name }
  const entries = server.experts ?? []
  const comparable = (value: Expert | null) => value ? { ...value, directory: value.directory } : null
  if (JSON.stringify(comparable(entries.find(item => item.id === update.id) ?? null)) !== JSON.stringify(comparable(expected))) throw new Error(expertSaveConflict)
  server = { ...server, experts: entries.some(item => item.id === update.id) ? entries.map(item => item.id === update.id ? structuredClone(update) : item) : [...entries, structuredClone(update)] }
  return server
}
const saveExpert = vi.fn(async (update: ExpertSave, expected: Expert | null) => persist(update, expected))
const getSkills = vi.fn(async (_input?: unknown): Promise<SkillSnapshot> => ({ roots: [], skills: [] }))
const chooseSkillDirectories = vi.fn(async () => ({ status: 'ok' as const, value: [] as string[] }))
const getTools = vi.fn(async (_input?: unknown): Promise<ToolSnapshot> => ({ roots: [], tools: [] }))
const chooseToolDirectories = vi.fn(async () => ({ status: 'ok' as const, value: [] as string[] }))
beforeEach(() => {
  server = { settings: {}, experts: [entry('reader'), entry('writer')], customTools: [], subagents: [], mcpServers: [] } as unknown as AppConfigSnapshot
  saveExpert.mockReset().mockImplementation(async (update, expected) => persist(update, expected))
  getSkills.mockReset().mockResolvedValue({ roots: [], skills: [] })
  chooseSkillDirectories.mockReset().mockResolvedValue({ status: 'ok', value: [] })
  getTools.mockReset().mockResolvedValue({ roots: [], tools: [] })
  chooseToolDirectories.mockReset().mockResolvedValue({ status: 'ok', value: [] })
  vi.stubGlobal('gale', { experts: { nextName: vi.fn(async () => nextAgentPackageName(server.experts ?? [], 'custom-expert')), save: saveExpert, roots: vi.fn(async () => [{ id: 'user', kind: 'user', name: 'User', path: 'D:/experts', available: true, expertIds: server.experts?.map(item => item.id), errors: [] }]), delete: vi.fn(async (id: string) => { server = { ...server, experts: server.experts?.filter(item => item.id !== id) }; return server }), move: vi.fn(async (id: string, direction: number) => { const entries = [...server.experts!], index = entries.findIndex(item => item.id === id); [entries[index], entries[index + direction]] = [entries[index + direction], entries[index]]; server = { ...server, experts: entries }; return server }) }, config: { get: vi.fn(async () => server) }, skills: { get: getSkills }, tools: { get: getTools }, projects: { chooseSkillDirectories, chooseToolDirectories } })
})
afterEach(() => vi.unstubAllGlobals())
function Harness() {
  const [config, setConfig] = useState(server)
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  return <><header><div ref={setTarget} /></header><ExpertSettings actionsTarget={target} sectionClass="settings-section" config={config} onConfigChange={setConfig} /></>
}
const nameInput = () => screen.getByRole('textbox', { name: 'expert.name' })

describe('expert package overview', () => {
  it('browses all and source packages, then reveals the selected expert without enabling group deletion', async () => {
    server.experts = [{ ...entry('reader'), enabled: true, directory: 'D:/experts/reader' }, { ...entry('writer'), directory: 'D:/library/writer' }]
    vi.mocked(window.gale.experts.roots).mockResolvedValue([
      { id: 'user', kind: 'user', name: 'User', path: 'D:/experts', available: true, expertIds: ['reader'], errors: [] },
      { id: 'library', kind: 'external', name: 'Library', path: 'D:/library', available: true, expertIds: ['writer'], errors: [] }
    ])
    const user = userEvent.setup()
    render(<Harness />)
    await screen.findByRole('button', { name: /^Library/, pressed: false })
    await user.click(screen.getByRole('button', { name: /^expert.group_all/, pressed: false }))
    const list = within(screen.getByRole('list', { name: 'expert.title' }))
    expect(list.getAllByRole('listitem')).toHaveLength(2)
    expect(list.getByRole('button', { name: /reader/ })).toHaveTextContent('Use reader')
    expect(list.getByRole('button', { name: /reader/ })).toHaveTextContent('D:/experts/reader')
    expect(list.getByRole('button', { name: /writer/ })).toHaveTextContent('settings.disabled')
    expect(screen.getByRole('button', { name: 'expert.delete' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'common.move_down' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: /^settings.skill_group_system/ })).not.toBeInTheDocument()
    await user.click(list.getByRole('button', { name: /writer/ }))
    expect(nameInput()).toHaveValue('writer')
    expect(screen.getByRole('button', { name: /^writer/, pressed: true })).toBeVisible()
    await user.click(screen.getByRole('button', { name: /^Library/, pressed: false }))
    const sourceList = within(screen.getByRole('list', { name: 'expert.title' }))
    expect(sourceList.getAllByRole('listitem')).toHaveLength(1)
    expect(sourceList.getByRole('button', { name: /writer/ })).toHaveTextContent('Use writer')
    expect(screen.getByRole('textbox', { name: 'expert.directory_name' })).toHaveValue('Library')
    expect(screen.getByRole('button', { name: 'settings.remove_skill_directory' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: /^settings.skill_group_user/, pressed: false }))
    expect(screen.getByRole('button', { name: 'settings.remove_skill_directory' })).toBeDisabled()
    expect(within(screen.getByRole('list', { name: 'expert.title' })).getByRole('button', { name: /reader/ })).toBeVisible()
    expect(saveExpert).not.toHaveBeenCalled()
  })

  it('keeps empty groups navigable and explains unavailable sources', async () => {
    server.experts = []
    vi.mocked(window.gale.experts.roots).mockResolvedValue([
      { id: 'user', kind: 'user', name: 'User', path: 'D:/experts', available: true, expertIds: [], errors: [] },
      { id: 'missing', kind: 'external', name: 'Missing', path: 'D:/missing', available: false, issue: 'not_found', expertIds: [], errors: [] }
    ])
    const user = userEvent.setup()
    render(<Harness />)
    expect(screen.getByRole('button', { name: /^expert.group_all/, pressed: true })).toHaveTextContent('0')
    expect(screen.getByText('expert.group_empty')).toBeVisible()
    await user.click(await screen.findByRole('button', { name: /Missing/, pressed: false }))
    expect(screen.getByRole('alert')).toHaveTextContent('settings.skill_root_not_found')
    expect(screen.getByRole('button', { name: 'Missing' })).toBeDisabled()
    expect(screen.getByText('expert.group_empty')).toBeVisible()
    expect(saveExpert).not.toHaveBeenCalled()
  })
})

describe('expert settings autosave', () => {
  it('uses the name allocated from the actual package directories', async () => {
    vi.mocked(window.gale.experts.nextName).mockResolvedValue('custom-expert-2')
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'expert.new' }))
    await waitFor(() => expect(server.experts).toHaveLength(3))
    expect(server.experts?.[2].name).toBe('custom-expert-2')
    expect(saveExpert.mock.calls[0][0]).not.toHaveProperty('id')
  })
  it.each(['roots', 'move', 'listFiles', 'readFile'] as const)('labels %s failures and retains diagnostic details', async operation => {
    const failure = new Error('Directory unavailable')
    const experts = window.gale.experts
    experts.listFiles = vi.fn(async () => [{ name: 'EXPERT.json', path: 'D:/experts/reader/EXPERT.json', relativePath: 'EXPERT.json', kind: 'text' as const }])
    experts.readFile = vi.fn().mockRejectedValue(failure)
    vi.mocked(experts[operation]).mockRejectedValueOnce(failure)
    const user = userEvent.setup()
    render(<Harness />)
    if (operation === 'move') await user.click(screen.getByRole('button', { name: 'common.move_down' }))
    if (operation === 'listFiles' || operation === 'readFile') {
      const reader = await screen.findByRole('button', { name: /^reader/, pressed: true })
      await user.click(within(reader.parentElement!).getByRole('button', { name: 'settings.package_group_expand' }))
      if (operation === 'readFile') await user.click(await screen.findByRole('button', { name: 'EXPERT.json' }))
    }
    await waitFor(() => expect(notice.error).toHaveBeenCalledWith('expert.operation_failed: Error: Directory unavailable', { id: 'settings-expert-operation' }))
    expect(saveExpert).not.toHaveBeenCalled()
  })

  it('creates from the list toolbar and saves text on blur and switches immediately without a save form', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    expect(screen.queryByRole('button', { name: 'common.save' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'common.cancel' })).not.toBeInTheDocument()
    await user.clear(nameInput()); await user.type(nameInput(), 'research')
    expect(saveExpert).not.toHaveBeenCalled()
    await user.click(screen.getByRole('checkbox', { name: 'settings.enabled' }))
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ name: 'research', enabled: true }))
    await user.click(await screen.findByRole('button', { name: /^writer/, pressed: false }))
    expect(nameInput()).toHaveValue('writer')
    const toolbar = document.querySelector<HTMLElement>('.ui-list-pane-header')!
    await user.click(within(toolbar).getByRole('button', { name: 'expert.new' }))
    await waitFor(() => expect(server.experts).toHaveLength(3))
    expect(server.experts?.[2]).toMatchObject({ name: 'custom-expert-1', enabled: false })
    expect(nameInput()).toHaveValue('custom-expert-1')
    expect(saveExpert.mock.calls.at(-1)?.[0]).not.toHaveProperty('id')
  })

  it('changes names without changing identity and keeps queued edits together', async () => {
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    saveExpert.mockImplementationOnce(async (update, expected) => { await pending; return persist(update, expected) })
    const user = userEvent.setup()
    render(<Harness />)
    await user.clear(nameInput()); await user.type(nameInput(), 'research'); await user.tab()
    await user.click(screen.getByRole('checkbox', { name: 'Memory' }))
    await user.clear(nameInput()); await user.type(nameInput(), 'sources'); await user.tab()
    await user.click(await screen.findByRole('button', { name: /^writer/, pressed: false }))
    await act(async () => release())
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ id: 'reader', name: 'sources', capabilities: { memory: true } }))
    await user.click(await screen.findByRole('button', { name: /^sources/, pressed: false }))
    expect(nameInput()).toHaveValue('sources')
  })

  it('rejects invalid and duplicate names and avoids generated name collisions', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    for (const value of ['', 'invalid name', '_invalid', 'UPPER', 'two--hyphens', 'writer']) {
      await user.clear(nameInput())
      if (value) await user.type(nameInput(), value)
      await user.tab()
      expect(notice.error).toHaveBeenLastCalledWith(value === 'writer' ? 'expert.duplicate_name' : 'expert.name_invalid', expect.anything())
    }
    expect(saveExpert).not.toHaveBeenCalled()
    await user.clear(nameInput()); await user.type(nameInput(), 'custom-expert-1'); await user.tab()
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ id: 'reader', name: 'custom-expert-1' }))
    await user.click(screen.getByRole('button', { name: 'expert.new' }))
    await waitFor(() => expect(server.experts?.[2]).toMatchObject({ name: 'custom-expert-2' }))
    expect(nameInput()).toHaveValue('custom-expert-2')
  })
  it('retains rapid edits across selection changes while an earlier write is pending', async () => {
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    saveExpert.mockImplementationOnce(async (update, expected) => { await pending; return persist(update, expected) })
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('checkbox', { name: 'settings.enabled' }))
    await user.click(screen.getByRole('checkbox', { name: 'Memory' }))
    await user.click(await screen.findByRole('button', { name: /^writer/, pressed: false }))
    await user.clear(nameInput()); await user.type(nameInput(), 'writing'); await user.tab()
    expect(saveExpert).toHaveBeenCalledTimes(1)
    await act(async () => release())
    await waitFor(() => expect(server.experts?.[1].name).toBe('writing'))
    expect(server.experts?.[0]).toMatchObject({ enabled: true, capabilities: { memory: true } })
    expect(nameInput()).toHaveValue('writing')
  })

  it('retains failed changes and retries them together with a later edit', async () => {
    saveExpert.mockRejectedValueOnce(new Error('Disk unavailable'))
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('checkbox', { name: 'settings.enabled' }))
    await waitFor(() => expect(notice.error).toHaveBeenCalledWith('expert.save_failed', expect.objectContaining({ action: expect.objectContaining({ label: 'common.retry' }) })))
    expect(screen.getByRole('checkbox', { name: 'settings.enabled' })).toBeChecked()
    await user.click(await screen.findByRole('button', { name: /^writer/, pressed: false }))
    await user.click(screen.getByRole('checkbox', { name: 'Memory' }))
    await waitFor(() => expect(server.experts?.[1].capabilities.memory).toBe(true))
    expect(server.experts?.[0].enabled).toBe(true)
    expect(notice.dismiss).toHaveBeenCalledWith('settings-expert')
  })

  it('does not overwrite stored values with empty or duplicate text', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.clear(nameInput()); await user.type(nameInput(), 'writer'); await user.tab()
    expect(notice.error).toHaveBeenCalledWith('expert.duplicate_name', expect.anything())
    await user.clear(nameInput()); await user.tab()
    expect(notice.error).toHaveBeenCalledWith('expert.name_invalid', expect.anything())
    const purpose = screen.getByRole('textbox', { name: 'expert.description' })
    await user.clear(purpose); await user.tab()
    expect(notice.error).toHaveBeenCalledWith('expert.description_required', expect.anything())
    expect(saveExpert).not.toHaveBeenCalled()
    expect(server.experts?.[0].name).toBe('reader')
  })

  it('persists list order and confirmed deletion without restoring an earlier pending edit', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'common.move_down' }))
    await waitFor(() => expect(server.experts?.map(item => item.id)).toEqual(['writer', 'reader']))
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    saveExpert.mockImplementationOnce(async (update, expected) => { await pending; return persist(update, expected) })
    await user.click(screen.getByRole('checkbox', { name: 'Memory' }))
    await user.click(screen.getByRole('button', { name: 'expert.delete' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.delete' }))
    await act(async () => release())
    await waitFor(() => expect(server.experts?.map(item => item.id)).toEqual(['writer']))
    expect(nameInput()).toHaveValue('writer')
  })

  it('retains conflicting edits until refresh is confirmed, then edits the refreshed definition', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    server = { ...server, experts: server.experts!.map(item => item.id === 'reader' ? { ...item, description: 'External update' } : item) }
    await user.clear(nameInput()); await user.type(nameInput(), 'draft'); await user.tab()
    await waitFor(() => expect(notice.error).toHaveBeenCalledWith('expert.save_conflict', expect.anything()))
    expect(server.experts?.[0]).toMatchObject({ name: 'reader', description: 'External update' })
    expect(nameInput()).toHaveValue('draft')
    await user.click(screen.getByRole('button', { name: 'common.refresh' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.cancel' }))
    expect(nameInput()).toHaveValue('draft')
    await user.click(screen.getByRole('button', { name: 'common.refresh' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(nameInput()).toHaveValue('reader'))
    expect(screen.getByRole('textbox', { name: 'expert.description' })).toHaveValue('External update')
    await user.clear(nameInput()); await user.type(nameInput(), 'renamed'); await user.tab()
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ name: 'renamed', description: 'External update' }))
  })
})

function privateSkillCatalog(id: string, path: string): SkillSnapshot {
  const rootId = `${id}-private`
  return { roots: [{ id: rootId, kind: 'expert', name: `${id} private skills`, path, shortcutAlias: rootId, available: true, removable: true }],
    skills: [{ id: `${rootId}:guide`, rootId, name: `${id} guide`, description: 'Use private guide', source: 'expert', rootName: `${id} private skills`,
      shortcutAlias: rootId, modelAvailable: true, userAvailable: false, dirPath: `${path}/guide`, relativePath: 'guide', linked: false }] }
}

describe('expert skill directory references', () => {
  it('adds scoped directories, saves skill selection, and removes only their references and choices', async () => {
    getSkills.mockImplementation(async input => {
      const [source] = (input as { expertSources: Array<{ id: string; directories: string[] }> }).expertSources
      return source.directories.length ? privateSkillCatalog(source.id, source.directories[0]) : { roots: [], skills: [] }
    })
    chooseSkillDirectories.mockResolvedValue({ status: 'ok', value: ['D:/private/skills'] })
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Add skill directory' }))
    await screen.findByText('reader private skills')
    expect(server.experts?.[0]).toMatchObject({ id: 'reader', skillDirectories: ['D:/private/skills'] })
    expect(server.experts?.[0].capabilities.skills.entries).toEqual([])
    expect(getSkills).toHaveBeenLastCalledWith({ expertSources: [{ id: 'reader', directories: ['D:/private/skills'] }] })
    await user.click(screen.getByRole('button', { name: 'Select reader guide' }))
    await waitFor(() => expect(server.experts?.[0].capabilities.skills.entries).toEqual([{ id: 'reader-private:guide', model: true, shortcut: false }]))
    await user.click(screen.getByRole('button', { name: 'Remove D:/private/skills' }))
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ skillDirectories: [], capabilities: { skills: { entries: [] } } }))
    expect(server.experts?.[1]).toEqual(entry('writer'))
    await waitFor(() => expect(screen.queryByText('reader private skills')).not.toBeInTheDocument())
  })

  it('does not save when the directory picker is cancelled or returns only existing references', async () => {
    server.experts![0].skillDirectories = ['D:/private/skills']
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Add skill directory' }))
    chooseSkillDirectories.mockResolvedValue({ status: 'ok', value: ['D:/private/skills'] })
    await user.click(screen.getByRole('button', { name: 'Add skill directory' }))
    expect(saveExpert).not.toHaveBeenCalled()
  })

  it('binds a pending picker to its original expert and retains later edits to that entry', async () => {
    let release!: (value: { status: 'ok'; value: string[] }) => void
    chooseSkillDirectories.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Add skill directory' }))
    await user.click(screen.getByRole('checkbox', { name: 'Memory' }))
    await user.click(await screen.findByRole('button', { name: /^writer/, pressed: false }))
    expect(nameInput()).toHaveValue('writer')
    await act(async () => release({ status: 'ok', value: ['D:/reader/skills'] }))
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ id: 'reader', skillDirectories: ['D:/reader/skills'], capabilities: { memory: true } }))
    expect(server.experts?.[1]).toEqual(entry('writer'))
    expect(nameInput()).toHaveValue('writer')
    expect(getSkills).toHaveBeenLastCalledWith({ expertSources: [{ id: 'writer', directories: [] }] })
  })

  it('discards catalog results from another selected expert and retries current failures', async () => {
    let release!: (value: SkillSnapshot) => void
    getSkills.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
      .mockRejectedValueOnce(new Error('Directory unavailable'))
      .mockResolvedValue(privateSkillCatalog('writer', 'D:/writer/skills'))
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(await screen.findByRole('button', { name: /^writer/, pressed: false }))
    await screen.findByRole('alert')
    await act(async () => release(privateSkillCatalog('reader', 'D:/reader/skills')))
    expect(screen.queryByText('reader private skills')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'common.retry' }))
    await screen.findByText('writer private skills')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(nameInput()).toHaveValue('writer')
    expect(saveExpert).not.toHaveBeenCalled()
  })

  it('does not recreate an expert deleted while its directory picker is pending', async () => {
    let release!: (value: { status: 'ok'; value: string[] }) => void
    chooseSkillDirectories.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Add skill directory' }))
    await user.click(screen.getByRole('button', { name: 'expert.delete' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.delete' }))
    await waitFor(() => expect(server.experts?.map(item => item.id)).toEqual(['writer']))
    await act(async () => release({ status: 'ok', value: ['D:/deleted/skills'] }))
    expect(server.experts).toEqual([entry('writer')])
    expect(saveExpert).not.toHaveBeenCalled()
    expect(nameInput()).toHaveValue('writer')
  })
})

function privateToolCatalog(id: string, path: string): ToolSnapshot {
  const rootId = `${id}-private-tools`, toolId = `${rootId}:probe`
  return { roots: [{ id: rootId, source: 'expert', name: `${id} private tools`, path }],
    tools: [{ id: toolId, rootId, source: 'expert', rootName: `${id} private tools`, name: `${id}_probe`, description: 'Read a private source', directory: `${path}/probe`,
      definition: { id: toolId, name: `${id}_probe`, description: 'Read a private source', command: 'node tool.js {{args}}', inputSchema: {}, timeoutSeconds: 15, interactive: false } }] }
}

describe('expert tool directory references', () => {
  it('keeps the catalog through equivalent snapshots and reloads it when global tool definitions change', async () => {
    getTools.mockResolvedValue(privateToolCatalog('reader', 'D:/reader/tools'))
    const content = (config: AppConfigSnapshot) => <ExpertSettings actionsTarget={null} sectionClass="settings-section" config={config} onConfigChange={vi.fn()} />
    const view = render(content(server))
    await screen.findByText('reader private tools')
    expect(getTools).toHaveBeenCalledOnce()
    const sameContent = structuredClone(server)
    sameContent.settings.theme = 'dark'
    view.rerender(content(sameContent))
    expect(screen.queryByText('Tools loading')).not.toBeInTheDocument()
    expect(getTools).toHaveBeenCalledOnce()
    const global = privateToolCatalog('Global', 'D:/global/tools').tools[0]
    view.rerender(content({ ...sameContent, customTools: [{ ...global, id: 'user:global_probe', rootId: 'user', rootName: 'User', source: 'user' }] }))
    await waitFor(() => expect(getTools).toHaveBeenCalledTimes(2))
    await screen.findByText('reader private tools')
  })

  it('adds scoped tools without selecting them, saves a choice and removes its reference and choices', async () => {
    getTools.mockImplementation(async input => {
      const [source] = (input as { expertSources: Array<{ id: string; directories: string[] }> }).expertSources
      return source.directories.length ? privateToolCatalog(source.id, source.directories[0]) : { roots: [], tools: [] }
    })
    chooseToolDirectories.mockResolvedValue({ status: 'ok', value: ['D:/private/tools'] })
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Add tool directory' }))
    await screen.findByText('reader private tools')
    expect(server.experts?.[0]).toMatchObject({ toolDirectories: ['D:/private/tools'], capabilities: { customTools: { entries: [] } } })
    expect(getTools).toHaveBeenLastCalledWith({ expertSources: [{ id: 'reader', directories: ['D:/private/tools'] }] })
    await user.click(screen.getByRole('button', { name: 'Select reader_probe' }))
    await waitFor(() => expect(server.experts?.[0].capabilities.customTools.entries).toEqual(['reader-private-tools:probe']))
    await user.click(screen.getByRole('button', { name: 'Remove tool D:/private/tools' }))
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ toolDirectories: [], capabilities: { customTools: { entries: [] } } }))
    expect(server.experts?.[1]).toEqual(entry('writer'))
    await waitFor(() => expect(screen.queryByText('reader private tools')).not.toBeInTheDocument())
  })

  it('does not save cancelled or duplicate tool directory references', async () => {
    server.experts![0].toolDirectories = ['D:/private/tools']
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Add tool directory' }))
    chooseToolDirectories.mockResolvedValue({ status: 'ok', value: ['D:/private/tools'] })
    await user.click(screen.getByRole('button', { name: 'Add tool directory' }))
    expect(saveExpert).not.toHaveBeenCalled()
  })

  it('binds a pending tool picker to its original expert while retaining later edits', async () => {
    let release!: (value: { status: 'ok'; value: string[] }) => void
    chooseToolDirectories.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Add tool directory' }))
    await user.click(screen.getByRole('checkbox', { name: 'Memory' }))
    await user.click(await screen.findByRole('button', { name: /^writer/, pressed: false }))
    await act(async () => release({ status: 'ok', value: ['D:/reader/tools'] }))
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ id: 'reader', toolDirectories: ['D:/reader/tools'], capabilities: { memory: true } }))
    expect(server.experts?.[1]).toEqual(entry('writer'))
    expect(nameInput()).toHaveValue('writer')
  })

  it('does not show stale global or other expert tools while loading and supports retry', async () => {
    let release!: (value: ToolSnapshot) => void
    server.customTools = privateToolCatalog('Global', 'D:/global/tools').tools
    getTools.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
      .mockRejectedValueOnce(new Error('Directory unavailable'))
      .mockResolvedValue(privateToolCatalog('writer', 'D:/writer/tools'))
    const user = userEvent.setup()
    render(<Harness />)
    expect(screen.getByText('Tools loading')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Select Global_probe' })).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /^writer/, pressed: false }))
    await screen.findByRole('alert')
    await act(async () => release(privateToolCatalog('reader', 'D:/reader/tools')))
    expect(screen.queryByText('reader private tools')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'common.retry' }))
    await screen.findByText('writer private tools')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText('Tools loading')).not.toBeInTheDocument()
    expect(saveExpert).not.toHaveBeenCalled()
  })

  it('ignores a pending tool picker after the original expert is deleted', async () => {
    let release!: (value: { status: 'ok'; value: string[] }) => void
    chooseToolDirectories.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Add tool directory' }))
    await user.click(screen.getByRole('button', { name: 'expert.delete' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.delete' }))
    await waitFor(() => expect(server.experts?.map(item => item.id)).toEqual(['writer']))
    await act(async () => release({ status: 'ok', value: ['D:/deleted/tools'] }))
    expect(server.experts).toEqual([entry('writer')])
    expect(saveExpert).not.toHaveBeenCalled()
  })
})
