import { createExpertExternalResourceLoader } from '../expertExternalResources'
import { loadExpertSpec } from '../../runtime/expert'
import { isDeepStrictEqual } from 'node:util'
import { effectiveExpertConfiguration } from '@shared/expert'
import { getAppSettings } from '../config/appConfig'
import { getProject } from '../projectStore'
import { withApplicationDataMutation } from '../applicationDataSnapshot'
import { ToolInputError } from '../../runtime/errors'
import { validatePreferenceText } from './preferenceMemoryStore'
import { armCurrentAgentToolEffect } from './toolEffectScope'
import { prepareConversationContext } from './conversationContextPreparation'
import type { AgentThread, AgentContextStatus } from '@shared/agentTypes'
import type { AppConfigSnapshot, Project } from '@shared/types'
import type { CodeReviewSnapshot } from '@shared/codeReview'
import { commandShellToolName } from '@shared/commandShell'
import type { CompressionTrackingCallbacks } from '../../runtime/compression'
import { conversationExecution, type ConversationExecutionServices } from '../../runtime/conversationExecution'
import type { RunExecution } from '../../runtime/runExecution'
import { ToolRunScope } from '../../runtime/toolEvents'
import { planningToolSpec } from '../../runtime/planning'
import type { ConversationResourceAccess } from './conversationResourceReader'
import { prepareAgentRuntimeResources, createAgentAccessModeResolver, type AgentResourceContext } from './agentRuntimeResources'
import { createExpertMcpLease } from '../mcpRuntimeService'
import { createExpertPluginLease } from '../plugins/expertPlugins'
import type { ConversationExpertResources } from './conversationExperts'
import { mergeExpertResourceDiscoveries } from '@shared/expertDiscoveries'
import { mergeExpertMcpDiscoveries } from '@shared/expertMcp'
import { createManagedToolRuntime, type ManagedResultStorage } from './managedToolRuntime'
import { withPluginToolResources } from './pluginPackageResources'
import { stripConversationAttachments } from './conversationAttachments'
import { createConversationModelPreparation, conversationContextSource, type ConversationModelExecutionOptions } from './conversationModelExecution'
import { createConversationToolExecutor, type ConversationToolExecutionOptions } from './conversationToolExecution'
import { prepareConversationToolBatch, type ConversationToolPreparationOptions } from './conversationToolPreparation'
import { createConversationSubagentApproval } from './conversationSubagentApproval'
import { completeConversationReview } from './conversationReview'
import { saveToolResultFile } from './toolResultFile'
import { observeModelRetry } from './modelRetryLogging'
import type { RunConfiguration } from '../../shared/agentCapabilities'

/** The owner supplies the one authoritative store and durable intent/queue
 * transactions. This assembly never opens a database or enables a migration. */
export interface ConversationInstanceOwner {
  configuration: {
    getRunConfiguration(owner: { threadId: string; runId: string }): RunConfiguration | undefined
    resolveRunConfiguration(owner: { threadId: string; runId: string }, value: RunConfiguration): void
  }
  store: ConversationToolExecutionOptions['store']
  results: ManagedResultStorage & { format: 'conversation' }
  managed?: ConversationToolExecutionOptions['managed']
  enter: ConversationExecutionServices['enter']
  directions: ConversationExecutionServices['directions']
  persistFileChange: ConversationToolExecutionOptions['persistFileChange']
}
export interface ConversationInstanceContext extends Omit<AgentResourceContext, 'configuration' | 'parentConfiguration' | 'onConfigurationResolved'>, CompressionTrackingCallbacks {
  expertSession?: ConversationExpertResources
  recoveryLog?: ConversationExecutionServices['recoveryLog']
  requestId: string
  prepareWorkspace?: boolean
  review?: CodeReviewSnapshot
  manualCompression?: boolean
  onContextStatus?(status: AgentContextStatus): void
  providerFetch?: typeof fetch
}

/** Native product assembly for execution and storage. Config,
 * capabilities and handlers are the same services used by the current product. */
