import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaultCapabilities, resolveSkillSelection, serializeRunConfiguration, parseRunConfiguration } from '@shared/agentCapabilities'
import { emptyExpertCapabilities, type Expert } from '@shared/expert'
import { customToolDefaults, serializeCustomTool } from '@shared/customTools'
import { resolveToolSelection } from '@shared/toolPackages'
import { dataCleanupDisposition } from './unknownDataCleanup'
import { expertSaveConflict } from '@shared/expertPackages'

vi.mock('electron', () => ({ shell: { trashItem: vi.fn() } }))
vi.mock('./projectStore', () => ({ getProject: vi.fn() }))
let root: string
let packages: typeof import('./expertPackages')
let files: typeof import('./expertPackageFiles')
let tools: typeof import('./toolsStore')
let skills: typeof import('./skillsStore')
const definition = (id: string): Expert => ({ id, name: id, description: 'Private resources', enabled: true, capabilities: structuredClone(defaultCapabilities) })

it.each(['root', 'ancestor'])('rejects Expert creation and import after the external %s is redirected, without leaving a transaction', async kind => {
  const parent = join(root, 'library-parent'), library = join(parent, 'library')
  const replacement = join(root, 'replacement'), destination = join(replacement, 'library')
  await mkdir(library, { recursive: true }); await mkdir(destination, { recursive: true })
  await packages.addExternalExpertDirectory(library)
  const source = (await packages.listExpertRoots()).find(item => item.path === library)!
  const before = await readFile(join(root, 'config/experts.json'), 'utf8')
  const redirected = kind === 'root' ? library : parent
  await rename(redirected, `${redirected}-original`)
  await symlink(kind === 'root' ? destination : replacement, redirected, process.platform === 'win32' ? 'junction' : 'dir')
  expect((await packages.listExpertRoots()).find(item => item.id === source.id)?.available).toBe(false)
  await packages.writeExpertDefinition(join(root, 'incoming'), definition('imported'))
  await expect(packages.nextExpertPackageName(source.id)).rejects.toThrow('unavailable')
  await expect(packages.saveExpertPackage(definition('new-expert'), null, source.id)).rejects.toThrow('unavailable')
  await expect(packages.importExpertPackages([join(root, 'incoming')], source.id)).rejects.toThrow('unavailable')
  expect(await readdir(destination)).toEqual([])
  expect(await readdir(join(root, 'experts'))).toEqual([])
  expect(await readFile(join(root, 'config/experts.json'), 'utf8')).toBe(before)
  await expect(packages.readExpertPackages(root)).resolves.toEqual([])
  await rename(redirected, `${redirected}-link`)
  await rename(`${redirected}-original`, redirected)
  await packages.initializeExpertPackages()
  await packages.saveExpertPackage(definition('new-expert'), null, source.id)
  expect((await packages.findExpertPackage('new-expert')).directory).toBe(join(library, 'new-expert'))
})

it('does not make a full external Expert directory unavailable by creating one more package', async () => {
  const library = join(root, 'full-library')
  await mkdir(library)
  await packages.addExternalExpertDirectory(library)
  const source = (await packages.listExpertRoots()).find(item => item.path === library)!
  await Promise.all(Array.from({ length: 2048 }, (_, index) => writeFile(join(library, `entry-${index}`), '')))
  await expect(packages.saveExpertPackage(definition('overflow'), null, source.id)).rejects.toThrow('2048')
  expect(await readdir(library)).toHaveLength(2048)
  expect(await readdir(join(root, 'experts'))).toEqual([])
  expect((await packages.listExpertRoots()).find(item => item.id === source.id)?.available).toBe(true)
})

it('creates and imports Experts in the selected external directory without a user fallback', async () => {
  const library = join(root, 'create-library')
  await mkdir(join(library, 'custom-expert-1'), { recursive: true })
  await packages.addExternalExpertDirectory(library)
  const source = (await packages.listExpertRoots()).find(item => item.path === library)!
  expect(await packages.nextExpertPackageName(source.id)).toBe('custom-expert-2')
  await packages.saveExpertPackage(definition('external-new'), null, source.id)
  expect((await packages.findExpertPackage('external-new')).directory).toBe(join(library, 'external-new'))
  expect(await packages.packageExists(join(root, 'experts/external-new'))).toBe(false)
  await packages.writeExpertDefinition(join(root, 'import-source'), definition('imported-new'))
  await packages.importExpertPackages([join(root, 'import-source')], source.id)
  expect((await packages.findExpertPackage('imported-new')).directory).toBe(join(library, 'imported-new'))
  await expect(packages.saveExpertPackage(definition('missing-target'), null)).rejects.toThrow('Select an editable')
  await expect(packages.saveExpertPackage(definition('system-target'), null, 'system')).rejects.toThrow('Select an editable')
  await packages.updateExternalExpertDirectory(source.id, { remove: true })
  await expect(packages.saveExpertPackage(definition('removed-target'), null, source.id)).rejects.toThrow('Select an editable')
  expect(await packages.packageExists(join(root, 'experts/removed-target'))).toBe(false)
})

it('rolls back a new external Expert if the catalog commit fails and allows retry', async () => {
  const library = join(root, 'create-library')
  await mkdir(library)
  await packages.addExternalExpertDirectory(library)
  const source = (await packages.listExpertRoots()).find(item => item.path === library)!
  await interceptWrites(async (path, commit) => {
    if (path === join(root, 'config/experts.json')) throw new Error('Commit failed')
    await commit()
  })
  await expect(packages.saveExpertPackage(definition('external-new'), null, source.id)).rejects.toThrow('Commit failed')
  expect(await readdir(library)).toEqual([])
  expect(await packages.packageExists(join(root, 'experts/external-new'))).toBe(false)
  vi.doUnmock('./atomicJson'); vi.resetModules(); packages = await import('./expertPackages')
  await packages.saveExpertPackage(definition('external-new'), null, source.id)
  expect((await packages.findExpertPackage('external-new')).directory).toBe(join(library, 'external-new'))
})
async function text(path: string, value: string) { await mkdir(dirname(path), { recursive: true }); await writeFile(path, value) }
async function addResources(directory: string) {
  await text(join(directory, 'skills/local-guide/SKILL.md'), '---\nname: local-guide\ndescription: Private instructions\n---\nRead the private report.\n')
  await text(join(directory, 'tools/query/TOOL.json'), JSON.stringify(serializeCustomTool({ ...customToolDefaults,
    id: 'query', name: 'query_local', description: 'Query local reports.', inputSchema: { type: 'object' } })))
  await text(join(directory, 'tools/query/report.txt'), 'keep')
}
async function interceptWrites(hook: (path: string, commit: () => Promise<void>) => Promise<void>) {
  vi.doMock('./atomicJson', async () => {
    const actual = await vi.importActual<typeof import('./atomicJson')>('./atomicJson')
    return { ...actual, writeJsonFileAtomic: (path: string, value: unknown, beforeReplace?: () => Promise<void>) => hook(path, () => actual.writeJsonFileAtomic(path, value, beforeReplace)) }
  })
  vi.resetModules()
  packages = await import('./expertPackages')
}
beforeEach(async () => {
  vi.resetModules()
  root = await realpath(await mkdtemp(join(tmpdir(), 'anas-expert-package-')))
  const bundled = join(root, 'bundled')
  await cp(resolve('data/config'), join(bundled, 'config'), { recursive: true })
  vi.doMock('./config/dataDir', () => ({
    getDataDir: () => root, getBundledDataDir: () => bundled,
    getBundledExamplesDir: () => resolve('data/examples'),
    getConfigFile: (file: string) => join(root, 'config', file), getBundledConfigFile: (file: string) => join(bundled, 'config', file),
    skillsConfigFileName: 'skills.json', customToolsConfigFileName: 'tools.json', subagentsConfigFileName: 'subagents.json',
    getSkillsDir: () => join(root, 'skills'), getSystemSkillsDir: () => resolve('data/skills'),
    getSkillExamplesDir: () => join(root, 'examples/skills'), getSubagentExamplesDir: () => resolve('data/examples/subagents')
  }))
  packages = await import('./expertPackages'); files = await import('./expertPackageFiles')
  tools = await import('./toolsStore'); skills = await import('./skillsStore')
  await packages.initializeExpertPackages()
})
afterEach(async () => { vi.doUnmock('./config/dataDir'); vi.doUnmock('./atomicJson'); vi.doUnmock('node:fs/promises'); await rm(root, { recursive: true, force: true }) })

