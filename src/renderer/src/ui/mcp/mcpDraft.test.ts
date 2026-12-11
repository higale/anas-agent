import { describe, expect, it } from 'vitest'
import { buildMcpPayload, mcpDetailToDraft, validateMcpDraftArguments, validateMcpDraftHeaders, validateMcpDraftId, validateMcpDraftIdUnique, validateMcpDraftForEnable, type McpDraft } from './mcpDraft'

const t = ((key: string) => key) as Parameters<typeof validateMcpDraftIdUnique>[2]

function draft(update: Partial<McpDraft> = {}): McpDraft {
  return {
    index: 1,
    name: 'Server',
    enabled: false,
    type: 'stdio',
    url: '',
    headersText: '',
    id: 'server_two',
    command: 'node',
    argsText: '',
    workingDir: '',
    envText: '',
    ...update
  }
}

it('round trips every platform argument array and environment without interpreting the template as a command line', () => {
  const server = { ...buildMcpPayload(draft()), index: 0, url: '', command: { $platform: { darwin: './mac', win32: './win.exe' } }, workingDir: '', httpHeaders: {},
    args: { $platform: { darwin: ['--path', '/mac/a b', ''], win32: ['--path', 'C:\\a b\\'] } },
    env: { $platform: { darwin: { MAC: 'a=b' }, win32: { WIN: 'c=d' } } } }
  const editor = mcpDetailToDraft(server)
  expect(validateMcpDraftArguments(editor, t)).toBeUndefined()
  expect(buildMcpPayload(editor)).toMatchObject({ command: server.command, args: server.args, env: server.env })
  const headers = { $platform: { win32: 'Authorization=Windows==', darwin: 'Authorization=Mac==' } }
  expect(buildMcpPayload(draft({ type: 'http', headersText: headers })).httpHeaders)
    .toEqual({ $platform: { win32: { authorization: 'Windows==' }, darwin: { authorization: 'Mac==' } } })
})

describe('MCP draft validation', () => {
  it('allows package services to be enabled before discovery while validating their connection fields', () => {
    expect(validateMcpDraftForEnable(draft(), t, undefined, true)).toBeUndefined()
    expect(validateMcpDraftForEnable(draft({ command: '' }), t, undefined, true)).toBe('settings.command_required_enable')
    expect(validateMcpDraftForEnable(draft(), t, undefined)).toBe('settings.mcp_tools_required_enable')
  })
  it.each(['http', 'sse'] as const)('round-trips %s headers and lets an empty field clear them', type => {
    const value = draft({ type, headersText: 'Authorization=Basic token==\nX-Key=abc=def\nX-Empty=' })
    const payload = buildMcpPayload(value)
    expect(payload.httpHeaders).toEqual({ authorization: 'Basic token==', 'x-key': 'abc=def', 'x-empty': '' })
    const detail = { ...payload, index: 0, url: '', command: '', workingDir: '', httpHeaders: payload.httpHeaders! }
    expect(buildMcpPayload(mcpDetailToDraft(detail)).httpHeaders).toEqual(payload.httpHeaders)
    expect(buildMcpPayload({ ...value, headersText: '' }).httpHeaders).toEqual({})
    expect(validateMcpDraftHeaders({ ...value, headersText: 'X-Key=a\nx-key=b' }, t)).toBe('settings.mcp_headers_invalid')
    expect(buildMcpPayload({ ...value, type: 'stdio', headersText: 'invalid' }).httpHeaders).toEqual({})
  })

  it('parses single-line arguments, preserving quoted Windows paths, empty values and literal special characters', () => {
    const value = draft({ argsText: String.raw`-y server "C:\My Files\" --label='daily report' "" '$HOME & text'` })
    expect(buildMcpPayload(value).args).toEqual(['-y', 'server', 'C:\\My Files\\', '--label=daily report', '', '$HOME & text'])
    expect(validateMcpDraftArguments(value, t)).toBeUndefined()
    expect(buildMcpPayload(draft()).args).toEqual([])
  })

  it('round-trips saved argument boundaries through the single-line editor', () => {
    const args = ['plain', 'two words', 'C:\\Program Files\\', '', 'a\'b"c', 'literal $value & #comment', '--json={"a":true}']
    const detail = { ...buildMcpPayload(draft()), index: 1, url: '', command: 'node', workingDir: '', httpHeaders: {}, args }
    const edited = mcpDetailToDraft(detail)
    expect(edited.argsText).not.toContain('\n')
    expect(buildMcpPayload({ ...edited, name: 'Renamed' }).args).toEqual(args)
  })

  it('rejects incomplete quotes and shell syntax before saving a stdio draft', () => {
    for (const argsText of ['"unfinished', "'unfinished", 'arg | other', 'arg $HOME']) {
      expect(validateMcpDraftArguments(draft({ argsText }), t)).toBe('settings.mcp_arguments_invalid')
      expect(() => buildMcpPayload(draft({ argsText }))).toThrow()
    }
    expect(buildMcpPayload(draft({ type: 'http', argsText: '"unfinished' })).args).toEqual([])
  })

  it('rejects invalid and duplicate IDs without silently rewriting them', () => {
    expect(validateMcpDraftId(draft({ id: 'server two' }), t))
      .toBe('settings.mcp_server_id_invalid')
    expect(validateMcpDraftIdUnique(draft(), [
      { index: 0, id: 'server_two' },
      { index: 1, id: 'server_two' }
    ], t)).toBe('settings.mcp_server_id_duplicate')
  })

  it('allows the current server to keep its id', () => {
    expect(validateMcpDraftIdUnique(draft({ originalId: 'server_two' }), [
      { index: 1, id: 'server_two' }
    ], t)).toBeUndefined()
  })
})
