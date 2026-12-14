import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'stubborn-fs'
import { createWriteStream } from 'node:fs'
import { chmod, cp, lstat, mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ZipFile } from 'yazl'
import { PluginStore, validateBundledPluginZip } from './pluginStore'
import { pluginDisplayText } from '@shared/plugins'
import { pluginResourceRef } from '@shared/pluginTools'

let root: string
let source: string
let store: PluginStore
async function hostConfig() { return JSON.parse(await readFile(join(root, 'data/config/plugins.json'), 'utf8')) }
async function savedPlugin() { return (await hostConfig()).plugins.find((item: { id: string }) => item.id === manifest.id) }
async function toolRef(id: string) { return pluginResourceRef(await store.read(manifest.id), 'tool', id) }
const manifest = { version: 0, id: 'test-plugin', name: 'Test', plugin_version: '1.0.0', api_version: 2, ui: 'index.html' }
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'anas-plugins-test-')))
  source = join(root, 'source')
  await mkdir(source)
  await mkdir(join(root, 'data'))
  await writeFile(join(source, 'PLUGIN.json'), JSON.stringify(manifest))
  await writeFile(join(source, 'index.html'), '<p>Hello</p>')
  store = new PluginStore(join(root, 'data'))
})
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }) })

describe('plugin installation and data', () => {
  it.each(['global', 'expert'] as const)('does not create a %s plugin directory while reading or recovering an empty catalog', async scope => {
    const directory = scope === 'expert' ? join(root, 'expert') : join(root, 'data')
    if (scope === 'expert') {
      await mkdir(directory)
      store = new PluginStore(join(root, 'data'), {}, { key: 'aaaaaaaaaaaa', directory })
    }
    const plugins = join(directory, 'plugins')
    for (let refresh = 0; refresh < 2; refresh++) {
      await store.recoverTransactions()
      expect(await store.list()).toEqual([])
      await expect(lstat(plugins)).rejects.toMatchObject({ code: 'ENOENT' })
    }
    await store.install(source)
    expect((await store.list()).map(plugin => plugin.id)).toEqual([manifest.id])
    expect(await readFile(join(plugins, manifest.id, 'index.html'), 'utf8')).toBe('<p>Hello</p>')
  })

  it('reports an invalid plugin root during recovery instead of treating it as empty', async () => {
    const plugins = join(root, 'data/plugins')
    await writeFile(plugins, 'Keep this file')
    await expect(store.recoverTransactions()).rejects.toThrow('Plugin directory is not a managed directory.')
    expect(await readFile(plugins, 'utf8')).toBe('Keep this file')
  })

  it('attaches definition, contribution and settings diagnostics to their actual files', async () => {
    await store.install(source)
    const directory = await store.packageDirectory(manifest.id)
    await writeFile(join(directory, 'PLUGIN.json'), JSON.stringify({ ...manifest, tools: [null],
      skills: [{ id: 'guide', path: 'skills/guide/SKILL.md' }] }))
    await writeFile(join(directory, 'settings.json'), JSON.stringify({ version: 0, enabled: 'invalid' }))
    const plugin = await store.read(manifest.id)
    expect(plugin.loadErrors?.map(issue => issue.path)).toEqual([
      join(directory, 'PLUGIN.json'), join(directory, 'skills/guide/SKILL.md'), join(directory, 'settings.json')
    ])
    expect(plugin.error).toBeUndefined()
    await writeFile(join(directory, 'settings.json'), '{')
    expect(await store.read(manifest.id)).toMatchObject({ errorPath: join(directory, 'settings.json'), error: expect.any(String) })
    await writeFile(join(directory, 'PLUGIN.json'), '{')
    expect(await store.read(manifest.id)).toMatchObject({ errorPath: join(directory, 'PLUGIN.json'), error: expect.any(String) })
  })

  it('locates errors in bundled defaults and host overrides without conflating the two files', async () => {
    const bundled = new PluginStore(join(root, 'data'), { [manifest.id]: source })
    await writeFile(join(source, 'settings.json'), JSON.stringify({ version: 0, enabled: 'invalid' }))
    expect((await bundled.read(manifest.id)).loadErrors).toEqual([expect.objectContaining({ path: join(source, 'settings.json') })])
    const override = join(root, 'data/db/plugins', manifest.id, 'settings.json')
    await writeFile(override, JSON.stringify({ version: 0, enabled: 'invalid' }))
    expect((await bundled.read(manifest.id)).loadErrors).toEqual([expect.objectContaining({ path: override })])
    await writeFile(override, '{')
    expect(await bundled.read(manifest.id)).toMatchObject({ errorPath: override, error: expect.any(String) })
  })

  it.each(['tool-switch', 'tool-group', 'capabilities', 'skill-switch', 'skill-group', 'enabled'] as const)('repairs a damaged %s through its control without resetting unrelated settings', async damage => {
    await mkdir(join(source, 'skills/guide'), { recursive: true })
    await writeFile(join(source, 'skills/guide/SKILL.md'), '---\nname: guide\ndescription: Guide\n---\nInstructions')
    await writeFile(join(source, 'backend.cjs'), 'module.exports = {}')
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, backend: 'backend.cjs',
      tools: ['echo', 'other'].map(id => ({ id, handler: id, description: id, effect: 'read', input_schema: { type: 'object' } })),
      skills: [{ id: 'guide', path: 'skills/guide/SKILL.md' }] }))
    await mkdir(join(root, 'expert'))
    const expertStore = new PluginStore(join(root, 'data'), {}, { key: 'aaaaaaaaaaaa', directory: join(root, 'expert') })
    await expertStore.install(source)
    const path = join(await expertStore.packageDirectory(manifest.id), 'settings.json')
    const settings = { version: 0, values: null, ...(damage === 'tool-switch' ? { capability_choices: { tool: { echo: 'bad', other: 'also bad' } } }
      : damage === 'tool-group' ? { capability_choices: { tool: null } }
      : damage === 'capabilities' ? { capability_choices: null }
      : damage === 'skill-switch' ? { capability_choices: { skill: { guide: 'bad' } } }
      : damage === 'skill-group' ? { capability_choices: { skill: null } } : { enabled: 'bad' }) }
    await writeFile(path, JSON.stringify(settings))
    expect((await expertStore.read(manifest.id)).loadErrors?.length).toBeGreaterThan(1)
    if (damage.startsWith('skill')) {
      const choices = await expertStore.setCapabilityEnabled(manifest.id, 'skill', ['guide'], true)
      expect(choices.skill).toEqual({ guide: true })
    } else if (damage === 'enabled') {
      await expertStore.setEnabled(manifest.id, true)
      expect((await expertStore.read(manifest.id)).enabled).toBe(true)
    } else {
      const choices = await expertStore.setCapabilityEnabled(manifest.id, 'tool', ['echo'], true)
      expect(choices.tool).toEqual({ echo: true, other: false })
    }
    const saved = JSON.parse(await readFile(path, 'utf8'))
    expect(saved.values).toBeNull()
    if (damage === 'tool-switch') expect(saved.capability_choices.tool.other).toBe('also bad')
    expect((await expertStore.read(manifest.id)).loadErrors).toHaveLength(damage === 'tool-switch' ? 2 : 1)
    await expect(expertStore.packageSettings(manifest.id)).rejects.toThrow()
  })

  it.each(['tool', 'prompt', 'skill', 'values', 'capability_choices'] as const)('isolates a malformed %s settings group and preserves the file', async group => {
    await mkdir(join(source, 'skills/guide'), { recursive: true })
    await writeFile(join(source, 'skills/guide/SKILL.md'), '---\nname: guide\ndescription: Guide\n---\nGuide body')
    await writeFile(join(source, 'tone.md'), 'Healthy prompt')
    await writeFile(join(source, 'backend.cjs'), 'module.exports = {}')
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, backend: 'backend.cjs',
      tools: [{ id: 'echo', handler: 'echo', description: 'Echo', effect: 'read', input_schema: { type: 'object' } }],
      skills: [{ id: 'guide', path: 'skills/guide/SKILL.md' }], prompts: [{ id: 'tone', path: 'tone.md', description: 'Tone' }] }))
    await store.install(source)
    const settings = { version: 0, ...(group === 'tool' || group === 'prompt' || group === 'skill'
      ? { capability_choices: { [group]: null } } : { [group]: null }) }
    const content = JSON.stringify(settings), path = join(await store.packageDirectory(manifest.id), 'settings.json')
    await writeFile(path, content)
    const plugin = await store.read(manifest.id)
    expect(plugin.error).toBeUndefined(); expect(plugin.enabled).toBe(true)
    expect(plugin.loadErrors).toHaveLength(1)
    expect(plugin.capabilityChoices?.tool?.echo ?? true).toBe(!['tool', 'capability_choices'].includes(group))
    expect(plugin.capabilityChoices?.prompt?.tone ?? true).toBe(!['prompt', 'capability_choices'].includes(group))
    expect(plugin.capabilityChoices?.skill?.guide ?? true).toBe(!['skill', 'capability_choices'].includes(group))
    if (!['prompt', 'capability_choices'].includes(group)) expect(await store.promptText(manifest.id, 'tone.md')).toBe('Healthy prompt')
    if (!['tool', 'capability_choices'].includes(group)) expect(await store.resolveTools([pluginResourceRef(plugin, 'tool', 'echo')])).toHaveLength(1)
    else await expect(store.resolveTools([pluginResourceRef(plugin, 'tool', 'echo')])).rejects.toThrow('unavailable')
    await expect(store.packageSettings(manifest.id)).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe(content)
  })

  it('isolates invalid declarations and missing files while retaining healthy plugin contributions', async () => {
    await store.install(source)
    const directory = await store.packageDirectory(manifest.id)
    await mkdir(join(directory, 'skills/guide'), { recursive: true })
    await writeFile(join(directory, 'skills/guide/SKILL.md'), '---\nname: guide\ndescription: Guide\n---\nInstructions')
    await writeFile(join(directory, 'PROMPT.md'), 'Healthy instruction')
    await writeFile(join(directory, 'backend.cjs'), 'module.exports = {}')
    const content = JSON.stringify({ ...manifest, ui: 'missing.html', backend: 'backend.cjs',
      tools: [{ id: 'broken', effect: 'invalid' }, { id: 'echo', handler: 'echo', description: 'Echo', effect: 'read', input_schema: { type: 'object' } }],
      skills: [{ id: 'missing', path: 'skills/missing/SKILL.md' }, { id: 'guide', path: 'skills/guide/SKILL.md' }],
      prompts: [{ id: 'broken', path: '../outside.md', description: 'Bad' }, { id: 'healthy', path: 'PROMPT.md', description: 'Healthy' }] })
    await writeFile(join(directory, 'PLUGIN.json'), content)
    const plugin = await store.read(manifest.id)
    expect(plugin.error).toBeUndefined()
    expect(plugin.enabled).toBe(true)
    expect(plugin.loadErrors).toHaveLength(4)
    expect(plugin.manifest?.ui).toBeUndefined()
    expect(plugin.manifest?.skills?.map(item => item.id)).toEqual(['guide'])
    expect(plugin.manifest?.prompts?.map(item => item.id)).toEqual(['healthy'])
    expect((await store.resolveTools([pluginResourceRef(plugin, 'tool', 'echo')])).map(tool => tool.name)).toEqual(['plugin__test-plugin__echo'])
    expect(await store.promptText(manifest.id, 'PROMPT.md')).toBe('Healthy instruction')
    expect(await readFile(join(directory, 'PLUGIN.json'), 'utf8')).toBe(content)
    await rm(join(directory, 'backend.cjs'))
    const withoutBackend = await store.read(manifest.id)
    expect(withoutBackend.manifest?.tools).toEqual([])
    expect(withoutBackend.manifest?.skills?.map(item => item.id)).toEqual(['guide'])
    expect(withoutBackend.error).toBeUndefined()
  })

  it('ignores obsolete host settings even when damaged and checks new registration keys', async () => {
    const old = join(root, 'data/db/plugins/test-plugin/anas-installation.json')
    await mkdir(dirname(old), { recursive: true })
    await writeFile(old, '{broken installation')
    await writeFile(join(dirname(old), 'state.json'), '{broken old preference')
    const first = await store.install(source)
    expect(first).toMatchObject({ enabled: true, showInTitlebar: false, error: undefined })
    expect((await store.home(first.id)).location).toBe('sidebar')
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, id: 'healthy-plugin' }))
    const healthy = await store.install(source)
    expect(healthy.key).not.toBe(first.key)
    expect(await readFile(old, 'utf8')).toBe('{broken installation')
    expect(await readFile(join(dirname(old), 'state.json'), 'utf8')).toBe('{broken old preference')
    const config = await hostConfig()
    config.plugins[0].key = healthy.key
    await writeFile(join(root, 'data/config/plugins.json'), JSON.stringify(config))
    expect((await store.read(healthy.id)).error).toContain('Duplicate plugin registration key')
  })

  it('keeps registration outside packages, preserves replacement, and gives copied packages independent keys', async () => {
    const first = await store.install(source)
    const sourceText = await readFile(join(source, 'PLUGIN.json'), 'utf8')
    const preview = await store.prepareInstall(source)
    const replaced = await store.finishInstall(preview.token, { replace: true })
    expect(replaced.key).toBe(first.key)
    const copy = join(root, 'copy')
    await cp(source, copy, { recursive: true })
    await writeFile(join(copy, 'PLUGIN.json'), JSON.stringify({ ...manifest, id: 'copied-plugin' }))
    const copied = await store.install(copy)
    expect(copied.key).not.toBe(first.key)
    expect(await readFile(await store.packageFile(manifest.id, 'PLUGIN.json'), 'utf8')).toBe(sourceText)
    await store.uninstall(manifest.id)
    expect((await store.install(source)).key).not.toBe(first.key)
  })
  it('installs linked manifests and read-only entries as independent writable files', async () => {
    await rename(join(source, 'PLUGIN.json'), join(source, 'manifest.json'))
    await symlink('manifest.json', join(source, 'PLUGIN.json'), 'file')
    await symlink('index.html', join(source, 'linked.html'), 'file')
    await chmod(join(source, 'index.html'), 0o444)
    await store.install(join(source, 'PLUGIN.json'))
    await rename(source, join(root, 'moved'))
    const entry = await store.packageFile(manifest.id, 'linked.html')
    expect((await lstat(entry)).isFile()).toBe(true)
    expect((await stat(entry)).mode & 0o200).toBe(0o200)
    await writeFile(entry, 'edited')
    expect(await readFile(join(root, 'moved', 'index.html'), 'utf8')).toBe('<p>Hello</p>')
  })

  it('writes host settings only in config and leaves obsolete installation files unchanged', async () => {
    await store.install(source)
    const old = join(root, 'data/plugins/test-plugin/installation.json')
    await writeFile(old, '{broken old state')
    await store.setEnabled(manifest.id, false)
    await store.setShowInTitlebar(manifest.id, true)
    expect(await savedPlugin()).toMatchObject({ enabled: false, show_in_titlebar: true })
    expect(await readFile(old, 'utf8')).toBe('{broken old state')
    await expect(stat(join(root, 'data/db/plugins/test-plugin/anas-installation.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('removes only host installation settings when uninstalling with retained plugin data', async () => {
    await store.install(source)
    await store.data(manifest.id, 'draft', true, 'kept')
    await store.setShowInTitlebar(manifest.id, true)
    await store.setEnabled(manifest.id, false)
    await store.uninstall(manifest.id)
    const data = join(root, 'data/db/plugins/test-plugin')
    await expect(stat(join(data, 'anas-installation.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(JSON.parse(await readFile(join(data, 'state.json'), 'utf8')).values.draft).toBe('kept')
    await store.install(source)
    expect(await store.read(manifest.id)).toMatchObject({ enabled: true, showInTitlebar: false, error: undefined })
    expect(await store.data(manifest.id, 'draft')).toBe('kept')
  })

  it('uses db/plugins for new data and leaves the obsolete data directory untouched', async () => {
    await store.install(source)
    const legacy = join(root, 'data/plugins_data', manifest.id)
    await mkdir(legacy, { recursive: true })
    const previous = '{"version":0,"values":{"draft":"old"}}'
    await writeFile(join(legacy, 'state.json'), previous)
    expect(await store.data(manifest.id, 'draft')).toBeNull()
    await store.data(manifest.id, 'draft', true, 'new')
    expect(JSON.parse(await readFile(join(root, 'data/db/plugins', manifest.id, 'state.json'), 'utf8')).values.draft).toBe('new')
    expect(await readFile(join(legacy, 'state.json'), 'utf8')).toBe(previous)
  })

  it('validates the db parent before creating or accessing a plugin data directory', async () => {
    await store.install(source)
    await store.directory('db/plugins', manifest.id, true)
    const outside = join(root, 'outside')
    await mkdir(outside)
    await rm(join(root, 'data/db'), { recursive: true })
    await symlink(outside, join(root, 'data/db'), process.platform === 'win32' ? 'junction' : 'dir')
    await expect(store.data(manifest.id, 'draft', true, 'value')).rejects.toThrow('managed directory')
    expect(await readdir(outside)).toEqual([])
  })

  it('loads bundled code without installation, persists disabling, and preserves preferences across bundled updates', async () => {
    store = new PluginStore(join(root, 'data'), { [manifest.id]: source })
    expect(await store.list()).toEqual([expect.objectContaining({ id: manifest.id, builtin: true, enabled: true })])
    await store.data(manifest.id, 'choice', true, 'kept')
    await store.setEnabled(manifest.id, false)
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, plugin_version: '1.0.1' }))
    store = new PluginStore(join(root, 'data'), { [manifest.id]: source })
    expect(await store.read(manifest.id)).toMatchObject({ enabled: false, manifest: { pluginVersion: '1.0.1' } })
    await expect(store.uninstall(manifest.id, true)).rejects.toThrow('cannot be uninstalled')
    await expect(store.install(source)).rejects.toThrow('cannot be replaced')
    await store.setEnabled(manifest.id, true)
    expect(await store.data(manifest.id, 'choice')).toBe('kept')
    await writeFile(join(root, 'data/config/plugins.json'), 'null')
    expect(await store.read(manifest.id)).toMatchObject({ enabled: false, error: expect.any(String) })
    await writeFile(join(root, 'data/config/plugins.json'), '{broken')
    expect(await store.read(manifest.id)).toMatchObject({ enabled: false, builtin: true, error: expect.any(String) })
  })
  it('reports a bundled ID collision without replacing the existing installed plugin or its data', async () => {
    await store.install(source)
    await store.data(manifest.id, 'choice', true, 'existing')
    const bundled = new PluginStore(join(root, 'data'), { [manifest.id]: source })
    expect(await bundled.read(manifest.id)).toMatchObject({ enabled: false, error: expect.stringContaining('already uses') })
    expect(await store.read(manifest.id)).toMatchObject({ enabled: true })
    expect(await store.data(manifest.id, 'choice')).toBe('existing')
  })
  it('scopes temporary directories under the configured data root and recreates them after cleanup', async () => {
    const temp = await store.directory('tmp', manifest.id, true)
    expect(temp).toBe(join(root, 'data', 'tmp', 'anas-plugin-test-plugin'))
    expect(await store.directory('tmp', 'a'.repeat(64), true)).not.toBe(temp)
    expect(await store.directory('db/plugins', manifest.id, true)).toBe(join(root, 'data', 'db/plugins', manifest.id))
    await writeFile(join(temp, 'disposable'), 'test')
    await rm(join(root, 'data', 'tmp'), { recursive: true })
    expect(await store.directory('tmp', manifest.id, true)).toBe(temp)
    expect(await readdir(temp)).toEqual([])
    await rm(temp, { recursive: true })
    await symlink(source, temp, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(store.directory('tmp', manifest.id, true)).rejects.toThrow('managed directory')
  })

  it('persists ordinary settings, detects concurrent edits and form changes, and preserves existing data', async () => {
    const settings = [{ key: 'enabled', label: 'Enabled', type: 'boolean', default: true }, { key: 'count', label: 'Count', type: 'number', default: 4, minimum: 0 }]
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, settings }))
    await store.install(join(source, 'PLUGIN.json'))
    const initial = await store.settings(manifest.id)
    expect(initial.values).toEqual({ enabled: true, count: 4 })
    const first = await store.settings(manifest.id, { revision: initial.revision, values: { enabled: false, count: 0 } })
    expect(first.values).toEqual({ enabled: false, count: 0 })
    await expect(store.settings(manifest.id, { revision: initial.revision, values: initial.values })).rejects.toThrow('changed')
    await expect(store.settings(manifest.id, { revision: first.revision, values: { enabled: false, count: -1 } })).rejects.toThrow('Invalid')
    expect(await store.settings(manifest.id)).toEqual(first)
    await store.setEnabled(manifest.id, false)
    expect(await store.settings(manifest.id)).toEqual(first)
    await expect(store.settings(manifest.id, { revision: first.revision, values: first.values })).rejects.toThrow('disabled')
    await store.setEnabled(manifest.id, true)
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, settings: [...settings, { key: 'label', label: 'Label', type: 'text', default: '' }] }))
    const replacement = await store.prepareInstall(join(source, 'PLUGIN.json'))
    await store.finishInstall(replacement.token, { replace: true })
    const updated = await store.settings(manifest.id)
    expect(updated.values).toEqual({ enabled: false, count: 0, label: '' })
    await expect(store.settings(manifest.id, { revision: first.revision, values: first.values })).rejects.toThrow('changed')
    const path = join(await store.packageDirectory(manifest.id), 'settings.json')
    await writeFile(path, '{broken')
    await expect(store.settings(manifest.id)).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe('{broken')
  })
  it('saves query credentials in plugin settings and reads them after restarting the store', async () => {
    const settings = [
      { key: 'query_id', label: 'Query ID', type: 'text', default: '' },
      { key: 'query_key', label: 'Query key', type: 'password', default: '', max_length: 256 }
    ]
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, settings }))
    await store.install(source)
    const initial = await store.settings(manifest.id)
    expect(initial.values).toEqual({ query_id: '', query_key: '' })
    const path = join(root, 'data/db/plugins/test-plugin/credentials.json')
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
    const saved = await store.settings(manifest.id, { revision: initial.revision, values: { query_id: 'fixture-id', query_key: 'fixture-secret' } })
    store = new PluginStore(join(root, 'data'))
    expect(await store.settings(manifest.id)).toEqual(saved)
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ version: 0, values: { query_key: 'fixture-secret' } })
    expect((await store.packageSettings(manifest.id)).values).toEqual({ query_id: 'fixture-id' })
    await expect(stat(join(root, 'data/.env'))).rejects.toMatchObject({ code: 'ENOENT' })
    await store.settings(manifest.id, { revision: saved.revision, values: { query_id: '', query_key: '' } })
    expect((await store.settings(manifest.id)).values).toEqual(initial.values)
  })
  it('installs pure static contributions and validates their files and scopes before replacement', async () => {
    const staticManifest = { ...manifest, ui: undefined, skills: [{ id: 'local-guide', path: 'skills/guide/SKILL.md' }],
      prompts: [{ id: 'tone', path: 'tone.md', description: 'A concise tone.' }] }
    await mkdir(join(source, 'skills/guide'), { recursive: true })
    await writeFile(join(source, 'skills/guide/SKILL.md'), '---\nname: guide\ndescription: Guide\n---\nKeep the source meaning.\n')
    await writeFile(join(source, 'tone.md'), 'Be concise.')
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify(staticManifest))
    const installed = await store.install(join(source, 'PLUGIN.json'))
    expect(installed.manifest).toMatchObject({ skills: [{ id: 'local-guide' }], prompts: [{ id: 'tone', scope: 'all' }] })
    expect(installed.skillSummaries).toEqual([{ id: 'local-guide', name: 'guide', description: 'Guide' }])
    expect(installed.manifest?.backend).toBeUndefined()
    expect(await store.promptText(manifest.id, 'tone.md')).toBe('Be concise.')
    for (const changes of [
      { skills: [{ id: 'guide', path: 'missing/SKILL.md' }] },
      { prompts: [{ id: 'tone', path: '../tone.md', description: 'Invalid' }] },
      { prompts: [{ id: 'tone', path: 'tone.md', description: 'Invalid', scope: 'request-hook' }] }
    ]) {
      await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...staticManifest, ...changes }))
      await expect(store.prepareInstall(join(source, 'PLUGIN.json'))).rejects.toThrow()
      expect(await store.promptText(manifest.id, 'tone.md')).toBe('Be concise.')
    }
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify(staticManifest))
    await writeFile(join(source, 'tone.md'), 'x'.repeat(16 * 1024 + 1))
    await expect(store.prepareInstall(join(source, 'PLUGIN.json'))).rejects.toThrow('16 KiB')
    await store.setEnabled(manifest.id, false)
    await expect(store.promptText(manifest.id, 'tone.md')).rejects.toThrow('disabled')
    expect((await store.read(manifest.id)).skillSummaries).toEqual(installed.skillSummaries)
    const preview = await store.readPrompt(manifest.id, 'tone')
    expect(preview.content).toBe('Be concise.')
    expect(preview.resolvedPath).toBe(await realpath(join(await store.packageDirectory(manifest.id), 'tone.md')))
    await expect(store.readPrompt(manifest.id, '../tone.md')).rejects.toThrow('not declared')
    await expect(store.readPrompt(manifest.id, 'local-guide')).rejects.toThrow('not declared')
    // Previewing an intact prompt does not depend on unrelated skill files remaining valid.
    await rm(await store.packageFile(manifest.id, 'skills/guide/SKILL.md'))
    expect((await store.readPrompt(manifest.id, 'tone')).content).toBe(preview.content)
    await writeFile(await store.packageFile(manifest.id, 'tone.md'), 'Updated content.')
    expect((await store.readPrompt(manifest.id, 'tone')).content).toBe('Updated content.')
    await writeFile(await store.packageFile(manifest.id, 'tone.md'), 'x'.repeat(16 * 1024 + 1))
    await expect(store.readPrompt(manifest.id, 'tone')).rejects.toThrow('size limit')
  })
  it('reads bounded icon assets while disabled without granting access to plugin execution', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M1 1h20v20H1z"/></svg>'
    await writeFile(join(source, 'icon.svg'), svg)
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, icon: 'icon.svg' }))
    await store.install(join(source, 'PLUGIN.json'))
    await store.setEnabled(manifest.id, false)
    expect((await store.read(manifest.id)).manifest?.icon).toBe('icon.svg')
    const resource = await store.iconResource(manifest.id, 'icon.svg')
    expect(resource.mime).toBe('image/svg+xml')
    expect(resource.bytes.toString()).toBe(svg)
    await expect(store.requireEnabled(manifest.id)).rejects.toThrow('disabled')
    for (const path of ['index.html', '../icon.svg', 'missing.png']) await expect(store.iconResource(manifest.id, path)).rejects.toThrow()
    await writeFile(join(root, 'data/plugins/test-plugin/icon.svg'), 'x'.repeat(256 * 1024 + 1))
    await expect(store.iconResource(manifest.id, 'icon.svg')).rejects.toThrow('256 KiB')
    expect((await store.read(manifest.id)).error).toBeUndefined()
  })

  it('needs no existing config, copies a plugin and retains falsy data across reinstall', async () => {
    expect(await store.list()).toEqual([])
    expect((await store.install(join(source, 'PLUGIN.json'))).enabled).toBe(true)
    for (const [index, value] of [false, 0, '', [], null].entries()) await store.data(manifest.id, `key${index}`, true, value)
    expect(await store.data(manifest.id, 'missing')).toBeNull()
    await store.uninstall(manifest.id)
    expect(await store.list()).toEqual([])
    await store.install(join(source, 'PLUGIN.json'))
    for (const [index, value] of [false, 0, '', [], null].entries()) expect(await store.data(manifest.id, `key${index}`)).toEqual(value)
  })

  it('defaults a missing enabled field without migrating and rejects disabled calls', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    await writeFile(join(root, 'data/config/plugins.json'), '{"version":0}')
    expect((await store.read(manifest.id)).enabled).toBe(true)
    expect((await store.read(manifest.id)).showInTitlebar).toBe(false)
    await store.setEnabled(manifest.id, false)
    await expect(store.data(manifest.id, 'test')).rejects.toThrow('disabled')
    await store.setEnabled(manifest.id, true)
    expect(await store.data(manifest.id, 'test')).toBeNull()
  })

  it('preserves titlebar preferences across disabling, replacement and restart', async () => {
    await store.install(source)
    await store.setShowInTitlebar(manifest.id, true)
    await store.setEnabled(manifest.id, false)
    expect(await store.read(manifest.id)).toMatchObject({ enabled: false, showInTitlebar: true })
    await store.setShowInTitlebar(manifest.id, false)
    const preview = await store.prepareInstall(source)
    await store.finishInstall(preview.token, { replace: true })
    store = new PluginStore(join(root, 'data'))
    expect(await store.read(manifest.id)).toMatchObject({ enabled: false, showInTitlebar: false })
    await store.setShowInTitlebar(manifest.id, true)
    const next = await store.prepareInstall(source)
    await store.finishInstall(next.token, { replace: true })
    await store.setEnabled(manifest.id, true)
    expect(await new PluginStore(join(root, 'data')).read(manifest.id)).toMatchObject({ enabled: true, showInTitlebar: true })
    expect(await savedPlugin())
      .toMatchObject({ enabled: true, show_in_titlebar: true, key: expect.stringMatching(/^[a-f0-9]{12}$/) })
  })

  it('keeps built-in titlebar preferences separate from bundled code updates', async () => {
    store = new PluginStore(join(root, 'data'), { [manifest.id]: source })
    expect((await store.read(manifest.id)).showInTitlebar).toBe(false)
    await store.setShowInTitlebar(manifest.id, true)
    await store.setEnabled(manifest.id, false)
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, plugin_version: '1.0.1' }))
    store = new PluginStore(join(root, 'data'), { [manifest.id]: source })
    expect(await store.read(manifest.id)).toMatchObject({ enabled: false, showInTitlebar: true, manifest: { pluginVersion: '1.0.1' } })
  })

  it('rejects invalid titlebar preferences and plugins without a home without changing installation state', async () => {
    await store.install(source)
    const path = join(root, 'data/config/plugins.json')
    const before = await readFile(path, 'utf8')
    await expect(store.setShowInTitlebar(manifest.id, 'true' as unknown as boolean)).rejects.toThrow('preference')
    expect(await readFile(path, 'utf8')).toBe(before)
    await writeFile(join(root, 'data/plugins/test-plugin/PLUGIN.json'), JSON.stringify({ ...manifest, ui: undefined,
      prompts: [{ id: 'guide', path: 'guide.md', description: 'Guide' }] }))
    await writeFile(join(root, 'data/plugins/test-plugin/guide.md'), 'Guide body')
    await expect(store.setShowInTitlebar(manifest.id, true)).rejects.toThrow('no home page')
    expect(await readFile(path, 'utf8')).toBe(before)
    await writeFile(path, JSON.stringify({ version: 0, plugins: [{ id: manifest.id, show_in_titlebar: 'true' }] }))
    expect(await store.read(manifest.id)).toMatchObject({ enabled: false, error: expect.stringContaining('Invalid plugin host settings') })
  })

  it('does not overwrite a duplicate or install an incomplete/incompatible package', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    await expect(store.install(join(source, 'PLUGIN.json'))).rejects.toThrow('already installed')
    for (const update of [{ id: 'another-plugin', ui: 'missing.html' }, { api_version: 99 }, { ui: '../outside.html' }, { id: 'con' }]) {
      await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, ...update }))
      await expect(store.install(join(source, 'PLUGIN.json'))).rejects.toThrow()
    }
    expect(await store.list()).toHaveLength(1)
    expect((await store.read(manifest.id)).error).toBeUndefined()
  })

  it('isolates a damaged plugin and preserves invalid data instead of resetting it', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    await store.data(manifest.id, 'key', true, 'saved')
    const dataFile = join(root, 'data/db/plugins/test-plugin/state.json')
    await writeFile(dataFile, '{broken')
    await expect(store.data(manifest.id, 'key', true, 'new')).rejects.toThrow()
    expect(await readFile(dataFile, 'utf8')).toBe('{broken')
    await writeFile(join(root, 'data/plugins/test-plugin/PLUGIN.json'), '{}')
    expect((await store.list())[0].error).toContain('manifest version')
    await store.uninstall(manifest.id)
    expect(await readFile(dataFile, 'utf8')).toBe('{broken')
  })

  it('serializes concurrent data writes without losing independent keys', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    await Promise.all(Array.from({ length: 20 }, (_, index) => store.exclusive(() => store.data(manifest.id, `key${index}`, true, index))))
    for (let index = 0; index < 20; index++) expect(await store.data(manifest.id, `key${index}`)).toBe(index)
  })

  it('rejects path escape and linked installation directories without modifying their targets', async () => {
    await expect(store.install(join(source, '..'))).rejects.toThrow()
    await store.install(join(source, 'PLUGIN.json'))
    await expect(store.packageFile(manifest.id, '../installation.json')).rejects.toThrow()
    await store.uninstall(manifest.id)
    await symlink(source, join(root, 'data/plugins/test-plugin'), process.platform === 'win32' ? 'junction' : 'dir')
    await expect(store.uninstall(manifest.id)).rejects.toThrow('managed directory')
    expect(await readFile(join(source, 'index.html'), 'utf8')).toBe('<p>Hello</p>')
  })

  it('rejects package links outside the source and bounds persisted JSON size', async () => {
    const outside = join(root, 'outside')
    await mkdir(outside)
    await symlink(outside, join(source, 'outside'), process.platform === 'win32' ? 'junction' : 'dir')
    await expect(store.install(join(source, 'PLUGIN.json'))).rejects.toThrow('leaves its directory')
    await rm(join(source, 'outside'))
    await store.install(join(source, 'PLUGIN.json'))
    await store.data(manifest.id, 'text', true, 'previous')
    await expect(store.data(manifest.id, 'text', true, 'x'.repeat(1024 * 1024))).rejects.toThrow('limit')
    expect(await store.data(manifest.id, 'text')).toBe('previous')
  })
})

