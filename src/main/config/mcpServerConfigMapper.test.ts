import { describe, expect, it } from 'vitest'
import { mcpConfigKey, mcpConnectionUnchanged, mcpServerConfigDetail, normalizeMcpDefinition, normalizeMcpServer, rawMcpServerFromSave } from './mcpServerConfigMapper'

describe('MCP server configuration', () => {
  it('preserves the shared catalog when saving only another platform and invalidates changed local connections', () => {
    const other = process.platform === 'win32' ? 'darwin' : 'win32'
    const definition = { id: 'portable', type: 'stdio', command: { $platform: { default: 'node', [other]: 'foreign-node' } } }
    const tools = [{ name: 'mcp__portable__read', description: 'Read', input_schema: {} }]
    const raw = { ...definition, tool_catalog: { connection_key: mcpConfigKey(normalizeMcpDefinition(definition, 0)), tools } }
    const saved = rawMcpServerFromSave({ ...mcpServerConfigDetail(raw, 0), command: { $platform: { default: 'node', [other]: 'changed-foreign-node' } } }, raw)
    expect(normalizeMcpServer(saved, 0).toolCatalog?.tools).toEqual(tools)
    expect(saved).toHaveProperty('tool_catalog.connection_key', mcpConfigKey(normalizeMcpDefinition(saved, 0)))
    const changed = rawMcpServerFromSave({ ...mcpServerConfigDetail(saved, 0), command: 'changed-local-node' }, saved)
    expect(normalizeMcpServer(changed, 0).toolCatalog).toBeUndefined()
  })

  it('keeps one shared catalog across platform branches and binds runtime connections to their selected values', () => {
    const raw = { id: 'portable', type: 'stdio', command: { $platform: { darwin: './mac', win32: './windows.exe' } },
      args: { $platform: { darwin: ['--mac'], win32: ['--windows', 'a b', ''] } },
      env: { $platform: { darwin: { MAC: '1' }, win32: { WIN: '1' } } }, disabled_tools: ['disabled'] }
    const catalog = { connection_key: mcpConfigKey(normalizeMcpDefinition(raw, 0)), tools: [{ name: 'mcp__portable__read', description: 'Read', input_schema: {} }] }
    const mac = normalizeMcpServer({ ...raw, tool_catalog: catalog }, 0, { platform: 'darwin', arch: 'arm64' })
    const windows = normalizeMcpServer({ ...raw, tool_catalog: catalog }, 0, { platform: 'win32', arch: 'arm64' })
    expect(mac).toMatchObject({ command: './mac', args: ['--mac'], env: { MAC: '1' }, disabledTools: ['mcp__portable__disabled'] })
    expect(windows).toMatchObject({ command: './windows.exe', args: ['--windows', 'a b', ''], env: { WIN: '1' } })
    expect(mcpConfigKey(mac)).not.toBe(mcpConfigKey(windows))
    expect(mac.toolCatalog).toEqual({ ...catalog, connection_key: mcpConfigKey(mac) })
    expect(windows.toolCatalog).toEqual({ ...catalog, connection_key: mcpConfigKey(windows) })
    expect(raw.command.$platform).toEqual({ darwin: './mac', win32: './windows.exe' })
  })

  it('does not revive a stale definition catalog when its selected connection happens to match', () => {
    const raw = { id: 'portable', type: 'stdio', command: 'node' }
    const catalog = { connection_key: mcpConfigKey(normalizeMcpDefinition(raw, 0)), tools: [] }
    const changed = { ...raw, command: { $platform: { win32: 'node', darwin: './other' } }, tool_catalog: catalog }
    const runtime = normalizeMcpServer(changed, 0, { platform: 'win32', arch: 'x64' })
    expect(mcpConfigKey(runtime)).toBe(catalog.connection_key)
    expect(runtime.toolCatalog).toBeUndefined()
    const saved = rawMcpServerFromSave({ ...mcpServerConfigDetail(changed, 0), name: 'Renamed' }, changed)
    expect(normalizeMcpServer(saved, 0, { platform: 'win32', arch: 'x64' }).toolCatalog).toBeUndefined()
  })

  it.each(['darwin', 'win32'])('compares selected connections on %s without accepting unavailable targets', platform => {
    const before = normalizeMcpDefinition({ id: 'portable', command: { $platform: { [platform]: 'node' } } }, 0)
    const after = { ...before, command: { $platform: { [platform]: 'node', default: 'foreign-node' } } }
    for (const arch of ['arm64', 'x64']) {
      expect(mcpConnectionUnchanged(before, after, { platform, arch })).toBe(true)
      expect(mcpConnectionUnchanged(before, { ...after, command: 'changed' }, { platform, arch })).toBe(false)
      expect(mcpConnectionUnchanged(before, after, { platform: platform === 'darwin' ? 'win32' : 'darwin', arch })).toBe(false)
      expect(mcpConnectionUnchanged(before, before, { platform: 'unavailable', arch })).toBe(true)
    }
  })

  it('selects HTTP connection fields without resolving inapplicable stdio branches', () => {
    const server = normalizeMcpServer({ id: 'remote', type: 'http', command: { $platform: { darwin: 'unused' } },
      url: { $platform: { win32: 'https://win.example/mcp', darwin: 'https://mac.example/mcp' } },
      http_headers: { $platform: { win32: { Authorization: 'Windows key' }, darwin: { Authorization: 'Mac key' } } } }, 0, { platform: 'win32', arch: 'x64' })
    expect(server).toMatchObject({ url: 'https://win.example/mcp', httpHeaders: { authorization: 'Windows key' } })
    expect(server.command).toBeUndefined()
  })
  it('defaults headers without reading the retired API key and preserves complete values through saves', () => {
    const raw = { id: 'search', type: 'http', url: 'https://example.test/mcp', api_key: 'retired-secret' }
    const server = normalizeMcpServer(raw, 0)
    expect(server.httpHeaders).toEqual({})
    expect(server).not.toHaveProperty('apiKey')
    const saved = rawMcpServerFromSave({ ...server, httpHeaders: { Authorization: 'Basic token==', 'X-Api-Key': 'key=value' } }, raw)
    expect(saved.http_headers).toEqual({ authorization: 'Basic token==', 'x-api-key': 'key=value' })
    expect(normalizeMcpServer(saved, 0).httpHeaders).toEqual(saved.http_headers)
    expect(rawMcpServerFromSave({ ...server, httpHeaders: undefined }, saved).http_headers).toEqual(saved.http_headers)
    expect(rawMcpServerFromSave({ ...server, httpHeaders: {} }, saved).http_headers).toEqual({})
    expect(raw).not.toHaveProperty('http_headers')
  })

  it('binds catalog identity to header values independently of spelling case and order', () => {
    const raw = { id: 'search', type: 'http', http_headers: { Authorization: 'Basic token==', 'X-Tenant': 'alpha' } }
    const key = mcpConfigKey(normalizeMcpServer(raw, 0))
    expect(mcpConfigKey(normalizeMcpServer({ ...raw, http_headers: { 'x-tenant': 'alpha', authorization: 'Basic token==' } }, 0))).toBe(key)
    expect(mcpConfigKey(normalizeMcpServer({ ...raw, http_headers: { ...raw.http_headers, 'X-Tenant': 'beta' } }, 0))).not.toBe(key)
  })

  it('defaults deadlines independently without rewriting configuration or reading the retired timeout', () => {
    const raw = { id: 'search', timeout_ms: 12345 }
    expect(normalizeMcpServer(raw, 0)).toMatchObject({ startupTimeoutSec: 10, toolTimeoutSec: 60 })
    expect(raw).toEqual({ id: 'search', timeout_ms: 12345 })
    expect(normalizeMcpServer({ id: 'search', startup_timeout_sec: 0.25 }, 0))
      .toMatchObject({ startupTimeoutSec: 0.25, toolTimeoutSec: 60 })
    expect(normalizeMcpServer({ id: 'search', tool_timeout_sec: 120 }, 0))
      .toMatchObject({ startupTimeoutSec: 10, toolTimeoutSec: 120 })
  })

  it.each(['startup_timeout_sec', 'tool_timeout_sec'])('rejects invalid %s without silently using a default', field => {
    for (const value of [null, false, '', '60', 0, -1, 0.0001, NaN, Infinity, 2147483.648]) {
      expect(() => normalizeMcpServer({ id: 'search', [field]: value }, 0)).toThrow(field)
    }
    expect(() => normalizeMcpServer({ id: 'search', [field]: 2147483.647 }, 0)).not.toThrow()
  })

  it('binds the catalog to connection settings independently of display order and choices', () => {
    const server = normalizeMcpServer({ id: 'search', type: 'stdio', command: 'node', env: { A: 'a', B: 'b' } }, 0)
    const key = mcpConfigKey(server)
    expect(mcpConfigKey({ ...server, index: 2, name: 'Renamed', enabled: !server.enabled,
      toolCatalog: { connection_key: key, tools: [] }, disabledTools: ['lookup'], env: { B: 'b', A: 'a' } })).toBe(key)
    for (const change of [{ command: 'other' }, { id: 'new_id' }, { startupTimeoutSec: 20 }, { toolTimeoutSec: 120 }, { env: { A: 'changed' } }]) {
      expect(mcpConfigKey({ ...server, ...change })).not.toBe(key)
    }
  })

  it('defaults optional catalog fields and rejects malformed saved definitions and choices', () => {
    expect(normalizeMcpServer({ id: 'search' }, 0)).toMatchObject({ toolCatalog: undefined, disabledTools: [] })
    expect(normalizeMcpServer({ id: 'search', disabled_tools: [] }, 0).disabledTools).toEqual([])
    expect(normalizeMcpServer({ id: 'search', disabled_tools: ['lookup', 'lookup', 'read'] }, 0).disabledTools).toEqual(['mcp__search__lookup', 'mcp__search__read'])
    for (const disabled_tools of [null, {}, 'lookup', [false], ['']]) {
      expect(() => normalizeMcpServer({ id: 'search', disabled_tools }, 0)).toThrow('disabled tools')
    }
    const tool = { name: 'lookup', description: '', input_schema: { type: 'object' } }
    expect(() => normalizeMcpServer({ id: 'search', tool_catalog: { connection_key: 'a'.repeat(64), tools: [tool, tool] } }, 0)).toThrow('cached tool')
    expect(() => normalizeMcpServer({ id: 'search', tool_catalog: { connection_key: '', tools: [] } }, 0)).toThrow('catalog')
  })

  it('allows changing the server ID used as the tool-name namespace', () => {
    expect(rawMcpServerFromSave({
      name: 'Search',
      enabled: true,
      type: 'stdio',
      id: 'clear_search',
      command: 'node',
      args: [],
      env: {}
    }, {
      id: 'mcp_server_1',
      name: 'Search',
      enabled: false,
      type: 'stdio',
      command: 'node'
    })).toMatchObject({
      id: 'clear_search',
      name: 'Search'
    })
  })
})
