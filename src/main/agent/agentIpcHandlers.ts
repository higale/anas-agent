import { processIdentitySchema } from '@shared/processes'
import { listConversationProcesses, terminateConversationProcess } from './conversationProcesses'
import { BrowserWindow } from 'electron'
import { panelPages, panelLabel } from '../panels/panelRegistry'
import { isMainRendererWindow } from '../ipcSecurity'
import { codeReviewRequestSchema } from '@shared/codeReview'
import type { BuiltinPanel } from '@shared/panels'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { z } from 'zod/v3'
import { withApplicationDataMutation } from '../applicationDataSnapshot'
import { GitReadError, type GitReadErrorCode, type GitReadResponse } from '@shared/gitChanges'
import { queryGitChanges, readGitContents, queryGitReferences } from '../gitChanges'
import { ChangeReadLane } from '../changeReadLane'
import { roundAvailabilityBatchSize } from '@shared/fileChanges'
import { captureCodeReview, codeReviewPrompt } from './codeReview'
import { readRoundContents } from './roundChanges'
import { randomUUID } from 'node:crypto'
import type { ActivityDirectoryResult } from '@shared/activityDirectory'
import { writeFile } from 'node:fs/promises'
import type {
  AgentAccessMode,
  AgentModelRetryInput,
  AgentResumeInput,
  AgentMessageEditResult,
  AgentMessageRangeInput,
  AgentMessageRegenerateInput,
  AgentMessageWindowInput,
  AgentRunActivity,
  AgentSubagentActivity,
  AgentModelRequestPreview,
  AgentModelRequestPreviewInput,
  AgentQueuedInput,
  AgentQueuedInputCreate,
  AgentEventEnvelope,
  AgentEventSubscription,
  AgentEventSubscriptionRequest,
  AgentRun,
  AgentRunCancellationResult,
  AgentRunDirectionInput,
  AgentRunDirectionReferenceInput,
  AgentRunReferenceInput,
  AgentRunSubmission,
  AgentRunSubmissionInput,
  AgentStorageUsageSnapshot,
  AgentRuntimeEvent,
  AgentSystemContextPreview,
  AgentSystemContextPreviewInput,
  AgentThreadSnapshot,
  AgentThreadUpdate,
  AgentWorkspaceState
} from '@shared/agentTypes'
import { compactToolCallProgress } from '@shared/agentEventReplay'
import { displayEvent, displayMessage, displaySnapshot, displayRunSummary, displayTool, activityReference } from '@shared/activityDisplay'
import type { AgentSubagentCallRecord } from './subagentTaskStore'
import type { AgentApplicationReadModel } from './agentApplicationTypes'
import { NativeRuntimeCoordinator } from './nativeRuntimeCoordinator'
import { AgentStorage } from './agentStorage'
import type { NativeConversationDatabase } from './nativeConversationDatabase'
import { withConversationLeaseScope } from './agentConversationLease'
import { getDataDir } from '../config/dataDir'
import {
  createAgentMessageRegenerateExecutionInput,
  createAgentRunSubmissionExecutionInput,
  normalizeAgentRunSubmissionId
} from './agentRunInput'
import { findResolvedModelConfig, getAppConfigSnapshot, onAppConfigChanged } from '../config/appConfig'
import { runtimeLog } from '../runtimeLogger'
import { getProject, recoverProjectDeletion, reorderSidebar } from '../projectStore'
import { resolveProjectSourceFolders } from '../projectWorkspace'
import { hasModelImageLimits } from '@shared/modelImageLimits'
import { validateSubmittedImageAttachments } from './conversationAttachments'
import { ModelImageSelectionError } from './modelImageSelectionError'
import { ModelSelectionError } from '../../runtime/errors'
import { getConfiguredTranslator } from '../languageStore'
import type { ConversationMessage } from '../../runtime/conversationMessage'
import type { SidebarReorderRequest } from '@shared/sidebarOrder'
import type {
  ProjectDeleteResult
} from '@shared/types'
import { handleMainIpc } from '../ipcSecurity'
import { dialogParentFromEvent, showModalSaveDialog } from '../modalDialog'
import { userInputService } from './userInputService'
import type { ConversationExpertResources } from './conversationExperts'

let storage: AgentStorage<NativeConversationDatabase> | undefined
let runtime: NativeRuntimeCoordinator | undefined
const suspendedExpertSessions = new Map<string, ConversationExpertResources>()

async function closeSuspendedExpertSessions(): Promise<void> {
  const results = await Promise.allSettled([...suspendedExpertSessions].map(async ([id, session]) => {
    await session.close()
    suspendedExpertSessions.delete(id)
  }))
  const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
  if (failures.length) throw new AggregateError(failures, 'Could not close every suspended expert session.')
}

export async function reconcileExpertSessions(projectId?: string): Promise<void> {
  try { await runtime?.reconcileExperts(projectId) }
  catch (error) { runtimeLog('warn', 'expert', 'Failed to release disabled expert sessions.', { error }) }
}
type AgentRuntimeLifecycle = 'open' | 'closing' | 'closed'
let agentRuntimeLifecycle: AgentRuntimeLifecycle = 'open'
let agentRuntimeCloseAttempt: Promise<boolean> | undefined
let activeAgentIpcOperations = 0
const agentIpcIdleWaiters = new Set<() => void>()
const agentEventSubscribers = new Set<WebContents>()
const agentEventReplay = new Map<number, AgentEventEnvelope>()
const activeRunEventReplay = new Map<string, Map<number, AgentEventEnvelope>>()
const inactiveReplayRunIds = new Set<string>()
const activeReplaySubagentIds = new Map<string, Set<string>>()
const agentEventReplayCapacity = 4_096
let agentEventRevision = 0
const pendingRunSubmissions = new Map<string, Promise<AgentRunSubmission>>()
let pendingWorkspaceMutations: Promise<void> = Promise.resolve()
const maximumModelRequestPreviewBytes = 32 * 1024 * 1024
const agentRuntimeCloseTimeoutMs = 5_000

async function gitViewRead<T>(read: () => Promise<T>, defaultCode: GitReadErrorCode = 'read_failed'): Promise<GitReadResponse<T>> {
  try { return await read() } catch (error) {
    const code = error instanceof GitReadError ? error.code : defaultCode
    if (code !== 'not_repository') runtimeLog('warn', 'agent', 'Failed to read Git changes for the panel.', { error })
    return { error: code }
  }
}

