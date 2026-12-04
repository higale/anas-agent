import { directoryReference, fixtureKey } from '../../../../test/resourceFixtures'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppConfigSnapshot, SkillSnapshot } from '@shared/types'
import type { ToolPackage, ToolRoot, ToolSnapshot } from '@shared/toolPackages'
import type { PackageFileNode, PackageFilePreview } from '@shared/packageFiles'
import { expertEditDefinition, emptyExpertCapabilities, type Expert, type ExpertSave } from '@shared/expert'
import { expertSaveConflict } from '@shared/expertPackages'
import { nextAgentPackageName } from '@shared/agentPackageNames'
import { ExpertSettings as ExpertSettingsView } from './ExpertSettings'
import { useExpertSettingsState } from './useExpertSettingsState'
import { ExpertSettingsHarness as ExpertSettings } from '../../test/ExpertSettingsHarness'
import { notice } from '../notice'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, options?: { index?: number }) => options?.index ? `${key} ${options.index}` : key }) }))
vi.mock('../notice', () => ({ notice: { error: vi.fn(), dismiss: vi.fn() } }))
vi.mock('../CodeFileEditor', () => ({ CodeFileEditor: ({ content, onChange }: { content: string; onChange?(text: string): void }) => onChange
  ? <textarea aria-label="Code" defaultValue={content} onChange={event => onChange(event.target.value)} /> : <pre>{content}</pre> }))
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

