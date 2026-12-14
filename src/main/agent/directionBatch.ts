import type Database from 'better-sqlite3'

/** A committed direction follows the nearest tool batch in its own run.
 * Activity payloads retain this order even when context compression removes
 * the original response from execution history. Never match by provider ID. */
export function directionBatch(database: Database.Database, threadId: string, runId: string, messageId: string) {
  const rows = database.prepare(`SELECT batch.body_sequence, binding.call_id FROM (
    SELECT direction.body_sequence, response.record_id, response.thread_id
    FROM agent_message_payloads direction JOIN agent_message_payloads response
      ON response.thread_id=direction.thread_id AND response.run_id=direction.run_id
      AND response.body_sequence<direction.body_sequence
    WHERE direction.thread_id=? AND direction.run_id=? AND direction.message_id=?
      AND EXISTS (SELECT 1 FROM execution_model_calls call WHERE call.thread_id=response.thread_id AND call.record_id=response.record_id)
    ORDER BY response.body_sequence DESC LIMIT 1
  ) batch JOIN execution_model_calls binding ON binding.thread_id=batch.thread_id AND binding.record_id=batch.record_id
    ORDER BY binding.call_index`).all(threadId, runId, messageId) as { body_sequence: number; call_id: string }[]
  if (!rows.length) return undefined
  return { order: rows[0].body_sequence, callIds: rows.map(row => row.call_id) }
}
