import { describe, expect, it } from 'vitest'
import { mcpConfigKey, normalizeMcpServer, rawMcpServerFromSave } from './mcpServerConfigMapper'

describe('MCP server configuration', () => {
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
