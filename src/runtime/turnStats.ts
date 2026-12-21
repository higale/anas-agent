import type { AgentServerTokenUsage, AgentTurnStats } from '../shared/agentTypes'
import type { ModelCallSample } from './runExecution'

/** One running total per conversation. Neither averages nor per-round samples are stored. */
export interface TurnTotals extends Omit<AgentTurnStats, 'tokensPerSecond' | 'averageFirstTokenMs'> {
  firstCount: number
  firstMs: number
  outputMs: number
  timedTokens: number
}

// Missing or overflowing detail counts cannot be combined into a reliable total.
function sum(a?: number, b?: number) {
  if (a === undefined || b === undefined) return undefined
  const value = a + b
  return Number.isSafeInteger(value) ? value : undefined
}

function sumUsage(previous: AgentServerTokenUsage | undefined, next: AgentServerTokenUsage): AgentServerTokenUsage | undefined {
  if (!previous) return next
  const inputTokens = sum(previous.inputTokens, next.inputTokens)
  const outputTokens = sum(previous.outputTokens, next.outputTokens)
  const totalTokens = sum(previous.totalTokens, next.totalTokens)
  if (inputTokens === undefined || outputTokens === undefined || totalTokens === undefined) return undefined
  return {
    inputTokens, outputTokens, totalTokens,
    inputTokenDetails: {
      cacheReadTokens: sum(previous.inputTokenDetails?.cacheReadTokens, next.inputTokenDetails?.cacheReadTokens),
      cacheCreationTokens: sum(previous.inputTokenDetails?.cacheCreationTokens, next.inputTokenDetails?.cacheCreationTokens)
    },
    outputTokenDetails: {
      reasoningTokens: sum(previous.outputTokenDetails?.reasoningTokens, next.outputTokenDetails?.reasoningTokens)
    }
  }
}

export function addModelSample(runId: string, totals: TurnTotals | undefined, sample: ModelCallSample): TurnTotals {
  const previous = totals?.runId === runId ? totals : undefined
  const { usage, firstTokenMs, outputMs } = sample
  const combined = usage && sumUsage(previous?.usage, usage)
  const timed = combined && outputMs && usage && usage.outputTokens > 1
  return {
    runId, modelCalls: (previous?.modelCalls ?? 0) + 1, modelMs: (previous?.modelMs ?? 0) + sample.durationMs,
    toolCalls: previous?.toolCalls ?? 0, toolMs: previous?.toolMs ?? 0,
    firstCount: (previous?.firstCount ?? 0) + Number(firstTokenMs !== undefined),
    firstMs: (previous?.firstMs ?? 0) + (firstTokenMs ?? 0),
    timedTokens: (previous?.timedTokens ?? 0) + (timed ? usage.outputTokens - 1 : 0),
    outputMs: (previous?.outputMs ?? 0) + (timed ? outputMs : 0),
    usageCalls: (previous?.usageCalls ?? 0) + Number(!!combined),
    usage: combined ?? previous?.usage
  }
}

export function turnStats({ firstCount, firstMs, outputMs, timedTokens, ...stats }: TurnTotals): AgentTurnStats {
  return { ...stats, averageFirstTokenMs: firstCount ? firstMs / firstCount : undefined,
    tokensPerSecond: outputMs ? 1000 * timedTokens / outputMs : undefined }
}
