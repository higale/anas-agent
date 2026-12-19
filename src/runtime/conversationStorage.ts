import type { ConversationMessage, ConversationToolCall } from './conversationMessage'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { decodeExecutionValue, encodeExecutionValue } from './executionValue'
import { requireModelProtocol } from '../shared/modelConfig'

type Fields = Record<string, unknown>
const messageKeys: Record<keyof ConversationMessage, string> = {
  id: 'id', kind: 'kind', role: 'role', name: 'name', content: 'content', calls: 'calls',
  invalidCalls: 'invalid_calls', partial: 'partial', callFragments: 'call_fragments',
  resultFor: 'result_for', resultStatus: 'result_status', resultKind: 'result_kind', resultMetadata: 'result_metadata',
  rawResult: 'raw_result', artifact: 'artifact', usage: 'usage', source: 'source', context: 'context'
}
const callKeys: Record<keyof ConversationToolCall, string> = {
  id: 'id', name: 'name', args: 'args', kind: 'kind', itemId: 'item_id', extensions: 'extensions'
}
const sourceKeys: Record<keyof NonNullable<ConversationMessage['source']>, string> = {
  provider: 'provider', contentFormat: 'content_format', metadata: 'metadata', extras: 'extras',
  functionItemIds: 'function_item_ids', customItemIds: 'custom_item_ids'
}
const contextKeys: Record<keyof NonNullable<ConversationMessage['context']>, string> = {
  imageLimitWarnings: 'image_limit_warnings', toolInputChanges: 'tool_input_changes', toolRequest: 'tool_request',
  runId: 'run_id', createdAt: 'created_at', displayText: 'display_text', directionAfterCallIds: 'direction_after_call_ids',
  skill: 'skill', reviewScope: 'review_scope', reviewReport: 'review_report', summaryId: 'summary_id', summary: 'summary',
  modelContextKey: 'model_context_key', requestKey: 'request_key', projectRulesReceipt: 'project_rules_receipt', memoryWriteSource: 'memory_write_source',
  attachmentProjection: 'attachment_projection', attachmentBlockCount: 'attachment_block_count', unrecordedResult: 'unrecorded_result', resultWithheld: 'result_withheld'
}

