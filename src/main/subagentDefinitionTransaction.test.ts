import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaultCapabilities, serializeCapabilities } from '@shared/agentCapabilities'
import type { RawSubagentConfig } from './config/rawAppConfig'

vi.mock('./toolsStore', () => ({ assertToolDirectoryTreeIdle: vi.fn() }))
vi.mock('./runtimeLogger', () => ({ runtimeLog: vi.fn() }))
let root: string
let packages: typeof import('./subagentPackages')
const agent = (id: string): RawSubagentConfig => ({ id, name: id, description: 'Before', enabled: true, system_prompt: 'Original prompt', capabilities: serializeCapabilities(defaultCapabilities) })

beforeEach(async () => {
  vi.resetModules()
  root = await realpath(await mkdtemp(join(tmpdir(), 'anas-agent-definitions-')))
  const bundled = join(root, 'bundled')
  await cp(resolve('data/config'), join(bundled, 'config'), { recursive: true })
  await cp(resolve('data/subagents'), join(bundled, 'subagents'), { recursive: true })
  vi.doMock('./config/dataDir', () => ({ getDataDir: () => root, getBundledDataDir: () => bundled, getBundledExamplesDir: () => resolve('data/examples') }))
  packages = await import('./subagentPackages')
  await packages.initializeSubagentPackages()
})
afterEach(async () => {
  vi.doUnmock('./config/dataDir'); vi.doUnmock('node:fs/promises'); vi.doUnmock('./packageFiles')
  await rm(root, { recursive: true, force: true })
})

async function fixture(external = false) {
  const parent = join(root, external ? 'library' : 'subagents')
  if (external) { await mkdir(parent); await packages.addExternalSubagentDirectory(parent) }
  const source = (await packages.listSubagentRoots()).find(source => source.path === parent)!
  const current = await packages.readSubagentPackages(root)
  await packages.writeSubagentPackages([...current, agent('reader')], current, source)
  const original = join(parent, 'reader'), target = join(parent, 'renamed')
  await writeFile(join(original, 'notes.txt'), 'Original resources')
  return { parent, source, original, target }
}

it.each([false, true])('retains resource edits made while preparing a definition save, rename=%s', async changeId => {
  const { original, target } = await fixture(), values = await packages.readSubagentPackages(root)
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.doMock('node:fs/promises', () => ({ ...fs, writeFile: async (...args: Parameters<typeof fs.writeFile>) => {
    await fs.writeFile(...args)
    if (args[0] === join(root, 'subagents/.transaction/incoming/PROMPT.md')) {
      await fs.writeFile(join(original, 'notes.txt'), 'Resource edited during staging')
      await fs.writeFile(join(original, 'new-resource.txt'), 'Created during staging')
    }
  } }))
  vi.resetModules(); packages = await import('./subagentPackages')
  await packages.writeSubagentPackages(values.map(value => value.id === 'reader' ? { ...value, id: changeId ? 'renamed' : 'reader', description: 'After' } : value), values)
  const directory = changeId ? target : original
  expect(await readFile(join(directory, 'notes.txt'), 'utf8')).toBe('Resource edited during staging')
  expect(await readFile(join(directory, 'new-resource.txt'), 'utf8')).toBe('Created during staging')
})

it.each(['before', 'between', 'rename', 'commit'] as const)('rolls back a failed write at %s without replacing resources', async phase => {
  const { original, target } = await fixture(), values = await packages.readSubagentPackages(root)
  const files = await import('./packageFiles'), fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  let failed = false
  vi.doMock('./packageFiles', () => ({ ...files, savePackageFile: async (...args: Parameters<typeof files.savePackageFile>) => {
    if (!failed && phase === 'before') { failed = true; throw new Error('Interrupted') }
    const result = await files.savePackageFile(...args)
    if (!failed && phase === 'between') { failed = true; await fs.writeFile(join(original, 'notes.txt'), 'Concurrent resource'); throw new Error('Interrupted') }
    return result
  } }))
  vi.doMock('node:fs/promises', () => ({ ...fs, rename: async (...args: Parameters<typeof fs.rename>) => {
    if (!failed && (phase === 'rename' && args[0] === original && args[1] === target || phase === 'commit' && args[1] === join(root, 'config/subagents.json'))) {
      failed = true; await fs.writeFile(join(phase === 'commit' ? target : original, 'notes.txt'), 'Concurrent resource'); throw new Error('Interrupted')
    }
    await fs.rename(...args)
  } }))
  vi.resetModules(); packages = await import('./subagentPackages')
  await expect(packages.writeSubagentPackages(values.map(value => value.id === 'reader' ? { ...value, id: 'renamed', system_prompt: 'New prompt' } : value), values)).rejects.toThrow('Interrupted')
  expect(await packages.findSubagentPackage('reader')).toMatchObject({ directory: original, system_prompt: 'Original prompt' })
  expect(await readFile(join(original, 'notes.txt'), 'utf8')).toBe(phase === 'before' ? 'Original resources' : 'Concurrent resource')
  expect(await packages.packageExists(target)).toBe(false)
  expect(await packages.packageExists(join(root, 'subagents/.transaction'))).toBe(false)
})

