import type Database from 'better-sqlite3'
import type { AgentRun, AgentRunStatus, AgentRunActivity, AgentSubagentActivity, AgentModelActivity,
  AgentToolActivity, AgentToolCall, AgentContextSummary, AgentMemoryRecall } from '../../shared/agentTypes'
import { hasMemoryRecallHistory, modelRoundSql, orderedMemoryRecallRows } from './runActivityMetadata'
import type { AgentActivityDetailInput, AgentActivityDetailResult } from '../../shared/agentTypes'
import { decodeExecutionValue } from '../../runtime/executionValue'
import type { ActivityDirectoryItem } from '../../shared/activityDirectory'
import { reasoningPreview } from '../../shared/activityDisplay'
import { isModelStreamActive } from '../../shared/agentActivity'

export type ToolDetail = 'output' | 'hasModelInput' | 'modelInput'
type ToolInputDetail = Pick<AgentActivityDetailResult, 'modelInput' | 'hasModelInput' | 'toolInputState' | 'sharedImageCallIds'>

export interface ActivityPayloadReader {
  usage(runId: string, messageId: string, subagentId?: string): AgentActivityDetailResult['usage']
  model(runId: string, modelId: string, messageId: string | undefined, subagentId?: string): Pick<AgentModelActivity, 'text' | 'reasoning' | 'reasoningSummary' | 'toolCallIds' | 'recovery' | 'imageLimitWarnings'>
  tool(runId: string, callId: string, name: string, subagentId?: string, detail?: ToolDetail): { call: AgentToolCall; output?: unknown } & ToolInputDetail
}

type ActivityRow = {
  run_id: string
  sequence: number
  kind: 'tool' | 'subagent'
  activity_id: string
  parent_subagent_id: string | null
  name: string
  status: 'running' | 'completed'
  output_json: string | null
  approval_interrupt_id: string | null
  approval_action_index: number | null
  subagent_name: string | null
  subagent_key: string | null
  subagent_parent_id: string | null
  subagent_status: AgentSubagentActivity['status'] | null
  subagent_result_text: string | null
  subagent_error: string | null
  subagent_updated_at: string | null
  started_at: string | null
  completed_at: string | null
}

export type SubagentActivityPayload = {
  status: AgentSubagentActivity['status']
  result?: unknown
  error?: string
}

function parseSubagentActivityPayload(value: string | null): SubagentActivityPayload {
  const payload: unknown = value === null ? undefined : JSON.parse(value)
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Stored subagent activity payload is invalid.')
  }
  const record = payload as Record<string, unknown>
  if (
    record.status !== 'running'
    && record.status !== 'interrupted'
    && record.status !== 'completed'
    && record.status !== 'failed'
    && record.status !== 'cancelled'
  ) {
    throw new Error('Stored subagent activity status is invalid.')
  }
  if (record.error !== undefined && typeof record.error !== 'string') {
    throw new Error('Stored subagent activity error is invalid.')
  }
  return {
    status: record.status,
    ...(record.result === undefined ? {} : { result: record.result }),
    ...(record.error === undefined ? {} : { error: record.error })
  }
}

type ModelActivityRow = {
  run_id: string
  model_id: string
  message_id: string | null
  sequence: number
  model_round: number
  subagent_id: string | null
  status: 'running' | 'completed'
  started_at: string
  completed_at: string | null
}

type ActivityRunRow = {
  run_id: string
  run_operation: AgentRun['operation']
  run_status: AgentRunStatus
  run_error: string | null
  run_created_at: string
  run_updated_at: string
}

export type ContextSummaryRow = {
  run_id: string
  summary_id: string
  sequence: number
  status: 'running' | 'completed'
  summary_text: string
  model_content: string
  committed_checkpoint_id: string | null
  cutoff_index: number | null
  activated_after_message_index: number | null
  covered_through_message_id: string | null
  first_preserved_message_id: string | null
  input_tokens_before: number | null
  input_tokens_after: number | null
  created_at: string
}

type MemoryRecallRow = {
  run_id: string
  recall_id: string
  sequence: number
  query: string
  prompt_text: string
  memory_count: number
  agent_name: string | null
  created_at: string
}

export function contextSummaryFromRow(row: ContextSummaryRow): AgentContextSummary {
  return {
    id: row.summary_id,
    sequence: row.sequence,
    status: row.status,
    summaryText: row.summary_text,
    activatedAfterMessageIndex: row.activated_after_message_index ?? undefined,
    coveredThroughMessageId: row.covered_through_message_id ?? undefined,
    firstPreservedMessageId: row.first_preserved_message_id ?? undefined,
    inputTokensBefore: row.input_tokens_before ?? undefined,
    inputTokensAfter: row.input_tokens_after ?? undefined,
    createdAt: row.created_at
  }
}