async function directoryFixture() {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  const first = join(root, 'first-library'), second = join(root, 'second-library')
  const added = join(root, 'added-library'), concurrent = join(root, 'concurrent-library')
  await packages.writeExpertDefinition(join(first, 'owned'), definition('owned'))
  await addResources(join(first, 'owned'))
  await mkdir(second); await mkdir(added); await mkdir(concurrent)
  await packages.addExternalExpertDirectory(first); await packages.addExternalExpertDirectory(second)
  const config = join(root, 'config/experts.json'), before = await readFile(config, 'utf8')
  const settings = JSON.parse(before), firstId = settings.external_directories[0].id
  const changed = JSON.stringify({ ...settings, order: ['owned', 'reader'], disabled: ['reader'],
    external_directories: [settings.external_directories[0], { id: 'concurrent-library', name: 'Concurrent', path: concurrent }] })
  const apply = (action: 'add' | 'rename' | 'remove' | 'move') => action === 'add' ? packages.addExternalExpertDirectory(added)
    : packages.updateExternalExpertDirectory(firstId, action === 'rename' ? { name: 'Renamed library' }
      : action === 'remove' ? { remove: true } : { direction: 1 })
  return { first, second, added, concurrent, config, before, changed, apply }
}

it.each([
  ['path-check', 'add'], ['snapshot', 'add'], ['snapshot', 'rename'], ['snapshot', 'remove'], ['snapshot', 'move']
] as const)('rejects directory conflicts during %s for %s and permits a fresh retry', async (phase, action) => {
  const fixture = await directoryFixture()
  let injected = false
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    const change = async () => { await actual.writeFile(fixture.config, fixture.changed); injected = true }
    return { ...actual,
      readFile: async (...args: Parameters<typeof readFile>) => {
        const result = await actual.readFile(...args)
        if (!injected && phase === 'snapshot' && args[0] === fixture.config) await change()
        return result
      },
      realpath: async (...args: Parameters<typeof realpath>) => {
        const result = await actual.realpath(...args)
        if (!injected && phase === 'path-check' && args[0] === join(root, 'experts')) await change()
        return result
      }
    }
  })
  vi.resetModules(); packages = await import('./expertPackages')
  await expect(fixture.apply(action)).rejects.toThrow(expertSaveConflict)
  expect(injected).toBe(true)
  expect(await readFile(fixture.config, 'utf8')).toBe(fixture.changed)
  expect((await packages.findExpertPackage('reader')).enabled).toBe(false)
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
  await fixture.apply(action)
  const settings = await packages.readExpertSettings()
  expect(settings.disabled).toEqual(['reader'])
  expect(settings.order).toEqual(['owned', 'reader'])
  expect(settings.external_directories.map(item => item.path)).toEqual(action === 'add' ? [fixture.first, fixture.concurrent, fixture.added]
    : action === 'remove' ? [fixture.concurrent] : action === 'move' ? [fixture.concurrent, fixture.first] : [fixture.first, fixture.concurrent])
  if (action === 'rename') expect(settings.external_directories[0].name).toBe('Renamed library')
  expect(await readFile(join(fixture.first, 'owned/tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await packages.packageExists(fixture.second)).toBe(true)
})

it('retains configuration and source files when a directory commit fails, then retries successfully', async () => {
  const fixture = await directoryFixture()
  let fail = true
  await interceptWrites(async (path, commit) => {
    if (fail && path === fixture.config) { fail = false; throw new Error('Directory commit failed') }
    await commit()
  })
  await expect(fixture.apply('remove')).rejects.toThrow('Directory commit failed')
  expect(await readFile(fixture.config, 'utf8')).toBe(fixture.before)
  await fixture.apply('remove')
  expect((await packages.readExpertSettings()).external_directories.map(item => item.path)).toEqual([fixture.second])
  expect(await readFile(join(fixture.first, 'owned/tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
})

it('keeps an offline recovery transaction retryable when its directory unreference conflicts', async () => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  const config = join(root, 'config/experts.json'), stage = join(root, 'experts/.transaction')
  const settings = await packages.readExpertSettings()
  const before = JSON.stringify({ ...settings, external_directories: [{ id: 'offline', name: 'Offline', path: join(root, 'offline-library') }] })
  await text(config, before)
  await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, directory: 'owned', hadPackage: true, remove: false,
    manifest_only: true, manifest_after: '{}', before, after: 'uncommitted', externalRootId: 'offline', stageId: 'pending' }))
  const changed = JSON.stringify({ ...JSON.parse(before), disabled: ['reader'] })
  let injected = false
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, readFile: async (...args: Parameters<typeof readFile>) => {
      const result = await actual.readFile(...args)
      if (!injected && args[0] === config) { await actual.writeFile(config, changed); injected = true }
      return result
    } }
  })
  vi.resetModules(); packages = await import('./expertPackages')
  const preserve = async () => { const target = join(root, 'preserved'); await cp(stage, target, { recursive: true }); return target }
  await expect(packages.repairExpertTransaction(root, preserve)).rejects.toThrow(expertSaveConflict)
  expect(injected).toBe(true)
  expect(await readFile(config, 'utf8')).toBe(changed)
  expect(await packages.packageExists(join(stage, 'transaction.json'))).toBe(true)
  const result = await packages.repairExpertTransaction(root, preserve)
  expect(result.readyToRestart).toBe(true)
  expect(await packages.readExpertSettings()).toMatchObject({ disabled: ['reader'], external_directories: [] })
  await packages.initializeExpertPackages()
  expect((await packages.findExpertPackage('reader')).enabled).toBe(false)
})

it.each(['add', 'rename', 'remove', 'move'] as const)('rejects a late directory %s conflict after the temporary config is written', async action => {
  const fixture = await directoryFixture()
  let injected = false
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, writeFile: async (...args: Parameters<typeof writeFile>) => {
      await actual.writeFile(...args)
      const path = String(args[0])
      if (!injected && dirname(path) === dirname(fixture.config) && basename(path).startsWith('.experts.json.')) {
        await actual.writeFile(fixture.config, fixture.changed); injected = true
      }
    } }
  })
  vi.resetModules(); packages = await import('./expertPackages')
  await expect(fixture.apply(action)).rejects.toThrow(expertSaveConflict)
  expect(injected).toBe(true)
  expect(await readFile(fixture.config, 'utf8')).toBe(fixture.changed)
  expect((await readdir(dirname(fixture.config))).filter(name => name.endsWith('.tmp'))).toEqual([])
  await fixture.apply(action)
  expect((await packages.findExpertPackage('reader')).enabled).toBe(false)
  expect(await readFile(join(fixture.first, 'owned/tools/query/report.txt'), 'utf8')).toBe('keep')
})

it.each([
  ['create', false], ['edit', false], ['delete', false], ['edit', true], ['delete', true]
] as const)('rolls back a published %s on a late config conflict with external=%s', async (action, external) => {
  if (external) {
    await packages.writeExpertDefinition(join(root, 'library/reader'), definition('reader'))
    await packages.addExternalExpertDirectory(join(root, 'library'))
  } else await packages.saveExpertPackage(definition('reader'), null, 'user')
  const expert = await packages.findExpertPackage('reader')
  await addResources(expert.directory!)
  const config = join(root, 'config/experts.json'), manifest = join(expert.directory!, 'EXPERT.json')
  const original = await readFile(manifest, 'utf8')
  const changed = JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')), disabled: ['reader'] })
  let injected = false
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, writeFile: async (...args: Parameters<typeof writeFile>) => {
      await actual.writeFile(...args)
      const path = String(args[0])
      if (!injected && dirname(path) === dirname(config) && basename(path).startsWith('.experts.json.')) {
        await actual.writeFile(config, changed); injected = true
      }
    } }
  })
  vi.resetModules(); packages = await import('./expertPackages')
  const save = action === 'delete' ? packages.deleteExpertPackage('reader')
    : packages.saveExpertPackage(action === 'create' ? definition('new-reader') : { ...expert, name: 'changed' }, action === 'create' ? null : expert, 'user')
  await expect(save).rejects.toThrow(expertSaveConflict)
  expect(injected).toBe(true)
  expect(await readFile(config, 'utf8')).toBe(changed)
  expect(await readFile(manifest, 'utf8')).toBe(original)
  expect(await readFile(join(expert.directory!, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await packages.packageExists(join(root, 'experts/new-reader'))).toBe(false)
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
  expect((await readdir(dirname(expert.directory!))).some(name => name.startsWith('.anas-expert-'))).toBe(false)
  await packages.initializeExpertPackages()
  expect(await packages.findExpertPackage('reader')).toMatchObject({ name: 'reader', enabled: false })
  const refreshed = await packages.findExpertPackage('reader')
  await packages.saveExpertPackage({ ...refreshed, name: 'fresh-retry' }, refreshed, 'user')
  expect((await packages.findExpertPackage('reader')).name).toBe('fresh-retry')
})