async function interrupted(external: boolean, phase: 'preparing' | 'prepared' | 'first-file' | 'both-files' | 'renamed' | 'committed') {
  const fixtureValue = await fixture(external)
  const { source, original, target, parent } = fixtureValue
  const stage = join(root, 'subagents/.transaction'), stageId = randomUUID()
  const payload = external ? join(parent, `.anas-subagent-${stageId}`) : stage
  await mkdir(stage)
  if (external) await mkdir(payload)
  const before = await readFile(join(root, 'config/subagents.json'), 'utf8')
  const after = `${JSON.stringify({ ...JSON.parse(before), order: ['general-purpose', 'renamed'], revision: randomUUID() }, null, 2)}\n`
  await mkdir(join(payload, 'previous'))
  for (const file of ['AGENT.json', 'PROMPT.md']) await cp(join(original, file), join(payload, 'previous', file))
  await packages.writeSubagentDefinition(join(payload, 'incoming'), { ...agent('renamed'), description: 'Published', system_prompt: 'New prompt' })
  const record = { version: 0, directory: 'renamed', previous_directory: 'reader', hadPackage: true, remove: false, before, after,
    definition_only: true, prepared: phase !== 'preparing', ...(external ? { externalRootId: source.id, stageId } : {}) }
  await writeFile(join(stage, 'transaction.json'), JSON.stringify(record))
  if (phase === 'preparing') await rm(join(payload, 'previous/PROMPT.md'))
  if (['first-file', 'both-files', 'renamed', 'committed'].includes(phase)) await cp(join(payload, 'incoming/AGENT.json'), join(original, 'AGENT.json'))
  if (['both-files', 'renamed', 'committed'].includes(phase)) await cp(join(payload, 'incoming/PROMPT.md'), join(original, 'PROMPT.md'))
  if (['renamed', 'committed'].includes(phase)) await rename(original, target)
  if (phase === 'committed') await writeFile(join(root, 'config/subagents.json'), after)
  const active = ['renamed', 'committed'].includes(phase) ? target : original
  await writeFile(join(active, 'notes.txt'), 'Changed after staging')
  return { ...fixtureValue, stage, payload, before, after, active }
}

it.each([false, true].flatMap(external => (['preparing', 'prepared', 'first-file', 'both-files', 'renamed', 'committed'] as const).map(phase => ({ external, phase }))))('recovers $phase definitions, external=$external', async ({ external, phase }) => {
  const { original, target, stage, payload } = await interrupted(external, phase)
  const committed = phase === 'committed', id = committed ? 'renamed' : 'reader', directory = committed ? target : original
  const recovered = (await packages.readSubagentPackages(root)).find(value => value.id === id)!
  expect(recovered).toMatchObject({ directory, system_prompt: committed ? 'New prompt' : 'Original prompt' })
  expect(await readFile(join(directory, 'notes.txt'), 'utf8')).toBe('Changed after staging')
  expect(await packages.packageExists(stage)).toBe(false)
  expect(await packages.packageExists(payload)).toBe(false)
})

it.each([false, true])('repairs damaged active definitions in place after preserving, committed=%s', async committed => {
  const { original, target, active, stage } = await interrupted(true, committed ? 'committed' : 'renamed')
  await writeFile(join(active, 'AGENT.json'), '{broken')
  await expect(packages.readSubagentPackages(root)).rejects.toThrow()
  const preserved = vi.fn(async () => { expect(await readFile(join(active, 'AGENT.json'), 'utf8')).toBe('{broken'); return 'preserved-copy' })
  const result = await packages.repairSubagentTransaction(root, preserved)
  expect(preserved).toHaveBeenCalledOnce()
  expect(result.readyToRestart).toBe(true)
  const directory = committed ? target : original
  expect(await packages.findSubagentPackage(committed ? 'renamed' : 'reader')).toMatchObject({ directory })
  expect(await readFile(join(directory, 'notes.txt'), 'utf8')).toBe('Changed after staging')
  expect(await packages.packageExists(stage)).toBe(false)
})

it('retains failed manual writes and retries without moving resource files into staging', async () => {
  const { target, stage, payload } = await interrupted(false, 'committed')
  await writeFile(join(target, 'AGENT.json'), '{broken')
  const files = await import('./packageFiles')
  vi.doMock('./packageFiles', () => ({ ...files, savePackageFile: async () => { throw new Error('Disk unavailable') } }))
  vi.resetModules(); packages = await import('./subagentPackages')
  await expect(packages.repairSubagentTransaction(root, async () => 'preserved')).rejects.toThrow('Disk unavailable')
  expect(await readFile(join(target, 'notes.txt'), 'utf8')).toBe('Changed after staging')
  expect((await lstat(stage)).isDirectory()).toBe(true)
  expect(await readFile(join(payload, 'previous/AGENT.json'), 'utf8')).toContain('reader')
  vi.doUnmock('./packageFiles'); vi.resetModules(); packages = await import('./subagentPackages')
  expect((await packages.repairSubagentTransaction(root, async () => 'preserved-again')).readyToRestart).toBe(true)
  expect((await packages.findSubagentPackage('renamed')).directory).toBe(target)
})

it('preserves an externally changed valid definition instead of overwriting it during rollback', async () => {
  const { original, stage, parent } = await interrupted(false, 'first-file')
  await packages.writeSubagentDefinition(original, { ...agent('independent'), system_prompt: 'External prompt' })
  await expect(packages.readSubagentPackages(root)).rejects.toThrow('changed during recovery')
  const result = await packages.repairSubagentTransaction(root, async () => 'preserved')
  expect(result.readyToRestart).toBe(true)
  expect((await packages.findSubagentPackage('independent')).system_prompt).toBe('External prompt')
  expect(await readFile(join(original, 'notes.txt'), 'utf8')).toBe('Changed after staging')
  expect(await packages.packageExists(stage)).toBe(false)
  expect((await readdir(parent)).some(name => name.startsWith('.recovery-'))).toBe(true)
})
