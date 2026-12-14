import { mkdtemp, mkdir, realpath, rm, writeFile, readFile, cp } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as atomic from '../atomicJson'
import { PluginStore } from './pluginStore'
import { pluginResourceRef } from '@shared/pluginTools'

let root: string, data: string, source: string
const manifest = { version: 0, id: 'shared-plugin', name: 'Shared', plugin_version: '1.0.0', api_version: 2,
  backend: 'backend.cjs', tools: [{ id: 'read_value', handler: 'read', description: 'Read', input_schema: { type: 'object' }, effect: 'read' }],
  skills: [{ id: 'guide', path: 'skills/guide/SKILL.md' }],
  settings: [{ key: 'label', label: 'Label', type: 'text', default: '' }, { key: 'token', label: 'Token', type: 'password', default: '' }] }
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'anas-expert-plugins-')))
  data = join(root, 'data'); source = join(root, 'source')
  await mkdir(data); await mkdir(join(source, 'skills/guide'), { recursive: true })
  await writeFile(join(source, 'PLUGIN.json'), JSON.stringify(manifest))
  await writeFile(join(source, 'backend.cjs'), 'module.exports = {}')
  await writeFile(join(source, 'skills/guide/SKILL.md'), '---\nname: guide\ndescription: Private guide\n---\nGuide')
})
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }) })
async function scoped(key: string, directory = join(data, 'experts', key)) {
  await mkdir(directory, { recursive: true })
  return new PluginStore(data, {}, { key, directory })
}

it.each(['values', 'capability_choices'])('rejects an explicit null %s without publishing a package', async field => {
  await writeFile(join(source, 'settings.json'), JSON.stringify({ version: 0, [field]: null }))
  const store = await scoped('aaaaaaaaaaaa')
  await expect(store.install(source)).rejects.toThrow('settings')
  expect(await store.list()).toEqual([])
})

it('ignores legacy dual-switch skills field in settings.json without error', async () => {
  await writeFile(join(source, 'settings.json'), JSON.stringify({ version: 0, skills: { guide: { model_available: false, user_available: true } } }))
  const store = await scoped('aaaaaaaaaaaa')
  const installed = await store.install(source)
  expect(installed.error).toBeUndefined()
  expect(installed.loadErrors).toBeUndefined()
})

it('retains registered contribution identities when settings JSON cannot be parsed', async () => {
  const store = await scoped('aaaaaaaaaaaa')
  await store.install(source)
  const before = await store.read(manifest.id), path = join(await store.packageDirectory(manifest.id), 'settings.json')
  await writeFile(path, '{')
  const damaged = await store.read(manifest.id)
  expect(damaged).toMatchObject({ enabled: false, errorPath: path, error: expect.any(String), key: before.key, resourceKeys: before.resourceKeys })
  expect(pluginResourceRef(damaged, 'skill', 'guide')).toBe(pluginResourceRef(before, 'skill', 'guide'))
  expect(await readFile(path, 'utf8')).toBe('{')
})

it.each(['global', 'expert'])('reports invalid %s package setting entries without hiding healthy contributions or rewriting values', async scope => {
  const store = scope === 'global' ? new PluginStore(data) : await scoped('aaaaaaaaaaaa')
  await store.install(source)
  const path = join(await store.packageDirectory(manifest.id), 'settings.json')
  const content = JSON.stringify({ version: 0, capability_choices: { tool: { read_value: 'invalid' }, skill: { guide: 'invalid' } },
    values: { label: { invalid: true } } })
  await writeFile(path, content)
  const plugin = await store.read(manifest.id)
  expect(plugin.enabled).toBe(true)
  expect(plugin.error).toBeUndefined()
  expect(plugin.loadErrors).toHaveLength(3)
  expect(plugin.capabilityChoices?.tool?.read_value).toBe(false)
  expect(plugin.capabilityChoices?.skill?.guide).toBe(false)
  expect(plugin.manifest?.skills?.map(item => item.id)).toEqual(['guide'])
  await expect(store.settings(manifest.id)).rejects.toThrow('setting')
  expect(await readFile(path, 'utf8')).toBe(content)
})

