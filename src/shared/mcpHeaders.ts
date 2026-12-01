/** Validate and canonicalize configured HTTP headers using the transport's Headers rules. */
export function normalizeMcpHttpHeaders(value: unknown): Record<string, string> {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('MCP http_headers must be an object of header names and string values.')
  }
  const headers = new Headers()
  for (const [name, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') {
      throw new Error('MCP http_headers must use unique header names and string values.')
    }
    try {
      if (headers.has(name) || Array.from(entry).some(character => (character < ' ' && character !== '\t') || character === '\x7f')) {
        throw new Error('Invalid HTTP header.')
      }
      headers.set(name, entry)
    }
    catch { throw new Error('MCP http_headers contains an invalid header name or value.') }
  }
  return Object.fromEntries(headers)
}

export function parseMcpHttpHeaders(text: string): Record<string, string> {
  const entries = text.split(/\r?\n/).filter(line => line.trim()).map(line => {
    const separator = line.indexOf('=')
    if (separator < 1) throw new Error('MCP HTTP headers must use one name=value entry per line.')
    return [line.slice(0, separator).trim(), line.slice(separator + 1)] as const
  })
  const names = new Set<string>()
  for (const [name] of entries) {
    const key = name.toLowerCase()
    if (names.has(key)) throw new Error('MCP HTTP header names must be unique.')
    names.add(key)
  }
  return normalizeMcpHttpHeaders(Object.fromEntries(entries))
}