describe('optional data removal on uninstall', () => {
  it('deletes only the selected plugin data and permits a fresh installation', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    await store.data(manifest.id, 'home_open_location', true, 'window')
    const data = await store.directory('db/plugins', manifest.id, true)
    await writeFile(join(data, 'profiles.json'), '{broken credentials file')
    const other = join(root, 'data/db/plugins/other-plugin')
    await mkdir(other)
    await writeFile(join(other, 'state.json'), 'keep')
    await store.uninstall(manifest.id, true)
    await expect(stat(data)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(other, 'state.json'), 'utf8')).toBe('keep')
    await store.install(join(source, 'PLUGIN.json'))
    expect(await store.data(manifest.id, 'home_open_location')).toBeNull()
  })

  it('supports no saved data and rejects a non-boolean option before uninstalling', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    await expect(store.uninstall(manifest.id, 'true' as unknown as boolean)).rejects.toThrow('deletion option')
    expect((await store.read(manifest.id)).enabled).toBe(true)
    await store.uninstall(manifest.id, true)
    expect(await store.list()).toEqual([])
  })

  it('refuses linked data directories without uninstalling or touching their targets', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    const group = join(root, 'data/db/plugins')
    await mkdir(group, { recursive: true })
    const outside = join(root, 'outside-data')
    await mkdir(outside)
    await writeFile(join(outside, 'keep'), 'untouched')
    await rm(join(group, manifest.id), { recursive: true, force: true })
    await symlink(outside, join(group, manifest.id), process.platform === 'win32' ? 'junction' : 'dir')
    await expect(store.uninstall(manifest.id, true)).rejects.toThrow('managed directory')
    expect((await store.read(manifest.id)).error).toBeUndefined()
    expect(await readFile(join(outside, 'keep'), 'utf8')).toBe('untouched')
  })

  it('restores the installation when staging its data fails', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    await store.data(manifest.id, 'draft', true, 'keep')
    const rename = fs.retry.rename({ timeout: 2_000, interval: 25 })
    const data = join(root, 'data/db/plugins/test-plugin')
    vi.spyOn(fs.retry, 'rename').mockImplementation(() => async (from, to) => {
      if (from === data) throw new Error('Data directory is busy')
      return rename(from, to)
    })
    await expect(store.uninstall(manifest.id, true)).rejects.toThrow('busy')
    expect((await store.read(manifest.id)).enabled).toBe(true)
    expect(await store.data(manifest.id, 'draft')).toBe('keep')
    expect(await readdir(join(root, 'data/tmp'))).toEqual([])
  })

  it('preserves staged files when rolling back removal also fails', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    await store.data(manifest.id, 'draft', true, 'keep')
    const rename = fs.retry.rename({ timeout: 2_000, interval: 25 })
    const installation = join(root, 'data/plugins/test-plugin')
    const data = join(root, 'data/db/plugins/test-plugin')
    vi.spyOn(fs.retry, 'rename').mockImplementation(() => async (from, to) => {
      if (from === data || to === installation) throw new Error('Directory busy')
      return rename(from, to)
    })
    await expect(store.uninstall(manifest.id, true)).rejects.toThrow('preserved files remain')
    await rm(join(root, 'data/tmp'), { recursive: true, force: true })
    const [stage] = (await readdir(join(root, 'data/plugins'))).filter(name => name.startsWith('.transaction-remove-'))
    expect(await readFile(join(root, 'data/plugins', stage, 'previous/index.html'), 'utf8')).toBe('<p>Hello</p>')
    expect(JSON.parse(await readFile(join(root, 'data/db/plugins/test-plugin/state.json'), 'utf8')).values.draft).toBe('keep')
    expect(await store.read(manifest.id)).toMatchObject({ enabled: false, error: expect.stringContaining('preserved files remain') })
    vi.restoreAllMocks()
    const restarted = new PluginStore(store.dataDirectory)
    await restarted.recoverTransactions()
    expect(await restarted.read(manifest.id)).toMatchObject({ enabled: true, error: undefined })
    expect(await restarted.data(manifest.id, 'draft')).toBe('keep')
  })
})