function currentStorage(): AgentStorage<NativeConversationDatabase> {
  if (runtime) return runtime.storageForOperation()
  if (!storage) storage = AgentStorage.openNative(getDataDir(), (ownerThreadId, runId) => {
    if (agentRuntimeLifecycle !== 'open') return
    try {
      publishAgentEvent({ type: 'file_changes', runId, threadId: ownerThreadId })
    } catch (error) {
      runtimeLog('warn', 'agent', 'Failed to publish file change invalidation.', { runId, error })
    }
  })
  return storage
}

function currentDatabase(threadId?: string): AgentApplicationReadModel {
  return (threadId ? currentRuntime().databaseForThread(threadId) : currentStorage().previewDatabase()).readModel
}

function currentRuntime(): NativeRuntimeCoordinator {
  if (!runtime) {
    runtime = new NativeRuntimeCoordinator(currentStorage(), { push: publishAgentEvent, historyCommitted: closeRemovedModelInputs })
    runtime.onMemoryChanged = notifyMemoryChanged
  }
  return runtime
}

function agentEventRunId(event: AgentRuntimeEvent): string | undefined {
  return 'run' in event ? event.run.id : 'runId' in event ? event.runId : undefined
}

function finalAgentEvent(event: AgentRuntimeEvent): boolean {
  return event.type === 'run_completed'
    || event.type === 'run_failed'
    || event.type === 'run_cancelled'
}

function activeSubagentStatus(status: AgentSubagentCallRecord['status']): boolean {
  return status === 'running' || status === 'interrupted'
}

function hydrateActiveReplaySubagents(runId: string): void {
  const database = storage?.conversationForRun(runId)
  if (!database) return
  const pendingRunIds = [runId]
  const visitedRunIds = new Set<string>()
  const activeIds = activeReplaySubagentIds.get(runId) ?? new Set<string>()
  while (pendingRunIds.length > 0) {
    const parentRunId = pendingRunIds.shift()
    if (!parentRunId || visitedRunIds.has(parentRunId)) continue
    visitedRunIds.add(parentRunId)
    for (const call of database.resources.listSubagentCallsForParentRun(parentRunId)) {
      pendingRunIds.push(call.childRunId)
      if (activeSubagentStatus(call.status)) activeIds.add(call.id)
    }
  }
  if (activeIds.size > 0) activeReplaySubagentIds.set(runId, activeIds)
  else activeReplaySubagentIds.delete(runId)
}

function updateRunReplayState(event: AgentRuntimeEvent, runId: string | undefined): boolean {
  if (!runId) return false
  if (event.type === 'run_started') {
    inactiveReplayRunIds.delete(runId)
    if (!activeRunEventReplay.has(runId)) activeRunEventReplay.set(runId, new Map())
  }
  if (
    event.type === 'subagent_updated'
    && (activeRunEventReplay.has(runId) || inactiveReplayRunIds.has(runId))
  ) {
    const activeIds = activeReplaySubagentIds.get(runId) ?? new Set<string>()
    if (activeSubagentStatus(event.subagent.status)) activeIds.add(event.subagent.id)
    else activeIds.delete(event.subagent.id)
    if (activeIds.size > 0) activeReplaySubagentIds.set(runId, activeIds)
    else activeReplaySubagentIds.delete(runId)
  }
  if (event.type === 'run_interrupted' || event.type === 'run_recovery_failed') {
    inactiveReplayRunIds.add(runId)
    try {
      hydrateActiveReplaySubagents(runId)
    } catch (reason) {
      runtimeLog('warn', 'agent', 'Failed to verify inactive-run subagent replay state.', {
        runId,
        error: reason
      })
    }
  }
  if (finalAgentEvent(event)) {
    inactiveReplayRunIds.delete(runId)
    activeReplaySubagentIds.delete(runId)
    return false
  }
  const hasActiveSubagent = (activeReplaySubagentIds.get(runId)?.size ?? 0) > 0
  const inactive = inactiveReplayRunIds.has(runId)
  const replayActive = inactive
    ? hasActiveSubagent
    : activeRunEventReplay.has(runId)
  if (
    inactive
    && !hasActiveSubagent
    && (event.type === 'subagent_updated' || event.type === 'run_settled')
  ) {
    inactiveReplayRunIds.delete(runId)
  }
  return replayActive
}

function publishAgentEvent(event: AgentRuntimeEvent): void {
  const runId = agentEventRunId(event)
  const replayActive = updateRunReplayState(event, runId)
  const envelope: AgentEventEnvelope = {
    revision: ++agentEventRevision,
    event,
    replayActive
  }
  const displayed = displayEvent(event)
  // Tool details have a separate reader. Keep their bodies out of every
  // renderer, including live subscribers. Speech still needs live model text.
  const live = 'snapshot' in event || event.type === 'tool_started' || event.type === 'tool_approval_requested'
    || event.type === 'tool_completed' || event.type === 'subagent_updated' ? { ...envelope, event: displayed } : envelope
  const retained = { ...envelope, event: 'snapshot' in displayed ? { ...displayed, snapshot: undefined } : displayed }
  if (runId && replayActive) {
    const activeReplay = activeRunEventReplay.get(runId) ?? new Map([...agentEventReplay]
      .filter(([, candidate]) => agentEventRunId(candidate.event) === runId))
    activeReplay.set(envelope.revision, retained)
    while (activeReplay.size > agentEventReplayCapacity) activeReplay.delete(activeReplay.keys().next().value!)
    if (event.type === 'model_tool_calls') compactToolCallProgress(activeReplay)
    activeRunEventReplay.set(runId, activeReplay)
  }
  agentEventReplay.set(envelope.revision, retained)
  if (event.type === 'model_tool_calls') compactToolCallProgress(agentEventReplay)
  if (agentEventReplay.size > agentEventReplayCapacity) {
    agentEventReplay.delete(agentEventReplay.keys().next().value!)
  }
  for (const sender of agentEventSubscribers) {
    if (sender.isDestroyed()) {
      agentEventSubscribers.delete(sender)
      continue
    }
    try {
      sender.send('agent:event', live)
    } catch (reason) {
      runtimeLog('warn', 'agent', 'Failed to forward an Agent event.', {
        error: reason
      })
    }
  }
  if (runId && !replayActive) activeRunEventReplay.delete(runId)
}