function memoryRecallFromRow(row: MemoryRecallRow): AgentMemoryRecall {
  return {
    id: row.recall_id,
    sequence: row.sequence,
    query: row.query,
    promptText: row.prompt_text,
    memoryCount: row.memory_count,
    agentName: row.agent_name ?? undefined,
    createdAt: row.created_at
  }
}


/** Product timeline queries over native message projections.
 * Payload ownership and decoding belong to the supplied message reader. */
export class RunActivityReader {
  private readonly hasMemoryRecallHistory: boolean
  constructor(private readonly database: Database.Database, private readonly payload: ActivityPayloadReader) {
    this.hasMemoryRecallHistory = hasMemoryRecallHistory(database)
  }

  private requireThread(threadId: string): void {
    if (!this.database.prepare('SELECT 1 FROM agent_threads WHERE id=?').get(threadId)) throw new Error(`Thread ${threadId} was not found.`)
  }

  getRun(runId: string): AgentRun | null {
    const row = this.database.prepare('SELECT id,thread_id,operation,status,created_at,updated_at,error FROM agent_runs WHERE id=?').get(runId) as {
      id: string; thread_id: string; operation: AgentRun['operation']; status: AgentRunStatus; created_at: string; updated_at: string; error: string | null
    } | undefined
    if (!row) return null
    const backgroundCleanup = this.readBackgroundCleanup(runId)
    return { id: row.id, threadId: row.thread_id, operation: row.operation, status: row.status,
      createdAt: row.created_at, updatedAt: row.updated_at, error: row.error ?? undefined, ...(backgroundCleanup ? { backgroundCleanup } : {}) }
  }

  getLatestRunForThread(threadId: string): AgentRun | null {
    this.requireThread(threadId)
    const row = this.database.prepare('SELECT id FROM agent_runs WHERE thread_id=? ORDER BY rowid DESC LIMIT 1').get(threadId) as { id: string } | undefined
    return row ? this.getRun(row.id) : null
  }

  getRunBySubmissionId(submissionId: string): AgentRun | null {
    const row = this.database.prepare('SELECT id FROM agent_runs WHERE submission_id=?').get(submissionId) as { id: string } | undefined
    return row ? this.getRun(row.id) : null
  }

  private requireRun(runId: string) {
    const run = this.getRun(runId)
    if (!run) throw new Error(`Run ${runId} was not found.`)
    return run
  }

  private readBackgroundCleanup(runId: string): AgentRun['backgroundCleanup'] {
    return this.database.prepare('SELECT status, report FROM agent_run_background_cleanup WHERE run_id=?').get(runId) as AgentRun['backgroundCleanup']
  }

  getActivitiesForRuns(threadId: string, runIds: string[], options: { includeUnanchored?: number; displayOnly?: boolean } = {}): AgentRunActivity[] {
    const selected = new Set(runIds)
    if (options.includeUnanchored) {
      for (const row of this.database.prepare(`SELECT id FROM agent_runs WHERE thread_id=? AND operation='compression'
        ORDER BY sequence DESC LIMIT ?`).all(threadId,options.includeUnanchored) as Array<{id:string}>) selected.add(row.id)
    }
    return this.readActivities(threadId, [...selected], { displayOnly: options.displayOnly })
  }

  getRunActivity(runId: string): AgentRunActivity|undefined {
    const run = this.getRun(runId)
    return run ? this.readActivities(run.threadId, [runId], { includeMemoryHistory: true })[0] : undefined
  }

  getRunActivityWindow(runId: string, options: { beforeSequence?: number; displayOnly?: boolean } = {}): AgentRunActivity {
    const run = this.requireRun(runId)
    const before = options.beforeSequence ?? Number.MAX_SAFE_INTEGER
    if (!Number.isSafeInteger(before) || before < 0) throw new Error('The activity window cursor is invalid.')
    return this.readActivities(run.threadId, [runId], { beforeSequence: before, displayOnly: options.displayOnly })[0]
  }