describe('plugin home location', () => {
  it('uses the manifest default, stores a preference in host configuration and retains it across reinstall', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    expect((await store.home(manifest.id)).location).toBe('sidebar')
    await store.data(manifest.id, 'draft', true, 'keep')
    await store.data(manifest.id, 'home_open_location', true, 'window')
    expect((await store.home(manifest.id)).location).toBe('window')
    const saved = JSON.parse(await readFile(join(root, 'data/db/plugins/test-plugin/state.json'), 'utf8'))
    expect(saved.values).toEqual({ draft: 'keep' })
    expect(await savedPlugin()).toMatchObject({ home_open_location: 'window' })
    await store.uninstall(manifest.id)
    await store.install(join(source, 'PLUGIN.json'))
    expect((await store.home(manifest.id)).location).toBe('window')
    await store.data(manifest.id, 'home_open_location', true, null)
    expect((await store.home(manifest.id)).location).toBe('sidebar')
  })

  it('uses declared defaults and rejects unsupported choices without overwriting configuration', async () => {
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, home: { locations: ['window'], default_location: 'window' } }))
    await store.install(join(source, 'PLUGIN.json'))
    expect(await store.home(manifest.id)).toEqual({ location: 'window', locations: ['window'] })
    await store.data(manifest.id, 'home_open_location', true, 'window')
    for (const value of ['sidebar', 'invalid', false, 0, []]) {
      await expect(store.data(manifest.id, 'home_open_location', true, value)).rejects.toThrow('home location')
    }
    expect(await store.data(manifest.id, 'home_open_location')).toBe('window')
    await store.setEnabled(manifest.id, false)
    expect(await store.home(manifest.id)).toEqual({ location: 'window', locations: ['window'] })
    await expect(store.data(manifest.id, 'home_open_location', true, 'sidebar')).rejects.toThrow('home location')
    expect(await store.data(manifest.id, 'home_open_location')).toBe('window')
  })

  it('edits the home preference while disabled without enabling execution or changing other data', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    await store.data(manifest.id, 'draft', true, 'keep')
    await store.setEnabled(manifest.id, false)
    expect((await store.home(manifest.id)).location).toBe('sidebar')
    await store.data(manifest.id, 'home_open_location', true, 'window')
    expect((await store.home(manifest.id)).location).toBe('window')
    await expect(store.data(manifest.id, 'draft', true, 'change')).rejects.toThrow('disabled')
    await expect(store.requireEnabled(manifest.id)).rejects.toThrow('disabled')
    await store.setEnabled(manifest.id, true)
    expect((await store.home(manifest.id)).location).toBe('window')
    expect(await store.data(manifest.id, 'draft')).toBe('keep')
  })

  it('ignores obsolete stored preferences and rejects invalid home declarations', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    await store.data(manifest.id, 'draft', true, 'keep')
    const file = join(root, 'data/db/plugins/test-plugin/state.json')
    const broken = '{"version":0,"values":{"home_open_location":"invalid","draft":"keep"}}'
    await writeFile(file, broken)
    expect((await store.home(manifest.id)).location).toBe('sidebar')
    expect(await readFile(file, 'utf8')).toBe(broken)
    await store.data(manifest.id, 'home_open_location', true, 'sidebar')
    expect(await store.data(manifest.id, 'draft')).toBe('keep')
    await store.uninstall(manifest.id)
    for (const home of [{ locations: [] }, { locations: ['bad'] }, { locations: ['window'], default_location: 'sidebar' }, { default_location: false }]) {
      await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, home }))
      await expect(store.install(join(source, 'PLUGIN.json'))).rejects.toThrow('home')
    }
  })
})

