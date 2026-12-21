import type Database from 'better-sqlite3'
import { originalToolResult } from '../../runtime/toolResultMessage'
import { isToolImageBlock } from '../../runtime/conversationHistory'
import type { ModelProtocol } from '../../shared/types'
import type { AgentActivityDetailResult, AgentContextStatus, AgentRunActivity } from '../../shared/agentTypes'
import { requireModelProtocol } from '../../shared/modelConfig'
import { NativeExecutionStore } from './nativeExecutionStore'
import { directionBatch } from './directionBatch'
import { presentConversationMessage, sentTool, toolInputChange, toolInputDetail } from './conversationPresentation'
import type { ConversationMessage } from '../../runtime/conversationMessage'
import { modelRoundUsage } from '../../providers/modelUsage'
import type { ExecutionMessageRecord } from '../../runtime/executionState'
import { rootActivityEvidence } from '../../runtime/runActivities'
import { RunActivityReader, type ActivityPayloadReader, type ToolDetail } from './runActivityReader'
import { traceReasoningSummary } from '../../runtime/messagePresentation'
import { RunActivityObservations } from './runActivityObservations'
import { decodeExecutionInput } from '../../runtime/executionInput'

/** Reads product projections of native execution records.
 * History positions and activity payloads can retain different body versions;
 * neither reader substitutes the newest body with the same message ID. */
export class NativeMessageReader {
  private readonly store: NativeExecutionStore
  readonly activities: RunActivityReader
  readonly observations: RunActivityObservations

  submittedUserMessage(runId: string) {
    const row = this.database.prepare('SELECT input_json FROM agent_run_input_intents WHERE run_id=?').get(runId) as { input_json: string } | undefined
    const message = row ? decodeExecutionInput(row.input_json) : undefined
    return message ? presentConversationMessage(message.value, message.id) : undefined
  }

  committedDirections(threadId: string, runId: string, messageIds?: readonly string[]) {
    const prefix = `${runId}:direction:`
    const rows = this.database.prepare(`SELECT record_id,message_id FROM agent_message_index WHERE thread_id=? AND run_id=?
      AND substr(message_id,1,?)=? AND (? IS NULL OR message_id IN (SELECT value FROM json_each(?))) ORDER BY position`)
      .all(threadId, runId, prefix.length, prefix, messageIds ? JSON.stringify(messageIds) : null, messageIds ? JSON.stringify(messageIds) : null) as { record_id: string; message_id: string }[]
    return rows.map(row => {
      const record = this.store.readMessageRecord(threadId, row.record_id)
      if (record.id !== row.message_id || record.value.kind !== 'user' || record.value.context?.runId !== runId
        || !Array.isArray(record.value.context?.directionAfterCallIds)) throw new Error('Committed direction has invalid message ownership.')
      return { queuedInputId: record.id.slice(prefix.length), message: this.present(threadId, record) }
    })
  }