export async function createConversationInstance(thread: AgentThread, database: ConversationResourceAccess, config: AppConfigSnapshot,
  context: ConversationInstanceContext, owner: ConversationInstanceOwner, project?: Project) {
  if (!context.requestId || owner.results.format !== 'conversation' || owner.managed && owner.managed.format !== 'conversation') {
    throw new Error('Native execution requires a run and its native result owner.')
  }
  const identity = { threadId: thread.id, runId: context.requestId }
  const expertMcp = context.expertSession?.mcp ?? createExpertMcpLease()
  const expertPlugins = context.expertSession?.plugins ?? createExpertPluginLease()
  const releaseExperts = async () => {
    if (context.expertSession) {
      const state = owner.store.load(thread.id)
      const pending = state && !['idle', 'completed', 'cancelled', 'failed'].includes(state.phase)
        ? (owner.configuration.getRunConfiguration(identity)?.expert ?? []).filter(item => state.context.loadedExpert?.includes(item.id)).map(item => item.key!) : []
      await context.expertSession.retain([...(state?.context.retainedExpert ?? []), ...pending])
    }
    else { try { await expertMcp.close() } finally { await expertPlugins.close() } }
  }
  try {
    const resourceContext: AgentResourceContext = { ...context,
      expertMcp,
      expertPlugins,
      writeMemory: (scope, content, signal) => withApplicationDataMutation(async () => {
        const [settings, currentProject] = await Promise.all([getAppSettings(), getProject(thread.projectId)])
        signal?.throwIfAborted()
        const memory = database.memoryStore.preferences
        if (!memory || settings.memoryMode !== 'foreground' || !(resources?.capabilities.memory ?? currentProject.capabilities.memory)) {
          throw new ToolInputError('Foreground memory is disabled.')
        }
        const head = owner.store.readHead(thread.id)
        const source = head?.runId === identity.runId && head.responseRecordId
          ? owner.store.readMessageRecord(thread.id, head.responseRecordId).value.context?.memoryWriteSource : undefined
        if (!source || source.generation !== memory.generation()) throw new ToolInputError('This request no longer has a valid memory write source.')
        try { validatePreferenceText(content) } catch (error) { throw new ToolInputError(String(error)) }
        const position = owner.store.recordPosition(thread.id, source.recordId)
        if (position === undefined) {
          throw new ToolInputError('The memory request no longer has a current source message.')
        }
        const target = scope === 'global' ? { kind: 'global' as const } : { kind: 'project' as const, projectId: thread.projectId }
        if (source.documentHashes?.[scope] !== memory.read(target).hash) {
          throw new ToolInputError('Preference memory changed since this request. Use the updated preferences in the next request before writing.')
        }
        armCurrentAgentToolEffect({ kind: 'update_memory', target, recoveryMode: 'confirm' })
        const previous = memory.cursor(thread.id, id => owner.store.recordPosition(thread.id, id) !== undefined)
        const cursor = previous && (owner.store.recordPosition(thread.id, previous) ?? -1) > position ? previous : source.recordId
        memory.writeForeground(target, content, thread.id, cursor)
      }),
      configuration: owner.configuration.getRunConfiguration(identity),
      parentConfiguration: context.subagentCall ? (() => {
        const { parentThreadId: threadId, parentRunId: runId } = context.subagentCall
        const base = owner.configuration.getRunConfiguration({ threadId, runId })
        const state = owner.store.load(threadId)
        return base ? effectiveExpertConfiguration(base, state?.runId === runId ? state.context.loadedExpert ?? [] : [], state?.runId === runId ? state.context.expertResourceDiscoveries : []) : undefined
      })() : undefined,
      onConfigurationResolved: value => owner.configuration.resolveRunConfiguration(identity, value)
    }
    const resourceOptions = {
      project, persistent: true, prepareWorkspace: context.prepareWorkspace !== false, review: context.review,
      requestSubagentApproval: createConversationSubagentApproval(owner.store, { threadId: thread.id, runId: context.requestId })
    }
    const storedState = owner.store.load(thread.id)
    let loadedExpert = storedState?.runId === context.requestId ? storedState.context.loadedExpert ?? [] : []
    let expertResourceDiscoveries = storedState?.runId === context.requestId ? storedState.context.expertResourceDiscoveries ?? [] : []
    let expertMcpDiscoveries = storedState?.runId === context.requestId ? storedState.context.expertMcpDiscoveries ?? [] : []
    const resources = await prepareAgentRuntimeResources(thread, database, config, { ...resourceContext, loadedExpert, expertMcpDiscoveries, expertResourceDiscoveries }, resourceOptions)
    // Use this run's frozen definitions, including on approval/restart recovery.
    await context.expertSession?.mcp.reconcile((resources.baseConfiguration.expert ?? []).flatMap(item => item.configuration.expertMcpSources ?? []))
    const { workspace, resolveModel, activeSubagent, runConfiguration, capabilities, outputLanguage } = resources
    const loadExpertResources = createExpertExternalResourceLoader()
    const operations = new ToolRunScope()
    const { refreshTools, catalog, tools, attachments, memory, includeRules, contextRuntime } = prepareConversationContext(thread, database, config, resources, context)
    const accessMode = createAgentAccessModeResolver(database, thread.id, context.subagentCall)
    const preparation: ConversationToolPreparationOptions = { runId: context.requestId, folders: workspace.trustedFolders,
      primaryFolder: workspace.primaryFolder, fileEditStore: database.fileEditStore, accessMode, directories: resources.approvalDirectories, signal: context.signal,
      includeRules, definitions: [...catalog.definitions, ...(catalog.planning ? [planningToolSpec] : []), ...(resources.baseConfiguration.expert?.length ? [loadExpertSpec] : [])], review: context.review,
      ...(resources.commandShell && resources.shellCommandAuthorization ? { shell: { toolName: commandShellToolName(resources.commandShell.executable),
        analyzer: resources.shellCommandAuthorization, accessMode } } : {}) }
    const managedDefinitions = () => catalog.definitions.map(definition => createManagedToolRuntime(definition, {
      results: owner.results, service: context.managedCalls, threadId: thread.id, runId: context.requestId,
      allowBackground: capabilities.backgroundTools, signal: context.signal,
      providerCallId: id => {
        const state = owner.store.load(thread.id), call = state?.calls.find(call => call.id === id)
        if (state?.runId !== context.requestId || !call) throw new Error('Tool result has no owning native call.')
        return call.providerCallId ?? call.id
      },
      withResources: (args, operation) => withPluginToolResources(definition, args, workspace.primaryFolder, operation)
    }))
    const definitions = managedDefinitions()
    let observationErrors: unknown[] = []
    const observeContext = (status: AgentContextStatus) => {
      try { context.onContextStatus?.(status) } catch (error) { if (!observationErrors.length) observationErrors.push(error) }
    }
    const modelOptions: ConversationModelExecutionOptions = { store: owner.store, resolveModel, systemPrompt: model => resources.requestSystemPrompt(model).text,
      memoryWriteGeneration: model => resources.offersMemoryWrite(model) ? database.memoryStore.preferences?.generation() : undefined,
      tools, requiresTools: () => Boolean(context.review), maxModelCalls: activeSubagent ? 0 : config.settings.maxModelCallsPerRun,
      review: context.review, attachments, memory, rules: includeRules ? preparation : undefined,
      manualCompression: context.manualCompression ? contextRuntime : undefined, subagentId: context.subagentCall?.id,
      outputLanguage, codingMode: runConfiguration.codingMode, compressionPrompt: activeSubagent ? undefined : runConfiguration.compressionPrompt,
      developerHttpTrace: resources.developerHttpTrace, requestId: context.requestId, requestRole: activeSubagent ? 'subagent' : 'main',
      providerFetch: context.providerFetch, compressionTracking: context,
      saveToolResult: content => saveToolResultFile(content, database.toolResultsRoot),
      supervision: {
        ...(context.managedCalls ? { managed: { unresolved: () => context.managedCalls!.unresolvedForThread(thread.id),
          resolve: id => context.managedCalls!.resolveObservedCall(id, thread.id, context.requestId) } } : {}),
        ...(context.subagents ? { subagents: { unresolved: () => context.subagents!.unresolvedForRun(),
          resolve: id => context.subagents!.resolveObserved(id) } } : {})
      },
      onRequest: (model, request) => {
        const actual = contextRuntime.statusFromMessages([...request.messages], model, { systemMessage: request.systemMessage, tools: [...request.tools] })
        const plain = contextRuntime.statusFromMessages(stripConversationAttachments([...request.messages]), model,
          { systemMessage: request.systemMessage, tools: [...request.tools] })
        actual.breakdown.attachmentTokens = Math.max(0, actual.breakdown.messageTokens - plain.breakdown.messageTokens)
        actual.breakdown.messageTokens = plain.breakdown.messageTokens
        observeContext(actual)
      }
    }
    const prepareModel = createConversationModelPreparation(modelOptions)
    const services: ConversationExecutionServices = { store: owner.store,
      enter: async (command, request) => {
        if (request.threadId !== thread.id || request.runId !== context.requestId) throw new Error('Execution does not own this product instance.')
        await owner.enter(command, request)
        const state = owner.store.load(thread.id)
        if (context.onContextStatus && state) observeContext(await contextRuntime.projectedStatus(conversationContextSource(state, owner.store)))
      },
      prepareModel: async (state, request, observer) => {
        const expertCatalog = resources.baseConfiguration.expert ?? []
        const retained = (state.context.retainedExpert ?? []).filter(key => expertCatalog.some(item => item.key === key && (item.loadMode === 'always' || item.loadMode === 'retain')))
        const automatic = expertCatalog.filter(item => !state.context.loadedExpert?.includes(item.id)
          && (item.loadMode === 'always' || retained.includes(item.key!)))
        if (automatic.length) {
          const discoveries = await loadExpertResources(automatic, state.context.expertResourceDiscoveries ?? [], request.signal)
          await expertPlugins.load(automatic.flatMap(item => item.configuration.expertPluginSources ?? []), context.subagentCall ? 'subagent' : 'main')
          const mcps = await expertMcp.load(automatic.flatMap(item => item.configuration.expertMcpSources ?? []), state.context.expertMcpDiscoveries ?? [], request.signal)
          request.signal.throwIfAborted()
          return { kind: 'context', context: { ...state.context,
            loadedExpert: [...new Set([...(state.context.loadedExpert ?? []), ...automatic.map(item => item.id)])],
            retainedExpert: [...new Set([...retained, ...automatic.map(item => item.key!)])],
            expertResourceDiscoveries: mergeExpertResourceDiscoveries(state.context.expertResourceDiscoveries ?? [], discoveries),
            expertMcpDiscoveries: mergeExpertMcpDiscoveries(state.context.expertMcpDiscoveries ?? [], mcps) } }
        }
        if (!isDeepStrictEqual(retained, state.context.retainedExpert ?? [])) return { kind: 'context', context: { ...state.context, retainedExpert: retained } }
        if (context.expertSession) {
          // Failed cleanup remains visible on the revoked owner in Loaded experts;
          // it must not stop this request from using independent resources.
          await context.expertSession.retain([...retained, ...expertCatalog.filter(item => state.context.loadedExpert?.includes(item.id)).map(item => item.key!)]).catch(() => {})
        }
        const nextLoaded = state.context.loadedExpert ?? []
        const nextResources = state.context.expertResourceDiscoveries ?? []
        for (const expert of expertCatalog.filter(item => nextLoaded.includes(item.id))) {
          context.expertSession?.report(expert.key!, 'resources', [
            ...(expert.loadErrors ?? []).map(issue => `${issue.path}: ${issue.message}`),
            ...(nextResources.find(item => item.id === expert.id)?.errors ?? []).map(issue => `${issue.name}: ${issue.error}`)
          ])
        }
        const sources = effectiveExpertConfiguration(resources.baseConfiguration, nextLoaded, nextResources).expertMcpSources ?? []
        const discoveries = expertMcp.discoveries(sources, state.context.expertMcpDiscoveries)
        if (!isDeepStrictEqual(discoveries, state.context.expertMcpDiscoveries ?? [])) {
          return { kind: 'context', context: { ...state.context, expertMcpDiscoveries: discoveries } }
        }
        if (!isDeepStrictEqual(nextResources, expertResourceDiscoveries) || !isDeepStrictEqual(nextLoaded, loadedExpert) || !isDeepStrictEqual(discoveries, expertMcpDiscoveries)) {
          const next = await prepareAgentRuntimeResources(thread, database, config, { ...resourceContext,
            configuration: resources.baseConfiguration, loadedExpert: nextLoaded, expertMcpDiscoveries: discoveries, expertResourceDiscoveries: nextResources }, resourceOptions)
          Object.assign(capabilities, next.capabilities)
          Object.assign(resources, next, { capabilities })
          expertResourceDiscoveries = nextResources
          loadedExpert = [...nextLoaded]
          expertMcpDiscoveries = discoveries
          preparation.shell = resources.commandShell && resources.shellCommandAuthorization ? {
            toolName: commandShellToolName(resources.commandShell.executable), analyzer: resources.shellCommandAuthorization, accessMode } : undefined
        }
        await refreshTools()
        preparation.definitions = [...catalog.definitions, ...(catalog.planning ? [planningToolSpec] : []), ...(resources.baseConfiguration.expert?.length ? [loadExpertSpec] : [])]
        definitions.splice(0, definitions.length, ...managedDefinitions())
        attachments.addArtifacts(database.listAttachmentsForThread(thread.id))
        return prepareModel(state, request, observer)
      }, afterModel: async () => ({ kind: 'complete' }),
      prepareTools: state => prepareConversationToolBatch(state, preparation),
      executeTool: (call, state, request, observer) => createConversationToolExecutor({ store: owner.store, definitions,
        preparation, operations, planning: catalog.planning, expert: resources.baseConfiguration.expert,
        loadExpertResources,
        loadExpertMcp: (experts, previous, signal) => expertMcp.load(experts.flatMap(expert => expert.configuration.expertMcpSources ?? []), previous, signal),
        loadExpertPlugins: experts => expertPlugins.load(experts.flatMap(expert => expert.configuration.expertPluginSources ?? []), context.subagentCall ? 'subagent' : 'main'),
        managed: owner.managed, persistFileChange: owner.persistFileChange })(call, state, request, observer), directions: owner.directions,
      completeResponse: context.review ? state => completeConversationReview(state, context.review!) : undefined,
      observeWaiting: (state, observer) => {
        for (const approval of state.approvals) {
          if (approval.kind !== 'tool' && approval.kind !== 'effect_recovery') continue
          approval.callIds.forEach((id, actionIndex) => {
            const call = state.calls.find(call => call.id === id)!
            observer.approval({ call: { id: call.id, name: call.name, args: call.args },
              approval: { status: 'pending_approval', interruptId: approval.id, actionIndex }, subagentId: context.subagentCall?.id })
          })
        }
      }, drain: () => operations.drain(), retry: { onRetry: observeModelRetry(context.requestId) }, recoveryLog: context.recoveryLog }
    const loop = conversationExecution(services)
    let executing = false
    const execution: RunExecution = { async execute(command, request, observer) {
      // Context observations do not own durable execution or turn a saved response
      // into failure. They are reported with the loop's other observation errors.
      if (executing) return { result: { status: 'rejected', reason: new Error('This product instance is already executing.') }, interrupted: false, observationErrors: [] }
      executing = true
      observationErrors = []
      try {
        const result = await loop.execute(command, request, observer)
        return { ...result, observationErrors: [...result.observationErrors, ...observationErrors] }
      } finally { executing = false }
    } }
    return { execution, context: contextRuntime, workspace,
      dispose: async () => { try { await operations.drain() } finally { await releaseExperts() } } }
  } catch (error) {
    try { await releaseExperts() } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Failed to initialize conversation and release expert MCP connections.', { cause: error })
    }
    throw error
  }
}
