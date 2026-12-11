import { normalizeMcpHttpHeaders } from './mcpHeaders'
import { parseMcpDisabledTools, parseMcpTools, type McpCatalogTool } from './mcpCatalog'
import { requireResourceKey } from './resourceTree'
import { mcpTimeoutSeconds } from './mcpTimeout'
import type { McpServerConfigDetail } from './types'
import { parsePackageEntries, type PackageIssueReporter } from './packageErrors'
import { parsePlatformValue, platformText, platformArguments, platformStringRecord, isPlatformValue } from './platformValue'

/** Packages carry connection settings and local tool names; only registration keys belong to the host. */
export interface ExpertMcpServer extends Omit<McpServerConfigDetail, 'index'> {
  startupTimeoutSec: number
  toolTimeoutSec: number
  disabledTools: string[]
  tools?: McpCatalogTool[]
}
export interface ExpertMcpSource { key: string; servers: Array<ExpertMcpServer & { resolutionError?: string }> }
export interface ExpertMcpRegistration { key: string; id: string }
export interface ExpertMcpDiscovery { expertKey: string; serverKey: string; tools?: McpCatalogTool[]; error?: string }

export function parseExpertMcps(content: string, report?: PackageIssueReporter): ExpertMcpServer[] {
  return parseExpertMcpDocument(content, report).entries.map(item => item.server)
}

/** Retain source positions so partial edits never target an invalid sibling with the same ID. */
export function parseExpertMcpDocument(content: string, report?: PackageIssueReporter) {
  const raw = JSON.parse(content)
  if (!raw || raw.version !== 0) throw new Error('Unsupported Expert MCP configuration.')
  const indexed = Array.isArray(raw.mcp_servers) ? raw.mcp_servers.map((server: unknown, index: number) => {
    const entry = server && typeof server === 'object' && !Array.isArray(server) ? { ...server, key: undefined } as Record<string, unknown> : server
    if (report && entry && typeof entry === 'object' && 'tools' in entry && entry.tools !== undefined) {
      entry.tools = parsePackageEntries(entry.tools, parseMcpTools, `mcps/mcps.json:mcp_servers[${index}].tools`, report)
    }
    return { id: entry && typeof entry === 'object' && 'id' in entry ? entry.id : undefined, index, value: entry }
  }) : raw.mcp_servers
  const entries = parsePackageEntries(indexed, value => {
    if (value === undefined) return []
    if (!Array.isArray(value)) throw new Error('Invalid Expert MCP services (maximum 100).')
    const servers = validateExpertMcpServers(value.map(item => item.value), true)
    return servers.map((server, index) => ({ server, index: value[index].index as number }))
  }, 'mcps/mcps.json:mcp_servers', report, 100)
  return { document: raw, entries }
}

export function expertMcpsDocument(servers: ExpertMcpServer[]) {
  return { version: 0, mcp_servers: serializeExpertMcpServers(servers) }
}

export function validateExpertMcpDiscoveries(value: unknown, stored = false): ExpertMcpDiscovery[] {
  if (!Array.isArray(value)) throw new Error('Invalid expert MCP discoveries.')
  const keys = new Set<string>()
  return value.map(raw => {
    if (!raw || typeof raw !== 'object') throw new Error('Invalid expert MCP discovery.')
    const expertKey = requireResourceKey(raw[stored ? 'expert_key' : 'expertKey']), serverKey = requireResourceKey(raw[stored ? 'server_key' : 'serverKey'])
    const key = `${expertKey}:${serverKey}`
    if (keys.has(key) || raw.error !== undefined && typeof raw.error !== 'string' || raw.tools === undefined && raw.error === undefined) throw new Error('Invalid expert MCP discovery.')
    keys.add(key)
    return { expertKey, serverKey, ...(raw.tools === undefined ? {} : { tools: parseMcpTools(raw.tools) }), ...(raw.error === undefined ? {} : { error: raw.error }) }
  })
}
export function serializeExpertMcpDiscoveries(value: ExpertMcpDiscovery[]) {
  return validateExpertMcpDiscoveries(value).map(({ expertKey, serverKey, ...item }) => ({ expert_key: expertKey, server_key: serverKey, ...item }))
}
export function mergeExpertMcpDiscoveries(previous: ExpertMcpDiscovery[], next: ExpertMcpDiscovery[]): ExpertMcpDiscovery[] {
  return [...new Map([...previous, ...next].map(item => [`${item.expertKey}:${item.serverKey}`, item])).values()]
}

