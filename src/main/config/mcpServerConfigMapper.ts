import stableStringify from 'fast-json-stable-stringify'
import { createHash } from 'node:crypto'
import { parseMcpToolCatalog, parseMcpDisabledTools, type McpToolCatalog } from '@shared/mcpCatalog'
import { normalizeMcpHttpHeaders } from '@shared/mcpHeaders'
import type { McpServerConfigDetail, McpServerConfigSave, McpServerType } from '@shared/types'
import { asRecord, type RawMcpServer } from './rawAppConfig'
import { requireResourceKey } from '@shared/resourceTree'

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

const mcpServerIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

export function mcpTimeoutSeconds(value: unknown, field: 'startup_timeout_sec' | 'tool_timeout_sec'): number {
  if (value === undefined) return field === 'startup_timeout_sec' ? 10 : 60
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.001 || value > 2_147_483.647) {
    throw new Error(`Config value mcp_server.${field} must be a number from 0.001 to 2147483.647 seconds.`)
  }
  return value
}

function normalizeMcpServerId(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!mcpServerIdPattern.test(id)) {
    throw new Error('Config value mcp_server.id must be 1-64 letters, numbers, underscores, or hyphens.')
  }
  return id
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function stringRecord(value: unknown): Record<string, string> {
  const record = asRecord(value)
  return Object.fromEntries(
    Object.entries(record).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  )
}

function normalizeMcpType(value: string | undefined, hasCommand: boolean): McpServerType {
  if (value === 'stdio' || value === 'http' || value === 'sse') return value
  return hasCommand ? 'stdio' : 'http'
}

export function normalizeMcpServer(raw: unknown, index: number): McpServerConfig {
  const server = asRecord(raw) as RawMcpServer
  const command = server.command?.trim() || undefined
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
    url: server.url?.trim() || undefined,
    httpHeaders: normalizeMcpHttpHeaders(server.http_headers),
    id,
    command,
    args: stringArray(server.args),
    workingDir: server.working_dir?.trim() || undefined,
    env: stringRecord(server.env)
  }
}

export function mcpServerConfigDetail(raw: unknown, index: number): McpServerConfigDetail {
  const server = normalizeMcpServer(raw, index)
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
  const httpHeaders = normalizeMcpHttpHeaders(server.httpHeaders === undefined ? existing?.http_headers : server.httpHeaders)
  return {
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
}

export function mcpConfigKey(server: McpServerConfig): string {
  const { id, type, url, httpHeaders, command, args, workingDir, env, startupTimeoutSec, toolTimeoutSec } = server
  return createHash('sha256').update(stableStringify({ id, type, url, httpHeaders, command, args, workingDir, env, startupTimeoutSec, toolTimeoutSec })).digest('hex')
}
