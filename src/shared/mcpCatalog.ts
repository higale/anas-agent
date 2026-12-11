/** Persisted discovery metadata, independent of live MCP connections. */
export interface McpCatalogTool {
  name: string
  description: string
  input_schema: Record<string, unknown>
  annotations?: Record<string, unknown>
}
export interface McpToolCatalog { connection_key: string; tools: McpCatalogTool[] }

export function parseMcpTools(value: unknown): McpCatalogTool[] {
  if (!Array.isArray(value)) throw new Error('Invalid MCP tools.')
  const names = new Set<string>()
  for (const tool of value) {
    if (!tool || typeof tool.name !== 'string' || !tool.name || names.has(tool.name)
      || typeof tool.description !== 'string' || !tool.input_schema || typeof tool.input_schema !== 'object' || Array.isArray(tool.input_schema)
      || (tool.annotations !== undefined && (!tool.annotations || typeof tool.annotations !== 'object' || Array.isArray(tool.annotations)))) throw new Error('Invalid MCP cached tool.')
    names.add(tool.name)
  }
  return value
}

export function parseMcpDisabledTools(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some(name => typeof name !== 'string' || !name)) throw new Error('Invalid MCP disabled tools.')
  return [...new Set(value)]
}

export function parseMcpToolCatalog(value: unknown): McpToolCatalog | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid MCP tool catalog.')
  const raw = value as McpToolCatalog
  if (typeof raw.connection_key !== 'string' || !/^[a-f0-9]{64}$/.test(raw.connection_key) || !Array.isArray(raw.tools)) throw new Error('Invalid MCP tool catalog.')
  parseMcpTools(raw.tools)
  return raw
}
