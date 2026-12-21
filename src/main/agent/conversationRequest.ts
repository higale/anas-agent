import { projectModelImageLimits } from './conversationImageLimits'
import { runtimeLog } from '../runtimeLogger'
import type { ResolvedModelConfig } from '@shared/types'
import type { CodeReviewSnapshot } from '@shared/codeReview'
import { modelContextKey } from '@shared/modelConfig'
import type { ConversationMessage, DispatchedTools, ToolTextCut } from '../../runtime/conversationMessage'
import { contentText } from '../../runtime/inputContent'
import { codeReviewToolDeclaration } from '../../runtime/codeReviewReport'
import { InvalidModelToolCallError, ModelOutputLimitError, ModelRequestChangedError, ModelSelectionError, ProjectRulesError } from '../../runtime/errors'
import { projectRulesText, ruleScopeIds, type ProjectRulesSnapshot } from '../../runtime/projectRules'
import { conversationContentBlocks } from '../../providers/conversationInput'
import { createConversationModel, type ConversationModelOptions } from './conversationModel'
import type { ObserveConversationProgress } from '../../providers/conversationStream'
import { assertConversationFits, assertConversationSupported, conversationRequestKey, countConversationTokens, projectConversationSkills, projectConversationToolImages } from './conversationContext'
import { codeReviewPrompt } from './codeReview'
import { withResponseTools } from './modelToolDeclarations'
import { modelOutputWasTruncated, modelRecoveryFeedback } from '../../runtime/modelOutputRecovery'
import { annotateModelFailure } from '../../runtime/modelRecoveryDiagnostics'

export interface PreparedConversationContext {
  modelRecovery?: import('../../shared/modelRecovery').ModelRecoveryState
  /** Context services already applied memory, attachments, rules and summaries. */
  messages: readonly ConversationMessage[]
  systemMessage: ConversationMessage
  tools: readonly unknown[]
  requiresTools: boolean
  review?: CodeReviewSnapshot
  projectRules?: ProjectRulesSnapshot
}

/** Finalize the actual provider request after asynchronous context preparation.
 * No retry or durable state lives here; each loop retry prepares a fresh call. */