it('rolls back a manifest when config replacement retries encounter an external edit', async () => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  const expert = await packages.findExpertPackage('reader'), config = join(root, 'config/experts.json')
  const changed = JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')), disabled: ['reader'] })
  let attempts = 0
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, rename: async (...args: Parameters<typeof rename>) => {
      if (args[1] === config && ++attempts === 1) {
        await actual.writeFile(config, changed)
        throw Object.assign(new Error('Temporarily locked'), { code: 'EPERM' })
      }
      return actual.rename(...args)
    } }
  })
  vi.resetModules(); packages = await import('./expertPackages')
  await expect(packages.saveExpertPackage({ ...expert, name: 'changed' }, expert, 'user')).rejects.toThrow(expertSaveConflict)
  expect(attempts).toBe(1)
  expect(await readFile(config, 'utf8')).toBe(changed)
  expect(await packages.findExpertPackage('reader')).toMatchObject({ name: 'reader', enabled: false })
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
})

it('retains a committed manifest when transaction cleanup fails and recovers on restart', async () => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  const expert = await packages.findExpertPackage('reader'), stage = join(root, 'experts/.transaction')
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, rm: async (...args: Parameters<typeof rm>) => {
      if (args[0] === stage) throw new Error('Cleanup failed')
      return actual.rm(...args)
    } }
  })
  vi.resetModules(); packages = await import('./expertPackages')
  await expect(packages.saveExpertPackage({ ...expert, name: 'committed' }, expert, 'user')).rejects.toThrow('Cleanup failed')
  expect(JSON.parse(await readFile(join(root, 'experts/committed/EXPERT.json'), 'utf8')).name).toBe('committed')
  vi.doUnmock('node:fs/promises'); vi.resetModules(); packages = await import('./expertPackages')
  await packages.initializeExpertPackages()
  expect((await packages.findExpertPackage('reader')).name).toBe('committed')
  expect(await packages.packageExists(stage)).toBe(false)
})

it.each(['create', 'delete'] as const)('retains externally added files when a published %s is aborted', async action => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  await addResources((await packages.findExpertPackage('reader')).directory!)
  const config = join(root, 'config/experts.json'), stage = join(root, 'experts/.transaction')
  const changed = JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')), disabled: ['reader'] })
  const note = join(root, 'experts', action === 'create' ? 'new-reader' : 'reader', 'notes.md')
  await interceptWrites(async (path, commit) => {
    if (path === config) {
      await text(note, 'Concurrent user notes')
      await text(config, changed)
    }
    await commit()
  })
  await expect(action === 'create' ? packages.saveExpertPackage(definition('new-reader'), null, 'user') : packages.deleteExpertPackage('reader')).rejects.toThrow()
  expect(await readFile(note, 'utf8')).toBe('Concurrent user notes')
  expect(await readFile(config, 'utf8')).toBe(changed)
  expect(await packages.packageExists(stage)).toBe(true)
  vi.doUnmock('./atomicJson'); vi.resetModules(); packages = await import('./expertPackages')
  const result = await packages.repairExpertTransaction(root, async () => {
    const preserved = join(root, 'preserved'); await cp(stage, preserved, { recursive: true }); return preserved
  })
  expect(result.readyToRestart).toBe(true)
  await packages.initializeExpertPackages()
  expect(await readFile(note, 'utf8')).toBe('Concurrent user notes')
  if (action === 'create') expect((await packages.findExpertPackage('new-reader')).name).toBe('new-reader')
  else {
    const retained = (await readdir(join(root, 'experts'))).find(name => name.startsWith('.recovery-'))!
    expect(await readFile(join(root, 'experts', retained, 'previous/tools/query/report.txt'), 'utf8')).toBe('keep')
  }
})

it('finishes a known committed save without overwriting later host settings or blocking reads', async () => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  const expert = await packages.findExpertPackage('reader'), config = join(root, 'config/experts.json')
  const changed = JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')), disabled: ['reader'] })
  await interceptWrites(async (path, commit) => {
    await commit()
    if (path === config) await text(config, changed)
  })
  await packages.saveExpertPackage({ ...expert, name: 'committed' }, expert, 'user')
  expect(await readFile(config, 'utf8')).toBe(changed)
  expect(await packages.findExpertPackage('reader')).toMatchObject({ name: 'committed', enabled: false })
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
})

it('preserves an interrupted live rollback for manual repair and a usable restart', async () => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  const expert = await packages.findExpertPackage('reader'), config = join(root, 'config/experts.json')
  const stage = join(root, 'experts/.transaction'), manifest = join(expert.directory!, 'EXPERT.json')
  const original = await readFile(manifest, 'utf8')
  const changed = JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')), disabled: ['reader'] })
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual,
      writeFile: async (...args: Parameters<typeof writeFile>) => {
        await actual.writeFile(...args)
        const path = String(args[0])
        if (dirname(path) === dirname(config) && basename(path).startsWith('.experts.json.')) await actual.writeFile(config, changed)
      },
      rename: async (...args: Parameters<typeof rename>) => {
        if (args[0] === join(stage, 'previous') && args[1] === manifest) throw new Error('Rollback interrupted')
        return actual.rename(...args)
      }
    }
  })
  vi.resetModules(); packages = await import('./expertPackages')
  await expect(packages.saveExpertPackage({ ...expert, name: 'uncommitted' }, expert, 'user')).rejects.toThrow('Rollback interrupted')
  expect(await readFile(join(stage, 'previous'), 'utf8')).toBe(original)
  expect(await readFile(config, 'utf8')).toBe(changed)
  vi.doUnmock('node:fs/promises'); vi.resetModules(); packages = await import('./expertPackages')
  await expect(packages.initializeExpertPackages()).rejects.toThrow('settings changed during transaction recovery')
  const result = await packages.repairExpertTransaction(root, async () => {
    const preserved = join(root, 'preserved'); await cp(stage, preserved, { recursive: true }); return preserved
  })
  expect(result.readyToRestart).toBe(true)
  await packages.initializeExpertPackages()
  expect(await packages.findExpertPackage('reader')).toMatchObject({ name: 'reader', enabled: false })
  expect(await readFile(manifest, 'utf8')).toBe(original)
  expect(await readFile(config, 'utf8')).toBe(changed)
})

