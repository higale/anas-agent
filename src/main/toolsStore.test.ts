import { invokeCapability } from '../runtime/toolInvocation'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { constants } from 'node:fs'
import { mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { customToolDefaults, serializeCustomTool } from '@shared/customTools'
import { selectedTools } from '../test/toolPackageFixture'
import { resolveToolSelection } from '@shared/toolPackages'
import { defaultCapabilities, intersectCapabilities, parseRunConfiguration, resolveSkillSelection, serializeRunConfiguration } from '@shared/agentCapabilities'

const trashItem = vi.hoisted(() => vi.fn(async (_path: string) => {}))
const { prepareExamples } = createRequire(import.meta.url)('../../scripts/prepare-examples.cjs') as {
  prepareExamples(source: string, target: string): Promise<void>
}
vi.mock('electron', () => ({ shell: { trashItem } }))
vi.mock('./runtimeLogger', () => ({ runtimeLog: vi.fn() }))
let root: string
let store: typeof import('./toolsStore')
async function packageAt(directory: string, id = 'read-id', name = 'read_complete') {
  await mkdir(directory, { recursive: true })
  const definition = { ...customToolDefaults, id, name, description: 'Read complete text.', inputSchema: { type: 'object', properties: {} } }
  await writeFile(join(directory, 'TOOL.json'), JSON.stringify(serializeCustomTool(definition)))
  return definition
}
beforeEach(async () => {
  vi.resetModules()
  root = await mkdtemp(join(tmpdir(), 'anas-tool-sources-'))
  trashItem.mockReset().mockImplementation(async path => { await rename(path, join(root, 'trashed')) })
  vi.doMock('./config/dataDir', () => ({
    configDirName: 'config', customToolsConfigFileName: 'tools.json', getDataDir: () => root,
    getBundledDataDir: () => join(root, 'bundled-data'), getToolExamplesDir: () => join(root, 'bundled-examples/tools'),
    getBundledExamplesDir: () => join(root, 'bundled-examples'), getTempDir: () => join(root, 'tmp'),
    getConfigFile: (name: string) => join(root, 'config', name),
    getBundledConfigFile: (name: string) => resolve('data/config', name)
  }))
  store = await import('./toolsStore')
})
afterEach(async () => { vi.doUnmock('./config/dataDir'); vi.doUnmock('node:fs/promises'); await rm(root, { recursive: true, force: true }) })

describe('tool directory imports', () => {
  it('keeps expert tool references scoped to their owner and preserves the source files and global settings', async () => {
    const directory = join(root, 'private-tools')
    await packageAt(join(directory, 'read'))
    await store.initializeToolsStore()
    const configPath = join(root, 'config/tools.json'), before = await readFile(configPath, 'utf8')
    const expertSources = [{ id: 'reader', directories: [directory, directory] }]
    const snapshot = await store.listToolSnapshot({ expertSources })
    expect(snapshot.roots.map(item => item.source)).toEqual(['user', 'system', 'expert'])
    expect(snapshot.tools).toEqual([expect.objectContaining({ source: 'expert', enabled: true, directory: join(directory, 'read') })])
    expect((await store.listToolSnapshot()).tools).toEqual([])
    const other = await store.listToolSnapshot({ expertSources: [{ id: 'writer', directories: [directory] }] })
    expect(other.tools[0].id).not.toBe(snapshot.tools[0].id)
    expect(await readFile(configPath, 'utf8')).toBe(before)
    expect(await readFile(join(directory, 'read/TOOL.json'), 'utf8')).toContain('read_complete')
    await expect(store.listToolSnapshot({ expertSources: [{ id: 'reader', directories: ['relative'] }] })).rejects.toThrow('absolute')
    await expect(store.listToolSnapshot({ expertSources: [expertSources[0], expertSources[0]] })).rejects.toThrow('identity')
  })

  it('keeps baseline and expert directory priority while ignoring global order and enabled flags for private tools', async () => {
    const first = join(root, 'first-private'), second = join(root, 'second-private')
    await packageAt(join(first, 'alpha'), 'alpha', 'private_read')
    await packageAt(join(first, 'zeta'), 'zeta', 'private_read')
    await packageAt(join(second, 'read'), 'read', 'private_read')
    const firstSource = { id: 'reader', directories: [first] }, secondSource = { id: 'writer', directories: [second] }
    const initial = await store.listToolSnapshot({ expertSources: [firstSource, secondSource] })
    const ids = initial.tools.map(tool => tool.id)
    const configPath = join(root, 'config/tools.json'), config = JSON.parse(await readFile(configPath, 'utf8'))
    await writeFile(configPath, JSON.stringify({ ...config, order: [...ids].reverse(), disabled_tools: ids }))
    const snapshot = await store.listToolSnapshot({ expertSources: [firstSource, secondSource] })
    expect(snapshot.tools.map(tool => tool.id)).toEqual(ids)
    expect(snapshot.tools.every(tool => tool.enabled)).toBe(true)
    expect(resolveToolSelection(defaultCapabilities.customTools, snapshot.tools).entries).toEqual([ids[0]])
    const reversed = await store.listToolSnapshot({ expertSources: [secondSource, firstSource] })
    expect(resolveToolSelection(defaultCapabilities.customTools, reversed.tools).entries).toEqual([ids[2]])
    await packageAt(join(root, 'tools/read'), 'baseline', 'private_read')
    const withBaseline = await store.listToolSnapshot({ expertSources: [firstSource, secondSource] })
    expect(resolveToolSelection(defaultCapabilities.customTools, withBaseline.tools).entries).toEqual(['user:baseline'])
    expect(resolveToolSelection(selectedTools(ids), withBaseline.tools).entries).toEqual([ids[0]])
  })

  it('reports missing, malformed and duplicate expert packages without losing independent tools', async () => {
    const directory = join(root, 'private-tools'), missing = join(root, 'offline-tools')
    await packageAt(join(directory, 'valid'), 'valid', 'valid_private')
    await packageAt(join(directory, 'broken'), 'broken', 'broken_private')
    await writeFile(join(directory, 'broken/TOOL.json'), '{')
    await packageAt(join(directory, 'duplicate-one'), 'duplicate', 'duplicate_one')
    await packageAt(join(directory, 'duplicate-two'), 'duplicate', 'duplicate_two')
    const snapshot = await store.listToolSnapshot({ expertSources: [{ id: 'reader', directories: [missing, directory] }] })
    expect(snapshot.roots.find(item => item.path === missing)?.error).toMatchObject({ code: 'path_not_found', path: missing })
    expect(snapshot.tools.find(item => item.name === 'broken')?.error?.code).toBe('invalid_json')
    expect(snapshot.tools.filter(item => item.error?.code === 'duplicate_id')).toHaveLength(2)
    expect(new Set(snapshot.tools.map(item => item.id)).size).toBe(snapshot.tools.length)
    const selected = resolveToolSelection(defaultCapabilities.customTools, snapshot.tools).entries
    expect(selected).toEqual([snapshot.tools.find(item => item.name === 'valid_private')!.id])
  })

  it('executes a frozen expert definition from its captured directory and tracks directory occupancy', async () => {
    const first = join(root, 'private-original'), second = join(root, 'private-replacement')
    const directory = join(first, 'read')
    const definition = await packageAt(directory, 'read', 'private_read')
    const command = `"${process.platform === 'win32' ? process.env.npm_node_execpath : process.execPath}" script.cjs {{args}}`
    await writeFile(join(directory, 'TOOL.json'), JSON.stringify(serializeCustomTool({ ...definition, command })))
    await writeFile(join(directory, 'script.cjs'), 'process.stdout.write(require("node:fs").readFileSync("data.txt"))')
    await writeFile(join(directory, 'data.txt'), 'frozen package resource')
    const frozen = (await store.listToolSnapshot({ expertSources: [{ id: 'reader', directories: [first] }] })).tools[0].definition!
    await packageAt(join(second, 'read'), 'read', 'private_read')
    const replacement = (await store.listToolSnapshot({ expertSources: [{ id: 'reader', directories: [second] }] })).tools[0]
    expect(replacement.id).not.toBe(frozen.id)
    const configPath = join(root, 'config/tools.json'), config = JSON.parse(await readFile(configPath, 'utf8'))
    await writeFile(configPath, JSON.stringify({ ...config, disabled_tools: [frozen.id] }))
    expect((await store.listToolSnapshot()).tools).toEqual([])
    let release!: () => void, entered!: () => void
    const pending = new Promise<void>(resolve => { release = resolve }), ready = new Promise<void>(resolve => { entered = resolve })
    const active = store.withToolPackageDirectory(frozen, async current => { expect(current).toBe(await realpath(directory)); entered(); await pending })
    await ready
    try { expect(() => store.assertToolDirectoryTreeIdle(first)).toThrow('running') } finally { release(); await active }
    expect(() => store.assertToolDirectoryTreeIdle(first)).not.toThrow()
    const { customToolDefinitions } = await import('./agent/customToolRuntime')
    const [tool] = customToolDefinitions([frozen], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, backgroundTools: false })
    expect((await invokeCapability(tool, {}, {})).content).toBe('frozen package resource')
    await expect(store.withToolPackageDirectory(frozen, async () => { throw new Error('Execution failed') })).rejects.toThrow('Execution failed')
    expect(() => store.assertToolDirectoryTreeIdle(first)).not.toThrow()
    await rm(directory, { recursive: true })
    await expect(store.withToolPackageDirectory(frozen, async () => undefined)).rejects.toThrow()
  })

  it('rejects bundled roots, their parents, nested templates and aliases while keeping saved references unavailable', async () => {
    const examples = join(root, 'bundled-examples/tools')
    const templates = join(root, 'bundled-data/skills/tool-manager/assets')
    await packageAt(join(examples, 'demo'))
    await packageAt(join(templates, 'python-tool'), 'template-id', 'template')
    const alias = join(root, 'example-alias')
    await symlink(examples, alias, process.platform === 'win32' ? 'junction' : 'dir')
    await store.initializeToolsStore()
    const configPath = join(root, 'config/tools.json')
    const before = await readFile(configPath, 'utf8')
    const paths = [examples, join(root, 'bundled-examples'), templates, alias]
    for (const path of paths) await expect(store.addExternalToolDirectory(path)).rejects.toThrow('already managed')
    expect(await readFile(configPath, 'utf8')).toBe(before)
    const saved = JSON.stringify({ ...JSON.parse(before), external_directories: paths.map((path, index) => ({ id: `saved-${index}`, name: 'Bundle', path })) })
    await writeFile(configPath, saved)
    const snapshot = await store.listToolSnapshot({ toolDirectories: paths })
    expect(snapshot.tools).toEqual([])
    expect(snapshot.roots.filter(item => item.source !== 'user').every(item => item.error)).toBe(true)
    await expect(store.deleteToolPackage('saved-1:invalid:tools')).rejects.toThrow()
    expect(trashItem).not.toHaveBeenCalled()
    expect(await readFile(configPath, 'utf8')).toBe(saved)
    const imported = await store.importToolDirectories([join(templates, 'python-tool')], 'user')
    const preview = await store.readToolFile(imported.ids[0], 'TOOL.json')
    expect(preview.editable).toBe(true)
    const content = JSON.stringify({ ...JSON.parse(preview.content!), description: 'User copy' })
    await store.saveToolFile(imported.ids[0], 'TOOL.json', { content, revision: preview.revision!, resolvedPath: preview.resolvedPath })
    expect(await readFile(join(templates, 'python-tool/TOOL.json'), 'utf8')).not.toContain('User copy')
  })

  it('opens a read-only system tool, imports an editable copy and selects it ahead of the bundled original', async () => {
    const bundled = join(root, 'bundled-data/tools/read')
    await packageAt(bundled)
    await writeFile(join(bundled, 'entry.py'), 'original')
    const id = 'system:read-id'
    const original = await store.readToolFile(id, 'entry.py')
    expect(original.editable).toBe(false)
    await expect(store.createToolFile(id, 'new.py')).rejects.toThrow('read-only')
    await expect(store.deleteToolPackage(id)).rejects.toThrow()
    const { ids: [copy] } = await store.importToolDirectories([bundled], 'user')
    const file = await store.readToolFile(copy, 'entry.py')
    expect(file.editable).toBe(true)
    await store.saveToolFile(copy, 'entry.py', { resolvedPath: file.resolvedPath, revision: file.revision!, content: 'edited' })
    expect(await readFile(join(bundled, 'entry.py'), 'utf8')).toBe('original')
    const all = { mode: 'all' as const, entries: [], project: false }
    expect(resolveToolSelection(all, (await store.listToolSnapshot()).tools).entries).toEqual([copy])
    await store.setToolEnabled(copy, false)
    expect(resolveToolSelection(all, (await store.listToolSnapshot()).tools).entries).toEqual([id])
  })

  it('prevents deleting a bundled directory exposed by a linked tool entry', async () => {
    const bundled = join(root, 'bundled-data/skills/tool-manager/assets/python-tool')
    await packageAt(bundled)
    await store.initializeToolsStore()
    await symlink(bundled, join(root, 'tools/linked'), process.platform === 'win32' ? 'junction' : 'dir')
    const tool = (await store.listToolSnapshot()).tools[0]
    expect(tool.error).toBeDefined()
    await expect(store.deleteToolPackage(tool.id)).rejects.toThrow('already managed')
    expect(trashItem).not.toHaveBeenCalled()
    expect((await store.readToolFile(tool.id, 'TOOL.json')).editable).toBe(false)
  })

  it.each(['_system', '_SYSTEM'])('allows the ordinary tool name %s when creating, renaming and importing packages', async name => {
    await store.initializeToolsStore()
    await store.saveToolPackage({ rootId: 'user', ...customToolDefaults, name, description: 'An ordinary user tool.', inputSchema: { type: 'object' } })
    const created = (await store.listToolSnapshot()).tools[0]
    expect(created).toMatchObject({ name, source: 'user', definition: { name } })
    await store.saveToolPackage({ ...created.definition!, name: 'personal' })
    await store.saveToolPackage({ ...created.definition!, name })
    expect((await store.listToolSnapshot()).tools[0]).toMatchObject({ id: created.id, name })
    await store.saveToolPackage({ ...created.definition!, name: 'personal' })
    const source = join(root, 'incoming', name)
    await packageAt(source, 'incoming', name)
    await expect(store.importToolDirectories([source], 'user')).resolves.toMatchObject({ ids: ['user:incoming'] })
    await store.initializeToolsStore()
    expect((await store.listToolSnapshot()).tools).toEqual([
      expect.objectContaining({ id: created.id, name: 'personal', source: 'user' }),
      expect.objectContaining({ id: 'user:incoming', name, source: 'user', definition: expect.objectContaining({ name }) })
    ])
  })

  it('persists global enabled state and enforces it for all, explicit and saved-run tool calls', async () => {
    await packageAt(join(root, 'tools/read'), 'read', 'read_complete')
    const id = 'user:read'
    const selected = { mode: 'custom' as const, project: false, entries: [id] }
    const all = { ...selected, mode: 'all' as const }
    const first = await store.listToolSnapshot()
    const definition = first.tools.find(tool => tool.id === id)!.definition!
    expect(resolveToolSelection(all, first.tools).entries).toContain(id)
    await store.setToolEnabled(id, false)
    const disabled = await store.listToolSnapshot()
    expect(disabled.tools.find(tool => tool.id === id)?.enabled).toBe(false)
    expect(resolveToolSelection(selected, disabled.tools).entries).not.toContain(id)
    expect(resolveToolSelection(all, disabled.tools).entries).not.toContain(id)
    expect(JSON.parse(await readFile(join(root, 'config/tools.json'), 'utf8')).disabled_tools).toEqual([id])
    const execute = vi.fn(async () => 'executed')
    await expect(store.withToolPackageDirectory(definition, execute)).rejects.toThrow('unavailable')
    expect(execute).not.toHaveBeenCalled()
    await store.setToolEnabled(id, true)
    expect(resolveToolSelection(selected, (await store.listToolSnapshot()).tools).entries).toContain(id)
    await expect(store.withToolPackageDirectory(definition, execute)).resolves.toBe('executed')
  })
  it('imports linked scripts as editable files that still work after moving the source', async () => {
    const source = join(root, 'sources', 'example')
    await packageAt(source, 'sample', 'sample')
    await writeFile(join(root, 'source.py'), 'original')
    await symlink(join(root, 'source.py'), join(source, 'linked.py'), 'file')
    const { ids } = await store.importToolDirectories([source], 'user')
    await rename(join(root, 'source.py'), join(root, 'moved.py'))
    const preview = await store.readToolFile(ids[0], 'linked.py')
    expect(preview).toMatchObject({ content: 'original', editable: true })
    await store.saveToolFile(ids[0], 'linked.py', { content: 'edited', revision: preview.revision!, resolvedPath: preview.resolvedPath })
    expect(await readFile(join(root, 'tools/example/linked.py'), 'utf8')).toBe('edited')
    expect(await readFile(join(root, 'moved.py'), 'utf8')).toBe('original')
  })

  it('loads the tool-manager template as an independent user package', async () => {
    const result = await store.importToolDirectories([resolve('data/skills/tool-manager/assets/python-tool')], 'user')
    expect(result.ids).toEqual(['user:normalize-text-example'])
    expect((await store.listToolSnapshot()).tools).toEqual([expect.objectContaining({
      id: 'user:normalize-text-example', name: 'normalize_text',
      definition: expect.objectContaining({ command: 'scripts/run.py {{args}}' })
    })])
    await expect(readFile(join(root, 'tools/python-tool/scripts/run.py'), 'utf8')).resolves.toBe(
      await readFile(resolve('data/skills/tool-manager/assets/python-tool/scripts/run.py'), 'utf8'))
  })
  it('initializes examples and the user directory before import, then imports independent copies', async () => {
    await prepareExamples(resolve('data/examples'), join(root, 'bundled-examples'))
    await (await import('./bundledExamples')).validateBundledExamples()
    await store.initializeToolsStore()
    const examples = join(root, 'bundled-examples/tools')
    expect(await readdir(join(root, 'tools'))).toEqual([])
    const exampleNames = await readdir(examples)
    expect(exampleNames).toEqual(expect.arrayContaining(['read_text_raw', 'baidu-search', 'file_sha256', 'json_format']))
    expect((await store.listToolSnapshot()).tools.filter(tool => tool.source === 'user')).toEqual([])
    const result = await store.importToolDirectories(['read_text_raw', 'baidu-search', 'file_sha256', 'json_format'].map(name => join(examples, name)), 'user')
    expect(result.ids).toEqual(['user:example-read-text-raw', 'user:baidu-search', 'user:example-file-sha256', 'user:example-json-format'])
    expect((await store.listToolSnapshot()).tools.filter(tool => tool.source === 'user').map(tool => tool.name)).toEqual(['read_text_raw', 'baidu_search', 'file_sha256', 'json_format'])
    const hash = (await store.listToolSnapshot()).tools.find(tool => tool.name === 'file_sha256')!
    expect((await store.readToolFile(hash.id, 'scripts/run.py')).editable).toBe(true)
    await store.saveToolPackage({ ...hash.definition!, description: 'User hash tool' })
    expect((await store.listToolSnapshot()).tools.find(tool => tool.id === hash.id)?.description).toBe('User hash tool')
    expect(await readFile(join(root, 'tools/baidu-search/scripts/run.py'), 'utf8')).toBe(
      await readFile(join(examples, 'baidu-search/scripts/run.py'), 'utf8'))
    const importedScript = join(root, 'tools/read_text_raw/scripts/run.py')
    expect(await readFile(importedScript, 'utf8')).toContain('sys.stdout.buffer.write(content)')
    await writeFile(importedScript, '# user edit')
    expect(await readFile(join(examples, 'read_text_raw/scripts/run.py'), 'utf8')).not.toBe('# user edit')
  })
  it('reports the old system directory as an invalid user tool and allows deleting it without loading nested packages', async () => {
    const directory = join(root, 'tools/_system/file_sha256')
    const definition = await packageAt(directory, 'example-file-sha256', 'file_sha256')
    await store.initializeToolsStore()
    const path = join(root, 'config/tools.json')
    const raw = JSON.parse(await readFile(path, 'utf8'))
    const id = 'system:example-file-sha256'
    raw.order = [id]
    raw.disabled_tools = [id]
    const saved = JSON.stringify(raw)
    await writeFile(path, saved)
    const snapshot = await store.listToolSnapshot()
    expect(snapshot.roots.map(source => source.id)).toEqual(['user', 'system'])
    expect(snapshot.tools).toEqual([expect.objectContaining({
      id: 'user:invalid:_system', name: '_system', source: 'user',
      error: { code: 'manifest_not_found', path: join(root, 'tools/_system/TOOL.json'), detail: expect.any(String) }
    })])
    expect(resolveToolSelection(selectedTools([id]), snapshot.tools).entries).toEqual([])
    const execute = vi.fn()
    await expect(store.withToolPackageDirectory({ ...definition, id, directory }, execute)).rejects.toThrow('unavailable')
    expect(execute).not.toHaveBeenCalled()
    expect(await readFile(path, 'utf8')).toBe(saved)
    expect(JSON.parse(await readFile(join(directory, 'TOOL.json'), 'utf8')).id).toBe('example-file-sha256')
    await store.deleteToolPackage('user:invalid:_system')
    expect(trashItem).toHaveBeenCalledWith(join(root, 'tools/_system'))
    expect((await store.listToolSnapshot()).tools).toEqual([])
    expect(JSON.parse(await readFile(join(root, 'trashed/file_sha256/TOOL.json'), 'utf8')).id).toBe('example-file-sha256')
  })
  it('preserves legacy examples and user tools when validating bundled examples', async () => {
    await packageAt(join(root, 'tools/user_tool'), 'user-id', 'user_tool')
    await mkdir(join(root, 'examples/tools/stale'), { recursive: true })
    await writeFile(join(root, 'examples/tools/stale/old.txt'), 'old bundled example')
    await Promise.all([store.initializeToolsStore(), store.initializeToolsStore()])
    expect((await store.listToolSnapshot()).tools.filter(tool => tool.source === 'user').map(tool => tool.name)).toEqual(['user_tool'])
    expect(await readFile(join(root, 'examples/tools/stale/old.txt'), 'utf8')).toBe('old bundled example')
    await prepareExamples(resolve('data/examples'), join(root, 'bundled-examples'))
    await (await import('./bundledExamples')).validateBundledExamples()
    expect(await readFile(join(root, 'examples/tools/stale/old.txt'), 'utf8')).toBe('old bundled example')
    expect(JSON.parse(await readFile(join(root, 'bundled-examples/tools/read_text_raw/TOOL.json'), 'utf8')).name).toBe('read_text_raw')
  })
  it('initializes resources without overwriting or parsing existing user configuration', async () => {
    await mkdir(join(root, 'config'), { recursive: true })
    const path = join(root, 'config/tools.json')
    await writeFile(path, '{invalid user config')
    await store.initializeToolsStore()
    expect(await readFile(path, 'utf8')).toBe('{invalid user config')
    expect(await readdir(join(root, 'tools'))).toEqual([])
    await expect(store.listToolSnapshot()).rejects.toThrow()
  })
  it.each(['name', 'id', 'directory'])('refuses %s conflicts before importing any selected directory', async conflict => {
    await packageAt(join(root, 'tools/existing'), 'existing-id', 'existing')
    const first = join(root, 'sources/fresh')
    const second = join(root, 'sources', conflict === 'directory' ? 'existing' : 'conflict')
    await packageAt(first, 'fresh-id', 'fresh')
    await packageAt(second, conflict === 'id' ? 'existing-id' : 'new-id', conflict === 'name' ? 'existing' : 'different')
    const failure = await store.importToolDirectories([first, second], 'user').catch(reason => reason)
    expect(store.toToolImportError(failure).code).toBe(conflict === 'id' ? 'duplicate_id' : 'already_exists')
    expect((await store.listToolSnapshot()).tools.map(tool => tool.name)).toEqual(['existing'])
    expect((await readdir(join(root, 'tools'))).sort()).toEqual(['existing'].sort())
  })
  it('rejects invalid definitions and oversized resources without exposing partial packages', async () => {
    const first = join(root, 'sources/first'), second = join(root, 'sources/second')
    await packageAt(first, 'first-id', 'first')
    await mkdir(second, { recursive: true })
    await writeFile(join(second, 'TOOL.json'), '{}')
    const invalid = await store.importToolDirectories([first, second], 'user').catch(reason => reason)
    expect(store.toToolImportError(invalid)).toMatchObject({ code: 'invalid_tool', name: 'second' })
    await packageAt(second, 'second-id', 'second')
    const large = join(second, 'large.bin')
    await writeFile(large, '')
    await truncate(large, 129 * 1024 * 1024)
    const oversized = await store.importToolDirectories([first, second], 'user').catch(reason => reason)
    expect(store.toToolImportError(oversized).code).toBe('too_large')
    expect(await readdir(join(root, 'tools'))).toEqual([])
  })
  it('returns a translatable missing-manifest issue for both catalog scanning and import', async () => {
    const directory = join(root, 'tools/协作转出讲义优化')
    await mkdir(directory, { recursive: true })
    const snapshot = await store.listToolSnapshot()
    expect(snapshot.tools[0].error).toMatchObject({ code: 'manifest_not_found', path: join(directory, 'TOOL.json') })
    const failure = await store.importToolDirectories([directory], 'user').catch(reason => reason)
    expect(store.toToolImportError(failure)).toMatchObject({ code: 'invalid_tool', name: '协作转出讲义优化',
      issue: { code: 'manifest_not_found', path: join(await realpath(directory), 'TOOL.json') } })
  })

  it('preserves permission errors as structured issues without treating them as missing manifests', async () => {
    const directory = join(root, 'tools/protected')
    await packageAt(directory)
    const path = join(directory, 'TOOL.json')
    vi.doMock('node:fs/promises', async importOriginal => {
      const fs = await importOriginal<typeof import('node:fs/promises')>()
      return { ...fs, open: async (...args: Parameters<typeof fs.open>) => {
        if (args[0] === path) throw Object.assign(new Error('Permission denied'), { code: 'EACCES' })
        return fs.open(...args)
      } }
    })
    vi.resetModules()
    store = await import('./toolsStore')
    const snapshot = await store.listToolSnapshot()
    expect(snapshot.tools[0].error).toMatchObject({ code: 'permission_denied', path })
    expect(snapshot.tools[0].definition).toBeUndefined()
  })
  it('rolls back published packages and ordering if a later directory cannot be installed', async () => {
    await store.saveToolPackage({ rootId: 'user', ...customToolDefaults, name: 'existing', description: 'Existing.', inputSchema: { type: 'object' } })
    const configPath = join(root, 'config/tools.json')
    const before = await readFile(configPath, 'utf8')
    const first = join(root, 'sources/first'), second = join(root, 'sources/second')
    await packageAt(first, 'first-id', 'first')
    await packageAt(second, 'second-id', 'second')
    const blockedTarget = join(await realpath(root), 'tools/second')
    vi.doMock('node:fs/promises', async importOriginal => {
      const fs = await importOriginal<typeof import('node:fs/promises')>()
      return { ...fs, rename: async (source: string, target: string) => {
        if (String(source).includes('.import-') && target === blockedTarget) throw new Error('Simulated rename failure')
        return fs.rename(source, target)
      } }
    })
    vi.resetModules()
    store = await import('./toolsStore')
    await expect(store.importToolDirectories([first, second], 'user')).rejects.toThrow('Simulated rename failure')
    expect((await readdir(join(root, 'tools'))).sort()).toEqual(['existing'].sort())
    expect(await readFile(configPath, 'utf8')).toBe(before)
    expect(await readFile(join(first, 'TOOL.json'), 'utf8')).toContain('first-id')
  })
  it('refuses imports that would make the user catalog exceed its readable size', async () => {
    await store.listToolSnapshot()
    await Promise.all(Array.from({ length: 2048 }, (_, index) => writeFile(join(root, 'tools', `item-${index}`), '')))
    const source = join(root, 'sources/sample')
    await packageAt(source)
    const failure = await store.importToolDirectories([source], 'user').catch(reason => reason)
    expect(store.toToolImportError(failure).code).toBe('too_many_tools')
    expect((await store.listToolSnapshot()).roots[0].error).toBeUndefined()
  })
})

