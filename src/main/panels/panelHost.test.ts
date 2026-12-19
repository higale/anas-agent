import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppSettings, LanguageResourcesSnapshot, Project } from '@shared/types'
import type { PanelState } from '@shared/panels'
import type { PanelDefinition } from './panelPages'

const mocks = vi.hoisted(() => ({
  settings: vi.fn(), snapshot: vi.fn(), setResourceIcons: vi.fn(), languages: vi.fn(), configure: vi.fn(), setPreferences: vi.fn(), open: vi.fn(),
  project: vi.fn(), list: vi.fn(), fromShell: vi.fn(), updateContent: vi.fn(), updateProject: vi.fn(),
  setLanguages: vi.fn(), handlers: new Map<string, (...args: unknown[]) => unknown>()
}))
vi.mock('electron', () => ({ app: { isPackaged: true }, BrowserWindow: {}, nativeTheme: { on: vi.fn(), shouldUseDarkColors: true },
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) } }))
vi.mock('../agent/agentIpcHandlers', () => ({ validatePanelContext: vi.fn() }))
vi.mock('../applicationDataLifecycle', () => ({ runApplicationDataOperation: (action: () => unknown) => action() }))
vi.mock('../config/appConfig', () => ({ getAppSettings: mocks.settings, getAppResourceAppearance: mocks.snapshot, onAppConfigChanged: vi.fn(), updateSettings: vi.fn() }))
vi.mock('../languageStore', () => ({ getLanguageResources: mocks.languages, resolveConfiguredLanguage: async (code: string) => ({ code }) }))
vi.mock('../projectStore', () => ({ getProject: mocks.project }))
vi.mock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))
vi.mock('../ipcSecurity', () => ({ handleMainIpc: vi.fn() }))
vi.mock('./panelRegistry', () => ({ panelLabel: () => 'Files', setPanelLanguages: mocks.setLanguages,
  panelPages: { open: mocks.open, fromShell: mocks.fromShell, configure: mocks.configure, setResourceIcons: mocks.setResourceIcons, setPreferences: mocks.setPreferences, list: mocks.list, updateContent: mocks.updateContent, updateProject: mocks.updateProject } }))

function pending<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
const settings = { language: 'en', fontSize: 14, diffViewMode: 'inline', diffFoldUnchanged: true, diffWordWrap: false, showMemoryActivityInTitlebar: true, runningProcessDisplay: 'expanded', showModelRounds: true } as AppSettings
const resources = { resources: {}, languages: [], langDir: '/languages' } as LanguageResourcesSnapshot
beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks(); mocks.handlers.clear()
  mocks.settings.mockResolvedValue({ ...settings, projectDefaultDirectory: '/isolated/default' })
  mocks.languages.mockResolvedValue(resources)
  mocks.project.mockImplementation(async (id: string) => ({ id, name: id, sourceFolders: [] }))
  mocks.list.mockReturnValue([])
})

it('rejects a model input whose receiving response disappeared while preparing the window', async () => {
  const { openBuiltinPanel } = await import('./panelHost')
  const { validatePanelContext } = await import('../agent/agentIpcHandlers')
  const loading = pending<LanguageResourcesSnapshot>()
  mocks.languages.mockReturnValueOnce(loading.promise)
  mocks.open.mockImplementationOnce((definition: PanelDefinition) => definition.validate?.())
  const opening = openBuiltinPanel({ kind: 'modelInput', projectId: 'project', threadId: 'thread', runId: 'run', callId: 'tool' })
  await vi.waitFor(() => expect(mocks.languages).toHaveBeenCalled())
  vi.mocked(validatePanelContext).mockImplementationOnce(() => { throw new Error('PANEL_TARGET_UNAVAILABLE') })
  loading.resolve(resources)
  try { await expect(opening).rejects.toThrow('PANEL_TARGET_UNAVAILABLE') }
  finally { vi.mocked(validatePanelContext).mockReset() }
})

it('opens model input in its own window for the main page and subagent windows in the same run', async () => {
  const { openBuiltinPanel, registerPanelIpc } = await import('./panelHost')
  const content = { kind: 'modelInput', projectId: 'project', threadId: 'thread', runId: 'run', callId: 'tool' }
  await openBuiltinPanel(content)
  expect(mocks.open).toHaveBeenCalledWith(expect.objectContaining({ location: 'window', locations: ['window'], content }))
  expect(mocks.open.mock.calls[0][0].name('zh-CN')).toBe('model input')
  registerPanelIpc()
  mocks.fromShell.mockReturnValue({ view: { content: { ...content, kind: 'subagent', subagentId: 'child' } } })
  const open = mocks.handlers.get('panel-window:open')!
  await open({}, { ...content, subagentId: 'child' })
  expect(mocks.open).toHaveBeenCalledTimes(2)
  expect(() => open({}, { ...content, runId: 'unrelated' })).toThrow('own context')
  expect(() => open({}, { ...content, modelInput: 'body' })).toThrow()
})

