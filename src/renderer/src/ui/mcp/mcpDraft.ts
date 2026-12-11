import type { TFunction } from 'i18next'
import { formatCommandArguments, literalCommandTokens } from '@shared/commandArguments'
import { parseMcpHttpHeaders } from '@shared/mcpHeaders'
import type { McpServerConfigDetail, McpServerConfigSave, McpServerType, McpToolStatus } from '@shared/types'
import { mapPlatformValue, type PlatformValue } from '@shared/platformValue'

export interface McpDraft {
  index?: number
  originalId?: string
  name: string
  enabled: boolean
  type: McpServerType
  url: PlatformValue<string>
  headersText: PlatformValue<string>
  id: string
  command: PlatformValue<string>
  argsText: PlatformValue<string>
  workingDir: PlatformValue<string>
  envText: PlatformValue<string>
}

export function emptyMcpDraft(t: TFunction): McpDraft {
  return {
    name: t('settings.new_mcp_server'),
    enabled: false,
    type: 'stdio',
    url: '',
    headersText: '',
    id: 'mcp_server',
    command: '',
    argsText: '',
    workingDir: '',
    envText: ''
  }
}

export function mcpDetailToDraft(server: McpServerConfigDetail): McpDraft {
  return {
    index: server.index,
    originalId: server.id,
    name: server.name,
    enabled: server.enabled,
    type: server.type,
    url: server.url,
    headersText: mapPlatformValue(server.httpHeaders, headers => Object.entries(headers).map(([key, value]) => `${key}=${value}`).join('\n')),
    id: server.id,
    command: server.command,
    argsText: mapPlatformValue(server.args, formatCommandArguments),
    workingDir: server.workingDir,
    envText: mapPlatformValue(server.env, env => Object.entries(env).map(([key, value]) => `${key}=${value}`).join('\n'))
  }
}

function parseMcpEnv(text: string): Record<string, string> {
  return Object.fromEntries(
    text.split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const index = line.indexOf('=')
        return index < 0 ? [line, ''] : [line.slice(0, index).trim(), line.slice(index + 1).trim()]
      })
      .filter(([key]) => key)
  )
}

export function buildMcpPayload(draft: McpDraft): McpServerConfigSave {
  return {
    name: draft.name,
    enabled: draft.enabled,
    type: draft.type,
    url: draft.url,
    httpHeaders: draft.type === 'stdio' ? {} : mapPlatformValue(draft.headersText, parseMcpHttpHeaders),
    id: draft.id,
    command: draft.command,
    args: draft.type === 'stdio' ? mapPlatformValue(draft.argsText, args => literalCommandTokens(args).map(token => token.value)) : [],
    workingDir: draft.workingDir,
    env: mapPlatformValue(draft.envText, parseMcpEnv)
  }
}

export function mcpDraftHasTools(draft: McpDraft, status: McpToolStatus | undefined): boolean {
  return Boolean(status?.loaded.some(server => server.id === draft.id.trim() && server.toolNames.length > 0))
}

export function validateMcpDraftArguments(draft: McpDraft, t: TFunction): string | undefined {
  if (draft.type !== 'stdio') return undefined
  try { mapPlatformValue(draft.argsText, literalCommandTokens) }
  catch { return t('settings.mcp_arguments_invalid') }
  return undefined
}

export function validateMcpDraftHeaders(draft: McpDraft, t: TFunction): string | undefined {
  if (draft.type === 'stdio') return undefined
  try { mapPlatformValue(draft.headersText, parseMcpHttpHeaders) }
  catch { return t('settings.mcp_headers_invalid') }
  return undefined
}

export function validateMcpDraftForEnable(draft: McpDraft, t: TFunction, status: McpToolStatus | undefined, allowUndiscoveredTools = false): string | undefined {
  if (!draft.name.trim()) return t('settings.name_required_enable')
  if (!draft.id.trim()) return t('settings.mcp_server_id_required_enable')
  let empty = false
  mapPlatformValue(draft.type === 'stdio' ? draft.command : draft.url, value => { if (!value.trim()) empty = true })
  if (empty) return t(draft.type === 'stdio' ? 'settings.command_required_enable' : 'settings.url_required_enable')
  if (!allowUndiscoveredTools && !mcpDraftHasTools(draft, status)) return t('settings.mcp_tools_required_enable')
  return undefined
}

export function validateMcpDraftId(draft: McpDraft, t: TFunction): string | undefined {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(draft.id.trim())
    ? undefined
    : t('settings.mcp_server_id_invalid')
}

export function validateMcpDraftIdUnique(draft: McpDraft, servers: Array<{ id: string; index: number }> | undefined, t: TFunction): string | undefined {
  const id = draft.id.trim()
  if (!id) return undefined
  return servers?.some((server) => server.id !== draft.originalId && server.id === id)
    ? t('settings.mcp_server_id_duplicate')
    : undefined
}

export function nextMcpServerId(servers: Array<{ id: string }> | undefined): string {
  const existing = new Set(servers?.map((server) => server.id) ?? [])
  let suffix = (servers?.length ?? 0) + 1
  let id = `mcp_server_${suffix}`
  while (existing.has(id)) {
    suffix += 1
    id = `mcp_server_${suffix}`
  }
  return id
}

type McpServerRef = Pick<McpServerConfigDetail, 'id' | 'index'>

export function mcpLoadedStatus(status: McpToolStatus | undefined, server: McpServerRef): { toolCount: number; toolNames: string[] } | undefined {
  return status?.loaded.find((item) => item.id === server.id)
}

export function mcpServerRuntimeStatus(status: McpToolStatus | undefined, server: McpServerRef): McpToolStatus['servers'][number] | undefined {
  return status?.servers.find((item) => item.id === server.id)
}

export function mcpErrorStatus(status: McpToolStatus | undefined, server: McpServerRef): string | undefined {
  return mcpServerRuntimeStatus(status, server)?.lastError ?? status?.errors.find((item) => item.id === server.id)?.error
}
