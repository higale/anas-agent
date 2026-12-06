import { fixtureKey } from '../../../../test/resourceFixtures'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultCapabilities } from '@shared/agentCapabilities'
import type { Project, ProjectCreateRequest } from '@shared/types'
import type { ResourceDirectory } from '@shared/resourceIdentity'
import type { ProjectOperationResult } from '@shared/projectOperation'
import type { ProjectDirectoryControls } from './ProjectResourceGroup'
import { notice } from '../notice'
import { ProjectDialog } from './ProjectDialog'

const translate = vi.hoisted(() => (key: string) => key)
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate }) }))
vi.mock('../notice', () => ({ notice: { error: vi.fn() } }))
vi.mock('./ProjectAppearancePicker', () => ({ ProjectAppearancePicker: () => null }))
vi.mock('./ProjectPromptPreviews', () => ({ ProjectPromptPreviews: () => null }))
vi.mock('../model/ModelPicker', () => ({ ModelPicker: () => null }))
vi.mock('../model/ModelParameterPresetPicker', () => ({ ModelParameterPresetPicker: () => null }))
vi.mock('../chat/ComposerAccessPicker', () => ({ ComposerAccessPicker: () => null }))
vi.mock('../CapabilityEditor', () => ({ CapabilityEditor: ({ projectSkills, projectTools }: {
  projectSkills: ProjectDirectoryControls; projectTools: ProjectDirectoryControls
}) => <>{([['skill', projectSkills], ['tool', projectTools]] as const).map(([kind, controls]) =>
  <button key={kind} type="button" disabled={controls.disabled} onClick={controls.onAddDirectories}>Add {kind} directory</button>)}</> }))

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function project(id: string): Project {
  return { id, name: id, sourceFolders: [`/${id}/source`], skillDirectories: [], toolDirectories: [], prompt: '', codingMode: false,
    capabilities: structuredClone(defaultCapabilities), pinned: false, collapsed: false, createdAt: '', updatedAt: '' }
}
const first = project('first'), second = project('second')
const directory = (id: string): ResourceDirectory => ({ id: fixtureKey(id), name: id, path: `/${id}/library` })
const chooseSkillDirectories = vi.fn<() => Promise<ProjectOperationResult<ResourceDirectory[]>>>()
const chooseToolDirectories = vi.fn<() => Promise<ProjectOperationResult<ResourceDirectory[]>>>()
const chooseSourceFolders = vi.fn<() => Promise<ProjectOperationResult<string[]>>>()
const fromDroppedFiles = vi.fn<() => Promise<ProjectOperationResult<string[]>>>()
beforeEach(() => {
  chooseSkillDirectories.mockReset(); chooseToolDirectories.mockReset(); chooseSourceFolders.mockReset(); fromDroppedFiles.mockReset()
  vi.stubGlobal('gale', {
    projects: { getDefaultDirectory: vi.fn(async () => '/projects'), chooseSkillDirectories, chooseToolDirectories, chooseSourceFolders, fromDroppedFiles },
    skills: { get: vi.fn(async () => ({ roots: [], skills: [] })) }, tools: { get: vi.fn(async () => ({ roots: [], tools: [] })) },
    mcp: { onStatus: vi.fn(() => () => {}), status: vi.fn(async () => null) }, app: { getRuntimeTools: vi.fn(async () => ({ tools: [] })) }
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  delete document.documentElement.dataset.platform
})

describe('new project folder name suggestions', () => {
  it.each([
    { platform: 'win32', method: 'choose', folder: 'D:\\Work\\目录名称\\', expected: '目录名称' },
    { platform: 'darwin', method: 'drop', folder: '/work/目录名称/', expected: '目录名称' },
    { platform: 'win32', method: 'choose', folder: 'D:\\', expected: 'project.untitled_name_prefix1' },
    { platform: 'darwin', method: 'drop', folder: '/', expected: 'project.untitled_name_prefix1' },
    ...['darwin', 'linux'].flatMap(platform => [
      { platform, method: 'choose', folder: '/work/client\\alpha', expected: 'client\\alpha' },
      { platform, method: 'drop', folder: '/work/repository\\', expected: 'repository\\' }
    ])
  ])('suggests $expected for $folder through $method on $platform', async ({ platform, method, folder, expected }) => {
    document.documentElement.dataset.platform = platform
    ;(method === 'choose' ? chooseSourceFolders : fromDroppedFiles).mockResolvedValueOnce({ status: 'ok', value: [folder] })
    const props = { onClose: vi.fn(), onSave: vi.fn(async (_request: ProjectCreateRequest) => first) }
    const view = render(<ProjectDialog {...props} open />)
    const name = screen.getByRole('textbox', { name: 'project.name' })
    expect(name).toHaveAttribute('placeholder', 'project.untitled_name_prefix1')
    if (method === 'choose') await userEvent.click(screen.getByRole('button', { name: 'project.add_folders' }))
    else fireEvent.drop(view.baseElement.querySelector('.project-folders')!, { dataTransfer: { types: ['Files'], files: [new File(['x'], 'source.txt')] } })
    await waitFor(() => expect(name).toHaveAttribute('placeholder', expected))
    expect(name).toHaveValue('')
    await userEvent.click(screen.getByRole('button', { name: 'project.create' }))
    expect(props.onSave).toHaveBeenCalledWith(expect.objectContaining({ name: '', sourceFolders: [folder] }))
  })

  it('follows the primary folder without replacing an entered name', async () => {
    chooseSourceFolders.mockResolvedValueOnce({ status: 'ok', value: ['/work/first-folder', '/work/second-folder'] })
    const props = { onClose: vi.fn(), onSave: vi.fn(async (_request: ProjectCreateRequest) => first) }
    render(<ProjectDialog {...props} open />)
    const name = screen.getByRole('textbox', { name: 'project.name' })
    await userEvent.type(name, 'My name')
    await userEvent.click(screen.getByRole('button', { name: 'project.add_folders' }))
    expect(name).toHaveAttribute('placeholder', 'first-folder')
    await userEvent.click(screen.getByRole('button', { name: 'project.set_primary_folder' }))
    expect(name).toHaveAttribute('placeholder', 'second-folder')
    expect(name).toHaveValue('My name')
    await userEvent.click(screen.getByRole('button', { name: 'project.create' }))
    expect(props.onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'My name', sourceFolders: ['/work/second-folder', '/work/first-folder'] }))
  })
})

