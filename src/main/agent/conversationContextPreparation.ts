import type { AgentThread } from '../../shared/agentTypes'
import type { AppConfigSnapshot } from '../../shared/types'
import type { CodeReviewSnapshot } from '../../shared/codeReview'
import type { ConversationResourceAccess } from './conversationResourceReader'
import type { prepareAgentRuntimeResources } from './agentRuntimeResources'
import { conversationToolCatalog } from './conversationToolCatalog'
import { createConversationAttachmentProjector } from './conversationAttachments'
import { createConversationMemoryProjector } from './conversationMemory'
import { createConversationContextRuntime } from './conversationContextRuntime'
import { codeReviewToolDeclaration } from '../../runtime/codeReviewReport'

/** Execution and read-only context inspection use identical tool, attachment,
 * memory, summary and system-prompt projections. */
export function prepareConversationContext(thread: AgentThread, database: ConversationResourceAccess, config: AppConfigSnapshot,
  resources: Awaited<ReturnType<typeof prepareAgentRuntimeResources>>, context: {
    requestId?: string; providerFetch?: typeof fetch; review?: CodeReviewSnapshot
  }) {
  const { resolveModel, activeSubagent, runConfiguration, outputLanguage } = resources
  const catalog = conversationToolCatalog(resources)
  const tools = (model: Awaited<ReturnType<typeof resolveModel>>) => resources.selectModelTools(model, catalog.declarations)
  const attachments = createConversationAttachmentProjector({ artifacts: database.listAttachmentsForThread(thread.id),
    currentRunId: context.requestId, textMaxChars: config.settings.attachmentTextMaxChars, textOverflow: config.settings.attachmentTextOverflow })
  const memory: ReturnType<typeof createConversationMemoryProjector> = (...args) => createConversationMemoryProjector({ enabled: resources.capabilities.memory,
    store: database.memoryStore, projectId: thread.projectId })(...args)
  const includeRules = runConfiguration.codingMode
  const contextRuntime = createConversationContextRuntime({ retry: false, codingMode: runConfiguration.codingMode,
    compressionPrompt: activeSubagent ? undefined : runConfiguration.compressionPrompt, includeProjectRules: includeRules,
    developerHttpTrace: resources.developerHttpTrace, providerFetch: context.providerFetch, resolveModel, outputLanguage, requestId: context.requestId,
    systemPrompt: model => resources.requestSystemPrompt(model), projectSystemMessage: memory,
    tools: model => [...tools(model), ...(context.review ? [codeReviewToolDeclaration(context.review.id)] : [])],
    projectMessages: (messages, model) => attachments.project(messages, model.capabilities.vision) })
  async function refreshTools(): Promise<void> {
    await resources.refreshMcpTools()
    const current = conversationToolCatalog(resources)
    catalog.planning = current.planning
    catalog.definitions.splice(0, catalog.definitions.length, ...current.definitions)
    catalog.declarations.splice(0, catalog.declarations.length, ...current.declarations)
  }
  return { refreshTools, catalog, tools, attachments, memory, includeRules, contextRuntime }
}