function subscribeAgentEvents(
  sender: WebContents,
  request: AgentEventSubscriptionRequest = {}
): AgentEventSubscription {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new Error('Agent event subscription request is invalid.')
  }
  if (
    request.afterRevision !== undefined
    && (!Number.isSafeInteger(request.afterRevision) || request.afterRevision < 0)
  ) {
    throw new Error('Agent event subscription cursor is invalid.')
  }
  if (!agentEventSubscribers.has(sender)) {
    agentEventSubscribers.add(sender)
    sender.once?.('destroyed', () => agentEventSubscribers.delete(sender))
  }
  const afterRevision = request.afterRevision
  const oldestRevision = agentEventReplay.values().next().value?.revision ?? agentEventRevision + 1
  const replayByRevision = new Map<number, AgentEventEnvelope>()
  if (afterRevision !== undefined) {
    for (const envelope of agentEventReplay.values()) {
      if (envelope.revision > afterRevision) replayByRevision.set(envelope.revision, envelope)
    }
  }
  for (const envelope of [...activeRunEventReplay.values()].flatMap((events) => [...events.values()])) {
    if (afterRevision === undefined || envelope.revision > afterRevision) {
      replayByRevision.set(envelope.revision, envelope)
    }
  }
  return {
    revision: agentEventRevision,
    replay: [...replayByRevision.values()].sort((left, right) => left.revision - right.revision),
    replayComplete: afterRevision === undefined
      || afterRevision >= agentEventRevision
      || afterRevision >= oldestRevision - 1
  }
}

function finishAgentIpcOperation(): void {
  activeAgentIpcOperations -= 1
  if (activeAgentIpcOperations !== 0) return
  for (const resolve of [...agentIpcIdleWaiters]) resolve()
}

function waitForAgentIpcIdle(): Promise<void> {
  if (activeAgentIpcOperations === 0) return Promise.resolve()
  return new Promise((resolve) => {
    const done = (): void => {
      if (activeAgentIpcOperations !== 0) return
      agentIpcIdleWaiters.delete(done)
      resolve()
    }
    agentIpcIdleWaiters.add(done)
    if (activeAgentIpcOperations === 0) done()
  })
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return Boolean(value && typeof value === 'object' && 'then' in value
    && typeof (value as { then?: unknown }).then === 'function')
}

function handleAgentIpc<Args extends unknown[], Result>(
  channel: string,
  listener: (event: IpcMainInvokeEvent, ...args: Args) => Result
): void {
  handleMainIpc(channel, (event, ...args): Result => {
    if (agentRuntimeLifecycle !== 'open') {
      throw new Error('Agent runtime is unavailable while application data is closing.')
    }
    activeAgentIpcOperations += 1
    try {
      const result = withConversationLeaseScope(() => listener(event, ...args as Args))
      if (isPromiseLike(result)) {
        return Promise.resolve(result).finally(finishAgentIpcOperation) as Result
      }
      finishAgentIpcOperation()
      return result
    } catch (error) {
      finishAgentIpcOperation()
      throw error
    }
  })
}

async function persistWorkspaceState(state: AgentWorkspaceState): Promise<void> {
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    throw new Error('Agent workspace state is invalid.')
  }
  if (state.mode === 'new_thread') {
    await getProject(state.projectId)
    if (state.modelConfigId) {
      const config = await getAppConfigSnapshot()
      const model = findResolvedModelConfig(config, state.modelConfigId)
      if (!model) throw new Error(`Model configuration not found: ${state.modelConfigId}`)
      if (
        state.modelParameterPresetId
        && !model.parameterPresets?.some((preset) => preset.id === state.modelParameterPresetId)
      ) {
        throw new Error(`Model parameter preset not found: ${state.modelParameterPresetId}`)
      }
    } else if (state.modelParameterPresetId !== null) {
      throw new Error('A model parameter preset requires a model configuration.')
    }
  }
  currentStorage().setWorkspaceState(state)
}

function enqueueWorkspaceMutation<T>(mutation: () => Promise<T>): Promise<T> {
  if (agentRuntimeLifecycle !== 'open') {
    return Promise.reject(new Error(
      'Agent runtime is unavailable while application data is closing.'
    ))
  }
  const result = pendingWorkspaceMutations.then(mutation)
  pendingWorkspaceMutations = result.then(() => undefined, () => undefined)
  return result
}

async function settlesWithin(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs)
        timer.unref()
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function resumeAfterIncompleteClose(): void {
  runtime?.resumeAfterIncompleteShutdown()
  agentRuntimeLifecycle = 'open'
  agentRuntimeCloseAttempt = undefined
}

function beginAgentRuntimeClose(timeoutMs: number, preserveExpertSessions: boolean): Promise<boolean> {
  agentRuntimeLifecycle = 'closing'
  const startedAt = Date.now()
  const acceptedWork = (async () => {
    await Promise.all([
      waitForAgentIpcIdle(),
      pendingWorkspaceMutations,
      Promise.allSettled([...pendingRunSubmissions.values()])
    ])
  })()

  return (async () => {
    if (!await settlesWithin(acceptedWork, timeoutMs)) return false
    const remainingMs = Math.max(0, timeoutMs - (Date.now() - startedAt))
    const shutdownResult = runtime
      ? await runtime.shutdown({ timeoutMs: remainingMs, preserveExpertSessions })
      : { drained: true }
    if (!shutdownResult?.drained) return false
    if (preserveExpertSessions) runtime?.takeExpertSessions(suspendedExpertSessions)
    else await closeSuspendedExpertSessions()
    runtime = undefined
    storage?.close()
    storage = undefined
    agentRuntimeLifecycle = 'closed'
    return true
  })()
}

export function validatePanelContext(content: BuiltinPanel): void {
  if (content.kind === 'document' || content.kind === 'memory' || content.kind === 'projectMemory' || !content.threadId) return
  withConversationLeaseScope(() => {
    const connection = currentRuntime().databaseForThread(content.threadId!)
    const database = connection.readModel
    const thread = database.getThread(content.threadId!)
    if (!thread || thread.projectId !== content.projectId) throw new Error('Panel conversation does not belong to this project.')
    if ('runId' in content && content.runId && database.getRun(content.runId)?.threadId !== content.threadId) throw new Error('Panel run does not belong to this conversation.')
    if (content.kind === 'subagent' && !database.getSubagentActivity(content.runId, content.subagentId)) throw new Error('Subagent activity was not found.')
    if (content.kind === 'modelInput' && !connection.messages.toolInputSource(content.threadId, content.runId, content.callId, content.subagentId)) {
      throw new Error('PANEL_TARGET_UNAVAILABLE')
    }
  })
}