  getDisplayDetail(input: AgentActivityDetailInput): AgentActivityDetailResult {
    const run = this.requireRun(input.runId)
    if (run.threadId !== input.threadId) throw new Error('Activity run belongs to another conversation.')
    if (input.kind === 'model' && input.field === 'usage') {
      const row = this.database.prepare(`SELECT message.message_id FROM agent_model_activities model
        LEFT JOIN agent_model_messages message ON message.run_id=model.run_id AND message.model_id=model.model_id
        WHERE model.run_id=? AND model.model_id=? AND model.subagent_id IS ?`)
        .get(input.runId, input.id, input.subagentId ?? null) as { message_id: string | null } | undefined
      if (row) return { usage: row.message_id ? this.payload.usage(input.runId, row.message_id, input.subagentId) : undefined }
    } else if (input.kind === 'model' && input.field === 'reasoningPreview') {
      // A delayed preview request must never load a committed message or count past rounds.
      const row = this.database.prepare(`SELECT model.status, child.status AS childStatus FROM agent_model_activities model
        LEFT JOIN agent_subagent_calls child ON child.id=model.subagent_id
        WHERE model.run_id=? AND model.model_id=? AND model.subagent_id IS ?`)
        .get(input.runId, input.id, input.subagentId ?? null) as {
          status: AgentModelActivity['status']; childStatus: AgentSubagentActivity['status'] | null
        } | undefined
      if (row) {
        const live = isModelStreamActive(run.status, { status: row.status, subagentId: input.subagentId }, row.childStatus)
          ? this.payload.model(input.runId, input.id, undefined, input.subagentId) : undefined
        return { reasoningPreview: live ? reasoningPreview(live.reasoning, input.previewFrom) : [] }
      }
    } else if (input.kind === 'model') {
      const model = this.getModelActivity(input.runId, input.id)
      if (model && model.subagentId === input.subagentId) return { text: model.text, reasoning: model.reasoning, ...(model.imageLimitWarnings?.length ? { imageLimitWarnings: model.imageLimitWarnings } : {}) }
    } else if (input.kind === 'tool') {
      const field = input.field === 'hasModelInput' || input.field === 'modelInput' ? input.field : 'output'
      const tool = this.getToolActivity(input.runId, input.id, input.subagentId, field)
      if (tool) return { ...(field === 'output' ? { args: tool.call.args, output: tool.output,
        ...(tool.hasModelInput === undefined ? {} : { hasModelInput: tool.hasModelInput }) } : { [field]: tool[field] }),
        ...(tool.toolInputState ? { toolInputState: tool.toolInputState } : {}),
        ...(tool.sharedImageCallIds ? { sharedImageCallIds: tool.sharedImageCallIds } : {}) }
    } else if (input.kind === 'subagent') {
      const child = this.subagentRecord(input.runId, input.id)
      if (child) return { result: child.result, error: child.error }
    } else if (input.kind === 'summary' || (input.kind === 'memory' && this.hasMemoryRecallHistory)) {
      const query = input.kind === 'summary'
        ? 'SELECT summary_text AS text FROM agent_context_summaries WHERE run_id=? AND summary_id=?'
        : 'SELECT prompt_text AS text FROM agent_memory_recalls WHERE run_id=? AND recall_id=?'
      const result = this.database.prepare(query).get(input.runId, input.id) as { text: string } | undefined
      if (result) return result
    }
    throw new Error('Activity detail was not found.')
  }

  getModelActivity(runId: string, modelId: string, knownRound?: number): AgentModelActivity | undefined {
    const row = this.database.prepare(`
      SELECT model.run_id, model.model_id, message.message_id, model.sequence, ${knownRound === undefined ? modelRoundSql : '@round'} AS model_round,
        model.subagent_id, model.status, timing.started_at, timing.completed_at
      FROM agent_model_activities model
      JOIN agent_activity_timing timing ON timing.run_id = model.run_id
        AND timing.activity_key = 'model:' || model.model_id
      LEFT JOIN agent_model_messages message ON message.run_id = model.run_id AND message.model_id = model.model_id
      WHERE model.run_id = @runId AND model.model_id = @modelId
    `).get({ runId, modelId, ...(knownRound === undefined ? {} : { round: knownRound }) }) as ModelActivityRow | undefined
    return row ? {
      id: row.model_id, messageId: row.message_id ?? undefined, sequence: row.sequence, round: row.model_round,
      status: row.status, subagentId: row.subagent_id ?? undefined,
      ...this.payload.model(runId, modelId, row.message_id ?? undefined, row.subagent_id ?? undefined),
      startedAt: row.started_at ?? undefined, completedAt: row.completed_at ?? undefined
    } : undefined
  }

  /** The activity owns child identity even when it has no directory entry.
   * Only the optional delegation needs the directory's display projection. */
  getSubagentHeader(runId: string, subagentId: string): AgentSubagentActivity | undefined {
    const child = this.subagentRecord(runId, subagentId, true)
    if (!child) return
    const json = this.database.prepare('SELECT item_json FROM agent_display_items WHERE run_id=? AND agent_id=? AND item_key=?')
      .pluck().get(runId, child.parentSubagentId ?? '', `subagent:${subagentId}`) as string | undefined
    if (json !== undefined) {
      const entry = JSON.parse(json) as ActivityDirectoryItem
      if (entry.type !== 'entry' || entry.item.type !== 'subagent' || entry.item.subagent.id !== subagentId) {
        throw new Error('Subagent display entry belongs to another activity.')
      }
      child.delegation = entry.item.subagent.delegation
    }
    return { ...child, detailsDeferred: true, activityCounts: this.subagentCounts(runId, subagentId) }
  }