describe('plugin language packs', () => {
  async function localized() {
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, lang: 'lang' }))
    await mkdir(join(source, 'lang'))
    await writeFile(join(source, 'lang/en.json'), JSON.stringify({ version: 0, _meta: { name: 'English' }, plugin: { name: 'Notebook', description: 'English description', settings_title: 'Notebook settings' }, actions: { save: 'Save' } }))
    await writeFile(join(source, 'lang/zh-CN.json'), JSON.stringify({ version: 0, _meta: { name: '简体中文' }, plugin: { name: '记事本', settings_title: '记事本设置' } }))
    await store.install(join(source, 'PLUGIN.json'))
    return join(root, 'data/plugins/test-plugin/lang')
  }

  it('reads user-added languages without a backend and resolves localized metadata per field', async () => {
    const lang = await localized()
    await writeFile(join(lang, 'fr.json'), JSON.stringify({ version: 0, _meta: { name: 'Français', author: 'Translator' }, plugin: { name: 'Carnet' }, actions: { save: 'Enregistrer' } }))
    const item = await store.read(manifest.id)
    expect(item.languages).toContainEqual(expect.objectContaining({ code: 'fr', name: 'Français', author: 'Translator' }))
    expect(pluginDisplayText(item, 'FR-ca')).toBe('Carnet')
    expect(pluginDisplayText(item, 'zh-TW')).toBe('记事本')
    expect(pluginDisplayText(item, 'fr', 'description')).toBe('English description')
    expect(pluginDisplayText(item, 'ja')).toBe('Notebook')
    expect(pluginDisplayText(item, 'zh-CN', 'settingsTitle')).toBe('记事本设置')
    expect(pluginDisplayText(item, 'fr', 'settingsTitle')).toBe('Notebook settings')
    expect((await store.languageResources(manifest.id)).resources.fr.actions).toEqual({ save: 'Enregistrer' })
    await store.setEnabled(manifest.id, false)
    await expect(store.languageResources(manifest.id)).rejects.toThrow('disabled')
  })

  it('isolates invalid packs, reports them, and keeps valid resources and original files', async () => {
    const lang = await localized()
    await writeFile(join(lang, 'fr.json'), '{broken')
    await writeFile(join(lang, 'ja.json'), '{"version":1}')
    const item = await store.read(manifest.id)
    expect(item.error).toBeUndefined()
    expect(item.loadErrors).toHaveLength(2)
    expect(item.loadErrors?.map(issue => issue.path)).toEqual([join(lang, 'fr.json'), join(lang, 'ja.json')])
    expect(pluginDisplayText(item, 'fr')).toBe('Notebook')
    expect(Object.keys((await store.languageResources(manifest.id)).resources)).toEqual(['en', 'zh-CN'])
    expect(await readFile(join(lang, 'fr.json'), 'utf8')).toBe('{broken')
  })

  it('uses language files from the new package on reinstall without merging previous edits', async () => {
    const lang = await localized()
    const french = '{"version":0,"_meta":{"name":"Français"},"plugin":{"name":"Mon carnet"}}'
    const edited = '{"version":0,"plugin":{"name":"My notebook"}}'
    await writeFile(join(lang, 'fr.json'), french)
    await writeFile(join(lang, 'en.json'), edited)
    await writeFile(join(lang, 'de.json'), '{unfinished')
    await store.setEnabled(manifest.id, false)
    await store.uninstall(manifest.id)
    await writeFile(join(source, 'lang/en.json'), '{"version":0,"plugin":{"name":"New English"}}')
    await writeFile(join(source, 'lang/zh-CN.json'), '{"version":0,"plugin":{"name":"新版记事本"}}')
    await store.install(join(source, 'PLUGIN.json'))
    await expect(stat(join(lang, 'fr.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(join(lang, 'de.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(pluginDisplayText(await store.read(manifest.id), 'en')).toBe('New English')
    expect(pluginDisplayText(await store.read(manifest.id), 'zh-CN')).toBe('新版记事本')
    await expect(stat(join(root, 'data/db/plugins/test-plugin'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reports oversized language files without disabling the plugin or preventing uninstall', async () => {
    const lang = await localized()
    await writeFile(join(lang, 'fr.json'), 'x'.repeat(128 * 1024 + 1))
    expect((await store.read(manifest.id)).loadErrors?.map(issue => issue.message).join()).toContain('size limit')
    expect((await store.read(manifest.id)).manifest?.id).toBe(manifest.id)
    expect(Object.keys((await store.languageResources(manifest.id)).resources)).toEqual(['en', 'zh-CN'])
    await store.uninstall(manifest.id)
    expect(await store.list()).toEqual([])
  })

  it('keeps other languages when a language entry cannot be read as a file', async () => {
    const lang = await localized()
    await mkdir(join(lang, 'aa.json'))
    const item = await store.read(manifest.id)
    expect(item.loadErrors).toEqual([expect.objectContaining({ path: join(lang, 'aa.json') })])
    expect(item.languages?.map(language => language.code)).toEqual(['en', 'zh-CN'])
    await rm(join(lang, 'aa.json'), { recursive: true })
    expect((await store.read(manifest.id)).loadErrors).toBeUndefined()
  })

  it('rejects a language directory link outside the package without reading or removing its files', async () => {
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, lang: 'lang' }))
    await store.install(join(source, 'PLUGIN.json'))
    const outside = join(root, 'outside-languages')
    await mkdir(outside)
    await writeFile(join(outside, 'en.json'), '{"version":0}')
    await symlink(outside, join(root, 'data/plugins/test-plugin/lang'), process.platform === 'win32' ? 'junction' : 'dir')
    expect((await store.read(manifest.id)).loadErrors?.map(issue => issue.message).join()).toContain('directory')
    await store.uninstall(manifest.id)
    expect(await readFile(join(outside, 'en.json'), 'utf8')).toBe('{"version":0}')
  })

  it('loads custom translations supplied inside a ZIP', async () => {
    const zip = await pluginZip([
      { name: 'PLUGIN.json', text: JSON.stringify({ ...manifest, lang: 'lang' }) },
      { name: 'index.html', text: '<p>Plugin</p>' },
      { name: 'lang/fr.json', text: '{"version":0,"_meta":{"name":"Français"},"plugin":{"name":"Carnet"}}' }
    ])
    await store.install(zip)
    expect(pluginDisplayText(await store.read(manifest.id), 'fr')).toBe('Carnet')
  })
})

interface ZipEntry { name: string; text?: string; mode?: number }
async function pluginZip(entries: ZipEntry[], file = 'plugin.zip'): Promise<string> {
  const path = join(root, file)
  await new Promise<void>((resolve, reject) => {
    const zip = new ZipFile()
    const output = createWriteStream(path)
    output.on('close', resolve)
    output.on('error', reject)
    zip.on('error', reject)
    zip.outputStream.on('error', reject)
    zip.outputStream.pipe(output)
    for (const entry of entries) {
      if (entry.name.endsWith('/')) zip.addEmptyDirectory(entry.name)
      else zip.addBuffer(Buffer.from(entry.text ?? ''), entry.name, { mode: entry.mode, compress: false })
    }
    zip.end()
  })
  return path
}

function packageEntries(prefix = ''): ZipEntry[] {
  return [
    { name: `${prefix}PLUGIN.json`, text: JSON.stringify(manifest) },
    { name: `${prefix}index.html`, text: '<p>ZIP plugin</p>' }
  ]
}

async function expectNoStagedInstallation(): Promise<void> {
  expect(await store.list()).toEqual([])
  expect(await readdir(join(root, 'data/tmp'))).toEqual([])
}

describe('plugin package selection', () => {
  it.each(['directory', 'manifest', 'zip'])('accepts a 512 KiB UTF-8 manifest from %s and reads it after restart', async kind => {
    const large = { ...manifest, name: '大工具目录', backend: 'backend.cjs', tools: Array.from({ length: 24 }, (_, index) => ({
      id: `tool_${index}`, handler: `tool_${index}`, description: '完整工具说明。'.repeat(500),
      input_schema: { type: 'object' }, effect: 'read'
    })) }
    const text = JSON.stringify(large)
    expect(Buffer.byteLength(text)).toBeGreaterThan(64 * 1024)
    const padded = text + ' '.repeat(512 * 1024 - Buffer.byteLength(text))
    await writeFile(join(source, 'PLUGIN.json'), padded)
    await writeFile(join(source, 'backend.cjs'), 'module.exports = {}')
    const archive = await pluginZip([
      { name: 'PLUGIN.json', text: padded }, { name: 'index.html', text: '<p>Large manifest</p>' },
      { name: 'backend.cjs', text: 'module.exports = {}' }
    ])
    await expect(validateBundledPluginZip(archive)).resolves.toBeUndefined()
    const selected = kind === 'directory' ? source : kind === 'manifest' ? join(source, 'PLUGIN.json') : archive
    expect(await store.install(selected)).toMatchObject({ error: undefined, manifest: { name: large.name, apiVersion: 2 } })
    const restarted = new PluginStore(join(root, 'data'))
    const loaded = await restarted.read(manifest.id)
    expect(loaded.error).toBeUndefined()
    expect(loaded.manifest?.tools).toHaveLength(24)
    expect(loaded.manifest?.tools[0].description).toBe(large.tools[0].description)
    expect((await stat(await store.packageFile(manifest.id, 'PLUGIN.json'))).size).toBe(512 * 1024)
  })

  it('rejects manifests one byte over 512 KiB during installation, bundled validation and installed reads', async () => {
    await store.install(source)
    const text = JSON.stringify(manifest)
    const oversized = text + ' '.repeat(512 * 1024 + 1 - Buffer.byteLength(text))
    await writeFile(join(source, 'PLUGIN.json'), oversized)
    const archive = await pluginZip([{ name: 'PLUGIN.json', text: oversized }, { name: 'index.html', text: '<p>Oversized manifest</p>' }])
    for (const selected of [source, join(source, 'PLUGIN.json'), archive]) {
      await expect(store.prepareInstall(selected)).rejects.toThrow('oversized plugin JSON')
      expect((await store.read(manifest.id)).error).toBeUndefined()
    }
    await expect(validateBundledPluginZip(archive)).rejects.toThrow('oversized plugin JSON')
    await writeFile(await store.packageFile(manifest.id, 'PLUGIN.json'), oversized)
    expect((await new PluginStore(join(root, 'data')).read(manifest.id)).error).toContain('oversized plugin JSON')
  })

  it.each(['directory', 'manifest'])('copies the complete plugin from its %s without modifying the source', async kind => {
    const other = join(source, 'other.json')
    await writeFile(other, JSON.stringify(manifest))
    await expect(store.install(other)).rejects.toThrow('ZIP file, directory or PLUGIN.json')
    await store.install(kind === 'directory' ? source : join(source, 'PLUGIN.json'))
    expect(await readFile(await store.packageFile(manifest.id, 'index.html'), 'utf8')).toBe('<p>Hello</p>')
    await writeFile(join(source, 'index.html'), 'Source edited later')
    expect(await readFile(await store.packageFile(manifest.id, 'index.html'), 'utf8')).toBe('<p>Hello</p>')
  })

  it('requires a root manifest when dropping a directory and preserves the existing package on invalid replacement', async () => {
    await store.install(source)
    await store.data(manifest.id, 'draft', true, 'keep')
    await expect(store.prepareInstall(root)).rejects.toThrow('at its root')
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, ui: 'missing.html' }))
    await expect(store.prepareInstall(source)).rejects.toThrow()
    expect(await readFile(await store.packageFile(manifest.id, 'index.html'), 'utf8')).toBe('<p>Hello</p>')
    expect(await store.data(manifest.id, 'draft')).toBe('keep')
    expect(await readdir(join(root, 'data/tmp'))).toEqual([])
  })

  it.each(['', 'my-plugin/'])('installs a ZIP with manifest prefix "%s" without dropping runtime-named resources', async prefix => {
    const archive = await pluginZip([
      ...packageEntries(prefix),
      { name: `${prefix}dev/helper.cjs`, text: 'module.exports = {}' },
      { name: `${prefix}tmp/resource.txt`, text: 'keep' },
      { name: `${prefix}empty/` },
      { name: `${prefix}bin/helper`, text: '#!/bin/sh\nexit 0\n', mode: 0o100755 }
    ], 'plugin.ZIP')
    const original = await readFile(archive)
    expect((await store.install(archive)).enabled).toBe(true)
    expect(await readFile(await store.packageFile(manifest.id, 'index.html'), 'utf8')).toBe('<p>ZIP plugin</p>')
    expect(await readFile(await store.packageFile(manifest.id, 'dev/helper.cjs'), 'utf8')).toBe('module.exports = {}')
    expect(await readFile(await store.packageFile(manifest.id, 'tmp/resource.txt'), 'utf8')).toBe('keep')
    expect((await stat(join(await store.packageDirectory(manifest.id), 'empty'))).isDirectory()).toBe(true)
    if (process.platform !== 'win32') expect((await stat(await store.packageFile(manifest.id, 'bin/helper'))).mode & 0o777).toBe(0o755)
    expect(await readFile(archive)).toEqual(original)
    expect(await readdir(join(root, 'data/tmp'))).toEqual([])
  })

  it.each([
    [...packageEntries(), ...packageEntries('second/')],
    [...packageEntries('first/'), ...packageEntries('second/')],
    packageEntries('outer/inner/'),
    [...packageEntries('wrapped/'), { name: 'unrelated.txt', text: 'outside the plugin root' }],
    [{ name: 'README.md', text: 'No manifest' }]
  ].map(entries => ({ entries })))('rejects ambiguous or unsupported ZIP layouts and removes temporary files (%#)', async ({ entries }) => {
    await expect(store.install(await pluginZip(entries))).rejects.toThrow(/multiple plugin roots|must contain PLUGIN.json/)
    await expectNoStagedInstallation()
  })

  it('validates manifests and entries before installing, and never overwrites an existing plugin or its data', async () => {
    for (const update of [{ ui: 'missing.html' }, { api_version: 99 }, { ui: '../outside.html' }]) {
      const archive = await pluginZip([
        { name: 'PLUGIN.json', text: JSON.stringify({ ...manifest, ...update }) },
        { name: 'index.html', text: 'Invalid package' }
      ])
      await expect(store.install(archive)).rejects.toThrow()
      await expectNoStagedInstallation()
    }
    await store.install(join(source, 'PLUGIN.json'))
    await store.data(manifest.id, 'draft', true, 'keep my data')
    const archive = await pluginZip(packageEntries())
    await expect(store.install(archive)).rejects.toThrow('already installed')
    expect(await readFile(await store.packageFile(manifest.id, 'index.html'), 'utf8')).toBe('<p>Hello</p>')
    expect(await store.data(manifest.id, 'draft')).toBe('keep my data')
    expect(await readdir(join(root, 'data/tmp'))).toEqual([])
    await store.uninstall(manifest.id)
    await store.install(archive)
    expect(await store.data(manifest.id, 'draft')).toBe('keep my data')
  })

  it.each([
    { name: 'PLUGIN.json', text: '{}' },
    { name: 'INDEX.HTML', text: 'case collision' },
    { name: 'con.txt', text: 'reserved name' },
    { name: 'asset:stream', text: 'invalid path' },
    { name: 'link', text: '../outside', mode: 0o120777 }
  ])('rejects conflicting or unsafe ZIP entries: $name', async entry => {
    await expect(store.install(await pluginZip([...packageEntries(), entry]))).rejects.toThrow()
    await expectNoStagedInstallation()
  })

  it('rejects traversal and corrupted payloads without modifying files outside staging', async () => {
    const outside = join(root, 'outside.txt')
    await writeFile(outside, 'untouched')
    const archive = await pluginZip([...packageEntries(), { name: 'aa/outside.txt', text: 'escape' }])
    let bytes = await readFile(archive)
    const from = Buffer.from('aa/outside.txt')
    const to = Buffer.from('../outside.txt')
    for (let offset = bytes.indexOf(from); offset >= 0; offset = bytes.indexOf(from, offset + from.length)) to.copy(bytes, offset)
    await writeFile(archive, bytes)
    await expect(store.install(archive)).rejects.toThrow(/path/i)
    expect(await readFile(outside, 'utf8')).toBe('untouched')
    await expectNoStagedInstallation()

    await pluginZip(packageEntries())
    bytes = await readFile(archive)
    const offset = bytes.indexOf(Buffer.from('<p>ZIP plugin</p>'))
    expect(offset).toBeGreaterThan(0)
    bytes[offset] ^= 1
    await writeFile(archive, bytes)
    await expect(store.install(archive)).rejects.toThrow('checksum')
    await expectNoStagedInstallation()
  })

  it('rejects an oversized declared file before extracting its data', async () => {
    const archive = await pluginZip(packageEntries())
    const bytes = await readFile(archive)
    const header = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
    expect(header).toBeGreaterThan(0)
    bytes.writeUInt32LE(129 * 1024 * 1024, header + 24)
    await writeFile(archive, bytes)
    await expect(store.install(archive)).rejects.toThrow(/size|bytes/i)
    await expectNoStagedInstallation()
  })

  it('installs internal ZIP links as independent editable files and directories', async () => {
    const archive = await pluginZip([...packageEntries(), { name: 'linked.html', text: 'index.html', mode: 0o120777 },
      { name: 'docs/page.md', text: 'Guide' }, { name: 'guides', text: 'docs', mode: 0o120777 }])
    await store.install(archive)
    const installed = join(root, 'data/plugins', manifest.id)
    expect((await lstat(join(installed, 'guides'))).isDirectory()).toBe(true)
    expect((await lstat(join(installed, 'linked.html'))).isFile()).toBe(true)
    expect(await readFile(await store.packageFile(manifest.id, 'guides/page.md'), 'utf8')).toBe('Guide')
    await writeFile(join(installed, 'linked.html'), 'Edited')
    expect(await readFile(join(installed, 'index.html'), 'utf8')).toBe('<p>ZIP plugin</p>')
  })
})


