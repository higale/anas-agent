import { constants } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { createResourceConfigWriter } from '../resourceConfigWriter'
import { newResourceKey } from '../resourceRegistration'
import { requireResourceKey } from '@shared/resourceTree'
import { requireDataVersion } from '@shared/dataVersion'
import { getBundledConfigFile, getConfigFile, mcpServersConfigFileName } from './dataDir'
import type { RawMcpServer } from './rawAppConfig'
import { normalizeMcpDefinition } from './mcpServerConfigMapper'

interface McpDocument { version: 0; mcp_servers: RawMcpServer[] }
export const mcpServerWriter = createResourceConfigWriter<McpDocument>({
  file: async () => {
    const path = getConfigFile(mcpServersConfigFileName)
    await mkdir(dirname(path), { recursive: true })
    try { await copyFile(getBundledConfigFile(mcpServersConfigFileName), path, constants.COPYFILE_EXCL) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    return path
  },
  parse: value => {
    const raw = value as McpDocument
    requireDataVersion(value, 0, mcpServersConfigFileName)
    if (!Array.isArray(raw.mcp_servers) || raw.mcp_servers.length > 1000) throw new Error('Invalid MCP configuration.')
    const keys = new Set<string>()
    const ids = new Set<string>()
    for (const [index, server] of raw.mcp_servers.entries()) {
      if (!server || typeof server !== 'object' || Array.isArray(server)) throw new Error('Invalid MCP server.')
      const normalized = normalizeMcpDefinition(server, index)
      if (ids.has(normalized.id)) throw new Error('Duplicate MCP server ID.')
      ids.add(normalized.id)
      if (server.key !== undefined) {
        const key = requireResourceKey(server.key)
        if (keys.has(key)) throw new Error('Duplicate MCP registration key.')
        keys.add(key)
      }
    }
    return raw
  },
  serialize: value => ({ version: 0, mcp_servers: value.mcp_servers }),
  conflict: 'MCP configuration changed; refresh before saving.'
})

export function readMcpServerDocument(): Promise<McpDocument> {
  return mcpServerWriter.run(async document => {
    let changed = false
    for (const server of document.mcp_servers) if (server.key === undefined) {
      server.key = newResourceKey(document.mcp_servers.flatMap(item => item.key ? [{ key: item.key }] : []))
      changed = true
    }
    if (changed) await mcpServerWriter.commit(document)
    return document
  })
}