export function expertMcpRegistrations(value: unknown): ExpertMcpRegistration[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 100) throw new Error('Invalid Expert MCP registrations.')
  const result = value.map(item => {
    if (!item || typeof item.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(item.id)) throw new Error('Invalid Expert MCP registration.')
    return { key: requireResourceKey(item.key), id: item.id }
  })
  if (new Set(result.map(item => item.id)).size !== result.length || new Set(result.map(item => item.key)).size !== result.length) throw new Error('Duplicate Expert MCP registration.')
  return result
}

export function validateExpertMcpServers(value: unknown, stored = false): ExpertMcpServer[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 100) throw new Error('Invalid Expert MCP services (maximum 100).')
  const servers = value.map((raw): ExpertMcpServer => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid Expert MCP service.')
    const text = (key: string, fallback = '') => {
      if (raw[key] === undefined) return fallback
      if (typeof raw[key] !== 'string' || raw[key].includes('\0')) throw new Error(`Invalid MCP ${key}.`)
      return raw[key].trim()
    }
    const id = text('id')
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id)) throw new Error('Invalid MCP server ID.')
    if (raw.type !== undefined && !['stdio', 'http', 'sse'].includes(raw.type)) throw new Error('Invalid MCP transport.')
    if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') throw new Error('Invalid MCP enabled setting.')
    const field = (key: string) => parsePlatformValue(raw[key] === undefined ? '' : raw[key], value => platformText(value).trim(), key)
    return { id, name: text('name', id), enabled: raw.enabled ?? false, type: raw.type ?? 'stdio',
      url: field('url'), command: field('command'),
      args: parsePlatformValue(raw.args === undefined ? [] : raw.args, platformArguments, 'args'), env: parsePlatformValue(raw.env === undefined ? {} : raw.env, platformStringRecord, 'env'),
      workingDir: field(stored ? 'working_dir' : 'workingDir'),
      httpHeaders: parsePlatformValue(raw[stored ? 'http_headers' : 'httpHeaders'], normalizeMcpHttpHeaders, 'http_headers'),
      startupTimeoutSec: mcpTimeoutSeconds(raw[stored ? 'startup_timeout_sec' : 'startupTimeoutSec'], 'startup_timeout_sec'),
      toolTimeoutSec: mcpTimeoutSeconds(raw[stored ? 'tool_timeout_sec' : 'toolTimeoutSec'], 'tool_timeout_sec'),
      disabledTools: parseMcpDisabledTools(raw[stored ? 'disabled_tools' : 'disabledTools']),
      ...(raw.key === undefined ? {} : { key: requireResourceKey(raw.key) }),
      ...(raw.tools === undefined ? {} : { tools: parseMcpTools(raw.tools) }) }
  })
  if (new Set(servers.map(server => server.id)).size !== servers.length
    || new Set(servers.flatMap(server => server.key ? [server.key] : [])).size !== servers.filter(server => server.key).length) throw new Error('Duplicate Expert MCP service.')
  return servers
}

export function serializeExpertMcpServers(value: ExpertMcpServer[], host = false) {
  return validateExpertMcpServers(value).map(server => ({
    id: server.id, name: server.name, enabled: server.enabled, type: server.type,
    command: server.command, args: server.args, working_dir: server.workingDir, env: server.env,
    url: server.url, http_headers: server.httpHeaders, startup_timeout_sec: server.startupTimeoutSec,
    tool_timeout_sec: server.toolTimeoutSec, disabled_tools: server.disabledTools,
    ...(host && server.key ? { key: server.key } : {}),
    ...(server.tools === undefined ? {} : { tools: server.tools })
  }))
}

export function validateExpertMcpSources(value: unknown, stored = false): ExpertMcpSource[] {
  if (!Array.isArray(value) || value.length > 100) throw new Error('Invalid Expert MCP sources.')
  const result = value.map(source => ({ key: requireResourceKey(source?.key), servers: validateExpertMcpServers(source?.servers, stored)
    .map((server, index) => {
      const resolutionError = source.servers[index][stored ? 'resolution_error' : 'resolutionError']
      if (resolutionError !== undefined && (typeof resolutionError !== 'string' || !resolutionError)) throw new Error('Invalid MCP resolution error.')
      if (!resolutionError && [server.command, server.args, server.workingDir, server.env, server.url, server.httpHeaders].some(isPlatformValue)) throw new Error('Run MCP settings must contain resolved platform values.')
      return { ...server, key: requireResourceKey(server.key), ...(resolutionError === undefined ? {} : { resolutionError }) }
    }) }))
  if (new Set(result.map(source => source.key)).size !== result.length) throw new Error('Duplicate Expert MCP sources.')
  return result
}
