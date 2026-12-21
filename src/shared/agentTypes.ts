import type { AppSettings, ProjectCreateRequest, ProjectModelSelection, SelectedAttachment, StorageUsageValue } from './types'
import type { CodeReviewRequest, CodeReviewPresentation } from './codeReview'
import type { AgentBackgroundCleanup } from './backgroundCleanup'
import type { SkillShortcut } from './skillShortcuts'

export type AgentThreadStatus = 'idle' | 'running' | 'interrupted' | 'failed'
export type AgentAccessMode = 'strict_approval' | 'smart_approval' | 'full_access'

export function isAgentThreadLocked(status: AgentThreadStatus | undefined): boolean {
  return status === 'running' || status === 'interrupted'
}

export interface AgentThread {
  id: string
  title: string
  projectId: string
  modelConfigId?: string
  modelParameterPresetId?: string
  pinned: boolean
  accessMode: AgentAccessMode
  status: AgentThreadStatus
  userTurnCount: number
  createdAt: string
  updatedAt: string
}

export interface AgentThreadCreate {
  title?: string
  projectId?: string
  accessMode?: AgentAccessMode
  modelConfigId?: string
  modelParameterPresetId?: string | null
}

export interface AgentThreadUpdate {
  title?: string
  pinned?: boolean
  /** Null restores a subagent's inherited model selection. Root conversations require an explicit model. */
  modelConfigId?: string | null
  modelParameterPresetId?: string | null
}

export type AgentWorkspaceState = {
  mode: 'thread'
  threadId: string
} | {
  mode: 'new_thread'
  projectId: string
  modelConfigId?: string
  modelParameterPresetId: string | null
}

export interface AgentThreadCleanupFailure {
  threadId: string
  error: string
}

export interface AgentThreadCleanupResult {
  deleted: number
  skipped: number
  failed: number
  deletedThreadIds: string[]
  skippedThreadIds: string[]
  failures: AgentThreadCleanupFailure[]
}

export interface AgentSystemContextPreviewInput {
  projectId?: string
  project: ProjectCreateRequest
  settings: AppSettings
  currentModelSelection?: ProjectModelSelection
}

export interface AgentSystemContextPreview {
  content: string
  unavailableReason?: 'model_not_selected'
}

export type AgentModelRequestPreviewInput = AgentSystemContextPreviewInput

export type AgentModelRequestPreview = AgentSystemContextPreview

export type AgentRunStatus = 'running' | 'interrupted' | 'completed' | 'failed' | 'cancelled'

export interface AgentRun {
  id: string
  threadId: string
  operation: 'agent' | 'compression'
  status: AgentRunStatus
  createdAt: string
  updatedAt: string
  error?: string
  backgroundCleanup?: AgentBackgroundCleanup
}

export type AgentContentBlock =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string; summary?: string }
  | { type: 'image'; mimeType?: string; data?: string; url?: string; path?: string }
  | { type: 'file'; name: string; mimeType?: string; path?: string; data?: string; url?: string }
  | { type: 'json'; value: unknown }

export type AgentAttachmentContextPolicy = 'one_turn' | 'conversation'

export interface AgentAttachmentInput {
  path: string
  name: string
  sourcePath?: string
  mimeType: string
  size: number
  kind: 'image' | 'text' | 'binary'
  textTruncated?: boolean
  contextPolicy: AgentAttachmentContextPolicy
}

export interface AgentAttachmentArtifact {
  id: string
  threadId: string
  messageId: string
  runId: string
  name: string
  sourcePath?: string
  mimeType: string
  size: number
  kind: AgentAttachmentInput['kind']
  path: string
  available: boolean
  textTruncated: boolean
  contextPolicy: AgentAttachmentContextPolicy
  createdAt: string
}

export interface AgentToolCall {
  id: string
  name: string
  args: unknown
}

export interface AgentToolApproval {
  status: 'pending_approval'
  interruptId: string
  actionIndex: number
}

export interface AgentSkillInvocation extends SkillShortcut {
  detail?: AgentActivityDetailReference
  promptText: string
}

export interface AgentToolActivity {
  /** Display-only reference to a single loaded expert in the frozen catalog. */
  expertKey?: string
  detail?: AgentActivityDetailReference
  freeform?: boolean
  call: AgentToolCall
  sequence: number
  status: 'running' | 'completed'
  approval?: AgentToolApproval
  output?: unknown
  subagentId?: string
  startedAt?: string
  completedAt?: string
}

/** Transient reception metadata only. Complete input arrives with the tool call. */
export interface AgentToolCallProgress {
  index: number
  callId?: string
  name: string
  characterCount: number
  complete: boolean
}