it('preserves a manual settings edit that arrives while a package switch is being saved', async () => {
  const store = await scoped('aaaaaaaaaaaa')
  await store.install(source)
  const path = join(await store.packageDirectory(manifest.id), 'settings.json')
  const external = JSON.stringify({ version: 0, values: { label: 'Changed outside the editor' } })
  const write = atomic.writeJsonFileAtomic
  vi.spyOn(atomic, 'writeJsonFileAtomic').mockImplementation(async (target, value, check) => {
    if (target === path) await writeFile(path, external)
    await write(target, value, check)
  })
  await expect(store.setCapabilityEnabled(manifest.id, 'skill', ['guide'], false)).rejects.toThrow('changed')
  expect(await readFile(path, 'utf8')).toBe(external)
})

it('keeps global and two experts with the same plugin ID independent, including concurrent registration', async () => {
  const global = new PluginStore(data), first = await scoped('aaaaaaaaaaaa'), second = await scoped('bbbbbbbbbbbb')
  await Promise.all([global, first, second].map(store => store.exclusive(() => store.install(source))))
  await first.setEnabled(manifest.id, false)
  await first.setCapabilityEnabled(manifest.id, 'skill', ['guide'], false)
  await second.setCapabilityEnabled(manifest.id, 'tool', ['read_value'], false)
  const items = await Promise.all([global, first, second].map(store => store.read(manifest.id)))
  expect(new Set(items.map(item => item.key)).size).toBe(3)
  expect(items.map(item => item.enabled)).toEqual([true, false, true])
  expect(items[0].capabilityChoices?.skill?.guide ?? true).toBe(true)
  expect(items[1].capabilityChoices?.skill?.guide).toBe(false)
  expect(items[2].capabilityChoices?.tool?.read_value).toBe(false)
  expect(await global.resolveTools([pluginResourceRef(items[0], 'tool', 'read_value')])).toHaveLength(1)
  await expect(global.resolveTools([pluginResourceRef(items[2], 'tool', 'read_value')])).rejects.toThrow('unavailable')
  await Promise.all([global, second].map((store, index) => store.data(manifest.id, 'local', true, index)))
  expect(await global.data(manifest.id, 'local')).toBe(0)
  expect(await second.data(manifest.id, 'local')).toBe(1)
  await second.uninstall(manifest.id, true)
  expect(await second.list()).toEqual([])
  expect(await global.list()).toHaveLength(1)
  expect(await first.list()).toHaveLength(1)
})

it.each(['uninstall', 'replace'])('preserves expert data and credentials when deleting global experts plugin data during %s', async operation => {
  const privateStore = await scoped('aaaaaaaaaaaa'), global = new PluginStore(data)
  await privateStore.install(source)
  await privateStore.data(manifest.id, 'marker', true, 'private-state')
  const settings = await privateStore.settings(manifest.id)
  await privateStore.settings(manifest.id, { revision: settings.revision, values: { label: 'Private', token: 'private-token' } })
  await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, id: 'experts' }))
  await global.install(source)
  await global.data('experts', 'marker', true, 'global-state')
  if (operation === 'uninstall') await global.uninstall('experts', true)
  else await global.finishInstall((await global.prepareInstall(source)).token, { replace: true, deleteData: true })
  expect(await privateStore.data(manifest.id, 'marker')).toBe('private-state')
  expect((await privateStore.settings(manifest.id)).values).toEqual({ label: 'Private', token: 'private-token' })
})

it('distributes portable settings by copying the expert directory without host registrations, data or passwords', async () => {
  const first = await scoped('aaaaaaaaaaaa')
  await first.install(source)
  await first.setCapabilityEnabled(manifest.id, 'tool', ['read_value'], false)
  await first.setCapabilityEnabled(manifest.id, 'skill', ['guide'], false)
  const initial = await first.settings(manifest.id)
  await first.settings(manifest.id, { revision: initial.revision, values: { label: 'Portable', token: 'local-secret' } })
  await first.data(manifest.id, 'state', true, 'first machine')
  const copiedDirectory = join(root, 'second-machine/expert')
  await cp(first.expert!.directory, copiedDirectory, { recursive: true })
  const second = new PluginStore(join(root, 'second-machine'), {}, { key: 'cccccccccccc', directory: copiedDirectory })
  const copied = await second.read(manifest.id)
  expect(copied.key).not.toBe((await first.read(manifest.id)).key)
  expect(copied.capabilityChoices?.tool?.read_value).toBe(false)
  expect(copied.capabilityChoices?.skill?.guide).toBe(false)
  expect((await second.settings(manifest.id)).values).toEqual({ label: 'Portable', token: '' })
  expect(await second.data(manifest.id, 'state')).toBeNull()
  const settings = await readFile(join(copiedDirectory, 'plugins/shared-plugin/settings.json'), 'utf8')
  expect(settings).not.toContain('local-secret')
  expect(settings).not.toContain(copied.key!)
  expect(await new PluginStore(join(root, 'second-machine')).list()).toEqual([])
})