export async function prepareConversationModelCall(model: ResolvedModelConfig, context: PreparedConversationContext,
  options: ConversationModelOptions & {
    runId: string
    signal: AbortSignal
    resolveModel(): Promise<ResolvedModelConfig>
    now?: () => string
    compactedTools?: Record<string, ToolTextCut>
    onToolRequest?(request: DispatchedTools): void
  }) {
  options.signal.throwIfAborted()
  const beforeLimits = projectConversationToolImages(context.messages)
  let messages = projectModelImageLimits(beforeLimits, model.imageLimits)
  const imageLimitWarnings: string[] = []
  const toolInputChanges: NonNullable<DispatchedTools['toolInputChanges']> = Object.assign(Object.create(null), options.compactedTools)
  messages.forEach((message, index) => {
    if (message.kind !== 'tool' && message.kind !== 'user') return
    const warnings = message.context?.imageLimitWarnings
    if (!warnings?.length) return
    const original = beforeLimits[index].content
    if (message.kind === 'tool' && message.id && Array.isArray(original) && Array.isArray(message.content)) {
      let warning = imageLimitWarnings.length
      const changes: Record<number, number> = {}
      message.content.forEach((block, position) => {
        if (block !== original[position]) changes[position] = warning++
      })
      if (warning > imageLimitWarnings.length) toolInputChanges[message.id] = changes
    }
    imageLimitWarnings.push(...warnings)
  })
  const tools = withResponseTools(context.tools, context.review ? [codeReviewToolDeclaration(context.review.id)] : [])
  if (context.review) {
    const prompt = codeReviewPrompt(context.review)
    const scope: ConversationMessage = { kind: 'user', content: prompt }
    if (countConversationTokens([context.systemMessage, scope], tools, { protocol: model.protocol, parameters: model.parameters })
      > (model.maxContextTokens - model.maxOutputTokens) * 0.6) {
      throw new ModelSelectionError('The captured review is too large for this model. The run was stopped. Select a smaller review scope or a larger-context model.')
    }
    if (!messages.some(message => message.kind === 'user' && contentText(conversationContentBlocks(message)) === prompt)) messages.push(scope)
  }
  messages = projectConversationSkills(messages)
  let systemMessage = context.systemMessage
  const systemText = contentText(conversationContentBlocks(systemMessage))
  const cacheControl = model.protocol === 'anthropic_messages' && (messages.length || systemText)
    ? model.parameters.cache_control !== undefined ? model.parameters.cache_control : { type: 'ephemeral', ttl: '5m' }
    : undefined
  if (model.protocol === 'anthropic_messages' && systemText.trim()) {
    const content = typeof systemMessage.content === 'string' ? [{ type: 'text', text: systemMessage.content }] : [...systemMessage.content]
    if (content.length) content[content.length - 1] = { ...(content[content.length - 1] as Record<string, unknown>), cache_control: { type: 'ephemeral' } }
    systemMessage = { ...systemMessage, content }
  }
  const feedback = modelRecoveryFeedback(context.modelRecovery)
  const input = [systemMessage, ...messages, ...feedback]
  let rulesReceipt: { runId: string; scopes: string[]; minimumTokens: number; budget: number } | undefined
  if (context.projectRules) {
    const snapshot = context.projectRules, text = projectRulesText(snapshot)
    if (snapshot.runId !== options.runId || snapshot.fatalError) throw new ProjectRulesError(snapshot.fatalError || 'The rule snapshot belongs to another run.')
    if (text && !systemText.includes(text)) throw new ProjectRulesError('Complete project rules were removed from the final model request.')
    let end = messages.length - 1
    while (end >= 0 && messages[end].kind !== 'user') end--
    let start = end
    while (start > 0 && messages[start].context?.skill === true && messages[start - 1].kind === 'user') start--
    const task = end < 0 ? [] : messages.slice(start, end + 1)
    const counting = { protocol: model.protocol, parameters: model.parameters }
    const budget = model.maxContextTokens - model.maxOutputTokens
    const minimum = countConversationTokens([systemMessage, ...task], tools, counting)
    if (minimum > budget) throw new ProjectRulesError(`Rules for ${snapshot.activeScopes.join(', ')} plus system instructions, tools and required task context need about ${minimum} input tokens; input capacity is ${budget}.`)
    const withoutRules = text ? systemText.replace(`\n\n${text}`, '') : systemText
    rulesReceipt = { runId: options.runId, scopes: ruleScopeIds(snapshot), budget,
      minimumTokens: countConversationTokens([{ kind: 'system', content: withoutRules }, ...task], tools, counting) }
  }
  messages = [...messages, ...feedback]
  assertConversationSupported(model, input, context.requiresTools || Boolean(context.review))
  assertConversationFits(model, input, tools)
  const selection = JSON.stringify(model)
  if (selection !== JSON.stringify(await options.resolveModel())) throw new ModelRequestChangedError()
  options.signal.throwIfAborted()
  const requestKey = conversationRequestKey({ messages, systemMessage, tools, protocol: model.protocol })
  // Replayed history must never replace what a previous response received.
  const ids: string[] = []
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.kind === 'assistant' || message.kind === 'custom') break
    if (message.kind === 'tool' && message.id) ids.push(message.id)
  }
  ids.reverse()
  // An empty list is significant when a summary has replaced a pending batch.
  const receipt: DispatchedTools = {
    toolRequest: { protocol: model.protocol, ids },
    ...(imageLimitWarnings.length ? { imageLimitWarnings } : {}),
    ...(Object.keys(toolInputChanges).length ? { toolInputChanges } : {})
  }
  let startedAt = 0
  const connection = createConversationModel(model, { ...options, requestId: options.requestId ?? options.runId,
    onDispatch: () => {
      if (ids.length) {
        try { options.onToolRequest?.(receipt) }
        catch (error) { runtimeLog('warn', 'agent', 'Failed to record pending tool inputs.', { runId: options.runId, error }) }
      }
      startedAt = performance.now()
    } })
  return { requestKey, systemMessage, messages, tools, async invoke(observe?: ObserveConversationProgress) {
    // The returned call can wait behind other preparation. Check selection at
    // dispatch as well; never discard a response because settings changed later.
    if (selection !== JSON.stringify(await options.resolveModel())) throw new ModelRequestChangedError()
    options.signal.throwIfAborted()
    let first: number | undefined, last: number | undefined
    let inBatch = false
    const result = await connection.invoke({ messages: input, tools, signal: options.signal,
      observe: (event, outputAt) => {
        // The SDK can decode many buffered SSE events without yielding to I/O.
        // Time the batch once so decoding work doesn't become a generation interval.
        if (outputAt !== undefined && !inBatch) {
          first ??= outputAt
          last = outputAt
          inBatch = true
          setImmediate(() => { inBatch = false }).unref()
        }
        observe?.(event, outputAt)
      },
      ...(context.review ? { toolChoice: 'required' } : {}), cacheControl })
    const timing = {
      durationMs: performance.now() - startedAt,
      firstTokenMs: first === undefined ? undefined : first - startedAt,
      outputMs: first !== undefined && last !== undefined && last > first ? last - first : undefined
    }
    const invalid = result.message.invalidCalls?.length
      || result.message.calls?.some(call => typeof call.id !== 'string' || !call.id || typeof call.name !== 'string' || !call.name)
      || conversationContentBlocks(result.message).some(block => block.type === 'invalid_tool_call')
    if (modelOutputWasTruncated(result.message) && (invalid || result.message.calls?.length || context.review || !result.text.trim())) {
      throw annotateModelFailure(new ModelOutputLimitError(), { response: result.message })
    }
    if (invalid) throw annotateModelFailure(new InvalidModelToolCallError(), { response: result.message })
    if (context.review && !result.message.calls?.length) {
      throw new Error('The model ended the review without the required structured report. No completed review is available.')
    }
    return { ...result, timing, message: { ...result.message, context: { ...result.message.context,
      ...receipt,
      ...(rulesReceipt ? { projectRulesReceipt: rulesReceipt } : {}),
      modelContextKey: modelContextKey(model), requestKey, runId: options.runId, createdAt: (options.now ?? (() => new Date().toISOString()))() } } }
  } }
}