describe('file panel follows the active workspace', () => {
  it('prepares current resource icons when opening a subagent panel and refreshes later choices', async () => {
    const snapshot = { settings, subagents: [{ key: 'agent', iconChoice: { type: 'icon', name: 'brain' } }], experts: [] } as unknown as import('@shared/types').AppConfigSnapshot
    mocks.snapshot.mockResolvedValue(snapshot)
    const { openBuiltinPanel, refreshPanelAppearance } = await import('./panelHost')
    await openBuiltinPanel({ kind: 'subagent', projectId: 'project', threadId: 'thread', runId: 'run', subagentId: 'child', name: 'Child' })
    expect(mocks.setResourceIcons).toHaveBeenLastCalledWith({ subagents: { agent: { type: 'icon', name: 'brain' } }, experts: {} })
    await refreshPanelAppearance({ ...snapshot, subagents: [] })
    expect(mocks.setResourceIcons).toHaveBeenLastCalledWith({ subagents: {}, experts: {} })
  })
  it('updates the existing page in order without opening or focusing it, and clears the old run', async () => {
    const { followFilesPanel } = await import('./panelHost')
    let view: PanelState = { viewId: 'files', content: { kind: 'files', projectId: 'one', threadId: 'thread-one', runId: 'run-one' },
      name: 'Files · one', location: 'window', locations: ['window', 'sidebar'] }
    mocks.list.mockImplementation(() => [view])
    mocks.updateContent.mockImplementation((viewId, content, presentation: Pick<PanelDefinition, 'name' | 'project'>) => {
      view = { ...view, viewId, content, name: presentation.name('en', presentation.project) }
    })
    const slow = pending<Project>()
    mocks.project.mockReturnValueOnce(slow.promise)
    const first = followFilesPanel({ projectId: 'two', threadId: 'thread-two' })
    await vi.waitFor(() => expect(mocks.project).toHaveBeenCalledWith('two'))
    const second = followFilesPanel({ projectId: 'three' })
    expect(mocks.project).not.toHaveBeenCalledWith('three')
    slow.resolve({ id: 'two', name: 'Two', sourceFolders: [] } as unknown as Project)
    await Promise.all([first, second])
    expect(view).toMatchObject({ viewId: 'files', location: 'window', name: 'Files · three', content: { projectId: 'three' } })
    expect(view.content).not.toHaveProperty('runId')
    expect(view.content).not.toHaveProperty('threadId')
    expect(mocks.open).not.toHaveBeenCalled()
    mocks.updateContent.mockClear()
    await followFilesPanel({ projectId: 'three' })
    expect(mocks.updateContent).not.toHaveBeenCalled()
  })
  it('does not create a closed panel, including closing during a project read', async () => {
    const { followFilesPanel } = await import('./panelHost')
    await followFilesPanel({ projectId: 'two' })
    expect(mocks.project).not.toHaveBeenCalled()
    mocks.list.mockReturnValue([{ viewId: 'files', content: { kind: 'files', projectId: 'one' } }])
    const slow = pending<Project>()
    mocks.project.mockReturnValueOnce(slow.promise)
    const following = followFilesPanel({ projectId: 'two' })
    await vi.waitFor(() => expect(mocks.project).toHaveBeenCalled())
    mocks.list.mockReturnValue([])
    slow.resolve({ id: 'two', name: 'Two', sourceFolders: [] } as unknown as Project)
    await following
    expect(mocks.updateContent).not.toHaveBeenCalled()
    expect(mocks.open).not.toHaveBeenCalled()
  })
})

describe('panel appearance preparation', () => {
  it('refreshes effective folders of open panels after the global default changes without filling definitions', async () => {
    const project = { id: 'project', name: 'Project', sourceFolders: [] } as unknown as Project
    mocks.project.mockResolvedValue(project)
    mocks.list.mockReturnValue([{ content: { kind: 'files', projectId: project.id } }])
    const { refreshPanelAppearance } = await import('./panelHost')
    for (const directory of ['/isolated/first', '/isolated/second']) {
      await refreshPanelAppearance({ settings: { ...settings, projectDefaultDirectory: directory } })
      expect(mocks.updateProject).toHaveBeenLastCalledWith({ ...project, sourceFolders: [directory] })
    }
    expect(project.sourceFolders).toEqual([])
  })
  it('publishes preferences even if loading language resources fails', async () => {
    const { refreshPanelAppearance } = await import('./panelHost')
    mocks.languages.mockRejectedValueOnce(new Error('language pack is read-only'))
    await expect(refreshPanelAppearance({ settings: { ...settings, showMemoryActivityInTitlebar: false } })).rejects.toThrow('read-only')
    expect(mocks.setPreferences).toHaveBeenCalledWith(expect.objectContaining({ showMemoryActivityInTitlebar: false }))
  })
  it.each(['settings', 'languages'] as const)('opens with current preferences when %s preparation is superseded', async phase => {
    const read = pending<AppSettings>(), languages = pending<LanguageResourcesSnapshot>()
    if (phase === 'settings') mocks.settings.mockReturnValueOnce(read.promise)
    else mocks.languages.mockReturnValueOnce(languages.promise)
    mocks.open.mockResolvedValue(undefined)
    const { openBuiltinPanel, refreshPanelAppearance, registerPanelIpc } = await import('./panelHost')
    registerPanelIpc()
    const opening = openBuiltinPanel({ kind: 'files', projectId: 'project' })
    await vi.waitFor(() => expect(phase === 'settings' ? mocks.settings : mocks.languages).toHaveBeenCalledTimes(1))
    const latest = { ...settings, language: 'zh-CN', fontSize: 18, diffWordWrap: true, showMemoryActivityInTitlebar: false }
    await refreshPanelAppearance({ settings: latest })
    read.resolve(settings); languages.resolve({ ...resources, langDir: '/stale-languages' })
    await opening
    expect(mocks.configure).toHaveBeenLastCalledWith({ language: 'zh-CN', theme: 'dark', fontSize: 18 })
    expect(mocks.setPreferences).toHaveBeenLastCalledWith({ diffViewMode: 'inline', diffFoldUnchanged: true, diffWordWrap: true, showMemoryActivityInTitlebar: false, runningProcessDisplay: 'expanded', showModelRounds: true })
    expect(mocks.setLanguages).toHaveBeenLastCalledWith(resources)
  })
})