function closeRemovedModelInputs(threadId: string) {
  panelPages.closeWhere(content => content.kind === 'modelInput' && content.threadId === threadId
    && !currentRuntime().databaseForThread(threadId).messages.toolInputSource(threadId, content.runId, content.callId, content.subagentId))
}

export function registerAgentIpcHandlers(): void {
  handleAgentIpc('agent:experts:list', (_event, input: unknown) => {
    const { threadId } = z.object({ threadId: z.string().min(1).max(256) }).strict().parse(input)
    return currentRuntime().forThread(threadId).listExperts(threadId)
  })
  handleAgentIpc('agent:experts:clear', (_event, input: unknown) => {
    const { threadId, key } = z.object({ threadId: z.string().min(1).max(256), key: z.string().regex(/^[a-f0-9]{12}$/).optional() }).strict().parse(input)
    return currentRuntime().forThread(threadId).clearExperts(threadId, key)
  })
  const processListInput = z.object({ threadId: z.string().min(1).max(256), cursor: z.string().uuid().optional() }).strict()
  handleAgentIpc('agent:processes:list', (_event, input: unknown) => {
    const query = processListInput.parse(input)
    return listConversationProcesses(currentRuntime().databaseForThread(query.threadId), query.threadId, query.cursor)
  })
  handleAgentIpc('agent:processes:terminate', (_event, input: unknown) => {
    const query = z.object({ threadId: z.string().min(1).max(256), callId: z.string().uuid(), process: z.unknown() }).strict().parse(input)
    terminateConversationProcess(currentRuntime().databaseForThread(query.threadId), { ...query, process: processIdentitySchema.parse(query.process) })
  })
  onAppConfigChanged(({ snapshot }) => {
    runtime?.memory.settingsChanged(snapshot)
    void reconcileExpertSessions()
  })
  const preferenceScope = z.discriminatedUnion('kind', [z.object({ kind: z.literal('global') }).strict(),
    z.object({ kind: z.literal('project'), projectId: z.string().min(1).max(200) }).strict()])
  handleAgentIpc('memory:activity', () => currentRuntime().memory.snapshot())
  handleAgentIpc('memory:document:read', (_event, value: unknown) => currentStorage().preferences.read(preferenceScope.parse(value)))
  handleAgentIpc('memory:document:save', (_event, value: unknown, hash: string, content: string) =>
    enqueueWorkspaceMutation(() => withApplicationDataMutation(async () => {
      const scope = preferenceScope.parse(value)
      if (scope.kind === 'project') await getProject(scope.projectId)
      return currentStorage().preferences.save(scope, hash, content)
    })))
  const userInputClients = new WeakSet<WebContents>()
  handleAgentIpc('agent:userInput:list', (event) => {
    const sender = event.sender
    if (!userInputClients.has(sender)) {
      userInputClients.add(sender)
      const unsubscribe = userInputService.subscribe(snapshot => {
        try {
          if (!sender.isDestroyed()) sender.send('agent:userInput:changed', snapshot)
        } catch (error) {
          runtimeLog('warn', 'agent', 'Failed to deliver a user input dialog update.', { error })
        }
      })
      sender.once('destroyed', unsubscribe)
    }
    return userInputService.snapshot()
  })
  handleAgentIpc('agent:userInput:shown', (_event, id: unknown) => userInputService.shown(z.string().uuid().parse(id)))
  handleAgentIpc('agent:userInput:interact', (_event, id: unknown) => userInputService.interact(z.string().uuid().parse(id)))
  handleAgentIpc('agent:userInput:respond', (_event, id: unknown, response: unknown) =>
    userInputService.respond(z.string().uuid().parse(id), response))
  const readersByOwner = new WeakMap<WebContents, Map<string, ChangeReadLane>>()
  handleAgentIpc('agent:events:subscribe', (
    event,
    request: AgentEventSubscriptionRequest = {}
  ): AgentEventSubscription => subscribeAgentEvents(event.sender, request))
  handleAgentIpc('agent:workspace:get', (): AgentWorkspaceState => (
    currentStorage().getWorkspaceState()
  ))
  handleAgentIpc('agent:workspace:set', (
    _event,
    state: AgentWorkspaceState
  ): Promise<void> => enqueueWorkspaceMutation(() => persistWorkspaceState(state)))
  handleAgentIpc('agent:threads:list', () => currentStorage().listThreads())
  handleAgentIpc('projects:reorder', (_event, request: SidebarReorderRequest) => enqueueWorkspaceMutation(async () => {
    await recoverPendingProjectDeletion()
    return reorderSidebar(request, () => currentStorage().listThreads())
  }))
  const digest = z.string().regex(/^[a-f0-9]{64}$/)
  const threadId = z.string().min(1).max(256)
  const filePath = z.string().min(1).max(32768)
  const roundsQuery = z.object({ threadId, selectedRunId: threadId.optional(),
    after: z.number().int().positive().safe().optional(), limit: z.number().int().min(1).max(100).optional()
  }).strict()
  const availabilityQuery = z.object({ threadId, runIds: z.array(threadId).min(1).max(roundAvailabilityBatchSize) }).strict()
  const roundFilesQuery = z.object({ threadId, runId: threadId, filePath: filePath.optional(),
    after: filePath.optional(), limit: z.number().int().min(1).max(100).optional(), version: digest.optional()
  }).strict()
  const roundContentQuery = roundFilesQuery.pick({ threadId: true, runId: true }).extend({
    filePath, version: digest, target: z.enum(['recorded', 'current'])
  }).strict()
  const gitQuery = z.object({ projectId: z.string().min(1).max(256), sourceFolder: z.string().min(1).max(32768),
    scope: z.enum(['workspace', 'baseline', 'staged', 'unstaged']), baseline: z.string().min(1).max(1024).optional(),
    head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/).optional(), includePatch: z.boolean().optional(),
    filePath: z.string().min(1).max(32768).optional(), after: z.number().int().nonnegative().safe().optional(),
    limit: z.number().int().min(1).max(20).optional(), version: digest.optional()
  }).strict()
  const lane = (event: IpcMainInvokeEvent, name: string): ChangeReadLane => {
    let readers = readersByOwner.get(event.sender)
    if (!readers) {
      readers = new Map()
      readersByOwner.set(event.sender, readers)
      const owner = readers
      event.sender.once('destroyed', () => { for (const reader of owner.values()) reader.dispose() })
    }
    if (!readers.has(name)) readers.set(name, new ChangeReadLane())
    return readers.get(name)!
  }
  const validateFolder = async (query: { projectId: string; sourceFolder: string }, signal: AbortSignal) => {
    const project = await getProject(query.projectId)
    const folders = await resolveProjectSourceFolders(project)
    signal.throwIfAborted()
    if (!folders.includes(query.sourceFolder)) throw new Error('Git source folder does not belong to the selected project.')
  }
  handleAgentIpc('agent:changes:availability', async (_event, input: unknown) => {
    const query = availabilityQuery.parse(input)
    await new Promise<void>(resolve => setImmediate(resolve))
    return currentDatabase(query.threadId).fileChanges.roundAvailability(query)
  })
  handleAgentIpc('agent:changes:rounds', (event, input: unknown, requestId: unknown) => {
    const query = roundsQuery.parse(input)
    return lane(event, 'rounds').read(z.string().uuid().parse(requestId), async (signal) => {
      await new Promise<void>((resolve) => setImmediate(resolve))
      signal.throwIfAborted()
      return currentDatabase(query.threadId).fileChanges.listRounds(query)
    })
  })
  handleAgentIpc('agent:changes:roundFiles', (event, input: unknown, requestId: unknown) => {
    const query = roundFilesQuery.parse(input)
    return lane(event, 'list').read(z.string().uuid().parse(requestId), async (signal) => {
      await new Promise<void>((resolve) => setImmediate(resolve))
      signal.throwIfAborted()
      const db = currentDatabase(query.threadId)
      if (db.getRun(query.runId)?.threadId !== query.threadId) throw new Error('File change run does not belong to this conversation.')
      return db.fileChanges.queryRoundFiles(query)
    })
  })
  handleAgentIpc('agent:changes:roundContents', (event, input: unknown, requestId: unknown) => {
    const query = roundContentQuery.parse(input)
    return lane(event, 'contents').read(z.string().uuid().parse(requestId), async (signal) => {
      await new Promise<void>((resolve) => setImmediate(resolve))
      signal.throwIfAborted()
      const db = currentDatabase(query.threadId)
      if (db.getRun(query.runId)?.threadId !== query.threadId) throw new Error('File change run does not belong to this conversation.')
      return readRoundContents(db.fileChanges, query, signal)
    })
  })
  handleAgentIpc('agent:changes:git', async (event, input: unknown, requestId: unknown) => {
    const query = gitQuery.parse(input)
    return lane(event, 'list').read(z.string().uuid().parse(requestId), async (signal) => {
      await validateFolder(query, signal)
      return gitViewRead(() => queryGitChanges(query, signal))
    })
  })
  handleAgentIpc('agent:changes:gitContents', (event, input: unknown, requestId: unknown) => {
    const query = gitQuery.pick({ projectId: true, sourceFolder: true, scope: true, head: true }).extend({
      filePath: z.string().min(1).max(32768), baseline: z.string().min(1).max(1024).nullable().optional()
    }).parse(input)
    return lane(event, 'contents').read(z.string().uuid().parse(requestId), async (signal) => {
      await validateFolder(query, signal)
      return readGitContents(query, signal)
    })
  })
  handleAgentIpc('agent:changes:gitReferences', (event, input: unknown, requestId: unknown) => {
    const query = z.object({ projectId: z.string().min(1).max(256), sourceFolder: z.string().min(1).max(32768),
      kind: z.enum(['refs', 'history', 'resolve']), ref: z.string().min(1).max(1024).optional(),
      after: z.number().int().min(0).max(10000).optional() }).strict().parse(input)
    return lane(event, 'references').read(z.string().uuid().parse(requestId), async (signal) => {
      await validateFolder(query, signal)
      return gitViewRead(() => queryGitReferences(query, signal), query.kind === 'resolve' ? 'invalid_commit' : 'read_failed')
    })
  })
  handleAgentIpc('agent:changes:cancelRead', (event, requestId: unknown) => {
    const id = z.string().uuid().parse(requestId)
    for (const reader of readersByOwner.get(event.sender)?.values() ?? []) reader.cancel(id)
  })
  handleAgentIpc('agent:queuedInputs:list', (): AgentQueuedInput[] => (
    currentRuntime().listQueuedInputs()
  ))
  handleAgentIpc('agent:queuedInputs:enqueue', (
    _event,
    input: AgentQueuedInputCreate
  ): Promise<AgentQueuedInput> => pendingWorkspaceMutations.then(() => currentRuntime().enqueueQueuedInput(input)))
  handleAgentIpc('agent:queuedInputs:remove', (
    _event,
    threadId: string,
    queuedInputId: string
  ): Promise<boolean> => currentRuntime().removeQueuedInput(threadId, queuedInputId))
  handleAgentIpc('agent:queuedInputs:markFailed', (
    _event,
    threadId: string,
    queuedInputId: string,
    error: string
  ): AgentQueuedInput => currentRuntime().markQueuedInputFailed(threadId, queuedInputId, error))
  handleAgentIpc('agent:queuedInputs:retry', (
    _event,
    threadId: string,
    queuedInputId: string
  ): AgentQueuedInput => currentRuntime().retryQueuedInput(threadId, queuedInputId))
  handleAgentIpc('agent:threads:get', (
    _event,
    threadId: string
  ): Promise<AgentThreadSnapshot> => currentRuntime().getSnapshot(threadId).then(displaySnapshot))
  handleAgentIpc('agent:threads:update', async (
    _event,
    threadId: string,
    input: AgentThreadUpdate
  ) => {
    if ('projectId' in input) throw new Error('Conversation project cannot be changed.')
    if (input.modelConfigId === null) {
      // Clearing a child binding restores inheritance; the database checks ownership.
      return currentRuntime().updateThread(threadId, input)
    }
    if (input.modelConfigId !== undefined || input.modelParameterPresetId !== undefined) {
      const config = await getAppConfigSnapshot()
      const thread = currentDatabase(threadId).getThread(threadId)
      if (!thread) throw new Error(`Thread ${threadId} was not found.`)
      const modelConfigId = input.modelConfigId ?? thread.modelConfigId
      const model = findResolvedModelConfig(config, modelConfigId)
      if (!model) {
        throw new Error(`Model configuration not found: ${modelConfigId ?? ''}`)
      }
      const requestedPresetId = input.modelParameterPresetId === undefined && input.modelConfigId !== undefined
        ? model.defaultParameterPresetId
        : input.modelParameterPresetId
      if (requestedPresetId && !model.parameterPresets?.some((preset) => preset.id === requestedPresetId)) {
        throw new Error(`Model parameter preset not found: ${requestedPresetId}`)
      }
      input = {
        ...input,
        ...(input.modelConfigId !== undefined || input.modelParameterPresetId !== undefined
          ? { modelParameterPresetId: requestedPresetId ?? null }
          : {})
      }
    }
    return currentRuntime().updateThread(threadId, input)
  })
  handleAgentIpc('agent:threads:setAccessMode', (
    _event,
    threadId: string,
    accessMode: AgentAccessMode
  ) => {
    currentRuntime().databaseForThread(threadId)
    return currentStorage().setAccessMode(threadId, accessMode)
  })
  handleAgentIpc('agent:threads:delete', async (_event, threadId: string): Promise<void> => {
    await currentRuntime().deleteThread(threadId)
    panelPages.closeWhere(content => (content.kind === 'files' || content.kind === 'subagent' || content.kind === 'modelInput') && content.threadId === threadId)
  })
  handleAgentIpc('agent:storage:getUsage', (): Promise<AgentStorageUsageSnapshot> => (
    currentRuntime().getStorageUsage()
  ))
  handleAgentIpc('agent:activities:get', (_event, input: AgentRunReferenceInput): AgentRunActivity => {
    const parsed = z.object({ threadId: z.string().min(1), runId: z.string().min(1) }).strict().parse(input)
    return displayRunSummary(parsed.threadId, currentRuntime().loadEarlierActivities({ ...parsed, beforeSequence: Number.MAX_SAFE_INTEGER }))
  })
  const activityScope = { threadId: z.string().min(1), runId: z.string().min(1) }
  const activityReads = new WeakMap<WebContents, Map<string, AbortController>>()
  handleAgentIpc('agent:activities:directory', async (event, input: unknown): Promise<ActivityDirectoryResult> => {
    const parsed = z.object({ ...activityScope, requestId: z.string().min(1), subagentId: z.string().min(1).optional(),
      parentId: z.string().min(1).optional(), version: z.string().min(1).optional() }).strict().parse(input)
    let reads = activityReads.get(event.sender)
    if (!reads) {
      reads = new Map(); activityReads.set(event.sender, reads)
      const owned = reads
      event.sender.once('destroyed', () => { for (const controller of owned.values()) controller.abort(); owned.clear() })
    }
    reads.get(parsed.requestId)?.abort()
    const controller = new AbortController(); reads.set(parsed.requestId, controller)
    try { return await currentRuntime().loadActivityDirectory(parsed, controller.signal) }
    catch (error) {
      if (controller.signal.aborted && error === controller.signal.reason) return { cancelled: true }
      throw error
    }
    finally { if (reads.get(parsed.requestId) === controller) reads.delete(parsed.requestId) }
  })
  handleAgentIpc('agent:activities:cancel', (event, input: unknown) => {
    const requestId = z.string().min(1).parse(input)
    activityReads.get(event.sender)?.get(requestId)?.abort()
  })
  handleAgentIpc('agent:activities:detail', (_event, input: unknown) => {
    const parsed = z.object({ ...activityScope, kind: z.enum(['model', 'tool', 'summary', 'memory', 'skill', 'subagent', 'message']),
      id: z.string().min(1), subagentId: z.string().min(1).optional(),
      previewFrom: z.number().int().nonnegative().optional(),
      field: z.enum(['text', 'reasoning', 'reasoningPreview', 'usage', 'args', 'output', 'hasModelInput', 'modelInput', 'result', 'error', 'message', 'imageLimitWarnings', 'toolInputState']).optional() }).strict()
      .refine(value => value.field !== 'usage' || value.kind === 'model')
      .refine(value => value.previewFrom === undefined || value.kind === 'model' && value.field === 'reasoningPreview').parse(input)
    const database = currentRuntime().databaseForThread(parsed.threadId)
    if (parsed.kind === 'message' || parsed.kind === 'skill') {
      const detail = database.messages.displayMessageDetail(parsed.threadId, parsed.runId, parsed.id)
      if (parsed.kind === 'message') {
        const message = displayMessage(parsed.threadId, detail.message)
        const attachments = database.resources.listAttachmentsForMessages(parsed.threadId, [message.id])
        return { message: attachments.length ? { ...message, attachments } : message }
      }
      if (!detail.message.skillInvocation) throw new Error('Skill activity was not found.')
      return { text: detail.message.skillInvocation.promptText }
    }
    const detail = database.messages.activities.getDisplayDetail(parsed)
    // Model input reads are already scoped to the requested field and its
    // dispatch state, which the window follows through retries.
    if (parsed.kind === 'tool' && (parsed.field === 'modelInput' || parsed.field === 'hasModelInput')) return detail
    return parsed.field ? { [parsed.field]: detail[parsed.field] } : detail
  })
  handleAgentIpc('agent:activities:subagent', (_event, input: AgentRunReferenceInput & { subagentId: string }): AgentSubagentActivity => {
    const parsed = z.object({ threadId: z.string().min(1), runId: z.string().min(1), subagentId: z.string().min(1) }).parse(input)
    const database = currentDatabase(parsed.threadId)
    if (database.getRun(parsed.runId)?.threadId !== parsed.threadId) throw new Error('Activity run belongs to another conversation.')
    const activity = database.getSubagentActivity(parsed.runId, parsed.subagentId)
    if (!activity) throw new Error('Subagent activity was not found.')
    return { ...activity, delegation: activity.delegation && displayTool(parsed.threadId, parsed.runId, activity.delegation),
      result: undefined, error: activity.error && [...activity.error.slice(0, 240)].join(''), detailsDeferred: true,
      detail: activityReference(parsed.threadId, parsed.runId, 'subagent', activity.id) }
  })
  handleAgentIpc('agent:context:status', (_event, threadId: unknown) => (
    currentRuntime().getContextStatus(z.string().min(1).parse(threadId))
  ))
  handleAgentIpc('agent:context:preview', (
    _event,
    input: AgentSystemContextPreviewInput
  ): Promise<AgentSystemContextPreview> => currentRuntime().previewSystemContext(input))
  handleAgentIpc('agent:context:previewModelRequest', (
    _event,
    input: AgentModelRequestPreviewInput
  ): Promise<AgentModelRequestPreview> => currentRuntime().previewModelRequest(input))
  handleAgentIpc('agent:context:saveModelRequest', async (
    event,
    content: unknown
  ): Promise<string | null> => {
    if (typeof content !== 'string' || !content) {
      throw new Error('The model request preview is empty.')
    }
    if (Buffer.byteLength(content, 'utf8') > maximumModelRequestPreviewBytes) {
      throw new Error('The model request preview is too large to save.')
    }
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
    const result = await showModalSaveDialog(dialogParentFromEvent(event), {
      title: 'Save model request',
      defaultPath: `anas-model-request-${timestamp}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (result.canceled || !result.filePath) return null
    await writeFile(result.filePath, `${content}\n`, 'utf8')
    return result.filePath
  })
  const submitRun = async (
    event: IpcMainInvokeEvent,
    input: AgentRunSubmissionInput
  ): Promise<AgentRunSubmission> => {
    const submissionId = normalizeAgentRunSubmissionId(input.requestId)
    const pending = pendingRunSubmissions.get(submissionId)
    if (pending) return pending
    const submit = async (): Promise<AgentRunSubmission> => {
      const existing = currentRuntime().getRunSubmission(submissionId)
      if (existing) return existing
      const confirmSpeech = input.threadId ? currentStorage().captureWorkspaceSpeech(input.threadId) : undefined
      const config = await getAppConfigSnapshot()
      const thread = input.threadId ? currentDatabase(input.threadId).getThread(input.threadId) : undefined
      if (input.threadId && !thread) throw new Error(`Thread ${input.threadId} was not found.`)
      const modelConfigId = thread ? thread.modelConfigId : input.newThread?.modelConfigId ?? config.defaultModelId
      const selectedModel = findResolvedModelConfig(config, modelConfigId)
      if (!selectedModel) throw new Error(modelConfigId
        ? `The selected model or its provider no longer exists: ${modelConfigId}. Select another model and send again.`
        : 'No model is selected for this conversation. Select a model and send again.')
      const hasRequestedPreset = Boolean(input.newThread && Object.hasOwn(input.newThread, 'modelParameterPresetId'))
      const modelParameterPresetId = thread
        ? thread.modelParameterPresetId
        : hasRequestedPreset
          ? input.newThread?.modelParameterPresetId ?? undefined
          : selectedModel.defaultParameterPresetId
      if (modelParameterPresetId && !selectedModel.parameterPresets?.some((preset) => preset.id === modelParameterPresetId)) {
        throw new Error(`Model parameter preset not found: ${modelParameterPresetId}`)
      }
      if (!selectedModel.capabilities.vision && input.attachments?.some((attachment) => attachment.kind === 'image')) {
        throw new Error('The current model does not support image attachments.')
      }
      const executionInput = createAgentRunSubmissionExecutionInput(input.newThread
        ? {
            ...input,
            newThread: {
              ...input.newThread,
              modelConfigId: selectedModel.id,
              modelParameterPresetId: modelParameterPresetId ?? null
            }
          }
        : input)
      if (input.review !== undefined) {
        if (!selectedModel.capabilities.toolUse) throw new Error('Code review requires a model with tool use enabled.')
        if (input.attachments?.length || input.content?.length) throw new Error('A code review must use only its selected changes; submit attachments separately.')
        executionInput.codeReview = await captureCodeReview(currentDatabase(input.review.kind === 'recorded' ? input.review.threadId : input.threadId), input.review, thread?.projectId ?? executionInput.newThread!.projectId)
        executionInput.text = codeReviewPrompt(executionInput.codeReview)
        delete executionInput.displayText
      }
      if (hasModelImageLimits(selectedModel.imageLimits)) {
        const database = input.threadId ? currentRuntime().databaseForThread(input.threadId) : undefined
        const history = database?.runs.store.readHistory(executionInput.threadId)
        const messages: ConversationMessage[] = (history?.messages.slice(history.context.summary?.cutoffIndex ?? 0) ?? [])
          .map(record => ({ ...record.value, id: record.id }))
        try {
          await validateSubmittedImageAttachments(executionInput, selectedModel, messages,
            database?.resources.listAttachmentsForThread(executionInput.threadId))
        } catch (error) {
          if (!(error instanceof ModelImageSelectionError)) throw error
          const latestConfig = await getAppConfigSnapshot()
          const t = await getConfiguredTranslator(latestConfig.settings.language)
          throw new ModelSelectionError(error.localizedMessage(t), { cause: error })
        }
      }
      subscribeAgentEvents(event.sender)
      const result = await currentRuntime().submitRunWithAttachments(executionInput, confirmSpeech)
      return {
        thread: result.thread,
        run: result.run,
        ...(result.userMessage ? { userMessage: result.userMessage } : {})
      }
    }
    const submission = input.newThread
      ? enqueueWorkspaceMutation(submit)
      : pendingWorkspaceMutations.then(submit)
    pendingRunSubmissions.set(submissionId, submission)
    try {
      return await submission
    } finally {
      if (pendingRunSubmissions.get(submissionId) === submission) {
        pendingRunSubmissions.delete(submissionId)
      }
    }
  }
  handleAgentIpc('agent:runs:submit', submitRun)
  handleAgentIpc('agent:panels:review', async (event, pageId: string, value: unknown, navigationId: unknown): Promise<void> => {
    const view = panelPages.fromPage(event, pageId)
    const content = view.content
    if (content.kind !== 'files') throw new Error('File changes panel required.')
    if (typeof navigationId !== 'string' || navigationId !== content.navigationId) throw new Error('Panel context changed. Retry from the current file changes.')
    validatePanelContext(content)
    const review = codeReviewRequestSchema.parse(value)
    if (review.kind === 'git' ? review.projectId !== content.projectId : review.threadId !== content.threadId) throw new Error('Review must belong to the panel context.')
    const project = await getProject(content.projectId)
    const state = panelPages.pageState(event, pageId)
    const title = panelLabel(state.language, 'review_title')
    const submission = await submitRun(event, {
      requestId: randomUUID(), text: title, review,
      ...(content.threadId ? { threadId: content.threadId } : { newThread: {
        title, projectId: content.projectId, modelConfigId: content.draft?.modelConfigId ?? project.modelConfigId,
        modelParameterPresetId: content.draft ? content.draft.modelParameterPresetId : project.modelParameterPresetId,
        accessMode: content.draft?.accessMode ?? project.accessMode
      } })
    })
    // Finish in the captured context, but never restore it after the user navigates away.
    const current = panelPages.pageContent(pageId)
    if (!content.threadId && current?.kind === 'files' && current.navigationId === navigationId) {
      panelPages.updateContent(view.viewId, { ...content, threadId: submission.thread.id, navigationId: randomUUID(), draft: undefined })
    }
    for (const window of BrowserWindow.getAllWindows()) if (isMainRendererWindow(window)) window.webContents.send('panels:reviewStarted', submission.thread.id,
      { projectId: content.projectId, threadId: content.threadId })
  })
  handleAgentIpc('agent:runs:compress', async (
    event,
    threadId: string
  ): Promise<AgentRun> => {
    const thread = currentDatabase(threadId).getThread(threadId)
    if (!thread) throw new Error(`Thread ${threadId} was not found.`)
    const runId = randomUUID()
    subscribeAgentEvents(event.sender)
    const { run } = await currentRuntime().startCompression(threadId, runId)
    return run
  })
  handleAgentIpc('agent:runs:recover', (
    event,
    threadId: string
  ): boolean => {
    subscribeAgentEvents(event.sender)
    const dispatch = currentRuntime().recoverRun(threadId)
    if (!dispatch) return false
    return true
  })
  handleAgentIpc('agent:runs:retryModel', async (event, input: AgentModelRetryInput): Promise<AgentRun> => {
    if (!input || typeof input.threadId !== 'string' || !input.threadId || typeof input.runId !== 'string' || !input.runId
      || typeof input.expectedRevisionId !== 'string' || !input.expectedRevisionId || typeof input.withholdToolResults !== 'boolean') throw new Error('Invalid model retry request.')
    subscribeAgentEvents(event.sender)
    const { run } = await currentRuntime().retryModel(input)
    return run
  })
  handleAgentIpc('agent:runs:resume', async (
    event,
    input: AgentResumeInput
  ): Promise<AgentRun> => {
    subscribeAgentEvents(event.sender)
    const { run } = await currentRuntime().resumeRun(input)
    return run
  })
  handleAgentIpc('agent:runs:steer', (
    _event,
    input: AgentRunDirectionInput
  ): Promise<boolean> => currentRuntime().steerRun(input))
  handleAgentIpc('agent:runs:steer:remove', (
    _event,
    input: AgentRunDirectionReferenceInput
  ): Promise<boolean> => currentRuntime().removeSteer(input))
  handleAgentIpc('agent:runs:cancel', (
    _event,
    input: AgentRunReferenceInput
  ): AgentRunCancellationResult => currentRuntime().cancelRun(input))
  handleAgentIpc('agent:messages:truncate', async (
    _event,
    input: AgentMessageRangeInput
  ): Promise<AgentThreadSnapshot> => {
    return displaySnapshot(await currentRuntime().truncateMessages(input))
  })
  handleAgentIpc('agent:messages:prepareEdit', async (
    _event,
    input: AgentMessageRangeInput
  ): Promise<AgentMessageEditResult> => {
    const result = await currentRuntime().prepareMessageEdit(input)
    return { ...result, snapshot: displaySnapshot(result.snapshot) }
  })
  handleAgentIpc('agent:messages:regenerate', async (
    event,
    input: AgentMessageRegenerateInput
  ): Promise<AgentRun> => {
    subscribeAgentEvents(event.sender)
    const { run } = await currentRuntime().regenerateMessage(
      createAgentMessageRegenerateExecutionInput(input)
    )
    return run
  })
  handleAgentIpc('agent:messages:loadEarlier', async (
    _event,
    input: AgentMessageWindowInput
  ): Promise<AgentThreadSnapshot> => currentRuntime().loadEarlierMessages(input).then(displaySnapshot))
}

export function notifyMemoryChanged(): void {
  for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) {
    try { window.webContents.send('memory:changed') }
    catch (error) { runtimeLog('warn', 'memory', 'Failed to notify a window of changed memory.', { error }) }
  }
}

export function hasAgentWork(): boolean {
  return activeAgentIpcOperations > 0 || pendingRunSubmissions.size > 0 || (runtime?.hasLiveWork() ?? false)
}

export async function closeAgentRuntime(options: {
  allowIncomplete?: boolean
  timeoutMs?: number
  preserveExpertSessions?: boolean
} = {}): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? agentRuntimeCloseTimeoutMs
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0) {
    throw new Error('Agent runtime close timeout must be a non-negative safe integer.')
  }
  const attempt = agentRuntimeLifecycle === 'closed' ? Promise.resolve(true)
    : agentRuntimeCloseAttempt ?? beginAgentRuntimeClose(timeoutMs, options.preserveExpertSessions === true)
  agentRuntimeCloseAttempt = attempt
  try {
    const closed = await attempt
    if (closed) {
      if (!options.preserveExpertSessions) await closeSuspendedExpertSessions()
      return true
    }
    runtimeLog('warn', 'agent', 'Agent runtime did not stop before the close deadline.')
    if (options.allowIncomplete) return false
    throw new Error(
      'Agent runtime is still stopping background work. Try the data operation again after it finishes.'
    )
  } catch (error) {
    if (options.allowIncomplete) {
      runtimeLog('warn', 'agent', 'Agent runtime close failed during application shutdown.', {
        error
      })
      return false
    }
    resumeAfterIncompleteClose()
    throw error
  }
}

export async function initializeAgentRuntime(): Promise<void> {
  if (agentRuntimeLifecycle === 'closing') {
    throw new Error('Agent runtime is still closing.')
  }
  if (agentRuntimeLifecycle === 'closed') {
    agentRuntimeLifecycle = 'open'
    agentRuntimeCloseAttempt = undefined
  }
  await currentRuntime().restoreExpertSessions(suspendedExpertSessions)
  await currentRuntime().waitForStartupCleanup()
  currentRuntime().memory.start()
}

export async function recoverPendingProjectDeletion(): Promise<boolean> {
  const current = currentStorage()
  return recoverProjectDeletion(
    (threadId) => current.getThread(threadId) !== null,
    (projectId) => current.completeProjectDeletion(projectId)
  )
}

export async function deleteProjectLifecycle(projectId: string): Promise<ProjectDeleteResult> {
  return enqueueWorkspaceMutation(async () => {
    await recoverPendingProjectDeletion()
    const result = await currentRuntime().deleteProject(projectId)
    panelPages.closeWhere(content => 'projectId' in content && content.projectId === projectId)
    return result
  })
}

export async function deleteProjectThreadsLifecycle(projectId: string): Promise<ProjectDeleteResult> {
  return enqueueWorkspaceMutation(async () => {
    await recoverPendingProjectDeletion()
    const result = await currentRuntime().deleteProjectThreads(projectId)
    panelPages.closeWhere(content => (content.kind === 'files' || content.kind === 'subagent' || content.kind === 'modelInput') && content.projectId === projectId && !!content.threadId)
    return result
  })
}
