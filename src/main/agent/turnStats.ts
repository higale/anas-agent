import { z } from 'zod'
import type { TurnTotals } from '../../runtime/turnStats'

const count = z.int().nonnegative()
const ms = z.number().nonnegative()
const storedTotals = z.object({
  run_id: z.string().min(1), model_calls: count.positive(), model_ms: ms, tool_calls: count, tool_ms: ms,
  first_count: count, first_ms: ms, timed_tokens: count, output_ms: ms, usage_calls: count,
  usage: z.object({
    input_tokens: count, output_tokens: count, total_tokens: count.positive(),
    cache_read_tokens: count.optional(), cache_creation_tokens: count.optional(), reasoning_tokens: count.optional()
  }).optional()
}).refine(t => t.first_count <= t.model_calls && t.usage_calls <= t.model_calls && !!t.usage === (t.usage_calls > 0)
  && (t.first_count > 0 || t.first_ms === 0) && (t.timed_tokens > 0) === (t.output_ms > 0)
  && t.timed_tokens <= (t.usage?.output_tokens ?? 0), 'Invalid turn statistics.')

export function storeTurnTotals(t: TurnTotals) {
  const u = t.usage
  return storedTotals.parse({
    run_id: t.runId, model_calls: t.modelCalls, model_ms: t.modelMs, tool_calls: t.toolCalls, tool_ms: t.toolMs,
    first_count: t.firstCount, first_ms: t.firstMs, timed_tokens: t.timedTokens, output_ms: t.outputMs, usage_calls: t.usageCalls,
    ...(u && { usage: {
      input_tokens: u.inputTokens, output_tokens: u.outputTokens, total_tokens: u.totalTokens,
      cache_read_tokens: u.inputTokenDetails?.cacheReadTokens, cache_creation_tokens: u.inputTokenDetails?.cacheCreationTokens,
      reasoning_tokens: u.outputTokenDetails?.reasoningTokens
    } })
  })
}

export function readTurnTotals(value: unknown): TurnTotals {
  const t = storedTotals.parse(value), u = t.usage
  return {
    runId: t.run_id, modelCalls: t.model_calls, modelMs: t.model_ms, toolCalls: t.tool_calls, toolMs: t.tool_ms,
    firstCount: t.first_count, firstMs: t.first_ms, timedTokens: t.timed_tokens, outputMs: t.output_ms, usageCalls: t.usage_calls,
    usage: u && {
      inputTokens: u.input_tokens, outputTokens: u.output_tokens, totalTokens: u.total_tokens,
      inputTokenDetails: { cacheReadTokens: u.cache_read_tokens, cacheCreationTokens: u.cache_creation_tokens },
      outputTokenDetails: { reasoningTokens: u.reasoning_tokens }
    }
  }
}
