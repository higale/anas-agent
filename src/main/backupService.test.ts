import { legacyMemory } from '../test/legacyMemoryFixture'
import { writeProjectFixture, readProjectFixture } from '../test/projectDirectories'
import { readFrozenStorage } from '../test/frozenStorage'
import nativeFs, { createWriteStream } from 'node:fs'
import { execFile } from 'node:child_process'
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { ZipFile } from 'yazl'
import { backupManifest, backupManifestFileName } from './backupArchive'
import projectDefaults from '../../data/config/projects.json'
import capabilities from '../../data/config/capabilities.json'
import { DEFAULT_WORKSPACE_PROJECT_ID } from '../shared/types'

const documents = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ nativeImage: { createFromBuffer: (bytes: Buffer) => ({
  isEmpty: () => bytes.length < 24,
  getSize: () => ({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) })
}) }, app: {
  getPath: (name: string) => {
    if (name !== 'documents') throw new Error(`Unexpected Electron path: ${name}`)
    return documents.path
  },
  getAppPath: () => process.cwd(),
  isPackaged: false
} }))

const nativeRename = nativeFs.rename
let renameFailure: ((source: string, target: string) => boolean | string) | undefined
// Keep the real retry implementation and filesystem, injecting only an OS error.
nativeFs.rename = Object.assign((...args: Parameters<typeof nativeRename>) => {
  const [source, target, callback] = args
  const failure = renameFailure?.(String(source), String(target))
  if (failure) callback(Object.assign(new Error('injected rename failure'), { code: failure === true ? 'EIO' : failure }))
  else nativeRename(source, target, callback)
}, nativeRename)
afterAll(() => { nativeFs.rename = nativeRename })

const temporaryDirectories: string[] = []
const configFileNames = ['capabilities.json', 'settings.json', 'models.json', 'subagents.json', 'experts.json', 'mcps.json', 'tools.json', 'skills.json'] as const

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'anas-backup-service-'))
  temporaryDirectories.push(directory)
  return directory
}

async function writeText(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text, 'utf8')
}

async function writeZip(path: string, entries: Array<{ name: string; data?: string | Buffer }>, includeManifest = true): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const zip = new ZipFile()
    if (includeManifest) zip.addBuffer(Buffer.from(JSON.stringify(backupManifest)), backupManifestFileName)
    const output = createWriteStream(path)
    output.on('close', resolve)
    output.on('error', reject)
    zip.outputStream.on('error', reject)
    zip.outputStream.pipe(output)
    for (const entry of entries) {
      if (entry.name.endsWith('/')) zip.addEmptyDirectory(entry.name)
      else zip.addBuffer(Buffer.from(entry.data ?? ''), entry.name)
    }
    zip.end()
  })
}

async function loadBackupService(
  dataRoot: string,
  validation: 'real' | ((root: string) => Promise<void>) = async () => undefined,
  failRename?: (source: string, target: string) => boolean | string
) {
  vi.resetModules()
  documents.path = join(dirname(dataRoot), 'system-documents')
  renameFailure = failRename
  vi.doMock('./config/dataDir', async (original) => ({
    ...await original<typeof import('./config/dataDir')>(),
    configDirName: 'config',
    customToolsConfigFileName: 'tools.json',
    ...(validation !== 'real' && { configFileNames }),
    getDataDir: () => dataRoot,
    getTempDir: () => join(dataRoot, 'tmp'),
    getFileEditRecordsDir: (ownerThreadId: string) => join(dataRoot, 'db', 'projects', 'default-workspace', 'conversations', ownerThreadId, 'file_edits'),
    getProgramName: () => 'Anas'
  }))
  if (validation !== 'real') {
    vi.doMock('./config/rawAppConfig', () => ({ readSettingsDocument: async () => ({}) }))
    vi.doMock('./config/profileConfig', () => ({
      normalizeAppProfile: () => ({ assistant: { name: 'Test Assistant' } })
    }))
    vi.doMock('./dataRestoreValidation', async original => ({
      ...await original<typeof import('./dataRestoreValidation')>(),
      validateRestoredDataDirectory: validation,
      validateBackupPreview: vi.fn()
    }))
  }
  return import('./backupService')
}

afterEach(async () => {
  vi.useRealTimers()
  renameFailure = undefined
  vi.doUnmock('./config/dataDir')
  vi.doUnmock('./config/rawAppConfig')
  vi.doUnmock('./config/profileConfig')
  vi.doUnmock('./dataRestoreValidation')
  vi.resetModules()
  // Fault-injection tests can retain a staging directory inside the fixture.
  for (const directory of temporaryDirectories.splice(0).reverse()) {
    await rm(directory, { recursive: true, force: true })
  }
})

