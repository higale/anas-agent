import { directoryReference, registeredExpertSource } from '../test/resourceFixtures'
import { invokeCapability } from '../runtime/toolInvocation'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { constants } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, symlink, truncate, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { customToolDefaults, serializeToolManifest, type CustomToolSave } from '@shared/customTools'
import { selectedTools } from '../test/toolPackageFixture'
import { resolveToolSelection } from '@shared/toolPackages'
import { defaultCapabilities, parseRunConfiguration, resolveSkillSelection, serializeRunConfiguration } from '@shared/agentCapabilities'

const trashItem = vi.hoisted(() => vi.fn(async (_path: string) => {}))
const { prepareExamples } = createRequire(import.meta.url)('../../scripts/prepare-examples.cjs') as {
  prepareExamples(source: string, target: string): Promise<void>
}
vi.mock('electron', () => ({ shell: { trashItem } }))
vi.mock('./runtimeLogger', () => ({ runtimeLog: vi.fn() }))
let root: string
let store: typeof import('./toolsStore')
const toolIds = new Map<string, string>()
const toolRoots = new Map<string, string>()
async function toolRoot(kind: string) {
  if (!toolRoots.has(kind)) for (const source of (await store.listToolSnapshot()).roots) toolRoots.set(source.source, source.id)
  return toolRoots.get(kind)!
}
async function toolId(kind: string, name: string) {
  const lookup = `${kind}:${name}`
  if (toolIds.has(lookup)) return toolIds.get(lookup)!
  const item = (await store.listToolSnapshot()).tools.find(tool => (tool.source === kind || tool.rootId === kind) && (tool.name === name || basename(tool.directory) === name))
  if (!item) throw new Error(`Test resource is unavailable: ${lookup}`)
  toolIds.set(lookup, item.id)
  return item.id
}
async function saveToolPackage(input: Omit<CustomToolSave, 'expected'>) {
  const catalog = await store.listToolSnapshot()
  const existing = catalog.tools.find(tool => tool.id === input.originalId)
  const source = catalog.roots.find(root => root.id === (existing?.rootId ?? input.rootId))
  return store.saveToolPackage({ ...input, expected: { rootPath: source?.resolvedPath ?? source?.path ?? root, definition: existing?.definition } })
}
async function importToolDirectories(paths: readonly string[], rootId: string) {
  const source = (await store.listToolSnapshot()).roots.find(item => item.id === rootId)
  return store.importToolDirectories(paths, rootId, source?.resolvedPath ?? source?.path ?? root)
}
async function deleteToolPackage(id: string) {
  const snapshot = await store.listToolSnapshot(), tool = snapshot.tools.find(tool => tool.id === id)
  const source = snapshot.roots.find(item => item.id === tool?.rootId)
  return store.deleteToolPackage(id, { ...(tool ?? { directory: root }), rootPath: source?.resolvedPath ?? source?.path ?? root })
}
async function packageAt(directory: string, name = 'read_complete') {
  await mkdir(directory, { recursive: true })
  const definition = { ...customToolDefaults, id: name, name, description: 'Read complete text.', inputSchema: { type: 'object', properties: {} } }
  await writeFile(join(directory, 'TOOL.json'), JSON.stringify(serializeToolManifest(definition)))
  return definition
}
beforeEach(async () => {
  vi.resetModules()
  toolIds.clear(); toolRoots.clear()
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
afterEach(async () => { vi.doUnmock('./config/dataDir'); vi.doUnmock('node:fs/promises'); vi.doUnmock('./renameExclusive'); await rm(root, { recursive: true, force: true }) })

describe('tool directory imports', () => {
  it('preserves keys, references, disabling and order when changing a source display name', async () => {
    const external = join(root, 'external')
    await packageAt(join(external, 'first'), 'first'); await packageAt(join(external, 'second'), 'second')
    await store.addExternalToolDirectory(external)
    const before = (await store.listToolSnapshot()).tools
    await store.setToolEnabled(before[0].id, false)
    await store.moveToolPackage(before[1].id, -1)
    const configPath = join(root, 'config/tools.json'), original = JSON.parse(await readFile(configPath, 'utf8'))
    await store.updateExternalToolDirectory(before[0].rootId, { id: before[0].rootId, name: 'Library' })
    const after = (await store.listToolSnapshot()).tools, saved = JSON.parse(await readFile(configPath, 'utf8'))
    expect(after.map(item => [item.id, item.enabled])).toEqual([[before[1].id, true], [before[0].id, false]])
    expect(saved.order).toEqual(original.order); expect(saved.disabled_tools).toEqual(original.disabled_tools)
    expect(after.every(item => item.rootName === 'Library')).toBe(true)
    await expect(store.updateExternalToolDirectory(before[0].rootId, { id: '111111111111', name: 'Invalid' })).rejects.toThrow('cannot be edited')
    expect(await readFile(join(external, 'first/TOOL.json'), 'utf8')).toContain('first')
  })
  it('rejects unsupported old settings without rewriting them', async () => {
    await store.listToolSnapshot()
    const configPath = join(root, 'config/tools.json'), before = JSON.stringify({ version: 0, order: [], external_directories: [] })
    await writeFile(configPath, before)
    await expect(store.listToolSnapshot()).rejects.toThrow('Unsupported')
    expect(await readFile(configPath, 'utf8')).toBe(before)
  })
  it('keeps expert tool references scoped to their owner and preserves the source files and global settings', async () => {
    const directory = join(root, 'private-tools')
    await packageAt(join(directory, 'read'))
    await store.listToolSnapshot()
    const configPath = join(root, 'config/tools.json'), before = await readFile(configPath, 'utf8')
    const source = await registeredExpertSource(root, 'reader', [directory], 'tool')
    const expertSources = [{ ...source, directories: [...source.directories, ...source.directories] }]
    const snapshot = await store.listToolSnapshot({ expertSources })
    expect(snapshot.roots.map(item => item.source)).toEqual(['user', 'system', 'expert'])
    expect(snapshot.tools).toEqual([expect.objectContaining({ source: 'expert', enabled: true, directory: join(directory, 'read') })])
    expect((await store.listToolSnapshot()).tools).toEqual([])
    const other = await store.listToolSnapshot({ expertSources: [await registeredExpertSource(root, 'writer', [directory], 'tool')] })
    expect(other.tools[0].id).not.toBe(snapshot.tools[0].id)
    expect(await readFile(configPath, 'utf8')).toBe(before)
    expect(await readFile(join(directory, 'read/TOOL.json'), 'utf8')).toContain('read_complete')
    await expect(store.listToolSnapshot({ expertSources: [{ id: expertSources[0].id, directories: [directoryReference('relative')] }] })).rejects.toThrow('absolute')
    await expect(store.listToolSnapshot({ expertSources: [expertSources[0], expertSources[0]] })).rejects.toThrow('identity')
  })

  it('keeps baseline and expert directory priority while ignoring global order and enabled flags for private tools', async () => {
    const first = join(root, 'first-private'), second = join(root, 'second-private')
    await packageAt(join(first, 'alpha'), 'private_read')
    await packageAt(join(first, 'zeta'), 'private_other')
    await packageAt(join(second, 'read'), 'private_read')
    const firstSource = await registeredExpertSource(root, 'reader', [first], 'tool'), secondSource = await registeredExpertSource(root, 'writer', [second], 'tool')
    const initial = await store.listToolSnapshot({ expertSources: [firstSource, secondSource] })
    const ids = initial.tools.map(tool => tool.id)
    const configPath = join(root, 'config/tools.json'), config = JSON.parse(await readFile(configPath, 'utf8'))
    await writeFile(configPath, JSON.stringify({ ...config, order: [...ids].reverse(), disabled_tools: ids }))
    const snapshot = await store.listToolSnapshot({ expertSources: [firstSource, secondSource] })
    expect(snapshot.tools.map(tool => tool.id)).toEqual(ids)
    expect(snapshot.tools.every(tool => tool.enabled)).toBe(true)
    expect(resolveToolSelection(defaultCapabilities.customTools, snapshot.tools).entries).toEqual(ids.slice(0, 2))
    const reversed = await store.listToolSnapshot({ expertSources: [secondSource, firstSource] })
    expect(resolveToolSelection(defaultCapabilities.customTools, reversed.tools).entries).toEqual([ids[2], ids[0]])
    await packageAt(join(root, 'tools/read'), 'private_read')
    const withBaseline = await store.listToolSnapshot({ expertSources: [firstSource, secondSource] })
    expect(resolveToolSelection(defaultCapabilities.customTools, withBaseline.tools).entries).toEqual([await toolId('user', 'private_read'), ids[0]])
    expect(resolveToolSelection(selectedTools(ids), withBaseline.tools).entries).toEqual(ids.slice(0, 2))
  })

  it('reports missing, malformed and duplicate expert packages without losing independent tools', async () => {
    const directory = join(root, 'private-tools'), missing = join(root, 'offline-tools')
    await packageAt(join(directory, 'valid'), 'valid_private')
    await packageAt(join(directory, 'broken'), 'broken_private')
    await writeFile(join(directory, 'broken/TOOL.json'), '{')
    await packageAt(join(directory, 'duplicate-one'), 'duplicate')
    await packageAt(join(directory, 'duplicate-two'), 'duplicate')
    const snapshot = await store.listToolSnapshot({ expertSources: [await registeredExpertSource(root, 'reader', [missing, directory], 'tool')] })
    expect(snapshot.roots.find(item => item.path === missing)?.error).toMatchObject({ code: 'path_not_found', path: missing })
    expect(snapshot.tools.find(item => item.name === 'broken')?.error?.code).toBe('invalid_json')
    expect(snapshot.tools.filter(item => item.error?.code === 'duplicate_name')).toHaveLength(2)
    expect(new Set(snapshot.tools.map(item => item.id)).size).toBe(snapshot.tools.length)
    const selected = resolveToolSelection(defaultCapabilities.customTools, snapshot.tools).entries
    expect(selected).toEqual([snapshot.tools.find(item => item.name === 'valid_private')!.id])
  })

  it('executes a frozen expert definition from its captured directory and tracks directory occupancy', async () => {
    const first = join(root, 'private-original'), second = join(root, 'private-replacement')
    const directory = join(first, 'read')
    const definition = await packageAt(directory, 'private_read')
    const command = `"${process.platform === 'win32' ? process.env.npm_node_execpath : process.execPath}" script.cjs {{args}}`
    await writeFile(join(directory, 'TOOL.json'), JSON.stringify(serializeToolManifest({ ...definition, command })))
    await writeFile(join(directory, 'script.cjs'), 'process.stdout.write(require("node:fs").readFileSync("data.txt"))')
    await writeFile(join(directory, 'data.txt'), 'frozen package resource')
    const frozen = (await store.listToolSnapshot({ expertSources: [await registeredExpertSource(root, 'reader', [first], 'tool')] })).tools[0].definition!
    await packageAt(join(second, 'read'), 'private_read')
    const replacement = (await store.listToolSnapshot({ expertSources: [{ id: frozen.id.split(':')[1], directories: [directoryReference(second)] }] })).tools[0]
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
    await packageAt(join(templates, 'python-tool'), 'template')
    const alias = join(root, 'example-alias')
    await symlink(examples, alias, process.platform === 'win32' ? 'junction' : 'dir')
    await store.listToolSnapshot()
    const configPath = join(root, 'config/tools.json')
    const before = await readFile(configPath, 'utf8')
    const paths = [examples, join(root, 'bundled-examples'), templates, alias]
    for (const path of paths) await expect(store.addExternalToolDirectory(path)).rejects.toThrow('already managed')
    expect(await readFile(configPath, 'utf8')).toBe(before)
    const initial = JSON.parse(before)
    const saved = JSON.stringify({ ...initial, sources: [...initial.sources, ...paths.map(path => ({ key: directoryReference(path).id, name: 'Bundle', path, kind: 'external', entries: [] }))] })
    await writeFile(configPath, saved)
    const snapshot = await store.listToolSnapshot({ toolDirectories: paths.map(directoryReference) })
    expect(snapshot.tools).toEqual([])
    expect(snapshot.roots.filter(item => item.source !== 'user').every(item => item.error)).toBe(true)
    await expect(deleteToolPackage('saved-1:invalid:tools')).rejects.toThrow()
    expect(trashItem).not.toHaveBeenCalled()
    expect(await readFile(configPath, 'utf8')).toBe(saved)
    const imported = await importToolDirectories([join(templates, 'python-tool')], await toolRoot('user'))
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
    const id = await toolId('system', 'read_complete')
    const original = await store.readToolFile(id, 'entry.py')
    expect(original.editable).toBe(false)
    await expect(store.createToolFile(id, 'new.py', await realpath(bundled))).rejects.toThrow('read-only')
    await expect(deleteToolPackage(id)).rejects.toThrow()
    const { ids: [copy] } = await importToolDirectories([bundled], await toolRoot('user'))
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
    await expect(deleteToolPackage(tool.id)).rejects.toThrow('already managed')
    expect(trashItem).not.toHaveBeenCalled()
    expect((await store.readToolFile(tool.id, 'TOOL.json')).editable).toBe(false)
  })

  it.each(['_system', '_SYSTEM'])('allows the ordinary tool name %s when creating, renaming and importing packages', async name => {
    await store.initializeToolsStore()
    await saveToolPackage({ rootId: await toolRoot('user'), ...customToolDefaults, name, description: 'An ordinary user tool.', inputSchema: { type: 'object' } })
    const created = (await store.listToolSnapshot()).tools[0]
    expect(created).toMatchObject({ name, source: 'user', definition: { name } })
    await saveToolPackage({ originalId: created.definition!.id, ...created.definition!, name: 'personal' })
    await saveToolPackage({ originalId: await toolId('user', 'personal'), ...created.definition!, name })
    expect((await store.listToolSnapshot()).tools[0]).toMatchObject({ id: created.id, name })
    await saveToolPackage({ originalId: created.definition!.id, ...created.definition!, name: 'personal' })
    const source = join(root, 'incoming', name)
    await packageAt(source, name)
    const imported = await importToolDirectories([source], await toolRoot('user'))
    expect(imported.ids).toEqual([await toolId('user', name)])
    await store.initializeToolsStore()
    expect((await store.listToolSnapshot()).tools).toEqual([
      expect.objectContaining({ id: await toolId('user', 'personal'), name: 'personal', source: 'user' }),
      expect.objectContaining({ id: await toolId('user', name), name, source: 'user', definition: expect.objectContaining({ name }) })
    ])
  })

  it('persists global enabled state and enforces it for all, explicit and saved-run tool calls', async () => {
    await packageAt(join(root, 'tools/read'), 'read_complete')
    const id = await toolId('user', 'read_complete')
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
    await packageAt(source, 'sample')
    await writeFile(join(root, 'source.py'), 'original')
    await symlink(join(root, 'source.py'), join(source, 'linked.py'), 'file')
    const { ids } = await importToolDirectories([source], await toolRoot('user'))
    await rename(join(root, 'source.py'), join(root, 'moved.py'))
    const preview = await store.readToolFile(ids[0], 'linked.py')
    expect(preview).toMatchObject({ content: 'original', editable: true })
    await store.saveToolFile(ids[0], 'linked.py', { content: 'edited', revision: preview.revision!, resolvedPath: preview.resolvedPath })
    expect(await readFile(join(root, 'tools/sample/linked.py'), 'utf8')).toBe('edited')
    expect(await readFile(join(root, 'moved.py'), 'utf8')).toBe('original')
  })

  it('loads the tool-manager template as an independent user package', async () => {
    const result = await importToolDirectories([resolve('data/skills/tool-manager/assets/python-tool')], await toolRoot('user'))
    expect(result.ids).toEqual([await toolId('user', 'normalize_text')])
    expect((await store.listToolSnapshot()).tools).toEqual([expect.objectContaining({
      id: await toolId('user', 'normalize_text'), name: 'normalize_text',
      definition: expect.objectContaining({ command: 'scripts/run.py {{args}}' })
    })])
    await expect(readFile(join(root, 'tools/normalize_text/scripts/run.py'), 'utf8')).resolves.toBe(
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
    const result = await importToolDirectories(['read_text_raw', 'baidu-search', 'file_sha256', 'json_format'].map(name => join(examples, name)), await toolRoot('user'))
    expect(result.ids).toEqual([await toolId('user', 'read_text_raw'), await toolId('user', 'baidu_search'), await toolId('user', 'file_sha256'), await toolId('user', 'json_format')])
    expect((await store.listToolSnapshot()).tools.filter(tool => tool.source === 'user').map(tool => tool.name)).toEqual(['read_text_raw', 'baidu_search', 'file_sha256', 'json_format'])
    const hash = (await store.listToolSnapshot()).tools.find(tool => tool.name === 'file_sha256')!
    expect((await store.readToolFile(hash.id, 'scripts/run.py')).editable).toBe(true)
    await saveToolPackage({ originalId: hash.definition!.id, ...hash.definition!, description: 'User hash tool' })
    expect((await store.listToolSnapshot()).tools.find(tool => tool.id === hash.id)?.description).toBe('User hash tool')
    expect(await readFile(join(root, 'tools/baidu_search/scripts/run.py'), 'utf8')).toBe(
      await readFile(join(examples, 'baidu-search/scripts/run.py'), 'utf8'))
    const importedScript = join(root, 'tools/read_text_raw/scripts/run.py')
    expect(await readFile(importedScript, 'utf8')).toContain('sys.stdout.buffer.write(content)')
    await writeFile(importedScript, '# user edit')
    expect(await readFile(join(examples, 'read_text_raw/scripts/run.py'), 'utf8')).not.toBe('# user edit')
  })
  it('reports the old system directory as an invalid user tool and allows deleting it without loading nested packages', async () => {
    const directory = join(root, 'tools/_system/file_sha256')
    const definition = await packageAt(directory, 'file_sha256')
    await store.initializeToolsStore()
    await store.listToolSnapshot()
    const path = join(root, 'config/tools.json')
    const raw = JSON.parse(await readFile(path, 'utf8'))
    const id = `${await toolRoot('system')}:111111111111`
    raw.order = [id]
    raw.disabled_tools = [id]
    const saved = JSON.stringify(raw)
    await writeFile(path, saved)
    const snapshot = await store.listToolSnapshot()
    expect(snapshot.roots.map(source => source.id)).toEqual([await toolRoot('user'), await toolRoot('system')])
    expect(snapshot.tools).toEqual([expect.objectContaining({
      id: await toolId('user', '_system'), name: '_system', source: 'user',
      error: { code: 'manifest_not_found', path: join(root, 'tools/_system/TOOL.json'), detail: expect.any(String) }
    })])
    expect(resolveToolSelection(selectedTools([id]), snapshot.tools).entries).toEqual([])
    const execute = vi.fn()
    await expect(store.withToolPackageDirectory({ ...definition, id, directory }, execute)).rejects.toThrow('unavailable')
    expect(execute).not.toHaveBeenCalled()
    expect(await readFile(path, 'utf8')).toBe(saved)
    expect(JSON.parse(await readFile(join(directory, 'TOOL.json'), 'utf8'))).not.toHaveProperty('id')
    await deleteToolPackage(await toolId('user', '_system'))
    expect(basename(trashItem.mock.calls[0][0])).toBe('_system')
    expect(dirname(dirname(trashItem.mock.calls[0][0]))).toBe(join(root, 'tools'))
    expect((await store.listToolSnapshot()).tools).toEqual([])
    expect(JSON.parse(await readFile(join(root, 'trashed/file_sha256/TOOL.json'), 'utf8'))).not.toHaveProperty('id')
  })
  it('preserves legacy examples and user tools when validating bundled examples', async () => {
    await packageAt(join(root, 'tools/user_tool'), 'user_tool')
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
  it.each(['name', 'directory'])('refuses %s conflicts before importing any selected directory', async conflict => {
    await packageAt(join(root, 'tools/existing'), 'existing')
    const first = join(root, 'sources/fresh')
    const second = join(root, 'sources', conflict === 'directory' ? 'existing' : 'conflict')
    await packageAt(first, 'fresh')
    await packageAt(second, conflict === 'name' ? 'existing' : 'occupied')
    if (conflict === 'directory') await mkdir(join(root, 'tools/occupied'))
    const failure = await importToolDirectories([first, second], await toolRoot('user')).catch(reason => reason)
    expect(store.toToolImportError(failure).code).toBe(conflict === 'name' ? 'duplicate_name' : 'already_exists')
    expect((await store.listToolSnapshot()).tools.filter(tool => tool.definition).map(tool => tool.name)).toEqual(['existing'])
    expect((await readdir(join(root, 'tools'))).sort()).toEqual(conflict === 'name' ? ['existing'] : ['existing', 'occupied'])
  })
  it('rejects a name occupied by conflicting packages before importing any items', async () => {
    await packageAt(join(root, 'tools/first'), 'shared_tool')
    await packageAt(join(root, 'tools/second'), 'SHARED_TOOL')
    const fresh = join(root, 'incoming/fresh'), conflicting = join(root, 'incoming/copy')
    await packageAt(fresh, 'fresh_tool')
    await packageAt(conflicting, 'shared_tool')
    const before = await store.listToolSnapshot()
    expect(before.tools.filter(tool => tool.error?.code === 'duplicate_name')).toHaveLength(2)
    const config = await readFile(join(root, 'config/tools.json'), 'utf8')
    const failure = await importToolDirectories([fresh, conflicting], await toolRoot('user')).catch(reason => reason)
    expect(store.toToolImportError(failure)).toMatchObject({ code: 'duplicate_name', name: 'shared_tool' })
    expect((await readdir(join(root, 'tools'))).sort()).toEqual(['first', 'second'])
    expect(await readFile(join(root, 'config/tools.json'), 'utf8')).toBe(config)
  })
  it('rejects invalid definitions and oversized resources without exposing partial packages', async () => {
    const first = join(root, 'sources/first'), second = join(root, 'sources/second')
    await packageAt(first, 'first')
    await mkdir(second, { recursive: true })
    await writeFile(join(second, 'TOOL.json'), '{}')
    const invalid = await importToolDirectories([first, second], await toolRoot('user')).catch(reason => reason)
    expect(store.toToolImportError(invalid)).toMatchObject({ code: 'invalid_tool', name: 'second' })
    await packageAt(second, 'second')
    const large = join(second, 'large.bin')
    await writeFile(large, '')
    await truncate(large, 129 * 1024 * 1024)
    const oversized = await importToolDirectories([first, second], await toolRoot('user')).catch(reason => reason)
    expect(store.toToolImportError(oversized).code).toBe('too_large')
    expect(await readdir(join(root, 'tools'))).toEqual([])
  })
  it('returns a translatable missing-manifest issue for both catalog scanning and import', async () => {
    const directory = join(root, 'tools/协作转出讲义优化')
    await mkdir(directory, { recursive: true })
    const snapshot = await store.listToolSnapshot()
    expect(snapshot.tools[0].error).toMatchObject({ code: 'manifest_not_found', path: join(directory, 'TOOL.json') })
    const failure = await importToolDirectories([directory], await toolRoot('user')).catch(reason => reason)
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
    await saveToolPackage({ rootId: await toolRoot('user'), ...customToolDefaults, name: 'existing', description: 'Existing.', inputSchema: { type: 'object' } })
    const configPath = join(root, 'config/tools.json')
    const before = await readFile(configPath, 'utf8')
    const first = join(root, 'sources/first'), second = join(root, 'sources/second')
    await packageAt(first, 'first')
    await packageAt(second, 'second')
    const blockedTarget = join(await realpath(root), 'tools/second')
    vi.doMock('./renameExclusive', async importOriginal => {
      const fs = await importOriginal<typeof import('./renameExclusive')>()
      return { renameExclusive: (source: string, target: string) => {
        if (target === blockedTarget) throw new Error('Simulated rename failure')
        return fs.renameExclusive(source, target)
      } }
    })
    vi.resetModules()
    store = await import('./toolsStore')
    await expect(importToolDirectories([first, second], await toolRoot('user'))).rejects.toThrow('Simulated rename failure')
    expect((await readdir(join(root, 'tools'))).sort()).toEqual(['existing'].sort())
    expect(await readFile(configPath, 'utf8')).toBe(before)
    expect(await readFile(join(first, 'TOOL.json'), 'utf8')).toContain('first')
  })
  it('refuses imports that would make the user catalog exceed its readable size', async () => {
    await store.listToolSnapshot()
    await Promise.all(Array.from({ length: 2048 }, (_, index) => writeFile(join(root, 'tools', `item-${index}`), '')))
    const source = join(root, 'sources/sample')
    await packageAt(source)
    const failure = await importToolDirectories([source], await toolRoot('user')).catch(reason => reason)
    expect(store.toToolImportError(failure).code).toBe('too_many_tools')
    expect((await store.listToolSnapshot()).roots[0].error).toBeUndefined()
  })
})

describe('directory tool packages', () => {
  it('keeps command-file creation in the confirmed physical package when the root link changes at creation', async () => {
    const first = join(root, 'first'), second = join(root, 'second'), link = join(root, 'source-link')
    await packageAt(join(first, 'guide'), 'guide'); await packageAt(join(second, 'guide'), 'guide')
    await symlink(first, link, process.platform === 'win32' ? 'junction' : 'dir')
    await store.addExternalToolDirectory(link)
    const tool = (await store.listToolSnapshot()).tools.find(item => item.source === 'external')!
    const files = await import('./packageFiles'), create = files.createPackageFile
    const creating = vi.spyOn(files, 'createPackageFile').mockImplementation(async (...args) => {
      await unlink(link); await symlink(second, link, process.platform === 'win32' ? 'junction' : 'dir')
      return create(...args)
    })
    try { await store.createToolFile(tool.id, 'new.py', tool.definition!.directory!) }
    finally { creating.mockRestore() }
    expect(await readFile(join(first, 'guide/new.py'), 'utf8')).toBe('')
    await expect(lstat(join(second, 'guide/new.py'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it.each([false, true])('rolls back a Tool rename in its confirmed source when the root link changes after moving (package link: %s)', async packageLink => {
    const first = join(root, 'first'), second = join(root, 'second'), link = join(root, 'source-link'), shared = join(root, 'shared')
    await mkdir(first)
    if (packageLink) { await packageAt(shared, 'guide'); await symlink(shared, join(first, 'guide'), process.platform === 'win32' ? 'junction' : 'dir') }
    else await packageAt(join(first, 'guide'), 'guide')
    await packageAt(join(second, 'renamed'), 'renamed')
    await symlink(first, link, process.platform === 'win32' ? 'junction' : 'dir')
    await store.addExternalToolDirectory(link)
    const opened = (await store.listToolSnapshot()).tools.find(item => item.source === 'external')!
    vi.doMock('node:fs/promises', async importOriginal => {
      const fs = await importOriginal<typeof import('node:fs/promises')>()
      return { ...fs, rename: async (...args: Parameters<typeof fs.rename>) => {
        await fs.rename(...args)
        if (String(args[0]).endsWith('guide') && String(args[1]).endsWith('renamed')) {
          await fs.unlink(link); await fs.symlink(second, link, process.platform === 'win32' ? 'junction' : 'dir')
        }
      } }
    })
    vi.resetModules(); store = await import('./toolsStore')
    await expect(store.saveToolPackage({ ...opened.definition!, originalId: opened.id, name: 'renamed', expected: { rootPath: await realpath(first), definition: opened.definition } })).rejects.toThrow('directory changed')
    expect(await readdir(first)).toEqual(['guide']); expect(await readdir(second)).toEqual(['renamed'])
    expect((await lstat(join(first, 'guide'))).isSymbolicLink()).toBe(packageLink)
    expect(JSON.parse(await readFile(join(first, 'guide/TOOL.json'), 'utf8')).name).toBe('guide')
    expect(JSON.parse(await readFile(join(second, 'renamed/TOOL.json'), 'utf8')).name).toBe('renamed')
  })
  it.each([false, true])('deletes only the confirmed physical entry when its root link changes (identical entry links: %s)', async sameTarget => {
    const first = join(root, 'first'), second = join(root, 'second'), link = join(root, 'source-link'), shared = join(root, 'shared')
    await mkdir(first); await mkdir(second)
    if (sameTarget) {
      await packageAt(shared, 'guide')
      for (const parent of [first, second]) await symlink(shared, join(parent, 'guide'), process.platform === 'win32' ? 'junction' : 'dir')
    } else for (const parent of [first, second]) await packageAt(join(parent, 'guide'), 'guide')
    await symlink(first, link, process.platform === 'win32' ? 'junction' : 'dir')
    await store.addExternalToolDirectory(link)
    const snapshot = await store.listToolSnapshot(), opened = snapshot.tools.find(item => item.source === 'external')!
    const expected = { ...opened, rootPath: snapshot.roots.find(item => item.id === opened.rootId)!.resolvedPath! }
    const retarget = async () => { await unlink(link); await symlink(second, link, process.platform === 'win32' ? 'junction' : 'dir') }
    if (sameTarget) await retarget()
    trashItem.mockImplementation(async path => {
      if (!sameTarget) await retarget()
      await rename(path, join(root, 'trashed'))
    })
    if (sameTarget) {
      await expect(store.deleteToolPackage(opened.id, expected)).rejects.toThrow('changed before deletion')
      expect(trashItem).not.toHaveBeenCalled()
      expect((await lstat(join(first, 'guide'))).isSymbolicLink()).toBe(true)
      expect(JSON.parse(await readFile(join(shared, 'TOOL.json'), 'utf8')).name).toBe('guide')
    } else {
      await store.deleteToolPackage(opened.id, expected)
      expect(trashItem).toHaveBeenCalledOnce()
      expect(dirname(dirname(trashItem.mock.calls[0][0]))).toBe(await realpath(first))
      expect(basename(trashItem.mock.calls[0][0])).toBe('guide')
      await expect(lstat(join(first, 'guide'))).rejects.toMatchObject({ code: 'ENOENT' })
    }
    expect(await lstat(join(second, 'guide'))).toBeDefined()
  })
  it.each(['create', 'import'] as const)('refuses to publish a tool when its source link changes during %s preparation', async operation => {
    const original = join(root, 'original'), replacement = join(root, 'replacement'), link = join(root, 'linked-source')
    await mkdir(original); await mkdir(replacement)
    await symlink(original, link, process.platform === 'win32' ? 'junction' : 'dir')
    await store.addExternalToolDirectory(link)
    const source = (await store.listToolSnapshot()).roots.find(item => item.source === 'external')!
    const configPath = join(root, 'config/tools.json'), before = await readFile(configPath, 'utf8')
    const imported = join(root, 'import-source')
    await packageAt(imported, 'new_tool')
    let retargeted = false
    vi.doMock('node:fs/promises', async importOriginal => {
      const fs = await importOriginal<typeof import('node:fs/promises')>()
      return { ...fs, mkdir: async (...args: Parameters<typeof fs.mkdir>) => {
        const path = String(args[0])
        if (!retargeted && path.includes('.anas-publish-')) {
          retargeted = true
          await fs.unlink(link)
          await fs.symlink(replacement, link, process.platform === 'win32' ? 'junction' : 'dir')
        }
        return fs.mkdir(...args)
      } }
    })
    vi.resetModules()
    store = await import('./toolsStore')
    const write = () => operation === 'create'
      ? store.saveToolPackage({ ...customToolDefaults, rootId: source.id, name: 'new_tool', description: 'Original source.', inputSchema: { type: 'object' }, expected: { rootPath: source.resolvedPath! } })
      : store.importToolDirectories([imported], source.id, source.resolvedPath!)
    await expect(write()).rejects.toThrow('directory changed')
    expect(retargeted).toBe(true)
    expect(await readdir(original)).toEqual([])
    expect(await readdir(replacement)).toEqual([])
    expect(await readFile(configPath, 'utf8')).toBe(before)
    const current = (await store.listToolSnapshot()).roots.find(item => item.id === source.id)!
    if (operation === 'create') await store.saveToolPackage({ ...customToolDefaults, rootId: source.id, name: 'new_tool', description: 'Reopened source.', inputSchema: { type: 'object' }, expected: { rootPath: current.resolvedPath! } })
    else await store.importToolDirectories([imported], source.id, current.resolvedPath!)
    expect(await readdir(replacement)).toEqual(['new_tool'])
  })
  it.each([false, true])('preserves external file changes immediately before the form write and restores the package path (rename: %s)', async renamed => {
    await packageAt(join(root, 'tools/original'), 'original')
    const opened = (await store.listToolSnapshot()).tools.find(tool => tool.source === 'user' && tool.name === 'original')!
    const files = await import('./packageFiles'), save = files.savePackageFile
    let injected = false
    const write = vi.spyOn(files, 'savePackageFile').mockImplementation(async (directory, path, update) => {
      if (!injected) {
        injected = true
        await writeFile(join(directory, 'TOOL.json'), JSON.stringify(serializeToolManifest({ ...opened.definition!, description: 'External edit during preparation.' })))
        await writeFile(join(directory, 'added.txt'), 'External resource must remain.')
      }
      return save(directory, path, update)
    })
    try {
      await expect(store.saveToolPackage({ ...opened.definition!, originalId: opened.id,
        expected: { rootPath: join(root, 'tools'), definition: opened.definition }, name: renamed ? 'renamed' : 'original', description: 'Old form draft.' })).rejects.toThrow('changed outside the editor')
      expect((await readdir(join(root, 'tools'))).sort()).toEqual(['original'])
      expect(JSON.parse(await readFile(join(opened.directory, 'TOOL.json'), 'utf8')).description).toBe('External edit during preparation.')
      expect(await readFile(join(opened.directory, 'added.txt'), 'utf8')).toBe('External resource must remain.')
    } finally { write.mockRestore() }
  })
  it.each([false, true])('saves a form rename through a manifest link without redirecting its physical target (external: %s)', async external => {
    const directory = join(root, 'tools/original')
    await packageAt(directory, 'original')
    const target = external ? join(root, 'external-manifest.json') : join(directory, 'manifest.json')
    await rename(join(directory, 'TOOL.json'), target)
    await symlink(external ? target : 'manifest.json', join(directory, 'TOOL.json'), 'file')
    const opened = (await store.listToolSnapshot()).tools.find(tool => tool.source === 'user' && tool.name === 'original')!
    await store.saveToolPackage({ ...opened.definition!, originalId: opened.id, expected: { rootPath: join(root, 'tools'), definition: opened.definition }, name: 'renamed' })
    const manifest = join(root, 'tools/renamed/TOOL.json')
    expect((await lstat(manifest)).isSymbolicLink()).toBe(true)
    expect(JSON.parse(await readFile(manifest, 'utf8')).name).toBe('renamed')
    expect(await realpath(manifest)).toBe(await realpath(external ? target : join(root, 'tools/renamed/manifest.json')))
  })
  it('binds new tools to the physical source shown before a source link changes', async () => {
    const original = join(root, 'original'), replacement = join(root, 'replacement'), link = join(root, 'linked-source')
    await mkdir(original); await mkdir(replacement)
    await symlink(original, link, process.platform === 'win32' ? 'junction' : 'dir')
    await store.addExternalToolDirectory(link)
    const source = (await store.listToolSnapshot()).roots.find(item => item.source === 'external')!
    expect(source.resolvedPath).toBe(await realpath(original))
    await unlink(link)
    await symlink(replacement, link, process.platform === 'win32' ? 'junction' : 'dir')
    const draft = { ...customToolDefaults, rootId: source.id, name: 'new_tool', description: 'Opening source.', inputSchema: { type: 'object' } }
    const imported = join(root, 'import-source')
    await packageAt(imported, 'imported_tool')
    await expect(store.importToolDirectories([imported], source.id, source.resolvedPath!)).rejects.toThrow('changed before import')
    await expect(store.saveToolPackage({ ...draft, expected: { rootPath: source.resolvedPath! } })).rejects.toThrow('changed since editing began')
    expect(await readdir(original)).toEqual([]); expect(await readdir(replacement)).toEqual([])
    const current = (await store.listToolSnapshot()).roots.find(item => item.id === source.id)!
    await store.saveToolPackage({ ...draft, expected: { rootPath: current.resolvedPath! } })
    expect(await readdir(replacement)).toEqual(['new_tool'])
    expect(await store.importToolDirectories([imported], source.id, current.resolvedPath!)).toMatchObject({ names: ['imported_tool'] })
  })
  it('rejects an old form when a package link points at a different physical directory', async () => {
    await store.initializeToolsStore()
    const original = join(root, 'original'), replacement = join(root, 'replacement'), link = join(root, 'tools/linked')
    await packageAt(original); await packageAt(replacement)
    await symlink(original, link, process.platform === 'win32' ? 'junction' : 'dir')
    const opened = (await store.listToolSnapshot()).tools[0]
    const bytes = await readFile(join(replacement, 'TOOL.json'), 'utf8')
    await unlink(link)
    await symlink(replacement, link, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(store.deleteToolPackage(opened.id, { ...opened, rootPath: join(root, 'tools') })).rejects.toThrow('changed before deletion')
    expect(trashItem).not.toHaveBeenCalled()
    await expect(store.createToolFile(opened.id, 'scripts/new.py', opened.definition!.directory!)).rejects.toThrow('changed before file creation')
    await expect(readFile(join(replacement, 'scripts/new.py'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(store.saveToolPackage({ ...opened.definition!, originalId: opened.id,
      expected: { rootPath: join(root, 'tools'), definition: opened.definition }, description: 'Must stay in the original package.' })).rejects.toThrow('changed since editing began')
    expect(await readFile(join(replacement, 'TOOL.json'), 'utf8')).toBe(bytes)
  })
  it.each(['source', 'directory', 'definition'] as const)('rejects an old editor after its %s changes and preserves both packages', async change => {
    const sourceA = join(root, 'source-a'), sourceB = join(root, 'source-b')
    await packageAt(join(sourceA, 'original'))
    await packageAt(join(sourceB, 'original'))
    await store.addExternalToolDirectory(sourceA)
    const catalog = await store.listToolSnapshot(), opened = catalog.tools[0]
    const source = catalog.roots.find(item => item.id === opened.rootId)!
    const expected = { rootPath: source.path, definition: structuredClone(opened.definition!) }
    const settingsPath = join(root, 'config/tools.json')
    if (change === 'source') {
      const settings = JSON.parse(await readFile(settingsPath, 'utf8'))
      settings.sources.find((source: { kind: string }) => source.kind === 'external').path = sourceB
      await writeFile(settingsPath, JSON.stringify(settings))
    } else if (change === 'directory') await rename(opened.directory, join(sourceA, 'replacement'))
    else {
      const path = join(opened.directory, 'TOOL.json')
      const manifest = JSON.parse(await readFile(path, 'utf8'))
      await writeFile(path, JSON.stringify({ ...manifest, description: 'Changed while the form was open.' }))
    }
    const current = (await store.listToolSnapshot()).tools.find(item => change === 'directory' ? item.directory === join(sourceA, 'replacement') : item.id === opened.id)!
    const bytes = await readFile(join(current.directory, 'TOOL.json'), 'utf8')
    await expect(store.deleteToolPackage(opened.id, { ...opened, rootPath: sourceA })).rejects.toThrow(change === 'directory' ? 'deleted here' : 'changed before deletion')
    expect(trashItem).not.toHaveBeenCalled()
    if (change !== 'definition') {
      await expect(store.createToolFile(opened.id, 'scripts/new.py', opened.definition!.directory!)).rejects.toThrow(change === 'directory' ? 'not found' : 'changed before file creation')
      await expect(readFile(join(current.directory, 'scripts/new.py'))).rejects.toMatchObject({ code: 'ENOENT' })
    }
    await expect(store.saveToolPackage({ ...opened.definition!, originalId: opened.id, rootId: opened.rootId,
      expected, description: 'Old form must not overwrite current data.' })).rejects.toThrow(change === 'directory' ? 'valid tools' : 'changed since editing began')
    expect(await readFile(join(current.directory, 'TOOL.json'), 'utf8')).toBe(bytes)
    expect(await readdir(sourceB)).toEqual(['original'])
    // Reopening the current package establishes a new baseline and remains editable.
    const fresh = await store.listToolSnapshot()
    await store.saveToolPackage({ ...current.definition!, originalId: current.id, rootId: current.rootId,
      expected: { rootPath: fresh.roots.find(item => item.id === current.rootId)!.path, definition: current.definition! }, description: 'Saved after reopening.' })
    const saved = JSON.parse(await readFile(join(current.directory, 'TOOL.json'), 'utf8'))
    expect(saved.description).toBe('Saved after reopening.')
    expect(saved).not.toHaveProperty('expected')
    expect(saved).not.toHaveProperty('rootId')
  })
  it('checks the selected source for creation and never saves the optimistic baseline into the manifest', async () => {
    const sourceA = join(root, 'source-a'), sourceB = join(root, 'source-b')
    await mkdir(sourceA); await mkdir(sourceB)
    await store.addExternalToolDirectory(sourceA)
    const source = (await store.listToolSnapshot()).roots.find(item => item.source === 'external')!
    const path = join(root, 'config/tools.json'), settings = JSON.parse(await readFile(path, 'utf8'))
    settings.sources.find((source: { kind: string }) => source.kind === 'external').path = sourceB
    await writeFile(path, JSON.stringify(settings))
    const draft = { ...customToolDefaults, name: 'created_tool', description: 'Create only in the selected directory.', inputSchema: { type: 'object' }, rootId: source.id }
    const imported = join(root, 'import-source')
    await packageAt(imported, 'imported_tool')
    await expect(store.importToolDirectories([imported], source.id, source.path)).rejects.toThrow('changed before import')
    await expect(store.saveToolPackage({ ...draft, expected: { rootPath: source.path } })).rejects.toThrow('changed since editing began')
    expect(await readdir(sourceA)).toEqual([])
    expect(await readdir(sourceB)).toEqual([])
    await store.saveToolPackage({ ...draft, expected: { rootPath: sourceB } })
    expect(JSON.parse(await readFile(join(sourceB, 'created_tool/TOOL.json'), 'utf8'))).not.toHaveProperty('expected')
  })
  it('rejects edits without the opening definition even when the public ID is still valid', async () => {
    await packageAt(join(root, 'tools/original'))
    const opened = (await store.listToolSnapshot()).tools[0]
    const before = await readFile(join(opened.directory, 'TOOL.json'), 'utf8')
    await expect(store.saveToolPackage({ ...opened.definition!, originalId: opened.id,
      expected: { rootPath: join(root, 'tools') }, description: 'Missing definition.' })).rejects.toThrow('changed since editing began')
    expect(await readFile(join(opened.directory, 'TOOL.json'), 'utf8')).toBe(before)
  })
  it('requires a selected editable root for creation instead of falling back to user', async () => {
    const draft = { ...customToolDefaults, id: 'new_tool', name: 'new_tool', description: 'New tool.', inputSchema: { type: 'object' } }
    for (const rootId of [undefined, 'system', 'all', 'removed']) {
      await expect(saveToolPackage({ ...draft, rootId })).rejects.toThrow('Only user and added')
    }
    expect(await readdir(join(root, 'tools'))).toEqual([])
  })
  it('saves definitions separately, preserves selections on rename, persists ordering and moves only owned packages to trash', async () => {
    const draft = { rootId: await toolRoot('user'), ...customToolDefaults, name: 'first_tool', description: 'First.', inputSchema: { type: 'object' } }
    await saveToolPackage(draft)
    await saveToolPackage({ ...draft, name: 'second_tool' })
    const first = (await store.listToolSnapshot()).tools[0]
    await mkdir(join(first.directory, 'scripts'))
    await writeFile(join(first.directory, 'scripts/run.py'), 'print("hello")')
    await saveToolPackage({ originalId: first.definition!.id, ...first.definition!, name: 'renamed', interactive: true })
    const renamed = (await store.listToolSnapshot()).tools.find(item => item.source === 'user' && item.name === 'renamed')!
    expect(renamed.id).toBe(await toolId('user', 'renamed'))
    expect(renamed.directory).toBe(join(root, 'tools/renamed'))
    expect(renamed.definition?.directory).toBe(await realpath(renamed.directory))
    await expect(readFile(join(first.directory, 'TOOL.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(renamed.directory, 'scripts/run.py'), 'utf8')).toBe('print("hello")')
    expect(renamed.definition?.interactive).toBe(true)
    expect(JSON.parse(await readFile(join(renamed.directory, 'TOOL.json'), 'utf8'))).not.toHaveProperty('directory')
    expect(renamed.id).toBe(first.id)
    expect(resolveToolSelection(selectedTools([first.id]), [renamed]).entries).toEqual([first.id])
    await store.moveToolPackage(renamed.id, 1)
    expect((await store.listToolSnapshot()).tools.map(tool => tool.name)).toEqual(['second_tool', 'renamed'])
    const config = JSON.parse(await readFile(join(root, 'config/tools.json'), 'utf8'))
    expect(config).not.toHaveProperty('tools')
    await deleteToolPackage(renamed.id)
    expect(dirname(dirname(trashItem.mock.calls[0][0]))).toBe(dirname(renamed.directory))
    expect(basename(trashItem.mock.calls[0][0])).toBe('renamed')
    expect((await store.listToolSnapshot()).tools.map(tool => tool.name)).toEqual(['second_tool'])
  })
  it('refuses a colliding target directory without changing either package', async () => {
    const definition = await packageAt(join(root, 'tools/original'), 'original')
    await packageAt(join(root, 'tools/taken'), 'taken')
    const before = await readFile(join(root, 'tools/original/TOOL.json'), 'utf8')
    await expect(saveToolPackage({ originalId: await toolId('user', 'original'), ...definition, name: 'taken' })).rejects.toThrow('already exists')
    expect(await readFile(join(root, 'tools/original/TOOL.json'), 'utf8')).toBe(before)
    expect((await store.listToolSnapshot()).tools.map(tool => tool.name)).toEqual(['original', 'taken'])
  })
  it('supports case-only name changes on the current filesystem', async () => {
    const definition = await packageAt(join(root, 'tools/lowercase'), 'lowercase')
    await saveToolPackage({ originalId: await toolId('user', 'lowercase'), ...definition, name: 'LowerCase' })
    expect((await readdir(join(root, 'tools'))).sort()).toEqual(['LowerCase'].sort())
    expect((await store.listToolSnapshot()).tools[0]).toMatchObject({ id: await toolId('user', 'LowerCase'), name: 'LowerCase' })
  })
  it('restores the original directory and manifest when the updated manifest cannot be saved', async () => {
    const definition = await packageAt(join(root, 'tools/original'), 'original')
    const originalDocument = await readFile(join(root, 'tools/original/TOOL.json'), 'utf8')
    const files = await import('./packageFiles')
    const write = vi.spyOn(files, 'savePackageFile').mockRejectedValue(new Error('Disk full'))
    try {
      await expect(saveToolPackage({ originalId: await toolId('user', 'original'), ...definition, name: 'renamed' })).rejects.toThrow('Disk full')
      expect((await readdir(join(root, 'tools'))).sort()).toEqual(['original'].sort())
      expect(await readFile(join(root, 'tools/original/TOOL.json'), 'utf8')).toBe(originalDocument)
    } finally { write.mockRestore() }
  })
  it('blocks directory changes during execution, then resolves the new location from a saved definition', async () => {
    await packageAt(join(root, 'tools/original'), 'original')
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
      await expect(saveToolPackage({ originalId: definition.id, ...definition, name: 'renamed' })).rejects.toThrow('in use')
      await expect(deleteToolPackage(definition.id)).rejects.toThrow('in use')
    } finally { release(); await call }
    await expect(store.withToolPackageDirectory(definition, async () => { throw new Error('Process failed') })).rejects.toThrow('Process failed')
    await saveToolPackage({ originalId: definition.id, ...definition, name: 'renamed' })
    await expect(store.withToolPackageDirectory(definition, async directory => directory)).resolves.toBe(await realpath(join(root, 'tools/renamed')))
    const renamed = (await store.listToolSnapshot()).tools[0]
    await store.withToolPackageDirectory(renamed.definition!, async directory => expect(directory).toBe(await realpath(join(root, 'tools/renamed'))))
    await deleteToolPackage(renamed.id)
    await expect(store.withToolPackageDirectory(definition, async () => undefined)).rejects.toThrow('unavailable')
  })
  it('keeps a captured tool callable after a description edit', async () => {
    await saveToolPackage({ rootId: await toolRoot('user'), ...customToolDefaults, name: 'original', description: 'Read package data.', inputSchema: { type: 'object' },
      command: `"${process.platform === 'win32' ? process.env.npm_node_execpath : process.execPath}" script.cjs {{args}}` })
    const original = (await store.listToolSnapshot()).tools[0]
    await writeFile(join(original.directory, 'script.cjs'), 'process.stdout.write(require("node:fs").readFileSync("data.txt"))')
    await writeFile(join(original.directory, 'data.txt'), 'package resource')
    const { customToolDefinitions } = await import('./agent/customToolRuntime')
    const [tool] = customToolDefinitions([original.definition!], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, backgroundTools: false })
    await saveToolPackage({ originalId: original.definition!.id, ...original.definition!, description: 'Updated description' })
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
      await expect(saveToolPackage({ rootId: await toolRoot('user'), ...customToolDefaults, name: 'new_tool', description: 'New.', inputSchema: { type: 'object' } })).rejects.toThrow('Disk full')
      expect((await store.listToolSnapshot()).tools).toEqual([])
    } finally { write.mockRestore() }
  })
  it('keeps the catalog available when creating a package would exceed the source entry budget', async () => {
    await store.listToolSnapshot()
    await Promise.all(Array.from({ length: 2047 }, (_, index) => writeFile(join(root, 'tools', `.entry-${index}`), '')))
    await saveToolPackage({ rootId: await toolRoot('user'), ...customToolDefaults, name: 'last_tool', description: 'Last available entry.', inputSchema: { type: 'object' } })
    const before = await readFile(join(root, 'config/tools.json'), 'utf8')
    await expect(saveToolPackage({ rootId: await toolRoot('user'), ...customToolDefaults, name: 'overflow', description: 'One too many.', inputSchema: { type: 'object' } })).rejects.toThrow('2048')
    expect(await readdir(join(root, 'tools'))).toHaveLength(2048)
    expect(await readFile(join(root, 'config/tools.json'), 'utf8')).toBe(before)
    const snapshot = await store.listToolSnapshot()
    expect(snapshot.roots[0].error).toBeUndefined()
    expect(snapshot.tools.map(tool => tool.name)).toEqual(['last_tool'])
    await saveToolPackage({ originalId: snapshot.tools[0].definition!.id, ...snapshot.tools[0].definition!, description: 'Still editable.' })
    expect((await store.listToolSnapshot()).tools[0].description).toBe('Still editable.')
    await deleteToolPackage(snapshot.tools[0].id)
    expect((await store.listToolSnapshot()).tools).toEqual([])
  })
  it('selects and persists more than 128 independently discovered tool packages', async () => {
    await Promise.all(Array.from({ length: 129 }, (_, index) => packageAt(join(root, 'tools', `tool_${index}`), `tool_${index}`)))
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
    expect(snapshot.tools[0].definition).toMatchObject({ id: await toolId('user', 'read_complete'), name: 'read_complete' })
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
      await saveToolPackage({ rootId: await toolRoot('user'), ...customToolDefaults, name: 'working_tool', description: 'Still usable.', inputSchema: { type: 'object' } })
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
    expect((await store.listToolSnapshot({ toolDirectories: [directoryReference(workspace)] })).tools.some(tool => tool.definition)).toBe(false)
    const catalog = await store.listToolSnapshot({ toolDirectories: [directoryReference(first), directoryReference(first), directoryReference(second)] })
    expect(catalog.roots[0].name).toBe('workspace')
    expect(catalog.roots.filter(source => source.source === 'project').map(source => source.path)).toEqual([first, second])
    expect(catalog.tools).toHaveLength(2)
    expect(resolveToolSelection(defaultCapabilities.customTools, catalog.tools).entries).toEqual([catalog.tools[0].id])
    const reordered = await store.listToolSnapshot({ toolDirectories: catalog.roots.filter(item => item.source === 'project').map(item => ({ ...item, id: item.id.split(':')[1] })).reverse() })
    expect(reordered.tools.map(tool => tool.id)).toEqual(catalog.tools.map(tool => tool.id).reverse())
    expect((await store.listToolSnapshot({ toolDirectories: [] })).tools).toEqual([])
    expect(await readFile(join(first, 'read/TOOL.json'), 'utf8')).toContain('read_complete')
    await expect(store.withToolPackageDirectory(catalog.tools[0].definition!, async directory => directory)).resolves.toBe(await realpath(join(first, 'read')))
    await expect(store.listToolSnapshot({ toolDirectories: [directoryReference('relative')] })).rejects.toThrow('absolute')
  })

  it('resolves enabled same-name tools in project directory then user priority order', async () => {
    const folders = [join(root, 'p1'), join(root, 'p2')]
    for (const folder of folders) await packageAt(join(folder, 'read'))
    await packageAt(join(root, 'tools/read'))
    const snapshot = await store.listToolSnapshot({ toolDirectories: folders.map(directoryReference) })
    expect(snapshot.tools.map(tool => tool.source)).toEqual(['project', 'project', 'user'])
    expect(resolveToolSelection(defaultCapabilities.customTools, snapshot.tools).entries).toEqual([snapshot.tools[0].id])
    expect(resolveToolSelection(selectedTools(snapshot.tools.map(tool => tool.id)), snapshot.tools).entries).toEqual([snapshot.tools[0].id])
    const select = { project: false, entries: snapshot.tools.slice(1).map(tool => tool.id) }
    expect(resolveToolSelection(select, snapshot.tools).entries).toEqual([snapshot.tools[1].id])
    expect(resolveToolSelection({ ...select, entries: snapshot.tools.slice(2).map(tool => tool.id) }, snapshot.tools).entries).toEqual([await toolId('user', 'read_complete')])
    const global = await store.listToolSnapshot()
    expect(resolveToolSelection(defaultCapabilities.customTools, global.tools).entries).toEqual([await toolId('user', 'read_complete')])
    expect(resolveToolSelection({ ...select, entries: [await toolId('user', 'read_complete')] }, global.tools).entries).toEqual([await toolId('user', 'read_complete')])
    const second = snapshot.roots.find(item => item.path === folders[1])!
    const other = await store.listToolSnapshot({ toolDirectories: [{ ...second, id: second.id.split(':')[1] }] })
    expect(other.tools.filter(tool => tool.source === 'project').map(tool => tool.id)).toEqual([snapshot.tools[1].id])
  })
  it('isolates broken packages, missing sources, duplicate names and symlinks', async () => {
    await packageAt(join(root, 'tools/valid'))
    await packageAt(join(root, 'tools/broken'))
    await writeFile(join(root, 'tools/broken/TOOL.json'), '{')
    await symlink(join(root, 'missing'), join(root, 'tools/link'), 'dir')
    let snapshot = await store.listToolSnapshot({ toolDirectories: [directoryReference(join(root, 'missing-project'))] })
    expect(snapshot.roots[0].error).toMatchObject({ code: 'path_not_found', path: join(root, 'missing-project') })
    expect(snapshot.tools.filter(tool => tool.error)).toHaveLength(2)
    expect(snapshot.tools.find(tool => tool.name === 'broken')?.error).toMatchObject({ code: 'invalid_json', path: join(root, 'tools/broken/TOOL.json') })
    expect(snapshot.tools.find(tool => tool.name === 'link')?.error).toMatchObject({ code: 'manifest_not_found', path: join(root, 'tools/link/TOOL.json') })
    expect(resolveToolSelection(selectedTools(snapshot.tools.map(tool => tool.id)), snapshot.tools).entries).toEqual([await toolId('user', 'read_complete')])
    await packageAt(join(root, 'tools/duplicate'))
    snapshot = await store.listToolSnapshot()
    expect(snapshot.tools.filter(tool => tool.definition)).toHaveLength(0)
    expect(snapshot.tools.find(tool => tool.name === 'read_complete')?.error?.code).toBe('duplicate_name')
    expect(new Set(snapshot.tools.map(tool => tool.id)).size).toBe(snapshot.tools.length)
    await deleteToolPackage(await toolId('user', 'link'))
    expect(dirname(dirname(trashItem.mock.calls[0][0]))).toBe(join(root, 'tools'))
    expect(basename(trashItem.mock.calls[0][0])).toBe('link')
  })
  it('uses managed roots and refuses project edits through global settings', async () => {
    const project = join(root, 'project')
    const directory = join(project, 'read')
    await packageAt(directory)
    await packageAt(join(root, 'unconfigured/read'))
    const snapshot = await store.listToolSnapshot({ toolDirectories: [directoryReference(project)] })
    expect(snapshot.roots.map(source => source.path)).toEqual([project, join(root, 'tools'), join(root, 'bundled-data/tools')])
    expect(snapshot.tools).toHaveLength(1)
    await expect(deleteToolPackage(snapshot.tools[0].id)).rejects.toThrow('Only user')
    await expect(saveToolPackage(snapshot.tools[0].definition!)).rejects.toThrow('Only')
    expect(await readFile(join(directory, 'TOOL.json'), 'utf8')).toContain('read_complete')
  })
  it('uses saved ordering for selected user tools', async () => {
    await packageAt(join(root, 'tools/first'), 'first')
    await packageAt(join(root, 'tools/second'), 'second')
    expect(resolveToolSelection(selectedTools([await toolId('user', 'first'), await toolId('user', 'second')]), (await store.listToolSnapshot()).tools).entries).toEqual([await toolId('user', 'first'), await toolId('user', 'second')])
    await store.moveToolPackage(await toolId('user', 'second'), -1)
    expect(resolveToolSelection(selectedTools([await toolId('user', 'first'), await toolId('user', 'second')]), (await store.listToolSnapshot()).tools).entries).toEqual([await toolId('user', 'second'), await toolId('user', 'first')])
  })
  it('rejects a saved manifest that would exceed the read limit without replacing the working tool', async () => {
    const definition = await packageAt(join(root, 'tools/read'))
    await expect(saveToolPackage({ originalId: await toolId('user', 'read_complete'), ...definition, inputSchema: {
      type: 'object', description: '读'.repeat(50000)
    } })).rejects.toThrow('128 KiB')
    expect((await store.listToolSnapshot()).tools[0].definition?.inputSchema).toEqual(definition.inputSchema)
  })
  it('uses subagent project opt-in and applies the root identity ceiling after selection', async () => {
    const folder = join(root, 'project')
    await packageAt(join(folder, 'read'))
    const catalog = await store.listToolSnapshot({ toolDirectories: [directoryReference(folder)] })
    const policy = { project: false as const, entries: [] }
    expect(resolveToolSelection(policy, catalog.tools, true).entries).toEqual([])
    const own = resolveToolSelection({ ...policy, project: true }, catalog.tools, true)
    expect(own.entries).toEqual([catalog.tools[0].id])
  })
})

describe('tool source settings', () => {
  it('rejects invalid current settings without rewriting them', async () => {
    await mkdir(join(root, 'config'), { recursive: true })
    await store.listToolSnapshot()
    const path = join(root, 'config/tools.json')
    const raw = '{"version":1,"order":"invalid","sources":[]}'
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
    const snapshot = await store.listToolSnapshot({ toolDirectories: [directoryReference(project)] })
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
    await store.updateExternalToolDirectory(tools[0].rootId, { id: tools[0].rootId, name: 'Renamed' })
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
    await importToolDirectories([join(external, 'read')], await toolRoot('user'))
    expect((await store.listToolSnapshot()).tools.map(t => t.source)).toEqual(['user', 'external'])
  })

  it('browses package files, follows resource links and rejects traversal or oversized previews', async () => {
    const directory = join(root, 'tools/read')
    await packageAt(directory)
    await writeFile(join(directory, 'README.md'), 'Tool documentation')
    const nodes = await store.listToolFiles(await toolId('user', 'read_complete'))
    expect(nodes.map(n => n.name)).toContain('TOOL.json')
    expect(await store.readToolFile(await toolId('user', 'read_complete'), 'README.md')).toMatchObject({ content: 'Tool documentation', kind: 'text' })
    await expect(store.readToolFile(await toolId('user', 'read_complete'), '../secret')).rejects.toThrow('invalid')
    await writeFile(join(directory, 'large.txt'), 'x'.repeat(1024 * 1024 + 1))
    await expect(store.readToolFile(await toolId('user', 'read_complete'), 'large.txt')).rejects.toThrow('exceeds')
    await symlink(join(directory, 'README.md'), join(directory, 'linked.md'))
    expect(await store.readToolFile(await toolId('user', 'read_complete'), 'linked.md')).toMatchObject({ content: 'Tool documentation', linkTarget: join(directory, 'README.md') })
  })
})

it('edits user scripts and directs name changes through the package editor', async () => {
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
  await expect(store.saveToolFile(user.id,'TOOL.json',{content:JSON.stringify({...JSON.parse(manifest.content!),name:'other'}),revision:manifest.revision!,resolvedPath:manifest.resolvedPath})).rejects.toThrow('Edit the tool name')
})

it.each(['invalid JSON', 'invalid name', 'duplicate name'])('repairs a global tool with %s without taking another package name', async damaged => {
  await store.initializeToolsStore()
  const directory = join(root, 'tools/editable')
  await packageAt(directory)
  const path = join(directory, 'TOOL.json'), original = JSON.parse(await readFile(path, 'utf8'))
  await packageAt(join(root, 'tools/other'), 'Taken')
  if (damaged === 'duplicate name') await packageAt(join(root, 'tools/duplicate'))
  else await writeFile(path, damaged === 'invalid JSON' ? '{broken' : JSON.stringify({ ...original, name: 'invalid name' }))
  const tool = (await store.listToolSnapshot()).tools.find(tool => tool.directory === directory)!
  expect(tool.definition).toBeUndefined()
  const preview = await store.readToolFile(tool.id, 'TOOL.json')
  await expect(store.saveToolFile(tool.id, 'TOOL.json', { content: JSON.stringify({ ...original, name: 'taken' }),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('already exists')
  expect(await readFile(path, 'utf8')).toBe(preview.content)
  await store.saveToolFile(tool.id, 'TOOL.json', { content: JSON.stringify({ ...original, name: 'repaired' }),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })
  expect((await store.listToolSnapshot()).tools.find(tool => tool.directory === directory)).toMatchObject({ name: 'repaired', definition: { name: 'repaired' } })
})

it.each(['manifest', 'directory'])('preserves global tool name validation through a %s link and isolates other sources', async linked => {
  await store.initializeToolsStore()
  const directory = join(root, 'tools/editable')
  await packageAt(directory)
  if (linked === 'manifest') {
    await rename(join(directory, 'TOOL.json'), join(directory, 'definition.json'))
    await symlink('definition.json', join(directory, 'TOOL.json'))
  } else {
    const target = join(root, 'linked-tool')
    await rename(directory, target)
    await symlink(target, directory, 'dir')
    await symlink('TOOL.json', join(target, 'definition.json'))
  }
  const external = join(root, 'other-source')
  await mkdir(external)
  await symlink(directory, join(external, 'same-manifest'), 'dir')
  await store.addExternalToolDirectory(external)
  const preview = await store.readToolFile(await toolId('user', 'read_complete'), 'definition.json')
  const original = JSON.parse(preview.content!)
  for (const path of ['TOOL.json', 'definition.json']) {
    await expect(store.saveToolFile(await toolId('user', 'read_complete'), path, { content: JSON.stringify({ ...original, name: 'renamed' }),
      revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('Edit the tool name')
  }
  await store.saveToolFile(await toolId('user', 'read_complete'), 'definition.json', { content: JSON.stringify({ ...original, description: 'Updated through a link.' }),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })
  expect(JSON.parse(await readFile(join(directory, 'TOOL.json'), 'utf8')).description).toBe('Updated through a link.')
})

it('rejects editing one manifest declared by multiple global packages', async () => {
  await store.initializeToolsStore()
  const directory = join(root, 'tools/editable')
  await packageAt(directory)
  await mkdir(join(root, 'tools/duplicate'))
  await symlink(join(directory, 'TOOL.json'), join(root, 'tools/duplicate/TOOL.json'))
  const tool = (await store.listToolSnapshot()).tools.find(tool => tool.directory === directory)!
  const preview = await store.readToolFile(tool.id, 'TOOL.json')
  await expect(store.saveToolFile(tool.id, 'TOOL.json', { content: JSON.stringify({ ...JSON.parse(preview.content!), name: 'repaired' }),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('multiple tool packages')
  expect(await readFile(preview.resolvedPath, 'utf8')).toBe(preview.content)
})

it.each(['user', 'external'])('creates a missing script within the selected %s package', async source => {
  const directory = join(root, source === 'user' ? 'tools/editable' : 'shared/editable')
  await packageAt(directory)
  if (source === 'external') await store.addExternalToolDirectory(join(root, 'shared'))
  const tool = (await store.listToolSnapshot()).tools.find(tool => tool.source === source)!
  expect(await store.toolFileExists(tool.id, 'scripts/run.py')).toBe(false)
  expect(await store.createToolFile(tool.id, 'scripts/run.py', tool.definition!.directory!)).toMatchObject({ editable: true, content: '', relativePath: 'scripts/run.py' })
  expect(await store.toolFileExists(tool.id, 'scripts/run.py')).toBe(true)
  await expect(store.createToolFile(tool.id, 'TOOL.json', tool.definition!.directory!)).rejects.toMatchObject({ code: 'EEXIST' })
  expect((await store.listToolSnapshot()).tools.find(item => item.id === tool.id)?.definition).toEqual(tool.definition)
})

describe('managing added tool directories', () => {
  async function addSource() {
    const path = join(root, 'shared')
    await mkdir(path)
    await store.addExternalToolDirectory(path)
    return (await store.listToolSnapshot()).roots.find(source => source.source === 'external')!
  }

  it('creates, renames and deletes in the selected source while preserving files and other sources', async () => {
    const source = await addSource()
    await saveToolPackage({ rootId: await toolRoot('user'), ...customToolDefaults, name: 'example', description: 'User.', inputSchema: { type: 'object' } })
    await saveToolPackage({ ...customToolDefaults, rootId: source.id, name: 'example', description: 'Shared.', inputSchema: { type: 'object' } })
    const tool = (await store.listToolSnapshot()).tools.find(tool => tool.rootId === source.id)!
    expect(tool.directory).toBe(join(source.path, 'example'))
    await writeFile(join(tool.directory, 'script.py'), '# keep this')
    const manifest = JSON.parse(await readFile(join(tool.directory, 'TOOL.json'), 'utf8'))
    expect(manifest).not.toHaveProperty('rootId')
    await saveToolPackage({ originalId: tool.definition!.id, ...tool.definition!, name: 'renamed' })
    const renamed = (await store.listToolSnapshot()).tools.find(item => item.id === tool.id)!
    expect(renamed.directory).toBe(join(source.path, 'renamed'))
    expect(JSON.parse(await readFile(join(renamed.directory, 'TOOL.json'), 'utf8'))).not.toHaveProperty('id')
    expect(renamed.id).toBe(tool.id)
    expect(resolveToolSelection(selectedTools([tool.id]), [renamed]).entries).toEqual([tool.id])
    expect(await readFile(join(renamed.directory, 'script.py'), 'utf8')).toBe('# keep this')
    await expect(saveToolPackage({ originalId: renamed.definition!.id, ...renamed.definition!, rootId: await toolRoot('user') })).rejects.toThrow('another source')
    await deleteToolPackage(renamed.id)
    expect(dirname(dirname(trashItem.mock.calls[0][0]))).toBe(dirname(renamed.directory))
    expect(basename(trashItem.mock.calls[0][0])).toBe('renamed')
    expect((await store.listToolSnapshot()).tools.map(tool => tool.rootId)).toEqual([await toolRoot('user')])
    expect(await readFile(join(root, 'trashed/script.py'), 'utf8')).toBe('# keep this')
  })

  it('imports independent copies, detects conflicts within the destination, and preserves other ordering', async () => {
    const source = await addSource()
    const original = join(root, 'incoming/example')
    await packageAt(original)
    await writeFile(join(original, 'script.py'), '# original')
    await importToolDirectories([original], await toolRoot('user'))
    const result = await importToolDirectories([original], source.id)
    expect(result.ids).toEqual([await toolId(source.id, 'read_complete')])
    expect(await readFile(join(source.path, 'read_complete/script.py'), 'utf8')).toBe('# original')
    await writeFile(join(source.path, 'read_complete/script.py'), '# edited')
    expect(await readFile(join(original, 'script.py'), 'utf8')).toBe('# original')
    const order = JSON.parse(await readFile(join(root, 'config/tools.json'), 'utf8')).order
    expect(order).toEqual([await toolId('user', 'read_complete'), await toolId(source.id, 'read_complete')])
    await expect(importToolDirectories([original], source.id)).rejects.toThrow()
    const duplicate = join(root, 'incoming/duplicate')
    await packageAt(duplicate)
    const error = await importToolDirectories([duplicate], source.id).catch(reason => reason)
    expect(store.toToolImportError(error).code).toBe('duplicate_name')
    expect(await readdir(source.path)).toEqual(['read_complete'])
  })

  it('rejects removed, missing and system destinations without falling back to user tools', async () => {
    const source = await addSource()
    const original = join(root, 'incoming/example')
    await packageAt(original)
    const draft = { rootId: await toolRoot('user'), ...customToolDefaults, id: 'example', name: 'example', description: 'Example.', inputSchema: { type: 'object' } }
    await store.removeExternalToolDirectory(source.id)
    for (const rootId of [source.id, 'missing', 'system']) {
      await expect(saveToolPackage({ ...draft, rootId })).rejects.toThrow()
      await expect(importToolDirectories([original], rootId)).rejects.toThrow()
    }
    await store.addExternalToolDirectory(source.path)
    const unavailable = (await store.listToolSnapshot()).roots.find(root => root.source === 'external')!
    await rm(source.path, { recursive: true })
    await expect(saveToolPackage({ ...draft, rootId: unavailable.id })).rejects.toThrow()
    await expect(importToolDirectories([original], unavailable.id)).rejects.toThrow()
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
      await expect(saveToolPackage({ originalId: tool.definition!.id, ...tool.definition!, name: 'renamed' })).rejects.toThrow('in use')
      await expect(deleteToolPackage(tool.id)).rejects.toThrow('in use')
    } finally { release(); await call }
    await saveToolPackage({ originalId: tool.definition!.id, ...tool.definition!, name: 'renamed' })
    await deleteToolPackage(tool.id)
    expect(dirname(dirname(trashItem.mock.calls[0][0]))).toBe(source.path)
    expect(basename(trashItem.mock.calls[0][0])).toBe('renamed')
  })

  it('rolls back an external import batch and ordering after a publication failure', async () => {
    const source = await addSource()
    await packageAt(join(source.path, 'existing'), 'existing')
    const first = join(root, 'incoming/first'), second = join(root, 'incoming/second')
    await packageAt(first, 'first')
    await packageAt(second, 'second')
    await store.listToolSnapshot()
    const before = await readFile(join(root, 'config/tools.json'), 'utf8')
    const blockedTarget = join(await realpath(source.path), 'second')
    vi.doMock('./renameExclusive', async importOriginal => {
      const fs = await importOriginal<typeof import('./renameExclusive')>()
      return { renameExclusive: (from: string, to: string) => {
        if (to === blockedTarget) throw new Error('Publication failed')
        return fs.renameExclusive(from, to)
      } }
    })
    vi.resetModules()
    store = await import('./toolsStore')
    await expect(importToolDirectories([first, second], source.id)).rejects.toThrow('Publication failed')
    expect(await readdir(source.path)).toEqual(['existing'])
    expect(await readFile(join(root, 'config/tools.json'), 'utf8')).toBe(before)
    expect(await readFile(join(second, 'TOOL.json'), 'utf8')).toContain('second')
  })
})
