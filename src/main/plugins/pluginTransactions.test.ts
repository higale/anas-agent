import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fs from 'stubborn-fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PluginStore } from './pluginStore'

const faults = vi.hoisted(() => ({ failCleanup: false, failConfiguration: false, configurationWrite: undefined as undefined | (() => Promise<void>), initialWrite: undefined as undefined | (() => Promise<void>) }))
vi.mock('node:fs/promises', async original => {
  const native = await original<typeof import('node:fs/promises')>()
  return { ...native, writeFile: async (...args: Parameters<typeof native.writeFile>) => {
    await native.writeFile(...args)
    if (/[\\/]tmp[\\/]plugin-remove-[^\\/]+[\\/]\.transaction\.json\..+\.tmp$/.test(String(args[0]))) {
      await faults.initialWrite?.()
    }
  }, rename: async (...args: Parameters<typeof native.rename>) => {
    if (faults.failConfiguration && String(args[1]).endsWith('plugins.json')) throw new Error('Plugin configuration busy')
    const config = String(args[1]).endsWith('plugins.json')
    if (config) await faults.configurationWrite?.()
    await native.rename(...args)
    if (config) await faults.configurationWrite?.()
  }, rm: async (...args: Parameters<typeof native.rm>) => {
    if (faults.failCleanup && /[\\/]\.transaction-replace-[^\\/]+[\\/]previous$/.test(String(args[0]))) throw new Error('Cleanup busy')
    return native.rm(...args)
  } }
})

