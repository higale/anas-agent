import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

let root: string, file: string, store: typeof import('./mcpServerStore')
beforeEach(async () => {
  vi.resetModules()
  root = await mkdtemp(join(tmpdir(), 'anas-mcp-registration-'))
  file = join(root, 'config/mcps.json')
  await mkdir(join(root, 'config'))
  vi.doMock('./dataDir', () => ({ mcpServersConfigFileName: 'mcps.json', getDataDir: () => root,
    getConfigFile: (name: string) => join(root, 'config', name), getBundledConfigFile: (name: string) => resolve('data/config', name) }))
  store = await import('./mcpServerStore')
})
afterEach(async () => { vi.doUnmock('./dataDir'); await rm(root, { recursive: true, force: true }) })

it.each(['{invalid JSON', JSON.stringify({ version: 0, mcp_servers: [{ id: 'retired', enabled: true, command: 'old-server' }] })])(
  'creates the current MCP configuration without reading or changing the retired file (%s)', async retired => {
    const retiredFile = join(root, 'config/mcp_servers.json')
    await writeFile(retiredFile, retired)
    expect(await store.readMcpServerDocument()).toEqual({ version: 0, mcp_servers: [] })
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 0, mcp_servers: [] })
    await store.mcpServerWriter.run(async document => {
      document.mcp_servers.push({ id: 'current', enabled: true, command: 'current-server' })
      await store.mcpServerWriter.commit(document)
    })
    expect(JSON.parse(await readFile(file, 'utf8')).mcp_servers[0].id).toBe('current')
    expect(await readFile(retiredFile, 'utf8')).toBe(retired)
  })

it('persists one key before concurrent readers see a server and preserves it across call ID changes', async () => {
  await writeFile(file, JSON.stringify({ version: 0, mcp_servers: [{ id: 'reader', enabled: true, disabled_tools: ['query'] }] }))
  const [first, second] = await Promise.all([store.readMcpServerDocument(), store.readMcpServerDocument()])
  const key = first.mcp_servers[0].key
  expect(key).toMatch(/^[a-f0-9]{12}$/)
  expect(second.mcp_servers[0].key).toBe(key)
  expect(JSON.parse(await readFile(file, 'utf8')).mcp_servers[0].key).toBe(key)
  await store.mcpServerWriter.run(async document => { document.mcp_servers[0].id = 'renamed'; await store.mcpServerWriter.commit(document) })
  const { normalizeMcpServer } = await import('./mcpServerConfigMapper')
  expect(normalizeMcpServer((await store.readMcpServerDocument()).mcp_servers[0], 0)).toMatchObject({ key, id: 'renamed', disabledTools: ['mcp__renamed__query'] })
})

it('does not register or overwrite a malformed server', async () => {
  const original = JSON.stringify({ version: 0, mcp_servers: [{ id: 'bad id' }] })
  await writeFile(file, original)
  await expect(store.readMcpServerDocument()).rejects.toThrow('mcp_server.id')
  expect(await readFile(file, 'utf8')).toBe(original)
})

it('preserves an external update and rejects duplicate sibling keys', async () => {
  const document = { version: 0, mcp_servers: [{ key: '111111111111', id: 'reader' }] }
  await writeFile(file, JSON.stringify(document))
  const external = JSON.stringify({ ...document, mcp_servers: [{ ...document.mcp_servers[0], name: 'External' }] })
  await expect(store.mcpServerWriter.run(async value => {
    await writeFile(file, external)
    value.mcp_servers[0].name = 'Stale'
    await store.mcpServerWriter.commit(value)
  })).rejects.toThrow('changed')
  expect(await readFile(file, 'utf8')).toBe(external)
  await writeFile(file, JSON.stringify({ ...document, mcp_servers: [document.mcp_servers[0], { ...document.mcp_servers[0], id: 'other' }] }))
  await expect(store.readMcpServerDocument()).rejects.toThrow('Duplicate')
})