describe('confirmed plugin replacement', () => {
  async function replacement(version = '2.0.0') {
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, plugin_version: version }))
    await writeFile(join(source, 'index.html'), '<p>New</p>')
    return store.prepareInstall(join(source, 'PLUGIN.json'))
  }
  async function installedHtml() { return readFile(await store.packageFile(manifest.id, 'index.html'), 'utf8') }

  it('replaces the obsolete package layout without reading it or changing retained data', async () => {
    const installed = join(root, 'data/plugins', manifest.id)
    await cp(source, join(installed, 'package'), { recursive: true })
    const oldState = '{"version":0,"enabled":false,"show_in_titlebar":true}'
    await writeFile(join(installed, 'installation.json'), oldState)
    const data = join(root, 'data/db/plugins', manifest.id)
    await mkdir(data, { recursive: true })
    const saved = '{"version":0,"values":{"draft":"retained","home_open_location":"window"}}'
    await writeFile(join(data, 'state.json'), saved)
    await writeFile(join(data, 'profiles.json'), 'retained plugin-owned data')
    expect(await store.list()).toEqual([expect.objectContaining({ id: manifest.id, error: expect.any(String) })])
    await expect(store.packageFile(manifest.id, 'PLUGIN.json')).rejects.toMatchObject({ code: 'ENOENT' })
    const preview = await replacement()
    expect(preview.installed).toMatchObject({ id: manifest.id, error: expect.any(String) })
    expect(preview.installed?.manifest).toBeUndefined()
    expect(await readFile(join(installed, 'installation.json'), 'utf8')).toBe(oldState)
    expect(await store.finishInstall(preview.token, { replace: true }))
      .toMatchObject({ enabled: true, showInTitlebar: false, error: undefined, manifest: { pluginVersion: '2.0.0' } })
    expect(await store.packageDirectory(manifest.id)).toBe(installed)
    expect(await installedHtml()).toBe('<p>New</p>')
    await expect(stat(join(installed, 'package'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(join(installed, 'installation.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(data, 'state.json'), 'utf8')).toBe(saved)
    expect(await readFile(join(data, 'profiles.json'), 'utf8')).toBe('retained plugin-owned data')
  })

  it('previews both versions without changing the installation and cancels only the staged copy', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    await store.data(manifest.id, 'draft', true, 'keep')
    const preview = await replacement()
    expect(preview.installed?.manifest?.pluginVersion).toBe('1.0.0')
    expect(preview.incoming.pluginVersion).toBe('2.0.0')
    expect(await installedHtml()).toBe('<p>Hello</p>')
    expect(await store.data(manifest.id, 'draft')).toBe('keep')
    await store.cancelInstall(preview.token)
    expect(await installedHtml()).toBe('<p>Hello</p>')
    expect(await store.data(manifest.id, 'draft')).toBe('keep')
    expect(await readdir(join(root, 'data/tmp'))).toEqual([])
    await expect(store.finishInstall(preview.token, { replace: true })).rejects.toThrow('no longer pending')
  })

  it.each(['cancel', 'confirm', 'shutdown'])('does not remove or install a replaced preview directory on %s', async operation => {
    await store.install(source)
    await store.data(manifest.id, 'draft', true, 'keep')
    const preview = await replacement()
    const temp = join(root, 'data/tmp')
    const [name] = await readdir(temp)
    const stage = join(temp, name)
    const target = operation === 'cancel' ? stage : join(stage, 'incoming')
    const moved = join(root, 'original')
    const swap = async () => {
      await rename(target, moved)
      await cp(moved, target, { recursive: true })
      await writeFile(join(target, 'index.html'), 'unrelated')
    }
    if (operation !== 'shutdown') await swap()
    const stop = vi.fn(operation === 'shutdown' ? swap : async () => {})
    const result = operation === 'cancel' ? store.cancelInstall(preview.token)
      : store.finishInstall(preview.token, { replace: true, deleteData: true }, stop)
    await expect(result).rejects.toThrow(/directory changed/i)
    expect(stop).toHaveBeenCalledTimes(operation === 'shutdown' ? 1 : 0)
    expect(await installedHtml()).toBe('<p>Hello</p>')
    expect(await store.data(manifest.id, 'draft')).toBe('keep')
    expect(await readFile(join(target, 'index.html'), 'utf8')).toBe('unrelated')
    const next = await replacement()
    await store.finishInstall(next.token, { replace: true })
    expect(await installedHtml()).toBe('<p>New</p>')
  })

  it('installs the approved snapshot and preserves enabled state and all data by default', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    for (const [index, value] of [false, 0, '', [], null].entries()) await store.data(manifest.id, 'key' + index, true, value)
    const data = await store.directory('db/plugins', manifest.id, true)
    await writeFile(join(data, 'profiles.json'), '{unreadable but retained')
    const preview = await replacement()
    await store.setEnabled(manifest.id, false)
    await writeFile(join(source, 'index.html'), 'changed after preview')
    const stop = vi.fn(async () => { expect(await installedHtml()).toBe('<p>Hello</p>') })
    const item = await store.finishInstall(preview.token, { replace: true }, stop)
    expect(stop).toHaveBeenCalledExactlyOnceWith(manifest.id)
    expect(item.enabled).toBe(false)
    expect(item.manifest?.pluginVersion).toBe('2.0.0')
    expect(await installedHtml()).toBe('<p>New</p>')
    expect(await readFile(join(data, 'profiles.json'), 'utf8')).toBe('{unreadable but retained')
    await store.setEnabled(manifest.id, true)
    for (const [index, value] of [false, 0, '', [], null].entries()) expect(await store.data(manifest.id, 'key' + index)).toEqual(value)
    expect(await readdir(join(root, 'data/tmp'))).toEqual([])
  })

  it('deletes only opted-in plugin data, including data written during backend shutdown', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    await store.setShowInTitlebar(manifest.id, true)
    await store.setEnabled(manifest.id, false)
    const other = join(root, 'data/db/plugins/other-plugin')
    await mkdir(other, { recursive: true })
    await writeFile(join(other, 'keep'), 'untouched')
    const preview = await replacement()
    await store.finishInstall(preview.token, { replace: true, deleteData: true }, async () => {
      await mkdir(join(root, 'data/db/plugins/test-plugin'), { recursive: true })
      await writeFile(join(root, 'data/db/plugins/test-plugin/state.json'), '{"version":0,"values":{"draft":"last write"}}')
      await writeFile(join(root, 'data/db/plugins/test-plugin/profiles.json'), 'private data')
    })
    await expect(stat(join(root, 'data/db/plugins/test-plugin'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await store.read(manifest.id)).toMatchObject({ enabled: false, showInTitlebar: true, error: undefined })
    expect(await readFile(join(other, 'keep'), 'utf8')).toBe('untouched')
    expect(await installedHtml()).toBe('<p>New</p>')
  })

  it.each(['1.0.0', '0.9.0'])('requires confirmation for same-version and older packages (%s)', async version => {
    await store.install(join(source, 'PLUGIN.json'))
    const preview = await replacement(version)
    const stop = vi.fn()
    await expect(store.finishInstall(preview.token, {}, stop)).rejects.toThrow('already installed')
    expect(stop).not.toHaveBeenCalled()
    expect(await installedHtml()).toBe('<p>Hello</p>')
    const retry = await replacement(version)
    expect((await store.finishInstall(retry.token, { replace: true })).manifest?.pluginVersion).toBe(version)
  })

  it('cleans superseded staging and does not let an old token cancel or confirm a new selection', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    const first = await replacement()
    const second = await replacement('3.0.0')
    expect(await readdir(join(root, 'data/tmp'))).toHaveLength(1)
    await store.cancelInstall(first.token)
    await expect(store.finishInstall(first.token, { replace: true })).rejects.toThrow('no longer pending')
    expect((await store.finishInstall(second.token, { replace: true })).manifest?.pluginVersion).toBe('3.0.0')
  })

  it('refuses stale confirmation even after a different installation of the same version', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    const preview = await replacement()
    await rename(join(root, 'data/plugins/test-plugin'), join(root, 'old-installation'))
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify(manifest))
    await new PluginStore(store.dataDirectory).install(join(source, 'PLUGIN.json'))
    const stop = vi.fn()
    await expect(store.finishInstall(preview.token, { replace: true }, stop)).rejects.toThrow('Installed plugin changed')
    expect(stop).not.toHaveBeenCalled()
    expect((await store.read(manifest.id)).manifest?.pluginVersion).toBe('1.0.0')
  })

  it('rejects invalid packages before approval while allowing a damaged old package to be replaced', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, ui: 'missing.html' }))
    await expect(store.prepareInstall(join(source, 'PLUGIN.json'))).rejects.toThrow()
    expect(await installedHtml()).toBe('<p>Hello</p>')
    expect(await readdir(join(root, 'data/tmp'))).toEqual([])
    await writeFile(join(root, 'data/plugins/test-plugin/PLUGIN.json'), '{broken')
    const preview = await replacement()
    expect(preview.installed?.manifest).toBeUndefined()
    expect(preview.installed?.error).toBeTruthy()
    expect((await store.finishInstall(preview.token, { replace: true })).error).toBeUndefined()
  })

  it.each(['stop', 'data', 'package'])('preserves the old package and data when %s fails', async failure => {
    await store.install(join(source, 'PLUGIN.json'))
    await store.data(manifest.id, 'draft', true, 'keep')
    const preview = await replacement()
    const move = fs.retry.rename({ timeout: 2_000, interval: 25 })
    const target = join(root, 'data/plugins/test-plugin'), data = join(root, 'data/db/plugins/test-plugin')
    let failed = false
    vi.spyOn(fs.retry, 'rename').mockImplementation(() => async (from, to) => {
      if (!failed && ((failure === 'data' && from === data) || (failure === 'package' && to === target))) {
        failed = true
        throw new Error('Directory busy')
      }
      return move(from, to)
    })
    await expect(store.finishInstall(preview.token, { replace: true, deleteData: true }, async () => {
      if (failure === 'stop') throw new Error('Backend busy')
    })).rejects.toThrow('busy')
    expect(await installedHtml()).toBe('<p>Hello</p>')
    expect(await store.data(manifest.id, 'draft')).toBe('keep')
    expect(await readdir(join(root, 'data/tmp'))).toEqual([])
  })

  it('preserves recoverable original files and reports their location if rollback also fails', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    await store.data(manifest.id, 'draft', true, 'keep')
    const preview = await replacement()
    const move = fs.retry.rename({ timeout: 2_000, interval: 25 })
    const target = join(root, 'data/plugins/test-plugin'), data = join(root, 'data/db/plugins/test-plugin')
    vi.spyOn(fs.retry, 'rename').mockImplementation(() => async (from, to) => {
      if (to === target || to === data) throw new Error('Directory busy')
      return move(from, to)
    })
    await expect(store.finishInstall(preview.token, { replace: true, deleteData: true })).rejects.toThrow('preserved files remain at')
    await rm(join(root, 'data/tmp'), { recursive: true, force: true })
    const [stage] = (await readdir(join(root, 'data/plugins'))).filter(name => name.startsWith('.transaction-replace-'))
    expect(await readFile(join(root, 'data/plugins', stage, 'previous/index.html'), 'utf8')).toBe('<p>Hello</p>')
    expect(JSON.parse(await readFile(join(root, 'data/plugins', stage, 'data/state.json'), 'utf8')).values.draft).toBe('keep')
    const restarted = new PluginStore(store.dataDirectory)
    vi.restoreAllMocks()
    await restarted.recoverTransactions()
    expect(await restarted.read(manifest.id)).toMatchObject({ enabled: true, manifest: { pluginVersion: '1.0.0' } })
    expect(await restarted.data(manifest.id, 'draft')).toBe('keep')
    expect((await readdir(join(root, 'data/plugins'))).filter(name => name.startsWith('.transaction-replace-'))).toEqual([])
  })

  it('rejects linked data before stopping the plugin when deletion was selected', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    await store.directory('db/plugins', manifest.id, true)
    await rm(join(root, 'data/db/plugins/test-plugin'), { recursive: true })
    const outside = join(root, 'outside-data')
    await mkdir(outside)
    await writeFile(join(outside, 'keep'), 'untouched')
    await symlink(outside, join(root, 'data/db/plugins/test-plugin'), process.platform === 'win32' ? 'junction' : 'dir')
    const preview = await replacement()
    const stop = vi.fn()
    await expect(store.finishInstall(preview.token, { replace: true, deleteData: true }, stop)).rejects.toThrow('managed directory')
    expect(stop).not.toHaveBeenCalled()
    expect(await installedHtml()).toBe('<p>Hello</p>')
    expect(await readFile(join(outside, 'keep'), 'utf8')).toBe('untouched')
  })
})