it.each([
  ['staging', 'create'], ['staging', 'edit'], ['staging', 'delete'],
  ['catalog', 'edit'], ['catalog', 'enable'], ['catalog', 'move']
] as const)('retains newer management edits during %s when saving %s', async (phase, action) => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  await packages.saveExpertPackage(definition('writer'), null, 'user')
  const draft = await packages.findExpertPackage('reader')
  await addResources(draft.directory!)
  const config = join(root, 'config/experts.json'), manifest = join(draft.directory!, 'EXPERT.json')
  const original = await readFile(manifest, 'utf8')
  const external = { id: 'new-library', name: 'New library', path: join(root, 'new-library') }
  await mkdir(external.path)
  const changed = JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')), order: ['writer', 'reader'], disabled: ['writer'], external_directories: [external] })
  let injected = false, manifestReads = 0
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    const change = async () => { await actual.writeFile(config, changed); injected = true }
    return { ...actual,
      mkdir: async (...args: Parameters<typeof mkdir>) => {
        const result = await actual.mkdir(...args)
        if (phase === 'staging' && args[0] === join(root, 'experts/.transaction')) await change()
        return result
      },
      readFile: async (...args: Parameters<typeof readFile>) => {
        const result = await actual.readFile(...args)
        // The second catalog is the one used to prepare the commit.
        if (phase === 'catalog' && args[0] === manifest && ++manifestReads === 2) await change()
        return result
      }
    }
  })
  vi.resetModules(); packages = await import('./expertPackages')
  const save = action === 'delete' ? packages.deleteExpertPackage('reader')
    : action === 'move' ? packages.moveExpertPackage('reader', 1)
    : packages.saveExpertPackage(action === 'create' ? definition('third')
      : action === 'enable' ? { ...draft, enabled: false } : { ...draft, name: 'renamed' }, action === 'create' ? null : draft, 'user')
  await expect(save).rejects.toThrow(expertSaveConflict)
  expect(injected).toBe(true)
  expect(await readFile(config, 'utf8')).toBe(changed)
  expect(await readFile(manifest, 'utf8')).toBe(original)
  expect(await readFile(join(draft.directory!, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
  await packages.initializeExpertPackages()
  expect((await packages.readExpertPackages(root)).map(item => item.id)).toEqual(['writer', 'reader'])
  expect((await packages.findExpertPackage('writer')).enabled).toBe(false)
  // A fresh edit can succeed without losing the other writer's choices.
  const refreshed = await packages.findExpertPackage('reader')
  await packages.saveExpertPackage({ ...refreshed, name: 'renamed-after-refresh' }, refreshed, 'user')
  expect(await packages.readExpertSettings()).toMatchObject({ disabled: ['writer'], external_directories: [external], order: ['writer', 'reader'] })
})

async function interruptOriginalMove(remove: boolean, external: boolean) {
  if (external) {
    await packages.writeExpertDefinition(join(root, 'external/reader'), definition('reader'))
    await packages.addExternalExpertDirectory(join(root, 'external'))
  } else await packages.saveExpertPackage(definition('reader'), null, 'user')
  const expert = await packages.findExpertPackage('reader')
  await addResources(expert.directory!)
  const config = join(root, 'config/experts.json'), before = await readFile(config, 'utf8')
  const stage = join(root, 'experts/.transaction'), stageId = 'repair-fixture'
  const source = (await packages.readExpertSettings()).external_directories[0]
  const payload = external ? join(source.path, `.anas-expert-${stageId}`) : stage
  await mkdir(stage)
  await packages.writeExpertDefinition(join(payload, 'incoming'), { ...expert, name: 'uncommitted' })
  const target = remove ? expert.directory! : join(expert.directory!, 'EXPERT.json')
  await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, directory: 'reader', hadPackage: true, remove,
    manifest_only: !remove, manifest_after: await readFile(join(payload, 'incoming/EXPERT.json'), 'utf8'),
    before, after: JSON.stringify({ ...JSON.parse(before), revision: 'pending-commit' }),
    ...(external ? { externalRootId: source.id, stageId } : {}) }))
  if (remove) await rm(join(payload, 'incoming'), { recursive: true })
  await rename(target, join(payload, 'previous'))
  const changed = JSON.stringify({ ...JSON.parse(before), disabled: ['reader'], revision: 'external-edit' })
  await text(config, changed)
  const preservation = join(root, 'preserved')
  const preserve = async () => {
    await cp(stage, preservation, { recursive: true })
    if (external) await cp(payload, join(preservation, 'external-payload'), { recursive: true })
    return preservation
  }
  return { config, changed, stage, payload, target, expert, preservation, preserve }
}

it.each([
  ['create', false], ['edit', false], ['delete', false], ['edit', true], ['delete', true]
] as const)('aborts an unpublished %s with external=%s while retaining newer host settings', async (action, external) => {
  if (external) {
    await packages.writeExpertDefinition(join(root, 'external/reader'), definition('reader'))
    await packages.addExternalExpertDirectory(join(root, 'external'))
  } else await packages.saveExpertPackage(definition('reader'), null, 'user')
  const expert = await packages.findExpertPackage('reader')
  await addResources(expert.directory!)
  const config = join(root, 'config/experts.json')
  const changed = `${JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')), disabled: ['reader'] }, null, 2)}\n\n`
  await interceptWrites(async (path, commit) => {
    await commit()
    if (path === join(root, 'experts/.transaction/transaction.json')) await text(config, changed)
  })
  const save = action === 'delete' ? packages.deleteExpertPackage('reader')
    : packages.saveExpertPackage(action === 'create' ? definition('writer') : { ...expert, name: 'changed' }, action === 'create' ? null : expert, 'user')
  await expect(save).rejects.toThrow(expertSaveConflict)
  expect(await readFile(config, 'utf8')).toBe(changed)
  await packages.initializeExpertPackages()
  expect((await packages.readExpertPackages(root)).map(item => ({ id: item.id, name: item.name, enabled: item.enabled })))
    .toEqual([{ id: 'reader', name: 'reader', enabled: false }])
  expect(await readFile(join(expert.directory!, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
  expect((await readdir(dirname(expert.directory!))).some(name => name.startsWith('.anas-expert-'))).toBe(false)
})

it('discards unpublished staging on startup even after host settings change', async () => {
  const fixture = await interruptOriginalMove(false, false)
  await rename(join(fixture.payload, 'previous'), fixture.target)
  await packages.initializeExpertPackages()
  expect((await packages.findExpertPackage('reader')).enabled).toBe(false)
  expect(await readFile(fixture.config, 'utf8')).toBe(fixture.changed)
  expect(await packages.packageExists(fixture.stage)).toBe(false)
})

it.each([[false, false], [true, false], [false, true], [true, true]])(
  'repairs a missing original after host settings change (remove=%s, external=%s)', async (remove, external) => {
    const fixture = await interruptOriginalMove(remove, external)
    await expect(packages.initializeExpertPackages()).rejects.toThrow('settings changed during transaction recovery')
    await expect(packages.repairExpertTransaction(root, async () => { throw new Error('Preservation failed') })).rejects.toThrow('Preservation failed')
    expect(await packages.packageExists(fixture.target)).toBe(false)
    const result = await packages.repairExpertTransaction(root, fixture.preserve)
    expect(result.unresolved).toEqual([])
    expect(result.repaired).toContain(fixture.target)
    await packages.initializeExpertPackages()
    expect(await packages.findExpertPackage('reader')).toMatchObject({ name: 'reader', enabled: false })
    expect(await readFile(fixture.config, 'utf8')).toBe(fixture.changed)
    expect(await readFile(join(fixture.expert.directory!, 'skills/local-guide/SKILL.md'), 'utf8')).toContain('Read the private report.')
    expect(await readFile(join(fixture.expert.directory!, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    expect(await packages.packageExists(fixture.stage)).toBe(false)
    const retained = (await readdir(join(root, 'experts'))).find(name => name.startsWith('.recovery-'))!
    expect(await packages.packageExists(join(root, 'experts', retained, 'transaction.json'))).toBe(true)
    if (!remove) {
      const remaining = external ? fixture.payload : join(root, 'experts', retained)
      expect(await readFile(join(remaining, 'incoming/EXPERT.json'), 'utf8')).toContain('"name": "uncommitted"')
    }
    const preserved = external ? join(fixture.preservation, 'external-payload') : fixture.preservation
    expect(await readFile(join(preserved, remove ? 'previous/EXPERT.json' : 'previous'), 'utf8')).toContain('"name": "reader"')
  }
)

it('does not mistake a missing committed package for unpublished staging', async () => {
  const config = join(root, 'config/experts.json'), stage = join(root, 'experts/.transaction')
  const before = await readFile(config, 'utf8'), after = JSON.stringify({ version: 0, order: ['reader'], revision: 'committed' })
  await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, directory: 'reader', hadPackage: false, remove: false,
    manifest_only: false, manifest_after: '{}', before, after }))
  await text(config, after)
  await expect(packages.initializeExpertPackages()).rejects.toThrow('Committed Expert package is missing')
  expect(await packages.packageExists(stage)).toBe(true)
  expect(await readFile(config, 'utf8')).toBe(after)
})

it('retains an invalid original for manual recovery instead of claiming it was restored', async () => {
  const fixture = await interruptOriginalMove(false, false)
  await text(join(fixture.payload, 'previous'), '{broken')
  const result = await packages.repairExpertTransaction(root, fixture.preserve)
  expect(result.readyToRestart).toBe(true)
  expect(result.unresolved.length).toBeGreaterThan(0)
  expect(result.repaired).not.toContain(fixture.target)
  const retained = (await readdir(join(root, 'experts'))).find(name => name.startsWith('.recovery-'))!
  expect(await readFile(join(root, 'experts', retained, 'previous'), 'utf8')).toBe('{broken')
})

it('keeps a failed original restore retryable and does not report success', async () => {
  const fixture = await interruptOriginalMove(false, false)
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, rename: async (from: string, to: string) => {
      if (from === join(fixture.payload, 'previous') && to === fixture.target) throw new Error('Restore write failed')
      return actual.rename(from, to)
    } }
  })
  try {
    vi.resetModules(); packages = await import('./expertPackages')
    await expect(packages.repairExpertTransaction(root, fixture.preserve)).rejects.toThrow('Restore write failed')
    expect(await packages.packageExists(fixture.stage)).toBe(true)
    expect(await packages.packageExists(fixture.target)).toBe(false)
    expect(await readFile(join(fixture.payload, 'previous'), 'utf8')).toContain('"name": "reader"')
  } finally { vi.doUnmock('node:fs/promises') }
})

