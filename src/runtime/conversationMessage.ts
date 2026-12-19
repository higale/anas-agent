import type { ModelUsage } from './modelUsage'
import type { ModelProtocol } from '../shared/types'

/** Only results awaiting their first response, identified by application message ID. */
export interface ToolRequest {
  protocol: ModelProtocol
  ids: string[]
}

/** UTF-16 slice lengths after preserving surrogate pairs, plus the exact inserted text. */
export type ToolTextCut = [head: number, marker: string, tail: number]

export type DispatchedTools = Pick<NonNullable<ConversationMessage['context']>, 'imageLimitWarnings' | 'toolInputChanges'>
  & { toolRequest: ToolRequest }

/** Lossless conversation data. UI blocks and provider requests are projections
 * of this record, not interchangeable replacements for it. No message methods,
 * constructor names, graph channels or framework serialization live here. */
export interface ConversationMessage {
  id?: string
  kind: 'user' | 'assistant' | 'tool' | 'system' | 'function' | 'custom' | 'other'
  /** Custom provider role, or the unrecognized source role for diagnostics. */
  role?: string
  name?: string
  content: string | unknown[]
  calls?: ConversationToolCall[]
  invalidCalls?: unknown[]
  partial?: boolean
  callFragments?: Array<{ id?: string; name?: string; args?: string; index?: number }>
  resultFor?: string
  resultStatus?: 'success' | 'error'
  resultKind?: 'function' | 'custom' | 'computer'
  resultMetadata?: Record<string, unknown>
  /** Original tool return when the stored model content has been transformed. Never part of a prompt. */
  rawResult?: unknown
  artifact?: unknown
  usage?: ModelUsage
  source?: {
    provider?: string
    contentFormat?: 'portable'
    /** Original provider metadata and extras retain provider-defined keys. */
    metadata: Record<string, unknown>
    extras: Record<string, unknown>
    functionItemIds?: Record<string, unknown>
    customItemIds?: Record<string, unknown>
  }
  context?: {
    imageLimitWarnings?: string[]
    toolRequest?: ToolRequest
    /** Only request-time changes, keyed by tool message ID. Compacted text
     * or the omitted image block positions and their imageLimitWarnings indices. */
    toolInputChanges?: Record<string, string | ToolTextCut | Record<number, number>>
    runId?: unknown
    createdAt?: unknown
    displayText?: unknown
    directionAfterCallIds?: unknown
    skill?: unknown
    reviewScope?: unknown
    reviewReport?: unknown
    summaryId?: unknown
    summary?: boolean
    modelContextKey?: unknown
    requestKey?: unknown
    memoryWriteSource?: { generation: string; recordId: string; documentHashes?: { global: string; project: string } }
    projectRulesReceipt?: unknown
    attachmentProjection?: unknown
    attachmentBlockCount?: unknown
    unrecordedResult?: unknown
    resultWithheld?: boolean
  }
}

export interface ConversationToolCall {
  id?: string
  name: string
  /** Original JSON value; object/schema validation belongs to tool preflight. */
  args: unknown
  kind?: 'function' | 'custom' | 'computer'
  itemId?: unknown
  extensions?: Record<string, unknown>
}

export function conversationRole(message: ConversationMessage): string {
  return message.kind === 'custom' || message.kind === 'other' ? message.role ?? message.kind : message.kind
}