describe('plugin tool resolution', () => {
  async function installTools() {
    await writeFile(join(source, 'backend.cjs'), 'module.exports = { tools: { echo: value => value } }')
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, ui: undefined, backend: 'backend.cjs', tools: [
      { id: 'echo', handler: 'echo', description: 'Echo.', effect: 'read', input_schema: { type: 'object' } }
    ] }))
    await store.install(join(source, 'PLUGIN.json'))
    return (await store.resolveTools([await toolRef('echo')]))[0]
  }
  it('resolves stable tool names after restart and replacement without installation fingerprints', async () => {
    const tool = await installTools()
    expect(tool.name).toBe('plugin__test-plugin__echo')
    expect(tool.name.length).toBeLessThanOrEqual(64)
    await new PluginStore(join(root, 'data')).requireTool(tool)
    await store.setEnabled(manifest.id, false)
    await expect(store.requireTool(tool)).rejects.toThrow('disabled')
    await store.setEnabled(manifest.id, true)
    const preview = await store.prepareInstall(join(source, 'PLUGIN.json'))
    await store.finishInstall(preview.token, { replace: true })
    await store.requireTool(tool)
    expect((await store.resolveTools([await toolRef('echo')]))[0]).toEqual(tool)
    expect(await savedPlugin()).toMatchObject({ enabled: true, key: expect.stringMatching(/^[a-f0-9]{12}$/) })
    expect(tool).not.toHaveProperty('binding')
    expect(tool).not.toHaveProperty('pluginVersion')
  })
  it('does not silently drop a selected tool that is missing or disabled', async () => {
    await installTools()
    await expect(store.resolveTools(['plugin:111111111111:tool:222222222222'])).rejects.toThrow('unavailable')
    await store.setEnabled(manifest.id, false)
    await expect(store.resolveTools([await toolRef('echo')])).rejects.toThrow('unavailable')
  })
})

