import { beforeEach, expect, it, vi } from 'vitest'
import { emptyExpertCapabilities, type Expert } from '@shared/expert'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
const save = vi.hoisted(() => vi.fn())
const remove = vi.hoisted(() => vi.fn())
const move = vi.hoisted(() => vi.fn())
const importPackages = vi.hoisted(() => vi.fn())
const choose = vi.hoisted(() => vi.fn())
const snapshot = vi.hoisted(() => vi.fn())
const setResourceIcon = vi.hoisted(() => vi.fn())
const stopMcp = vi.hoisted(() => vi.fn(async () => {}))
const readSettings = vi.hoisted(() => vi.fn())
const updateDirectory = vi.hoisted(() => vi.fn(async () => {}))
const findExpert = vi.hoisted(() => vi.fn())
const scanSkills = vi.hoisted(() => vi.fn())
const scanTools = vi.hoisted(() => vi.fn())
const reconcile = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('./agent/agentIpcHandlers', () => ({ reconcileExpertSessions: reconcile }))
vi.mock('./mcpRuntimeService', () => ({ stopExpertMcp: stopMcp, getExpertMcpStatus: vi.fn() }))
vi.mock('./panels/panelRegistry', () => ({ panelPages: { setResourceIcon } }))
vi.mock('./ipcSecurity', () => ({ handleMainIpc: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler) }))
vi.mock('./config/appConfig', () => ({ getAppConfigSnapshot: snapshot }))
vi.mock('./expertPackages', () => ({ saveExpertPackage: save, deleteExpertPackage: remove, moveExpertPackage: move, importExpertPackages: importPackages,
  readExpertSettings: readSettings, updateExternalExpertDirectory: updateDirectory, findExpertPackage: findExpert }))
vi.mock('./modalDialog', () => ({ showModalOpenDialog: choose, dialogParentFromEvent: () => undefined }))
vi.mock('./expertPackageFiles', () => ({}))
vi.mock('./skillsStore', () => ({ listExpertSkillSource: scanSkills }))
vi.mock('./toolsStore', () => ({ listExpertToolSource: scanTools }))

beforeEach(() => {
  handlers.clear(); save.mockReset(); snapshot.mockReset(); choose.mockReset(); setResourceIcon.mockReset(); reconcile.mockClear()
  remove.mockReset().mockResolvedValue(undefined); move.mockReset().mockResolvedValue(undefined); importPackages.mockReset().mockResolvedValue(undefined)
  stopMcp.mockClear(); readSettings.mockReset(); updateDirectory.mockReset().mockResolvedValue(undefined)
  findExpert.mockReset(); scanSkills.mockReset(); scanTools.mockReset()
})

it('passes a failed tools root through the resource IPC while keeping independently available skills', async () => {
  const source = { id: 'owned', name: 'tools', path: '/experts/reader/tools', entries: [] }
  findExpert.mockResolvedValue({ key: 'aaaaaaaaaaaa', packageSkillSource: { ...source, path: '/experts/reader/skills' }, packageToolSource: source })
  const skills = { roots: [], skills: [{ id: 'guide', name: 'Guide', dirPath: '/experts/reader/skills/guide' }] }
  scanSkills.mockResolvedValue(skills)
  scanTools.mockResolvedValue({ tools: [], roots: [{ ...source, error: { code: 'not_directory', path: source.path, detail: 'A file occupies the tools directory.' } }] })
  const { registerExpertIpc } = await import('./expertIpc')
  registerExpertIpc()
  await expect(handlers.get('experts:resources')!({}, 'reader')).resolves.toEqual({ skills, tools: [],
    loadErrors: [{ path: source.path, message: 'not directory: A file occupies the tools directory.' }] })
  expect(scanTools).toHaveBeenCalledExactlyOnceWith('aaaaaaaaaaaa', source, true)
})

it('stops services for all registrations removed with an external expert directory', async () => {
  readSettings.mockResolvedValue({ packages: [{ sourceId: 'library', key: 'aaaaaaaaaaaa' }, { sourceId: 'other', key: 'bbbbbbbbbbbb' }] })
  const { registerExpertIpc } = await import('./expertIpc')
  registerExpertIpc()
  await handlers.get('experts:updateDirectory')!({}, 'library', { remove: true })
  expect(updateDirectory).toHaveBeenCalledExactlyOnceWith('library', { remove: true })
  expect(stopMcp).toHaveBeenCalledExactlyOnceWith('aaaaaaaaaaaa')
  expect(reconcile).toHaveBeenCalledOnce()
})

it('acknowledges an Expert commit without depending on a subsequent full configuration read', async () => {
  const committed: Expert = { id: 'reader', name: 'Reader', description: 'Read', enabled: false,
    directory: '/experts/reader', capabilities: emptyExpertCapabilities() }
  save.mockResolvedValue(committed)
  snapshot.mockRejectedValue(new Error('Unrelated config read failed'))
  const { registerExpertIpc } = await import('./expertIpc')
  registerExpertIpc()
  const source = { id: 'user', path: '/experts' }
  await expect(handlers.get('experts:save')!({}, committed, null, source)).resolves.toEqual(committed)
  expect(save).toHaveBeenCalledExactlyOnceWith(committed, null, source)
  expect(reconcile).toHaveBeenCalledOnce()
  expect(setResourceIcon).toHaveBeenCalledExactlyOnceWith('experts', committed)
  expect(snapshot).not.toHaveBeenCalled()
})

it.each(['delete', 'move', 'import'] as const)('acknowledges a committed Expert %s even when an unrelated configuration cannot be read', async action => {
  snapshot.mockRejectedValue(new Error('Unrelated config read failed'))
  choose.mockResolvedValue({ canceled: false, filePaths: ['/incoming'] })
  const { registerExpertIpc } = await import('./expertIpc')
  registerExpertIpc()
  const source = { id: 'library', path: '/library' }
  await expect(handlers.get(`experts:${action}`)!({}, action === 'import' ? source : 'reader', action === 'delete' ? {} : 1))
    .resolves.toBe(action === 'import' ? true : undefined)
  if (action === 'import') expect(importPackages).toHaveBeenCalledExactlyOnceWith(['/incoming'], source)
  if (action === 'delete') expect(reconcile).toHaveBeenCalledOnce()
  expect(snapshot).not.toHaveBeenCalled()
})

it('does not import an Expert when the file selection is canceled', async () => {
  choose.mockResolvedValue({ canceled: true, filePaths: [] })
  const { registerExpertIpc } = await import('./expertIpc')
  registerExpertIpc()
  await expect(handlers.get('experts:import')!({}, { id: 'user', path: '/experts' })).resolves.toBe(false)
  expect(importPackages).not.toHaveBeenCalled()
})

it('does not reconcile expert sessions when the save transaction fails', async () => {
  save.mockRejectedValueOnce(new Error('Concurrent edit'))
  const { registerExpertIpc } = await import('./expertIpc')
  registerExpertIpc()
  await expect(handlers.get('experts:save')!({}, {}, {})).rejects.toThrow('Concurrent edit')
  expect(reconcile).not.toHaveBeenCalled()
})

it('reconciles retained membership even if a deleted expert MCP service cannot stop', async () => {
  stopMcp.mockRejectedValueOnce(new Error('Service did not stop'))
  const { registerExpertIpc } = await import('./expertIpc')
  registerExpertIpc()
  await expect(handlers.get('experts:delete')!({}, 'reader', { key: 'aaaaaaaaaaaa' })).rejects.toThrow('Service did not stop')
  expect(reconcile).toHaveBeenCalledOnce()
})