  private subagentCounts(runId: string, subagentId: string) {
    return this.database.prepare(`SELECT
      (SELECT COUNT(*) FROM agent_model_activities WHERE run_id=@runId AND subagent_id=@subagentId) AS modelCount,
      (SELECT COUNT(*) FROM agent_activities WHERE run_id=@runId AND kind='tool' AND parent_subagent_id=@subagentId) AS toolCount,
      (SELECT COUNT(*) FROM agent_activities WHERE run_id=@runId AND kind='subagent' AND parent_subagent_id=@subagentId) AS subagentCount,
      (SELECT MAX(sequence) FROM (SELECT sequence FROM agent_model_activities WHERE run_id=@runId UNION ALL SELECT sequence FROM agent_activities WHERE run_id=@runId)) AS lastSequence`)
      .get({ runId, subagentId }) as NonNullable<AgentSubagentActivity['activityCounts']>
  }

  private subagentRecord(runId: string, subagentId: string, displayOnly = false): AgentSubagentActivity | undefined {
    const row = this.database.prepare(`
      SELECT activity.activity_id, activity.name, activity.sequence, activity.parent_subagent_id, activity.output_json,
        timing.started_at, timing.completed_at, call.agent_name AS subagent_name, json_extract(call.config_json,'$.key') AS subagent_key, call.status AS subagent_status,
        call.parent_subagent_id AS subagent_parent_id, ${displayOnly ? 'NULL' : 'call.result_text'} AS subagent_result_text,
        ${displayOnly ? 'substr(call.error,1,240)' : 'call.error'} AS subagent_error, call.updated_at AS subagent_updated_at
      FROM agent_activities activity LEFT JOIN agent_activity_timing timing
        ON timing.run_id = activity.run_id AND timing.activity_key = activity.activity_key
      LEFT JOIN agent_subagent_calls call ON call.id = activity.activity_id
      WHERE activity.run_id = ? AND activity.activity_key = ? AND activity.kind = 'subagent' AND activity.activity_id = ?
    `).get(runId, `subagent:${subagentId}`, subagentId) as ActivityRow | undefined
    if (!row) return undefined
    const projected = parseSubagentActivityPayload(row.output_json)
    const status = row.subagent_status ?? projected.status
    const result = row.subagent_status ? row.subagent_result_text ?? undefined : projected.result
    const error = row.subagent_status ? row.subagent_error ?? undefined : projected.error
    return {
      id: subagentId, name: row.subagent_name ?? row.name, resourceKey: row.subagent_key ?? undefined, sequence: row.sequence, status,
      parentSubagentId: (row.subagent_status ? row.subagent_parent_id : row.parent_subagent_id) ?? undefined,
      ...(displayOnly || result === undefined ? {} : { result }), ...(error === undefined ? {} : { error }),
      startedAt: row.started_at ?? undefined,
      completedAt: status === 'running' || status === 'interrupted' ? undefined : row.completed_at ?? row.subagent_updated_at ?? undefined
    }
  }

  getSubagentActivity(runId: string, subagentId: string): AgentSubagentActivity | undefined {
    const record = this.subagentRecord(runId, subagentId)
    if (!record) return undefined
    const parent = this.database.prepare('SELECT parent_run_id FROM agent_subagent_calls WHERE id=?').get(subagentId) as { parent_run_id: string } | undefined
    let delegation: AgentToolActivity | undefined
    if (parent) for (const effect of this.database.prepare("SELECT call_id,resources_value FROM execution_effects WHERE run_id=? AND tool_name='start_subagent'").iterate(parent.parent_run_id) as Iterable<{ call_id: string; resources_value: Uint8Array }>) {
      const resources = decodeExecutionValue(effect.resources_value) as { subagent?: string }
      if (resources.subagent === subagentId) {
        delegation = this.getToolActivity(runId, effect.call_id, record.parentSubagentId)
        break
      }
    }
    return { ...record, delegation, activityCounts: this.subagentCounts(runId, subagentId) }
  }

  listRootToolActivityIds(runId: string, status: 'running' | 'completed'): string[] {
    return (this.database.prepare(`SELECT activity_id FROM agent_activities
      WHERE run_id = ? AND kind = 'tool' AND parent_subagent_id IS NULL AND status = ?
        AND (status = 'running' OR EXISTS (SELECT 1 FROM agent_tool_messages tool
          WHERE tool.run_id = agent_activities.run_id AND tool.call_id = agent_activities.activity_id
            AND tool.tool_message_id IS NOT NULL)) ORDER BY sequence`)
      .all(runId, status) as Array<{ activity_id: string }>).map((row) => row.activity_id)
  }

  getRunProcessActivity(runId: string) {
    const count = this.database.prepare(`SELECT
      (SELECT COUNT(*) FROM agent_model_activities WHERE run_id = ? AND subagent_id IS NULL) AS models,
      (SELECT COUNT(*) FROM agent_activities WHERE run_id = ? AND kind = 'tool' AND parent_subagent_id IS NULL) AS tools
    `).get(runId, runId) as { models: number; tools: number }
    const latest = this.database.prepare(`SELECT model_id FROM agent_model_activities
      WHERE run_id = ? AND subagent_id IS NULL ORDER BY sequence DESC LIMIT 1`).get(runId) as { model_id: string } | undefined
    return {
      modelRounds: count.models, toolCalls: count.tools,
      latestModel: latest ? this.getModelActivity(runId, latest.model_id) : undefined,
      activeTools: this.listRootToolActivityIds(runId, 'running')
        .flatMap((callId) => this.getToolActivity(runId, callId) ?? [])
    }
  }

