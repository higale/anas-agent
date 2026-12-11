export function mcpTimeoutSeconds(value: unknown, field: 'startup_timeout_sec' | 'tool_timeout_sec'): number {
  if (value === undefined) return field === 'startup_timeout_sec' ? 10 : 60
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.001 || value > 2_147_483.647) {
    throw new Error(`Config value mcp_server.${field} must be a number from 0.001 to 2147483.647 seconds.`)
  }
  return value
}