function invalid(detail: string): never { throw new Error(`Invalid conversation message: ${detail}.`) }
function record(value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return invalid('expected a data object')
  return value as Fields
}
function remap(value: unknown, keys: Record<string, string>, read: boolean): Fields {
  const input = record(value), mapping = read ? Object.fromEntries(Object.entries(keys).map(([key, stored]) => [stored, key])) : keys
  const result: Fields = {}
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(mapping, key)) return invalid(`unrecognized field ${key}`)
    const descriptor = Object.getOwnPropertyDescriptor(input, key)!
    if (!('value' in descriptor)) return invalid(`accessor field ${key}`)
    result[mapping[key]] = descriptor.value
  }
  return result
}
function optionalString(value: unknown, name: string): void {
  if (value !== undefined && typeof value !== 'string') invalid(`${name} must be a string`)
}
function validate(value: unknown): asserts value is ConversationMessage {
  const message = record(value)
  if (!['user', 'assistant', 'tool', 'system', 'function', 'custom', 'other'].includes(String(message.kind))) invalid('unrecognized kind')
  if (typeof message.content !== 'string' && !Array.isArray(message.content)) invalid('missing content')
  for (const key of ['id', 'role', 'name', 'resultFor']) optionalString(message[key], key)
  if (message.kind === 'tool' && typeof message.resultFor !== 'string') invalid('missing tool call identity')
  if (message.rawResult !== undefined && message.kind !== 'tool') invalid('unexpected raw tool result')
  if (message.resultStatus !== undefined && message.resultStatus !== 'success' && message.resultStatus !== 'error') invalid('invalid result status')
  if (message.resultKind !== undefined && !['function', 'custom', 'computer'].includes(String(message.resultKind))) invalid('invalid result kind')
  if (message.partial !== undefined && typeof message.partial !== 'boolean') invalid('invalid partial flag')
  for (const key of ['calls', 'invalidCalls', 'callFragments']) {
    if (message[key] !== undefined && !Array.isArray(message[key])) invalid(`${key} must be an array`)
  }
  for (const value of message.calls as unknown[] ?? []) {
    const call = record(value)
    optionalString(call.id, 'call id')
    if (typeof call.name !== 'string') invalid('missing tool name')
    if (!['object', 'string', 'number', 'boolean'].includes(typeof call.args)) invalid('missing or invalid tool arguments')
    // Save the reported value, including numeric overflow, before tool input
    // validation. The execution codec rejects unsupported/cyclic data below.
    if (call.kind !== undefined && !['function', 'custom', 'computer'].includes(String(call.kind))) invalid('invalid call kind')
    if (call.extensions !== undefined) record(call.extensions)
  }
  if (message.source !== undefined) {
    const source = record(message.source)
    record(source.metadata); record(source.extras)
    optionalString(source.provider, 'provider')
    if (source.contentFormat !== undefined && source.contentFormat !== 'portable') invalid('invalid content format')
    for (const key of ['functionItemIds', 'customItemIds']) if (source[key] !== undefined) record(source[key])
  }
  if (message.context !== undefined) {
    const context = record(message.context)
    if (context.toolRequest !== undefined) {
      const request = record(context.toolRequest)
      requireModelProtocol(request.protocol, 'tool_request.protocol')
      if (!Array.isArray(request.ids) || request.ids.some(id => typeof id !== 'string' || !id)
        || new Set(request.ids).size !== request.ids.length) invalid('invalid tool request message IDs')
    }
    if (context.imageLimitWarnings !== undefined && (!Array.isArray(context.imageLimitWarnings) || context.imageLimitWarnings.some(value => typeof value !== 'string'))) invalid('invalid image limit warnings')
    if (context.toolInputChanges !== undefined) {
      for (const change of Object.values(record(context.toolInputChanges))) {
        if (typeof change === 'string') continue
        if (Array.isArray(change)) {
          const [head, marker, tail] = change
          if (change.length !== 3 || !Number.isSafeInteger(head) || head < 0 || !Number.isSafeInteger(tail) || tail < 0
            || typeof marker !== 'string') invalid('invalid compacted tool text')
          continue
        }
        for (const [block, warning] of Object.entries(record(change))) {
          if (!/^(0|[1-9]\d*)$/.test(block) || typeof warning !== 'number' || !Number.isSafeInteger(warning)
            || !Array.isArray(context.imageLimitWarnings) || !Object.hasOwn(context.imageLimitWarnings, warning)) invalid('invalid tool image warning reference')
        }
      }
    }
    if (context.memoryWriteSource !== undefined) {
      const source = record(context.memoryWriteSource)
      if (typeof source.generation !== 'string' || typeof source.recordId !== 'string') invalid('invalid memory write source')
      if (source.documentHashes !== undefined) {
        const hashes = record(source.documentHashes)
        if (typeof hashes.global !== 'string' || typeof hashes.project !== 'string') invalid('invalid memory document hashes')
      }
    }
    if (context.resultWithheld !== undefined && typeof context.resultWithheld !== 'boolean') invalid('invalid result withheld flag')
  }
  // Usage and context evidence are retained as reported, including unknown or
  // invalid measurements. Their consumers decide whether they are usable.
  if (message.usage !== undefined) record(message.usage)
  if (message.resultMetadata !== undefined) record(message.resultMetadata)
}

function transform(value: unknown, read: boolean): Fields {
  const result = remap(value, messageKeys, read)
  if (result.calls !== undefined) {
    if (!Array.isArray(result.calls)) return invalid('calls must be an array')
    result.calls = result.calls.map(call => remap(call, callKeys, read))
  }
  if (result.source !== undefined) result.source = remap(result.source, sourceKeys, read)
  if (result.context !== undefined) result.context = remap(result.context, contextKeys, read)
  return result
}

/** MCP keeps the complete return as well as the blocks used for replay.
 * Share identical fields inside this message only. References live outside
 * business JSON and are matched against known slots, never followed as paths. */
