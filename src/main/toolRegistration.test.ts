import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { customToolDefaults, serializeToolManifest } from '@shared/customTools'

const trashItem = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ shell: { trashItem } }))
vi.mock('./runtimeLogger', () => ({ runtimeLog: vi.fn() }))
let root: string
let store: typeof import('./toolsStore')
const configPath = () => join(root, 'config/tools.json')

async function writeTool(directory: string, name: string) {
  await mkdir(directory, { recursive: true })
  const definition = serializeToolManifest({ ...customToolDefaults, id: name, name, description: 'Registered tool', inputSchema: { type: 'object' } })
  await writeFile(join(directory, 'TOOL.json'), JSON.stringify(definition))
}

beforeEach(async () => {
  vi.resetModules()
  root = await mkdtemp(join(tmpdir(), 'anas-tool-registration-'))
  vi.doMock('./config/dataDir', () => ({
    configDirName: 'config', customToolsConfigFileName: 'tools.json', getDataDir: () => root,
    getBundledDataDir: () => join(root, 'bundled'), getBundledExamplesDir: () => join(root, 'examples'),
    getConfigFile: (name: string) => join(root, 'config', name),
    getBundledConfigFile: (name: string) => resolve('data/config', name)
  }))
  trashItem.mockReset().mockImplementation(path => rename(path, join(root, 'trash')))
  store = await import('./toolsStore')
})

afterEach(async () => {
  vi.doUnmock('./config/dataDir')
  await rm(root, { recursive: true, force: true })
})

describe('tool host registration', () => {
  it('discovers file copies without writing identity into either package', async () => {
    const original = join(root, 'tools/reader'), copy = join(root, 'tools/reader-copy')
    await writeTool(original, 'reader')
    const before = await readFile(join(original, 'TOOL.json'), 'utf8')
    const first = (await store.listToolSnapshot()).tools[0]
    await cp(original, copy, { recursive: true })
    await writeTool(copy, 'reader_copy')
    const after = await store.listToolSnapshot()
    expect(after.tools.find(tool => tool.name === 'reader')?.id).toBe(first.id)
    expect(new Set(after.tools.map(tool => tool.id)).size).toBe(2)
    expect(after.tools.every(tool => /^[a-f0-9]{12}:[a-f0-9]{12}$/.test(tool.id))).toBe(true)
    expect(await readFile(join(original, 'TOOL.json'), 'utf8')).toBe(before)
    expect(JSON.parse(await readFile(join(copy, 'TOOL.json'), 'utf8'))).not.toHaveProperty('key')
    const config = JSON.parse(await readFile(configPath(), 'utf8'))
    expect(config.sources.find((source: { kind: string }) => source.kind === 'user').entries).toHaveLength(2)
    expect(config).not.toHaveProperty('external_directories')
  })

  it('keeps the same reference and disabled choice through an application rename', async () => {
    await writeTool(join(root, 'tools/reader'), 'reader')
    const snapshot = await store.listToolSnapshot(), tool = snapshot.tools[0]
    const source = snapshot.roots.find(source => source.id === tool.rootId)!
    await store.setToolEnabled(tool.id, false)
    await store.saveToolPackage({ ...tool.definition!, name: 'renamed', originalId: tool.id,
      expected: { rootPath: source.resolvedPath ?? source.path, definition: tool.definition } })
    expect((await store.listToolSnapshot()).tools).toContainEqual(expect.objectContaining({ id: tool.id, name: 'renamed', enabled: false }))
    expect(JSON.parse(await readFile(configPath(), 'utf8')).sources.find((source: { kind: string }) => source.kind === 'user').entries)
      .toEqual([{ key: tool.id.split(':')[1], relative_path: 'renamed' }])
  })

  it('serializes concurrent discoveries and preserves registrations while the source is absent', async () => {
    await writeTool(join(root, 'external/reader'), 'reader')
    await store.addExternalToolDirectory(join(root, 'external'))
    const [a, b] = await Promise.all([store.listToolSnapshot(), store.listToolSnapshot()])
    expect(a.tools[0].id).toBe(b.tools[0].id)
    const content = await readFile(configPath(), 'utf8')
    await rename(join(root, 'external'), join(root, 'offline'))
    expect((await store.listToolSnapshot()).tools).toEqual([])
    expect(await readFile(configPath(), 'utf8')).toBe(content)
    await rename(join(root, 'offline'), join(root, 'external'))
    expect((await store.listToolSnapshot()).tools[0].id).toBe(a.tools[0].id)
  })

  it('creates and deletes registrations together with user package operations', async () => {
    const snapshot = await store.listToolSnapshot(), source = snapshot.roots.find(source => source.source === 'user')!
    await store.saveToolPackage({ ...customToolDefaults, name: 'created', description: 'Created tool', inputSchema: { type: 'object' }, rootId: source.id,
      expected: { rootPath: source.resolvedPath ?? source.path } })
    const tool = (await store.listToolSnapshot()).tools[0]
    expect(tool.name).toBe('created')
    expect(tool.id).toMatch(/^[a-f0-9]{12}:[a-f0-9]{12}$/)
    await store.deleteToolPackage(tool.id, { ...tool, rootPath: source.resolvedPath ?? source.path })
    await writeTool(join(root, 'tools/created'), 'created')
    expect((await store.listToolSnapshot()).tools[0].id).not.toBe(tool.id)
  })
})