  getMessageActivitySequence(runId: string, messageId: string): number | undefined {
    const row = this.database.prepare(`
      SELECT model.sequence FROM agent_model_activities model JOIN agent_model_messages message
        ON message.run_id = model.run_id AND message.model_id = model.model_id
      WHERE model.run_id = ? AND model.subagent_id IS NULL AND message.message_id = ?
      UNION ALL
      SELECT activity.sequence FROM agent_activities activity JOIN agent_tool_messages tool
        ON tool.run_id = activity.run_id AND tool.call_id = activity.activity_id
      WHERE activity.run_id = ? AND activity.kind = 'tool' AND activity.parent_subagent_id IS NULL
        AND tool.tool_message_id = ? LIMIT 1
    `).get(runId, messageId, runId, messageId) as { sequence: number } | undefined
    return row?.sequence
  }

  getToolActivity(runId: string, callId: string, subagentId?: string, detail?: ToolDetail): (AgentToolActivity & ToolInputDetail) | undefined {
    const row = this.database.prepare(`
      SELECT activity.sequence, activity.name, activity.status,
        timing.started_at, timing.completed_at,
        approval.interrupt_id AS approval_interrupt_id,
        approval.action_index AS approval_action_index
      FROM agent_activities activity
      LEFT JOIN agent_activity_timing timing
        ON timing.run_id = activity.run_id AND timing.activity_key = activity.activity_key
      LEFT JOIN agent_tool_approvals approval
        ON approval.run_id = activity.run_id AND approval.activity_key = activity.activity_key
      WHERE activity.run_id = ? AND activity.activity_key = ? AND activity.kind = 'tool'
    `).get(runId, `tool:${subagentId ?? 'root'}:${callId}`) as Pick<ActivityRow,
      'sequence' | 'name' | 'status' | 'started_at' | 'completed_at' | 'approval_interrupt_id' | 'approval_action_index'> | undefined
    if (!row) return undefined
    return {
      ...this.payload.tool(runId, callId, row.name, subagentId, detail),
      sequence: row.sequence,
      status: row.status,
      subagentId,
      startedAt: row.started_at ?? undefined,
      completedAt: row.status === 'completed' ? row.completed_at ?? undefined : undefined,
      ...(row.approval_interrupt_id !== null && row.approval_action_index !== null
        ? { approval: { status: 'pending_approval' as const, interruptId: row.approval_interrupt_id, actionIndex: row.approval_action_index } }
        : {})
    }
  }

  getActivitiesForThread(threadId: string): AgentRunActivity[] {
    return this.readActivities(threadId, undefined, { includeMemoryHistory: true })
  }