describe('executing package resources', () => {
  it('preserves occupied packages on replacement/removal, isolates unrelated reads and releases failed calls', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    const path = await store.packageFile(manifest.id, 'index.html')
    let finish!: () => void, entered!: () => void
    const ready = new Promise<void>(resolve => { entered = resolve })
    const running = store.withPackageResources([path], async () => {
      entered(); await new Promise<void>(resolve => { finish = resolve })
      expect(await readFile(path, 'utf8')).toContain('Hello')
      throw new Error('operation failed')
    })
    const failure = expect(running).rejects.toThrow('operation failed')
    await ready
    const incoming = await store.prepareInstall(join(source, 'PLUGIN.json'))
    const stop = vi.fn()
    await expect(store.exclusive(() => store.finishInstall(incoming.token, {replace:true}, stop))).rejects.toThrow('in use')
    expect(stop).not.toHaveBeenCalled()
    await expect(store.exclusive(() => store.uninstall(manifest.id))).rejects.toThrow('in use')
    expect(await readFile(path, 'utf8')).toContain('Hello')
    finish(); await failure
    await store.withPackageResources([join(root, 'unrelated')], () => store.exclusive(() => store.uninstall(manifest.id)))
    expect(await store.list()).toEqual([])
  })

  it('keeps dynamically loaded process resources and linked paths until every owner finishes', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    const path = await store.packageDirectory(manifest.id)
    const linked = join(root,'linked')
    await symlink(path,linked,process.platform === 'win32' ? 'junction' : 'dir')
    await store.withPackageResources([join(linked,'index.html')], async () => {
      await store.withPackageResources(null, async () => {
        await expect(store.assertPackageIdle(manifest.id)).rejects.toThrow('in use')
      })
      await expect(store.assertPackageIdle(manifest.id)).rejects.toThrow('in use')
    })
    await store.assertPackageIdle(manifest.id)
  })

  it('queued readers enter after replacement and read the current package', async () => {
    await store.install(join(source, 'PLUGIN.json'))
    const path = await store.packageFile(manifest.id,'index.html')
    await writeFile(join(source,'index.html'),'new package')
    const next = await store.prepareInstall(join(source,'PLUGIN.json'))
    let finish!: () => void, entered!: () => void
    const ready = new Promise<void>(resolve => { entered = resolve })
    const replacing = store.exclusive(() => store.finishInstall(next.token,{replace:true},async()=> {
      entered(); await new Promise<void>(resolve=> { finish=resolve })
    }))
    await ready
    const read = store.withPackageResources([path],()=>readFile(path,'utf8'))
    finish(); await replacing
    expect(await read).toBe('new package')
  })
})

