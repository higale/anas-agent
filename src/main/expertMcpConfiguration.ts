import { join, resolve } from 'node:path'
import { lstat, readFile, realpath } from 'node:fs/promises'
import type { Expert } from '@shared/expert'
import { expertMcpRegistrations, type ExpertMcpRegistration, type ExpertMcpServer, type ExpertMcpSource } from '@shared/expertMcp'
import type { ResourcePackage } from '@shared/resourceTree'
import { newResourceKey } from './resourceRegistration'
import { mcpConfigKey, type McpServerConfig } from './config/mcpServerConfigMapper'
import { packageFileByteLimit } from './packageFiles'

export const expertMcpsPath = (directory: string) => join(directory, 'mcps', 'mcps.json')

export async function readExpertMcpsFile(directory: string, followSourceLinks = false): Promise<string | null> {
  const parent = join(directory, 'mcps')
  const info = await lstat(parent).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return undefined })
  if (!info) return null
  if (!info.isDirectory() && !(followSourceLinks && info.isSymbolicLink())) throw new Error(`Invalid Expert MCP directory: ${parent}`)
  const path = expertMcpsPath(directory)
  const file = await lstat(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return undefined })
  if (!file) return null
  const resolved = followSourceLinks ? await realpath(path) : path
  const target = followSourceLinks ? await lstat(resolved) : file
  if (!target.isFile() || target.isSymbolicLink() || target.size > packageFileByteLimit(path)) throw new Error(`Invalid Expert MCP file: ${path}`)
  return readFile(resolved, 'utf8')
}

/** Called under the expert store lock, both for discovery and transactional saves. */
export function registerExpertMcp(expert: Expert, registration: ResourcePackage, saving = false): ExpertMcpServer[] | undefined {
  const previous = expertMcpRegistrations(registration.settings?.mcp_servers)
  const next: ExpertMcpRegistration[] = []
  const servers = expert.mcpServers?.map(server => {
    const found = saving && server.key ? previous.find(item => item.key === server.key) : previous.find(item => item.id === server.id)
    if (saving && server.key && !found) throw new Error('Expert MCP registration changed; refresh before saving.')
    const item: ExpertMcpRegistration = { ...found, key: found?.key ?? newResourceKey([...previous, ...next]), id: server.id }
    next.push(item)
    return { ...server, key: item.key }
  })
  if (next.length || previous.length) registration.settings = { ...registration.settings, mcp_servers: next }
  return servers
}

export function expertMcpRuntimeServer(server: ExpertMcpServer, index: number, directory?: string): McpServerConfig {
  const config: McpServerConfig = { ...server, index, workingDir: directory ? resolve(directory, server.workingDir || '.') : server.workingDir || undefined,
    disabledTools: server.disabledTools.map(name => `mcp__${server.id}__${name}`) }
  if (server.tools !== undefined) config.toolCatalog = { connection_key: mcpConfigKey(config),
    tools: server.tools.map(tool => ({ ...tool, name: `mcp__${server.id}__${tool.name}` })) }
  return config
}

export function freezeExpertMcp(expert: Expert): ExpertMcpSource[] {
  const servers = (expert.mcpServers ?? []).filter(server => server.enabled).map((server, index) => {
    const runtime = expertMcpRuntimeServer(server, index, expert.directory)
    return { ...structuredClone(server), workingDir: runtime.workingDir ?? '' }
  })
  return servers.length ? [{ key: expert.key!, servers }] : []
}