let root: string, source: string, data: string, plugins: string, store: PluginStore
const id = 'transaction-test'
const manifest = { version: 0, id, name: 'Transaction', plugin_version: '1.0.0', api_version: 2, ui: 'index.html' }
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'anas-plugin-transaction-')))
  source = join(root, 'source'); data = join(root, 'data'); plugins = join(data, 'plugins')
  await mkdir(source); await mkdir(data)
  await writeFile(join(source, 'PLUGIN.json'), JSON.stringify(manifest))
  await writeFile(join(source, 'index.html'), 'old package')
  store = new PluginStore(data)
  await store.install(source)
  await store.data(id, 'draft', true, 'saved data')
  await store.setEnabled(id, false)
})
afterEach(async () => {
  faults.failCleanup = false
  faults.failConfiguration = false
  faults.configurationWrite = undefined
  faults.initialWrite = undefined
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

type Operation = 'replace' | 'remove'

it('keeps an interrupted first uninstall journal outside the recovery directory', async () => {
  const restartedRoot = join(root, 'interrupted-copy')
  faults.initialWrite = async () => {
    // Capture the filesystem at the crash boundary, before atomic journal publication.
    await cp(data, restartedRoot, { recursive: true })
    throw new Error('Interrupted initial journal write')
  }
  await expect(store.uninstall(id, true)).rejects.toThrow('Interrupted initial journal write')
  faults.initialWrite = undefined
  expect((await readdir(join(restartedRoot, 'plugins'))).filter(name => name.startsWith('.transaction-remove-'))).toEqual([])
  const restarted = new PluginStore(restartedRoot)
  await restarted.recoverTransactions()
  expect(await restarted.read(id)).toMatchObject({ enabled: false, error: undefined })
  expect(await readFile(join(restartedRoot, 'plugins', id, 'index.html'), 'utf8')).toBe('old package')
  expect(JSON.parse(await readFile(join(restartedRoot, 'db/plugins', id, 'state.json'), 'utf8')).values.draft).toBe('saved data')
  await rm(join(restartedRoot, 'tmp'), { recursive: true, force: true })
  await restarted.recoverTransactions()
})
// These fixtures represent persisted v0 transactions at abrupt-exit boundaries,
// including the window between an OS rename and its completion journal write.
async function interrupted(operation: Operation, moved: number, phase = 'pending', pending = false, recorded = moved) {
  const stage = join(plugins, `.transaction-${operation}-interrupted`)
  await mkdir(stage)
  const live = join(plugins, id), liveData = join(data, 'db/plugins', id)
  if (operation === 'replace') {
    await cp(live, join(stage, 'incoming'), { recursive: true })
    await writeFile(join(stage, 'incoming/index.html'), 'new package')
  }
  const steps = [[live, join(stage, 'previous')], [liveData, join(stage, 'data')],
    ...(operation === 'replace' ? [[join(stage, 'incoming'), live]] : [])]
  for (const [from, to] of steps.slice(0, moved)) await rename(from, to)
  const config = JSON.parse(await readFile(join(data, 'config/plugins.json'), 'utf8'))
  const state = config.plugins.find((item: { id: string }) => item.id === id)
  const record = { version: 0, plugin_id: id, operation, had_package: true, move_data: true,
    configuration: { before: state, after: state, order: config.order }, configuration_pending: phase === 'committed',
    phase, completed_moves: recorded, move_pending: pending }
  await writeFile(join(stage, 'transaction.json'), JSON.stringify(record))
  return { stage, live, liveData, steps, record }
}

async function expectRestored() {
  const restarted = new PluginStore(data)
  await restarted.recoverTransactions()
  expect(await readFile(join(plugins, id, 'index.html'), 'utf8')).toBe('old package')
  expect(await restarted.read(id)).toMatchObject({ enabled: false, error: undefined })
  expect(JSON.parse(await readFile(join(data, 'db/plugins', id, 'state.json'), 'utf8')).values.draft).toBe('saved data')
  expect((await readdir(plugins)).filter(name => /^\.transaction-(replace|remove)-/.test(name))).toEqual([])
  await restarted.recoverTransactions()
}

describe.each(['replace', 'remove'] as const)('%s transaction recovery', operation => {
  const length = operation === 'replace' ? 3 : 2
  it.each(Array.from({ length: length + 1 }, (_, n) => n))('rolls back after %i completed moves', async moved => {
    await interrupted(operation, moved)
    await rm(join(data, 'tmp'), { recursive: true, force: true })
    await expectRestored()
  })

  it.each(Array.from({ length }, (_, n) => n))('recovers a recorded forward intent at step %i before and after rename', async step => {
    for (const applied of [false, true]) {
      await interrupted(operation, step + Number(applied), 'pending', true, step)
      await expectRestored()
    }
  })

  it.each(Array.from({ length }, (_, n) => n + 1))('continues interrupted rollback with %i moves remaining', async remaining => {
    for (const applied of [false, true]) {
      await interrupted(operation, remaining - Number(applied), 'rolling_back', true, remaining)
      await expectRestored()
    }
  })

  it('cleans committed leftovers without restoring old code or data', async () => {
    const { stage, live, liveData } = await interrupted(operation, length, 'committed')
    await rm(join(stage, 'previous/index.html')) // interrupted recursive cleanup
    await new PluginStore(data).recoverTransactions()
    await expect(lstat(stage)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(liveData)).rejects.toMatchObject({ code: 'ENOENT' })
    if (operation === 'replace') expect(await readFile(join(live, 'index.html'), 'utf8')).toBe('new package')
    else await expect(lstat(live)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('cleans an interrupted successful rollback without requiring discarded incoming files', async () => {
    const { stage } = await interrupted(operation, 0, 'rolled_back')
    await rm(join(stage, 'incoming'), { recursive: true, force: true })
    await expectRestored()
  })
})

it('rolls back a new install interrupted before its commit marker', async () => {
  await rm(join(plugins, id), { recursive: true })
  const stage = join(plugins, '.transaction-replace-new-install')
  await mkdir(stage)
  await cp(source, join(stage, 'incoming'), { recursive: true })
  await writeFile(join(stage, 'transaction.json'), JSON.stringify({ version: 0, plugin_id: id, operation: 'replace',
    had_package: false, move_data: false, configuration: { before: null, after: null, order: [] }, configuration_pending: false, phase: 'pending', completed_moves: 0, move_pending: true }))
  await rename(join(stage, 'incoming'), join(plugins, id))
  await new PluginStore(data).recoverTransactions()
  expect(await store.list()).toEqual([])
  expect(JSON.parse(await readFile(join(data, 'db/plugins', id, 'state.json'), 'utf8')).values.draft).toBe('saved data')
})

it('handles an empty directory left after the completion journal was removed', async () => {
  const stage = join(plugins, '.transaction-remove-empty')
  await mkdir(stage)
  await expectRestored()
})

it('recovers a transaction copied to another data root without using its original absolute paths', async () => {
  const { stage } = await interrupted('replace', 3)
  const relocated = join(root, 'restored-backup')
  await cp(data, relocated, { recursive: true })
  await new PluginStore(relocated).recoverTransactions()
  expect(await readFile(join(relocated, 'plugins', id, 'index.html'), 'utf8')).toBe('old package')
  expect(JSON.parse(await readFile(join(relocated, 'db/plugins', id, 'state.json'), 'utf8')).values.draft).toBe('saved data')
  expect(await readFile(join(stage, 'previous/index.html'), 'utf8')).toBe('old package')
})

it.each(['missing', 'invalid', 'unsupported', 'unsafe-id', 'wrong-progress'])('preserves %s journals and reports the recovery location', async kind => {
  const { stage, record } = await interrupted('replace', 1)
  if (kind === 'missing') await rm(join(stage, 'transaction.json'))
  else await writeFile(join(stage, 'transaction.json'), kind === 'invalid' ? '{broken' : JSON.stringify({ ...record,
    ...(kind === 'unsupported' ? { version: 99 } : kind === 'unsafe-id' ? { plugin_id: '../outside' } : { completed_moves: 0 }) }))
  const restarted = new PluginStore(data)
  await expect(restarted.recoverTransactions()).rejects.toThrow(stage)
  expect(await readFile(join(stage, 'previous/index.html'), 'utf8')).toBe('old package')
  expect(await readFile(join(stage, 'incoming/index.html'), 'utf8')).toBe('new package')
})

it('preserves conflicting destination files and resumes after the conflict is resolved', async () => {
  const { stage, live } = await interrupted('remove', 1)
  await mkdir(live)
  await writeFile(join(live, 'unrelated'), 'do not overwrite')
  const restarted = new PluginStore(data)
  await expect(restarted.recoverTransactions()).rejects.toThrow('preserved files remain')
  expect(await readFile(join(live, 'unrelated'), 'utf8')).toBe('do not overwrite')
  expect(await readFile(join(stage, 'previous/index.html'), 'utf8')).toBe('old package')
  await rm(live, { recursive: true })
  await expectRestored()
})

it('rejects linked recovery directories without following or cleaning the target', async () => {
  const outside = join(root, 'outside')
  await mkdir(outside)
  await writeFile(join(outside, 'keep'), 'retained')
  await symlink(outside, join(plugins, '.transaction-remove-linked'), process.platform === 'win32' ? 'junction' : 'dir')
  await expect(new PluginStore(data).recoverTransactions()).rejects.toThrow('linked or invalid')
  expect(await readFile(join(outside, 'keep'), 'utf8')).toBe('retained')
})

it('retains the commit journal on cleanup failure and only retries cleanup after restart', async () => {
  await writeFile(join(source, 'index.html'), 'new package')
  const preview = await store.prepareInstall(source)
  faults.failCleanup = true
  await expect(store.finishInstall(preview.token, { replace: true, deleteData: true })).rejects.toThrow('operation completed')
  const [name] = (await readdir(plugins)).filter(name => name.startsWith('.transaction-replace-'))
  const record = JSON.parse(await readFile(join(plugins, name, 'transaction.json'), 'utf8'))
  expect(record.phase).toBe('committed')
  expect(await readFile(join(plugins, id, 'index.html'), 'utf8')).toBe('new package')
  await expect(new PluginStore(data).recoverTransactions()).rejects.toThrow('Cleanup busy')
  faults.failCleanup = false
  await new PluginStore(data).recoverTransactions()
  expect(await readFile(join(plugins, id, 'index.html'), 'utf8')).toBe('new package')
  await expect(lstat(join(data, 'db/plugins', id))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await store.read(id)).toMatchObject({ enabled: false, error: undefined })
})

it('recovers using persisted intent if a rename succeeds but reporting completion fails', async () => {
  const nativeRename = fs.retry.rename({ timeout: 2_000, interval: 25 })
  let failed = false
  vi.spyOn(fs.retry, 'rename').mockImplementation(() => async (from, to) => {
    await nativeRename(from, to)
    if (!failed && from === join(plugins, id)) { failed = true; throw new Error('Lost rename acknowledgment') }
  })
  await expect(store.uninstall(id, true)).rejects.toThrow('Lost rename acknowledgment')
  await expectRestored()
})

it.each(['install', 'replace', 'reset', 'remove'] as const)('recovers code and db settings after interruption during %s', async operation => {
  await store.setShowInTitlebar(id, true)
  if (operation === 'install') await store.uninstall(id)
  await writeFile(join(source, 'index.html'), 'new package')
  const preview = operation === 'remove' ? undefined : await store.prepareInstall(source)
  const snapshots: string[] = []
  const capture = async () => {
    const path = join(root, `interrupted-${snapshots.length}`)
    await cp(data, path, { recursive: true })
    snapshots.push(path)
  }
  const nativeRename = fs.retry.rename({ timeout: 2_000, interval: 25 })
  const spy = vi.spyOn(fs.retry, 'rename').mockImplementation(() => async (from, to) => {
    const liveMove = /[\\/]\.transaction-(?:replace|remove)-[^\\/]+[\\/]/.test(String(from) + '|' + String(to))
      && !String(to).endsWith('transaction.json')
    if (liveMove) await capture()
    await nativeRename(from, to)
    if (liveMove) await capture()
  })
  if (operation === 'remove') await store.uninstall(id)
  else await store.finishInstall(preview!.token, { replace: operation !== 'install', deleteData: operation === 'reset' })
  spy.mockRestore()
  expect(snapshots.length).toBeGreaterThan(0)
  for (const path of snapshots) {
    const restarted = new PluginStore(path)
    await restarted.recoverTransactions()
    if (operation === 'install') {
      expect(await restarted.list()).toEqual([])
      await expect(lstat(join(path, 'db/plugins', id, 'anas-installation.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    } else {
      expect(await restarted.read(id)).toMatchObject({ enabled: false, showInTitlebar: true, error: undefined })
      expect(await readFile(join(path, 'plugins', id, 'index.html'), 'utf8')).toBe('old package')
    }
    expect(JSON.parse(await readFile(join(path, 'db/plugins', id, 'state.json'), 'utf8')).values.draft).toBe('saved data')
    expect((await readdir(join(path, 'plugins'))).filter(name => /^\.transaction-(replace|remove)-/.test(name))).toEqual([])
    await restarted.recoverTransactions()
  }
})

it.each(['replace', 'remove'] as const)('rolls back %s when writing host configuration fails', async operation => {
  await store.setShowInTitlebar(id, true)
  await store.data(id, 'home_open_location', true, 'window')
  faults.failConfiguration = true
  const attempt = operation === 'remove' ? store.uninstall(id)
    : store.prepareInstall(source).then(preview => store.finishInstall(preview.token, { replace: true, deleteData: true }))
  await expect(attempt).rejects.toThrow('Plugin configuration busy')
  await expectRestored()
  expect(await store.read(id)).toMatchObject({ enabled: false, showInTitlebar: true, error: undefined })
})


it.each(['replace', 'remove'] as const)('recovers %s around atomic configuration publication without losing unrelated edits', async operation => {
  await store.data(id, 'home_open_location', true, 'window')
  const otherSource = join(root, 'other')
  await cp(source, otherSource, { recursive: true })
  await writeFile(join(otherSource, 'PLUGIN.json'), JSON.stringify({ ...manifest, id: 'other' }))
  await store.install(otherSource)
  const original = await store.read(id)
  const snapshots: string[] = []
  const preview = operation === 'replace' ? await store.prepareInstall(source) : undefined
  faults.configurationWrite = async () => {
    const snapshot = join(root, `configuration-${snapshots.length}`)
    await cp(data, snapshot, { recursive: true })
    snapshots.push(snapshot)
  }
  if (operation === 'replace') await store.finishInstall(preview!.token, { replace: true, deleteData: true })
  else await store.uninstall(id)
  faults.configurationWrite = undefined
  expect(snapshots).toHaveLength(2)
  for (const snapshot of snapshots) {
    const path = join(snapshot, 'config/plugins.json'), config = JSON.parse(await readFile(path, 'utf8'))
    config.plugins.find((item: { id: string }) => item.id === 'other').show_in_titlebar = true
    await writeFile(path, JSON.stringify(config))
    const restarted = new PluginStore(snapshot)
    await restarted.recoverTransactions()
    expect(await restarted.read(id)).toMatchObject({ key: original.key, enabled: false })
    expect((await restarted.home(id)).location).toBe('window')
    expect(await restarted.read('other')).toMatchObject({ showInTitlebar: true })
    expect((await restarted.list()).map(item => item.id)).toEqual([id, 'other'])
    await restarted.recoverTransactions()
  }
})

it('ignores obsolete transaction directories without reading or modifying their contents', async () => {
  for (const name of ['.replace-old', '.remove-old']) {
    await mkdir(join(plugins, name))
    await writeFile(join(plugins, name, 'transaction.json'), '{broken old transaction')
  }
  await store.recoverTransactions()
  expect((await store.read(id)).error).toBeUndefined()
  for (const name of ['.replace-old', '.remove-old']) expect(await readFile(join(plugins, name, 'transaction.json'), 'utf8')).toBe('{broken old transaction')
})
