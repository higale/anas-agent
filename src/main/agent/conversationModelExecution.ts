import { randomUUID } from 'node:crypto'
import type { ResolvedModelConfig } from '@shared/types'
import type { CodeReviewSnapshot } from '@shared/codeReview'
import type { ConversationMessage } from '../../runtime/conversationMessage'
import type { ConversationExecutionServices } from '../../runtime/conversationExecution'
import type { ExecutionMessageInput, ExecutionState, ExecutionToolCall } from '../../runtime/executionState'
import { checkModelCallBudget } from '../../runtime/modelCallBudget'
import { stageManualCompression } from '../../runtime/compression'
import { toolEffectArtifactPurposes } from '../../runtime/toolEffectIdentity'
import type { ConversationAttachmentProjector } from './conversationAttachments'
import type { createConversationMemoryProjector } from './conversationMemory'
import { invokeConversationWithCompression, type ConversationCompressionOptions } from './conversationCompression'
import type { ConversationContextRuntime, ConversationContextSource } from './conversationContextRuntime'
import { effectiveConversationHistory } from './conversationHistoryProjection'
import { projectConversationToolImages } from './conversationContext'
import { prepareConversationRules, conversationRuleSystemMessage, type ConversationRulesOptions } from './conversationRules'
import { ToolArgumentProgress } from './toolArgumentProgress'
import { presentConversationMessage } from './conversationPresentation'
import { projectConversationSupervision, reconcileConversationSupervision, type ConversationSupervisionOptions } from './conversationSupervision'
import { annotateModelFailure } from '../../runtime/modelRecoveryDiagnostics'
import type { NativeExecutionStore } from './nativeExecutionStore'
import { modelRoundUsage } from '../../providers/modelUsage'

export interface ConversationModelExecutionOptions extends Omit<ConversationCompressionOptions, 'runId' | 'signal' | 'observe' | 'resolveModel' | 'onToolRequest'> {
  store: Pick<NativeExecutionStore, 'readMessageRecord' | 'onToolRequest'>
  resolveModel(): Promise<ResolvedModelConfig>
  systemPrompt(model: ResolvedModelConfig): string
  tools(model: ResolvedModelConfig): readonly unknown[]
  memoryWriteGeneration?(model: ResolvedModelConfig): string | undefined
  requiresTools(): boolean | Promise<boolean>
  /** Root-run limit; the product supplies zero for subagents. */
  maxModelCalls: number
  review?: CodeReviewSnapshot
  attachments?: ConversationAttachmentProjector
  memory?: ReturnType<typeof createConversationMemoryProjector>
  rules?: ConversationRulesOptions
  supervision?: ConversationSupervisionOptions
  /** Present only for a saved manual-compression run intent. */
  manualCompression?: Pick<ConversationContextRuntime, 'compress'>
  subagentId?: string
}

/** Project the supplied history, including the exact active summary body. */
export function conversationContextSource(state: Pick<ExecutionState, 'threadId' | 'context'> & { messages: readonly ExecutionMessageInput[] },
  store: Pick<ConversationExecutionServices['store'], 'readMessageRecord'>): ConversationContextSource {
  const summary = state.context.summary
  return { messages: state.messages.map(message => ({ ...message.value, id: message.id })),
    ...(state.context.modelRecovery ? { modelRecovery: state.context.modelRecovery } : {}),
    ...(summary ? { summary: { cutoffIndex: summary.cutoffIndex, message: store.readMessageRecord(state.threadId, summary.messageRecordId).value } } : {}),
    ...(state.context.projectRules ? { projectRules: state.context.projectRules } : {}) }
}

/** Assemble the business request once for each native attempt. Durable history,
 * context preparation and counters belong to the loop/store, never this service. */