  /** Resolve the exact first visible body, never a newer observation or the
   * whole execution history. Only the short display label leaves this reader. */
  roundSummary(threadId: string, runId: string): string {
    const entry = this.database.prepare(`SELECT record_id FROM agent_message_index
      WHERE thread_id=? AND run_id=? AND visible=1 ORDER BY position LIMIT 1`)
      .get(threadId, runId) as { record_id: string } | undefined
    let message = entry ? this.store.readMessageRecord(threadId, entry.record_id).value : undefined
    if (!entry) {
      const intent = this.database.prepare(`SELECT intent.input_json FROM agent_run_input_intents intent
        JOIN agent_runs run ON run.id=intent.run_id WHERE run.id=? AND run.thread_id=?`)
        .get(runId, threadId) as { input_json: string } | undefined
      if (intent) message = decodeExecutionInput(intent.input_json)?.value
    }
    if (message?.kind !== 'user') return ''
    const content = message.context?.displayText ?? message.content
    const text = typeof content === 'string' ? content : Array.isArray(content)
      ? content.find(block => block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')?.text ?? '' : ''
    return text.slice(0, 160).replace(/\s+/g, ' ').trim()
  }

  constructor(private readonly database: Database.Database) {
    this.store = new NativeExecutionStore(database)
    this.observations = new RunActivityObservations(database)
    this.activities = new RunActivityReader(database, {
      usage: (runId, messageId, subagentId) => {
        const source = this.activitySource(runId, subagentId)
        const record = this.payloadRecord(source.threadId, messageId, source.runId)
        return record && modelRoundUsage(record.value)
      },
      model: (runId, modelId, messageId, subagentId) => this.modelPayload(runId, modelId, messageId, subagentId),
      tool: this.toolPayload
    })
  }

  payload(threadId: string, messageId: string) {
    return this.payloadRecord(threadId, messageId)?.value
  }

  displayMessageDetail(threadId: string, runId: string, id: string) {
    if (this.activities.getRun(runId)?.threadId !== threadId) throw new Error('Activity run belongs to another conversation.')
    const record = this.payloadRecord(threadId, id, runId)
    // The first user input lives in the intent until committed. Every committed
    // input, including later queue directions, owns a separate activity body.
    const message = record ? this.present(threadId, record) : this.submittedUserMessage(runId)
    if (!message || message.id !== id) throw new Error('Activity message was not found.')
    return { message }
  }

  private payloadRecord(threadId: string, messageId: string, runId?: string) {
    const row = this.database.prepare('SELECT record_id,run_id FROM agent_message_payloads WHERE thread_id=? AND message_id=?')
      .get(threadId, messageId) as { record_id: string; run_id: string } | undefined
    if (!row) return undefined
    if (runId !== undefined && row.run_id !== runId) throw new Error('Activity payload belongs to another run.')
    const record = this.store.readMessageRecord(threadId, row.record_id)
    if (record.id !== messageId) throw new Error('Activity payload references another message identity.')
    if (runId !== undefined && record.value.context?.runId !== undefined && record.value.context.runId !== runId) {
      throw new Error('Activity body belongs to another run.')
    }
    return record
  }

  private activitySource(runId: string, subagentId?: string) {
    if (subagentId) {
      const child = this.database.prepare('SELECT child_thread_id AS threadId,child_run_id AS runId FROM agent_subagent_calls WHERE id=?')
        .get(subagentId) as { threadId: string; runId: string } | undefined
      if (!child) throw new Error('Activity child does not exist.')
      return child
    }
    const run = this.database.prepare('SELECT thread_id AS threadId FROM agent_runs WHERE id=?').get(runId) as { threadId: string } | undefined
    if (!run) throw new Error('Run does not exist.')
    return { ...run, runId }
  }

  private modelPayload: ActivityPayloadReader['model'] = (runId, modelId, messageId, subagentId) => {
    const source = this.activitySource(runId, subagentId)
    const record = messageId ? this.payloadRecord(source.threadId, messageId, source.runId) : undefined
    const message = record && record.value.kind === 'assistant' ? this.present(source.threadId, record) : undefined
    if (!message) {
      const pending = this.observations.pendingModel(source.runId, modelId) ?? this.observations.pendingModel(runId, modelId)
      return { text: pending?.text ?? '', reasoning: pending?.reasoning ?? '', toolCallIds: pending?.toolCallIds ?? [],
        ...(pending?.imageLimitWarnings?.length ? { imageLimitWarnings: pending.imageLimitWarnings } : {}),
        ...(pending?.recovery ? { recovery: pending.recovery } : {}),
        ...(pending?.reasoningSummary ? { reasoningSummary: pending.reasoningSummary } : {}) }
    }
    const summary = traceReasoningSummary(message.content)
    return {
      ...(message.imageLimitWarnings?.length ? { imageLimitWarnings: message.imageLimitWarnings } : {}),
      text: message?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('') ?? '',
      reasoning: message?.content.flatMap(block => block.type === 'reasoning' ? [block.text] : []).join('') ?? '',
      ...(summary ? { reasoningSummary: summary } : {}),
      toolCallIds: message?.toolCalls?.map(call => call.id) ?? []
    }
  }

  private toolPayload: ActivityPayloadReader['tool'] = (runId, callId, name, subagentId, detail) => {
    const source = this.activitySource(runId, subagentId)
    const link = this.database.prepare('SELECT model_message_id,tool_message_id FROM agent_tool_messages WHERE thread_id=? AND run_id=? AND call_id=?')
      .get(source.threadId, source.runId, callId) as { model_message_id: string | null; tool_message_id: string | null } | undefined
    const argsNeeded = !detail || detail === 'output'
    const model = argsNeeded && link?.model_message_id ? this.payloadRecord(source.threadId, link.model_message_id, source.runId) : undefined
    const index = model?.value.calls?.length ? this.store.readModelCallIds(source.threadId, model).indexOf(callId) : -1
    const requested = model?.value.calls?.[index]
    const pending = this.observations.pendingTool(runId, callId, subagentId)
    const call = { id: callId, name: requested?.name ?? name, args: requested?.args ?? pending?.call.args ?? {} }
    const result = link?.tool_message_id ? this.payloadRecord(source.threadId, link.tool_message_id, source.runId) : undefined
    if (!detail) return { call, output: result ? result.value.content : pending?.output }
    if (!result) return { call, output: pending?.output, toolInputState: 'pending' }
    const output = originalToolResult(result.value)
    return { call, output, ...this.dispatchedTool(source, callId, link?.model_message_id ?? null, model, result, output, detail) }
  }

  private chatImageBatch(threadId: string, runId: string, callerId: string, tool: ConversationMessage,
    sharedImageCallIds: string[], receiver?: ConversationMessage) {
    const rows = this.database.prepare(`SELECT link.tool_message_id AS id, link.call_id, history.record_id, activity.output_json
      FROM agent_tool_messages link
      JOIN execution_messages history ON history.thread_id=link.thread_id AND history.message_id=link.tool_message_id
      JOIN agent_activities activity ON activity.run_id=link.run_id AND activity.activity_key='tool:root:' || link.call_id
      WHERE link.thread_id=? AND link.run_id=? AND link.model_message_id=? ORDER BY history.position`)
      .all(threadId, runId, callerId) as { id: string; call_id: string; record_id: string; output_json: string | null }[]
    const byId = new Map(rows.map(row => [row.id, row]))
    const ids = receiver?.context?.toolRequest?.ids ?? rows.filter(row => row.output_json).map(row => row.id)
    return ids.flatMap(id => {
      const row = byId.get(id)
      if (!row) throw new Error('Dispatched image batch is missing a tool result.')
      const record = id === tool.id ? undefined : this.store.readMessageRecord(threadId, row.record_id)
      if (record && (record.id !== id || record.value.kind !== 'tool')) throw new Error('Invalid tool image batch identity.')
      const original = record?.value ?? tool
      // Only image-bearing results contribute to the shared user message.
      // A retry may restore an omitted image, so check before applying the cut.
      if (!Array.isArray(original.content) || !original.content.some(isToolImageBlock)) return []
      if (!receiver && id !== tool.id) sharedImageCallIds.push(row.call_id)
      const change = receiver ? toolInputChange(receiver.context, id) : JSON.parse(row.output_json!).change
      return [sentTool({ ...original, id }, change)]
    })
  }

  /** The receiving response can belong to a later run removed by an edit.
   * Resolve the binding without loading either message body. */
  toolInputSource(threadId: string, runId: string, callId: string, subagentId?: string) {
    if (subagentId) {
      // The window identifies an ancestor's activity. Its dispatch belongs
      // to the child and is valid only while projected into this run.
      const child = this.database.prepare(`SELECT c.child_thread_id, c.child_run_id FROM agent_activities a
        JOIN agent_subagent_calls c ON c.id=a.parent_subagent_id
        JOIN agent_runs r ON r.id=a.run_id
        WHERE r.thread_id=? AND a.run_id=? AND a.activity_key=? AND a.kind='tool' AND c.id=?`)
        .get(threadId, runId, `tool:${subagentId}:${callId}`, subagentId) as { child_thread_id: string; child_run_id: string } | undefined
      if (!child) return undefined
      threadId = child.child_thread_id
      runId = child.child_run_id
    }
    const next = this.database.prepare(`SELECT m.record_id FROM execution_messages m
      JOIN agent_display_headers h USING(thread_id,message_id)
      WHERE m.thread_id=@threadId AND m.position > (
        SELECT history.position FROM agent_tool_messages link
        JOIN agent_message_payloads p ON p.thread_id=link.thread_id AND p.message_id=link.tool_message_id
        JOIN execution_messages history ON history.thread_id=p.thread_id AND history.message_id=p.message_id AND history.record_id=p.record_id
        WHERE link.thread_id=@threadId AND link.run_id=@runId AND link.call_id=@callId)
      AND json_extract(h.header_json,'$.kind') IN ('assistant','custom') ORDER BY m.position LIMIT 1`)
      .pluck().get({ threadId, runId, callId }) as string | undefined
    if (next) return { next }
    const saved = this.database.prepare("SELECT output_json FROM agent_activities WHERE run_id=? AND activity_key=? AND kind='tool'")
      .pluck().get(runId, `tool:root:${callId}`) as string | null
    return saved ? { saved } : undefined
  }

  private dispatchedTool(source: { threadId: string; runId: string }, callId: string, callerId: string | null,
    model: ExecutionMessageRecord | undefined, result: ExecutionMessageRecord, output: unknown,
    field: ToolDetail): AgentActivityDetailResult {
    const tool = { ...result.value, id: result.id }
    const detail = (protocol: ModelProtocol, change: ReturnType<typeof toolInputChange>, receiver?: ConversationMessage) => {
      const caller = model ?? (protocol === 'openai_responses' && callerId && Array.isArray(tool.content)
        ? this.payloadRecord(source.threadId, callerId, source.runId) : undefined)
      const sharedImageCallIds: string[] = []
      const input = toolInputDetail(field, output, tool, caller?.value, { protocol, change,
        chatBatch: field === 'modelInput' && callerId && receiver?.context?.toolRequest?.ids.length !== 1
          ? () => this.chatImageBatch(source.threadId, source.runId, callerId, tool, sharedImageCallIds, receiver) : undefined })
      return sharedImageCallIds.length ? { ...input, sharedImageCallIds } : input
    }
    const binding = this.toolInputSource(source.threadId, source.runId, callId)
    if (!binding) return { toolInputState: 'pending' }
    if (binding.saved !== undefined) {
      const input = JSON.parse(binding.saved)
      return { toolInputState: 'dispatched', ...detail(requireModelProtocol(input.protocol, 'tool input'), input.change) }
    }
    const receiver = this.store.readMessageRecord(source.threadId, binding.next).value
    const request = receiver.context?.toolRequest
    if (receiver.context?.reviewReport !== undefined || request && !request.ids.includes(result.id)) return { toolInputState: 'unsent' }
    if (!request) return { toolInputState: 'unknown' }
    return detail(request.protocol, toolInputChange(receiver.context, result.id), receiver)
  }

  runMessages(runId: string) { return this.selectedMessages(runId) }

  /** Saved results count even before their parallel batch enters history.
   * Streaming activity and a newer same-ID body are never used as evidence. */
  rootActivityEvidence(runId: string) {
    return this.database.transaction(() => {
      if (!this.database.prepare('SELECT 1 FROM agent_runs WHERE id=?').get(runId)) throw new Error('Run does not exist.')
      return rootActivityEvidence(this.runMessages(runId), runId)
    })()
  }

  private present(threadId: string, record: ExecutionMessageRecord) {
    const message = record.value
    const ids = message.calls?.length ? this.store.readModelCallIds(threadId, record) : undefined
    const result = message.kind === 'tool' ? this.database.prepare(
      'SELECT call_id FROM agent_tool_messages WHERE thread_id=? AND tool_message_id=?'
    ).get(threadId, record.id) as { call_id: string } | undefined : undefined
    const directionIds = message.kind === 'user' && typeof message.context?.runId === 'string'
      && Array.isArray(message.context.directionAfterCallIds) && message.context.directionAfterCallIds.length
      ? directionBatch(this.database, threadId, message.context.runId, record.id)?.callIds : undefined
    const model = message.kind === 'assistant' ? this.database.prepare(`SELECT model.model_id AS id FROM agent_model_activities model
      JOIN agent_model_messages link ON link.run_id=model.run_id AND link.model_id=model.model_id
      JOIN agent_runs run ON run.id=model.run_id WHERE run.thread_id=? AND model.subagent_id IS NULL AND link.message_id=?`)
      .get(threadId, record.id) as { id: string } | undefined : undefined
    return { ...presentConversationMessage({ ...message,
      ...(directionIds ? { context: { ...message.context, directionAfterCallIds: directionIds } } : {}),
      ...(ids ? { calls: message.calls!.map((call, index) => ({ ...call, id: ids[index] })) } : {}),
      ...(result ? { resultFor: result.call_id } : {}) }, record.id), ...(model ? { activityModelId: model.id } : {}) }
  }

  activityMessages(runId: string, activity: AgentRunActivity) {
    if (activity.runId !== runId) throw new Error('Activity belongs to another run.')
    const ids = new Set(activity.models.flatMap(model => !model.subagentId && model.messageId ? [model.messageId] : []))
    const callIds = activity.tools.flatMap(tool => tool.subagentId ? [] : [tool.call.id])
    const links = this.database.prepare(`SELECT model_message_id,tool_message_id FROM agent_tool_messages
      WHERE run_id=? AND call_id IN (SELECT value FROM json_each(?))`).all(runId, JSON.stringify(callIds)) as {
        model_message_id: string | null; tool_message_id: string | null
      }[]
    for (const link of links) {
      if (link.model_message_id) ids.add(link.model_message_id)
      if (link.tool_message_id) ids.add(link.tool_message_id)
    }
    return this.selectedMessages(runId, [...ids])
  }

  private selectedMessages(runId: string, ids?: string[]) {
    const rows = this.database.prepare(`SELECT thread_id,message_id,record_id,body_sequence FROM agent_message_payloads
      WHERE run_id=? AND (? IS NULL OR message_id IN (SELECT value FROM json_each(?))) ORDER BY body_sequence`)
      .all(runId, ids ? JSON.stringify(ids) : null, ids ? JSON.stringify(ids) : null) as {
        thread_id: string; message_id: string; record_id: string; body_sequence: number | null
      }[]
    return rows.map(row => {
      if (!Number.isSafeInteger(row.body_sequence) || row.body_sequence === null || row.body_sequence < 0) throw new Error('Activity message has no committed body order.')
      const record = this.store.readMessageRecord(row.thread_id, row.record_id)
      if (record.id !== row.message_id) throw new Error('Activity payload references another message identity.')
      const message = this.present(row.thread_id, record)
      if (message.runId !== undefined && message.runId !== runId) throw new Error('Activity body belongs to another run.')
      return { ...message, runId }
    })
  }

  window(threadId: string, startIndex?: number, limit = 100) {
    return this.database.transaction(() => {
      if (!this.database.prepare('SELECT 1 FROM agent_threads WHERE id=?').get(threadId)) throw new Error('Conversation does not exist.')
      const committedCount = (this.database.prepare('SELECT COUNT(*) AS count FROM agent_message_index WHERE thread_id=? AND visible=1')
        .get(threadId) as { count: number }).count
      // Submission is durable before runtime preparation finishes. Project that
      // saved input too; the first execution commit consumes the intent atomically.
      const latestRun = this.activities.getLatestRunForThread(threadId)
      const submitted = latestRun ? this.submittedUserMessage(latestRun.id) : undefined
      const totalCount = committedCount + (submitted ? 1 : 0)
      const size = Math.max(0, Math.floor(limit))
      const offset = startIndex === undefined ? Math.max(0, totalCount - size) : Math.min(totalCount, Math.max(0, Math.floor(startIndex)))
      // Preserve the product's explicit-start behavior: the requested suffix
      // is returned in full; limit applies to the default tail window.
      const rows = this.database.prepare(`SELECT entry.record_id,entry.message_id,entry.run_id,
        history.record_id AS history_record_id,history.message_id AS history_message_id,run.thread_id AS owner_thread_id
        FROM agent_message_index entry LEFT JOIN execution_messages history
          ON history.thread_id=entry.thread_id AND history.position=entry.position
        LEFT JOIN agent_runs run ON run.id=entry.run_id
        WHERE entry.thread_id=? AND entry.visible=1 ORDER BY entry.position LIMIT ? OFFSET ?`)
        .all(threadId, startIndex === undefined ? Math.max(0, size - (submitted ? 1 : 0)) : Math.max(0, committedCount - offset), offset) as Array<{
          record_id: string; message_id: string; run_id: string | null;
          history_record_id: string | null; history_message_id: string | null; owner_thread_id: string | null
        }>
      const messages = rows.map(row => {
        if (row.record_id !== row.history_record_id || row.message_id !== row.history_message_id
          || row.run_id !== null && row.owner_thread_id !== threadId) throw new Error('History index differs from the execution history or its owner.')
        const record = this.store.readMessageRecord(threadId, row.record_id)
        if (record.id !== row.message_id || record.value.context?.runId !== undefined && record.value.context.runId !== row.run_id) {
          throw new Error('History index references another message identity or owner.')
        }
        if (record.value.kind !== 'user' && !(record.value.kind === 'assistant' && !record.value.calls?.length)) {
          throw new Error('History index exposes a non-visible execution message.')
        }
        return this.present(threadId, record)
      })
      if (submitted && offset < totalCount && (startIndex !== undefined || size > 0)) messages.push(submitted)
      const status = this.database.prepare('SELECT status_json FROM agent_context_status WHERE thread_id=?').get(threadId) as { status_json: string } | undefined
      return { messages, startIndex: offset, totalCount,
        ...(status ? { contextStatus: JSON.parse(status.status_json) as AgentContextStatus } : {}) }
    })()
  }
}
