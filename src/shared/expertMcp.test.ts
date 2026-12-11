import { expect, it } from 'vitest'
import { validateExpertMcpServers, serializeExpertMcpServers } from './expertMcp'
import { effectiveExpertConfiguration, emptyExpertCapabilities } from './expert'
import { parseRunConfiguration, serializeRunConfiguration } from './agentCapabilities'

it('defaults absent fields and rejects invalid explicit connection values', () => {
  expect(validateExpertMcpServers(undefined)).toEqual([])
  expect(validateExpertMcpServers([{ id: 'demo' }])[0]).toMatchObject({ enabled: false, disabledTools: [], httpHeaders: {}, startupTimeoutSec: 10, toolTimeoutSec: 60 })
  for (const value of [{ enabled: 0 }, { args: 'bad' }, { env: [] }, { toolTimeoutSec: 0 }, { httpHeaders: { Authorization: 3 } }, { type: 'invalid' }, { tools: null }, { tools: [{}] }, { tools: [{ name: 'same', description: '', input_schema: {} }, { name: 'same', description: '', input_schema: {} }] }]) {
    expect(() => validateExpertMcpServers([{ id: 'demo', ...value }])).toThrow()
  }
})

it('carries portable tool definitions and keeps registration keys out of a package', () => {
  const [server] = validateExpertMcpServers([{ id: 'demo', key: 'aaaaaaaaaaaa', httpHeaders: { Authorization: 'Bearer value' }, disabledTools: ['hidden'], startupTimeoutSec: 5 }])
  server.tools = [{ name: 'ping', description: 'Ping', input_schema: { type: 'object' }, annotations: { readOnlyHint: true } }]
  const [raw] = serializeExpertMcpServers([server])
  expect(raw).toMatchObject({ http_headers: { authorization: 'Bearer value' }, disabled_tools: ['hidden'], startup_timeout_sec: 5 })
  expect(raw.tools).toEqual(server.tools)
  expect(raw).not.toHaveProperty('key'); expect(raw).not.toHaveProperty('tool_catalog')
  expect(validateExpertMcpServers(serializeExpertMcpServers([server], true), true)).toEqual([server])
})

it('freezes MCP definitions and makes them available only for loaded experts', () => {
  const base = { capabilities: emptyExpertCapabilities(), codingMode: false, customTools: [] }
  const extra = { ...base, expertMcpSources: [{ key: 'aaaaaaaaaaaa', servers: validateExpertMcpServers([{ key: 'cccccccccccc', id: 'local', command: 'original', enabled: true }]) }] }
  const frozen = parseRunConfiguration(serializeRunConfiguration({ ...base, expert: [{ key: 'bbbbbbbbbbbb', id: 'reader', name: 'Reader', description: 'Read', configuration: extra }] }))
  extra.expertMcpSources[0].servers[0].command = 'edited'
  expect(effectiveExpertConfiguration(frozen, []).expertMcpSources).toBeUndefined()
  expect(effectiveExpertConfiguration(frozen, ['reader']).expertMcpSources?.[0].servers[0].command).toBe('original')
  expect(effectiveExpertConfiguration(frozen, ['reader', 'reader']).expertMcpSources).toHaveLength(1)
})
