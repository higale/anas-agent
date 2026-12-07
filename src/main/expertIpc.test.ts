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
vi.mock('./panels/panelRegistry', () => ({ panelPages: { setResourceIcon } }))
vi.mock('./ipcSecurity', () => ({ handleMainIpc: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler) }))
vi.mock('./config/appConfig', () => ({ getAppConfigSnapshot: snapshot }))
vi.mock('./expertPackages', () => ({ saveExpertPackage: save, deleteExpertPackage: remove, moveExpertPackage: move, importExpertPackages: importPackages }))
vi.mock('./modalDialog', () => ({ showModalOpenDialog: choose, dialogParentFromEvent: () => undefined }))
vi.mock('./expertPackageFiles', () => ({}))
vi.mock('./skillsStore', () => ({}))
vi.mock('./toolsStore', () => ({}))

beforeEach(() => {
  handlers.clear(); save.mockReset(); snapshot.mockReset(); choose.mockReset(); setResourceIcon.mockReset()
  remove.mockReset().mockResolvedValue(undefined); move.mockReset().mockResolvedValue(undefined); importPackages.mockReset().mockResolvedValue(undefined)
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
  expect(snapshot).not.toHaveBeenCalled()
})

it('does not import an Expert when the file selection is canceled', async () => {
  choose.mockResolvedValue({ canceled: true, filePaths: [] })
  const { registerExpertIpc } = await import('./expertIpc')
  registerExpertIpc()
  await expect(handlers.get('experts:import')!({}, { id: 'user', path: '/experts' })).resolves.toBe(false)
  expect(importPackages).not.toHaveBeenCalled()
})