const entry = (id: string): Expert => ({ id, key: fixtureKey(id), name: id, description: `Use ${id}`, enabled: false, capabilities: emptyExpertCapabilities() })
let server: AppConfigSnapshot
function persist(input: ExpertSave, expected: Expert | null) {
  const update: Expert = { ...input, id: input.id ?? 'created-' + input.name, key: expected?.key ?? fixtureKey(input.id ?? input.name) }
  const entries = server.experts ?? []
  const comparable = (value: Expert | null) => expertEditDefinition(value ?? undefined)
  if (JSON.stringify(comparable(entries.find(item => item.id === expected?.id) ?? null)) !== JSON.stringify(comparable(expected))) throw new Error(expertSaveConflict)
  server = { ...server, experts: expected ? entries.map(item => item.id === expected.id ? structuredClone(update) : item) : [...entries, structuredClone(update)] }
  return structuredClone(update)
}
const saveExpert = vi.fn(async (update: ExpertSave, expected: Expert | null) => persist(update, expected))
const getSkills = vi.fn(async (_input?: unknown): Promise<SkillSnapshot> => ({ roots: [], skills: [] }))
const chooseSkillDirectories = vi.fn(async () => ({ status: 'ok' as const, value: [] as ReturnType<typeof directoryReference>[] }))
const getTools = vi.fn(async (_input?: unknown): Promise<ToolSnapshot> => ({ roots: [], tools: [] }))
const chooseToolDirectories = vi.fn(async () => ({ status: 'ok' as const, value: [] as ReturnType<typeof directoryReference>[] }))
beforeEach(() => {
  server = { settings: {}, experts: [entry('reader'), entry('writer')], customTools: [], subagents: [], mcpServers: [] } as unknown as AppConfigSnapshot
  saveExpert.mockReset().mockImplementation(async (update, expected) => persist(update, expected))
  getSkills.mockReset().mockResolvedValue({ roots: [], skills: [] })
  chooseSkillDirectories.mockReset().mockResolvedValue({ status: 'ok', value: [] })
  getTools.mockReset().mockResolvedValue({ roots: [], tools: [] })
  chooseToolDirectories.mockReset().mockResolvedValue({ status: 'ok', value: [] })
  vi.stubGlobal('gale', { experts: { nextName: vi.fn(async () => nextAgentPackageName((server.experts ?? []).map(item => ({ name: item.id })), 'custom-expert')), save: saveExpert, roots: vi.fn(async () => [{ id: 'user', kind: 'user', name: 'User', path: 'D:/experts', available: true, expertIds: server.experts?.map(item => item.id), errors: [] }]), delete: vi.fn(async (id: string) => { server = { ...server, experts: server.experts?.filter(item => item.id !== id) }; return server }), move: vi.fn(async (id: string, direction: number) => { const entries = [...server.experts!], index = entries.findIndex(item => item.id === id); [entries[index], entries[index + direction]] = [entries[index + direction], entries[index]]; server = { ...server, experts: entries }; return server }) }, config: { get: vi.fn(async () => server) }, skills: { get: getSkills }, tools: { get: getTools }, projects: { chooseSkillDirectories, chooseToolDirectories } })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
function Harness() {
  const [config, setConfig] = useState(server)
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  return <><header><div ref={setTarget} /></header><ExpertSettings actionsTarget={target} sectionClass="settings-section" config={config} onConfigChange={setConfig} /></>
}
const nameInput = () => screen.getByRole('textbox', { name: 'resource.name' })

describe('expert package overview', () => {
  it('resets detail scrolling between experts but preserves it while saving or renaming the same expert', async () => {
    render(<Harness />)
    const writer = await screen.findByRole('button', { name: /^writer/, pressed: false })
    const editor = nameInput().closest<HTMLElement>('.ui-editor')!
    fireEvent.scroll(editor, { target: { scrollTop: 360 } })
    await userEvent.click(writer)
    expect(nameInput()).toHaveValue('writer')
    expect(editor.scrollTop).toBe(0)

    fireEvent.scroll(editor, { target: { scrollTop: 240 } })
    await userEvent.click(screen.getByRole('checkbox', { name: 'Memory' }))
    await waitFor(() => expect(server.experts![1].capabilities.memory).toBe(true))
    expect(editor.scrollTop).toBe(240)
    const id = screen.getByRole('textbox', { name: 'resource.id' })
    fireEvent.change(id, { target: { value: 'writer-renamed' } }); fireEvent.blur(id)
    await waitFor(() => expect(server.experts![1].id).toBe('writer-renamed'))
    expect(editor.scrollTop).toBe(240)

    await userEvent.click(screen.getByRole('button', { name: /^reader/, pressed: false }))
    expect(nameInput()).toHaveValue('reader')
    expect(editor.scrollTop).toBe(0)
    fireEvent.scroll(editor, { target: { scrollTop: 180 } })
    await userEvent.click(screen.getByRole('button', { name: /^reader/, pressed: true }))
    expect(editor.scrollTop).toBe(180)
  })

  it('opens its first editing baseline from the latest catalog rather than App startup', async () => {
    let replace!: (value: AppConfigSnapshot) => void
    function AppHarness() {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(server)
      const [open, setOpen] = useState(false)
      const state = useExpertSettingsState({ config, setConfig, active: open })
      replace = next => { server = next; setConfig(next) }
      return <><button onClick={() => setOpen(true)}>Open settings</button>
        {open && config && <ExpertSettingsView actionsTarget={null} sectionClass="settings" config={config} state={state} />}</>
    }
    render(<AppHarness />)
    const latest = { ...server.experts![0], name: 'Latest reader', directory: '/new/reader' }
    await act(async () => replace({ ...server, experts: [latest] }))
    await userEvent.click(screen.getByRole('button', { name: 'Open settings' }))
    expect(nameInput()).toHaveValue(latest.name)
    fireEvent.change(nameInput(), { target: { value: 'Current edit' } }); fireEvent.blur(nameInput())
    await waitFor(() => expect(saveExpert).toHaveBeenCalledOnce())
    expect(saveExpert.mock.calls[0][1]).toEqual(latest)
  })

  it.each(['switch', 'close'] as const)('ignores a directory chooser result after the editing view changes (%s)', async transition => {
    let finish!: (result: Awaited<ReturnType<typeof chooseSkillDirectories>>) => void
    chooseSkillDirectories.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    function AppHarness() {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(server)
      const [open, setOpen] = useState(true)
      const state = useExpertSettingsState({ config, setConfig, active: open })
      return <><button onClick={() => setOpen(value => !value)}>Toggle settings</button>
        {open && config && <ExpertSettingsView actionsTarget={null} sectionClass="settings" config={config} state={state} />}</>
    }
    render(<AppHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'Add skill directory' }))
    if (transition === 'switch') await userEvent.click(await screen.findByRole('button', { name: /^writer/, pressed: false }))
    else {
      await userEvent.click(screen.getByRole('button', { name: 'Toggle settings' }))
      await userEvent.click(screen.getByRole('button', { name: 'Toggle settings' }))
    }
    await act(async () => finish({ status: 'ok', value: [directoryReference('/stale/skills')] }))
    expect(saveExpert).not.toHaveBeenCalled()
    const directory = directoryReference('/current/skills')
    chooseSkillDirectories.mockResolvedValueOnce({ status: 'ok', value: [directory] })
    await userEvent.click(screen.getByRole('button', { name: 'Add skill directory' }))
    await waitFor(() => expect(saveExpert).toHaveBeenCalledOnce())
    expect(saveExpert.mock.calls[0][0]).toMatchObject({ id: transition === 'switch' ? 'writer' : 'reader', skillDirectories: [directory] })
  })

  it('does not report a cancelled view directory chooser failure after settings closes', async () => {
    let reject!: (reason: Error) => void
    chooseSkillDirectories.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
    function AppHarness() {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(server)
      const [open, setOpen] = useState(true)
      const state = useExpertSettingsState({ config, setConfig, active: open })
      return <><button onClick={() => setOpen(false)}>Close settings</button>
        {open && config && <ExpertSettingsView actionsTarget={null} sectionClass="settings" config={config} state={state} />}</>
    }
    render(<AppHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'Add skill directory' }))
    await userEvent.click(screen.getByRole('button', { name: 'Close settings' }))
    await act(async () => reject(new Error('chooser failed')))
    expect(notice.error).not.toHaveBeenCalled()
  })

  it('keeps its App-owned save session after settings closes and merges acknowledgements into current configuration', async () => {
    let current = server
    let finish!: (expert: Expert) => void
    saveExpert.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    function AppHarness() {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(server)
      const [open, setOpen] = useState(true)
      const state = useExpertSettingsState({ config, setConfig, active: open })
      current = config!
      return <><button onClick={() => setOpen(value => !value)}>Toggle settings</button>
        <button onClick={() => setConfig(value => value && ({ ...value, settings: { ...value.settings, language: 'en' } }))}>Change language</button>
        {open && config && <ExpertSettingsView actionsTarget={null} sectionClass="settings" config={config} state={state} />}</>
    }
    render(<AppHarness />)
    const original = server.experts![0], acknowledged = { ...original, name: 'Saved while closed' }
    fireEvent.change(nameInput(), { target: { value: acknowledged.name } }); fireEvent.blur(nameInput())
    await waitFor(() => expect(saveExpert).toHaveBeenCalledOnce())
    await userEvent.click(screen.getByRole('button', { name: 'Toggle settings' }))
    await userEvent.click(screen.getByRole('button', { name: 'Change language' }))
    await act(async () => { server = { ...server, experts: [acknowledged, server.experts![1]] }; finish(acknowledged) })
    expect(current.settings.language).toBe('en')
    expect(current.experts![0]).toEqual(acknowledged)
    await userEvent.click(screen.getByRole('button', { name: 'Toggle settings' }))
    expect(nameInput()).toHaveValue(acknowledged.name)
    fireEvent.change(nameInput(), { target: { value: 'Next edit' } }); fireEvent.blur(nameInput())
    await waitFor(() => expect(saveExpert).toHaveBeenCalledTimes(2))
    expect(saveExpert.mock.calls[1][1]).toEqual(acknowledged)
    expect(current.settings.language).toBe('en')
  })

  it('retains a failed Expert and its expected definition across settings close and retries only that Expert', async () => {
    let canSaveReader = false
    saveExpert.mockImplementation(async (value, expected) => {
      if (value.id === 'reader' && !canSaveReader) throw new Error('disk full')
      return persist(value, expected)
    })
    let current = server
    function AppHarness() {
      const [config, setConfig] = useState<AppConfigSnapshot | undefined>(server)
      const [open, setOpen] = useState(true)
      const state = useExpertSettingsState({ config, setConfig, active: open })
      current = config!
      return <><button onClick={() => setOpen(value => !value)}>Toggle settings</button>
        {open && config && <ExpertSettingsView actionsTarget={null} sectionClass="settings" config={config} state={state} />}</>
    }
    render(<AppHarness />)
    const original = server.experts![0]
    fireEvent.change(nameInput(), { target: { value: 'Reader draft' } }); fireEvent.blur(nameInput())
    await waitFor(() => expect(notice.error).toHaveBeenCalledWith('expert.save_failed', expect.anything()))
    await userEvent.click(screen.getByRole('button', { name: /^writer/, pressed: false }))
    fireEvent.change(nameInput(), { target: { value: 'Writer saved' } }); fireEvent.blur(nameInput())
    await waitFor(() => expect(current.experts![1].name).toBe('Writer saved'))
    expect(current.experts![0]).toEqual(original)
    await userEvent.click(screen.getByRole('button', { name: /^Reader draft/, pressed: false }))
    await userEvent.click(screen.getByRole('button', { name: 'Toggle settings' }))
    await userEvent.click(screen.getByRole('button', { name: 'Toggle settings' }))
    expect(nameInput()).toHaveValue('Reader draft')
    const action = vi.mocked(notice.error).mock.calls.at(-1)?.[1]?.action as { onClick(): void } | undefined
    const retry = action?.onClick
    expect(retry).toBeTypeOf('function')
    canSaveReader = true
    const callsBeforeRetry = saveExpert.mock.calls.length
    await act(async () => retry?.())
    await waitFor(() => expect(current.experts![0].name).toBe('Reader draft'))
    expect(saveExpert).toHaveBeenCalledTimes(callsBeforeRetry + 1)
    expect(saveExpert.mock.calls.at(-1)?.[1]).toEqual(original)
    expect(saveExpert.mock.calls.filter(([value]) => value.id === 'writer')).toHaveLength(1)
    fireEvent.change(nameInput(), { target: { value: 'Reader next' } }); fireEvent.blur(nameInput())
    await waitFor(() => expect(current.experts![0].name).toBe('Reader next'))
    expect(saveExpert.mock.calls.at(-1)?.[1]?.name).toBe('Reader draft')
  })

  it('rejects an older follow-up catalog after a renamed Expert receives a newer notification', async () => {
    let publish!: (next: AppConfigSnapshot) => void
    let finish!: (next: AppConfigSnapshot) => void
    vi.mocked(window.gale.config.get).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    function EditingHarness() {
      const [config, setConfig] = useState(server)
      publish = next => { server = next; setConfig(next) }
      return <ExpertSettings actionsTarget={null} sectionClass="settings" config={config} onConfigChange={publish} />
    }
    render(<EditingHarness />)
    const id = screen.getByRole('textbox', { name: 'resource.id' })
    fireEvent.change(id, { target: { value: 'renamed' } }); fireEvent.blur(id)
    await waitFor(() => expect(window.gale.config.get).toHaveBeenCalledOnce())
    const stale = server
    const current = { ...server, experts: server.experts!.map(item => item.id === 'renamed' ? { ...item, description: 'Newer published definition' } : item) }
    await act(async () => publish(current))
    await act(async () => finish(stale))
    expect(server.experts).toEqual(current.experts)
    expect(notice.error).toHaveBeenCalledWith('expert.refresh_failed', expect.anything())
    expect(screen.getByRole('textbox', { name: 'resource.id' })).toHaveValue('renamed')
    expect(saveExpert).toHaveBeenCalledOnce()
  })

  it.each(['another definition', 'catalog order'] as const)('keeps a failed draft when a confirmed refresh is older than a newer %s', async change => {
    let publish!: (next: AppConfigSnapshot) => void
    let finish!: (next: AppConfigSnapshot) => void
    saveExpert.mockRejectedValueOnce(new Error('Write failed'))
    vi.mocked(window.gale.config.get).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    function EditingHarness() {
      const [config, setConfig] = useState(server)
      publish = next => { server = next; setConfig(next) }
      return <ExpertSettings actionsTarget={null} sectionClass="settings" config={config} onConfigChange={publish} />
    }
    render(<EditingHarness />)
    const name = nameInput()
    fireEvent.change(name, { target: { value: 'Retained draft' } }); fireEvent.blur(name)
    await waitFor(() => expect(notice.error).toHaveBeenCalledWith('expert.save_failed', expect.anything()))
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(window.gale.config.get).toHaveBeenCalledOnce())
    const stale = server
    const current = { ...server, experts: change === 'catalog order' ? [...server.experts!].reverse()
      : server.experts!.map(item => item.id === 'writer' ? { ...item, description: 'New writer definition' } : item) }
    await act(async () => publish(current))
    await act(async () => finish(stale))
    expect(server.experts).toEqual(current.experts)
    expect(nameInput()).toBe(name)
    expect(name).toHaveValue('Retained draft')
    expect(notice.error).toHaveBeenCalledWith('expert.refresh_failed', expect.anything())
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(nameInput()).toHaveValue('reader'))
    expect(server.experts).toEqual(current.experts)
  })

  it('merges a refreshed Expert catalog into the latest unrelated settings', async () => {
    let publish!: (next: AppConfigSnapshot) => void
    let finish!: (next: AppConfigSnapshot) => void
    vi.mocked(window.gale.config.get).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    function EditingHarness() {
      const [config, setConfig] = useState(server)
      publish = next => { server = next; setConfig(next) }
      return <ExpertSettings actionsTarget={null} sectionClass="settings" config={config} onConfigChange={publish} />
    }
    render(<EditingHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(window.gale.config.get).toHaveBeenCalledOnce())
    const refreshed = { ...server, experts: server.experts!.map(item => ({ ...item, description: 'Refreshed definition' })) }
    const settings = { ...server.settings, language: 'en' }
    await act(async () => publish({ ...server, settings }))
    await act(async () => finish(refreshed))
    expect(server.settings).toEqual(settings)
    expect(server.experts).toEqual(refreshed.experts)
    expect(screen.getByRole('textbox', { name: 'expert.description' })).toHaveValue('Refreshed definition')
  })

  it('rechecks a directory refresh after its roots response arrives later than the configuration response', async () => {
    let root = { id: 'library', kind: 'external' as const, name: 'Library', path: '/external/experts', available: true, expertIds: ['reader'], errors: [] }
    let publish!: (next: AppConfigSnapshot) => void
    let finish!: (next: typeof root[]) => void
    vi.mocked(window.gale.experts.roots).mockResolvedValue([root])
    window.gale.experts.updateDirectory = vi.fn(async (_id, update) => { if ('id' in update) root = { ...root, ...update } })
    function EditingHarness() {
      const [config, setConfig] = useState(server)
      publish = next => { server = next; setConfig(next) }
      return <ExpertSettings actionsTarget={null} sectionClass="settings" config={config} onConfigChange={publish} />
    }
    render(<EditingHarness />)
    await userEvent.click(await screen.findByRole('button', { name: /^Library/, pressed: false }))
    vi.mocked(window.gale.experts.roots).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const name = nameInput()
    fireEvent.change(name, { target: { value: 'Updated library' } }); fireEvent.blur(name)
    await waitFor(() => expect(window.gale.config.get).toHaveBeenCalledOnce())
    const newer = { ...server, experts: server.experts!.map(item => ({ ...item, description: 'Published while roots were pending' })) }
    await act(async () => publish(newer))
    vi.mocked(window.gale.experts.roots).mockResolvedValue([root])
    await act(async () => finish([root]))
    expect(server.experts).toEqual(newer.experts)
    expect(notice.error).toHaveBeenCalledWith('expert.refresh_failed', expect.anything())
    expect(nameInput()).toBe(name)
    expect(name).toHaveValue('Updated library')
    expect(name).not.toHaveAttribute('readonly')
  })

  it('accepts a refresh that agrees with the latest notification', async () => {
    let publish!: (next: AppConfigSnapshot) => void
    let finish!: (next: AppConfigSnapshot) => void
    vi.mocked(window.gale.config.get).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    function EditingHarness() {
      const [config, setConfig] = useState(server)
      publish = next => { server = next; setConfig(next) }
      return <ExpertSettings actionsTarget={null} sectionClass="settings" config={config} onConfigChange={publish} />
    }
    render(<EditingHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(window.gale.config.get).toHaveBeenCalledOnce())
    const current = { ...server, experts: server.experts!.map(item => ({ ...item, description: 'Current catalog' })) }
    await act(async () => publish(current))
    await act(async () => finish(current))
    expect(server.experts).toEqual(current.experts)
    expect(screen.getByRole('textbox', { name: 'expert.description' })).toHaveValue('Current catalog')
    expect(notice.error).not.toHaveBeenCalled()
  })

  it('invalidates pending directory roots on a configuration notification even while directory editing suppresses automatic reads', async () => {
    const root = { id: 'library', kind: 'external' as const, name: 'Library', path: '/external/experts', available: true, expertIds: ['reader'], errors: [] }
    let publish!: (next: AppConfigSnapshot) => void
    let finish!: (next: typeof root[]) => void
    vi.mocked(window.gale.experts.roots).mockResolvedValue([root])
    window.gale.experts.updateDirectory = vi.fn(async () => {})
    function EditingHarness() {
      const [config, setConfig] = useState(server)
      publish = next => { server = next; setConfig(next) }
      return <ExpertSettings actionsTarget={null} sectionClass="settings" config={config} onConfigChange={publish} />
    }
    render(<EditingHarness />)
    await userEvent.click(await screen.findByRole('button', { name: /^Library/, pressed: false }))
    vi.mocked(window.gale.experts.roots).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const name = nameInput()
    fireEvent.change(name, { target: { value: 'Our committed name' } }); fireEvent.blur(name)
    await waitFor(() => expect(window.gale.config.get).toHaveBeenCalledOnce())
    await act(async () => publish({ ...server, experts: [...server.experts!] }))
    vi.mocked(window.gale.experts.roots).mockRejectedValue(new Error('Latest roots unavailable'))
    await act(async () => finish([{ ...root, name: 'Earlier external name' }]))
    await waitFor(() => expect(notice.error).toHaveBeenCalled())
    expect(name).toBeInTheDocument()
    expect(name).toHaveValue('Our committed name')
    expect(screen.queryByRole('button', { name: /^Earlier external name/, pressed: true })).not.toBeInTheDocument()
    expect(name).not.toHaveAttribute('readonly')
  })

  it.each([false, true])('keeps a newly occupied original ID when a rename acknowledgement arrives (identical definition: %s)', async identical => {
    const original = { ...entry('reader'), directory: '/first/reader' }
    server = { ...server, experts: [original] }
    let publish!: (next: AppConfigSnapshot) => void
    let finish!: (value: Expert) => void
    saveExpert.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    function EditingHarness() {
      const [config, setConfig] = useState(server)
      publish = next => { server = next; setConfig(next) }
      return <ExpertSettings actionsTarget={null} sectionClass="settings" config={config} onConfigChange={publish} />
    }
    render(<EditingHarness />)
    const input = screen.getByRole('textbox', { name: 'resource.id' })
    fireEvent.change(input, { target: { value: 'renamed' } }); fireEvent.blur(input)
    await waitFor(() => expect(saveExpert).toHaveBeenCalledOnce())
    const acknowledged = { ...original, id: 'renamed', directory: '/first/renamed' }
    const independent = identical ? { ...original } : { ...original, directory: '/other/reader', description: 'Independent replacement' }
    await act(async () => publish({ ...server, experts: [independent, acknowledged] }))
    await act(async () => finish(acknowledged))
    expect(server.experts).toEqual([independent, acknowledged])
    expect(input).toBeInTheDocument()
    expect(input).toHaveValue('renamed')
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('expert.discard_edits')
  })

  it('publishes each acknowledged Expert once and preserves a later independent notification', async () => {
    let publish!: (next: AppConfigSnapshot) => void
    let finishFirst!: (value: Expert) => void
    let finishLast!: (value: Expert) => void
    saveExpert.mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve }))
    saveExpert.mockImplementationOnce(() => new Promise(resolve => { finishLast = resolve }))
    function EditingHarness() {
      const [config, setConfig] = useState(server)
      publish = next => { server = next; setConfig(next) }
      return <ExpertSettings actionsTarget={null} sectionClass="settings" config={config} onConfigChange={publish} />
    }
    render(<EditingHarness />)
    const first = { ...server.experts![0], name: 'First saved name' }
    fireEvent.change(nameInput(), { target: { value: first.name } }); fireEvent.blur(nameInput())
    await waitFor(() => expect(saveExpert).toHaveBeenCalledOnce())
    await userEvent.click(await screen.findByRole('button', { name: /^writer/, pressed: false }))
    const last = { ...server.experts![1], name: 'Second saved name' }
    fireEvent.change(nameInput(), { target: { value: last.name } }); fireEvent.blur(nameInput())
    await act(async () => finishFirst(first))
    await waitFor(() => expect(saveExpert).toHaveBeenCalledTimes(2))
    expect(server.experts![0]).toEqual(first)
    const external = { ...first, description: 'External first definition' }
    await act(async () => publish({ ...server, experts: [external, last] }))
    await act(async () => finishLast(last))
    expect(server.experts![0]).toEqual(external)
    expect(notice.error).not.toHaveBeenCalled()
    expect(saveExpert).toHaveBeenCalledTimes(2)
    expect(nameInput()).toHaveValue(last.name)
  })

  it.each(['name', 'id'] as const)('retains a newer definition notification instead of publishing an older %s save acknowledgement', async field => {
    const original = { ...entry('reader'), directory: '/first/reader' }
    server = { ...server, experts: [original] }
    let publish!: (next: AppConfigSnapshot) => void
    let finish!: (value: Expert) => void
    saveExpert.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    function EditingHarness() {
      const [config, setConfig] = useState(server)
      publish = next => { server = next; setConfig(next) }
      return <ExpertSettings actionsTarget={null} sectionClass="settings" config={config} onConfigChange={publish} />
    }
    render(<EditingHarness />)
    const input = screen.getByRole('textbox', { name: `resource.${field}` })
    const value = field === 'id' ? 'renamed' : 'Our saved name'
    fireEvent.change(input, { target: { value } }); fireEvent.blur(input)
    await waitFor(() => expect(saveExpert).toHaveBeenCalledOnce())
    const acknowledged = { ...original, [field]: value, directory: field === 'id' ? '/first/renamed' : original.directory }
    const external = { ...acknowledged, description: 'External description after commit' }
    await act(async () => publish({ ...server, experts: [external] }))
    await act(async () => finish(acknowledged))
    expect(server.experts).toEqual([external])
    expect(input).toBeInTheDocument()
    expect(input).toHaveValue(value)
    expect(screen.getByRole('textbox', { name: 'expert.description' })).toHaveValue(original.description)
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.cancel' }))
    expect(input).toHaveValue(value)
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'expert.description' })).toHaveValue(external.description))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Memory' }))
    await waitFor(() => expect(saveExpert).toHaveBeenCalledTimes(2))
    expect(saveExpert.mock.lastCall![1]).toEqual(external)
  })

  it('keeps an unavailable Expert form until its reload is confirmed', async () => {
    let publish!: (next: AppConfigSnapshot) => void
    function EditingHarness() {
      const [config, setConfig] = useState(server)
      publish = setConfig
      return <ExpertSettings actionsTarget={null} sectionClass="settings" config={config} onConfigChange={setConfig} />
    }
    render(<EditingHarness />)
    const name = nameInput()
    await userEvent.clear(name); await userEvent.type(name, 'Unavailable private name')
    server = { ...server, experts: [server.experts![1]] }
    await act(async () => publish(server))
    expect(name).toBeInTheDocument()
    expect(name).toHaveValue('Unavailable private name')
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.cancel' }))
    expect(name).toHaveValue('Unavailable private name')
    vi.mocked(window.gale.config.get).mockRejectedValueOnce(new Error('Read failed'))
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(notice.error).toHaveBeenCalledWith('expert.refresh_failed', expect.anything()))
    expect(name).toBeInTheDocument()
    expect(name).toHaveValue('Unavailable private name')
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(nameInput()).toHaveValue('writer'))
    expect(saveExpert.mock.lastCall![1]?.id).toBe('reader')
    expect(server.experts![0].name).toBe('writer')
  })

  it.each(['replacement', 'external-edit'] as const)('keeps an uncommitted name bound to its editing baseline after %s', async change => {
    const original = { ...entry('reader'), name: 'Original', directory: '/first/reader' }
    server = { ...server, experts: [original] }
    let publish!: (next: AppConfigSnapshot) => void
    function EditingHarness() {
      const [config, setConfig] = useState(server)
      publish = setConfig
      return <ExpertSettings actionsTarget={null} sectionClass="settings" config={config} onConfigChange={setConfig} />
    }
    render(<EditingHarness />)
    const name = nameInput()
    await userEvent.clear(name); await userEvent.type(name, 'Uncommitted name')
    const replacement = { ...original, name: 'External name', description: 'External description', directory: change === 'replacement' ? '/next/reader' : original.directory }
    server = { ...server, experts: [replacement] }
    await act(async () => publish(server))
    expect(name).toHaveValue('Uncommitted name')
    await userEvent.type(name, '{Enter}')
    await waitFor(() => expect(saveExpert).toHaveBeenCalledOnce())
    expect(saveExpert.mock.lastCall![1]).toEqual(original)
    expect(server.experts![0]).toEqual(replacement)
    expect(notice.error).toHaveBeenCalledWith('expert.save_conflict', expect.anything())
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.cancel' }))
    expect(nameInput()).toBe(name)
    expect(name).toHaveValue('Uncommitted name')
    vi.mocked(window.gale.config.get).mockRejectedValueOnce(new Error('Refresh unavailable'))
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(notice.error).toHaveBeenCalledWith('expert.refresh_failed', expect.anything()))
    expect(nameInput()).toBe(name)
    expect(name).toHaveValue('Uncommitted name')
    expect(screen.getByRole('textbox', { name: 'expert.description' })).toHaveValue(original.description)
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(nameInput()).toHaveValue('External name'))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Memory' }))
    await waitFor(() => expect(saveExpert).toHaveBeenCalledTimes(2))
    expect(saveExpert.mock.lastCall![1]).toEqual(replacement)
    expect(server.experts![0].capabilities.memory).toBe(true)
  })

  it('advances its acknowledged baseline without replacing a newer uncommitted field', async () => {
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    saveExpert.mockImplementationOnce(async (update, expected) => { await pending; return persist(update, expected) })
    render(<Harness />)
    await userEvent.clear(nameInput()); await userEvent.type(nameInput(), 'Saved display'); await userEvent.tab()
    await waitFor(() => expect(saveExpert).toHaveBeenCalledOnce())
    const description = screen.getByRole('textbox', { name: 'expert.description' })
    fireEvent.change(description, { target: { value: 'New private description' } })
    await act(async () => finish())
    await waitFor(() => expect(server.experts![0].name).toBe('Saved display'))
    expect(screen.getByRole('textbox', { name: 'expert.description' })).toBe(description)
    expect(description).toHaveValue('New private description')
    fireEvent.blur(description)
    await waitFor(() => expect(saveExpert).toHaveBeenCalledTimes(2))
    expect(saveExpert.mock.lastCall![1]).toMatchObject({ name: 'Saved display', description: 'Use reader' })
    expect(server.experts![0]).toMatchObject({ name: 'Saved display', description: 'New private description' })
    expect(notice.error).not.toHaveBeenCalled()
  })

  it('keeps deletion bound to the definition shown when confirmation opened', async () => {
    const original = { ...entry('reader'), directory: '/first/reader' }
    server = { ...server, experts: [original] }
    vi.mocked(window.gale.experts.delete).mockImplementation(async (id, expected) => {
      if (JSON.stringify(server.experts?.find(item => item.id === id)) !== JSON.stringify(expected)) throw new Error(expertSaveConflict)
      server = { ...server, experts: [] }
    })
    const props = { actionsTarget: null, sectionClass: 'settings', onConfigChange: vi.fn() }
    const view = render(<ExpertSettings {...props} config={server} />)
    await userEvent.click(screen.getByRole('button', { name: 'expert.delete' }))
    const dialog = await screen.findByRole('alertdialog')
    server = { ...server, experts: [{ ...original, directory: '/next/reader' }] }
    view.rerender(<ExpertSettings {...props} config={server} />)
    await userEvent.click(within(dialog).getByRole('button', { name: 'common.delete' }))
    await waitFor(() => expect(window.gale.experts.delete).toHaveBeenCalledExactlyOnceWith(original.id, original))
    expect(server.experts).toHaveLength(1)
    expect(server.experts![0].directory).toBe('/next/reader')
    expect(notice.error).toHaveBeenCalledWith(expect.stringContaining(expertSaveConflict), expect.anything())
  })

  it('preserves an uncommitted description and uses the opened definition for an ID rename', async () => {
    const original = { ...entry('reader'), directory: '/first/reader' }
    server = { ...server, experts: [original] }
    const props = { actionsTarget: null, sectionClass: 'settings', onConfigChange: vi.fn() }
    const view = render(<ExpertSettings {...props} config={server} />)
    const description = screen.getByRole('textbox', { name: 'expert.description' })
    fireEvent.change(description, { target: { value: 'Private description' } })
    const id = screen.getByRole('textbox', { name: 'resource.id' })
    fireEvent.change(id, { target: { value: 'renamed' } })
    server = { ...server, experts: [{ ...original, description: 'External description', directory: '/next/reader' }] }
    view.rerender(<ExpertSettings {...props} config={server} />)
    expect(description).toHaveValue('Private description')
    fireEvent.blur(id)
    await waitFor(() => expect(saveExpert).toHaveBeenCalledOnce())
    expect(saveExpert.mock.lastCall![1]).toEqual(original)
    expect(server.experts![0].id).toBe('reader')
    expect(id).toHaveValue('renamed')
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('expert.discard_edits')
  })

  it.each(['replaced', 'removed', 'unrelated'] as const)('keeps an open file draft and its save target when an Expert package is %s', async change => {
    server = { ...server, experts: server.experts?.map(item => ({ ...item, directory: `/${item.id}` })) }
    const file: PackageFilePreview = { name: 'README.txt', relativePath: 'README.txt', path: '/reader/README.txt', resolvedPath: '/reader/README.txt', content: 'Original', kind: 'text', size: 8, editable: true, revision: 'before' }
    window.gale.experts.listFiles = vi.fn(async () => [file])
    window.gale.experts.readFile = vi.fn(async () => file)
    window.gale.experts.saveFile = vi.fn().mockRejectedValue(new Error('The file changed outside the editor. Reload it before saving.'))
    const props = { actionsTarget: null, sectionClass: 'settings', onConfigChange: vi.fn() }
    const view = render(<ExpertSettings {...props} config={server} />)
    const tree = within(view.container.querySelector('.settings-skill-tree')!)
    const row = (await tree.findByRole('button', { name: 'reader' })).closest('.settings-skill-tree-row') as HTMLElement
    await userEvent.click(within(row).getByRole('button', { expanded: false }))
    await userEvent.click(await tree.findByRole('button', { name: file.name }))
    await userEvent.click(await screen.findByRole('button', { name: 'common.edit' }))
    const code = screen.getByRole('textbox', { name: 'Code' })
    fireEvent.change(code, { target: { value: 'Uncommitted file draft' } })
    server = { ...server, experts: change === 'removed' ? server.experts?.filter(item => item.id !== 'reader')
      : server.experts?.map(item => item.id === (change === 'unrelated' ? 'writer' : 'reader') ? { ...item, directory: `/next/${item.id}` } : item) }
    view.rerender(<ExpertSettings {...props} config={server} />)
    expect(code).toBeInTheDocument()
    expect(code).toHaveValue('Uncommitted file draft')
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The file changed outside the editor'))
    expect(window.gale.experts.saveFile).toHaveBeenCalledExactlyOnceWith('reader', file.relativePath, { content: 'Uncommitted file draft', revision: 'before', resolvedPath: file.resolvedPath })
    expect(code).toHaveValue('Uncommitted file draft')
    await userEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    const confirmation = screen.getByRole('alertdialog')
    expect(confirmation).toHaveTextContent('settings.file_discard_hint')
    await userEvent.click(within(confirmation).getByRole('button', { name: 'common.cancel' }))
    expect(code).toHaveValue('Uncommitted file draft')
    await userEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.confirm' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('acknowledges a saved file when its catalog refresh fails and uses the new revision for the next edit', async () => {
    const file: PackageFilePreview = { name: 'README.txt', relativePath: 'README.txt', path: '/reader/README.txt', resolvedPath: '/reader/README.txt', content: 'Original', kind: 'text', size: 8, editable: true, revision: 'before' }
    window.gale.experts.listFiles = vi.fn(async () => [file])
    window.gale.experts.readFile = vi.fn(async () => file)
    window.gale.experts.saveFile = vi.fn(async (_id, _path, update) => ({ ...file, content: update.content, revision: 'after' }))
    vi.mocked(window.gale.config.get).mockRejectedValueOnce(new Error('Catalog unavailable'))
    const view = render(<Harness />)
    const tree = within(view.container.querySelector('.settings-skill-tree')!)
    const row = (await tree.findByRole('button', { name: 'reader' })).closest('.settings-skill-tree-row') as HTMLElement
    await userEvent.click(within(row).getByRole('button', { expanded: false }))
    await userEvent.click(await tree.findByRole('button', { name: file.name }))
    await userEvent.click(await screen.findByRole('button', { name: 'common.edit' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Code' }), { target: { value: 'Saved content' } })
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(notice.error).toHaveBeenCalledWith('expert.refresh_failed', expect.anything())
    expect(window.gale.experts.saveFile).toHaveBeenCalledExactlyOnceWith('reader', file.relativePath, { content: 'Saved content', revision: 'before', resolvedPath: file.resolvedPath })
    expect(screen.getByText('Saved content')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'common.edit' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Code' }), { target: { value: 'Next edit' } })
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(window.gale.experts.saveFile).toHaveBeenCalledTimes(2)
    expect(window.gale.experts.saveFile).toHaveBeenLastCalledWith('reader', file.relativePath, { content: 'Next edit', revision: 'after', resolvedPath: file.resolvedPath })
  })

  it('serializes refresh with ID writes and restores editing after the snapshot is applied', async () => {
    let finish!: (value: AppConfigSnapshot) => void
    vi.mocked(window.gale.config.get).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const view = render(<Harness />)
    const refresh = screen.getByRole('button', { name: 'common.refresh' })
    await userEvent.click(refresh)
    await waitFor(() => expect(window.gale.config.get).toHaveBeenCalledOnce())
    const id = screen.getByRole('textbox', { name: 'resource.id' })
    expect(id).toBeDisabled()
    expect(refresh).toBeDisabled()
    expect(screen.getByRole('button', { name: 'expert.new' })).toBeDisabled()
    expect(view.container.querySelector('.settings-skill-tree')).toHaveAttribute('inert')
    expect(view.container.querySelector('.ui-editor')).toHaveAttribute('inert')
    await userEvent.click(refresh)
    await userEvent.type(id, 'blocked{Enter}')
    expect(window.gale.config.get).toHaveBeenCalledOnce()
    expect(saveExpert).not.toHaveBeenCalled()
    await act(async () => finish(server))
    expect(id).toBeEnabled()
    expect(view.container.querySelector('.ui-editor')).not.toHaveAttribute('inert')
    await userEvent.clear(id); await userEvent.type(id, 'renamed{Enter}')
    await waitFor(() => expect(server.experts?.[0].id).toBe('renamed'))
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'resource.id' })).toHaveValue('renamed'))
  })

  it('blocks file editing while refreshing and allows a protected draft after refresh finishes', async () => {
    const file: PackageFilePreview = { name: 'README.txt', relativePath: 'README.txt', path: '/reader/README.txt', resolvedPath: '/reader/README.txt', content: 'Original', kind: 'text', size: 8, editable: true, revision: 'before' }
    window.gale.experts.listFiles = vi.fn(async () => [file])
    window.gale.experts.readFile = vi.fn(async () => file)
    let finish!: (value: AppConfigSnapshot) => void
    vi.mocked(window.gale.config.get).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const view = render(<Harness />)
    const tree = within(view.container.querySelector('.settings-skill-tree')!)
    async function openFile() {
      const row = (await tree.findByRole('button', { name: 'reader' })).closest('.settings-skill-tree-row') as HTMLElement
      await userEvent.click(within(row).getByRole('button', { expanded: false }))
      await userEvent.click(await tree.findByRole('button', { name: file.name }))
      return screen.findByRole('button', { name: 'common.edit' })
    }
    const edit = await openFile()
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(window.gale.config.get).toHaveBeenCalledOnce())
    expect(edit.closest('[inert]')).not.toBeNull()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await act(async () => finish(server))
    expect(view.container.querySelector('.ui-editor')).not.toHaveAttribute('inert')
    await userEvent.click(await openFile())
    fireEvent.change(screen.getByRole('textbox', { name: 'Code' }), { target: { value: 'Unsaved draft' } })
    await userEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    const confirmation = screen.getByRole('alertdialog')
    expect(confirmation).toHaveTextContent('settings.file_discard_hint')
    await userEvent.click(within(confirmation).getByRole('button', { name: 'common.cancel' }))
    expect(screen.getByRole('textbox', { name: 'Code' })).toHaveValue('Unsaved draft')
  })

  it('releases refresh controls after a failed read so refresh and writes can be retried', async () => {
    vi.mocked(window.gale.config.get).mockRejectedValueOnce(new Error('Read failed'))
    const view = render(<Harness />)
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(notice.error).toHaveBeenCalledWith('expert.refresh_failed', expect.anything()))
    expect(screen.getByRole('button', { name: 'common.refresh' })).toBeEnabled()
    expect(view.container.querySelector('.ui-editor')).not.toHaveAttribute('inert')
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(window.gale.config.get).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(nameInput()).toBeEnabled())
    await userEvent.clear(nameInput()); await userEvent.type(nameInput(), 'Edited{Enter}')
    await waitFor(() => expect(server.experts?.[0].name).toBe('Edited'))
  })

  it.each((['directory change', 'refresh'] as const).flatMap(change => ['success', 'failure'].map(outcome => ({ change, outcome }))))('ignores a late file tree $outcome after $change', async ({ change, outcome }) => {
    server.experts![0].directory = '/old/reader'
    let finish!: (files: PackageFileNode[]) => void, fail!: (reason: Error) => void
    window.gale.experts.listFiles = vi.fn(() => new Promise<PackageFileNode[]>((resolve, reject) => { finish = resolve; fail = reject }))
    const props = { actionsTarget: null, sectionClass: 'settings-section', onConfigChange: vi.fn() }
    const view = render(<ExpertSettings {...props} config={server} />)
    const tree = within(view.container.querySelector('.settings-skill-tree')!)
    const row = (await tree.findByRole('button', { name: 'reader' })).closest('.settings-skill-tree-row') as HTMLElement
    await userEvent.click(within(row).getByRole('button', { expanded: false }))
    await waitFor(() => expect(window.gale.experts.listFiles).toHaveBeenCalledOnce())
    if (change === 'directory change') {
      server = { ...server, experts: server.experts?.map(item => item.id === 'reader' ? { ...item, directory: '/new/reader' } : item) }
      view.rerender(<ExpertSettings {...props} config={server} />)
    } else {
      await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
      await waitFor(() => expect(props.onConfigChange).toHaveBeenCalledOnce())
      await waitFor(() => expect(screen.getByRole('button', { name: 'common.refresh' })).toBeEnabled())
    }
    await act(async () => {
      if (outcome === 'failure') fail(new Error('Old package unavailable'))
      else finish([{ name: 'OLD.md', path: '/old/reader/OLD.md', relativePath: 'OLD.md', kind: 'text', size: 0 }])
    })
    expect(tree.queryByRole('button', { name: 'OLD.md' })).not.toBeInTheDocument()
    expect(notice.error).not.toHaveBeenCalled()
  })

  it('ignores a file tree request started while the refresh snapshot is pending', async () => {
    let finishRefresh!: (config: AppConfigSnapshot) => void, finishFiles!: (files: PackageFileNode[]) => void
    vi.mocked(window.gale.config.get).mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve }))
    window.gale.experts.listFiles = vi.fn(() => new Promise<PackageFileNode[]>(resolve => { finishFiles = resolve }))
    const view = render(<Harness />)
    const tree = within(view.container.querySelector('.settings-skill-tree')!)
    const row = (await tree.findByRole('button', { name: 'reader' })).closest('.settings-skill-tree-row') as HTMLElement
    await userEvent.click(screen.getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(window.gale.config.get).toHaveBeenCalledOnce())
    await userEvent.click(within(row).getByRole('button', { expanded: false }))
    await waitFor(() => expect(window.gale.experts.listFiles).toHaveBeenCalledOnce())
    await act(async () => finishRefresh(server))
    await act(async () => finishFiles([{ name: 'OLD.md', path: '/reader/OLD.md', relativePath: 'OLD.md', kind: 'text', size: 0 }]))
    expect(tree.queryByRole('button', { name: 'OLD.md' })).not.toBeInTheDocument()
  })

  it.each(['name'] as const)('keeps an external directory mounted while saving %s and reloading its catalog', async field => {
    let root = { id: 'library', kind: 'external' as const, name: 'Library', path: '/external/experts', available: true, expertIds: ['reader'], errors: [] }
    let finishWrite!: () => void, finishRead!: () => void
    const writing = new Promise<void>(resolve => { finishWrite = resolve })
    const reading = new Promise<void>(resolve => { finishRead = resolve })
    let committed = false
    vi.mocked(window.gale.experts.roots).mockImplementation(async () => { if (committed) await reading; return [root] })
    window.gale.experts.updateDirectory = vi.fn(async (_id, update) => {
      await writing
      if ('id' in update) root = { ...root, ...update }
      committed = true
    })
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(await screen.findByRole('button', { name: /^Library/, pressed: false }))
    const input = screen.getByRole('textbox', { name: `resource.${field}` })
    const list = screen.getByRole('list', { name: 'expert.title' })
    await user.clear(input); await user.type(input, 'updated{Enter}')
    expect(input).toHaveAttribute('readonly')
    expect(list).toHaveAttribute('inert')
    expect(within(list).getByRole('button')).toBeEnabled()
    await user.click(within(list).getByRole('button'))
    expect(screen.getByRole('textbox', { name: `resource.${field}` })).toBe(input)
    await act(async () => finishWrite())
    expect(input).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'expert.title' })).toBe(list)
    await act(async () => finishRead())
    await waitFor(() => expect(list).not.toHaveAttribute('inert'))
    expect(screen.getByRole('textbox', { name: `resource.${field}` })).toBe(input)
    expect(input).toHaveValue('updated')
    expect(screen.getByRole('list', { name: 'expert.title' })).toBe(list)
  })

  it.each([false, true])('retains directory drafts and the stable key when a failure occurs after commit=%s', async committedFailure => {
    let root = { id: 'library', kind: 'external' as const, name: 'Library', path: '/external/experts', available: true, expertIds: ['reader'], errors: [] }
    let readFails = false, writeFails = !committedFailure
    vi.mocked(window.gale.experts.roots).mockImplementation(async () => { if (readFails) throw new Error('Read failed'); return [root] })
    const updateDirectory = vi.fn(async (_id: string, update: import('@shared/expertPackages').ExpertDirectoryUpdate) => {
      if (writeFails) throw new Error('Write failed')
      if ('id' in update) root = { ...root, ...update }
      readFails = committedFailure
    })
    window.gale.experts.updateDirectory = updateDirectory
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(await screen.findByRole('button', { name: /^Library/, pressed: false }))
    const input = screen.getByRole('textbox', { name: 'resource.name' })
    await user.clear(input); await user.type(input, 'updated{Enter}')
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
    expect(screen.getByRole('textbox', { name: 'resource.name' })).toBe(input)
    expect(input).toHaveValue('updated')
    writeFails = false; readFails = false
    if (!committedFailure) {
      await user.click(input); await user.keyboard('{Enter}')
      await waitFor(() => expect(updateDirectory).toHaveBeenCalledTimes(2))
      expect(updateDirectory).toHaveBeenLastCalledWith('library', { id: 'library', name: 'updated' })
    } else {
      const name = screen.getByRole('textbox', { name: 'resource.name' })
      await user.clear(name); await user.type(name, 'Changed{Enter}')
      await waitFor(() => expect(updateDirectory).toHaveBeenCalledTimes(2))
      expect(updateDirectory).toHaveBeenLastCalledWith('library', { id: 'library', name: 'Changed' })
    }
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
    expect(screen.getByRole('textbox', { name: 'resource.name' })).toBe(input)
  })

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
    expect(screen.getByRole('textbox', { name: 'resource.name' })).toHaveValue('Library')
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
  it.each(['definition', 'source'] as const)('keeps a new %s notified under a deleted ID while acknowledging the old deletion', async change => {
    const original = { ...entry('reader'), directory: '/first/reader' }
    server = { ...server, experts: [original] }
    let publish!: (next: AppConfigSnapshot) => void
    let finish!: () => void
    vi.mocked(window.gale.experts.delete).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    vi.mocked(window.gale.config.get).mockRejectedValueOnce(new Error('Refresh unavailable'))
    function EditingHarness() {
      const [config, setConfig] = useState(server)
      publish = next => { server = next; setConfig(next) }
      return <ExpertSettings actionsTarget={null} sectionClass="settings" config={config} onConfigChange={publish} />
    }
    render(<EditingHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'expert.delete' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.delete' }))
    await waitFor(() => expect(window.gale.experts.delete).toHaveBeenCalledOnce())
    const replacement = { ...original, name: 'New occupant', description: 'Replacement description', directory: change === 'source' ? '/next/reader' : original.directory }
    await act(async () => publish({ ...server, experts: [replacement] }))
    await act(async () => finish())
    expect(server.experts).toEqual([replacement])
    expect(nameInput()).toHaveValue(replacement.name)
    expect(screen.getByRole('textbox', { name: 'expert.description' })).toHaveValue(replacement.description)
    expect(notice.error).toHaveBeenCalledExactlyOnceWith('expert.refresh_failed', expect.anything())
    await userEvent.click(screen.getByRole('checkbox', { name: 'Memory' }))
    await waitFor(() => expect(saveExpert).toHaveBeenCalledOnce())
    expect(saveExpert.mock.lastCall![1]).toEqual(replacement)
  })

  it('removes an acknowledged deletion from the page even when the following catalog read fails', async () => {
    render(<Harness />)
    vi.mocked(window.gale.config.get).mockRejectedValueOnce(new Error('Catalog unavailable'))
    await userEvent.click(screen.getByRole('button', { name: 'expert.delete' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'common.delete' }))
    await waitFor(() => expect(notice.error).toHaveBeenCalledWith('expert.refresh_failed', expect.anything()))
    expect(server.experts?.map(item => item.id)).toEqual(['writer'])
    expect(nameInput()).toHaveValue('writer')
    expect(window.gale.experts.delete).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'common.refresh' })).toBeEnabled()
  })

  it.each(['create', 'rename'] as const)('keeps the acknowledged %s when its follow-up catalog read fails', async action => {
    const user = userEvent.setup()
    render(<Harness />)
    vi.mocked(window.gale.config.get).mockRejectedValueOnce(new Error('Unrelated config unavailable'))
    saveExpert.mockImplementationOnce(async (update, expected) => {
      const acknowledged = { ...persist(update, expected), directory: `D:/experts/${update.id}` }
      server = { ...server, experts: server.experts?.map(item => item.id === acknowledged.id ? acknowledged : item) }
      return acknowledged
    })
    if (action === 'create') await user.click(screen.getByRole('button', { name: 'expert.new' }))
    else {
      const id = screen.getByRole('textbox', { name: 'resource.id' })
      await user.clear(id); await user.type(id, 'renamed{Enter}')
    }
    await waitFor(() => expect(notice.error).toHaveBeenCalledWith('expert.refresh_failed', expect.anything()))
    const id = action === 'create' ? 'custom-expert-1' : 'renamed'
    expect(screen.getByRole('textbox', { name: 'resource.id' })).toHaveValue(id)
    expect(screen.getByRole('textbox', { name: 'resource.id' })).toBeEnabled()
    await user.click(screen.getByRole('checkbox', { name: 'Memory' }))
    await waitFor(() => expect(saveExpert).toHaveBeenCalledTimes(2))
    expect(saveExpert.mock.lastCall![1]).toMatchObject({ id, directory: `D:/experts/${id}` })
    expect(server.experts?.find(item => item.id === id)?.capabilities.memory).toBe(true)
    expect(notice.error).not.toHaveBeenCalledWith('expert.save_failed', expect.anything())
  })

  it('keeps the selected creation source while its default ID request is pending', async () => {
    let publish!: (next: AppConfigSnapshot) => void
    let finish!: (id: string) => void
    vi.mocked(window.gale.experts.nextName).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    function EditingHarness() {
      const [config, setConfig] = useState(server)
      publish = setConfig
      return <ExpertSettings actionsTarget={null} sectionClass="settings" config={config} onConfigChange={setConfig} />
    }
    render(<EditingHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'expert.new' }))
    await waitFor(() => expect(window.gale.experts.nextName).toHaveBeenCalledOnce())
    vi.mocked(window.gale.experts.roots).mockResolvedValue([{ id: 'user', kind: 'user', name: 'User', path: 'D:/replacement', available: true, expertIds: ['reader', 'writer'], errors: [] }])
    await act(async () => publish({ ...server, experts: [...server.experts!] }))
    await act(async () => finish('custom-expert-1'))
    await waitFor(() => expect(saveExpert).toHaveBeenCalledOnce())
    expect(saveExpert).toHaveBeenCalledWith(expect.anything(), null, { id: 'user', path: 'D:/experts' })
  })

  it('uses the name allocated from the actual package directories', async () => {
    vi.mocked(window.gale.experts.nextName).mockResolvedValue('custom-expert-2')
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'expert.new' }))
    await waitFor(() => expect(server.experts).toHaveLength(3))
    expect(server.experts?.[2].name).toBe('custom-expert-2')
    expect(saveExpert.mock.calls[0][0]).toHaveProperty('id', expect.any(String))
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
    expect(saveExpert.mock.calls.at(-1)?.[0]).toHaveProperty('id', expect.any(String))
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

  it.each(['custom', 'default', 'off'] as const)('preserves all registered skill and tool references when renaming the public package ID in %s mode', async mode => {
    const original: Expert = { ...server.experts![0],
      skillDirectories: [{ id: 'docs', name: 'Docs', path: '/skills' }],
      toolDirectories: [{ id: 'commands', name: 'Commands', path: '/tools' }],
      capabilities: { ...server.experts![0].capabilities,
        skills: { mode, project: true, entries: [
          { id: 'expert:reader:skill:docs:guide', model: true, shortcut: false },
          { id: 'expert:reader:skill:other:notes', model: false, shortcut: false },
          { id: 'expert:reader-extra:skill:docs:guide', model: true, shortcut: false },
          { id: 'user:guide', model: true, shortcut: true },
          { id: 'expert:renamed:skill:stale:guide', model: true, shortcut: false }
        ] },
        customTools: { mode: mode === 'default' ? 'all' : mode, project: true, entries: [
          'expert:reader:tool:commands:lookup', 'expert:writer:tool:commands:lookup', 'user:format', 'expert:renamed:tool:stale:lookup'
        ] }
      } }
    const other = { ...server.experts![1], capabilities: structuredClone(original.capabilities) }
    server = { ...server, experts: [structuredClone(original), other] }
    render(<Harness />)
    const id = screen.getByRole('textbox', { name: 'resource.id' })
    fireEvent.change(id, { target: { value: 'renamed' } }); fireEvent.blur(id)
    await waitFor(() => expect(server.experts![0].id).toBe('renamed'))
    const expected = { ...original, id: 'renamed' }
    expect(saveExpert).toHaveBeenCalledExactlyOnceWith(expected, original)
    expect(server.experts).toEqual([expected, other])
    expect(original.capabilities.skills.entries[0].id).toBe('expert:reader:skill:docs:guide')
  })

  it('uses the acknowledged definition when an ID change waits for a pending name save', async () => {
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    saveExpert.mockImplementationOnce(async (update, expected) => { await pending; return persist(update, expected) })
    const user = userEvent.setup()
    render(<Harness />)
    await user.clear(nameInput()); await user.type(nameInput(), 'Updated display'); await user.tab()
    await waitFor(() => expect(saveExpert).toHaveBeenCalledOnce())
    const id = screen.getByRole('textbox', { name: 'resource.id' })
    await user.clear(id); await user.type(id, 'renamed'); await user.tab()
    expect(saveExpert).toHaveBeenCalledOnce()
    await act(async () => release())
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ id: 'renamed', name: 'Updated display' }))
    expect(saveExpert.mock.calls[1][1]).toMatchObject({ id: 'reader', name: 'Updated display' })
    expect(notice.error).not.toHaveBeenCalled()
  })

  it('blocks edits to the old expert while its ID rename is in progress', async () => {
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    saveExpert.mockImplementationOnce(async (update, expected) => { await pending; return persist(update, expected) })
    const user = userEvent.setup()
    render(<Harness />)
    const id = screen.getByRole('textbox', { name: 'resource.id' })
    await user.clear(id); await user.type(id, 'renamed'); await user.tab()
    await waitFor(() => expect(saveExpert).toHaveBeenCalledOnce())
    expect(screen.getByRole('textbox', { name: 'expert.description' })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: 'settings.enabled' })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: 'Memory' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add skill directory' })).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: 'Memory' }))
    expect(saveExpert).toHaveBeenCalledOnce()
    await act(async () => release())
    await waitFor(() => expect(server.experts?.[0].id).toBe('renamed'))
    const description = screen.getByRole('textbox', { name: 'expert.description' })
    await waitFor(() => expect(description).toBeEnabled())
    await user.clear(description); await user.type(description, 'New purpose'); await user.tab()
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ id: 'renamed', description: 'New purpose' }))
    expect(saveExpert.mock.calls[1][1]?.id).toBe('renamed')
    expect(notice.error).not.toHaveBeenCalled()
  })

  it('validates public IDs, permits duplicate display names, and avoids ID collisions', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const idInput = () => screen.getByRole('textbox', { name: 'resource.id' })
    for (const value of ['', 'invalid id', 'bad/id']) {
      await user.clear(idInput())
      if (value) await user.type(idInput(), value)
      await user.tab()
      expect(notice.error).toHaveBeenLastCalledWith('resource.save_failed', { description: expect.stringContaining('resource.invalid_id') })
    }
    expect(saveExpert).not.toHaveBeenCalled()
    await user.clear(idInput()); await user.type(idInput(), 'custom-expert-1'); await user.tab()
    await waitFor(() => expect(server.experts?.[0].id).toBe('custom-expert-1'))
    await user.clear(nameInput()); await user.type(nameInput(), 'writer'); await user.tab()
    await waitFor(() => expect(server.experts?.[0].name).toBe('writer'))
    await user.click(screen.getByRole('button', { name: 'expert.new' }))
    await waitFor(() => expect(server.experts?.[2]).toMatchObject({ id: 'custom-expert-2' }))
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

  it('does not overwrite stored values with empty text', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.clear(nameInput()); await user.tab()
    expect(notice.error).toHaveBeenCalledWith('resource.save_failed', { description: expect.stringContaining('Invalid resource display name') })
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
    expect(nameInput()).toBeEnabled()
    expect(nameInput().closest('[inert]')).toBeNull()
    expect(screen.getByRole('button', { name: 'common.refresh' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'common.refresh' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.refresh' }))
    await waitFor(() => expect(nameInput()).toHaveValue('reader'))
    expect(screen.getByRole('textbox', { name: 'expert.description' })).toHaveValue('External update')
    await user.clear(nameInput()); await user.type(nameInput(), 'renamed'); await user.tab()
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ name: 'renamed', description: 'External update' }))
  })
})

