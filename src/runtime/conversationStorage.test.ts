import { describe, expect, it } from 'vitest'
import type { ConversationMessage } from './conversationMessage'
import { decodeConversationMessage, encodeConversationMessage } from './conversationStorage'
import { decodeExecutionValue, encodeExecutionValue } from './executionValue'
import { conversationAnthropicInput, conversationChatInput, conversationResponsesInput } from '../providers/conversationInput'

describe('native conversation storage', () => {
  it('shares a single MCP text result alongside matching embedded files', () => {
    const text = 'embedded text '.repeat(8000), blob = 'SU1BR0U='.repeat(8000), content = 'file details '.repeat(8000)
    const rawResult = { content: [
      { type: 'resource', resource: { uri: 'file:a', text } }, { type: 'text', text: content },
      { type: 'resource', resource: { uri: 'file:b', blob } }, { type: 'resource', resource: { uri: 'file:c', text: 'before' } }
    ] }
    const message: ConversationMessage = { kind: 'tool', name: 'mcp__test__files', resultFor: 'read', rawResult,
      content, artifact: [
        { type: 'file', source_type: 'text', metadata: { uri: 'file:a' }, text },
        { type: 'file', source_type: 'base64', metadata: { uri: 'file:b' }, data: blob },
        { type: 'file', source_type: 'text', metadata: { uri: 'file:c' }, text: 'after' }
      ] }
    const before = structuredClone(message), bytes = encodeConversationMessage(message)
    expect(bytes.length).toBeLessThan(text.length + blob.length + content.length + 2000)
    expect(message).toStrictEqual(before)
    expect(decodeConversationMessage(bytes)).toStrictEqual(before)
    const stored = decodeExecutionValue(bytes) as { raw_result: typeof rawResult }
    stored.raw_result.content[2] = { type: 'resource', resource: { uri: 'file:other', blob } }
    expect(() => decodeConversationMessage(encodeExecutionValue(stored))).toThrow('shared MCP field')
  })

  it('stores one copy of shared MCP values and preserves exact provider requests after reopening', () => {
    const structuredContent = { apps: [{ path: 'C:/Music.exe', running: false }], mcp_shared: ['text'] }
    const meta = { details: 'Full metadata' }
    const message: ConversationMessage = {
      kind: 'tool', name: 'mcp__cua__apps', resultFor: 'lookup',
      rawResult: { content: [{ type: 'text', text: '7 running' }], structuredContent, _meta: meta },
      content: [{ type: 'text', text: '7 running', source_type: 'text', structuredContent: structuredClone(structuredContent), meta }],
      artifact: [{ type: 'mcp_structured_content', data: structuredContent }, { type: 'mcp_meta', data: meta }]
    }
    const original = structuredClone(message)
    const bytes = encodeConversationMessage(message)
    const encoded = Buffer.from(bytes).toString()
    for (const value of ['C:/Music.exe', 'Full metadata', '7 running']) expect(encoded.split(value)).toHaveLength(2)
    const restored = decodeConversationMessage(bytes)
    expect(message).toStrictEqual(original)
    expect(restored).toStrictEqual(original)
    expect(encodeConversationMessage(restored)).toEqual(bytes)
    const full = decodeConversationMessage(encodeExecutionValue({ kind: 'tool', name: message.name, result_for: 'lookup',
      raw_result: message.rawResult, content: message.content, artifact: message.artifact }))
    expect(conversationResponsesInput([restored], { model: 'fixture', zeroRetention: false }))
      .toEqual(conversationResponsesInput([full], { model: 'fixture', zeroRetention: false }))
    expect(conversationChatInput([restored])).toEqual(conversationChatInput([full]))
    expect(conversationAnthropicInput([restored])).toEqual(conversationAnthropicInput([full]))
  })

  it('shares identical MCP media while retaining differing or withheld content and rejecting invalid references', () => {
    const image = { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' }
    const message: ConversationMessage = { kind: 'tool', name: 'mcp__cua__view', resultFor: 'view',
      rawResult: { content: [image, { type: 'text', text: 'original' }] },
      content: [{ type: 'image', mime_type: image.mimeType, data: image.data }, { type: 'text', text: 'changed' }] }
    const bytes = encodeConversationMessage(message)
    expect(Buffer.from(bytes).toString().split(image.data)).toHaveLength(2)
    expect(decodeConversationMessage(bytes)).toStrictEqual(message)
    const withheld = { ...message, content: 'withheld' }
    expect(decodeConversationMessage(encodeConversationMessage(withheld))).toStrictEqual(withheld)
    const stored = decodeExecutionValue(bytes) as Record<string, unknown>
    expect(() => decodeConversationMessage(encodeExecutionValue({ ...stored, mcp_shared: ['unknown'] }))).toThrow('shared MCP field')
  })

  it('retains complete messages and request behavior across encoding without a message class', () => {
    const messages: ConversationMessage[] = [
      { id: 'input', kind: 'user', content: [{ type: 'text', text: 'inspect' }], context: { runId: 'run', displayText: '', attachmentBlockCount: 0 } },
      { id: 'response', kind: 'assistant', content: '', calls: [{ id: 'call', name: 'read', args: { enabled: false, limit: 0, list: [] }, itemId: 'item' }],
        invalidCalls: [{ id: 'bad', args: '{' }], usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
        source: { provider: 'openai', extras: {}, metadata: { output: [
          { type: 'function_call', id: 'item', call_id: 'call', name: 'read', arguments: '{"enabled":false,"limit":0,"list":[]}' }
        ] }, functionItemIds: { call: 'item' } } },
      { id: 'result', kind: 'tool', content: 'visible', resultFor: 'call', resultStatus: 'success',
        artifact: { full: 'complete result', bytes: new Uint8Array([0, 255]), values: new Map([['x', new Set([false, 0])]]),
          marker: { lc: 2, type: 'constructor', id: ['Uint8Array'], args: [[255]] }, missing: undefined } }
    ]
    const before = structuredClone(messages)
    const restored = messages.map(message => decodeConversationMessage(encodeConversationMessage(message)))
    expect(restored).toEqual(messages)
    expect(conversationChatInput(restored)).toEqual(conversationChatInput(messages))
    expect(conversationResponsesInput(restored, { model: 'fixture', zeroRetention: false }))
      .toEqual(conversationResponsesInput(messages, { model: 'fixture', zeroRetention: false }))
    expect(conversationAnthropicInput(restored)).toEqual(conversationAnthropicInput(messages))
    expect(messages).toEqual(before)
    expect(decodeExecutionValue(encodeConversationMessage(messages[0]))).toEqual({ id: 'input', kind: 'user', content: messages[0].content,
      context: { run_id: 'run', display_text: '', attachment_block_count: 0 } })
    expect(decodeExecutionValue(encodeConversationMessage(messages[1]))).toMatchObject({ invalid_calls: [{ id: 'bad', args: '{' }],
      calls: [{ item_id: 'item' }], source: { function_item_ids: { call: 'item' } } })
  })

  it('preserves absence, explicit undefined and independently owned metadata and artifacts', () => {
    const original: ConversationMessage = { kind: 'tool', resultFor: 'call', content: '', artifact: new Uint8Array([1]),
      context: { unrecordedResult: false, summaryId: undefined }, source: { metadata: {}, extras: { customField: false } } }
    const bytes = encodeConversationMessage(original)
    ;(original.artifact as Uint8Array)[0] = 9
    original.source!.extras.customField = true
    const restored = decodeConversationMessage(bytes)
    expect(restored.artifact).toEqual(new Uint8Array([1]))
    expect(restored.source!.extras).toEqual({ customField: false })
    expect(Object.hasOwn(restored.context!, 'summaryId')).toBe(true)
    expect(Object.hasOwn(restored, 'id')).toBe(false)
  })

  it.each([
    { kind: 'user' }, { kind: 'tool', content: '' }, { kind: 'future', content: '' },
    { kind: 'assistant', content: '', calls: [{ name: 'read' }] },
    { kind: 'user', content: '', unknown_field: true },
    { kind: 'user', content: '', context: { displayText: '' } },
    { kind: 'assistant', content: '', context: { tool_request: { protocol: 'openai_responses', ids: ['one', 'one'] } } },
    { kind: 'assistant', content: '', context: { tool_input_changes: { result: [-1, 'marker', 1] } } },
    { kind: 'assistant', content: '', context: { tool_input_changes: { result: [0, null, 1] } } },
    { kind: 'assistant', content: '', context: { tool_input_changes: { result: { 0: 1 } }, image_limit_warnings: ['one'] } },
    { kind: 'user', content: '', source: { metadata: {}, extras: {}, content_format: 'future' } }
  ])('reports malformed stored message %j instead of resetting it', value => {
    expect(() => decodeConversationMessage(encodeExecutionValue(value))).toThrow('Invalid conversation message')
  })

  it.each([null, [], false, 0, 'wrong'].map(args => ({ args })))('retains raw tool input $args across storage and provider replay', ({ args }) => {
    const message: ConversationMessage = { kind: 'assistant', content: '', calls: [{ id: 'call', name: 'read', args }] }
    const restored = decodeConversationMessage(encodeConversationMessage(message))
    expect(restored).toEqual(message)
    expect(conversationChatInput([restored])).toMatchObject([{ tool_calls: [{ function: { arguments: JSON.stringify(args) } }] }])
    expect(conversationResponsesInput([restored], { model: 'fixture', zeroRetention: false })).toEqual(expect.arrayContaining([expect.objectContaining({ arguments: JSON.stringify(args) })]))
    expect(conversationAnthropicInput([restored])).toMatchObject({ messages: [{ content: [{ input: args }] }] })
  })

  it('does not accept a framework-shaped object as a native message', () => {
    class ExternalMessage { kind = 'user'; content = '' }
    expect(() => encodeConversationMessage(new ExternalMessage() as ConversationMessage)).toThrow('expected a data object')
  })
})