it('renames readable package directories while preserving host-generated identities and resources', async () => {
  const { id: _id, ...draft } = definition('custom-expert-1')
  await packages.saveExpertPackage(draft, null, 'user')
  const [created] = await packages.readExpertPackages(root)
  expect(created.id).toMatch(/^[0-9a-f-]{36}$/)
  expect(created.directory).toBe(join(root, 'experts/custom-expert-1'))
  await addResources(created.directory!)
  await packages.saveExpertPackage({ ...created, name: 'research' }, created, 'user')
  const renamed = join(root, 'experts/research')
  expect(await packages.findExpertPackage(created.id)).toMatchObject({ id: created.id, name: 'research', directory: renamed })
  expect((await packages.readExpertSettings()).order).toEqual([created.id])
  expect(await readFile(join(renamed, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await packages.packageExists(created.directory!)).toBe(false)
  await packages.saveExpertPackage(draft, null, 'user')
  expect(await readdir(join(root, 'experts'))).toEqual(['custom-expert-1', 'research'])
})

it('allocates default names around damaged packages and unrelated entries', async () => {
  await text(join(root, 'experts/custom-expert-1/EXPERT.json'), '{broken')
  await text(join(root, 'experts/custom-expert-2/notes.txt'), 'Keep me')
  await text(join(root, 'experts/custom-expert-3'), 'Unrelated file')
  const name = await packages.nextExpertPackageName('user')
  expect(name).toBe('custom-expert-4')
  await packages.saveExpertPackage(definition(name), null, 'user')
  expect(await packages.nextExpertPackageName('user')).toBe('custom-expert-5')
  expect(await readFile(join(root, 'experts/custom-expert-2/notes.txt'), 'utf8')).toBe('Keep me')
})

it.runIf(process.platform === 'win32')('checks filesystem casing when allocating default names', async () => {
  await packages.writeExpertDefinition(join(root, 'experts/CUSTOM-EXPERT-1'), definition('research'))
  expect(await packages.nextExpertPackageName('user')).toBe('custom-expert-2')
})

it.each([false, true])('rejects occupied rename destinations without changing resources or identity, external=%s', async external => {
  const parent = join(root, external ? 'external' : 'experts')
  await packages.writeExpertDefinition(join(parent, 'reader'), definition('reader'))
  if (external) await packages.addExternalExpertDirectory(parent)
  const expert = await packages.findExpertPackage('reader')
  await addResources(expert.directory!)
  await text(join(parent, 'research/notes.txt'), 'Unrelated content')
  await expect(packages.saveExpertPackage({ ...expert, name: 'research' }, expert, 'user')).rejects.toThrow('directory already exists')
  expect(await packages.findExpertPackage('reader')).toMatchObject({ name: 'reader', directory: expert.directory })
  expect(await readFile(join(parent, 'research/notes.txt'), 'utf8')).toBe('Unrelated content')
  expect(await readFile(join(expert.directory!, 'tools/query/report.txt'), 'utf8')).toBe('keep')
})

it.each([false, true])('recovers a renamed Expert directory according to the durable commit, committed=%s', async committed => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  const original = join(root, 'experts/reader'), destination = join(root, 'experts/research')
  await addResources(original)
  const stage = join(root, 'experts/.transaction'), config = join(root, 'config/experts.json')
  const before = await readFile(config, 'utf8'), after = JSON.stringify({ ...JSON.parse(before), revision: 'renamed' })
  await mkdir(join(stage, 'incoming'), { recursive: true })
  await rename(join(original, 'EXPERT.json'), join(stage, 'previous'))
  await packages.writeExpertDefinition(original, { ...definition('reader'), name: 'research' })
  const manifest = await readFile(join(original, 'EXPERT.json'), 'utf8')
  await rename(original, destination)
  await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, directory: 'reader', renamed_directory: 'research', hadPackage: true, remove: false,
    manifest_only: true, manifest_after: manifest, before, after }))
  if (committed) await writeFile(config, after)
  await packages.initializeExpertPackages()
  const expected = committed ? destination : original
  expect(await packages.findExpertPackage('reader')).toMatchObject({ name: committed ? 'research' : 'reader', directory: expected })
  expect(await readFile(join(expected, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await packages.packageExists(committed ? original : destination)).toBe(false)
  expect(await packages.packageExists(stage)).toBe(false)
})

