import type OpenAI from 'openai'
import type { AnthropicNativeMessage } from './anthropicStream'

import type { ConversationMessage } from '../runtime/conversationMessage'
import { modelUsageSnapshot, type ModelUsage } from '../runtime/modelUsage'

type Fields = Record<string, unknown>
function record(value: unknown): Fields { return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {} }

/** Read the original response without changing its stored usage or context calibration. */
export function modelRoundUsage(message: ConversationMessage) {
  const { usage, source } = message
  if (message.kind !== 'assistant' || !usage) return
  const input = { ...usage.input_token_details }
  const reported = record(source?.metadata.usage)
  if (source?.provider === 'anthropic' && source.metadata.usage) {
    // Anthropic input accounting adds zero for absent cache counters.
    if (reported.cache_read_input_tokens == null) delete input.cache_read
    if (reported.cache_creation_input_tokens == null) delete input.cache_creation
  } else if (source?.provider === 'openai' && input.cache_read == null) {
    const hits = reported.prompt_cache_hit_tokens ?? reported.cached_tokens
    if (typeof hits === 'number') input.cache_read = hits
  }
  return modelUsageSnapshot({ ...usage, input_token_details: input,
    total_tokens: usage.total_tokens ?? usage.input_tokens + usage.output_tokens })
}

export function openAiChatUsage(response: OpenAI.Chat.ChatCompletion | OpenAI.Chat.ChatCompletionChunk): ModelUsage | undefined {
  const usage = response.usage ?? record((response as unknown as Fields).x_groq).usage as OpenAI.CompletionUsage | undefined
  if (!usage || typeof usage.prompt_tokens !== 'number' || typeof usage.completion_tokens !== 'number') return undefined
  const input = record(usage.prompt_tokens_details), output = record(usage.completion_tokens_details)
  return { input_tokens: usage.prompt_tokens, output_tokens: usage.completion_tokens, total_tokens: usage.total_tokens,
    input_token_details: Object.fromEntries([['audio', input.audio_tokens], ['cache_read', input.cached_tokens], ['cache_creation', input.cache_write_tokens]].filter(([, value]) => value != null)),
    output_token_details: Object.fromEntries([['audio', output.audio_tokens], ['reasoning', output.reasoning_tokens]].filter(([, value]) => value != null)) }
}

export function anthropicUsage(usage: AnthropicNativeMessage['usage'] | undefined): ModelUsage | undefined {
  // Compatible endpoints may omit usage. Missing evidence must stay unknown.
  if (!usage || typeof usage.input_tokens !== 'number' || typeof usage.output_tokens !== 'number') return undefined
  const creation = usage.cache_creation_input_tokens ?? 0, read = usage.cache_read_input_tokens ?? 0
  const input = usage.input_tokens + creation + read
  return { input_tokens: input, output_tokens: usage.output_tokens, total_tokens: input + usage.output_tokens,
    input_token_details: { cache_creation: creation, cache_read: read } }
}