describe('directory tool packages', () => {
  it('requires a selected editable root for creation instead of falling back to user', async () => {
    const draft = { ...customToolDefaults, name: 'new_tool', description: 'New tool.', inputSchema: { type: 'object' } }
    for (const rootId of [undefined, 'system', 'all', 'removed']) {
      await expect(store.saveToolPackage({ ...draft, rootId })).rejects.toThrow('Only user and added')
    }
    expect(await readdir(join(root, 'tools'))).toEqual([])
  })
  it('saves definitions separately, keeps identity on rename, persists ordering and moves only owned packages to trash', async () => {
    const draft = { rootId: 'user', ...customToolDefaults, name: 'first_tool', description: 'First.', inputSchema: { type: 'object' } }
    await store.saveToolPackage(draft)
    await store.saveToolPackage({ ...draft, name: 'second_tool' })
    const first = (await store.listToolSnapshot()).tools[0]
    await mkdir(join(first.directory, 'scripts'))
    await writeFile(join(first.directory, 'scripts/run.py'), 'print("hello")')
    await store.saveToolPackage({ ...first.definition!, name: 'renamed', interactive: true })
    const renamed = (await store.listToolSnapshot()).tools[0]
    expect(renamed.id).toBe(first.id)
    expect(renamed.directory).toBe(join(root, 'tools/renamed'))
    expect(renamed.definition?.directory).toBe(await realpath(renamed.directory))
    await expect(readFile(join(first.directory, 'TOOL.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(renamed.directory, 'scripts/run.py'), 'utf8')).toBe('print("hello")')
    expect(renamed.definition?.interactive).toBe(true)
    expect(JSON.parse(await readFile(join(renamed.directory, 'TOOL.json'), 'utf8'))).not.toHaveProperty('directory')
    expect(resolveToolSelection(selectedTools([first.id]), [renamed]).entries).toEqual([first.id])
    await store.moveToolPackage(first.id, 1)
    expect((await store.listToolSnapshot()).tools.map(tool => tool.name)).toEqual(['second_tool', 'renamed'])
    const config = JSON.parse(await readFile(join(root, 'config/tools.json'), 'utf8'))
    expect(config).not.toHaveProperty('tools')
    await store.deleteToolPackage(first.id)
    expect(trashItem).toHaveBeenCalledWith(renamed.directory)
    expect((await store.listToolSnapshot()).tools.map(tool => tool.name)).toEqual(['second_tool'])
  })
  it('refuses a colliding target directory without changing either package', async () => {
    const definition = await packageAt(join(root, 'tools/original'), 'original-id', 'original')
    await packageAt(join(root, 'tools/taken'), 'taken-id', 'taken')
    const before = await readFile(join(root, 'tools/original/TOOL.json'), 'utf8')
    await expect(store.saveToolPackage({ ...definition, id: 'user:original-id', name: 'taken' })).rejects.toThrow('already exists')
    expect(await readFile(join(root, 'tools/original/TOOL.json'), 'utf8')).toBe(before)
    expect((await store.listToolSnapshot()).tools.map(tool => tool.name)).toEqual(['original', 'taken'])
  })
  it('supports case-only name changes on the current filesystem', async () => {
    const definition = await packageAt(join(root, 'tools/lowercase'), 'case-id', 'lowercase')
    await store.saveToolPackage({ ...definition, id: 'user:case-id', name: 'LowerCase' })
    expect((await readdir(join(root, 'tools'))).sort()).toEqual(['LowerCase'].sort())
    expect((await store.listToolSnapshot()).tools[0]).toMatchObject({ id: 'user:case-id', name: 'LowerCase' })
  })
  it('restores the original directory and manifest when the updated manifest cannot be saved', async () => {
    const definition = await packageAt(join(root, 'tools/original'), 'stable', 'original')
    const originalDocument = await readFile(join(root, 'tools/original/TOOL.json'), 'utf8')
    const atomic = await import('./atomicJson')
    const write = vi.spyOn(atomic, 'writeJsonFileAtomic').mockRejectedValue(new Error('Disk full'))
    try {
      await expect(store.saveToolPackage({ ...definition, id: 'user:stable', name: 'renamed' })).rejects.toThrow('Disk full')
      expect((await readdir(join(root, 'tools'))).sort()).toEqual(['original'].sort())
      expect(await readFile(join(root, 'tools/original/TOOL.json'), 'utf8')).toBe(originalDocument)
    } finally { write.mockRestore() }
  })
  it('blocks directory changes during execution, then resolves the new location from a saved definition', async () => {
    await packageAt(join(root, 'tools/original'), 'stable', 'original')
    const definition = (await store.listToolSnapshot()).tools[0].definition!
    let release!: () => void
    let started!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const ready = new Promise<void>(resolve => { started = resolve })
    const call = store.withToolPackageDirectory(definition, async directory => {
      expect(directory).toBe(definition.directory)
      started()
      await pending
    })
    await ready
    try {
      await expect(store.saveToolPackage({ ...definition, name: 'renamed' })).rejects.toThrow('in use')
      await expect(store.deleteToolPackage(definition.id)).rejects.toThrow('in use')
    } finally { release(); await call }
    await expect(store.withToolPackageDirectory(definition, async () => { throw new Error('Process failed') })).rejects.toThrow('Process failed')
    await store.saveToolPackage({ ...definition, name: 'renamed' })
    await store.withToolPackageDirectory(definition, async directory => {
      expect(directory).toBe(await realpath(join(root, 'tools/renamed')))
    })
    await store.deleteToolPackage(definition.id)
    await expect(store.withToolPackageDirectory(definition, async () => undefined)).rejects.toThrow('unavailable')
  })
  it('runs a captured tool definition from the renamed package directory', async () => {
    await store.saveToolPackage({ rootId: 'user', ...customToolDefaults, name: 'original', description: 'Read package data.', inputSchema: { type: 'object' },
      command: `"${process.platform === 'win32' ? process.env.npm_node_execpath : process.execPath}" script.cjs {{args}}` })
    const original = (await store.listToolSnapshot()).tools[0]
    await writeFile(join(original.directory, 'script.cjs'), 'process.stdout.write(require("node:fs").readFileSync("data.txt"))')
    await writeFile(join(original.directory, 'data.txt'), 'package resource')
    const { customToolDefinitions } = await import('./agent/customToolRuntime')
    const [tool] = customToolDefinitions([original.definition!], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, backgroundTools: false })
    await store.saveToolPackage({ ...original.definition!, name: 'renamed' })
    expect(tool.name).toBe('original')
    expect((await invokeCapability(tool, {}, {})).content).toBe('package resource')
  })
  it('does not expose a new package when saving the source index fails', async () => {
    await store.listToolSnapshot()
    const atomic = await import('./atomicJson')
    const original = atomic.writeJsonFileAtomic
    const write = vi.spyOn(atomic, 'writeJsonFileAtomic').mockImplementation(async (path, value) => {
      if (path === join(root, 'config/tools.json')) throw new Error('Disk full')
      return original(path, value)
    })
    try {
      await expect(store.saveToolPackage({ rootId: 'user', ...customToolDefaults, name: 'new_tool', description: 'New.', inputSchema: { type: 'object' } })).rejects.toThrow('Disk full')
      expect((await store.listToolSnapshot()).tools).toEqual([])
    } finally { write.mockRestore() }
  })
  it('keeps the catalog available when creating a package would exceed the source entry budget', async () => {
    await store.listToolSnapshot()
    await Promise.all(Array.from({ length: 2047 }, (_, index) => writeFile(join(root, 'tools', `.entry-${index}`), '')))
    await store.saveToolPackage({ rootId: 'user', ...customToolDefaults, name: 'last_tool', description: 'Last available entry.', inputSchema: { type: 'object' } })
    const before = await readFile(join(root, 'config/tools.json'), 'utf8')
    await expect(store.saveToolPackage({ rootId: 'user', ...customToolDefaults, name: 'overflow', description: 'One too many.', inputSchema: { type: 'object' } })).rejects.toThrow('2048')
    expect(await readdir(join(root, 'tools'))).toHaveLength(2048)
    expect(await readFile(join(root, 'config/tools.json'), 'utf8')).toBe(before)
    const snapshot = await store.listToolSnapshot()
    expect(snapshot.roots[0].error).toBeUndefined()
    expect(snapshot.tools.map(tool => tool.name)).toEqual(['last_tool'])
    await store.saveToolPackage({ ...snapshot.tools[0].definition!, description: 'Still editable.' })
    expect((await store.listToolSnapshot()).tools[0].description).toBe('Still editable.')
    await store.deleteToolPackage(snapshot.tools[0].id)
    expect((await store.listToolSnapshot()).tools).toEqual([])
  })
  it('selects and persists more than 128 independently discovered tool packages', async () => {
    await Promise.all(Array.from({ length: 129 }, (_, index) => packageAt(join(root, 'tools', `tool_${index}`), `id-${index}`, `tool_${index}`)))
    const snapshot = await store.listToolSnapshot()
    const customTools = resolveToolSelection(selectedTools(snapshot.tools.map(tool => tool.id)), snapshot.tools)
    expect(customTools.entries).toHaveLength(129)
    const configuration = { codingMode: false, capabilities: { ...defaultCapabilities, customTools,
      skills: resolveSkillSelection(defaultCapabilities.skills, []) }, customTools: snapshot.tools.map(tool => tool.definition!) }
    expect(parseRunConfiguration(serializeRunConfiguration(configuration))).toEqual(configuration)
  })
  it('reads regular manifests through symbolic links', async () => {
    const source = join(root, 'source')
    await packageAt(source)
    const directory = join(root, 'tools/linked')
    await mkdir(directory, { recursive: true })
    await symlink(join(source, 'TOOL.json'), join(directory, 'TOOL.json'), 'file')
    const snapshot = await store.listToolSnapshot()
    expect(snapshot.tools[0].definition).toMatchObject({ id: 'user:read-id', name: 'read_complete' })
  })
  it.skipIf(process.platform === 'win32').each(['direct', 'linked'])('rejects a %s FIFO manifest without blocking subsequent catalog operations', async kind => {
    const directory = join(root, 'tools/fifo_tool')
    await mkdir(directory, { recursive: true })
    const manifest = join(directory, 'TOOL.json')
    const pipe = kind === 'linked' ? join(root, 'manifest-pipe') : manifest
    execFileSync('mkfifo', [pipe])
    if (kind === 'linked') await symlink(pipe, manifest)
    const scan = store.listToolSnapshot()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const snapshot = await Promise.race([scan, new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Catalog scan blocked on the FIFO manifest.')), 2000)
      })])
      expect(snapshot.tools[0].error).toMatchObject({ code: 'not_file', path: manifest })
      await store.saveToolPackage({ rootId: 'user', ...customToolDefaults, name: 'working_tool', description: 'Still usable.', inputSchema: { type: 'object' } })
      expect((await store.listToolSnapshot()).tools.find(tool => tool.name === 'working_tool')?.definition).toBeDefined()
    } finally {
      clearTimeout(timer)
      // Release a blocked reader if this regression returns, so the test can fail cleanly.
      const writer = await open(pipe, constants.O_WRONLY | constants.O_NONBLOCK).catch(reason => {
        if ((reason as NodeJS.ErrnoException).code !== 'ENXIO') throw reason
        return undefined
      })
      await writer?.close()
      await scan
    }
  })
  it('does not implicitly load workspace .agents/tools and preserves explicit roots across removal and reordering', async () => {
    const workspace = join(root, 'workspace')
    const first = join(workspace, '.agents/tools'), second = join(root, 'shared-tools')
    await packageAt(join(first, 'read'))
    await packageAt(join(second, 'read'))
    expect((await store.listToolSnapshot()).tools).toEqual([])
    expect((await store.listToolSnapshot({ toolDirectories: [workspace] })).tools.some(tool => tool.definition)).toBe(false)
    const catalog = await store.listToolSnapshot({ toolDirectories: [first, first, second] })
    expect(catalog.roots[0].name).toBe('workspace')
    expect(catalog.roots.filter(source => source.source === 'project').map(source => source.path)).toEqual([first, second])
    expect(catalog.tools).toHaveLength(2)
    expect(resolveToolSelection(defaultCapabilities.customTools, catalog.tools).entries).toEqual([catalog.tools[0].id])
    const reordered = await store.listToolSnapshot({ toolDirectories: [second, first] })
    expect(reordered.tools.map(tool => tool.id)).toEqual(catalog.tools.map(tool => tool.id).reverse())
    expect((await store.listToolSnapshot({ toolDirectories: [] })).tools).toEqual([])
    expect(await readFile(join(first, 'read/TOOL.json'), 'utf8')).toContain('read_complete')
    await expect(store.withToolPackageDirectory(catalog.tools[0].definition!, async directory => directory)).resolves.toBe(await realpath(join(first, 'read')))
    await expect(store.listToolSnapshot({ toolDirectories: ['relative'] })).rejects.toThrow('absolute')
  })

  it('resolves enabled same-name tools in project directory then user priority order', async () => {
    const folders = [join(root, 'p1'), join(root, 'p2')]
    for (const folder of folders) await packageAt(join(folder, 'read'))
    await packageAt(join(root, 'tools/read'))
    const snapshot = await store.listToolSnapshot({ toolDirectories: folders })
    expect(snapshot.tools.map(tool => tool.source)).toEqual(['project', 'project', 'user'])
    expect(resolveToolSelection(defaultCapabilities.customTools, snapshot.tools).entries).toEqual([snapshot.tools[0].id])
    expect(resolveToolSelection(selectedTools(snapshot.tools.map(tool => tool.id)), snapshot.tools).entries).toEqual([snapshot.tools[0].id])
    const select = { project: false, entries: snapshot.tools.slice(1).map(tool => tool.id) }
    expect(resolveToolSelection(select, snapshot.tools).entries).toEqual([snapshot.tools[1].id])
    expect(resolveToolSelection({ ...select, entries: snapshot.tools.slice(2).map(tool => tool.id) }, snapshot.tools).entries).toEqual(['user:read-id'])
    const global = await store.listToolSnapshot()
    expect(resolveToolSelection(defaultCapabilities.customTools, global.tools).entries).toEqual(['user:read-id'])
    expect(resolveToolSelection({ ...select, entries: ['user:read-id'] }, global.tools).entries).toEqual(['user:read-id'])
    const other = await store.listToolSnapshot({ toolDirectories: [folders[1]] })
    expect(other.tools.filter(tool => tool.source === 'project').map(tool => tool.id)).toEqual([snapshot.tools[1].id])
  })
  it('isolates broken packages, missing sources, duplicate identities and symlinks', async () => {
    await packageAt(join(root, 'tools/valid'))
    await packageAt(join(root, 'tools/broken'), 'broken')
    await writeFile(join(root, 'tools/broken/TOOL.json'), '{')
    await symlink(join(root, 'missing'), join(root, 'tools/link'), 'dir')
    let snapshot = await store.listToolSnapshot({ toolDirectories: [join(root, 'missing-project')] })
    expect(snapshot.roots[0].error).toMatchObject({ code: 'path_not_found', path: join(root, 'missing-project') })
    expect(snapshot.tools.filter(tool => tool.error)).toHaveLength(2)
    expect(snapshot.tools.find(tool => tool.name === 'broken')?.error).toMatchObject({ code: 'invalid_json', path: join(root, 'tools/broken/TOOL.json') })
    expect(snapshot.tools.find(tool => tool.name === 'link')?.error).toMatchObject({ code: 'manifest_not_found', path: join(root, 'tools/link/TOOL.json') })
    expect(resolveToolSelection(selectedTools(snapshot.tools.map(tool => tool.id)), snapshot.tools).entries).toEqual(['user:read-id'])
    await packageAt(join(root, 'tools/duplicate'))
    snapshot = await store.listToolSnapshot()
    expect(snapshot.tools.filter(tool => tool.definition)).toHaveLength(0)
    expect(snapshot.tools.find(tool => tool.name === 'read_complete')?.error?.code).toBe('duplicate_id')
    expect(new Set(snapshot.tools.map(tool => tool.id)).size).toBe(snapshot.tools.length)
    await store.deleteToolPackage('user:invalid:link')
    expect(trashItem).toHaveBeenCalledWith(join(root, 'tools/link'))
  })
  it('uses managed roots and refuses project edits through global settings', async () => {
    const project = join(root, 'project')
    const directory = join(project, 'read')
    await packageAt(directory)
    await packageAt(join(root, 'unconfigured/read'))
    const snapshot = await store.listToolSnapshot({ toolDirectories: [project] })
    expect(snapshot.roots.map(source => source.path)).toEqual([project, join(root, 'tools'), join(root, 'bundled-data/tools')])
    expect(snapshot.tools).toHaveLength(1)
    await expect(store.deleteToolPackage(snapshot.tools[0].id)).rejects.toThrow('Only user')
    await expect(store.saveToolPackage(snapshot.tools[0].definition!)).rejects.toThrow('Only')
    expect(await readFile(join(directory, 'TOOL.json'), 'utf8')).toContain('read_complete')
  })
  it('uses saved ordering for same-name user tools', async () => {
    await packageAt(join(root, 'tools/first'), 'first')
    await packageAt(join(root, 'tools/second'), 'second')
    expect(resolveToolSelection(selectedTools(['user:first', 'user:second']), (await store.listToolSnapshot()).tools).entries).toEqual(['user:first'])
    await store.moveToolPackage('user:second', -1)
    expect(resolveToolSelection(selectedTools(['user:first', 'user:second']), (await store.listToolSnapshot()).tools).entries).toEqual(['user:second'])
  })
  it('rejects a saved manifest that would exceed the read limit without replacing the working tool', async () => {
    const definition = await packageAt(join(root, 'tools/read'))
    await expect(store.saveToolPackage({ ...definition, id: 'user:read-id', inputSchema: {
      type: 'object', description: '读'.repeat(50000)
    } })).rejects.toThrow('128 KiB')
    expect((await store.listToolSnapshot()).tools[0].definition?.inputSchema).toEqual(definition.inputSchema)
  })
  it('uses subagent project opt-in and applies the root identity ceiling after selection', async () => {
    const folder = join(root, 'project')
    await packageAt(join(folder, 'read'))
    const catalog = await store.listToolSnapshot({ toolDirectories: [folder] })
    const policy = { project: false as const, entries: [] }
    expect(resolveToolSelection(policy, catalog.tools, true).entries).toEqual([])
    const own = resolveToolSelection({ ...policy, project: true }, catalog.tools, true)
    expect(own.entries).toEqual([catalog.tools[0].id])
    const capabilities = { ...defaultCapabilities, skills: resolveSkillSelection(defaultCapabilities.skills, []), customTools: own }
    expect(intersectCapabilities(capabilities, { ...capabilities, customTools: policy }).customTools.entries).toEqual([])
    expect(intersectCapabilities(capabilities, capabilities).customTools.entries).toEqual(own.entries)
  })
})

