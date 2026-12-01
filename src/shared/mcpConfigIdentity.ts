import stableStringify from 'fast-json-stable-stringify'
import type { McpServerConfigDetail } from './types'

export const mcpSaveConflict = 'The MCP server changed while it was being edited. Refresh before saving again.'

export function isMcpSaveConflict(reason: unknown): boolean {
  return String(reason).includes(mcpSaveConflict)
}

export function mcpDefinitionKey(server: McpServerConfigDetail | undefined): string | undefined {
  if (!server) return undefined
  const { index: _index, ...definition } = server
  return stableStringify(definition)
}
