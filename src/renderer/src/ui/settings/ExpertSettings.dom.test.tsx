import { useState } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppConfigSnapshot, SkillSnapshot } from '@shared/types'
import type { ToolPackage, ToolRoot, ToolSnapshot } from '@shared/toolPackages'
import { emptyExpertCapabilities, type Expert } from '@shared/expert'
import { expertSaveConflict } from '@shared/expertPackages'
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
function persist(update: Expert, expected: Expert | null) {
  const entries = server.experts ?? []
  const comparable = (value: Expert | null) => value ? { ...value, directory: value.directory } : null
  if (JSON.stringify(comparable(entries.find(item => item.id === update.id) ?? null)) !== JSON.stringify(comparable(expected))) throw new Error(expertSaveConflict)
  server = { ...server, experts: entries.some(item => item.id === update.id) ? entries.map(item => item.id === update.id ? structuredClone(update) : item) : [...entries, structuredClone(update)] }
  return server
}
const saveExpert = vi.fn(async (update: Expert, expected: Expert | null) => persist(update, expected))
const getSkills = vi.fn(async (_input?: unknown): Promise<SkillSnapshot> => ({ roots: [], skills: [] }))
const chooseSkillDirectories = vi.fn(async () => ({ status: 'ok' as const, value: [] as string[] }))
const getTools = vi.fn(async (_input?: unknown): Promise<ToolSnapshot> => ({ roots: [], tools: [] }))
const chooseToolDirectories = vi.fn(async () => ({ status: 'ok' as const, value: [] as string[] }))
beforeEach(() => {
  server = { settings: {}, experts: [entry('Reader'), entry('Writer')], customTools: [], subagents: [], mcpServers: [] } as unknown as AppConfigSnapshot
  saveExpert.mockReset().mockImplementation(async (update, expected) => persist(update, expected))
  getSkills.mockReset().mockResolvedValue({ roots: [], skills: [] })
  chooseSkillDirectories.mockReset().mockResolvedValue({ status: 'ok', value: [] })
  getTools.mockReset().mockResolvedValue({ roots: [], tools: [] })
  chooseToolDirectories.mockReset().mockResolvedValue({ status: 'ok', value: [] })
  vi.stubGlobal('gale', { experts: { save: saveExpert, roots: vi.fn(async () => [{ id: 'user', kind: 'user', name: 'User', path: 'D:/experts', available: true, expertIds: server.experts?.map(item => item.id), errors: [] }]), delete: vi.fn(async (id: string) => { server = { ...server, experts: server.experts?.filter(item => item.id !== id) }; return server }), move: vi.fn(async (id: string, direction: number) => { const entries = [...server.experts!], index = entries.findIndex(item => item.id === id); [entries[index], entries[index + direction]] = [entries[index + direction], entries[index]]; server = { ...server, experts: entries }; return server }) }, config: { get: vi.fn(async () => server) }, skills: { get: getSkills }, tools: { get: getTools }, projects: { chooseSkillDirectories, chooseToolDirectories } })
})
afterEach(() => vi.unstubAllGlobals())
function Harness() {
  const [config, setConfig] = useState(server)
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  return <><header><div ref={setTarget} /></header><ExpertSettings actionsTarget={target} sectionClass="settings-section" config={config} onConfigChange={setConfig} /></>
}
const nameInput = () => screen.getByRole('textbox', { name: 'expert.name' })
const idInput = () => screen.getByRole('textbox', { name: 'expert.id' })

