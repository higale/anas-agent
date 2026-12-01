import { describe, expect, it } from 'vitest'
import { normalizeMcpHttpHeaders, parseMcpHttpHeaders } from './mcpHeaders'

describe('MCP HTTP headers', () => {
  it('parses one assignment per line and preserves equals signs, empty values and literal text', () => {
    expect(parseMcpHttpHeaders(' \n Authorization = Basic token==\r\nX-Api-Key=a=b=c\nX-Empty=\nX-Env=${KEY}\n'))
      .toEqual({ authorization: 'Basic token==', 'x-api-key': 'a=b=c', 'x-empty': '', 'x-env': '${KEY}' })
    expect(parseMcpHttpHeaders('')).toEqual({})
    expect(normalizeMcpHttpHeaders(undefined)).toEqual({})
  })

  it.each(['Authorization=x\nauthorization=y', 'X-Test=x\nX-Test=y', 'missing separator', '=value', 'Bad Name=x', 'X-Test=a\rb'])(
    'rejects malformed editor input: %j', text => { expect(() => parseMcpHttpHeaders(text)).toThrow('MCP') })

  it.each([null, [], 'token', { Authorization: 123 }, { Authorization: 'x', authorization: 'y' },
    { 'Bad Name': 'x' }, { 'X-Test': 'secret\nnext' }, { 'X-Test': 'secret\x01' }, { 'X-Test': 'secret\x7f' }, { 'X-Test': '中文' }])(
    'rejects malformed persisted headers without echoing values: %j', value => {
      expect(() => normalizeMcpHttpHeaders(value)).toThrow('MCP http_headers')
      try { normalizeMcpHttpHeaders(value) } catch (error) { expect(String(error)).not.toContain('secret') }
    })
})