function sharedMcpFields(stored: Fields, read: boolean): void {
  if (read && !Object.hasOwn(stored, 'mcp_shared')) return
  const raw = stored.raw_result as Fields | undefined
  if (stored.kind !== 'tool' || typeof stored.name !== 'string' || !stored.name.startsWith('mcp__') || !raw || !Array.isArray(raw.content)) {
    if (read) invalid('missing original MCP return')
    return
  }
  const keys = read ? stored.mcp_shared : []
  if (!Array.isArray(keys) || read && !keys.length) invalid('invalid shared MCP fields')
  const shared = new Set<string>(keys)
  if (shared.size !== keys.length) invalid('duplicate shared MCP field')
  const share = (slot: string, block: Fields, key: string, source: unknown) => {
    if (read) {
      if (!shared.delete(slot)) return
      if (source === undefined || block[key] !== null) invalid('invalid shared MCP field')
      block[key] = source
    } else if (source !== undefined && Object.hasOwn(block, key) && isDeepStrictEqual(block[key], source)) {
      shared.add(slot)
      block[key] = null
    }
  }
  // Embedded resources become artifacts before a lone text block is unwrapped.
  const blocks = raw.content.filter(block => block?.type !== 'resource')
  if (blocks.length === 1 && blocks[0]?.type === 'text' && (typeof stored.content === 'string' || read && stored.content === null)) {
    share('text', stored, 'content', blocks[0].text)
  }
  if (Array.isArray(stored.content)) {
    stored.content = stored.content.map((item, index) => {
      if (!item || !['text', 'image', 'audio'].includes(item.type) || item.type !== blocks[index]?.type) return item
      const block = { ...item }
      if (block.type === 'text') {
        share(`text_${index}`, block, 'text', blocks[index].text)
        share(`structured_content_${index}`, block, 'structuredContent', raw.structuredContent)
        share(`meta_${index}`, block, 'meta', raw._meta)
      } else if (block.type === 'image' || block.type === 'audio') {
        share(`data_${index}`, block, 'data', blocks[index].data)
      }
      return block
    })
  }
  if (Array.isArray(stored.artifact)) {
    const resources = raw.content.filter(block => block?.type === 'resource').map(block => block.resource)
    let file = 0
    stored.artifact = stored.artifact.map((item, index) => {
      if (item?.type === 'file') {
        const resource = resources[file++]
        if (!resource || typeof resource.uri !== 'string' || resource.uri !== item.metadata?.uri) return item
        const block = { ...item }
        if (block.source_type === 'text' && typeof resource.text === 'string') share(`file_text_${index}`, block, 'text', resource.text)
        if (block.source_type === 'base64' && typeof resource.blob === 'string') share(`file_data_${index}`, block, 'data', resource.blob)
        return block
      }
      if (item?.type !== 'mcp_structured_content' && item?.type !== 'mcp_meta') return item
      const block = { ...item }
      share(`artifact_${index}`, block, 'data', block.type === 'mcp_meta' ? raw._meta : raw.structuredContent)
      return block
    })
  }
  if (read) {
    if (shared.size) invalid('unknown shared MCP field')
    delete stored.mcp_shared
  } else if (shared.size) stored.mcp_shared = [...shared]
}

/** Application fields have an explicit disk representation. Provider metadata,
 * original content and tool artifacts retain their own keys and typed values. */
export function encodeConversationMessage(message: ConversationMessage): Uint8Array {
  validate(message)
  const stored = transform(message, false)
  sharedMcpFields(stored, false)
  return encodeExecutionValue(stored)
}

export function decodeConversationMessage(bytes: Uint8Array): ConversationMessage {
  const stored = record(decodeExecutionValue(bytes))
  sharedMcpFields(stored, true)
  const message = transform(stored, true)
  validate(message)
  return message
}

/** One body identity for execution and detached results. */
export function conversationMessageRecordId(messageId: string, bytes: Uint8Array): string {
  return createHash('sha256').update('anas-execution-message-v1\0')
    .update(JSON.stringify(messageId)).update('\0').update(bytes).digest('base64url')
}