function privateSkillCatalog(id: string, path: string): SkillSnapshot {
  id = ['reader', 'writer'].find(name => fixtureKey(name) === id) ?? id
  const rootId = `${id}-private`
  return { roots: [{ id: rootId, kind: 'expert', name: `${id} private skills`, path,  available: true, removable: true }],
    skills: [{ id: `${rootId}:guide`, rootId, name: `${id} guide`, description: 'Use private guide', source: 'expert', rootName: `${id} private skills`,
       modelAvailable: true, userAvailable: false, dirPath: `${path}/guide`, relativePath: 'guide', linked: false }] }
}

describe('expert skill directory references', () => {
  it('adds scoped directories, saves skill selection, and removes only their references and choices', async () => {
    getSkills.mockImplementation(async input => {
      const [source] = (input as { expertSources: Array<{ id: string; directories: ReturnType<typeof directoryReference>[] }> }).expertSources
      return source.directories.length ? privateSkillCatalog(source.id, source.directories[0].path) : { roots: [], skills: [] }
    })
    chooseSkillDirectories.mockResolvedValue({ status: 'ok', value: [directoryReference('D:/private/skills')] })
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Add skill directory' }))
    await screen.findByText('reader private skills')
    expect(server.experts?.[0]).toMatchObject({ id: 'reader', skillDirectories: [directoryReference('D:/private/skills')] })
    expect(server.experts?.[0].capabilities.skills.entries).toEqual([])
    expect(getSkills).toHaveBeenLastCalledWith({ expertSources: [{ id: fixtureKey('reader'), directories: [directoryReference('D:/private/skills')] }] })
    await user.click(screen.getByRole('button', { name: 'Select reader guide' }))
    await waitFor(() => expect(server.experts?.[0].capabilities.skills.entries).toEqual([{ id: 'reader-private:guide', model: true, shortcut: false }]))
    await user.click(screen.getByRole('button', { name: 'Remove D:/private/skills' }))
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ skillDirectories: [], capabilities: { skills: { entries: [] } } }))
    expect(server.experts?.[1]).toEqual(entry('writer'))
    await waitFor(() => expect(screen.queryByText('reader private skills')).not.toBeInTheDocument())
  })

  it('does not save when the directory picker is cancelled or returns only existing references', async () => {
    server.experts![0].skillDirectories = [directoryReference('D:/private/skills')]
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Add skill directory' }))
    chooseSkillDirectories.mockResolvedValue({ status: 'ok', value: [directoryReference('D:/private/skills')] })
    await user.click(screen.getByRole('button', { name: 'Add skill directory' }))
    expect(saveExpert).not.toHaveBeenCalled()
  })

  it('retains later edits to the same expert while its directory picker is pending', async () => {
    let release!: (value: { status: 'ok'; value: ReturnType<typeof directoryReference>[] }) => void
    chooseSkillDirectories.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Add skill directory' }))
    await user.click(screen.getByRole('checkbox', { name: 'Memory' }))
    expect(nameInput()).toHaveValue('reader')
    await act(async () => release({ status: 'ok', value: [directoryReference('D:/reader/skills')] }))
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ id: 'reader', skillDirectories: [directoryReference('D:/reader/skills')], capabilities: { memory: true } }))
    expect(server.experts?.[1]).toEqual(entry('writer'))
    expect(nameInput()).toHaveValue('reader')
    expect(getSkills).toHaveBeenLastCalledWith({ expertSources: [{ id: fixtureKey('reader'), directories: [directoryReference('D:/reader/skills')] }] })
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
    let release!: (value: { status: 'ok'; value: ReturnType<typeof directoryReference>[] }) => void
    chooseSkillDirectories.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Add skill directory' }))
    await user.click(screen.getByRole('button', { name: 'expert.delete' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.delete' }))
    await waitFor(() => expect(server.experts?.map(item => item.id)).toEqual(['writer']))
    await act(async () => release({ status: 'ok', value: [directoryReference('D:/deleted/skills')] }))
    expect(server.experts).toEqual([entry('writer')])
    expect(saveExpert).not.toHaveBeenCalled()
    expect(nameInput()).toHaveValue('writer')
  })
})