export interface AgentModelActivity {
  imageLimitWarnings?: string[]
  hasImageLimitWarnings?: boolean
  detail?: AgentActivityDetailReference
  hasText?: boolean
  hasReasoning?: boolean
  hasToolCalls?: boolean
  recovery?: import('./modelRecovery').ModelRecoveryState
  id: string
  messageId?: string
  sequence: number
  /** One-based model order within this run and subagent; absent only before database registration. */
  round?: number
  status: 'running' | 'completed'
  subagentId?: string
  text: string
  reasoning: string
  reasoningSummary?: string
  toolCallIds: string[]
  toolCallProgress?: AgentToolCallProgress[]
  startedAt?: string
  completedAt?: string
}

export type AgentSubagentActivityStatus =
  | 'running'
  | 'interrupted'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface AgentSubagentActivity {
  /** Stable package reference; artwork is resolved from current UI configuration. */
  resourceKey?: string
  delegation?: AgentToolActivity
  activityCounts?: { modelCount: number; toolCount: number; subagentCount: number; lastSequence?: number }
  detail?: AgentActivityDetailReference
  id: string
  name: string
  sequence: number
  status: AgentSubagentActivityStatus
  parentSubagentId?: string
  result?: unknown
  error?: string
  startedAt?: string
  completedAt?: string
  detailsDeferred?: boolean
}

export interface AgentContextSummary {
  detail?: AgentActivityDetailReference
  id: string
  sequence: number
  status: 'running' | 'completed'
  summaryText: string
  activatedAfterMessageIndex?: number
  coveredThroughMessageId?: string
  firstPreservedMessageId?: string
  firstPreservedActivitySequence?: number
  inputTokensBefore?: number
  inputTokensAfter?: number
  createdAt: string
}

export interface AgentMemoryRecall {
  detail?: AgentActivityDetailReference
  id: string
  sequence: number
  query: string
  promptText: string
  memoryCount: number
  agentName?: string
  createdAt: string
}

export interface AgentRunActivity {
  display?: { modelCount: number; toolCount: number; subagentCount: number; lastSequence?: number; finalMessageId?: string }
  runId: string
  operation: AgentRun['operation']
  status: AgentRunStatus
  error?: string
  backgroundCleanup?: AgentRun['backgroundCleanup']
  createdAt: string
  updatedAt: string
  models: AgentModelActivity[]
  tools: AgentToolActivity[]
  subagents: AgentSubagentActivity[]
  memoryRecalls?: AgentMemoryRecall[]
  summaries?: AgentContextSummary[]
  activityWindow?: {
    startSequence: number | null
    endSequence: number | null
    totalCount: number
    hasEarlier: boolean
    hasLater?: boolean
  }
}

export interface AgentTokenModalityDetails {
  textTokens?: number
  imageTokens?: number
  audioTokens?: number
  videoTokens?: number
  documentTokens?: number
}

export interface AgentServerTokenUsage {
  inputTokens: number
  outputTokens: number
  totalTokens: number
  inputTokenDetails?: AgentTokenModalityDetails & {
    cacheReadTokens?: number
    cacheCreationTokens?: number
  }
  outputTokenDetails?: AgentTokenModalityDetails & {
    reasoningTokens?: number
  }
}

export interface AgentContextStatus {
  runId?: string
  modelConfigId: string
  modelContextKey?: string
  estimatedInputTokens: number
  /** Current effective context, including additions after a valid provider snapshot. */
  currentContextTokens: number
  serverUsage?: AgentServerTokenUsage
  maxContextTokens: number
  maxOutputTokens: number
  inputCapacityTokens: number
  compressionEnabled: boolean
  compressionThreshold: number
  compressionThresholdTokens: number
  compressionApplied: boolean
  manualCompressionAvailable: boolean
  breakdown: {
    profileTokens: number
    systemInstructionTokens: number
    runtimeContextTokens: number
    workspaceTokens: number
    memoryTokens: number
    skillTokens: number
    toolDefinitionTokens: number
    messageTokens: number
    attachmentTokens: number
  }
}

export interface AgentMessage {
  imageLimitWarnings?: string[]
  /** Display identity shared with the corresponding streamed reply. */
  activityModelId?: string
  codeReview?: CodeReviewPresentation
  id: string
  role: 'user' | 'assistant' | 'tool' | 'system'
  content: AgentContentBlock[]
  attachments?: AgentAttachmentArtifact[]
  name?: string
  toolCallId?: string
  toolCalls?: AgentToolCall[]
  skillInvocation?: AgentSkillInvocation
  directionAfterToolCallIds?: string[]
  runId?: string
  createdAt?: string
}