describe('project editor asynchronous session isolation', () => {
  it.each((['skill', 'tool'] as const).flatMap(kind => [first, second].map(reopened => ({ kind, reopened }))))(
    'ignores a late $kind directory result after cancel and reopening $reopened.id', async ({ kind, reopened }) => {
    const pending = deferred<ProjectOperationResult<ResourceDirectory[]>>()
    const choose = kind === 'skill' ? chooseSkillDirectories : chooseToolDirectories
    choose.mockReturnValueOnce(pending.promise)
    const props = { onClose: vi.fn(), onSave: vi.fn(async (_request: ProjectCreateRequest) => second) }
    const view = render(<ProjectDialog {...props} open project={first} />)
    await userEvent.click(screen.getByRole('button', { name: `Add ${kind} directory` }))
    await userEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    view.rerender(<ProjectDialog {...props} open={false} project={first} />)
    view.rerender(<ProjectDialog {...props} open project={reopened} />)
    await act(async () => pending.resolve({ status: 'ok', value: [directory('first')] }))
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    expect(props.onSave).toHaveBeenCalledWith(expect.objectContaining({ name: reopened.name, skillDirectories: [], toolDirectories: [] }))
  })

  it.each(['skill', 'tool'] as const)('resets %s choosing state for a new session without letting the old finally unlock the new chooser', async kind => {
    const old = deferred<ProjectOperationResult<ResourceDirectory[]>>(), current = deferred<ProjectOperationResult<ResourceDirectory[]>>()
    const choose = kind === 'skill' ? chooseSkillDirectories : chooseToolDirectories
    choose.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    const props = { onClose: vi.fn(), onSave: vi.fn(async (_request: ProjectCreateRequest) => second) }
    const view = render(<ProjectDialog {...props} open project={first} />)
    await userEvent.click(screen.getByRole('button', { name: `Add ${kind} directory` }))
    view.rerender(<ProjectDialog {...props} open project={second} />)
    const button = screen.getByRole('button', { name: `Add ${kind} directory` })
    expect(button).toBeEnabled()
    await userEvent.click(button)
    await act(async () => old.reject(new Error('Old chooser failed')))
    expect(button).toBeDisabled()
    expect(notice.error).not.toHaveBeenCalled()
    await act(async () => current.resolve({ status: 'ok', value: [directory('second')] }))
    expect(button).toBeEnabled()
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    expect(props.onSave).toHaveBeenCalledWith(expect.objectContaining({ [kind === 'skill' ? 'skillDirectories' : 'toolDirectories']: [directory('second')] }))
  })

  it.each((['choose', 'drop'] as const).flatMap(method => (['success', 'failure'] as const).map(result => ({ method, result }))))(
    'ignores late source-folder $method $result after switching project', async ({ method, result }) => {
      const pending = deferred<ProjectOperationResult<string[]>>()
      ;(method === 'choose' ? chooseSourceFolders : fromDroppedFiles).mockReturnValueOnce(pending.promise)
      const props = { onClose: vi.fn(), onSave: vi.fn(async (_request: ProjectCreateRequest) => second) }
      const view = render(<ProjectDialog {...props} open project={first} />)
      if (method === 'choose') await userEvent.click(screen.getByRole('button', { name: 'project.add_folders' }))
      else fireEvent.drop(view.baseElement.querySelector('.project-folders')!, { dataTransfer: { types: ['Files'], files: [new File(['x'], 'source.txt')] } })
      await waitFor(() => expect(method === 'choose' ? chooseSourceFolders : fromDroppedFiles).toHaveBeenCalledOnce())
      view.rerender(<ProjectDialog {...props} open project={second} />)
      await act(async () => result === 'success' ? pending.resolve({ status: 'ok', value: ['/first/late'] }) : pending.reject(new Error('Old source failed')))
      expect(notice.error).not.toHaveBeenCalled()
      await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
      expect(props.onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'second', sourceFolders: ['/second/source'] }))
    })

  it.each(['success', 'failure'] as const)('does not close or unlock a new pending save when an old save returns %s', async result => {
    const old = deferred<Project>(), current = deferred<Project>()
    const props = { onClose: vi.fn(), onSave: vi.fn<(_request: ProjectCreateRequest) => Promise<Project>>().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise) }
    const view = render(<ProjectDialog {...props} open project={first} />)
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    view.rerender(<ProjectDialog {...props} open project={second} />)
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    await act(async () => result === 'success' ? old.resolve(first) : old.reject(new Error('Old save failed')))
    expect(props.onClose).not.toHaveBeenCalled()
    expect(notice.error).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'common.save' })).toBeDisabled()
    await act(async () => current.resolve(second))
    expect(props.onClose).toHaveBeenCalledOnce()
  })
})