describe('expert settings autosave', () => {
  it.each(['roots', 'move', 'listFiles', 'readFile'] as const)('labels %s failures and retains diagnostic details', async operation => {
    const failure = new Error('Directory unavailable')
    const experts = window.gale.experts
    experts.listFiles = vi.fn(async () => [{ name: 'EXPERT.json', path: 'D:/experts/Reader/EXPERT.json', relativePath: 'EXPERT.json', kind: 'text' as const }])
    experts.readFile = vi.fn().mockRejectedValue(failure)
    vi.mocked(experts[operation]).mockRejectedValueOnce(failure)
    const user = userEvent.setup()
    render(<Harness />)
    if (operation === 'move') await user.click(screen.getByRole('button', { name: 'common.move_down' }))
    if (operation === 'listFiles' || operation === 'readFile') {
      const reader = await screen.findByRole('button', { name: /^Reader/, pressed: true })
      await user.click(within(reader.parentElement!).getByRole('button', { name: 'settings.package_group_expand' }))
      if (operation === 'readFile') await user.click(await screen.findByRole('button', { name: 'EXPERT.json' }))
    }
    await waitFor(() => expect(notice.error).toHaveBeenCalledWith('expert.operation_failed: Error: Directory unavailable', { id: 'settings-expert-operation' }))
    expect(saveExpert).not.toHaveBeenCalled()
  })

  it('uses page actions and saves text on blur and switches immediately without a save form', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    expect(screen.queryByRole('button', { name: 'common.save' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'common.cancel' })).not.toBeInTheDocument()
    await user.clear(nameInput()); await user.type(nameInput(), 'Research')
    expect(saveExpert).not.toHaveBeenCalled()
    await user.click(screen.getByRole('checkbox', { name: 'settings.enabled' }))
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ name: 'Research', enabled: true }))
    await user.click(await screen.findByRole('button', { name: /^Writer/, pressed: false }))
    expect(nameInput()).toHaveValue('Writer')
    const header = document.querySelector('header')!
    await user.click(within(header).getByRole('button', { name: 'expert.new' }))
    await waitFor(() => expect(server.experts).toHaveLength(3))
    expect(server.experts?.[2]).toMatchObject({ loadId: 'expert_1', name: 'expert.new_name 1', enabled: false })
    expect(nameInput()).toHaveValue('expert.new_name 1')
    expect(idInput()).toHaveValue('expert_1')
  })

  it('changes loading IDs without changing entry identity and keeps queued edits together', async () => {
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    saveExpert.mockImplementationOnce(async (update, expected) => { await pending; return persist(update, expected) })
    const user = userEvent.setup()
    render(<Harness />)
    expect(idInput()).toHaveValue('Reader')
    await user.clear(idInput()); await user.type(idInput(), 'research'); await user.tab()
    await user.click(screen.getByRole('checkbox', { name: 'Memory' }))
    await user.clear(nameInput()); await user.type(nameInput(), 'Sources'); await user.tab()
    await user.click(await screen.findByRole('button', { name: /^Writer/, pressed: false }))
    await act(async () => release())
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ id: 'Reader', loadId: 'research', name: 'Sources', capabilities: { memory: true } }))
    await user.click(await screen.findByRole('button', { name: /^Sources/, pressed: false }))
    expect(idInput()).toHaveValue('research')
  })

  it('rejects empty, invalid and duplicate loading IDs and avoids generated ID collisions', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    for (const value of ['', 'invalid id', '_invalid', 'Writer']) {
      await user.clear(idInput())
      if (value) await user.type(idInput(), value)
      await user.tab()
      expect(notice.error).toHaveBeenLastCalledWith(value === 'Writer' ? 'expert.duplicate_id' : 'expert.id_invalid', expect.anything())
    }
    expect(saveExpert).not.toHaveBeenCalled()
    await user.clear(idInput()); await user.type(idInput(), 'expert_1'); await user.tab()
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ id: 'Reader', loadId: 'expert_1' }))
    await user.click(screen.getByRole('button', { name: 'expert.new' }))
    await waitFor(() => expect(server.experts?.[2]).toMatchObject({ loadId: 'expert_2' }))
    expect(idInput()).toHaveValue('expert_2')
  })

  it('retains rapid edits across selection changes while an earlier write is pending', async () => {
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    saveExpert.mockImplementationOnce(async (update, expected) => { await pending; return persist(update, expected) })
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('checkbox', { name: 'settings.enabled' }))
    await user.click(screen.getByRole('checkbox', { name: 'Memory' }))
    await user.click(await screen.findByRole('button', { name: /^Writer/, pressed: false }))
    await user.clear(nameInput()); await user.type(nameInput(), 'Writing'); await user.tab()
    expect(saveExpert).toHaveBeenCalledTimes(1)
    await act(async () => release())
    await waitFor(() => expect(server.experts?.[1].name).toBe('Writing'))
    expect(server.experts?.[0]).toMatchObject({ enabled: true, capabilities: { memory: true } })
    expect(nameInput()).toHaveValue('Writing')
  })

  it('retains failed changes and retries them together with a later edit', async () => {
    saveExpert.mockRejectedValueOnce(new Error('Disk unavailable'))
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('checkbox', { name: 'settings.enabled' }))
    await waitFor(() => expect(notice.error).toHaveBeenCalledWith('expert.save_failed', expect.objectContaining({ action: expect.objectContaining({ label: 'common.retry' }) })))
    expect(screen.getByRole('checkbox', { name: 'settings.enabled' })).toBeChecked()
    await user.click(await screen.findByRole('button', { name: /^Writer/, pressed: false }))
    await user.click(screen.getByRole('checkbox', { name: 'Memory' }))
    await waitFor(() => expect(server.experts?.[1].capabilities.memory).toBe(true))
    expect(server.experts?.[0].enabled).toBe(true)
    expect(notice.dismiss).toHaveBeenCalledWith('settings-expert')
  })

  it('does not overwrite stored values with empty or duplicate text', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.clear(nameInput()); await user.type(nameInput(), 'Writer'); await user.tab()
    expect(notice.error).toHaveBeenCalledWith('expert.duplicate_name', expect.anything())
    await user.clear(nameInput()); await user.tab()
    expect(notice.error).toHaveBeenCalledWith('expert.name_required', expect.anything())
    const purpose = screen.getByRole('textbox', { name: 'expert.description' })
    await user.clear(purpose); await user.tab()
    expect(notice.error).toHaveBeenCalledWith('expert.description_required', expect.anything())
    expect(saveExpert).not.toHaveBeenCalled()
    expect(server.experts?.[0].name).toBe('Reader')
  })

  it('persists list order and confirmed deletion without restoring an earlier pending edit', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'common.move_down' }))
    await waitFor(() => expect(server.experts?.map(item => item.id)).toEqual(['Writer', 'Reader']))
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    saveExpert.mockImplementationOnce(async (update, expected) => { await pending; return persist(update, expected) })
    await user.click(screen.getByRole('checkbox', { name: 'Memory' }))
    await user.click(screen.getByRole('button', { name: 'expert.delete' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.delete' }))
    await act(async () => release())
    await waitFor(() => expect(server.experts?.map(item => item.id)).toEqual(['Writer']))
    expect(nameInput()).toHaveValue('Writer')
  })

  it('retains conflicting edits until refresh is confirmed, then edits the refreshed definition', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    server = { ...server, experts: server.experts!.map(item => item.id === 'Reader' ? { ...item, description: 'External update' } : item) }
    await user.clear(nameInput()); await user.type(nameInput(), 'Draft'); await user.tab()
    await waitFor(() => expect(notice.error).toHaveBeenCalledWith('expert.save_conflict', expect.anything()))
    expect(server.experts?.[0]).toMatchObject({ name: 'Reader', description: 'External update' })
    expect(nameInput()).toHaveValue('Draft')
    await user.click(screen.getByRole('button', { name: 'common.refresh' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.cancel' }))
    expect(nameInput()).toHaveValue('Draft')
    await user.click(screen.getByRole('button', { name: 'common.refresh' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(nameInput()).toHaveValue('Reader'))
    expect(screen.getByRole('textbox', { name: 'expert.description' })).toHaveValue('External update')
    await user.clear(nameInput()); await user.type(nameInput(), 'Renamed'); await user.tab()
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ name: 'Renamed', description: 'External update' }))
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
    await screen.findByText('Reader private skills')
    expect(server.experts?.[0]).toMatchObject({ id: 'Reader', skillDirectories: ['D:/private/skills'] })
    expect(server.experts?.[0].capabilities.skills.entries).toEqual([])
    expect(getSkills).toHaveBeenLastCalledWith({ expertSources: [{ id: 'Reader', directories: ['D:/private/skills'] }] })
    await user.click(screen.getByRole('button', { name: 'Select Reader guide' }))
    await waitFor(() => expect(server.experts?.[0].capabilities.skills.entries).toEqual([{ id: 'Reader-private:guide', model: true, shortcut: false }]))
    await user.click(screen.getByRole('button', { name: 'Remove D:/private/skills' }))
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ skillDirectories: [], capabilities: { skills: { entries: [] } } }))
    expect(server.experts?.[1]).toEqual(entry('Writer'))
    await waitFor(() => expect(screen.queryByText('Reader private skills')).not.toBeInTheDocument())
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
    await user.click(await screen.findByRole('button', { name: /^Writer/, pressed: false }))
    expect(nameInput()).toHaveValue('Writer')
    await act(async () => release({ status: 'ok', value: ['D:/reader/skills'] }))
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ id: 'Reader', skillDirectories: ['D:/reader/skills'], capabilities: { memory: true } }))
    expect(server.experts?.[1]).toEqual(entry('Writer'))
    expect(nameInput()).toHaveValue('Writer')
    expect(getSkills).toHaveBeenLastCalledWith({ expertSources: [{ id: 'Writer', directories: [] }] })
  })

  it('discards catalog results from another selected expert and retries current failures', async () => {
    let release!: (value: SkillSnapshot) => void
    getSkills.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
      .mockRejectedValueOnce(new Error('Directory unavailable'))
      .mockResolvedValue(privateSkillCatalog('Writer', 'D:/writer/skills'))
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(await screen.findByRole('button', { name: /^Writer/, pressed: false }))
    await screen.findByRole('alert')
    await act(async () => release(privateSkillCatalog('Reader', 'D:/reader/skills')))
    expect(screen.queryByText('Reader private skills')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'common.retry' }))
    await screen.findByText('Writer private skills')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(nameInput()).toHaveValue('Writer')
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
    await waitFor(() => expect(server.experts?.map(item => item.id)).toEqual(['Writer']))
    await act(async () => release({ status: 'ok', value: ['D:/deleted/skills'] }))
    expect(server.experts).toEqual([entry('Writer')])
    expect(saveExpert).not.toHaveBeenCalled()
    expect(nameInput()).toHaveValue('Writer')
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
    getTools.mockResolvedValue(privateToolCatalog('Reader', 'D:/reader/tools'))
    const content = (config: AppConfigSnapshot) => <ExpertSettings actionsTarget={null} sectionClass="settings-section" config={config} onConfigChange={vi.fn()} />
    const view = render(content(server))
    await screen.findByText('Reader private tools')
    expect(getTools).toHaveBeenCalledOnce()
    const sameContent = structuredClone(server)
    sameContent.settings.theme = 'dark'
    view.rerender(content(sameContent))
    expect(screen.queryByText('Tools loading')).not.toBeInTheDocument()
    expect(getTools).toHaveBeenCalledOnce()
    const global = privateToolCatalog('Global', 'D:/global/tools').tools[0]
    view.rerender(content({ ...sameContent, customTools: [{ ...global, id: 'user:global_probe', rootId: 'user', rootName: 'User', source: 'user' }] }))
    await waitFor(() => expect(getTools).toHaveBeenCalledTimes(2))
    await screen.findByText('Reader private tools')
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
    await screen.findByText('Reader private tools')
    expect(server.experts?.[0]).toMatchObject({ toolDirectories: ['D:/private/tools'], capabilities: { customTools: { entries: [] } } })
    expect(getTools).toHaveBeenLastCalledWith({ expertSources: [{ id: 'Reader', directories: ['D:/private/tools'] }] })
    await user.click(screen.getByRole('button', { name: 'Select Reader_probe' }))
    await waitFor(() => expect(server.experts?.[0].capabilities.customTools.entries).toEqual(['Reader-private-tools:probe']))
    await user.click(screen.getByRole('button', { name: 'Remove tool D:/private/tools' }))
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ toolDirectories: [], capabilities: { customTools: { entries: [] } } }))
    expect(server.experts?.[1]).toEqual(entry('Writer'))
    await waitFor(() => expect(screen.queryByText('Reader private tools')).not.toBeInTheDocument())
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
    await user.click(await screen.findByRole('button', { name: /^Writer/, pressed: false }))
    await act(async () => release({ status: 'ok', value: ['D:/reader/tools'] }))
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ id: 'Reader', toolDirectories: ['D:/reader/tools'], capabilities: { memory: true } }))
    expect(server.experts?.[1]).toEqual(entry('Writer'))
    expect(nameInput()).toHaveValue('Writer')
  })

  it('does not show stale global or other expert tools while loading and supports retry', async () => {
    let release!: (value: ToolSnapshot) => void
    server.customTools = privateToolCatalog('Global', 'D:/global/tools').tools
    getTools.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
      .mockRejectedValueOnce(new Error('Directory unavailable'))
      .mockResolvedValue(privateToolCatalog('Writer', 'D:/writer/tools'))
    const user = userEvent.setup()
    render(<Harness />)
    expect(screen.getByText('Tools loading')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Select Global_probe' })).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /^Writer/, pressed: false }))
    await screen.findByRole('alert')
    await act(async () => release(privateToolCatalog('Reader', 'D:/reader/tools')))
    expect(screen.queryByText('Reader private tools')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'common.retry' }))
    await screen.findByText('Writer private tools')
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
    await waitFor(() => expect(server.experts?.map(item => item.id)).toEqual(['Writer']))
    await act(async () => release({ status: 'ok', value: ['D:/deleted/tools'] }))
    expect(server.experts).toEqual([entry('Writer')])
    expect(saveExpert).not.toHaveBeenCalled()
  })
})
