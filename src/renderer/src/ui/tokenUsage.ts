import type { TFunction } from 'i18next'
import type { AgentServerTokenUsage } from '@shared/agentTypes'

export const tokenCount = new Intl.NumberFormat('en-US').format

export function cacheUsageRows(t: TFunction, usage: AgentServerTokenUsage) {
  const { cacheReadTokens, cacheCreationTokens } = usage.inputTokenDetails ?? {}
  const rows: [string, number, true][] = []
  if (cacheReadTokens !== undefined) rows.push([t('chat.context_cache_read'), cacheReadTokens, true])
  if (cacheCreationTokens !== undefined && cacheCreationTokens > 0) {
    rows.push([t('chat.context_cache_creation'), cacheCreationTokens, true])
  }
  return rows
}

export function tokenUsageDetails(t: TFunction, usage: AgentServerTokenUsage) {
  const { inputTokens, outputTokens, inputTokenDetails, outputTokenDetails } = usage
  const read = inputTokenDetails?.cacheReadTokens
  const hitRate = read !== undefined && inputTokens > 0 && read <= inputTokens
    ? `${Math.round(1000 * read / inputTokens) / 10}%` : undefined
  const rows: [string, number | undefined, boolean?][] = [
    [t('chat.context_input_tokens'), inputTokens],
    ...cacheUsageRows(t, usage),
    [t('chat.context_output_tokens'), outputTokens],
    [t('chat.context_reasoning_tokens'), outputTokenDetails?.reasoningTokens, true]
  ]
  return { hitRate, rows }
}