describe('tool source settings', () => {
  it('rejects invalid current settings without rewriting them', async () => {
    await mkdir(join(root, 'config'), { recursive: true })
    const path = join(root, 'config/tools.json')
    const raw = '{"version":0,"order":"invalid","external_directories":[]}'
    await writeFile(path, raw)
    await expect(store.listToolSnapshot()).rejects.toThrow('Invalid tool settings')
    expect(await readFile(path, 'utf8')).toBe(raw)
    await expect(readFile(`${path}.v0.bak`)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects unversioned settings without migrating or modifying them', async () => {
    await mkdir(join(root, 'config'), { recursive: true })
    const path = join(root, 'config/tools.json'), raw = '{"order":[]}'
    await writeFile(path, raw)
    await expect(store.listToolSnapshot()).rejects.toThrow('Unsupported')
    expect(await readFile(path, 'utf8')).toBe(raw)
    await expect(readFile(`${path}.v0.bak`)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects a future format without modifying the settings', async () => {
    await mkdir(join(root, 'config'), { recursive: true })
    const path = join(root, 'config/tools.json'), raw = '{"version":2,"order":[]}'
    await writeFile(path, raw)
    await expect(store.listToolSnapshot()).rejects.toThrow('Unsupported')
    expect(await readFile(path, 'utf8')).toBe(raw)
    await expect(readFile(`${path}.v0.bak`)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('discovers all sources with project, user and external precedence, and never enables new tools', async () => {
    const project = join(root, 'project'), external = join(root, 'external')
    for (const path of [join(project, 'read'), join(root, 'tools/read'), join(external, 'read')]) await packageAt(path)
    await store.addExternalToolDirectory(external)
    const snapshot = await store.listToolSnapshot({ toolDirectories: [project] })
    expect(snapshot.tools.map(tool => tool.source)).toEqual(['project', 'user', 'external'])
    expect(resolveToolSelection(selectedTools(), snapshot.tools).entries).toEqual([])
    expect(resolveToolSelection(selectedTools(snapshot.tools.map(t => t.id)), snapshot.tools).entries).toEqual([snapshot.tools[0].id])
    expect((await store.listToolSnapshot()).tools.some(tool => tool.source === 'project')).toBe(false)
  })

  it('renames and reorders external roots without changing tool IDs, and unlinks without deleting files', async () => {
    const first = join(root, 'first'), second = join(root, 'second')
    await packageAt(join(first, 'read')); await packageAt(join(second, 'read'))
    await store.addExternalToolDirectory(first); await store.addExternalToolDirectory(second)
    const tools = (await store.listToolSnapshot()).tools
    await store.updateExternalToolDirectory(tools[0].rootId, 'Renamed')
    await store.moveExternalToolDirectory(tools[1].rootId, -1)
    const reordered = (await store.listToolSnapshot()).tools
    expect(reordered.map(t => t.id)).toEqual([tools[1].id, tools[0].id])
    expect(reordered[1].rootName).toBe('Renamed')
    await store.removeExternalToolDirectory(tools[0].rootId)
    expect((await store.listToolSnapshot()).tools.map(t => t.id)).toEqual([tools[1].id])
    expect(await readFile(join(first, 'read/TOOL.json'), 'utf8')).toContain('read_complete')
    await expect(store.withToolPackageDirectory(tools[0].definition!, async () => {})).rejects.toThrow('unavailable')
  })

  it('rejects duplicate source aliases and allows importing a copy from an external source', async () => {
    const external = join(root, 'external'), alias = join(root, 'alias')
    await packageAt(join(external, 'read'))
    await store.addExternalToolDirectory(external)
    await symlink(external, alias, 'dir')
    await expect(store.addExternalToolDirectory(alias)).rejects.toThrow('already managed')
    await store.importToolDirectories([join(external, 'read')], 'user')
    expect((await store.listToolSnapshot()).tools.map(t => t.source)).toEqual(['user', 'external'])
  })

  it('browses package files, follows resource links and rejects traversal or oversized previews', async () => {
    const directory = join(root, 'tools/read')
    await packageAt(directory)
    await writeFile(join(directory, 'README.md'), 'Tool documentation')
    const nodes = await store.listToolFiles('user:read-id')
    expect(nodes.map(n => n.name)).toContain('TOOL.json')
    expect(await store.readToolFile('user:read-id', 'README.md')).toMatchObject({ content: 'Tool documentation', kind: 'text' })
    await expect(store.readToolFile('user:read-id', '../secret')).rejects.toThrow('invalid')
    await writeFile(join(directory, 'large.txt'), 'x'.repeat(1024 * 1024 + 1))
    await expect(store.readToolFile('user:read-id', 'large.txt')).rejects.toThrow('exceeds')
    await symlink(join(directory, 'README.md'), join(directory, 'linked.md'))
    expect(await store.readToolFile('user:read-id', 'linked.md')).toMatchObject({ content: 'Tool documentation', linkTarget: join(directory, 'README.md') })
  })
})

it('edits user scripts and rejects tool ID changes', async () => {
  await store.initializeToolsStore()
  const directory = join(root, 'tools/editable')
  await packageAt(directory)
  await writeFile(join(directory, 'run.py'), 'print(1)')
  const user = (await store.listToolSnapshot()).tools.find(tool => tool.source === 'user')!
  const before = await store.readToolFile(user.id, 'run.py')
  expect(before.editable).toBe(true)
  await store.saveToolFile(user.id, 'run.py', { content:'print(2)', revision:before.revision!, resolvedPath:before.resolvedPath })
  expect(await readFile(join(directory,'run.py'),'utf8')).toBe('print(2)')
  const manifest = await store.readToolFile(user.id, 'TOOL.json')
  await expect(store.saveToolFile(user.id,'TOOL.json',{content:JSON.stringify({...JSON.parse(manifest.content!),id:'other'}),revision:manifest.revision!,resolvedPath:manifest.resolvedPath})).rejects.toThrow('break existing selections')
})

it.each(['user', 'external'])('creates a missing script within the selected %s package', async source => {
  const directory = join(root, source === 'user' ? 'tools/editable' : 'shared/editable')
  await packageAt(directory)
  if (source === 'external') await store.addExternalToolDirectory(join(root, 'shared'))
  const tool = (await store.listToolSnapshot()).tools.find(tool => tool.source === source)!
  expect(await store.toolFileExists(tool.id, 'scripts/run.py')).toBe(false)
  expect(await store.createToolFile(tool.id, 'scripts/run.py')).toMatchObject({ editable: true, content: '', relativePath: 'scripts/run.py' })
  expect(await store.toolFileExists(tool.id, 'scripts/run.py')).toBe(true)
  await expect(store.createToolFile(tool.id, 'TOOL.json')).rejects.toMatchObject({ code: 'EEXIST' })
  expect((await store.listToolSnapshot()).tools.find(item => item.id === tool.id)?.definition).toEqual(tool.definition)
})

describe('managing added tool directories', () => {
  async function addSource() {
    const path = join(root, 'shared')
    await mkdir(path)
    await store.addExternalToolDirectory(path)
    return (await store.listToolSnapshot()).roots.find(source => source.source === 'external')!
  }

  it('creates, renames and deletes in the selected source while preserving IDs and other sources', async () => {
    const source = await addSource()
    await store.saveToolPackage({ rootId: 'user', ...customToolDefaults, name: 'example', description: 'User.', inputSchema: { type: 'object' } })
    await store.saveToolPackage({ ...customToolDefaults, rootId: source.id, name: 'example', description: 'Shared.', inputSchema: { type: 'object' } })
    const tool = (await store.listToolSnapshot()).tools.find(tool => tool.rootId === source.id)!
    expect(tool.directory).toBe(join(source.path, 'example'))
    await writeFile(join(tool.directory, 'script.py'), '# keep this')
    const manifest = JSON.parse(await readFile(join(tool.directory, 'TOOL.json'), 'utf8'))
    expect(manifest).not.toHaveProperty('rootId')
    await store.saveToolPackage({ ...tool.definition!, name: 'renamed' })
    const renamed = (await store.listToolSnapshot()).tools.find(item => item.id === tool.id)!
    expect(renamed.directory).toBe(join(source.path, 'renamed'))
    expect(JSON.parse(await readFile(join(renamed.directory, 'TOOL.json'), 'utf8')).id).toBe(manifest.id)
    expect(resolveToolSelection(selectedTools([tool.id]), [renamed]).entries).toEqual([tool.id])
    expect(await readFile(join(renamed.directory, 'script.py'), 'utf8')).toBe('# keep this')
    await expect(store.saveToolPackage({ ...renamed.definition!, rootId: 'user' })).rejects.toThrow('another source')
    await store.deleteToolPackage(tool.id)
    expect(trashItem).toHaveBeenCalledWith(renamed.directory)
    expect((await store.listToolSnapshot()).tools.map(tool => tool.rootId)).toEqual(['user'])
    expect(await readFile(join(root, 'trashed/script.py'), 'utf8')).toBe('# keep this')
  })

  it('imports independent copies, detects conflicts within the destination, and preserves other ordering', async () => {
    const source = await addSource()
    const original = join(root, 'incoming/example')
    await packageAt(original)
    await writeFile(join(original, 'script.py'), '# original')
    await store.importToolDirectories([original], 'user')
    const result = await store.importToolDirectories([original], source.id)
    expect(result.ids).toEqual([`${source.id}:read-id`])
    expect(await readFile(join(source.path, 'example/script.py'), 'utf8')).toBe('# original')
    await writeFile(join(source.path, 'example/script.py'), '# edited')
    expect(await readFile(join(original, 'script.py'), 'utf8')).toBe('# original')
    const order = JSON.parse(await readFile(join(root, 'config/tools.json'), 'utf8')).order
    expect(order).toEqual(['user:read-id', `${source.id}:read-id`])
    await expect(store.importToolDirectories([original], source.id)).rejects.toThrow()
    const duplicate = join(root, 'incoming/duplicate')
    await packageAt(duplicate, 'read-id', 'different_name')
    const error = await store.importToolDirectories([duplicate], source.id).catch(reason => reason)
    expect(store.toToolImportError(error).code).toBe('duplicate_id')
    expect(await readdir(source.path)).toEqual(['example'])
  })

  it('rejects removed, missing and system destinations without falling back to user tools', async () => {
    const source = await addSource()
    const original = join(root, 'incoming/example')
    await packageAt(original)
    const draft = { rootId: 'user', ...customToolDefaults, name: 'example', description: 'Example.', inputSchema: { type: 'object' } }
    await store.removeExternalToolDirectory(source.id)
    for (const rootId of [source.id, 'missing', 'system']) {
      await expect(store.saveToolPackage({ ...draft, rootId })).rejects.toThrow()
      await expect(store.importToolDirectories([original], rootId)).rejects.toThrow()
    }
    await store.addExternalToolDirectory(source.path)
    const unavailable = (await store.listToolSnapshot()).roots.find(root => root.source === 'external')!
    await rm(source.path, { recursive: true })
    await expect(store.saveToolPackage({ ...draft, rootId: unavailable.id })).rejects.toThrow()
    await expect(store.importToolDirectories([original], unavailable.id)).rejects.toThrow()
    expect(await readdir(join(root, 'tools'))).toEqual([])
  })

  it('protects running external tools from rename and deletion', async () => {
    const source = await addSource()
    await packageAt(join(source.path, 'example'))
    const tool = (await store.listToolSnapshot()).tools[0]
    let release!: () => void
    let started!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const ready = new Promise<void>(resolve => { started = resolve })
    const call = store.withToolPackageDirectory(tool.definition!, async () => { started(); await pending })
    await ready
    try {
      await expect(store.saveToolPackage({ ...tool.definition!, name: 'renamed' })).rejects.toThrow('in use')
      await expect(store.deleteToolPackage(tool.id)).rejects.toThrow('in use')
    } finally { release(); await call }
    await store.saveToolPackage({ ...tool.definition!, name: 'renamed' })
    await store.deleteToolPackage(tool.id)
    expect(trashItem).toHaveBeenCalledWith(join(source.path, 'renamed'))
  })

  it('rolls back an external import batch and ordering after a publication failure', async () => {
    const source = await addSource()
    await packageAt(join(source.path, 'existing'), 'existing-id', 'existing')
    const first = join(root, 'incoming/first'), second = join(root, 'incoming/second')
    await packageAt(first, 'first-id', 'first')
    await packageAt(second, 'second-id', 'second')
    const before = await readFile(join(root, 'config/tools.json'), 'utf8')
    const blockedTarget = join(await realpath(source.path), 'second')
    vi.doMock('node:fs/promises', async importOriginal => {
      const fs = await importOriginal<typeof import('node:fs/promises')>()
      return { ...fs, rename: async (from: string, to: string) => {
        if (from.includes('.import-') && to === blockedTarget) throw new Error('Publication failed')
        return fs.rename(from, to)
      } }
    })
    vi.resetModules()
    store = await import('./toolsStore')
    await expect(store.importToolDirectories([first, second], source.id)).rejects.toThrow('Publication failed')
    expect(await readdir(source.path)).toEqual(['existing'])
    expect(await readFile(join(root, 'config/tools.json'), 'utf8')).toBe(before)
    expect(await readFile(join(second, 'TOOL.json'), 'utf8')).toContain('second-id')
  })
})