function privateToolCatalog(id: string, path: string): ToolSnapshot {
  id = ['reader', 'writer'].find(name => fixtureKey(name) === id) ?? id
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
      const [source] = (input as { expertSources: Array<{ id: string; directories: ReturnType<typeof directoryReference>[] }> }).expertSources
      return source.directories.length ? privateToolCatalog(source.id, source.directories[0].path) : { roots: [], tools: [] }
    })
    chooseToolDirectories.mockResolvedValue({ status: 'ok', value: [directoryReference('D:/private/tools')] })
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Add tool directory' }))
    await screen.findByText('reader private tools')
    expect(server.experts?.[0]).toMatchObject({ toolDirectories: [directoryReference('D:/private/tools')], capabilities: { customTools: { entries: [] } } })
    expect(getTools).toHaveBeenLastCalledWith({ expertSources: [{ id: fixtureKey('reader'), directories: [directoryReference('D:/private/tools')] }] })
    await user.click(screen.getByRole('button', { name: 'Select reader_probe' }))
    await waitFor(() => expect(server.experts?.[0].capabilities.customTools.entries).toEqual(['reader-private-tools:probe']))
    await user.click(screen.getByRole('button', { name: 'Remove tool D:/private/tools' }))
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ toolDirectories: [], capabilities: { customTools: { entries: [] } } }))
    expect(server.experts?.[1]).toEqual(entry('writer'))
    await waitFor(() => expect(screen.queryByText('reader private tools')).not.toBeInTheDocument())
  })

  it('does not save cancelled or duplicate tool directory references', async () => {
    server.experts![0].toolDirectories = [directoryReference('D:/private/tools')]
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Add tool directory' }))
    chooseToolDirectories.mockResolvedValue({ status: 'ok', value: [directoryReference('D:/private/tools')] })
    await user.click(screen.getByRole('button', { name: 'Add tool directory' }))
    expect(saveExpert).not.toHaveBeenCalled()
  })

  it('retains later edits to the same expert while its tool picker is pending', async () => {
    let release!: (value: { status: 'ok'; value: ReturnType<typeof directoryReference>[] }) => void
    chooseToolDirectories.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Add tool directory' }))
    await user.click(screen.getByRole('checkbox', { name: 'Memory' }))
    await act(async () => release({ status: 'ok', value: [directoryReference('D:/reader/tools')] }))
    await waitFor(() => expect(server.experts?.[0]).toMatchObject({ id: 'reader', toolDirectories: [directoryReference('D:/reader/tools')], capabilities: { memory: true } }))
    expect(server.experts?.[1]).toEqual(entry('writer'))
    expect(nameInput()).toHaveValue('reader')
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
    let release!: (value: { status: 'ok'; value: ReturnType<typeof directoryReference>[] }) => void
    chooseToolDirectories.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Add tool directory' }))
    await user.click(screen.getByRole('button', { name: 'expert.delete' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.delete' }))
    await waitFor(() => expect(server.experts?.map(item => item.id)).toEqual(['writer']))
    await act(async () => release({ status: 'ok', value: [directoryReference('D:/deleted/tools')] }))
    expect(server.experts).toEqual([entry('writer')])
    expect(saveExpert).not.toHaveBeenCalled()
  })
})
