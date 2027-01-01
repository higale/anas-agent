import stableStringify from 'fast-json-stable-stringify'
import { createHash } from 'node:crypto'
import { parseMcpToolCatalog, parseMcpDisabledTools, type McpToolCatalog } from '@shared/mcpCatalog'
import { normalizeMcpHttpHeaders } from '@shared/mcpHeaders'
import type { McpServerConfigDetail, McpServerConfigSave, McpServerType } from '@shared/types'
import { asRecord, type RawMcpServer } from './rawAppConfig'
import { requireResourceKey } from '@shared/resourceTree'
import { mcpTimeoutSeconds } from '@shared/mcpTimeout'
import { parsePlatformValue, platformText, platformArguments, platformStringRecord, resolvePlatformConnection, type PlatformConnectionFields, type ResourcePlatform } from '@shared/platformValue'
import { resourcePlatform } from '../resourcePlatform'
export { mcpTimeoutSeconds } from '@shared/mcpTimeout'

export interface McpServerConfig {
  key?: string
  toolCatalog?: McpToolCatalog
  disabledTools?: string[]
  index: number
  name: string
  enabled: boolean
  startupTimeoutSec: number
  toolTimeoutSec: number
  type: McpServerType
  url?: string
  httpHeaders: Record<string, string>
  id: string
  command?: string
  args: string[]
  workingDir?: string
  env: Record<string, string>
}

export type McpServerDefinition = Omit<McpServerConfig, keyof PlatformConnectionFields> & PlatformConnectionFields

const mcpServerIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

function normalizeMcpServerId(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!mcpServerIdPattern.test(id)) {
    throw new Error('Config value mcp_server.id must be 1-64 letters, numbers, underscores, or hyphens.')
  }
  return id
}

function normalizeMcpType(value: string | undefined, hasCommand: boolean): McpServerType {
  if (value === 'stdio' || value === 'http' || value === 'sse') return value
  return hasCommand ? 'stdio' : 'http'
}

export function normalizeMcpDefinition(raw: unknown, index: number): McpServerDefinition {
  const server = asRecord(raw) as RawMcpServer
  if (server.enabled !== undefined && typeof server.enabled !== 'boolean') throw new Error('Invalid MCP enabled setting.')
  const command = parsePlatformValue(server.command === undefined ? '' : server.command, value => platformText(value).trim(), 'command')
  const type = normalizeMcpType(server.type?.trim(), Boolean(command))
  const id = normalizeMcpServerId(server.id)
  return {
    toolCatalog: parseMcpToolCatalog(server.tool_catalog),
    ...(server.key === undefined ? {} : { key: requireResourceKey(server.key) }),
    disabledTools: parseMcpDisabledTools(server.disabled_tools).map(name => `mcp__${id}__${name}`),
    index,
    name: server.name?.trim() || id,
    enabled: server.enabled ?? false,
    startupTimeoutSec: mcpTimeoutSeconds(server.startup_timeout_sec, 'startup_timeout_sec'),
    toolTimeoutSec: mcpTimeoutSeconds(server.tool_timeout_sec, 'tool_timeout_sec'),
    type,
    url: parsePlatformValue(server.url === undefined ? '' : server.url, value => platformText(value).trim(), 'url'),
    httpHeaders: parsePlatformValue(server.http_headers, normalizeMcpHttpHeaders, 'http_headers'),
    id,
    command,
    args: parsePlatformValue(server.args === undefined ? [] : server.args, platformArguments, 'args'),
    workingDir: parsePlatformValue(server.working_dir === undefined ? '' : server.working_dir, value => platformText(value).trim(), 'working_dir'),
    env: parsePlatformValue(server.env === undefined ? {} : server.env, platformStringRecord, 'env')
  }
}

export function normalizeMcpServer(raw: unknown, index: number, target = resourcePlatform()): McpServerConfig {
  return resolveMcpDefinition(normalizeMcpDefinition(raw, index), target)
}

export function resolveMcpDefinition(server: McpServerDefinition, target: ResourcePlatform = resourcePlatform()): McpServerConfig {
  const resolved = resolvePlatformConnection(server, target)
  const runtime = { ...resolved, command: resolved.command || undefined, url: resolved.url || undefined, workingDir: resolved.workingDir || undefined }
  runtime.toolCatalog = server.toolCatalog?.connection_key === mcpConfigKey(server)
    ? { ...server.toolCatalog, connection_key: mcpConfigKey(runtime) } : undefined
  return runtime
}

/** A foreign-platform edit must not discard the shared catalog of an unchanged local connection. */
export function mcpConnectionUnchanged(before: McpServerDefinition, after: McpServerDefinition, target = resourcePlatform()): boolean {
  if (mcpConfigKey(before) === mcpConfigKey(after)) return true
  try { return mcpConfigKey(resolvePlatformConnection(before, target)) === mcpConfigKey(resolvePlatformConnection(after, target)) }
  catch { return false }
}

export function mcpServerConfigDetail(raw: unknown, index: number): McpServerConfigDetail {
  const server = normalizeMcpDefinition(raw, index)
  return {
    index: server.index,
    ...(server.key === undefined ? {} : { key: server.key }),
    name: server.name,
    enabled: server.enabled,
    type: server.type,
    url: server.url ?? '',
    id: server.id,
    command: server.command ?? '',
    args: server.args,
    workingDir: server.workingDir ?? '',
    httpHeaders: server.httpHeaders,
    env: server.env
  }
}

export function rawMcpServerFromSave(server: McpServerConfigSave, existing?: RawMcpServer): RawMcpServer {
  const id = normalizeMcpServerId(server.id)
  const httpHeaders = parsePlatformValue(server.httpHeaders === undefined ? existing?.http_headers : server.httpHeaders, normalizeMcpHttpHeaders, 'http_headers')
  const next: RawMcpServer = {
    ...existing,
    name: server.name,
    enabled: server.enabled,
    type: server.type,
    url: server.type === 'stdio' ? '' : server.url ?? '',
    http_headers: server.type === 'stdio' ? {} : httpHeaders,
    id,
    command: server.type === 'stdio' ? server.command ?? '' : '',
    args: server.type === 'stdio' ? server.args : [],
    working_dir: server.type === 'stdio' ? server.workingDir ?? '' : '',
    env: server.type === 'stdio' ? server.env : {}
  }
  if (existing?.tool_catalog) {
    const before = normalizeMcpDefinition(existing, 0), after = normalizeMcpDefinition(next, 0)
    if (before.toolCatalog?.connection_key === mcpConfigKey(before) && mcpConnectionUnchanged(before, after)) {
      next.tool_catalog = { ...before.toolCatalog, connection_key: mcpConfigKey(after) }
    }
  }
  return next
}

export function mcpConfigKey(server: McpServerConfig | McpServerDefinition): string {
  const { id, type, url, httpHeaders, command, args, workingDir, env, startupTimeoutSec, toolTimeoutSec } = server
  return createHash('sha256').update(stableStringify({ id, type, url: url || undefined, httpHeaders, command: command || undefined, args,
    workingDir: workingDir || undefined, env, startupTimeoutSec, toolTimeoutSec })).digest('hex')
}
