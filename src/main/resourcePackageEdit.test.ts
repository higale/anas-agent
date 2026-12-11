import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createResourceConfigWriter } from './resourceConfigWriter'
import { editResourcePackage, removeResourcePackage, publishResourcePackages, recoverResourcePackageEdit, repairResourcePackageEdit, resourceEditJournal } from './resourcePackageEdit'
import { readPackageFile } from './packageFiles'

vi.mock('./bundledDirectories', () => ({ assertUserResourceDirectory: async () => {}, assertWritablePackagePath: async () => {}, isBundledResourcePath: async () => false }))
const trash = vi.hoisted(() => vi.fn<(path: string) => Promise<void>>())
vi.mock('electron', () => ({ shell: { trashItem: trash } }))
let root: string, path: string, source: string, target: string
const before = '{"name":"old"}\n', after = '{"name":"new"}\n'
const configBefore = '{"location":"old"}\n', configAfter = '{"location":"new"}\n'
beforeEach(async () => {
  trash.mockReset().mockImplementation(path => rm(path, { recursive: true }))
  root = await mkdtemp(join(tmpdir(), 'anas-package-edit-'))
  path = join(root, 'tools.json'); source = join(root, 'old'); target = join(root, 'new')
  await mkdir(source)
  await writeFile(join(source, 'TOOL.json'), before)
  await writeFile(path, configBefore)
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

function writer() {
  return createResourceConfigWriter<{ location: string }>({ file: async () => path,
    parse: value => value as { location: string }, serialize: value => ({ ...value }), conflict: 'config conflict' })
}
async function journal() {
  const identity = await lstat(source, { bigint: true })
  await writeFile(resourceEditJournal(path), JSON.stringify({ version: 0, source, target, device: String(identity.dev), inode: String(identity.ino), file: 'TOOL.json',
    resolvedBefore: join(source, 'TOOL.json'), resolvedAfter: join(target, 'TOOL.json'),
    contentBefore: before, contentAfter: after, configBefore, configAfter }))
}

describe('resource package editing', () => {
  it('publishes complete new packages and their registration together', async () => {
    const config = writer()
    await config.run(async () => publishResourcePackages({ root, value: { location: 'new' }, writer: config, verify: async () => {},
      packages: [{ name: 'new', write: directory => writeFile(join(directory, 'TOOL.json'), after) }] }))
    expect(await readFile(join(target, 'TOOL.json'), 'utf8')).toBe(after)
    expect(JSON.parse(await readFile(path, 'utf8')).location).toBe('new')
    expect(trash).not.toHaveBeenCalled()
    await expect(readFile(resourceEditJournal(path))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rolls back every published package when the host configuration commit fails', async () => {
    const config = writer()
    await expect(config.run(async () => publishResourcePackages({ root, value: { location: 'new' },
      writer: { ...config, publish: async () => { throw new Error('disk full') } }, verify: async () => {},
      packages: ['new', 'second'].map(name => ({ name, write: directory => writeFile(join(directory, 'TOOL.json'), after) })) })))
      .rejects.toThrow('disk full')
    expect(await readFile(path, 'utf8')).toBe(configBefore)
    expect(trash).toHaveBeenCalledOnce()
    await expect(lstat(target)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(join(root, 'second'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(resourceEditJournal(path))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each([false, true])('recovers an interrupted publication using the persisted commit marker (committed: %s)', async committed => {
    const stage = join(root, '.anas-publish-11111111-1111-1111-1111-111111111111')
    await mkdir(stage)
    const stageInfo = await lstat(stage, { bigint: true }), entries = []
    for (const name of ['new', 'second']) {
      const directory = join(stage, name)
      await mkdir(directory); await writeFile(join(directory, 'TOOL.json'), after)
      const info = await lstat(directory, { bigint: true })
      entries.push({ name, device: String(info.dev), inode: String(info.ino) })
    }
    await writeFile(resourceEditJournal(path), JSON.stringify({ version: 0, operation: 'publish', stage,
      device: String(stageInfo.dev), inode: String(stageInfo.ino), entries, configBefore, configAfter }))
    await rename(join(stage, 'new'), target)
    if (committed) { await rename(join(stage, 'second'), join(root, 'second')); await writeFile(path, configAfter) }
    await recoverResourcePackageEdit(path)
    await recoverResourcePackageEdit(path)
    if (committed) {
      expect(await readFile(join(target, 'TOOL.json'), 'utf8')).toBe(after)
      expect(await readFile(join(root, 'second', 'TOOL.json'), 'utf8')).toBe(after)
    } else await expect(lstat(target)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(path, 'utf8')).toBe(committed ? configAfter : configBefore)
    await expect(lstat(stage)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(resourceEditJournal(path))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps an unrelated destination intact when publication collides', async () => {
    const config = writer()
    await expect(config.run(async () => publishResourcePackages({ root, value: { location: 'new' }, writer: config, verify: async () => {},
      packages: [{ name: 'old', write: directory => writeFile(join(directory, 'TOOL.json'), after) }] }))).rejects.toThrow()
    expect(await readFile(join(source, 'TOOL.json'), 'utf8')).toBe(before)
    expect(await readFile(path, 'utf8')).toBe(configBefore)
    await expect(readFile(resourceEditJournal(path))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('restores a staged deletion on config failure and retires its registration only after commit', async () => {
    const config = writer()
    await expect(config.run(async value => removeResourcePackage({ source, value: { ...value, location: '' },
      writer: { ...config, publish: async () => { throw new Error('disk full') } }, verify: async () => {} }))).rejects.toThrow('disk full')
    expect(await readFile(join(source, 'TOOL.json'), 'utf8')).toBe(before)
    expect(trash).not.toHaveBeenCalled()
    await config.run(async value => removeResourcePackage({ source, value: { ...value, location: '' }, writer: config, verify: async () => {} }))
    expect(JSON.parse(await readFile(path, 'utf8')).location).toBe('')
    expect(trash).toHaveBeenCalledOnce()
    await expect(readFile(join(source, 'TOOL.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('retries recycling after a committed deletion without deleting a recreated package', async () => {
    const config = writer()
    trash.mockRejectedValueOnce(new Error('recycle bin unavailable'))
    await expect(config.run(async value => removeResourcePackage({ source, value: { ...value, location: '' }, writer: { ...config, restore: async () => { throw new Error('rollback unavailable') } }, verify: async () => {} })))
      .rejects.toThrow('recycle bin unavailable')
    await mkdir(source); await writeFile(join(source, 'TOOL.json'), 'new package')
    await recoverResourcePackageEdit(path)
    expect(await readFile(join(source, 'TOOL.json'), 'utf8')).toBe('new package')
    await expect(readFile(resourceEditJournal(path))).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('preserves ambiguous recovery material and releases the startup block without overwriting a conflicting file', async () => {
    await journal(); await rename(source, target)
    await mkdir(source); await writeFile(join(source, 'TOOL.json'), 'replacement package')
    await writeFile(join(target, 'TOOL.json'), 'external edit')
    const backup = join(root, 'preserved'); await mkdir(backup)
    const result = await repairResourcePackageEdit(path, async () => backup)
    expect(result.readyToRestart).toBe(true)
    expect(result.unresolved[0]).toContain('already exists')
    expect(await readFile(join(target, 'TOOL.json'), 'utf8')).toBe('external edit')
    expect(await readFile(path, 'utf8')).toBe(configBefore)
    await expect(readFile(resourceEditJournal(path))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps the journal retryable when preservation fails', async () => {
    await journal()
    await expect(repairResourcePackageEdit(path, async () => { throw new Error('disk full') })).rejects.toThrow('disk full')
    expect(await readFile(resourceEditJournal(path), 'utf8')).toContain('contentBefore')
  })
  it('commits the definition, location and host registration together', async () => {
    const config = writer(), preview = await readPackageFile(source, 'TOOL.json')
    const saved = await config.run(async value => {
      value.location = 'new'
      return editResourcePackage({ source, target, file: 'TOOL.json', update: { ...preview, revision: preview.revision!, content: after },
        writer: config, value, verify: async () => {} })
    })
    expect(saved.content).toBe(after)
    expect(saved.path).toBe(join(target, 'TOOL.json'))
    expect(JSON.parse(await readFile(path, 'utf8')).location).toBe('new')
    await expect(readFile(resourceEditJournal(path))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(source, 'TOOL.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('restores the original file and directory if the configuration commit fails', async () => {
    const config = writer(), preview = await readPackageFile(source, 'TOOL.json')
    await expect(config.run(async value => {
      value.location = 'new'
      return editResourcePackage({ source, target, file: 'TOOL.json', update: { ...preview, revision: preview.revision!, content: after },
        writer: { ...config, publish: async () => { throw new Error('disk full') } }, value, verify: async () => {} })
    })).rejects.toThrow('disk full')
    expect(await readFile(join(source, 'TOOL.json'), 'utf8')).toBe(before)
    expect(await readFile(path, 'utf8')).toBe(configBefore)
    await expect(readFile(resourceEditJournal(path))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['prepared', 'renamed', 'written'] as const)('recovers an interruption in the %s phase', async phase => {
    await journal()
    if (phase !== 'prepared') await rename(source, target)
    if (phase === 'written') await writeFile(join(target, 'TOOL.json'), after)
    await recoverResourcePackageEdit(path)
    await recoverResourcePackageEdit(path)
    expect(await readFile(join(source, 'TOOL.json'), 'utf8')).toBe(before)
    expect(await readFile(path, 'utf8')).toBe(configBefore)
    await expect(readFile(resourceEditJournal(path))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps a committed edit after interruption and only removes its journal', async () => {
    await journal(); await rename(source, target)
    await writeFile(join(target, 'TOOL.json'), after); await writeFile(path, configAfter)
    await recoverResourcePackageEdit(path)
    expect(await readFile(join(target, 'TOOL.json'), 'utf8')).toBe(after)
    expect(await readFile(path, 'utf8')).toBe(configAfter)
  })

  it('restores the original package location while retaining a concurrent external file edit', async () => {
    await journal(); await rename(source, target)
    await writeFile(join(target, 'TOOL.json'), 'external edit')
    await recoverResourcePackageEdit(path)
    expect(await readFile(join(source, 'TOOL.json'), 'utf8')).toBe('external edit')
    await expect(readFile(resourceEditJournal(path))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects a stale editor before creating a transaction or moving files', async () => {
    const config = writer(), preview = await readPackageFile(source, 'TOOL.json')
    await writeFile(join(source, 'TOOL.json'), 'external edit')
    await expect(config.run(async value => editResourcePackage({ source, target, file: 'TOOL.json',
      update: { ...preview, revision: preview.revision!, content: after }, writer: config, value, verify: async () => {} })))
      .rejects.toThrow('changed outside')
    expect(await readFile(join(source, 'TOOL.json'), 'utf8')).toBe('external edit')
    await expect(readFile(resourceEditJournal(path))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

it.each([false, true])('recovers the owner manifest together with a child rename (committed=%s)', async committed => {
  const owner = join(root, 'EXPERT.json'), tools = join(root, 'tools')
  await mkdir(tools); await rename(source, join(tools, 'old'))
  source = join(tools, 'old'); target = join(tools, 'new')
  await writeFile(owner, 'owner before')
  await journal()
  const record = JSON.parse(await readFile(resourceEditJournal(path), 'utf8'))
  record.ownerManifest = { path: owner, before: 'owner before', after: 'owner after' }
  await writeFile(resourceEditJournal(path), JSON.stringify(record))
  await rename(source, target); await writeFile(join(target, 'TOOL.json'), after)
  await writeFile(owner, 'owner after')
  if (committed) await writeFile(path, configAfter)
  await recoverResourcePackageEdit(path)
  expect(await readFile(owner, 'utf8')).toBe(committed ? 'owner after' : 'owner before')
  expect(await readFile(join(committed ? target : source, 'TOOL.json'), 'utf8')).toBe(committed ? after : before)
})

it('restores the child and owner selections if publishing the host registration fails', async () => {
  const owner = join(root, 'EXPERT.json'), tools = join(root, 'tools')
  await mkdir(tools); await rename(source, join(tools, 'old'))
  source = join(tools, 'old'); target = join(tools, 'new')
  await writeFile(owner, 'owner before')
  const current = await readPackageFile(source, 'TOOL.json'), config = writer()
  await expect(config.run(async () => editResourcePackage({ source, target, file: 'TOOL.json', value: { location: 'new' },
    update: { content: after, revision: current.revision!, resolvedPath: current.resolvedPath },
    ownerManifest: { path: owner, before: 'owner before', after: 'owner after' }, verify: async () => {},
    writer: { ...config, publish: async () => { throw new Error('disk full') } } }))).rejects.toThrow('disk full')
  expect(await readFile(owner, 'utf8')).toBe('owner before')
  expect(await readFile(join(source, 'TOOL.json'), 'utf8')).toBe(before)
  expect(await readFile(path, 'utf8')).toBe(configBefore)
})