  private readActivities(threadId: string, runIds?: string[], options: {
    beforeSequence?: number; includeMemoryHistory?: boolean; displayOnly?: boolean
  } = {}): AgentRunActivity[] {
    const { beforeSequence = Number.MAX_SAFE_INTEGER } = options
    const includeMemoryHistory = options.includeMemoryHistory && this.hasMemoryRecallHistory
    this.requireThread(threadId)
    const runRows = this.database.prepare(`
      SELECT
        run.id AS run_id,
        run.operation AS run_operation,
        run.status AS run_status,
        run.error AS run_error,
        run.created_at AS run_created_at,
        run.updated_at AS run_updated_at
      FROM agent_runs run
      WHERE run.thread_id = @threadId AND (@runIds IS NULL OR run.id IN (SELECT value FROM json_each(@runIds)))
      ORDER BY run.rowid ASC
    `).all({threadId,runIds:runIds === undefined ? null : JSON.stringify(runIds)}) as ActivityRunRow[]
    const runs = new Map<string, AgentRunActivity>(runRows.map((row) => [
      row.run_id,
      {
        runId: row.run_id,
        operation: row.run_operation,
        status: row.run_status,
        error: row.run_error ?? undefined,
        backgroundCleanup: this.readBackgroundCleanup(row.run_id),
        createdAt: row.run_created_at,
        updatedAt: row.run_updated_at,
        models: [],
        tools: [],
        subagents: []
      }
    ]))
    const windows = runRows.map((run) => {
      const source = `SELECT sequence FROM agent_activities WHERE run_id=@runId
        UNION ALL SELECT sequence FROM agent_model_activities WHERE run_id=@runId
        UNION ALL SELECT sequence FROM agent_context_summaries WHERE run_id=@runId
        ${includeMemoryHistory ? `UNION ALL SELECT sequence FROM ${orderedMemoryRecallRows} WHERE run_id=@runId` : ''}`
      const scope = { runId: run.run_id }
      const candidates = this.database.prepare(`SELECT sequence FROM (${source})
        WHERE sequence < @before ORDER BY sequence DESC LIMIT 101`).all({ ...scope, before: beforeSequence }) as Array<{ sequence: number }>
      const selected = candidates.slice(0, 100)
      const total = this.database.prepare(`SELECT count(*) AS count FROM (${source})`).get(scope) as { count: number }
      const start = selected.at(-1)?.sequence ?? beforeSequence
      runs.get(run.run_id)!.activityWindow = {
        startSequence: selected.length ? start : null, endSequence: selected[0]?.sequence ?? null,
        totalCount: total.count, hasEarlier: candidates.length > selected.length
      }
      return { runId: run.run_id, start, before: beforeSequence }
    })
    const windowParameters = { threadId, runIds: runIds === undefined ? null : JSON.stringify(runIds), windows: JSON.stringify(windows) }
    // Active runs still need normalization against their durable evidence.
    // Finished runs already have counts, final reply and a separate detail directory.
    const detailWindows = options.displayOnly ? windows.filter(({ runId }) => {
      const status = runs.get(runId)!.status
      return status === 'running' || status === 'interrupted'
    }) : windows
    const detailParameters = detailWindows === windows ? windowParameters : { ...windowParameters, windows: JSON.stringify(detailWindows) }
    const rows = this.database.prepare(`
      SELECT
        activity.run_id,
        activity.sequence,
        activity.kind,
        activity.activity_id,
        activity.parent_subagent_id,
        activity.name,
        activity.status,
        CASE WHEN activity.kind='subagent' THEN activity.output_json END AS output_json,
        approval.interrupt_id AS approval_interrupt_id,
        approval.action_index AS approval_action_index,
        subagent.agent_name AS subagent_name,
        json_extract(subagent.config_json,'$.key') AS subagent_key,
        subagent.parent_subagent_id AS subagent_parent_id,
        subagent.status AS subagent_status,
        subagent.result_text AS subagent_result_text,
        subagent.error AS subagent_error,
        subagent.updated_at AS subagent_updated_at,
        timing.started_at,
        timing.completed_at
      FROM agent_activities activity
      INNER JOIN agent_runs run ON run.id = activity.run_id
      INNER JOIN json_each(@windows) page_window ON json_extract(page_window.value, '$.runId')=run.id
        AND activity.sequence >= json_extract(page_window.value, '$.start')
        AND activity.sequence < json_extract(page_window.value, '$.before')
      LEFT JOIN agent_activity_timing timing
        ON timing.run_id = activity.run_id
        AND timing.activity_key = activity.activity_key
      LEFT JOIN agent_tool_approvals approval
        ON approval.run_id = activity.run_id
        AND approval.activity_key = activity.activity_key
      LEFT JOIN agent_subagent_calls subagent
        ON activity.kind = 'subagent'
        AND subagent.id = activity.activity_id
      WHERE run.thread_id = @threadId AND (@runIds IS NULL OR run.id IN (SELECT value FROM json_each(@runIds)))
      ORDER BY run.rowid ASC, activity.sequence ASC
    `).all(detailParameters) as ActivityRow[]

    for (const row of rows) {
      const run = runs.get(row.run_id)
      if (!run) throw new Error(`Activity run ${row.run_id} was not loaded.`)
      if (row.kind === 'tool') {
        run.tools.push({
          ...this.payload.tool(row.run_id,row.activity_id,row.name,row.parent_subagent_id ?? undefined),
          sequence: row.sequence,
          status: row.status,
          ...(row.approval_interrupt_id !== null && row.approval_action_index !== null
            ? {
                approval: {
                  status: 'pending_approval' as const,
                  interruptId: row.approval_interrupt_id,
                  actionIndex: row.approval_action_index
                }
              }
            : {}),
          subagentId: row.parent_subagent_id ?? undefined,
          startedAt: row.started_at ?? undefined,
          completedAt: row.completed_at ?? undefined
        })
      } else {
        const projected = parseSubagentActivityPayload(row.output_json)
        const status = row.subagent_status ?? projected.status
        const result = row.subagent_status
          ? row.subagent_result_text ?? undefined
          : projected.result
        const error = row.subagent_status
          ? row.subagent_error ?? undefined
          : projected.error
        const terminal = status === 'completed' || status === 'failed' || status === 'cancelled'
        run.subagents.push({
          id: row.activity_id,
          name: row.subagent_name ?? row.name,
          resourceKey: row.subagent_key ?? undefined,
          sequence: row.sequence,
          status,
          parentSubagentId: row.subagent_status
            ? row.subagent_parent_id ?? undefined
            : row.parent_subagent_id ?? undefined,
          ...(result === undefined ? {} : { result }),
          ...(error === undefined ? {} : { error }),
          startedAt: row.started_at ?? undefined,
          completedAt: terminal
            ? row.completed_at ?? row.subagent_updated_at ?? undefined
            : undefined
        })
      }
    }

    const modelRows = this.database.prepare(`
      SELECT
        model.run_id,
        model.model_id,
        message.message_id,
        model.sequence,
        ${modelRoundSql} AS model_round,
        model.subagent_id,
        model.status,
        timing.started_at,
        timing.completed_at
      FROM agent_model_activities model
      INNER JOIN agent_runs run ON run.id = model.run_id
      INNER JOIN json_each(@windows) page_window ON json_extract(page_window.value, '$.runId')=run.id
        AND model.sequence >= json_extract(page_window.value, '$.start')
        AND model.sequence < json_extract(page_window.value, '$.before')
      INNER JOIN agent_activity_timing timing
        ON timing.run_id = model.run_id
        AND timing.activity_key = 'model:' || model.model_id
      LEFT JOIN agent_model_messages message
        ON message.run_id = model.run_id
        AND message.model_id = model.model_id
      WHERE run.thread_id = @threadId AND (@runIds IS NULL OR run.id IN (SELECT value FROM json_each(@runIds)))
      ORDER BY run.rowid ASC, model.sequence ASC
    `).all(detailParameters) as ModelActivityRow[]
    for (const row of modelRows) {
      const run = runs.get(row.run_id)
      if (!run) throw new Error(`Model activity run ${row.run_id} was not loaded.`)
      run.models.push({
        id: row.model_id,
        messageId: row.message_id ?? undefined,
        sequence: row.sequence,
        status: row.status,
        subagentId: row.subagent_id ?? undefined,
        round: row.model_round,
        ...this.payload.model(row.run_id,row.model_id,row.message_id ?? undefined,row.subagent_id ?? undefined),
        startedAt: row.started_at ?? undefined,
        completedAt: row.completed_at ?? undefined
      })
    }

    const memoryRecallRows = includeMemoryHistory ? this.database.prepare(`
      SELECT
        recall.run_id,
        recall.recall_id,
        recall.sequence,
        recall.query,
        recall.prompt_text,
        recall.memory_count,
        recall.agent_name,
        recall.created_at
      FROM ${orderedMemoryRecallRows} recall
      INNER JOIN agent_runs run ON run.id = recall.run_id
      INNER JOIN json_each(@windows) page_window ON json_extract(page_window.value, '$.runId')=run.id
        AND recall.sequence >= json_extract(page_window.value, '$.start')
        AND recall.sequence < json_extract(page_window.value, '$.before')
      WHERE run.thread_id = @threadId AND (@runIds IS NULL OR run.id IN (SELECT value FROM json_each(@runIds)))
      ORDER BY run.rowid ASC, recall.sequence ASC
    `).all(windowParameters) as MemoryRecallRow[] : []
    for (const row of memoryRecallRows) {
      const run = runs.get(row.run_id)
      if (!run) throw new Error(`Memory recall run ${row.run_id} was not loaded.`)
      const recalls = run.memoryRecalls ?? []
      recalls.push(memoryRecallFromRow(row))
      run.memoryRecalls = recalls
    }

    const summaryRows = this.database.prepare(`
      SELECT
        summary.run_id,
        summary.summary_id,
        summary.sequence,
        summary.status,
        ${options.displayOnly ? "''" : 'summary.summary_text'} AS summary_text,
        summary.activated_after_message_index,
        summary.covered_through_message_id,
        summary.first_preserved_message_id,
        summary.input_tokens_before,
        summary.input_tokens_after,
        summary.created_at
      FROM agent_context_summaries summary
      INNER JOIN agent_runs run ON run.id = summary.run_id
      INNER JOIN json_each(@windows) page_window ON json_extract(page_window.value, '$.runId')=run.id
        AND summary.sequence >= json_extract(page_window.value, '$.start')
        AND summary.sequence < json_extract(page_window.value, '$.before')
      WHERE run.thread_id = @threadId AND (@runIds IS NULL OR run.id IN (SELECT value FROM json_each(@runIds)))
      ORDER BY run.rowid ASC, summary.sequence ASC
    `).all(windowParameters) as ContextSummaryRow[]
    for (const row of summaryRows) {
      const run = runs.get(row.run_id)
      if (!run) throw new Error(`Context summary run ${row.run_id} was not loaded.`)
      const summaries = run.summaries ?? []
      const summary = contextSummaryFromRow(row)
      if (options.displayOnly && summary.firstPreservedMessageId && run.status !== 'running' && run.status !== 'interrupted') {
        const sequence = this.getMessageActivitySequence(run.runId, summary.firstPreservedMessageId)
        const start = run.activityWindow?.startSequence
        if (sequence !== undefined && start != null && sequence >= start && sequence < beforeSequence) summary.firstPreservedActivitySequence = sequence
      }
      summaries.push(summary)
      run.summaries = summaries
    }
    for (const run of runs.values()) {
      const counts = this.database.prepare(`SELECT
        (SELECT COUNT(*) FROM agent_model_activities WHERE run_id=@id AND subagent_id IS NULL) AS modelCount,
        (SELECT COUNT(*) FROM agent_activities WHERE run_id=@id AND kind='tool' AND parent_subagent_id IS NULL) AS toolCount,
        (SELECT COUNT(*) FROM agent_activities WHERE run_id=@id AND kind='subagent' AND parent_subagent_id IS NULL) AS subagentCount,
        (SELECT MAX(sequence) FROM (SELECT sequence FROM agent_model_activities WHERE run_id=@id UNION ALL SELECT sequence FROM agent_activities WHERE run_id=@id)) AS lastSequence`)
        .get({ id: run.runId }) as { modelCount: number; toolCount: number; subagentCount: number; lastSequence: number | null }
      const final = run.status === 'completed' ? this.database.prepare(`SELECT message.message_id AS id FROM agent_model_activities model
        JOIN agent_model_messages message ON message.run_id=model.run_id AND message.model_id=model.model_id
        WHERE model.run_id=? AND model.subagent_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM agent_model_activities later WHERE later.run_id=model.run_id AND later.subagent_id IS NULL AND later.sequence>model.sequence)
          AND NOT EXISTS (SELECT 1 FROM agent_activities later WHERE later.run_id=model.run_id AND later.parent_subagent_id IS NULL AND later.sequence>model.sequence)
          AND NOT EXISTS (SELECT 1 FROM agent_tool_messages tool WHERE tool.run_id=model.run_id AND tool.model_message_id=message.message_id)
        ORDER BY model.sequence DESC LIMIT 1`).get(run.runId) as { id: string } | undefined : undefined
      run.display = { ...counts, lastSequence: counts.lastSequence ?? -1, finalMessageId: final?.id }
      const seeds = [...run.models.flatMap((model) => model.subagentId ? [model.subagentId] : []),
        ...run.tools.flatMap((tool) => tool.subagentId ? [tool.subagentId] : []), ...run.subagents.map((subagent) => subagent.id)]
      const headers = this.database.prepare(`
        WITH RECURSIVE needed(id) AS (
          SELECT value FROM json_each(@seeds)
          UNION
          SELECT activity.activity_id FROM agent_activities activity
          LEFT JOIN agent_subagent_calls call ON call.id=activity.activity_id
          WHERE activity.run_id=@runId AND activity.kind='subagent'
            AND COALESCE(call.status,json_extract(activity.output_json,'$.status')) IN ('running','interrupted')
          UNION
          SELECT COALESCE(call.parent_subagent_id,activity.parent_subagent_id)
          FROM agent_activities activity JOIN needed ON needed.id=activity.activity_id
          LEFT JOIN agent_subagent_calls call ON call.id=activity.activity_id
          WHERE activity.run_id=@runId AND activity.kind='subagent'
            AND COALESCE(call.parent_subagent_id,activity.parent_subagent_id) IS NOT NULL
        )
        SELECT activity.activity_id AS id,COALESCE(call.agent_name,activity.name) AS name,activity.sequence,json_extract(call.config_json,'$.key') AS resourceKey,
          COALESCE(call.status,json_extract(activity.output_json,'$.status')) AS status,
          COALESCE(call.parent_subagent_id,activity.parent_subagent_id) AS parentId,
          timing.started_at AS startedAt,COALESCE(timing.completed_at,call.updated_at) AS completedAt
        FROM agent_activities activity JOIN needed ON needed.id=activity.activity_id
        LEFT JOIN agent_activity_timing timing ON timing.run_id=activity.run_id AND timing.activity_key=activity.activity_key
        LEFT JOIN agent_subagent_calls call ON call.id=activity.activity_id
        WHERE activity.run_id=@runId AND activity.kind='subagent'
        ORDER BY activity.sequence
      `).all({ runId: run.runId, seeds: JSON.stringify(seeds) }) as Array<{
        id: string; name: string; sequence: number; status: AgentSubagentActivity['status']; resourceKey: string | null;
        parentId: string | null; startedAt: string; completedAt: string | null
      }>
      const selected = new Set(run.subagents.map((subagent) => subagent.id))
      for (const header of headers) if (!selected.has(header.id)) run.subagents.push({
        id: header.id, name: header.name, resourceKey: header.resourceKey ?? undefined, sequence: header.sequence, status: header.status,
        parentSubagentId: header.parentId ?? undefined, startedAt: header.startedAt,
        completedAt: header.status === 'running' || header.status === 'interrupted' ? undefined : header.completedAt ?? undefined,
        detailsDeferred: true
      })
      run.subagents.sort((left, right) => left.sequence - right.sequence)
    }
    return [...runs.values()]
  }

}
