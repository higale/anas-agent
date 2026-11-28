import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let root: string, target: string
let atomic: typeof import('./atomicJson')
beforeEach(async () => {
  vi.resetModules()
  root = await mkdtemp(join(tmpdir(), 'anas-atomic-json-'))
  target = join(root, 'settings.json')
  await writeFile(target, 'original')
  atomic = await import('./atomicJson')
})
afterEach(async () => {
  vi.doUnmock('node:fs/promises')
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})
const guard = async () => {
  if (await readFile(target, 'utf8') !== 'original') throw new Error('Configuration conflict')
}

it('preserves ordinary atomic writes without a commit guard', async () => {
  await atomic.writeJsonFileAtomic(target, { saved: true })
  expect(JSON.parse(await readFile(target, 'utf8'))).toEqual({ saved: true })
  expect(await readdir(root)).toEqual(['settings.json'])
})

it('checks for changes after writing the temporary file', async () => {
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, writeFile: async (...args: Parameters<typeof writeFile>) => {
      await actual.writeFile(...args)
      await actual.writeFile(target, 'external edit')
    } }
  })
  vi.resetModules(); atomic = await import('./atomicJson')
  await expect(atomic.writeJsonFileAtomic(target, { saved: true }, guard)).rejects.toThrow('Configuration conflict')
  expect(await readFile(target, 'utf8')).toBe('external edit')
  expect(await readdir(root)).toEqual(['settings.json'])
})

it.each([false, true])('rechecks a transient replacement failure when the destination changes=%s', async changed => {
  let attempts = 0
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, rename: async (...args: Parameters<typeof actual.rename>) => {
      if (++attempts === 1) {
        if (changed) await actual.writeFile(target, 'external edit')
        throw Object.assign(new Error('Temporarily busy'), { code: 'EBUSY' })
      }
      return actual.rename(...args)
    } }
  })
  vi.resetModules(); atomic = await import('./atomicJson')
  const check = vi.fn(guard), save = atomic.writeJsonFileAtomic(target, { saved: true }, check)
  if (changed) {
    await expect(save).rejects.toThrow('Configuration conflict')
    expect(await readFile(target, 'utf8')).toBe('external edit')
    expect(attempts).toBe(1)
  } else {
    await save
    expect(JSON.parse(await readFile(target, 'utf8'))).toEqual({ saved: true })
    expect(attempts).toBe(2)
  }
  expect(check).toHaveBeenCalledTimes(2)
  expect(await readdir(root)).toEqual(['settings.json'])
})

it('stops retrying after the replacement deadline and retains the original', async () => {
  const time = vi.spyOn(Date, 'now').mockReturnValue(0)
  let attempts = 0
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, rename: async () => {
      if (++attempts === 2) time.mockReturnValue(2_001)
      throw Object.assign(new Error('Still busy'), { code: 'EPERM' })
    } }
  })
  vi.resetModules(); atomic = await import('./atomicJson')
  await expect(atomic.writeJsonFileAtomic(target, {}, guard)).rejects.toThrow('Still busy')
  expect(attempts).toBe(2)
  expect(await readFile(target, 'utf8')).toBe('original')
  expect(await readdir(root)).toEqual(['settings.json'])
})

it('does not retry failed validation or replace the destination', async () => {
  const check = vi.fn(async () => { throw Object.assign(new Error('Cannot validate'), { code: 'EPERM' }) })
  await expect(atomic.writeJsonFileAtomic(target, {}, check)).rejects.toThrow('Cannot validate')
  expect(check).toHaveBeenCalledTimes(1)
  expect(await readFile(target, 'utf8')).toBe('original')
  expect(await readdir(root)).toEqual(['settings.json'])
})

it('cleans up a partial temporary file without invoking the commit guard', async () => {
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, writeFile: async (...args: Parameters<typeof writeFile>) => {
      await actual.writeFile(...args)
      throw Object.assign(new Error('Disk full'), { code: 'ENOSPC' })
    } }
  })
  vi.resetModules(); atomic = await import('./atomicJson')
  const check = vi.fn(guard)
  await expect(atomic.writeJsonFileAtomic(target, {}, check)).rejects.toThrow('Disk full')
  expect(check).not.toHaveBeenCalled()
  expect(await readFile(target, 'utf8')).toBe('original')
  expect(await readdir(root)).toEqual(['settings.json'])
})

it('preserves a destination directory when replacement fails permanently', async () => {
  const directory = join(root, 'directory')
  await mkdir(directory)
  await writeFile(join(directory, 'kept.txt'), 'keep')
  await expect(atomic.writeJsonFileAtomic(directory, {}, async () => {})).rejects.toThrow()
  expect(await readFile(join(directory, 'kept.txt'), 'utf8')).toBe('keep')
  expect((await readdir(root)).sort()).toEqual(['directory', 'settings.json'])
})