it.each([false, true])('retains a rename conflict when the old directory is recreated, then repairs without splitting resources, external=%s', async external => {
  const parent = join(root, external ? 'external' : 'experts'), original = join(parent, 'reader'), destination = join(parent, 'research')
  await packages.writeExpertDefinition(original, definition('reader'))
  if (external) await packages.addExternalExpertDirectory(parent)
  const expert = await packages.findExpertPackage('reader')
  await addResources(original)
  const config = join(root, 'config/experts.json'), before = await readFile(config, 'utf8'), manifest = await readFile(join(original, 'EXPERT.json'), 'utf8')
  await interceptWrites(async (path, commit) => {
    if (path === config) {
      await text(join(original, 'notes.txt'), 'Concurrent file')
      throw new Error('Commit failed')
    }
    await commit()
  })
  await expect(packages.saveExpertPackage({ ...expert, name: 'research' }, expert, 'user')).rejects.toThrow('Conflicting Expert rename directories')
  vi.doUnmock('./atomicJson'); vi.resetModules(); packages = await import('./expertPackages')
  const stage = join(root, 'experts/.transaction'), record = JSON.parse(await readFile(join(stage, 'transaction.json'), 'utf8'))
  const payload = external ? join(parent, `.anas-expert-${record.stageId}`) : stage
  expect(await readFile(join(payload, 'previous'), 'utf8')).toBe(manifest)
  expect(await packages.packageExists(join(original, 'EXPERT.json'))).toBe(false)
  expect(await readFile(join(destination, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  await expect(packages.initializeExpertPackages()).rejects.toThrow('Conflicting Expert rename directories')
  const result = await packages.repairExpertTransaction(root, async () => {
    const preserved = join(root, 'preserved'); await cp(stage, preserved, { recursive: true })
    if (external) await cp(payload, join(preserved, 'payload'), { recursive: true })
    return preserved
  })
  expect(result.readyToRestart).toBe(true)
  await packages.initializeExpertPackages()
  expect(await packages.readExpertPackages(root)).toMatchObject([{ id: 'reader', name: 'research', directory: destination }])
  expect((await packages.listExpertRoots()).flatMap(item => item.errors)).toEqual([])
  expect(await readFile(config, 'utf8')).toBe(before)
  expect(await readFile(join(original, 'notes.txt'), 'utf8')).toBe('Concurrent file')
  expect(await packages.packageExists(join(original, 'EXPERT.json'))).toBe(false)
  expect(await readFile(join(destination, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  const retained = external ? payload : join(root, 'experts', (await readdir(join(root, 'experts'))).find(name => name.startsWith('.recovery-'))!)
  expect(await readFile(join(retained, 'previous'), 'utf8')).toBe(manifest)
})

async function missingRenamedManifest(external: boolean, committed = true) {
  const parent = join(root, external ? 'external' : 'experts'), original = join(parent, 'reader'), destination = join(parent, 'research')
  await packages.writeExpertDefinition(original, definition('reader'))
  if (external) await packages.addExternalExpertDirectory(parent)
  const expert = await packages.findExpertPackage('reader'); await addResources(original)
  const stage = join(root, 'experts/.transaction'), config = join(root, 'config/experts.json'), before = await readFile(config, 'utf8')
  const after = JSON.stringify({ ...JSON.parse(before), revision: 'rename-commit' }), source = (await packages.readExpertSettings()).external_directories[0]
  const payload = external ? join(parent, '.anas-expert-rename-repair') : stage
  await mkdir(stage); await mkdir(join(payload, 'incoming'), { recursive: true })
  await rename(join(original, 'EXPERT.json'), join(payload, 'previous'))
  await packages.writeExpertDefinition(original, { ...expert, name: 'research', description: 'Published description' })
  const manifest = await readFile(join(original, 'EXPERT.json'), 'utf8')
  await rename(original, destination)
  await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, directory: 'reader', renamed_directory: 'research', hadPackage: true,
    remove: false, manifest_only: true, manifest_after: manifest, before, after,
    ...(external ? { externalRootId: source.id, stageId: 'rename-repair' } : {}) }))
  const settings = committed ? after : JSON.stringify({ ...JSON.parse(before), disabled: ['reader'], revision: 'newer-settings' })
  await writeFile(config, settings)
  const target = join(destination, 'EXPERT.json')
  await rm(target)
  const preserve = async () => {
    const saved = join(root, 'preserved'); await cp(stage, saved, { recursive: true })
    if (external) await cp(payload, join(saved, 'payload'), { recursive: true })
    return saved
  }
  return { original, destination, stage, payload, target, config, settings, manifest, preserve }
}

it.each([[false, true], [true, true], [false, false], [true, false]] as const)(
  'salvages a missing manifest beside renamed resources, external=%s, committed=%s', async (external, committed) => {
    const fixture = await missingRenamedManifest(external, committed)
    await expect(packages.initializeExpertPackages()).rejects.toThrow()
    await expect(packages.repairExpertTransaction(root, async () => { throw new Error('Preservation failed') })).rejects.toThrow('Preservation failed')
    expect(await packages.packageExists(fixture.target)).toBe(false)
    const result = await packages.repairExpertTransaction(root, fixture.preserve)
    expect(result.unresolved).toEqual([])
    expect(result.repaired).toContain(fixture.target)
    await packages.initializeExpertPackages()
    expect(await packages.findExpertPackage('reader')).toMatchObject({ name: committed ? 'research' : 'reader', directory: fixture.destination,
      description: committed ? 'Published description' : 'Private resources', enabled: committed })
    expect(await readFile(fixture.config, 'utf8')).toBe(fixture.settings)
    expect(await readFile(join(fixture.destination, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    expect(await packages.packageExists(fixture.original)).toBe(false)
    expect(await packages.packageExists(fixture.stage)).toBe(false)
    if (committed) expect(await readFile(fixture.target, 'utf8')).toBe(fixture.manifest)
  }
)

it('keeps a failed committed-manifest restore retryable', async () => {
  const fixture = await missingRenamedManifest(false)
  await interceptWrites(async (path, commit) => {
    if (path === fixture.target) throw new Error('Restore write failed')
    await commit()
  })
  await expect(packages.repairExpertTransaction(root, fixture.preserve)).rejects.toThrow('Restore write failed')
  expect(await packages.packageExists(fixture.stage)).toBe(true)
  expect(await packages.packageExists(fixture.target)).toBe(false)
  expect(JSON.parse(await readFile(join(fixture.payload, 'previous'), 'utf8')).id).toBe('reader')
  vi.doUnmock('./atomicJson'); vi.resetModules(); packages = await import('./expertPackages')
  expect((await packages.repairExpertTransaction(root, fixture.preserve)).unresolved).toEqual([])
  expect(await readFile(fixture.target, 'utf8')).toBe(fixture.manifest)
})

it('does not replace a manifest created while a repair write is being prepared', async () => {
  const fixture = await missingRenamedManifest(false)
  const replacement = JSON.stringify({ ...JSON.parse(fixture.manifest), id: 'another-expert', description: 'Concurrent definition' })
  await interceptWrites(async (path, commit) => {
    if (path === fixture.target) await writeFile(path, replacement)
    await commit()
  })
  await expect(packages.repairExpertTransaction(root, fixture.preserve)).rejects.toThrow('Expert recovery destination changed')
  expect(await readFile(fixture.target, 'utf8')).toBe(replacement)
  expect(await packages.packageExists(join(fixture.payload, 'previous'))).toBe(true)
  expect(await packages.packageExists(fixture.stage)).toBe(true)
})

it('discards an unpublished rename even if management settings changed before restart', async () => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  const stage = join(root, 'experts/.transaction'), config = join(root, 'config/experts.json')
  const before = await readFile(config, 'utf8')
  await packages.writeExpertDefinition(join(stage, 'incoming'), { ...definition('reader'), name: 'research' })
  await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, directory: 'reader', renamed_directory: 'research', hadPackage: true, remove: false,
    manifest_only: true, manifest_after: await readFile(join(stage, 'incoming/EXPERT.json'), 'utf8'), before, after: 'uncommitted marker' }))
  const changed = JSON.stringify({ ...JSON.parse(before), disabled: ['reader'] })
  await writeFile(config, changed)
  await packages.initializeExpertPackages()
  expect(await packages.findExpertPackage('reader')).toMatchObject({ name: 'reader', enabled: false, directory: join(root, 'experts/reader') })
  expect(await readFile(config, 'utf8')).toBe(changed)
  expect(await packages.packageExists(stage)).toBe(false)
})

it('imports by readable name independently of identity and source directory', async () => {
  const source = join(root, 'source/portable'), occupied = join(root, 'experts/research')
  await packages.writeExpertDefinition(source, { ...definition('internal-reader'), name: 'research' })
  await addResources(source)
  await mkdir(occupied)
  await text(join(occupied, 'keep.txt'), 'Unrelated directory')
  await expect(packages.importExpertPackages([source], 'user')).rejects.toThrow('directory already exists')
  expect(await readFile(join(occupied, 'keep.txt'), 'utf8')).toBe('Unrelated directory')
  await rename(occupied, join(root, 'retained'))
  await packages.importExpertPackages([source], 'user')
  expect(await packages.findExpertPackage('internal-reader')).toMatchObject({ name: 'research', directory: occupied })
  expect(await readFile(join(occupied, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await readdir(join(root, 'experts'))).toEqual(['research'])
})

it('rolls back a failed creation with a generated identity and supports a fresh retry', async () => {
  const { id: _id, ...draft } = definition('research')
  const before = await readFile(join(root, 'config/experts.json'), 'utf8')
  let fail = true
  await interceptWrites(async (path, commit) => {
    if (fail && path === join(root, 'config/experts.json')) { fail = false; throw new Error('Injected commit failure') }
    await commit()
  })
  await expect(packages.saveExpertPackage(draft, null, 'user')).rejects.toThrow('Injected commit failure')
  expect(await readdir(join(root, 'experts'))).toEqual([])
  expect(await readFile(join(root, 'config/experts.json'), 'utf8')).toBe(before)
  await packages.saveExpertPackage(draft, null, 'user')
  expect(await packages.readExpertPackages(root)).toMatchObject([{ name: 'research', directory: join(root, 'experts/research') }])
})

it('stores definitions and resources separately from host switches and order', async () => {
  await text(join(root, 'config/settings.json'), '{"version":0,"keep":true}')
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  await packages.saveExpertPackage(definition('writer'), null, 'user')
  const expert = await packages.findExpertPackage('reader')
  await addResources(expert.directory!)
  await packages.saveExpertPackage({ ...expert, name: 'research', enabled: false,
    skillDirectories: [join(root, 'extra-skills')], toolDirectories: [], capabilities: { ...expert.capabilities, customTools: { ...expert.capabilities.customTools, package: { query: false } } } }, expert, 'user')
  await packages.moveExpertPackage('writer', -1)
  expect((await packages.readExpertPackages(root)).map(item => item.id)).toEqual(['writer', 'reader'])
  expert.directory = (await packages.findExpertPackage('reader')).directory
  const manifest = JSON.parse(await readFile(join(expert.directory!, 'EXPERT.json'), 'utf8'))
  expect(manifest).toMatchObject({ version: 0, id: 'reader', name: 'research', skill_directories: [join(root, 'extra-skills')], capabilities: { custom_tools: { package: { query: false } } } })
  expect(manifest).not.toHaveProperty('enabled'); expect(manifest).not.toHaveProperty('directory'); expect(manifest).not.toHaveProperty('loadId')
  expect(JSON.parse(await readFile(join(root, 'config/experts.json'), 'utf8'))).toMatchObject({ disabled: ['reader'], order: ['writer', 'reader'] })
  expect(await readFile(join(expert.directory!, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await readFile(join(root, 'config/settings.json'), 'utf8')).toBe('{"version":0,"keep":true}')
  expect(await readdir(join(root, 'experts'))).not.toContain('.transaction')
})

it('keeps package selections portable, scopes discovery, and freezes package source paths', async () => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  const expert = await packages.findExpertPackage('reader')
  await addResources(expert.directory!)
  const source = (directory: string) => ({ id: expert.id, directories: [], packageDirectory: join(directory, 'skills') })
  const before = await skills.listSkillSnapshot({ expertSources: [source(expert.directory!)] })
  const owned = before.skills.filter(item => item.source === 'expert')
  expect(owned.map(item => item.id)).toEqual(['expert:reader:skill:package:local-guide'])
  expect((await skills.listSkillSnapshot()).skills.some(item => item.source === 'expert')).toBe(false)
  expect(resolveSkillSelection({ mode: 'custom', project: false, entries: [], package: { 'local-guide': false } }, owned, false, false, undefined, true).entries[0].model).toBe(false)
  expect(resolveSkillSelection({ mode: 'custom', project: false, entries: [] }, owned, false, false, undefined, true).entries[0]).toMatchObject({ model: true, shortcut: false })
  const target = join(root, 'experts/renamed-directory')
  await rename(expert.directory!, target)
  expect((await skills.listSkillSnapshot({ expertSources: [source(target)] })).skills.filter(item => item.source === 'expert').map(item => item.id)).toEqual(owned.map(item => item.id))
  const toolSnapshot = await tools.listToolSnapshot({ expertSources: [{ id: expert.id, directories: [], packageDirectory: join(target, 'tools') }] })
  const ownTools = toolSnapshot.tools.filter(tool => tool.source === 'expert')
  expect(ownTools[0].id).toBe('expert:reader:tool:package:query')
  expect(resolveToolSelection({ mode: 'custom', project: false, entries: [] }, ownTools, false, true, true).entries).toEqual([ownTools[0].id])
  expect(resolveToolSelection({ mode: 'custom', project: false, entries: [], package: { query: false } }, ownTools, false, true, true).entries).toEqual([])
  expect((await tools.listToolSnapshot()).tools.some(item => item.source === 'expert')).toBe(false)
  await expect(tools.withToolPackageDirectory(ownTools[0].definition!, directory => Promise.resolve(directory))).resolves.toBe(join(target, 'tools/query'))
  const frozen = { capabilities: emptyExpertCapabilities(), customTools: [], codingMode: false, expertSkillSources: [source(target)] }
  const stored = serializeRunConfiguration(frozen)
  expect(stored.expert_skill_sources?.[0]).toEqual({ id: 'reader', directories: [], package_directory: join(target, 'skills') })
  expect(parseRunConfiguration(stored)).toEqual(frozen)
})

it('imports independent copies, preserves identity, and rejects a conflicting batch before publishing', async () => {
  const source = join(root, 'source/reader')
  await packages.writeExpertDefinition(source, definition('reader')); await addResources(source)
  await packages.importExpertPackages([source], 'user')
  const imported = await packages.findExpertPackage('reader')
  await text(join(source, 'tools/query/report.txt'), 'changed source')
  expect(await readFile(join(imported.directory!, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  const second = join(root, 'source/other')
  await packages.writeExpertDefinition(second, { ...definition('other'), name: 'reader' })
  await expect(packages.importExpertPackages([second], 'user')).rejects.toThrow(/unique/)
  expect(await readdir(join(root, 'experts'))).toEqual(['reader'])
})

it('copies linked source contents without depending on the original files', async () => {
  const source = join(root, 'source/reader'), linked = join(root, 'actual-skills')
  await packages.writeExpertDefinition(source, definition('reader')); await mkdir(linked)
  await text(join(linked, 'guide/SKILL.md'), '---\nname: guide\ndescription: Linked guide\n---\nKeep me\n')
  await symlink(linked, join(source, 'skills'), process.platform === 'win32' ? 'junction' : 'dir')
  await packages.importExpertPackages([source], 'user')
  await rm(linked, { recursive: true })
  expect(await readFile(join(root, 'experts/reader/skills/guide/SKILL.md'), 'utf8')).toContain('Keep me')
})

it('keeps external references removable without deleting packages and retains offline switches', async () => {
  const external = join(root, 'external')
  await packages.writeExpertDefinition(join(external, 'reader'), definition('reader'))
  await packages.addExternalExpertDirectory(external)
  const expert = await packages.findExpertPackage('reader')
  await packages.saveExpertPackage({ ...expert, enabled: false }, expert, 'user')
  await rename(external, `${external}-offline`)
  await packages.saveExpertPackage(definition('writer'), null, 'user')
  expect((await packages.readExpertSettings()).disabled).toContain('reader')
  await rename(`${external}-offline`, external)
  expect((await packages.findExpertPackage('reader')).enabled).toBe(false)
  const externalRoot = (await packages.listExpertRoots()).find(item => item.kind === 'external')!
  await packages.updateExternalExpertDirectory(externalRoot.id, { remove: true })
  expect(await readFile(join(external, 'reader/EXPERT.json'), 'utf8')).toContain('reader')
  expect((await packages.readExpertPackages(root)).map(item => item.id)).toEqual(['writer'])
})

it('validates names, paths and duplicates before touching the package or host configuration', async () => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  const expected = await packages.findExpertPackage('reader')
  const path = join(root, 'experts/reader/EXPERT.json'), before = await readFile(path, 'utf8')
  for (const change of [{ name: 'bad name' }, { skillDirectories: ['relative'] }, { toolDirectories: ['relative'] }]) {
    await expect(packages.saveExpertPackage({ ...definition('reader'), ...change }, expected, 'user')).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe(before)
  }
  await expect(packages.saveExpertPackage({ ...definition('other'), name: 'reader' }, null, 'user')).rejects.toThrow(/unique/)
  expect(await readdir(join(root, 'experts'))).toEqual(['reader'])
})

it('checks file revisions and identities and keeps working tools protected during package edits', async () => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  const expert = await packages.findExpertPackage('reader'); await addResources(expert.directory!)
  const preview = await files.readExpertFile(expert.id, 'EXPERT.json')
  await expect(files.saveExpertFile(expert.id, 'EXPERT.json', { revision: preview.revision!, resolvedPath: preview.resolvedPath, content: preview.content!.replace('"reader"', '"other"') })).rejects.toThrow(/identity/)
  const tool = (await tools.listToolSnapshot({ expertSources: [{ id: expert.id, directories: [], packageDirectory: join(expert.directory!, 'tools') }] })).tools.find(item => item.source === 'expert')!
  await tools.withToolPackageDirectory(tool.definition!, async () => {
    await expect(packages.deleteExpertPackage(expert.id)).rejects.toThrow()
    await expect(packages.saveExpertPackage({ ...expert, name: 'renamed' }, expert, 'user')).rejects.toThrow()
  })
  await packages.deleteExpertPackage(expert.id)
  expect(await readdir(join(root, 'experts'))).toEqual([])
})

it('reports damaged packages without hiding independent valid packages or modifying source files', async () => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  const invalid = join(root, 'experts/broken/EXPERT.json'); await text(invalid, '{broken')
  expect((await packages.readExpertPackages(root)).map(item => item.id)).toEqual(['reader'])
  expect((await packages.listExpertRoots())[0].errors).toEqual([expect.objectContaining({ path: dirname(invalid) })])
  expect(await readFile(invalid, 'utf8')).toBe('{broken')
  expect(dataCleanupDisposition('experts/broken/EXPERT.json')).toBe('keep')
  expect(dataCleanupDisposition('config/experts.json')).toBe('keep')
})

it('uses empty defaults for absent management settings without rewriting during read', async () => {
  await rm(join(root, 'config/experts.json'))
  expect(await packages.readExpertSettings()).toMatchObject({ version: 0, order: [], disabled: [], external_directories: [] })
  await expect(readFile(join(root, 'config/experts.json'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rolls a package edit back if the host settings commit fails', async () => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  const expected = await packages.findExpertPackage('reader')
  const path = join(root, 'experts/reader/EXPERT.json'), before = await readFile(path, 'utf8')
  vi.doMock('./atomicJson', async () => {
    const actual = await vi.importActual<typeof import('./atomicJson')>('./atomicJson')
    return { ...actual, writeJsonFileAtomic: async (path: string, value: unknown, beforeReplace?: () => Promise<void>) => {
      if (path === join(root, 'config/experts.json')) throw new Error('Injected commit failure')
      return actual.writeJsonFileAtomic(path, value, beforeReplace)
    } }
  })
  vi.resetModules()
  const failing = await import('./expertPackages')
  await expect(failing.saveExpertPackage({ ...definition('reader'), name: 'changed' }, expected, 'user')).rejects.toThrow('Injected commit failure')
  expect(await readFile(path, 'utf8')).toBe(before)
  expect(await readdir(join(root, 'experts'))).toEqual(['reader'])
})

it('recovers an interrupted replacement before returning the catalog', async () => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  const stage = join(root, 'experts/.transaction'), target = join(root, 'experts/reader')
  const before = await readFile(join(root, 'config/experts.json'), 'utf8')
  await mkdir(stage)
  await rename(join(target, 'EXPERT.json'), join(stage, 'previous'))
  await mkdir(join(stage, 'incoming'))
  await packages.writeExpertDefinition(target, { ...definition('reader'), name: 'uncommitted' })
  await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, directory: 'reader', hadPackage: true, remove: false,
    manifest_only: true, manifest_after: await readFile(join(target, 'EXPERT.json'), 'utf8'), before, after: 'uncommitted marker' }))
  expect((await packages.readExpertPackages(root))[0].name).toBe('reader')
  expect(await readdir(join(root, 'experts'))).toEqual(['reader'])
})

it.each([false, true])('preserves concurrent skill and tool edits when a manifest save fails=%s', async fail => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  const expert = await packages.findExpertPackage('reader')
  await addResources(expert.directory!)
  await interceptWrites(async (path, commit) => {
    if (fail && path === join(root, 'config/experts.json')) throw new Error('Injected commit failure')
    await commit()
    if (path === join(root, 'experts/.transaction/incoming/EXPERT.json')) {
      await text(join(expert.directory!, 'skills/local-guide/SKILL.md'), 'Latest skill instructions')
      await text(join(expert.directory!, 'tools/query/report.txt'), 'Latest program output')
    }
  })
  const save = packages.saveExpertPackage({ ...expert, name: 'renamed' }, expert, 'user')
  if (fail) await expect(save).rejects.toThrow('Injected commit failure')
  else await save
  expert.directory = (await packages.findExpertPackage('reader')).directory
  expect((await packages.findExpertPackage('reader')).name).toBe(fail ? 'reader' : 'renamed')
  expect(await readFile(join(expert.directory!, 'skills/local-guide/SKILL.md'), 'utf8')).toBe('Latest skill instructions')
  expect(await readFile(join(expert.directory!, 'tools/query/report.txt'), 'utf8')).toBe('Latest program output')
})

it('rejects stale definitions, stale switches and deleted drafts without overwriting newer state', async () => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  const draft = await packages.findExpertPackage('reader')
  await packages.writeExpertDefinition(draft.directory!, { ...draft, description: 'Externally updated' })
  await expect(packages.saveExpertPackage({ ...draft, name: 'renamed' }, draft, 'user')).rejects.toThrow(/changed; refresh/)
  expect((await packages.findExpertPackage('reader')).description).toBe('Externally updated')
  const current = await packages.findExpertPackage('reader')
  await packages.saveExpertPackage({ ...current, enabled: false }, current, 'user')
  await expect(packages.saveExpertPackage({ ...current, name: 'renamed' }, current, 'user')).rejects.toThrow(/changed; refresh/)
  await packages.deleteExpertPackage('reader')
  await expect(packages.saveExpertPackage(draft, draft, 'user')).rejects.toThrow(/changed; refresh/)
  expect(await packages.readExpertPackages(root)).toEqual([])
})

it.each(['prepared', 'replaced'])('repairs an offline external transaction after %s without deleting source files', async phase => {
  await packages.saveExpertPackage(definition('local'), null, 'user')
  const external = join(root, 'external'), source = join(external, 'reader')
  await packages.writeExpertDefinition(source, definition('reader')); await addResources(source)
  await packages.addExternalExpertDirectory(external)
  const expert = await packages.findExpertPackage('reader')
  await interceptWrites(async (path, commit) => {
    if (phase === 'replaced' && path === join(root, 'config/experts.json')) {
      await rename(external, `${external}-offline`)
      throw new Error('Volume disconnected')
    }
    await commit()
    if (phase === 'prepared' && path === join(root, 'experts/.transaction/transaction.json')) await rename(external, `${external}-offline`)
  })
  await expect(packages.saveExpertPackage({ ...expert, name: 'changed' }, expert, 'user')).rejects.toThrow()
  vi.doUnmock('./atomicJson'); vi.resetModules(); packages = await import('./expertPackages')
  await expect(packages.initializeExpertPackages()).rejects.toThrow()
  const stage = join(root, 'experts/.transaction')
  const before = await readFile(join(stage, 'transaction.json'), 'utf8')
  await expect(packages.repairExpertTransaction(root, async () => { throw new Error('Preservation failed') })).rejects.toThrow('Preservation failed')
  expect(await readFile(join(stage, 'transaction.json'), 'utf8')).toBe(before)
  const preservation = join(root, 'preserved')
  const result = await packages.repairExpertTransaction(root, async () => { await cp(stage, preservation, { recursive: true }); return preservation })
  expect(result.readyToRestart).toBe(true)
  expect(result.unresolved.join('\n')).toContain(external)
  expect(await readFile(join(preservation, 'transaction.json'), 'utf8')).toBe(before)
  await packages.initializeExpertPackages()
  expect((await packages.readExpertPackages(root)).map(item => item.id)).toEqual(['local'])
  expect((await packages.readExpertSettings()).external_directories).toEqual([])
  await rename(`${external}-offline`, external)
  expect(await readFile(join(phase === 'replaced' ? join(external, 'changed') : source, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  if (phase === 'replaced') {
    const payload = (await readdir(external)).find(name => name.startsWith('.anas-expert-'))!
    expect(await readFile(join(external, payload, 'previous'), 'utf8')).toContain('"name": "reader"')
  }
})

it('preserves a conflicting manifest and recovery material before allowing startup again', async () => {
  await packages.saveExpertPackage(definition('reader'), null, 'user')
  const expert = await packages.findExpertPackage('reader')
  await interceptWrites(async (path, commit) => {
    if (path === join(root, 'config/experts.json')) {
      const manifest = join(root, 'experts/changed/EXPERT.json')
      await text(manifest, JSON.stringify({ version: 0, ...JSON.parse(await readFile(manifest, 'utf8')), description: 'Concurrent change after replacement' }))
      throw new Error('Commit failed')
    }
    await commit()
  })
  await expect(packages.saveExpertPackage({ ...expert, name: 'changed' }, expert, 'user')).rejects.toThrow(/changed during recovery/)
  vi.doUnmock('./atomicJson'); vi.resetModules(); packages = await import('./expertPackages')
  const result = await packages.repairExpertTransaction(root, async () => 'preserved-fixture')
  expect(result.readyToRestart).toBe(true)
  expect((await packages.findExpertPackage('reader')).description).toBe('Concurrent change after replacement')
  const retained = (await readdir(join(root, 'experts'))).find(name => name.startsWith('.recovery-'))!
  expect(await readFile(join(root, 'experts', retained, 'previous'), 'utf8')).toContain('"name": "reader"')
})