export function createConversationModelPreparation(options: ConversationModelExecutionOptions): ConversationExecutionServices['prepareModel'] {
  return async (state, request, observer) => {
    if (state.threadId !== request.threadId || state.runId !== request.runId || state.phase !== 'prepare_model') {
      throw new Error('Model preparation does not own this conversation turn.')
    }
    const source = conversationContextSource(state, options.store)
    if (options.manualCompression) {
      return { kind: 'manual_summary', invoke: () => stageManualCompression(
        () => options.manualCompression!.compress(source, request.signal), options.compressionTracking) }
    }
    if (options.supervision) {
      const context = await reconcileConversationSupervision(state.context, source.messages, options.supervision)
      if (context) return { kind: 'context', context }
    }
    checkModelCallBudget(options.maxModelCalls, state.context.modelCalls)
    if (options.rules && options.rules.runId !== request.runId) throw new Error('Rule preparation belongs to another run.')
    if (options.rules && (state.context.rulePreparation?.runId !== request.runId || !state.context.rulePreparation.initialized)) {
      const prepared = await prepareConversationRules(state.context, { ...options.rules, signal: request.signal })
      return { kind: 'context', context: prepared.context }
    }
    const model = await options.resolveModel()
    request.signal.throwIfAborted()
    const included = new Set(effectiveConversationHistory(projectConversationToolImages(source.messages), source.summary)
      .flatMap(message => message.id ? [message.id] : []))
    const messages = options.attachments ? await options.attachments.project(source.messages, model.capabilities.vision, included) : source.messages
    let systemMessage: ConversationMessage = { kind: 'system', content: options.systemPrompt(model) }
    const memoryGeneration = options.memoryWriteGeneration?.(model)
    const tools = options.tools(model)
    const supervised = options.supervision ? await projectConversationSupervision(systemMessage, tools, options.supervision) : undefined
    if (supervised) systemMessage = supervised.systemMessage
    let documentHashes: { global: string; project: string } | undefined
    if (options.memory) systemMessage = await options.memory(systemMessage, messages, hashes => { documentHashes = hashes })
    if (options.rules) systemMessage = conversationRuleSystemMessage(systemMessage, state.context, request.runId)
    const context = { messages, systemMessage, tools, modelRecovery: state.context.modelRecovery,
      requiresTools: await options.requiresTools() || supervised?.requiresTools === true, review: options.review,
      ...(source.summary ? { summary: source.summary } : {}),
      ...(options.rules ? { projectRules: state.context.projectRules } : {}) }
    return { kind: 'model', invoke: async () => {
      const modelId = observer.startModel(options.subagentId, state.context.modelRecovery?.attempts ? state.context.modelRecovery : undefined)
      let streamedText = '', streamedReasoning = '', publishedProgress = false
      const progress = new ToolArgumentProgress(values => {
        if (!values.length && !publishedProgress) return
        publishedProgress = true
        observer.model({ kind: 'tool_input', modelId, subagentId: options.subagentId, progress: values })
      })
      try {
        const result = await invokeConversationWithCompression(model, context, {
          developerHttpTrace: options.developerHttpTrace, providerFetch: options.providerFetch,
          requestId: request.runId, requestRole: options.requestRole, streaming: options.streaming, timeoutMs: options.timeoutMs,
          runId: request.runId, signal: request.signal, resolveModel: options.resolveModel,
          outputLanguage: options.outputLanguage, codingMode: options.codingMode, compressionPrompt: options.compressionPrompt,
          enabled: options.enabled,
          compressionTracking: options.compressionTracking, saveToolResult: options.saveToolResult,
          onRequest: options.onRequest,
          onToolRequest: receipt => {
            // The result may belong to a previous run. Publish only after its
            // dispatch record has committed, including non-streaming requests.
            for (const tool of options.store.onToolRequest?.(state.threadId, receipt) ?? []) {
              observer.model({ kind: 'tool_input_changed', modelId, subagentId: options.subagentId, toolRunId: tool.runId, callId: tool.callId })
            }
          },
          observe: event => {
            if (event.kind === 'tool_input') progress.accept(event.progress)
            else {
              if (event.channel === 'text') streamedText += event.text
              else streamedReasoning += event.text
              observer.model({ ...event, modelId, subagentId: options.subagentId })
            }
          }
        })
        progress.flush()
        // Provider IDs may repeat across responses. Keep protocol metadata and
        // replay IDs intact while assigning application-owned durable identities.
        const id = randomUUID(), message = { ...result.message, id }
        const calls = (message.calls ?? []).map((call): ExecutionToolCall => ({ id: randomUUID(),
          providerCallId: call.id, name: call.name, args: call.args,
          artifacts: Object.fromEntries(toolEffectArtifactPurposes.map(purpose => [purpose, randomUUID()])) as ExecutionToolCall['artifacts'] }))
        if (memoryGeneration && documentHashes && calls.some(call => call.name === 'update_memory')) {
          for (let index = state.messages.length - 1; index >= 0; index--) {
            const record = state.messages[index]
            if (record.value.kind !== 'user' || record.value.context?.summary) continue
            message.context = { ...message.context, memoryWriteSource: { generation: memoryGeneration, recordId: record.recordId, documentHashes } }
            break
          }
        }
        observer.model({ kind: 'completed', modelId, subagentId: options.subagentId,
          message: presentConversationMessage({ ...message, calls: message.calls?.map((call, index) => ({ ...call, id: calls[index].id })) }, id),
          calls: calls.map(call => ({ id: call.id, name: call.name, args: call.args })),
          streamedText, streamedReasoning, usage: message.usage, responseMetadata: message.source?.metadata })
        return { message: { id, value: message }, calls, summary: result.summary,
          modelSample: options.subagentId ? undefined : { ...result.timing, usage: modelRoundUsage(message) },
          context: { ...state.context, modelCalls: state.context.modelCalls + 1, threadModelCalls: (state.context.threadModelCalls ?? 0) + 1 } }
      } catch (error) {
        observer.model({ kind: 'incomplete', modelId, subagentId: options.subagentId })
        throw annotateModelFailure(error, { modelId, subagentId: options.subagentId, providerId: model.providerId,
          modelConfigId: model.id, model: model.model, protocol: model.protocol, maxOutputTokens: model.maxOutputTokens,
          streamedTextCharacters: streamedText.length, streamedReasoningCharacters: streamedReasoning.length })
      } finally {
        progress.dispose()
        if (publishedProgress) observer.model({ kind: 'tool_input', modelId, subagentId: options.subagentId, progress: [] })
      }
    } }
  }
}