describe('data backup restore', () => {
  it('rejects busy backup and restore without touching files or runtime services', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data'), target = join(root, 'sync/backup.zip')
    await writeText(join(dataRoot, 'marker'), 'unchanged')
    const service = await loadBackupService(dataRoot)
    const lifecycle = { assertIdle: vi.fn(() => { throw new Error('Application data is busy.') }), deactivate: vi.fn(), activate: vi.fn(), finish: vi.fn() }
    await expect(service.createDataBackupZip(target, lifecycle)).rejects.toThrow('busy')
    await expect(service.restoreDataBackupZip(join(root, 'missing.zip'), lifecycle)).rejects.toThrow('busy')
    for (const action of [lifecycle.deactivate, lifecycle.activate, lifecycle.finish]) expect(action).not.toHaveBeenCalled()
    expect(await readdir(dataRoot)).toEqual(['marker'])
    expect(await readFile(join(dataRoot, 'marker'), 'utf8')).toBe('unchanged')
    await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('closes idle database handles and waits for reopening before returning a completed backup', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data'), target = join(root, 'sync/backup.zip')
    await writeText(join(dataRoot, 'marker'), 'before stop')
    const service = await loadBackupService(dataRoot)
    let release!: () => void
    const lifecycle = {
      deactivate: vi.fn(async () => { await writeText(join(dataRoot, 'marker'), 'last committed write') }),
      activate: vi.fn(() => new Promise<void>(resolve => { release = resolve })), finish: vi.fn()
    }
    let returned = false
    const backup = service.createDataBackupZip(target, lifecycle).then(value => { returned = true; return value })
    await vi.waitFor(() => expect(lifecycle.activate).toHaveBeenCalledOnce())
    expect(returned).toBe(false)
    expect(lifecycle.finish).not.toHaveBeenCalled()
    release()
    await backup
    expect(lifecycle.finish).toHaveBeenCalledOnce()
    const { extractBackupArchive } = await import('./backupArchive')
    await extractBackupArchive(target, join(root, 'inspect'))
    expect(await readFile(join(root, 'inspect/marker'), 'utf8')).toBe('last committed write')
  })

  it('rechecks tasks after validating a restore archive without stopping work that began meanwhile', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data'), archive = join(root, 'restore.zip')
    await writeText(join(dataRoot, 'marker'), 'original')
    await writeZip(archive, configFileNames.map(name => ({ name: `config/${name}`, data: '{"version":0}' })))
    let busy = false
    const service = await loadBackupService(dataRoot, async () => { busy = true })
    const lifecycle = { assertIdle: () => { if (busy) throw new Error('Application data is busy.') }, deactivate: vi.fn(), activate: vi.fn() }
    await expect(service.restoreDataBackupZip(archive, lifecycle)).rejects.toThrow('busy')
    expect(lifecycle.deactivate).not.toHaveBeenCalled()
    expect(lifecycle.activate).not.toHaveBeenCalled()
    expect(await readFile(join(dataRoot, 'marker'), 'utf8')).toBe('original')
    expect((await readdir(root)).some(name => name.startsWith('.anas-restore'))).toBe(false)
  })

  it.each(['stop', 'copy', 'reopen', 'copy-and-reopen'])('handles backup failure without falsely reporting success: %s', async phase => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data'), target = join(root, 'backup.zip')
    const marker = join(dataRoot, 'marker')
    await writeText(marker, 'original')
    const service = await loadBackupService(dataRoot)
    const copyFails = phase.startsWith('copy')
    const lifecycle = {
      deactivate: vi.fn(async () => {
        if (phase === 'stop') throw new Error('stop failed')
        if (copyFails) await writeText(join(dataRoot, 'config/skills.json.edit'), 'unfinished')
      }),
      activate: vi.fn(async () => { if (phase.endsWith('reopen')) throw new Error('reopen failed') }),
      finish: vi.fn()
    }
    await expect(service.createDataBackupZip(target, lifecycle)).rejects.toThrow()
    expect(lifecycle.activate).toHaveBeenCalledOnce()
    expect(lifecycle.finish).toHaveBeenCalledTimes(phase.endsWith('reopen') ? 0 : 1)
    expect(await readFile(marker, 'utf8')).toBe('original')
    if (phase !== 'reopen') await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('serializes backups through runtime reopening', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    await writeText(join(dataRoot, 'marker'), 'saved')
    const service = await loadBackupService(dataRoot)
    let release!: () => void
    const firstLifecycle = { deactivate: vi.fn(), activate: vi.fn(() => new Promise<void>(resolve => { release = resolve })) }
    const secondLifecycle = { deactivate: vi.fn(), activate: vi.fn() }
    const first = service.createDataBackupZip(join(root, 'first.zip'), firstLifecycle)
    const second = service.createDataBackupZip(join(root, 'second.zip'), secondLifecycle)
    await vi.waitFor(() => expect(firstLifecycle.activate).toHaveBeenCalledOnce())
    expect(secondLifecycle.deactivate).not.toHaveBeenCalled()
    release()
    await Promise.all([first, second])
    expect(secondLifecycle.activate).toHaveBeenCalledOnce()
  })

  it('returns a readable backup and its path when plugins could not restart', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data'), target = join(root, 'backup.zip')
    await writeText(join(dataRoot, 'marker'), 'saved')
    const service = await loadBackupService(dataRoot)
    const result = await service.createDataBackupZip(target, {
      deactivate: async () => {}, activate: async () => {}, finish: () => ['fixture plugin could not restart']
    })
    expect(result).toMatchObject({ path: target, warnings: ['fixture plugin could not restart'] })
    const { extractBackupArchive } = await import('./backupArchive')
    await extractBackupArchive(result.path, join(root, 'inspect'))
    expect(await readFile(join(root, 'inspect/marker'), 'utf8')).toBe('saved')
  })

  it('refuses a linked application tmp before writing a backup and allows retry after repair', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data'), target = join(root, 'backup.zip')
    const outside = join(root, 'synced'), temp = join(dataRoot, 'tmp')
    await writeText(join(dataRoot, 'marker'), 'saved')
    await writeText(join(outside, 'keep'), 'original')
    await symlink(outside, temp, process.platform === 'win32' ? 'junction' : 'dir')
    const service = await loadBackupService(dataRoot)
    await expect(service.createDataBackupZip(target)).rejects.toThrow(/real directory/)
    await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readdir(outside)).toEqual(['keep'])
    await rm(temp)
    await expect(service.createDataBackupZip(target)).resolves.toMatchObject({ path: target })
    expect(await readFile(join(outside, 'keep'), 'utf8')).toBe('original')
  })

  it('does not remove a replacement staging directory after a failed backup publication', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data'), target = join(root, 'backup.zip')
    await writeText(join(dataRoot, 'marker'), 'saved')
    let replacement = ''
    const service = await loadBackupService(dataRoot, undefined, (source, to) => {
      if (to !== target) return false
      const staging = dirname(source)
      nativeFs.renameSync(staging, join(root, 'original'))
      nativeFs.mkdirSync(staging)
      replacement = join(staging, 'keep')
      nativeFs.writeFileSync(replacement, 'new directory')
      return 'EIO'
    })
    await expect(service.createDataBackupZip(target)).rejects.toMatchObject({ code: 'EIO' })
    expect(await readFile(replacement, 'utf8')).toBe('new directory')
  })

  it.each([false, true])('builds and validates under application tmp, publishing only the final ZIP (cross volume=%s)', async crossVolume => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data'), destination = join(root, 'synced')
    const target = join(destination, 'backup.zip')
    await mkdir(destination)
    // Also exercises the second pass for highly compressible files.
    await writeText(join(dataRoot, 'marker'), 'a'.repeat(2 * 1024 * 1024))
    const service = await loadBackupService(dataRoot, undefined, (_source, to) => crossVolume && to === target ? 'EXDEV' : false)
    const end = ZipFile.prototype.end
    const inspected = vi.spyOn(ZipFile.prototype, 'end').mockImplementation(function (this: ZipFile, ...args) {
      expect(nativeFs.readdirSync(destination)).toEqual([])
      const staging = nativeFs.readdirSync(join(dataRoot, 'tmp'))
      expect(staging).toHaveLength(1)
      expect(staging[0]).toMatch(/^backup-/)
      return end.apply(this, args)
    })
    try { await service.createDataBackupZip(target) } finally { inspected.mockRestore() }
    expect(await readdir(destination)).toEqual(['backup.zip'])
    expect(await readdir(join(dataRoot, 'tmp'))).toEqual([])
    const { extractBackupArchive } = await import('./backupArchive')
    const extracted = await extractBackupArchive(target, join(root, 'inspect'))
    expect([...extracted.entryNames].some(name => name.startsWith('tmp/'))).toBe(false)
    expect((await readFile(join(root, 'inspect/marker'))).length).toBe(2 * 1024 * 1024)
  })

  it('preserves an existing destination when an atomic replacement across volumes is unavailable', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data'), target = join(root, 'backup.zip')
    await writeText(join(dataRoot, 'marker'), 'new')
    await writeText(target, 'existing backup')
    const service = await loadBackupService(dataRoot, undefined, (_source, to) => to === target ? 'EXDEV' : false)
    await expect(service.createDataBackupZip(target)).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await readFile(target, 'utf8')).toBe('existing backup')
    expect(await readdir(join(dataRoot, 'tmp'))).toEqual([])
  })

  it('copies closed database bytes and retained sidecars without rewriting the catalog', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const files = ['db/catalog.sqlite', 'db/catalog.sqlite-wal', 'db/memory.sqlite',
      'db/projects/default-workspace/conversations/unregistered/conversation.sqlite',
      'db/projects/default-workspace/conversations/unregistered/conversation.sqlite-journal']
    for (const file of files) await writeText(join(dataRoot, file), `retained ${file}`)
    const service = await loadBackupService(dataRoot)
    const backup = await service.createDataBackupZip(join(root, 'backup.zip'))
    const { extractBackupArchive } = await import('./backupArchive')
    await extractBackupArchive(backup.path, join(root, 'inspect'))
    for (const file of files) expect(await readFile(join(root, 'inspect', file))).toEqual(await readFile(join(dataRoot, file)))
  })

  it('accepts a backup without the optional expert management configuration', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data'), archive = join(root, 'without-experts.zip')
    await writeText(join(dataRoot, 'config/settings.json'), 'before restore')
    await writeZip(archive, configFileNames.filter(name => name !== 'experts.json').map(name => ({ name: `config/${name}`, data: '{}' })))
    const service = await loadBackupService(dataRoot)
    await service.restoreDataBackupZip(archive)
    expect(await readFile(join(dataRoot, 'config/settings.json'), 'utf8')).toBe('{}')
  })
  it('backs up and restores expert manifests, host choices and owned resources together', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    for (const name of configFileNames) await writeText(join(dataRoot, 'config', name), '{}')
    const contents = {
      'config/experts.json': JSON.stringify({ version: 0, order: ['reader'], disabled: ['reader'], external_directories: [] }),
      'experts/reader/EXPERT.json': JSON.stringify({ version: 0, id: 'reader', name: 'Reader' }),
      'experts/reader/skills/guide/SKILL.md': 'Private guide',
      'experts/reader/tools/query/program.cjs': 'console.log("retained")'
    }
    for (const [path, text] of Object.entries(contents)) await writeText(join(dataRoot, path), text)
    const service = await loadBackupService(dataRoot)
    const archive = await service.createDataBackupZip(join(root, 'expert-backup.zip'))
    await writeText(join(dataRoot, 'experts/reader/EXPERT.json'), 'changed after backup')
    await service.restoreDataBackupZip(archive.path)
    for (const [path, text] of Object.entries(contents)) expect(await readFile(join(dataRoot, path), 'utf8')).toBe(text)
  })
  it('restores models without importing or repairing retired usage plugin data', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    await writeText(join(dataRoot, 'config/settings.json'), 'current')
    const archive = join(root, 'plugin-usage.zip')
    const models = { version: 0, providers: [{ id: 'cloud', base_url: 'https://tokenhub.tencentmaas.com/v1' }] }
    await writeZip(archive, [
      ...configFileNames.map(name => ({ name: `config/${name}`, data: JSON.stringify(name === 'models.json' ? models : { version: 0 }) })),
      { name: 'db/plugins/usage-meter/anas-settings.json', data: JSON.stringify({ version: 0, values: { tencent_secret_id: 'fixture-id', tencent_secret_key: 'fixture-secret' } }) },
      { name: 'db/plugins/usage-meter/anas-installation.json', data: JSON.stringify({ version: 0, enabled: false }) },
      { name: 'db/plugins/usage-meter/display.json', data: '{damaged fixture' }
    ])
    const service = await loadBackupService(dataRoot, async staged => {
      const saved = JSON.parse(await readFile(join(staged, 'config/models.json'), 'utf8'))
      expect(saved).toEqual(models)
    })
    await service.restoreDataBackupZip(archive)
    await expect(stat(join(dataRoot, 'db/plugins/usage-meter/models-before-native.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    const current = await readFile(join(dataRoot, 'config/models.json'), 'utf8')
    const backup = await service.createDataBackupZip(join(root, 'native-usage.zip'))
    await service.restoreDataBackupZip(backup.path)
    expect(await readFile(join(dataRoot, 'config/models.json'), 'utf8')).toBe(current)
  })
  it('defaults to Anas/backups under system Documents and preserves an explicitly chosen backup directory', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const service = await loadBackupService(dataRoot)
    expect(service.defaultBackupDirectory()).toBe(join(documents.path, 'Anas', 'backups'))
    expect(dirname(await service.backupDialogDefaultPath())).toBe(join(documents.path, 'Anas', 'backups'))
    expect(dirname(await service.backupDialogDefaultPath(''))).toBe(join(documents.path, 'Anas', 'backups'))
    expect(dirname(await service.backupDialogDefaultPath(join(root, 'chosen')))).toBe(join(root, 'chosen'))
    expect(dirname(await service.backupDialogDefaultPath(dataRoot))).toBe(dataRoot)
    expect((await stat(service.defaultBackupDirectory())).isDirectory()).toBe(true)
    expect(service.defaultRecoveryDirectory()).toBe(join(documents.path, 'Anas', 'recovery'))
  })

  it('keeps distinct pre-restore copies in Documents even when importing from the data directory', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    await writeText(join(dataRoot, 'config/settings.json'), 'original')
    const archive = join(dataRoot, 'valid.zip')
    await writeZip(archive, configFileNames.map(name => ({ name: `config/${name}`, data: '{}' })))
    const service = await loadBackupService(dataRoot)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-28T09:12:41.001Z'))
    const first = await service.restoreDataBackupZip(archive)
    // Restore replaces the source directory; import the same archive again.
    await writeZip(archive, configFileNames.map(name => ({ name: `config/${name}`, data: '{}' })))
    await writeText(join(dataRoot, 'config/settings.json'), 'second')
    const second = await service.restoreDataBackupZip(archive)
    const parent = await realpath(join(documents.path, 'Anas/backups/before-restore'))
    expect(dirname(dirname(first.preRestoreBackupPath))).toBe(parent)
    expect(dirname(dirname(second.preRestoreBackupPath))).toBe(parent)
    expect(first.preRestoreBackupPath).not.toBe(second.preRestoreBackupPath)
    const { extractBackupArchive } = await import('./backupArchive')
    await extractBackupArchive(first.preRestoreBackupPath, join(root, 'first'))
    await extractBackupArchive(second.preRestoreBackupPath, join(root, 'second'))
    expect(await readFile(join(root, 'first/config/settings.json'), 'utf8')).toBe('original')
    expect(await readFile(join(root, 'second/config/settings.json'), 'utf8')).toBe('second')
  })

  it.each(['nested', 'linked', 'unavailable', 'read-failure'])('aborts restore safely when preservation fails: %s', async kind => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data'), archive = join(root, 'valid.zip')
    await writeText(join(dataRoot, 'config/settings.json'), 'original')
    await writeZip(archive, configFileNames.map(name => ({ name: `config/${name}`, data: '{}' })))
    const service = await loadBackupService(dataRoot)
    if (kind === 'nested') documents.path = join(dataRoot, 'documents')
    if (kind === 'linked') await symlink(dataRoot, documents.path, 'junction')
    if (kind === 'unavailable') await writeText(documents.path, 'blocked')
    if (kind === 'read-failure') await writeText(join(dataRoot, 'config/skills.json.edit'), 'unfinished')
    const deactivate = vi.fn(), activate = vi.fn(), reactivatePrevious = vi.fn()
    await expect(service.restoreDataBackupZip(archive, { deactivate, activate, reactivatePrevious })).rejects.toThrow()
    expect(activate).not.toHaveBeenCalled()
    expect(reactivatePrevious).toHaveBeenCalledOnce()
    expect(await readFile(join(dataRoot, 'config/settings.json'), 'utf8')).toBe('original')
    expect(await readdir(dataRoot)).toEqual(['config'])
    expect((await readdir(root)).filter(name => name.startsWith('.anas-restore'))).toEqual([])
    if (kind === 'read-failure') expect(await readdir(join(documents.path, 'Anas/backups/before-restore'))).toEqual([])
  })

  it.each([undefined, 'conversation-directories'])('rejects old backup layout %s before stopping writers and leaves old disk residues untouched', async storageLayout => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const residues = ['sqlite/catalog.sqlite', 'attachments/old.txt', 'file_edits/old.txt',
      'skills_examples/old/SKILL.md', 'tools_examples/old/TOOL.json', 'plugins_examples/old/PLUGIN.json',
      'skills_system/old/SKILL.md', 'tools_system/old/TOOL.json', 'plugins_system/old/PLUGIN.json',
      'plugins_data/old/state.json', 'conversations/old/conversation.sqlite', 'conversations/old/tool_results/result.txt',
      'assets/avatar-source.png', 'assets/avatar-transform.json',
      '.avatar-assets-stage-old/previous-assets/avatar-source.png',
      'cache/tool-results/old.txt', 'runtimes/python/local/site-packages/user.py', 'projects.json', 'input_history.json', 'projects.json.delete-journal', 'projects.json.delete-stage']
    for (const name of residues) await writeText(join(dataRoot, name), 'old data')
    for (const name of configFileNames) await writeText(join(dataRoot, 'config', name), name === 'tools.json'
      ? '{"version":0,"order":[],"external_directories":[]}' : '{}')
    const service = await loadBackupService(dataRoot)
    const legacyArchive = join(root, 'old.zip')
    await writeZip(legacyArchive, [
      ...configFileNames.map(name => ({ name: `config/${name}`, data: '{}' })),
      ...(storageLayout ? [{ name: backupManifestFileName, data: JSON.stringify({ version: 0, storage_layout: storageLayout }) }] : [])
    ], false)
    const deactivate = vi.fn(), activate = vi.fn()
    await expect(service.restoreDataBackupZip(legacyArchive, { deactivate, activate })).rejects.toThrow('Unsupported backup storage layout')
    expect(deactivate).not.toHaveBeenCalled()
    const backup = await service.createDataBackupZip(join(root, 'current.zip'))
    const { extractZipArchive } = await import('./zipArchive')
    const { backupArchiveLimits } = await import('./backupArchive')
    const rawArchive = await extractZipArchive(backup.path, join(root, 'inspect-raw'), backupArchiveLimits)
    expect([...rawArchive.entryNames].some(name => name.startsWith('runtimes/'))).toBe(false)
    const { extractBackupArchive } = await import('./backupArchive')
    const extracted = await extractBackupArchive(backup.path, join(root, 'inspect'))
    for (const name of residues) expect(extracted.entryNames.has(name)).toBe(false)
    await service.restoreDataBackupZip(backup.path)
    for (const name of residues) expect(await readFile(join(dataRoot, name), 'utf8')).toBe('old data')
    const interrupted = join(root, '.anas-restore-data-old', 'transaction.json')
    await writeText(interrupted, '{old journal that must not be interpreted}')
    expect(await service.recoverInterruptedDataRestore()).toBe(false)
    expect(await readFile(interrupted, 'utf8')).toContain('old journal')
  })

  it('round trips closed conversation databases, attachments, recovery evidence, tool results and memory together', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const service = await loadBackupService(dataRoot, undefined)
    const { AgentStorage } = await import('./agent/agentStorage')
    const { saveToolResultFile } = await import('./agent/toolResultFile')
    const { archiveAgentAttachments } = await import('./agent/agentAttachmentStore')
    let storage = AgentStorage.openNative(dataRoot)
    try {
      const thread = storage.createThread({ title: 'Backed up conversation' })
      const database = storage.conversationForThread(thread.id)
      const source = join(root, 'source.txt')
      await writeText(source, 'attachment text')
      const archived = await archiveAgentAttachments([{ path: source, name: 'source.txt', size: 15,
        mimeType: 'text/plain', kind: 'text', contextPolicy: 'conversation' }],
        { threadId: thread.id, runId: 'run', messageId: 'run:input' }, join(dataRoot, 'db/projects/default-workspace/conversations', thread.id, 'attachments'))
      database.runs.createRun({ threadId: thread.id, runId: 'run', operation: 'agent', attachments: archived,
        message: { id: 'run:input', value: { id: 'run:input', kind: 'user', content: [{ type: 'text', text: 'Saved input' }], context: { runId: 'run' } } } })
      await legacyMemory(storage.memoryStore).saveMemory({ scope: 'global', kind: 'fact', content: 'Keep memory', keywords: [], importance: 3 }, { origin: 'user' })
      await writeText(join(dataRoot, 'db/MEMORY.md'), '- Preserve published preferences')
      storage.preferences.enqueue({ threadId: thread.id, projectId: thread.projectId, title: 'Pending preferences',
        sourceRevision: 'snapshot', lastRecordId: 'source', input: '[]', trigger: 'test' })
      const result = await saveToolResultFile('full tool result', database.resources.toolResultsRoot)
      const recovery = join(database.resources.fileEditStore.root, 'evidence.txt')
      await writeText(recovery, 'retained recovery evidence')
      await writeText(join(join(dataRoot, 'tmp', thread.id), 'message_edit', 'draft.txt'), 'not in backup')
      const sharedDocuments = { 'db/projects/state.json': 'saved project metadata', 'db/input_history.json': 'saved input history',
        'config/settings.json': JSON.stringify({ version: 0, profile: { assistant: { icon_choice: { type: 'image', data: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=', svg_transform: { crop: { x: 0, y: -50, width: 100, height: 200 }, rotation: 0 } } } } }),
        'config/assets/avatar-source.png': 'saved avatar source', 'config/assets/avatar-transform.json': '{"version":0}',
        'db/plugins/test-plugin/state.json': '{"version":0,"values":{"draft":"saved plugin data"}}' }
      for (const [name, content] of Object.entries(sharedDocuments)) await writeText(join(dataRoot, name), content)
      for (const name of configFileNames.filter(name => name !== 'settings.json')) await writeText(join(dataRoot, 'config', name), name === 'tools.json'
        ? '{"version":0,"order":[],"external_directories":[]}' : '{}')
      storage.close()
      const backup = await service.createDataBackupZip(join(root, 'closed.zip'))
      const { extractBackupArchive } = await import('./backupArchive')
      const extracted = await extractBackupArchive(backup.path, join(root, 'inspect'))
      expect([...extracted.entryNames].some(name => /-(wal|shm|journal)$/.test(name) || name.startsWith('tmp/'))).toBe(false)
      await rm(join(dataRoot, 'db'), { recursive: true })
      await rm(join(dataRoot, 'config', 'assets'), { recursive: true })
      await service.restoreDataBackupZip(backup.path)
      for (const [name, content] of Object.entries(sharedDocuments)) expect(await readFile(join(dataRoot, name), 'utf8')).toBe(content)
      storage = AgentStorage.openNative(dataRoot)
      expect(storage.listThreads().map(item => item.title)).toEqual(['Backed up conversation'])
      expect((await legacyMemory(storage.memoryStore).searchMemories({ scope: 'global' })).total).toBe(1)
      expect(storage.preferences.read({ kind: 'global' }).content).toBe('- Preserve published preferences')
      expect(storage.preferences.jobs()).toEqual([expect.objectContaining({ stage: 'pending', title: 'Pending preferences' })])
      const restored = storage.conversationForThread(thread.id)
      expect(await readFile(restored.resources.listAttachmentsForMessages(thread.id, ['run:input'])[0].path, 'utf8')).toBe('attachment text')
      expect(await readFile(result, 'utf8')).toBe('full tool result')
      expect(await readFile(recovery, 'utf8')).toBe('retained recovery evidence')
    } finally { storage.close() }
  })

  it('rejects a legacy execution backup without replacing current data or rewriting the archive', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const service = await loadBackupService(dataRoot, 'real')
    const { AgentStorage } = await import('./agent/agentStorage')
    await cp(join(process.cwd(), 'data/config'), join(dataRoot, 'config'), { recursive: true })
    const catalog = readFrozenStorage<{ thread: { id: string } }>('legacy-catalog')
    const conversation = readFrozenStorage<{ thread: { id: string } }>('legacy-conversation')
    const directory = join(dataRoot, 'db/projects/default-workspace/conversations', catalog.metadata.thread.id)
    await mkdir(directory, { recursive: true })
    await writeFile(join(dataRoot, 'db/catalog.sqlite'), catalog.bytes)
    await writeFile(join(directory, 'conversation.sqlite'), conversation.bytes)
    const backup = await service.createDataBackupZip(join(root, 'legacy.zip'))
    const archive = await readFile(backup.path)
    await rm(join(dataRoot, 'db'), { recursive: true })
    const storage = AgentStorage.openNative(dataRoot)
    storage.createThread({ title: 'Keep current data' }); storage.close()
    const current = await readFile(join(dataRoot, 'db/catalog.sqlite'))
    const config = await readFile(join(dataRoot, 'config/models.json'))
    await expect(service.restoreDataBackupZip(backup.path)).rejects.toThrow('Unsupported')
    expect(await readFile(join(dataRoot, 'db/catalog.sqlite'))).toEqual(current)
    expect(await readFile(join(dataRoot, 'config/models.json'))).toEqual(config)
    expect(await readFile(backup.path)).toEqual(archive)
  }, 15_000)

  it.each([true, false])('restores current queued records without requiring attachment files (available=%s)', async available => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const service = await loadBackupService(dataRoot, 'real')
    await cp(join(process.cwd(), 'data/config'), join(dataRoot, 'config'), { recursive: true })
    const { AgentStorage } = await import('./agent/agentStorage')
    const { archiveAgentAttachments } = await import('./agent/agentAttachmentStore')
    const { getAgentAttachmentsDir } = await import('./config/dataDir')
    const storage = AgentStorage.openNative(dataRoot), thread = storage.createThread({ title: 'Current backup' })
    const source = join(root, 'notes.txt')
    await writeText(source, 'Old attachment content')
    const archived = await archiveAgentAttachments([{ path: source, sourcePath: source, name: 'notes.txt', kind: 'text', mimeType: 'text/plain',
      size: 22, contextPolicy: 'conversation' }], { threadId: thread.id, runId: 'queued', messageId: 'queued' }, getAgentAttachmentsDir(thread.id, dataRoot))
    storage.conversationForThread(thread.id).queue.createQueuedInput({ id: 'queued', threadId: thread.id, text: 'Keep queue' }, archived)
    storage.close()
    if (!available) await rm(archived[0].artifact.path)
    const backup = await service.createDataBackupZip(join(root, 'current.zip')), bytes = await readFile(backup.path)
    await service.restoreDataBackupZip(backup.path)
    expect(await readFile(backup.path)).toEqual(bytes)
    const restored = AgentStorage.openNative(dataRoot)
    try {
      expect(restored.listThreads()[0].title).toBe('Current backup')
      const queued = restored.conversationForThread(thread.id).queue.listQueuedInputs()[0]
      expect(queued.attachments[0].name).toBe('notes.txt')
      expect(queued.attachments[0].sourcePath).toBe(source)
      if (available) expect(await readFile(queued.attachments[0].path, 'utf8')).toBe('Old attachment content')
      else expect(queued.attachments[0].skippedReason).toBe('Queued attachment is no longer available.')
    } finally { restored.close() }
  })

  it.each([
    ['config/skills.json', '{invalid'],
    ['config/skills.json', '{"version":0}'],
    ['config/tools.json', '{"version":0}'],
    ['config/plugins.json', '{"version":42}'],
    ['config/models.json', '{invalid'],
    ['config/mcps.json', '{invalid'],
    ['config/settings.json', '{invalid'],
    ['config/subagents.json', '{"version":42}'],
    ['config/experts.json', '{"version":42}'],
    ['db/input_history.json', '{"items":false}'],
    ['db/projects/state.json', '{}'],
    ['db/projects/sample/project.json', '{}']
  ])('protects an existing backup from invalid %s (%s) without blocking recovery', async (path, damage) => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const service = await loadBackupService(dataRoot, 'real')
    await cp(join(process.cwd(), 'data/config'), join(dataRoot, 'config'), { recursive: true })
    const archive = join(root, 'good.zip')
    await service.createDataBackupZip(archive)
    const good = await readFile(archive)
    await writeText(join(dataRoot, path), damage)
    const relativePath = path.startsWith('db/projects/') ? 'db/projects' : path
    await expect(service.createDataBackupZip(archive)).rejects.toMatchObject({ relativePath })
    expect((await readFile(archive)).equals(good)).toBe(true)
    expect(await readFile(join(dataRoot, path), 'utf8')).toBe(damage)
    expect(await readdir(join(dataRoot, 'tmp'))).toEqual([])
    const restored = await service.restoreDataBackupZip(archive)
    const { extractBackupArchive } = await import('./backupArchive')
    const copy = join(root, 'preserved')
    await extractBackupArchive(restored.preRestoreBackupPath, copy)
    expect(await readFile(join(copy, path), 'utf8')).toBe(damage)
  })

  it.each(['file', 'conversation'] as const)('catches a missing project definition identified by a %s before replacing the ZIP', async kind => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const service = await loadBackupService(dataRoot, 'real')
    await cp(join(process.cwd(), 'data/config'), join(dataRoot, 'config'), { recursive: true })
    const projects = join(dataRoot, 'db/projects')
    const state = join(projects, 'state.json')
    await writeProjectFixture(dataRoot, { version: 0, projects: [{ ...projectDefaults, capabilities,
      id: DEFAULT_WORKSPACE_PROJECT_ID, name: 'Default', pinned: false, collapsed: false, sourceFolders: [],
      restrict_subagents: false, createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z' }] })
    await writeText(join(projects, 'notes'), 'This file is unrelated.')
    await writeText(join(projects, 'extra/conversations/draft/notes.txt'), 'No conversation here.')
    const archive = join(root, 'good.zip')
    await service.createDataBackupZip(archive)
    const good = await readFile(archive)
    if (kind === 'file') {
      const current = JSON.parse(await readFile(state, 'utf8'))
      current.projects.push({ id: 'notes' })
      await writeText(state, JSON.stringify(current))
    } else await writeText(join(projects, 'extra/conversations/draft/conversation.sqlite'), 'unregistered material')
    await expect(service.createDataBackupZip(archive)).rejects.toMatchObject({ relativePath: 'db/projects' })
    expect((await readFile(archive)).equals(good)).toBe(true)
    const restored = await service.restoreDataBackupZip(archive)
    expect(await readFile(join(projects, 'notes'), 'utf8')).toBe('This file is unrelated.')
    const { extractBackupArchive } = await import('./backupArchive')
    const copy = join(root, 'preserved')
    await extractBackupArchive(restored.preRestoreBackupPath, copy)
    if (kind === 'conversation') {
      expect(await readFile(join(copy, 'db/projects/extra/conversations/draft/conversation.sqlite'), 'utf8')).toBe('unregistered material')
    } else expect(JSON.parse(await readFile(join(copy, 'db/projects/state.json'), 'utf8')).projects).toContainEqual({ id: 'notes' })
  })

  it.each([
    ['db/projects/default-workspace/conversations', 'file'],
    ['db/projects', 'link'],
    ['db', 'link'],
    ['db', 'external link'],
    ['db/projects', 'dangling link'],
    ['db/projects/default-workspace/conversations', 'external link'],
    ['db/projects/default-workspace/conversations', 'excluded link'],
    ['db/catalog.sqlite', 'external link'],
    ['db/memory.sqlite', 'dangling link'],
    ['tools', 'external link'],
    ['db/catalog.sqlite', 'directory'],
    ['db/memory.sqlite', 'directory']
  ])('keeps the good ZIP when %s has been replaced with a %s', async (path, kind) => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const service = await loadBackupService(dataRoot, 'real')
    await cp(join(process.cwd(), 'data/config'), join(dataRoot, 'config'), { recursive: true })
    const archive = join(root, 'good.zip')
    await service.createDataBackupZip(archive)
    const good = await readFile(archive)
    const entry = join(dataRoot, path)
    if (kind === 'directory') await mkdir(entry, { recursive: true })
    else if (kind.endsWith('link')) {
      const alternate = join(kind === 'link' ? dataRoot : kind === 'excluded link' ? join(dataRoot, 'tmp') : root, 'alternate')
      await mkdir(dirname(entry), { recursive: true })
      await mkdir(alternate)
      await symlink(alternate, entry, process.platform === 'win32' ? 'junction' : 'dir')
      if (kind === 'dangling link') await rm(alternate, { recursive: true })
    } else await writeText(entry, 'not a directory')
    await expect(service.createDataBackupZip(archive)).rejects.toMatchObject({ relativePath: path })
    expect((await readFile(archive)).equals(good)).toBe(true)
    expect(await readdir(join(dataRoot, 'tmp'))).toEqual(kind === 'excluded link' ? ['alternate'] : [])
    const { validateRestoredDataDirectory } = await import('./dataRestoreValidation')
    await expect(validateRestoredDataDirectory(dataRoot)).rejects.toMatchObject({ relativePath: path })
  })

  it('protects a registered project without following unrelated links or blocking a restore', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const service = await loadBackupService(dataRoot, 'real')
    await cp(join(process.cwd(), 'data/config'), join(dataRoot, 'config'), { recursive: true })
    await writeProjectFixture(dataRoot, { version: 0, projects: [DEFAULT_WORKSPACE_PROJECT_ID, 'work'].map(id => ({
      ...projectDefaults, capabilities, id, name: id, pinned: false, collapsed: false, sourceFolders: [],
      restrict_subagents: false, createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z'
    })) })
    const projects = join(dataRoot, 'db/projects'), outside = join(root, 'outside')
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    await writeText(join(outside, 'notes.txt'), 'outside the backup')
    await symlink(outside, join(projects, 'unrelated'), linkType)
    await mkdir(join(dataRoot, 'tools/example'), { recursive: true })
    await symlink(outside, join(dataRoot, 'tools/example/resources'), linkType)
    const archive = join(root, 'good.zip')
    await service.createDataBackupZip(archive)
    const good = await readFile(archive)
    nativeFs.renameSync(join(projects, 'work'), join(outside, 'work'))
    await symlink(join(outside, 'work'), join(projects, 'work'), linkType)
    await expect(service.createDataBackupZip(archive)).rejects.toMatchObject({ relativePath: 'db/projects' })
    expect((await readFile(archive)).equals(good)).toBe(true)
    await service.restoreDataBackupZip(archive)
    expect((await lstat(join(projects, 'work'))).isDirectory()).toBe(true)
    await expect(lstat(join(projects, 'unrelated'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(join(dataRoot, 'tools/example/resources'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(outside, 'notes.txt'), 'utf8')).toBe('outside the backup')
    expect(await readFile(join(outside, 'work/project.json'))).toEqual(await readFile(join(projects, 'work/project.json')))
  })

  it.for(['db/input_history.json', 'db/projects/state.json', 'db/projects/example/project.json',
    'db/projects/default-workspace/conversations/one/conversation.sqlite', 'config/plugins.json', 'config/experts.json'])(
    'distinguishes a missing file from an omitted link at %s', async (path, { skip }) => {
      const root = await temporaryDirectory(), dataRoot = join(root, 'data')
      const service = await loadBackupService(dataRoot, 'real')
      await cp(join(process.cwd(), 'data/config'), join(dataRoot, 'config'), { recursive: true })
      const target = join(root, 'external.json'), entry = join(dataRoot, path)
      await rm(entry, { force: true })
      await mkdir(dirname(entry), { recursive: true })
      await writeText(target, 'external data')
      const archive = join(root, 'good.zip')
      await service.createDataBackupZip(archive)
      const good = await readFile(archive)
      try { await symlink(target, entry, 'file') } catch (error) {
        if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return skip('File symlink privilege unavailable')
        throw error
      }
      await expect(service.createDataBackupZip(archive)).rejects.toMatchObject({ relativePath: path })
      expect((await readFile(archive)).equals(good)).toBe(true)
      expect((await lstat(entry)).isSymbolicLink()).toBe(true)
      expect(await readFile(target, 'utf8')).toBe('external data')
    })

  it('rejects an export missing a required file and accepts absent optional registrations', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const service = await loadBackupService(dataRoot, 'real')
    await cp(join(process.cwd(), 'data/config'), join(dataRoot, 'config'), { recursive: true })
    for (const file of ['experts.json', 'plugins.json']) await rm(join(dataRoot, 'config', file), { force: true })
    const archive = join(root, 'good.zip')
    await service.createDataBackupZip(archive)
    const good = await readFile(archive)
    await rm(join(dataRoot, 'config/subagents.json'))
    await expect(service.createDataBackupZip(archive)).rejects.toThrow('missing config/subagents.json')
    expect((await readFile(archive)).equals(good)).toBe(true)
  })

  it.each(['missing', 'mismatched', 'unterminated'] as const)('keeps the previous ZIP when a user skill definition is %s and still preserves damaged data before restore', async damage => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const service = await loadBackupService(dataRoot, 'real')
    await cp(join(process.cwd(), 'data/config'), join(dataRoot, 'config'), { recursive: true })
    const file = join(dataRoot, 'skills', 'guide', 'SKILL.md')
    const valid = '---\nname: guide\ndescription: Guide\n---\nDo the work.'
    await writeText(file, valid)
    const { path } = await service.createDataBackupZip(join(root, 'backup.zip'))
    const original = await readFile(path)
    const damaged = damage === 'unterminated'
      ? '---\nname: guide\ndescription: '.padEnd(1024 * 1024 - 4, 'x') + '\n---not-a-delimiter'
      : valid.replace('name: guide', 'name: other')
    if (damage === 'missing') await rm(file)
    else await writeText(file, damaged)
    const notes = join(dataRoot, 'skills', 'guide', 'notes.txt')
    await writeText(notes, 'Keep this work')
    await expect(service.createDataBackupZip(path)).rejects.toThrow(/guide/)
    expect(await readFile(path)).toEqual(original)
    expect(await readdir(join(dataRoot, 'tmp'))).toEqual([])
    const restored = await service.restoreDataBackupZip(path)
    expect(await readFile(file, 'utf8')).toBe(valid)
    const { extractBackupArchive } = await import('./backupArchive')
    const copy = join(root, 'preserved')
    await extractBackupArchive(restored.preRestoreBackupPath, copy)
    expect(await readFile(join(copy, 'skills/guide/notes.txt'), 'utf8')).toBe('Keep this work')
    const preserved = join(copy, 'skills/guide/SKILL.md')
    if (damage === 'missing') await expect(stat(preserved)).rejects.toMatchObject({ code: 'ENOENT' })
    else expect(await readFile(preserved, 'utf8')).toBe(damaged)
  })

  it('checks the skill file actually included in the archive when a link points outside the backup', async ({ skip }) => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const service = await loadBackupService(dataRoot, 'real')
    await cp(join(process.cwd(), 'data/config'), join(dataRoot, 'config'), { recursive: true })
    const file = join(dataRoot, 'skills/guide/SKILL.md'), target = join(root, 'guide.md')
    const archive = join(root, 'backup.zip')
    await writeText(target, '---\nname: guide\ndescription: Guide\n---\nInstructions')
    await mkdir(dirname(file), { recursive: true })
    try { await symlink(target, file, 'file') } catch (error) {
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return skip('File symlink privilege unavailable')
      throw error
    }
    await expect(service.createDataBackupZip(archive)).rejects.toThrow(/guide/)
    await expect(stat(archive)).rejects.toMatchObject({ code: 'ENOENT' })
    await rm(file)
    // The linked document needs its contents even in a location normally checked only for presence.
    const internal = join(dataRoot, 'db/projects/guide')
    await cp(target, internal)
    await symlink(internal, file, 'file')
    await expect(service.createDataBackupZip(archive)).resolves.toMatchObject({ path: archive })
  })

  it('round-trips empty and oversized skill bodies verbatim in ordinary and pre-restore backups', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const service = await loadBackupService(dataRoot, 'real')
    await cp(join(process.cwd(), 'data/config'), join(dataRoot, 'config'), { recursive: true })
    const file = join(dataRoot, 'skills', 'draft', 'SKILL.md')
    const header = '---\r\nname: draft\r\ndescription: Work in progress\r\n---\r\n'
    const incomplete = header + '\r\n  \t\r\n'
    const readme = join(dataRoot, 'skills/README.md')
    const large = join(dataRoot, 'skills/large/SKILL.md')
    const oversized = header.replace('name: draft', 'name: large') + 'x'.repeat(1024 * 1024)
    await writeText(large, oversized)
    await writeText(readme, 'Notes for contributors')
    await writeText(file, incomplete)
    const backup = await service.createDataBackupZip(join(root, 'draft.zip'))
    await rm(readme)
    await writeText(large, oversized + 'edited')
    await writeText(file, header)
    const restored = await service.restoreDataBackupZip(backup.path)
    expect(await readFile(readme, 'utf8')).toBe('Notes for contributors')
    expect(await readFile(large, 'utf8')).toBe(oversized)
    expect(await readFile(file, 'utf8')).toBe(incomplete)
    await service.restoreDataBackupZip(restored.preRestoreBackupPath)
    expect(await readFile(large, 'utf8')).toBe(oversized + 'edited')
    expect(await readFile(file, 'utf8')).toBe(header)
  })

  it('rejects a v3 archive before stopping runtime or changing live data and preserves the archive', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const service = await loadBackupService(dataRoot, 'real')
    await cp(join(process.cwd(), 'data/config'), join(dataRoot, 'config'), { recursive: true })
    const { AgentStorage } = await import('./agent/agentStorage')
    const { getAgentConversationDatabaseFile } = await import('./config/dataDir')
    const storage = AgentStorage.openNative(dataRoot), thread = storage.createThread({ title: 'Keep live data' })
    storage.close()
    const current = await service.createDataBackupZip(join(root, 'current.zip'))
    const staged = join(root, 'old'), { extractBackupArchive } = await import('./backupArchive')
    const { entryNames } = await extractBackupArchive(current.path, staged)
    const Database = (await import('better-sqlite3')).default
    const database = new Database(getAgentConversationDatabaseFile(thread.id, staged))
    try { database.exec('ALTER TABLE agent_attachments DROP COLUMN source_path; ALTER TABLE agent_queued_attachments DROP COLUMN source_path; PRAGMA user_version=3') }
    finally { database.close() }
    const archive = join(root, 'v3.zip')
    await writeZip(archive, await Promise.all([...entryNames].filter(name => name !== backupManifestFileName).map(async name => ({
      name, ...(name.endsWith('/') ? {} : { data: await readFile(join(staged, name)) })
    }))))
    const files = [archive, getAgentConversationDatabaseFile(thread.id, dataRoot), join(dataRoot, 'db/catalog.sqlite')]
    const before = await Promise.all(files.map(file => readFile(file))), deactivate = vi.fn(), activate = vi.fn()
    await expect(service.restoreDataBackupZip(archive, { deactivate, activate })).rejects.toThrow('Unsupported native conversation database version')
    expect(deactivate).not.toHaveBeenCalled()
    expect(activate).not.toHaveBeenCalled()
    expect(await Promise.all(files.map(file => readFile(file)))).toEqual(before)
  })

  it('uses the archived catalog WAL to locate conversations without changing live database files', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const service = await loadBackupService(dataRoot, 'real')
    const { AgentStorage } = await import('./agent/agentStorage')
    const Database = (await import('better-sqlite3')).default
    await cp(join(process.cwd(), 'data/config'), join(dataRoot, 'config'), { recursive: true })
    const storage = AgentStorage.openNative(dataRoot)
    const thread = storage.createThread()
    storage.close()
    const archive = join(root, 'good.zip')
    await service.createDataBackupZip(archive)
    const good = await readFile(archive)
    const file = join(dataRoot, 'db/catalog.sqlite')
    const db = new Database(file)
    try {
      db.pragma('journal_mode=WAL')
      db.pragma('wal_autocheckpoint=0')
      db.prepare('UPDATE agent_conversations SET project_id=? WHERE id=?').run('changed', thread.id)
      const original = await readFile(file), wal = await readFile(file + '-wal')
      await expect(service.createDataBackupZip(archive)).rejects.toMatchObject({
        relativePath: `db/projects/changed/conversations/${thread.id}`
      })
      expect((await readFile(archive)).equals(good)).toBe(true)
      expect((await readFile(file)).equals(original)).toBe(true)
      expect((await readFile(file + '-wal')).equals(wal)).toBe(true)
    } finally { db.close() }
  })

  it.each(['catalog.sqlite-wal', 'memory.sqlite-shm', 'conversation.sqlite-journal'])(
    'rejects a linked %s during backup, restore and normal database access', async name => {
      const root = await temporaryDirectory(), dataRoot = join(root, 'data')
      const service = await loadBackupService(dataRoot, 'real')
      const { AgentStorage } = await import('./agent/agentStorage')
      const { validateRestoredDataDirectory } = await import('./dataRestoreValidation')
      await cp(join(process.cwd(), 'data/config'), join(dataRoot, 'config'), { recursive: true })
      const storage = AgentStorage.openNative(dataRoot)
      const thread = storage.createThread()
      storage.close()
      const archive = join(root, 'good.zip')
      await service.createDataBackupZip(archive)
      const good = await readFile(archive)
      const conversation = name.startsWith('conversation.')
      const relativePath = conversation ? `db/projects/default-workspace/conversations/${thread.id}/${name}` : `db/${name}`
      const outside = join(root, 'external')
      await writeText(join(outside, 'keep'), 'untouched')
      await symlink(outside, join(dataRoot, relativePath), process.platform === 'win32' ? 'junction' : 'dir')
      await expect(service.createDataBackupZip(archive)).rejects.toMatchObject({ relativePath })
      expect((await readFile(archive)).equals(good)).toBe(true)
      await expect(validateRestoredDataDirectory(dataRoot)).rejects.toMatchObject({ relativePath })
      expect(() => {
        const current = AgentStorage.openNative(dataRoot)
        try { current.openConversation(thread.id) } finally { current.close() }
      }).toThrow('regular file')
      expect(await readFile(join(outside, 'keep'), 'utf8')).toBe('untouched')
    })

  it.for(['external folder', 'internal folder', 'file', 'database directory', 'database link', 'missing database'])(
    'protects a previous backup against invalid registered conversation storage (%s)', async (kind, { skip }) => {
      const root = await temporaryDirectory(), dataRoot = join(root, 'data')
      const service = await loadBackupService(dataRoot, 'real')
      const { AgentStorage } = await import('./agent/agentStorage')
      await cp(join(process.cwd(), 'data/config'), join(dataRoot, 'config'), { recursive: true })
      const storage = AgentStorage.openNative(dataRoot)
      const first = storage.createThread({ title: 'Healthy conversation' })
      const second = storage.createThread({ title: 'Another conversation' })
      storage.close()
      const conversations = 'db/projects/default-workspace/conversations'
      const folder = join(dataRoot, conversations)
      const id = [first.id, second.id].sort()[1]
      const original = join(folder, id), database = join(original, 'conversation.sqlite')
      const old = await readFile(database)
      const linkType = process.platform === 'win32' ? 'junction' : 'dir'
      await mkdir(join(root, 'outside'))
      await symlink(join(root, 'outside'), join(folder, 'unrelated'), linkType)
      await writeText(join(folder, 'notes'), 'Not a conversation')
      const archive = join(root, 'good.zip')
      await service.createDataBackupZip(archive)
      const good = await readFile(archive)
      const dbDamage = kind.includes('database')
      const moved = join(kind === 'internal folder' || kind === 'database link' ? dataRoot : root, 'moved')
      nativeFs.renameSync(dbDamage ? database : original, moved)
      if (kind === 'database directory') await mkdir(database)
      if (kind === 'database link') {
        try { await symlink(moved, database, 'file') } catch (error) {
          if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return skip('File symlink privilege unavailable')
          throw error
        }
      }
      if (kind === 'file') await writeText(original, 'not a directory')
      if (kind.endsWith('folder')) await symlink(moved, original, linkType)
      const relativePath = `${conversations}/${id}${dbDamage ? '/conversation.sqlite' : ''}`
      await expect(service.createDataBackupZip(archive)).rejects.toMatchObject({ relativePath })
      expect((await readFile(archive)).equals(good)).toBe(true)
      expect((await readFile(dbDamage ? moved : join(moved, 'conversation.sqlite'))).equals(old)).toBe(true)
      await service.restoreDataBackupZip(archive)
      expect((await readFile(database)).equals(old)).toBe(true)
    })

  it('preserves unregistered conversation material in the backup and on disk', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const service = await loadBackupService(dataRoot, 'real')
    const { AgentStorage } = await import('./agent/agentStorage')
    await cp(join(process.cwd(), 'data/config'), join(dataRoot, 'config'), { recursive: true })
    const storage = AgentStorage.openNative(dataRoot)
    try {
      storage.createThread({ title: 'Keep registered conversation' })
      // Exit can occur between opening the database and publishing catalog membership.
      storage.openConversation('unfinished-creation', { create: true })
    } finally { storage.close() }
    const abandoned = join(dataRoot, 'db/projects/default-workspace/conversations/unfinished-creation')
    const original = await readFile(join(abandoned, 'conversation.sqlite'))
    await writeText(join(abandoned, 'attachments/content.txt'), 'unregistered material')

    const backup = await service.createDataBackupZip(join(root, 'backup.zip'))
    const { extractBackupArchive } = await import('./backupArchive')
    const destination = join(root, 'restored')
    const extracted = await extractBackupArchive(backup.path, destination)
    expect([...extracted.entryNames].some(name => name.includes('unfinished-creation'))).toBe(true)
    expect(await readFile(join(destination, 'db/projects/default-workspace/conversations/unfinished-creation/conversation.sqlite'))).toEqual(original)
    // Unregistered databases remain repair material, not automatically adopted conversations.
    const { validateRestoredDataDirectory } = await import('./dataRestoreValidation')
    await expect(validateRestoredDataDirectory(destination)).rejects.toThrow('Unexpected conversation storage entry')
    expect([...extracted.entryNames].some(name => name.startsWith('subagents/'))).toBe(false)
    expect(await readFile(join(abandoned, 'conversation.sqlite'))).toEqual(original)
    expect(await readFile(join(abandoned, 'attachments/content.txt'), 'utf8')).toBe('unregistered material')
  })

  it.each([false, true])('rolls back a partial project repair, including a retry after rollback failure: %s', async failRollback => {
    const root = await temporaryDirectory(), data = join(root, 'data')
    await writeText(join(data, 'db/projects/state.json'), 'old projects')
    await writeText(join(data, 'db/catalog.sqlite'), 'old catalog')
    const preservedFiles = ['db/projects/default-workspace/conversations/first/conversation.sqlite', 'db/projects/default-workspace/conversations/first/tool_results/result.txt',
      'db/plugins/test-plugin/state.json', 'db/input_history.json', 'conversations/obsolete/conversation.sqlite']
    for (const name of preservedFiles) await writeText(join(data, name), `original ${name}`)
    await writeText(join(data, 'config/settings.json'), 'untouched config')
    let failing = true
    const service = await loadBackupService(data, undefined, (source, target) => failing && (
      (source.includes(`${sep}staged${sep}`) && target === join(data, 'db'))
      || (failRollback && source.includes(`${sep}previous${sep}`) && target === join(data, 'db'))
    ))
    let preserved = false
    await expect(service.replaceProjectData(data, async staged => {
      await writeText(join(staged, 'db/projects/state.json'), 'repaired projects')
      await writeText(join(staged, 'db/catalog.sqlite'), 'repaired catalog')
      await writeText(join(staged, 'db/projects/default-workspace/conversations/first/conversation.sqlite'), 'repaired conversation')
      return async () => { expect(preserved).toBe(true) }
    }, async () => {
      expect(await readFile(join(data, 'db/projects/state.json'), 'utf8')).toBe('old projects')
      preserved = true
      return '/preserved'
    })).rejects.toThrow(failRollback ? 'could not be rolled back' : 'injected rename failure')
    failing = false
    expect(await service.recoverInterruptedDataRestore()).toBe(failRollback)
    expect(await readFile(join(data, 'db/projects/state.json'), 'utf8')).toBe('old projects')
    expect(await readFile(join(data, 'db/catalog.sqlite'), 'utf8')).toBe('old catalog')
    for (const name of preservedFiles) expect(await readFile(join(data, name), 'utf8')).toBe(`original ${name}`)
    expect(await readFile(join(data, 'config/settings.json'), 'utf8')).toBe('untouched config')
    expect((await readdir(root)).filter(name => name.startsWith('.anas-restore-v4-'))).toEqual([])
  })

  it.for([false, true])('round trips tool packages, resources and selections (links: %s)', async (withLinks, { skip }) => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    const files = new Map<string, Buffer>()
    for (const name of configFileNames) files.set(`config/${name}`, await readFile(join(process.cwd(), 'data/config', name)))
    const toolId = 'user:example-read-text-raw'
    files.set('config/tools.json', Buffer.from(JSON.stringify({ version: 0, order: [toolId], external_directories: [] })))
    const capabilities = JSON.parse(files.get('config/capabilities.json')!.toString())
    capabilities.custom_tools = { project: false, entries: [toolId] }
    files.set('config/capabilities.json', Buffer.from(JSON.stringify(capabilities)))
    for (const name of ['TOOL.json', 'scripts/run.py', 'README.md']) {
      files.set(`tools/read_text_raw/${name}`, await readFile(join(process.cwd(), 'data/examples/tools/read_text_raw', name)))
    }
    files.set('tools/read_text_raw/resources/sample.bin', Buffer.from([0, 1, 255, 13, 10]))
    files.set('tools/read_text_raw/scripts/entry.sh', Buffer.from('#!/bin/sh\nprintf "restored tool"\n'))
    files.set('examples/tools/read_text_raw/TOOL.json', files.get('tools/read_text_raw/TOOL.json')!)
    for (const [name, content] of files) {
      await mkdir(dirname(join(dataRoot, name)), { recursive: true })
      await writeFile(join(dataRoot, name), content)
    }
    const executablePath = join(dataRoot, 'tools/read_text_raw/scripts/entry.sh')
    await chmod(executablePath, 0o750)
    const emptyResource = join(dataRoot, 'tools/read_text_raw/resources/empty')
    await mkdir(emptyResource)
    const links = withLinks ? ['tools/read_text_raw/run', 'tools/read_text_raw/run_alias', 'tools/read_text_raw/resources_alias', 'tools/read_text_raw/self'] : []
    if (links.length) {
      try {
        await symlink(executablePath, join(dataRoot, links[0]), 'file')
      } catch (error) {
        if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) {
          return skip('Windows file symlink creation requires Developer Mode or the symlink privilege')
        }
        throw error
      }
      await symlink('run', join(dataRoot, links[1]), 'file')
      await symlink('resources', join(dataRoot, links[2]), 'dir')
      await symlink('.', join(dataRoot, links[3]), 'dir')
      await writeText(join(root, 'external.txt'), 'not part of the backup')
      await symlink(join(root, 'external.txt'), join(dataRoot, 'tools/read_text_raw/external'))
    }
    const service = await loadBackupService(dataRoot)
    const backup = await service.createDataBackupZip(join(root, 'tools.zip'))
    const { extractBackupArchive } = await import('./backupArchive')
    const extractedRoot = join(root, 'extracted')
    const extracted = await extractBackupArchive(backup.path, extractedRoot)
    expect([...extracted.entryNames].sort()).toEqual([backupManifestFileName, ...files.keys(), ...links].sort())
    for (const [name, content] of files) expect(await readFile(join(extractedRoot, name))).toEqual(content)
    await rm(join(dataRoot, 'tools'), { recursive: true })
    await writeText(join(dataRoot, 'tools/new_tool/TOOL.json'), 'new tool after backup')
    await writeText(join(dataRoot, 'config/tools.json'), JSON.stringify({ order: [] }))
    await writeText(join(dataRoot, 'config/capabilities.json'), '{}')
    const result = await service.restoreDataBackupZip(backup.path)
    for (const [name, content] of files) expect(await readFile(join(dataRoot, name))).toEqual(content)
    expect((await stat(emptyResource)).isDirectory()).toBe(true)
    if (process.platform !== 'win32') {
      expect((await stat(executablePath)).mode & 0o777).toBe(0o750)
      expect((await promisify(execFile)(executablePath)).stdout).toBe('restored tool')
      if (withLinks) expect((await promisify(execFile)(join(dataRoot, links[1]))).stdout).toBe('restored tool')
    }
    if (withLinks) {
      for (const link of links) expect((await lstat(join(dataRoot, link))).isSymbolicLink()).toBe(true)
      expect((await readlink(join(dataRoot, links[0]))).replaceAll('\\', '/')).toBe('scripts/entry.sh')
      expect((await readlink(join(dataRoot, links[1]))).replaceAll('\\', '/')).toBe('scripts/entry.sh')
      expect(await readFile(join(dataRoot, links[1]))).toEqual(files.get('tools/read_text_raw/scripts/entry.sh'))
      expect(await readFile(join(dataRoot, links[2], 'sample.bin'))).toEqual(files.get('tools/read_text_raw/resources/sample.bin'))
      expect(await readlink(join(dataRoot, links[3]))).toBe('.')
      expect(await readFile(join(dataRoot, links[3], 'TOOL.json'))).toEqual(files.get('tools/read_text_raw/TOOL.json'))
      await expect(lstat(join(dataRoot, 'tools/read_text_raw/external'))).rejects.toMatchObject({ code: 'ENOENT' })
    }
    await expect(stat(join(dataRoot, 'tools/new_tool'))).rejects.toMatchObject({ code: 'ENOENT' })
    const previousRoot = join(root, 'before-restore')
    await extractBackupArchive(result.preRestoreBackupPath, previousRoot)
    expect(await readFile(join(previousRoot, 'tools/new_tool/TOOL.json'), 'utf8')).toBe('new tool after backup')
  })

  it('round-trips highly compressible data through the normal backup limits', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    await mkdir(dataRoot)
    const bytes = Buffer.alloc(2 * 1024 * 1024)
    await writeFile(join(dataRoot, 'fixture.bin'), bytes)
    const service = await loadBackupService(dataRoot)
    const result = await service.createDataBackupZip(join(root, 'backup.zip'))
    const { extractBackupArchive } = await import('./backupArchive')
    const extracted = join(root, 'restored')
    await extractBackupArchive(result.path, extracted)
    expect((await readFile(join(extracted, 'fixture.bin'))).equals(bytes)).toBe(true)
  })

  it('preserves the previous ZIP and releases its snapshot when a source disappears during export', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const source = join(dataRoot, 'source.txt'), target = join(root, 'backup.zip')
    await writeText(source, 'original')
    const service = await loadBackupService(dataRoot)
    await service.createDataBackupZip(target)
    const original = await readFile(target)
    // Remove the enumerated file before yazl starts streaming file contents.
    const end = ZipFile.prototype.end
    const spy = vi.spyOn(ZipFile.prototype, 'end').mockImplementationOnce(function (this: ZipFile, ...args) {
      nativeFs.unlinkSync(source)
      end.apply(this, args)
    })
    try { await expect(service.createDataBackupZip(target)).rejects.toMatchObject({ code: 'ENOENT' }) }
    finally { spy.mockRestore() }
    expect(await readFile(target)).toEqual(original)
    expect((await readdir(root)).sort()).toEqual(['backup.zip', 'data'])
    await writeText(source, 'retry')
    await service.createDataBackupZip(target)
    const { extractBackupArchive } = await import('./backupArchive')
    const restored = join(root, 'restored')
    await extractBackupArchive(target, restored)
    expect(await readFile(join(restored, 'source.txt'), 'utf8')).toBe('retry')
  })

  it.each([true, false])('keeps the export outcome when cleaning the application temporary directory fails (commit: %s)', async commit => {
    const root = await temporaryDirectory(), data = join(root, 'data'), target = join(root, 'backup.zip')
    await writeText(join(data, 'marker'), 'new')
    await writeZip(target, [{ name: 'marker', data: 'old' }])
    const log = vi.fn()
    vi.doMock('./runtimeLogger', () => ({ runtimeLog: log }))
    vi.doMock('node:fs/promises', async original => ({
      ...await original<typeof import('node:fs/promises')>(),
      rm: async (path: string, options: Parameters<typeof rm>[1]) => {
        if (/[\\/]backup-[a-zA-Z0-9]{6}$/.test(path)) {
          temporaryDirectories.push(path)
          throw Object.assign(new Error('busy temporary directory'), { code: 'EBUSY' })
        }
        await rm(path, options)
      }
    }))
    try {
      const service = await loadBackupService(data, undefined, (_source, dest) => !commit && dest === target ? 'EIO' : false)
      const backup = service.createDataBackupZip(target)
      if (commit) await expect(backup).resolves.toMatchObject({ path: target })
      else await expect(backup).rejects.toMatchObject({ code: 'EIO' })
      expect(log.mock.calls.filter(([level]) => level === 'warn')).toHaveLength(1)
      const { extractBackupArchive } = await import('./backupArchive')
      await extractBackupArchive(target, join(root, 'restored'))
      expect(await readFile(join(root, 'restored/marker'), 'utf8')).toBe(commit ? 'new' : 'old')
    } finally {
      vi.doUnmock('node:fs/promises')
      vi.doUnmock('./runtimeLogger')
    }
  })

  it('resets broken project metadata and all database files together, preserving unrelated data', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    const resetFiles = ['db/projects/state.json', 'db/project-deletion.json', 'db/project-deletion.stage.json',
      'db/catalog.sqlite', 'db/catalog.sqlite-wal', 'db/catalog.sqlite-shm', 'db/catalog.sqlite-journal',
      'db/memory.sqlite', 'db/memory.sqlite-wal', 'db/memory.sqlite-shm', 'db/memory.sqlite-journal',
      'db/projects/default-workspace/conversations/first/conversation.sqlite', 'db/projects/default-workspace/conversations/first/attachments/file.txt',
      'db/projects/default-workspace/conversations/first/file_edits/evidence.txt', 'db/projects/default-workspace/conversations/first/tool_results/result.txt',
      'db/projects/default-workspace/conversations/second/conversation.sqlite', 'db/projects/default-workspace/conversations/second/conversation.sqlite-wal']
    for (const name of resetFiles) await writeText(join(dataRoot, name), `broken ${name}`)
    const untouched = ['db/MEMORY.md', 'db/input_history.json', 'db/plugins/test-plugin/state.json', 'conversations/obsolete/conversation.sqlite',
      'db/projects.json', 'db/conversations/obsolete/conversation.sqlite',
      'projects.json', 'input_history.json', 'config/settings.json', 'skills/test/SKILL.md', 'attachments/example.txt', 'sqlite/unrelated.sqlite']
    for (const name of untouched) await writeText(join(dataRoot, name), 'keep')
    const service = await loadBackupService(dataRoot)
    const { preserveRecoveryData } = await import('./recoveryData')
    const preserved = await service.resetProjectData(() => preserveRecoveryData(dataRoot, root))
    for (const name of resetFiles) {
      await expect(stat(join(dataRoot, name))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await readFile(join(preserved, 'data', name), 'utf8')).toBe(`broken ${name}`)
    }
    for (const name of untouched) expect(await readFile(join(dataRoot, name), 'utf8')).toBe('keep')
    expect(await service.recoverInterruptedDataRestore()).toBe(false)
    const { validateExecutionStorageDirectory } = await import('./executionStorageValidation')
    await expect(validateExecutionStorageDirectory(dataRoot)).resolves.toBeUndefined()
    const { AgentStorage } = await import('./agent/agentStorage')
    const storage = AgentStorage.openNative(dataRoot)
    try { expect(storage.createThread().projectId).toBe(DEFAULT_WORKSPACE_PROJECT_ID) } finally { storage.close() }
  })

  it('resets exactly the previewed execution storage while retaining project definitions and settings', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const projects = JSON.stringify({ version: 0, projects: [{ ...projectDefaults,
      id: DEFAULT_WORKSPACE_PROJECT_ID, name: 'Keep project settings', pinned: false,
      collapsed: false, sourceFolders: ['/keep/source'], capabilities, restrict_subagents: false,
      createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z' }] })
    await writeProjectFixture(dataRoot, JSON.parse(projects))
    await writeText(join(dataRoot, 'db/projects/default-workspace/MEMORY.md'), 'Project preference')
    for (const name of ['db/catalog.sqlite', 'db/catalog.sqlite-wal', 'db/memory.sqlite', 'db/projects/default-workspace/conversations/a/conversation.sqlite']) {
      await writeText(join(dataRoot, name), 'broken database')
    }
    const service = await loadBackupService(dataRoot)
    const { preserveRecoveryData } = await import('./recoveryData')
    const targets = await service.inspectResetTargets(true)
    expect(targets).toEqual([
      { path: join(dataRoot, 'db/catalog.sqlite'), kind: 'file' },
      { path: join(dataRoot, 'db/catalog.sqlite-wal'), kind: 'file' },
      { path: join(dataRoot, 'db/memory.sqlite'), kind: 'file' },
      { path: join(dataRoot, 'db/projects/default-workspace/conversations'), kind: 'directory' }
    ])
    const preserved = await service.resetExecutionData(() => preserveRecoveryData(dataRoot, root), targets)
    for (const target of targets) await expect(stat(target.path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(dataRoot, 'db/projects/default-workspace/MEMORY.md'), 'utf8')).toBe('Project preference')
    expect(await readProjectFixture(dataRoot)).toBe(await readProjectFixture(join(preserved, 'data')))
    expect(JSON.parse(await readProjectFixture(join(preserved, 'data')))).toEqual(JSON.parse(projects))
    expect(await readFile(join(preserved, 'data/db/catalog.sqlite'), 'utf8')).toBe('broken database')
    const { AgentStorage } = await import('./agent/agentStorage')
    const storage = AgentStorage.openNative(dataRoot)
    try { expect(storage.createThread().accessMode).toBe('smart_approval') } finally { storage.close() }
    expect(await readProjectFixture(dataRoot)).toBe(await readProjectFixture(join(preserved, 'data')))
  })

  it('can reset a leftover memory database before the project store is initialized', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    const file = join(dataRoot, 'db/memory.sqlite')
    await writeText(file, 'unusable memory database')
    const service = await loadBackupService(dataRoot)
    const { preserveRecoveryData } = await import('./recoveryData')
    const targets = await service.inspectResetTargets(true)
    expect(targets).toEqual([{ path: file, kind: 'file' }])
    const copy = await service.resetExecutionData(() => preserveRecoveryData(dataRoot, root), targets)
    expect(await readFile(join(copy, 'data/db/memory.sqlite'), 'utf8')).toBe('unusable memory database')
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['before', 'during'])('refuses changed reset targets %s preservation without deleting files', async when => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data')
    await writeText(join(dataRoot, 'db/catalog.sqlite'), 'keep database')
    const service = await loadBackupService(dataRoot)
    const targets = await service.inspectResetTargets(false)
    const add = () => writeText(join(dataRoot, 'db/projects/state.json'), 'keep projects')
    if (when === 'before') await add()
    const preserve = vi.fn(async () => { if (when === 'during') await add(); return '/preserved' })
    await expect(service.resetProjectData(preserve, targets)).rejects.toThrow('file list changed')
    expect(preserve).toHaveBeenCalledTimes(when === 'before' ? 0 : 1)
    expect(await readFile(join(dataRoot, 'db/catalog.sqlite'), 'utf8')).toBe('keep database')
    expect(await readFile(join(dataRoot, 'db/projects/state.json'), 'utf8')).toBe('keep projects')
  })

  it('does not reset projects or database when preservation fails', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    await writeText(join(dataRoot, 'db/projects/state.json'), 'broken projects')
    await writeText(join(dataRoot, 'db/catalog.sqlite'), 'database')
    const service = await loadBackupService(dataRoot)
    await expect(service.resetProjectData(async () => { throw new Error('disk full') })).rejects.toThrow('disk full')
    expect(await readFile(join(dataRoot, 'db/projects/state.json'), 'utf8')).toBe('broken projects')
    expect(await readFile(join(dataRoot, 'db/catalog.sqlite'), 'utf8')).toBe('database')
  })

  it('rolls back catalog and projects if moving the conversation directory fails', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    await writeText(join(dataRoot, 'db/projects/state.json'), 'projects')
    await writeText(join(dataRoot, 'db/catalog.sqlite'), 'catalog')
    await writeText(join(dataRoot, 'db/projects/default-workspace/conversations/first/conversation.sqlite'), 'conversation')
    const service = await loadBackupService(dataRoot, undefined, (source) =>
      source === join(dataRoot, 'db', 'projects'))
    await expect(service.resetProjectData(async () => '/preserved')).rejects.toThrow('injected rename failure')
    expect(await readFile(join(dataRoot, 'db/projects/state.json'), 'utf8')).toBe('projects')
    expect(await readFile(join(dataRoot, 'db/catalog.sqlite'), 'utf8')).toBe('catalog')
    expect(await readFile(join(dataRoot, 'db/projects/default-workspace/conversations/first/conversation.sqlite'), 'utf8')).toBe('conversation')
  })

  it('rolls back the project file if moving the database fails during reset', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    await writeText(join(dataRoot, 'db/projects/state.json'), 'broken projects')
    await writeText(join(dataRoot, 'db/catalog.sqlite'), 'database')
    const service = await loadBackupService(dataRoot, undefined, (source, target) =>
      source === join(dataRoot, 'db/catalog.sqlite') && target.includes(join('previous', 'db', 'catalog.sqlite')))
    await expect(service.resetProjectData(async () => '/preserved')).rejects.toThrow('injected rename failure')
    expect(await readFile(join(dataRoot, 'db/projects/state.json'), 'utf8')).toBe('broken projects')
    expect(await readFile(join(dataRoot, 'db/catalog.sqlite'), 'utf8')).toBe('database')
    expect((await readdir(root)).filter((name) => name.startsWith('.anas-restore'))).toEqual([])
  })

  it('recovers an interrupted project reset using the same transaction journal on next startup', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    const transaction = join(root, '.anas-restore-v4-data-test-reset')
    await writeText(join(transaction, 'previous/db/projects/state.json'), 'old projects')
    await writeText(join(transaction, 'previous/db/catalog.sqlite'), 'old database')
    await mkdir(join(dataRoot, 'db'), { recursive: true })
    await writeText(join(transaction, 'transaction.json'), JSON.stringify({
      version: 0, dataDir: dataRoot, phase: 'swapping',
      previousEntries: ['db/projects', 'db/catalog.sqlite'], installedEntries: []
    }))
    const service = await loadBackupService(dataRoot)
    expect(await service.recoverInterruptedDataRestore()).toBe(true)
    expect(await readFile(join(dataRoot, 'db/projects/state.json'), 'utf8')).toBe('old projects')
    expect(await readFile(join(dataRoot, 'db/catalog.sqlite'), 'utf8')).toBe('old database')
    expect(await service.recoverInterruptedDataRestore()).toBe(false)
  })

  it('rejects linked SQLite directories before preserving or resetting any project data', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    await writeText(join(root, 'external/catalog.sqlite'), 'external database')
    await writeText(join(root, 'external/projects/state.json'), 'projects')
    await mkdir(dataRoot)
    await symlink(join(root, 'external'), join(dataRoot, 'db'), 'junction')
    const service = await loadBackupService(dataRoot)
    const preserve = vi.fn(async () => '/preserved')
    await expect(service.resetProjectData(preserve)).rejects.toThrow('linked or invalid database directory')
    expect(preserve).not.toHaveBeenCalled()
    expect(await readFile(join(dataRoot, 'db/projects/state.json'), 'utf8')).toBe('projects')
    expect(await readFile(join(root, 'external/catalog.sqlite'), 'utf8')).toBe('external database')
  })

  it('rejects damaged reset journals with targets outside the supported data set', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    const transaction = join(root, '.anas-restore-v4-data-test-reset')
    await writeText(join(dataRoot, 'db/projects/state.json'), 'keep')
    await writeText(join(root, 'outside.txt'), 'outside')
    const service = await loadBackupService(dataRoot)
    for (const previousEntries of [['../outside.txt'], ['sqlite/other.sqlite'], ['db', 'db/catalog.sqlite'], ['db/projects', 'db/projects/default-workspace/conversations']]) {
      await writeText(join(transaction, 'transaction.json'), JSON.stringify({
        version: 0, dataDir: dataRoot, phase: 'swapping', previousEntries, installedEntries: []
      }))
      await expect(service.recoverInterruptedDataRestore()).rejects.toThrow('Invalid restore transaction journal')
      expect(await readFile(join(dataRoot, 'db/projects/state.json'), 'utf8')).toBe('keep')
      expect(await readFile(join(root, 'outside.txt'), 'utf8')).toBe('outside')
    }
  })


  it('restores a valid bounded archive only after staging and validation completes', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    const archive = join(root, 'valid.zip')
    await Promise.all([
      writeText(join(dataRoot, 'old.txt'), 'old data'),
      writeText(join(dataRoot, 'log', 'current.log'), 'keep runtime log'),
      ...configFileNames.map((fileName) => (
        writeText(join(dataRoot, 'config', fileName), `old ${fileName}`)
      ))
    ])
    await writeZip(archive, [
      ...configFileNames.map((fileName) => ({
        name: `config/${fileName}`,
        data: fileName === 'tools.json' ? '{"version":0,"order":[],"external_directories":[]}' : `new ${fileName}`
      })),
      { name: 'notes/state.txt', data: 'new state' },
      { name: 'log/archived.log', data: 'must not restore' }
    ])
    const backupService = await loadBackupService(dataRoot)

    const result = await backupService.restoreDataBackupZip(archive)

    expect(result.path).toBe(archive)
    expect(result.fileCount).toBe(configFileNames.length + 1)
    expect((await stat(result.preRestoreBackupPath)).isFile()).toBe(true)
    await expect(readFile(join(dataRoot, 'config', 'settings.json'), 'utf8')).resolves.toBe('new settings.json')
    await expect(readFile(join(dataRoot, 'notes', 'state.txt'), 'utf8')).resolves.toBe('new state')
    await expect(readFile(join(dataRoot, 'log', 'current.log'), 'utf8')).resolves.toBe('keep runtime log')
    await expect(stat(join(dataRoot, 'log', 'archived.log'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(join(dataRoot, 'old.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not change current data or create a pre-restore backup for an invalid archive', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    const archive = join(root, 'missing-config.zip')
    await writeText(join(dataRoot, 'current.txt'), 'current data')
    await writeZip(archive, [{ name: 'config/settings.json', data: '{}' }])
    const backupService = await loadBackupService(dataRoot)
    const deactivate = vi.fn(async () => undefined)
    const activate = vi.fn(async () => undefined)

    await expect(backupService.restoreDataBackupZip(archive, {
      deactivate,
      activate
    })).rejects.toThrow(
      'Backup archive is missing config/capabilities.json'
    )

    expect(deactivate).not.toHaveBeenCalled()
    expect(activate).not.toHaveBeenCalled()
    await expect(readFile(join(dataRoot, 'current.txt'), 'utf8')).resolves.toBe('current data')
    expect((await readdir(root)).filter((name) => name !== 'data' && name !== 'missing-config.zip'))
      .toEqual([])
  })

  it('does not accept directories in place of required configuration files', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    const archive = join(root, 'directory-config.zip')
    await writeText(join(dataRoot, 'current.txt'), 'current data')
    await writeZip(archive, [
      ...configFileNames.map((fileName) => ({ name: `config/${fileName}/` })),
      { name: 'notes/state.txt', data: 'filler' }
    ])
    const backupService = await loadBackupService(dataRoot)

    await expect(backupService.restoreDataBackupZip(archive)).rejects.toThrow(
      'Backup archive is missing config/capabilities.json'
    )
    await expect(readFile(join(dataRoot, 'current.txt'), 'utf8')).resolves.toBe('current data')
  })

  it('rejects formally invalid staged data before creating a safety backup or changing live data', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    const archive = join(root, 'invalid-data.zip')
    await writeText(join(dataRoot, 'current.txt'), 'current data')
    await writeZip(archive, configFileNames.map((fileName) => ({
      name: `config/${fileName}`,
      data: fileName === 'tools.json' ? '{"version":0,"order":[],"external_directories":[]}' : '{}'
    })))
    const backupService = await loadBackupService(dataRoot, async () => {
      throw new Error('formal validation failed')
    })

    await expect(backupService.restoreDataBackupZip(archive)).rejects.toThrow('formal validation failed')
    await expect(readFile(join(dataRoot, 'current.txt'), 'utf8')).resolves.toBe('current data')
    expect((await readdir(root)).sort()).toEqual(['data', 'invalid-data.zip'])
  })

  it('rolls back the complete managed data set when restored runtime activation fails', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    const archive = join(root, 'startup-failure.zip')
    await Promise.all([
      writeText(join(dataRoot, 'current.txt'), 'current data'),
      writeText(join(dataRoot, 'log', 'current.log'), 'keep log'),
      ...configFileNames.map((fileName) => writeText(join(dataRoot, 'config', fileName), `old ${fileName}`))
    ])
    await writeZip(archive, [
      ...configFileNames.map((fileName) => ({ name: `config/${fileName}`, data: fileName === 'tools.json' ? '{"version":0,"order":[],"external_directories":[]}' : `new ${fileName}` })),
      { name: 'notes/state.txt', data: 'new state' }
    ])
    const backupService = await loadBackupService(dataRoot)
    let activations = 0
    let deactivations = 0
    const states: string[] = []

    await expect(backupService.restoreDataBackupZip(archive, {
      async deactivate() {
        deactivations += 1
      },
      async activate() {
        activations += 1
        if (activations === 1) throw new Error('restored startup failed')
      },
      stateChanged(state) {
        states.push(state)
      }
    })).rejects.toThrow('restored startup failed')

    expect(deactivations).toBe(2)
    expect(activations).toBe(2)
    expect(states).toEqual(['rolled_back'])
    await expect(readFile(join(dataRoot, 'current.txt'), 'utf8')).resolves.toBe('current data')
    await expect(readFile(join(dataRoot, 'config', 'settings.json'), 'utf8')).resolves.toBe('old settings.json')
    await expect(readFile(join(dataRoot, 'log', 'current.log'), 'utf8')).resolves.toBe('keep log')
    await expect(stat(join(dataRoot, 'notes', 'state.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readdir(root)).filter((name) => name.startsWith('.anas-restore-v4-'))).toEqual([])
  })

  it('quiesces before swapping and activates only after the restored data is installed', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    const archive = join(root, 'ordered.zip')
    await Promise.all([
      writeText(join(dataRoot, 'marker.txt'), 'old'),
      ...configFileNames.map((fileName) => writeText(join(dataRoot, 'config', fileName), `old ${fileName}`))
    ])
    await writeZip(archive, [
      ...configFileNames.map((fileName) => ({ name: `config/${fileName}`, data: fileName === 'tools.json' ? '{"version":0,"order":[],"external_directories":[]}' : `new ${fileName}` })),
      { name: 'marker.txt', data: 'new' }
    ])
    const backupService = await loadBackupService(dataRoot)
    const order: string[] = []

    await backupService.restoreDataBackupZip(archive, {
      async deactivate() {
        order.push(`deactivate:${await readFile(join(dataRoot, 'marker.txt'), 'utf8')}`)
      },
      async activate() {
        order.push(`activate:${await readFile(join(dataRoot, 'marker.txt'), 'utf8')}`)
      },
      finish() {
        order.push('finish')
      },
      stateChanged(state) {
        order.push(state)
      }
    })

    expect(order).toEqual(['deactivate:old', 'activate:new', 'committed', 'finish'])
  })

  it.each(['EPERM', 'EACCES', 'EBUSY'])('restores after a temporary %s on the active plugin directory', async code => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data'), archive = join(root, 'sharing.zip')
    await writeText(join(dataRoot, 'plugins', 'sample', 'state.txt'), 'old plugin')
    await writeZip(archive, [
      ...configFileNames.map(name => ({ name: 'config/' + name, data: name === 'tools.json' ? '{"version":0,"order":[],"external_directories":[]}' : 'new config' })),
      { name: 'plugins/sample/state.txt', data: 'new plugin' }
    ])
    let attempts = 0
    const service = await loadBackupService(dataRoot, undefined, source => source === join(dataRoot, 'plugins') && ++attempts <= 2 ? code : false)
    await service.restoreDataBackupZip(archive)
    expect(attempts).toBe(3)
    expect(await readFile(join(dataRoot, 'plugins', 'sample', 'state.txt'), 'utf8')).toBe('new plugin')
    expect((await readdir(root)).filter(name => name.startsWith('.anas-restore-v4-'))).toEqual([])
  })

  it('bounds persistent plugin directory sharing failures and restores previously moved data', async () => {
    const root = await temporaryDirectory(), dataRoot = join(root, 'data'), archive = join(root, 'locked.zip')
    await writeText(join(dataRoot, 'plugins', 'sample', 'state.txt'), 'old plugin')
    await writeText(join(dataRoot, 'config', 'settings.json'), 'old settings')
    await writeZip(archive, configFileNames.map(name => ({ name: 'config/' + name, data: name === 'tools.json' ? '{"version":0,"order":[],"external_directories":[]}' : 'new config' })))
    let attempts = 0
    const service = await loadBackupService(dataRoot, undefined, source => {
      if (source !== join(dataRoot, 'plugins')) return false
      attempts++
      return 'EPERM'
    })
    await expect(service.restoreDataBackupZip(archive)).rejects.toMatchObject({ code: 'EPERM' })
    expect(attempts).toBeGreaterThan(1)
    expect(await readFile(join(dataRoot, 'plugins', 'sample', 'state.txt'), 'utf8')).toBe('old plugin')
    expect(await readFile(join(dataRoot, 'config', 'settings.json'), 'utf8')).toBe('old settings')
    expect((await readdir(root)).filter(name => name.startsWith('.anas-restore-v4-'))).toEqual([])
  })

  it('serializes complete restore lifecycles', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    const firstArchive = join(root, 'first.zip')
    const secondArchive = join(root, 'second.zip')
    await Promise.all([
      ...configFileNames.map((fileName) => writeText(join(dataRoot, 'config', fileName), `old ${fileName}`)),
      writeZip(firstArchive, configFileNames.map((fileName) => ({
        name: `config/${fileName}`,
        data: fileName === 'tools.json' ? '{"version":0,"order":[],"external_directories":[]}' : `first ${fileName}`
      }))),
      writeZip(secondArchive, configFileNames.map((fileName) => ({
        name: `config/${fileName}`,
        data: fileName === 'tools.json' ? '{"version":0,"order":[],"external_directories":[]}' : `second ${fileName}`
      })))
    ])
    const backupService = await loadBackupService(dataRoot)
    const order: string[] = []
    const lifecycle = (name: string) => ({
      async deactivate() {
        order.push(`deactivate:${name}`)
      },
      async activate() {
        order.push(`activate:${name}`)
      }
    })

    await Promise.all([
      backupService.restoreDataBackupZip(firstArchive, lifecycle('first')),
      backupService.restoreDataBackupZip(secondArchive, lifecycle('second'))
    ])

    expect(order).toEqual([
      'deactivate:first',
      'activate:first',
      'deactivate:second',
      'activate:second'
    ])
    await expect(readFile(join(dataRoot, 'config', 'settings.json'), 'utf8'))
      .resolves.toBe('second settings.json')
  })

  it('reactivates unchanged data when recovery fails after deactivation but before swap', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    const archive = join(root, 'recovery-failure.zip')
    await Promise.all([
      writeText(join(dataRoot, 'current.txt'), 'current data'),
      writeText(join(root, '.anas-restore-v4-data-broken', 'transaction.json'), '{broken'),
      ...configFileNames.map((fileName) => writeText(join(dataRoot, 'config', fileName), `old ${fileName}`))
    ])
    await writeZip(archive, configFileNames.map((fileName) => ({
      name: `config/${fileName}`,
      data: fileName === 'tools.json' ? '{"version":0,"order":[],"external_directories":[]}' : `new ${fileName}`
    })))
    const backupService = await loadBackupService(dataRoot)
    const order: string[] = []

    await expect(backupService.restoreDataBackupZip(archive, {
      async deactivate() {
        order.push('deactivate')
      },
      async activate() {
        order.push('activate')
      }
    })).rejects.toThrow()

    expect(order).toEqual(['deactivate', 'activate'])
    await expect(readFile(join(dataRoot, 'current.txt'), 'utf8')).resolves.toBe('current data')
    await expect(readFile(join(dataRoot, 'config', 'settings.json'), 'utf8')).resolves.toBe('old settings.json')
  })

  it('deactivates restored data before rolling back a failed commit journal', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    const archive = join(root, 'commit-failure.zip')
    await Promise.all([
      writeText(join(dataRoot, 'marker.txt'), 'old'),
      ...configFileNames.map((fileName) => writeText(join(dataRoot, 'config', fileName), `old ${fileName}`))
    ])
    await writeZip(archive, [
      ...configFileNames.map((fileName) => ({ name: `config/${fileName}`, data: fileName === 'tools.json' ? '{"version":0,"order":[],"external_directories":[]}' : `new ${fileName}` })),
      { name: 'marker.txt', data: 'new' }
    ])
    let failNextCommittedJournal = false
    let injected = false
    const backupService = await loadBackupService(
      dataRoot,
      async () => undefined,
      (_source, target) => {
        if (!failNextCommittedJournal || injected || !String(target).endsWith('transaction.json')) {
          return false
        }
        injected = true
        return true
      }
    )
    const order: string[] = []
    let activation = 0

    await expect(backupService.restoreDataBackupZip(archive, {
      async deactivate() {
        order.push(`deactivate:${await readFile(join(dataRoot, 'marker.txt'), 'utf8')}`)
      },
      async activate() {
        activation += 1
        order.push(`activate:${await readFile(join(dataRoot, 'marker.txt'), 'utf8')}`)
        if (activation === 1) failNextCommittedJournal = true
      },
      finish() {
        order.push('finish')
      },
      stateChanged(state) {
        order.push(state)
      }
    })).rejects.toThrow('injected rename failure')

    expect(order).toEqual([
      'deactivate:old',
      'activate:new',
      'deactivate:new',
      'rolled_back',
      'activate:old',
      'finish'
    ])
    await expect(readFile(join(dataRoot, 'marker.txt'), 'utf8')).resolves.toBe('old')
  })

  it('automatically rolls back a durable interrupted swap before the next restore or startup', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    const transactionRoot = join(root, '.anas-restore-v4-data-interrupted')
    await Promise.all([
      writeText(join(dataRoot, 'config', 'settings.json'), 'new data'),
      writeText(join(dataRoot, 'log', 'current.log'), 'keep log'),
      writeText(join(transactionRoot, 'previous', 'config', 'settings.json'), 'old data'),
      writeText(join(transactionRoot, 'previous', 'old.txt'), 'old file'),
      writeText(join(transactionRoot, 'staged', 'notes', 'state.txt'), 'uninstalled staged data'),
      writeText(join(transactionRoot, 'transaction.json'), JSON.stringify({
        version: 0,
        dataDir: dataRoot,
        phase: 'activated',
        previousEntries: ['config', 'old.txt'],
        installedEntries: ['config']
      }))
    ])
    const backupService = await loadBackupService(dataRoot)

    await expect(backupService.recoverInterruptedDataRestore()).resolves.toBe(true)

    await expect(readFile(join(dataRoot, 'config', 'settings.json'), 'utf8')).resolves.toBe('old data')
    await expect(readFile(join(dataRoot, 'old.txt'), 'utf8')).resolves.toBe('old file')
    await expect(readFile(join(dataRoot, 'log', 'current.log'), 'utf8')).resolves.toBe('keep log')
    await expect(stat(transactionRoot)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rolls back entries already renamed when installation fails midway', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    const archive = join(root, 'rename-failure.zip')
    await Promise.all([
      writeText(join(dataRoot, 'current.txt'), 'current data'),
      ...configFileNames.map((fileName) => writeText(join(dataRoot, 'config', fileName), `old ${fileName}`))
    ])
    await writeZip(archive, [
      ...configFileNames.map((fileName) => ({ name: `config/${fileName}`, data: fileName === 'tools.json' ? '{"version":0,"order":[],"external_directories":[]}' : `new ${fileName}` })),
      { name: 'notes/state.txt', data: 'new state' }
    ])
    const backupService = await loadBackupService(
      dataRoot,
      async () => undefined,
      (_source, target) => target === join(dataRoot, 'notes')
    )

    await expect(backupService.restoreDataBackupZip(archive)).rejects.toThrow('injected rename failure')

    await expect(readFile(join(dataRoot, 'current.txt'), 'utf8')).resolves.toBe('current data')
    await expect(readFile(join(dataRoot, 'config', 'settings.json'), 'utf8')).resolves.toBe('old settings.json')
    await expect(stat(join(dataRoot, 'notes'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readdir(root)).filter((name) => name.startsWith('.anas-restore-v4-'))).toEqual([])
  })

  it('preserves entries already restored when rollback fails and is retried', async () => {
    const root = await temporaryDirectory()
    const dataRoot = join(root, 'data')
    const transactionRoot = join(root, '.anas-restore-v4-data-rollback-interrupted')
    await Promise.all([
      writeText(join(dataRoot, 'config', 'settings.json'), 'new config'),
      writeText(join(dataRoot, 'tools', 'sample', 'run.sh'), 'new script'),
      writeText(join(dataRoot, 'new-only.txt'), 'new file'),
      writeText(join(transactionRoot, 'previous', 'config', 'settings.json'), 'old config'),
      writeText(join(transactionRoot, 'previous', 'tools', 'sample', 'run.sh'), 'old script'),
      writeText(join(transactionRoot, 'transaction.json'), JSON.stringify({
        version: 0,
        dataDir: dataRoot,
        phase: 'activated',
        previousEntries: ['config', 'tools'],
        installedEntries: ['config', 'tools', 'new-only.txt']
      }))
    ])
    let failRollback = true
    const backupService = await loadBackupService(dataRoot, undefined, (source) => (
      failRollback && source === join(transactionRoot, 'previous', 'config')
    ))

    await expect(backupService.recoverInterruptedDataRestore()).rejects.toThrow('injected rename failure')
    expect(await readFile(join(dataRoot, 'tools', 'sample', 'run.sh'), 'utf8')).toBe('old script')
    await expect(stat(join(dataRoot, 'new-only.txt'))).rejects.toMatchObject({ code: 'ENOENT' })

    failRollback = false
    await expect(backupService.recoverInterruptedDataRestore()).resolves.toBe(true)
    expect(await readFile(join(dataRoot, 'tools', 'sample', 'run.sh'), 'utf8')).toBe('old script')
    expect(await readFile(join(dataRoot, 'config', 'settings.json'), 'utf8')).toBe('old config')
    await expect(stat(transactionRoot)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(backupService.recoverInterruptedDataRestore()).resolves.toBe(false)
  })
})