it('persists portable capability switches across toggles, restart and replacement without modifying plugin code', async () => {
  const definition = { ...manifest, backend: 'backend.cjs', tools: [
    { id: 'echo', handler: 'echo', description: 'Echo', input_schema: { type: 'object' }, effect: 'read' },
    { id: 'second', handler: 'echo', description: 'Second', input_schema: { type: 'object' }, effect: 'read' }
  ], skills: [{ id: 'guide', path: 'skills/guide/SKILL.md' }], prompts: [{ id: 'tone', path: 'tone.md', description: 'Tone' }] }
  await mkdir(join(source, 'skills/guide'), { recursive: true })
  await writeFile(join(source, 'skills/guide/SKILL.md'), '---\nname: guide\ndescription: Guide\n---\nGuide body')
  await writeFile(join(source, 'tone.md'), 'Tone body')
  await writeFile(join(source, 'backend.cjs'), 'module.exports = {}')
  await writeFile(join(source, 'PLUGIN.json'), JSON.stringify(definition))
  await store.install(join(source, 'PLUGIN.json'))
  const path = join(root, 'data/config/plugins.json')
  const before = await readFile(path, 'utf8')
  const pluginBefore = await readFile(await store.packageFile(manifest.id, 'PLUGIN.json'), 'utf8')
  expect((await store.read(manifest.id)).capabilityChoices).toEqual({ tool: {}, prompt: {}, skill: {} })
  expect(await readFile(path, 'utf8')).toBe(before)
  await store.setCapabilityEnabled(manifest.id, 'tool', ['echo', 'second'], false)
  await store.setCapabilityEnabled(manifest.id, 'prompt', ['tone'], false)
  const choices = { tool: { echo: false, second: false }, prompt: { tone: false }, skill: {} }
  await store.setEnabled(manifest.id, false)
  await store.setShowInTitlebar(manifest.id, true)
  await store.setEnabled(manifest.id, true)
  expect((await new PluginStore(join(root, 'data')).read(manifest.id)).capabilityChoices).toEqual(choices)
  const registered = await store.read(manifest.id)
  expect(await savedPlugin()).toMatchObject({ enabled: true, show_in_titlebar: true, key: registered.key })
  expect(await savedPlugin()).not.toHaveProperty('capability_choices')
  expect((await store.packageSettings(manifest.id)).capabilityChoices).toEqual(choices)
  expect(await readFile(await store.packageFile(manifest.id, 'PLUGIN.json'), 'utf8')).toBe(pluginBefore)
  await expect(store.resolveTools([await toolRef('echo')])).rejects.toThrow('unavailable')
  const saved = await readFile(path, 'utf8')
  await expect(store.setCapabilityEnabled(manifest.id, 'tool', ['echo', 'unknown'], true)).rejects.toThrow('unavailable')
  expect(await readFile(path, 'utf8')).toBe(saved)
  await store.finishInstall((await store.prepareInstall(join(source, 'PLUGIN.json'))).token, { replace: true })
  expect((await store.read(manifest.id)).capabilityChoices).toEqual(choices)
  await store.setCapabilityEnabled(manifest.id, 'tool', ['echo'], true)
  expect((await store.resolveTools([await toolRef('echo')]))[0].name).toBe('plugin__test-plugin__echo')
  expect((await store.read(manifest.id)).capabilityChoices).toEqual({ ...choices, tool: { echo: true, second: false } })
})


describe('host plugin ordering', () => {
  it('persists moves, includes built-ins, appends new installs and preserves replacement order', async () => {
    const builtin = join(root, 'builtin')
    await cp(source, builtin, { recursive: true })
    await writeFile(join(builtin, 'PLUGIN.json'), JSON.stringify({ ...manifest, id: 'builtin' }))
    store = new PluginStore(join(root, 'data'), { builtin })
    await store.list()
    const first = await store.install(source)
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ ...manifest, id: 'another' }))
    await store.install(source)
    const ids = async () => (await store.list()).map(item => item.id)
    expect(await ids()).toEqual(['builtin', 'test-plugin', 'another'])
    await store.move('another', -1)
    await store.move('builtin', 1)
    expect(await ids()).toEqual(['another', 'builtin', 'test-plugin'])
    await store.setEnabled('builtin', false)
    const replacement = await store.prepareInstall(source)
    await store.finishInstall(replacement.token, { replace: true })
    store = new PluginStore(join(root, 'data'), { builtin })
    expect(await ids()).toEqual(['another', 'builtin', 'test-plugin'])
    expect((await store.read('test-plugin')).key).toBe(first.key)
    await store.move('another', -1)
    await store.move('test-plugin', 1)
    expect(await ids()).toEqual(['another', 'builtin', 'test-plugin'])
    await store.uninstall('another')
    await store.install(source)
    expect(await ids()).toEqual(['builtin', 'test-plugin', 'another'])
    await expect(store.move('another', 0 as 1)).rejects.toThrow('direction')
  })

  it('registers existing packages in ID order without reading old preferences', async () => {
    for (const id of ['zeta', 'alpha']) {
      const target = join(root, 'data/plugins', id)
      await cp(source, target, { recursive: true })
      await writeFile(join(target, 'PLUGIN.json'), JSON.stringify({ ...manifest, id }))
    }
    expect((await store.list()).map(item => item.id)).toEqual(['alpha', 'zeta'])
    const before = await readFile(join(root, 'data/config/plugins.json'), 'utf8')
    await store.list()
    expect(await readFile(join(root, 'data/config/plugins.json'), 'utf8')).toBe(before)
  })
})