it('preserves private settings on replacement and rejects malformed incoming settings before changing live files', async () => {
  const store = await scoped('aaaaaaaaaaaa')
  await store.install(source)
  await store.setEnabled(manifest.id, false)
  await store.setCapabilityEnabled(manifest.id, 'skill', ['guide'], false)
  await store.finishInstall((await store.prepareInstall(source)).token, { replace: true })
  expect(await store.read(manifest.id)).toMatchObject({ enabled: false, capabilityChoices: { skill: { guide: false } } })
  await writeFile(join(source, 'settings.json'), JSON.stringify({ version: 0, capability_choices: { skill: { guide: 'bad' } } }))
  await expect(store.prepareInstall(source)).rejects.toThrow('switch')
  expect(await store.read(manifest.id)).toMatchObject({ enabled: false, capabilityChoices: { skill: { guide: false } } })
})

it.each(['global', 'expert'])('rejects incompatible preserved settings before replacing a %s package', async scope => {
  const store = scope === 'global' ? new PluginStore(data) : await scoped('aaaaaaaaaaaa')
  await store.install(source)
  const initial = await store.settings(manifest.id)
  await store.settings(manifest.id, { revision: initial.revision, values: { label: 'Saved text', token: 'local-secret' } })
  await store.data(manifest.id, 'marker', true, 'preserved')
  const directory = await store.packageDirectory(manifest.id)
  const before = await Promise.all(['PLUGIN.json', 'settings.json'].map(file => readFile(join(directory, file), 'utf8')))
  const hostBefore = await readFile(join(data, 'config/plugins.json'), 'utf8')
  for (const field of [{ type: 'number', default: 0 }, { type: 'password', default: '' }, { type: 'text', default: '', max_length: 2 }]) {
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, plugin_version: '2.0.0',
      settings: [{ key: 'label', label: 'Label', ...field }, manifest.settings[1]] }))
    const stop = vi.fn(), preview = await store.prepareInstall(source)
    await expect(store.finishInstall(preview.token, { replace: true, deleteData: true }, stop)).rejects.toThrow(/setting/i)
    expect(stop).not.toHaveBeenCalled()
    expect(await Promise.all(['PLUGIN.json', 'settings.json'].map(file => readFile(join(directory, file), 'utf8')))).toEqual(before)
    expect(await readFile(join(data, 'config/plugins.json'), 'utf8')).toBe(hostBefore)
    expect(await store.data(manifest.id, 'marker')).toBe('preserved')
    expect((await store.settings(manifest.id)).values).toEqual({ label: 'Saved text', token: 'local-secret' })
    expect((await store.read(manifest.id)).error).toBeUndefined()
  }
})

it('revalidates settings written during shutdown before publishing the replacement', async () => {
  const store = await scoped('aaaaaaaaaaaa')
  await store.install(source)
  await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, plugin_version: '2.0.0',
    settings: [{ ...manifest.settings[0], max_length: 2 }, manifest.settings[1]] }))
  const preview = await store.prepareInstall(source)
  await expect(store.finishInstall(preview.token, { replace: true }, async () => {
    const current = await store.settings(manifest.id)
    await store.settings(manifest.id, { revision: current.revision, values: { label: 'Written during shutdown', token: '' } })
  })).rejects.toThrow('Invalid plugin setting: label')
  expect((await store.read(manifest.id)).manifest?.pluginVersion).toBe('1.0.0')
  expect((await store.settings(manifest.id)).values.label).toBe('Written during shutdown')
})