export interface AgentApprovalPathPreview {
  actionIndex: number
  locator: Array<string | number>
  absolutePath: string
  source: 'relative' | 'default' | 'resolved' | 'canonical'
}

export interface AgentInterrupt {
  id: string
  value: unknown
  approvalGeneration: string
  pathPreviews?: AgentApprovalPathPreview[]
}

export interface AgentTodo {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export interface AgentModelRetryInput extends AgentRunReferenceInput {
  expectedRevisionId: string
  withholdToolResults: boolean
  discardLaterMessages?: boolean
}

export interface AgentModelRetryState {
  runId: string
  revisionId: string
  canWithholdToolResults: boolean
  requiresRollback: boolean
}

/** Display statistics for the latest user turn, independent of context occupancy. */
export interface AgentTurnStats {
  runId: string
  modelCalls: number
  modelMs: number
  toolCalls: number
  toolMs: number
  averageFirstTokenMs?: number
  tokensPerSecond?: number
  usage?: AgentServerTokenUsage
  usageCalls: number
}

export interface AgentThreadSnapshot {
  turnStats?: AgentTurnStats
  modelRetries?: AgentModelRetryState[]
  thread: AgentThread
  pendingRun?: AgentRun
  /** A terminal model run whose executor is still disposing or cleaning up. */
  settlingRun?: AgentRun
  messages: AgentMessage[]
  todos: AgentTodo[]
  interrupts: AgentInterrupt[]
  activities: AgentRunActivity[]
  contextStatus?: AgentContextStatus
  messageWindow: {
    startIndex: number
    shown: number
    total: number
    remaining: number
  }
}

export interface AgentRunInput {
  threadId: string
  text: string
  displayText?: string
  content?: AgentContentBlock[]
  attachments?: AgentAttachmentInput[]
  review?: CodeReviewRequest
}

export type AgentRunSubmissionInput = Omit<AgentRunInput, 'threadId'> & {
  requestId: string
} & (
  | { threadId: string; newThread?: never }
  | { threadId?: never; newThread: AgentThreadCreate }
)

export interface AgentRunSubmission {
  thread: AgentThread
  run: AgentRun
  /** Present for a newly started or still-active run; completed replays load the thread snapshot instead. */
  userMessage?: AgentMessage
}

export interface AgentMessageRangeInput {
  threadId: string
  messageId: string
}

export interface AgentMessageWindowInput {
  threadId: string
  beforeIndex: number
}

export interface AgentActivityWindowInput {
  threadId: string
  runId: string
  beforeSequence: number
}

export interface AgentActivityDetailReference extends AgentRunReferenceInput {
  kind: 'model' | 'tool' | 'summary' | 'memory' | 'skill' | 'subagent' | 'message'
  id: string
  subagentId?: string
}

export interface AgentActivityDetailInput extends AgentActivityDetailReference {
  field?: keyof AgentActivityDetail
  /** Read one bounded block to recover the wrap of a clipped paragraph. */
  previewFrom?: number
}

export interface ReasoningPreviewLine {
  /** UTF-16 position in the stream, including any earlier blank lines. */
  offset: number
  /** Present only when the preview starts inside a logical line. */
  paragraphStart?: number
  text: string
}

export interface AgentActivityDetail {
  usage?: AgentServerTokenUsage
  toolInputState?: 'pending' | 'unsent' | 'dispatched' | 'unknown'
  /** Returned with the result when known, otherwise queried on expansion. */
  hasModelInput?: boolean
  /** Present only when a dispatched payload differs from the original output. */
  modelInput?: unknown
  imageLimitWarnings?: string[]
  message?: AgentMessage
  text?: string
  reasoning?: string
  reasoningPreview?: ReasoningPreviewLine[]
  args?: unknown
  output?: unknown
  result?: unknown
  error?: string
}

/** Dependencies of an open input window, never part of its displayed payload. */
export interface AgentActivityDetailResult extends AgentActivityDetail {
  sharedImageCallIds?: string[]
}

export interface AgentMessageEditResult {
  skillPath?: string
  snapshot: AgentThreadSnapshot
  attachments: SelectedAttachment[]
}

export interface AgentMessageRegenerateInput extends AgentMessageRangeInput {
  skillPromptText?: string
}

export interface AgentStorageUsageSnapshot {
  conversations: StorageUsageValue
  memories: StorageUsageValue
}

export interface AgentRunReferenceInput {
  runId: string
  threadId: string
}

export interface AgentRunDirectionReferenceInput extends AgentRunReferenceInput {
  queuedInputId: string
}

export interface AgentRunDirectionInput extends AgentRunDirectionReferenceInput {
  text: string
  displayText?: string
  attachments?: AgentAttachmentInput[]
}

export type AgentQueuedInputStatus = 'queued' | 'failed'

export interface AgentQueuedInput {
  id: string
  threadId: string
  text: string
  displayText: string
  attachments: SelectedAttachment[]
  status: AgentQueuedInputStatus
  error?: string
  createdAt: string
}

export interface AgentQueuedInputCreate {
  id: string
  threadId: string
  text: string
  displayText?: string
  attachments?: AgentAttachmentInput[]
}

export type AgentRunCancellationResult = 'requested' | 'cancelled' | 'unchanged'

export type AgentApprovalDecision =
  | { type: 'approve' }
  | { type: 'reject'; message?: string }

export interface AgentInterruptResponse {
  interruptId: string
  decisions: AgentApprovalDecision[]
  expectedGeneration: string
}

export interface AgentResumeInput extends AgentRunReferenceInput {
  responses: AgentInterruptResponse[]
}

export interface AgentEventEnvelope {
  revision: number
  event: AgentRuntimeEvent
  replayActive: boolean
}

export interface AgentEventSubscriptionRequest {
  afterRevision?: number
}

export interface AgentEventSubscription {
  revision: number
  replay: AgentEventEnvelope[]
  replayComplete: boolean
}

/** Snapshot readers already cover events received before synchronization starts. */
export type AgentEventReplayMode = 'history' | 'sinceSyncStart'

export interface AgentApi {
  experts: import('./conversationExperts').ConversationExpertsApi
  processes: import('./processes').ProcessListApi
  userInput: import('./userInput').UserInputApi
  changes: {
    availability(input: import('./fileChanges').RoundChangeAvailabilityInput): Promise<import('./fileChanges').RoundChangeAvailability[]>
    gitContents(input: import('./gitChanges').GitContentInput, requestId: string): Promise<import('./diffContents').DiffContents>
    gitReferences(input: import('./gitChanges').GitReferenceQuery, requestId: string): Promise<import('./gitChanges').GitReadResponse<import('./gitChanges').GitReferenceResult>>
    rounds(input: import('./fileChanges').FileChangeRoundListInput, requestId: string): Promise<import('./fileChanges').FileChangeRoundListResult>
    roundFiles(input: import('./fileChanges').RoundFileChangesReadInput, requestId: string): Promise<import('./fileChanges').RoundFileChangesResult>
    roundContents(input: import('./fileChanges').RoundFileContentInput, requestId: string): Promise<import('./diffContents').DiffContents>
    cancelRead(requestId: string): Promise<void>
    git(input: import('./gitChanges').GitChangeReadInput, requestId: string): Promise<import('./gitChanges').GitReadResponse<import('./gitChanges').GitChangeResult>>
  }
  workspace: {
    get(): Promise<AgentWorkspaceState>
    set(state: AgentWorkspaceState): Promise<void>
  }
  threads: {
    list(): Promise<AgentThread[]>
    get(threadId: string): Promise<AgentThreadSnapshot>
    update(threadId: string, input: AgentThreadUpdate): Promise<AgentThread>
    setAccessMode(threadId: string, accessMode: AgentAccessMode): Promise<AgentThread>
    delete(threadId: string): Promise<void>
  }
  queuedInputs: {
    list(): Promise<AgentQueuedInput[]>
    enqueue(input: AgentQueuedInputCreate): Promise<AgentQueuedInput>
    remove(threadId: string, queuedInputId: string): Promise<boolean>
    markFailed(threadId: string, queuedInputId: string, error: string): Promise<AgentQueuedInput>
    retry(threadId: string, queuedInputId: string): Promise<AgentQueuedInput>
  }
  maintenance: {
    getStorageUsage(): Promise<AgentStorageUsageSnapshot>
  }
  runs: {
    submit(input: AgentRunSubmissionInput): Promise<AgentRunSubmission>
    compress(threadId: string): Promise<AgentRun>
    recover(threadId: string): Promise<boolean>
    resume(input: AgentResumeInput): Promise<AgentRun>
    retryModel(input: AgentModelRetryInput): Promise<AgentRun>
    steer(input: AgentRunDirectionInput): Promise<boolean>
    removeSteer(input: AgentRunDirectionReferenceInput): Promise<boolean>
    cancel(input: AgentRunReferenceInput): Promise<AgentRunCancellationResult>
  }
  messages: {
    truncate(input: AgentMessageRangeInput): Promise<AgentThreadSnapshot>
    prepareEdit(input: AgentMessageRangeInput): Promise<AgentMessageEditResult>
    regenerate(input: AgentMessageRegenerateInput): Promise<AgentRun>
    loadEarlier(input: AgentMessageWindowInput): Promise<AgentThreadSnapshot>
  }
  activities: {
    directory(input: import('./activityDirectory').ActivityDirectoryInput): Promise<import('./activityDirectory').ActivityDirectoryResult>
    cancel(requestId: string): Promise<void>
    detail(input: AgentActivityDetailInput): Promise<AgentActivityDetailResult>
    get(input: AgentRunReferenceInput): Promise<AgentRunActivity>
    subagent(input: AgentRunReferenceInput & { subagentId: string }): Promise<AgentSubagentActivity>
  }
  context: {
    status(threadId: string): Promise<AgentContextStatus | undefined>
    preview(input: AgentSystemContextPreviewInput): Promise<AgentSystemContextPreview>
    previewModelRequest(input: AgentModelRequestPreviewInput): Promise<AgentModelRequestPreview>
    saveModelRequest(content: string): Promise<string | null>
  }
  onEvent(
    listener: (event: AgentRuntimeEvent) => void,
    subscribed?: () => void | Promise<void>,
    subscriptionError?: (message: string) => void,
    replay?: AgentEventReplayMode
  ): () => void
}

/** Lightweight text deltas keep only whether their discarded body had visible content. */
type AgentModelDelta =
  | (Extract<AgentContentBlock, { type: 'text' }> & { hasText?: boolean })
  | Extract<AgentContentBlock, { type: 'reasoning' }>

export type AgentRuntimeEvent =
  | { type: 'file_changes'; runId: string; threadId: string }
  | { type: 'tool_input_changed'; threadId: string; runId: string; callId: string; subagentId?: string }
  | { type: 'run_started'; run: AgentRun; newUserTurn: true; userMessage: AgentMessage }
  | { type: 'run_started'; run: AgentRun; newUserTurn: false; userMessage?: AgentMessage }
  | { type: 'run_interrupted'; run: AgentRun; interrupts: AgentInterrupt[]; snapshot?: AgentThreadSnapshot }
  | { type: 'run_completed'; run: AgentRun; snapshot?: AgentThreadSnapshot }
  | { type: 'run_failed'; run: AgentRun; error: string }
  | { type: 'run_cleanup'; run: AgentRun; cleanup: NonNullable<AgentRun['backgroundCleanup']>; reply?: AgentMessage }
  | { type: 'run_recovery_failed'; run: AgentRun; error: string; snapshot?: AgentThreadSnapshot }
  | { type: 'run_cancelled'; run: AgentRun }
  | { type: 'run_settled'; runId: string; threadId: string; operation: AgentRun['operation']; status: AgentRunStatus }
  | { type: 'direction_applied'; runId: string; threadId: string; queuedInputId: string; message: AgentMessage }
  | { type: 'model_started'; runId: string; threadId: string; model: AgentModelActivity }
  | { type: 'model_delta'; runId: string; threadId: string; modelId: string; subagentId?: string; delta: AgentModelDelta }
  | { type: 'model_tool_calls'; runId: string; threadId: string; modelId: string; subagentId?: string; progress: AgentToolCallProgress[] }
  | { type: 'model_completed'; runId: string; threadId: string; model: AgentModelActivity }
  | { type: 'tool_started'; runId: string; threadId: string; call: AgentToolCall; freeform?: boolean; sequence: number; subagentId?: string; startedAt?: string }
  | { type: 'tool_approval_requested'; runId: string; threadId: string; call: AgentToolCall; freeform?: boolean; approval: AgentToolApproval; sequence: number; subagentId?: string; startedAt?: string }
  | { type: 'tool_completed'; runId: string; threadId: string; call: AgentToolCall; freeform?: boolean; sequence: number; output: unknown; subagentId?: string; startedAt?: string; completedAt?: string }
  | { type: 'todos_updated'; runId: string; threadId: string; todos: AgentTodo[] }
  | { type: 'subagent_updated'; runId: string; threadId: string; subagent: AgentSubagentActivity }
  | { type: 'context_compression_started'; runId: string; threadId: string; summary: AgentContextSummary }
  | { type: 'context_compression_completed'; runId: string; threadId: string; summary: AgentContextSummary }
  | { type: 'context_compression_discarded'; runId: string; threadId: string; summaryId: string }
  | { type: 'context_status_updated'; runId: string; threadId: string; status?: AgentContextStatus }
  | { type: 'turn_stats_updated'; runId: string; threadId: string; stats: AgentTurnStats }
