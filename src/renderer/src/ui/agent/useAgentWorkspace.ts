import { dispatchWorkspaceAction } from './workspaceDispatch'
import { agentActionError } from './agentErrorMessage'
import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import {
  isAgentThreadLocked,
  type AgentInterruptResponse,
  type AgentModelRetryState,
  type AgentAccessMode,
  type AgentContextStatus,
  type AgentMessage,
  type AgentRun,
  type AgentRunSubmissionInput,
  type AgentRuntimeEvent,
  type AgentThread,
  type AgentThreadSnapshot,
  type AgentTurnStats,
  type AgentWorkspaceState
} from '@shared/agentTypes'
import { applyRunActivityEvent } from '@shared/agentActivityProjection'
import { boundedDisplayRun, displaySnapshot, displayEvent, displayMessage } from '@shared/activityDisplay'
import { DEFAULT_WORKSPACE_PROJECT_ID, type SelectedAttachment } from '@shared/types'
import {
  loadAgentThreadSnapshotAndRecover,
  recoveryFailedSnapshotProjection,
  reconcileRecoveryFailedAgentRunViews,
  reconcileRecoveredAgentRunViews,
  terminalEventMatchesRun,
  type RecoveredAgentRunView
} from './agentRecoveryHandshake'
import { AgentSnapshotReadiness } from './agentSnapshotReadiness'
import {
  createThreadErrorState,
  forgetThreadErrors,
  threadErrorFor,
  updateThreadError
} from './threadErrors'
import { mergeActivityPage, preserveEarlierActivities } from './activityPagination'
import { projectInitialAgentSubmission } from './agentSubmissionProjection'
import { useQueuedAgentMessages } from './useQueuedAgentMessages'
import { selectedAttachmentInput } from '../chat/attachmentUtils'

export type AgentRunView = RecoveredAgentRunView & {
  /** Current instance reports only; run_started clears this on every resume. */
  liveContextStatus?: AgentContextStatus
}

export interface AgentThreadView extends AgentThreadSnapshot {
  /** Display only while awaiting the first response or a cancellation snapshot. */
  previousTurnStats?: AgentTurnStats
}

interface AgentWorkspaceProjection {
  snapshots: Record<string, AgentThreadView>
  runs: Record<string, AgentRunView>
}

interface UseAgentWorkspaceOptions {
  onAppError(message: string | undefined): void
}

function threadTitle(text: string): string {
  const title = text.replace(/\s+/g, ' ').trim()
  if (!title) return 'New Thread'
  return title.length > 48 ? `${title.slice(0, 47)}…` : title
}

function sortThreads(items: AgentThread[]): AgentThread[] {
  return items.sort((left, right) =>
    Number(right.pinned) - Number(left.pinned)
    || Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
  )
}

function sameWorkspaceState(left: AgentWorkspaceState | undefined, right: AgentWorkspaceState): boolean {
  if (!left || left.mode !== right.mode) return false
  if (left.mode === 'thread' && right.mode === 'thread') return left.threadId === right.threadId
  if (left.mode !== 'new_thread' || right.mode !== 'new_thread') return false
  return left.projectId === right.projectId
    && left.modelConfigId === right.modelConfigId
    && left.modelParameterPresetId === right.modelParameterPresetId
}

function isApprovalGenerationMismatch(error: unknown): boolean {
  return error instanceof Error
    && error.message.includes('does not match its current approval generation')
}

function statsForRun(snapshot: AgentThreadView, run: AgentRun): Pick<AgentThreadView, 'turnStats' | 'previousTurnStats'> {
  if (run.operation !== 'agent' || snapshot.turnStats?.runId === run.id) {
    return { turnStats: snapshot.turnStats, previousTurnStats: undefined }
  }
  return { turnStats: undefined, previousTurnStats: snapshot.turnStats ?? snapshot.previousTurnStats }
}

function updateMessage(
  snapshot: AgentThreadSnapshot,
  message: AgentMessage
): AgentThreadSnapshot {
  const index = snapshot.messages.findIndex((item) => item.id === message.id)
  const appended = index < 0
  return {
    ...snapshot,
    messages: appended
      ? [...snapshot.messages, message]
      : snapshot.messages.map((item) => item.id === message.id ? message : item),
    messageWindow: appended
      ? {
          ...snapshot.messageWindow,
          shown: snapshot.messageWindow.shown + 1,
          total: snapshot.messageWindow.total + 1
        }
      : snapshot.messageWindow
  }
}

export function useAgentWorkspace({ onAppError }: UseAgentWorkspaceOptions) {
  const { t } = useTranslation()
  const [threads, setThreads] = useState<AgentThread[]>([])
  const [{ snapshots, runs }, setProjection] = useState<AgentWorkspaceProjection>({ snapshots: {}, runs: {} })
  const setSnapshots = useCallback((update: SetStateAction<AgentWorkspaceProjection['snapshots']>): void => {
    setProjection((current) => ({ ...current, snapshots: typeof update === 'function' ? update(current.snapshots) : update }))
  }, [])
  const setRuns = useCallback((update: SetStateAction<AgentWorkspaceProjection['runs']>): void => {
    setProjection((current) => ({ ...current, runs: typeof update === 'function' ? update(current.runs) : update }))
  }, [])
  const [activeThreadId, setActiveThreadId] = useState<string>()
  const [draftProjectId, setDraftProjectId] = useState(DEFAULT_WORKSPACE_PROJECT_ID)
  const [workspaceState, setWorkspaceState] = useState<AgentWorkspaceState>()
  const workspaceStateRef = useRef<AgentWorkspaceState | undefined>(undefined)
  const [loadingThreads, setLoadingThreads] = useState(true)
  const [errors, setErrors] = useState(createThreadErrorState)
  const snapshotReadinessRef = useRef(new AgentSnapshotReadiness())
  const onAppErrorRef = useRef(onAppError)
  onAppErrorRef.current = onAppError
  const translationRef = useRef(t)
  translationRef.current = t
  const threadProjectionRevisionRef = useRef(0)
  const reloadThreadsInFlightRef = useRef<Promise<AgentThread[]> | undefined>(undefined)
  const initialRestoreRef = useRef<Promise<void>>(Promise.resolve())
  // Event delivery and React state commits can be batched independently. Keep
  // the currently projected run identity synchronously so a delayed terminal
  // event from run A cannot overwrite or delete the already-started run B.
  const projectedRunIdsRef = useRef(new Map<string, string>())

  const setThreadError = useCallback((threadId: string | undefined, error: string | undefined): void => {
    setErrors((current) => updateThreadError(current, threadId, error))
  }, [])

  const setActiveError = useCallback((error: string | undefined): void => {
    setErrors((current) => updateThreadError(current, activeThreadId, error))
  }, [activeThreadId])

  // The saved input belongs to the new run even if preparation fails before
  // run_started. Invalidate older reads without waiting for another snapshot.
  const projectSubmittedRun = useCallback((run: AgentRun, message?: AgentMessage): void => {
    if (run.status !== 'running') return
    const { threadId } = run
    projectedRunIdsRef.current.set(threadId, run.id)
    snapshotReadinessRef.current.markProjected(threadId)
    const userMessage = message && displayMessage(threadId, message)
    // A receipt can update the display without enabling execution controls.
    setSnapshots(current => {
      const snapshot = current[threadId]
      if (!snapshot || snapshot.pendingRun?.id === run.id) return current
      return {
        ...current,
        [threadId]: {
          ...(userMessage ? updateMessage(snapshot, userMessage) : snapshot),
          ...statsForRun(snapshot, run),
          pendingRun: run,
          modelRetries: undefined
        }
      }
    })
  }, [setSnapshots])

  const submitRun = useCallback(async (input: AgentRunSubmissionInput) => {
    const guard = input.threadId ? snapshotReadinessRef.current.guard(input.threadId, 'submission') : undefined
    const submission = await window.gale.agent.runs.submit(input)
    if (guard?.isCurrent()) projectSubmittedRun(submission.run, submission.userMessage)
    return submission
  }, [projectSubmittedRun])

  const handleQueuedDispatchError = useCallback((threadId: string | undefined): void => {
    setThreadError(threadId, t('chat.failed_send'))
  }, [setThreadError, t])
  const readyThreadIds = useMemo(() => new Set(
    threads
      .filter((thread) => !isAgentThreadLocked(thread.status))
      .map((thread) => thread.id)
  ), [threads])
  const queuedMessages = useQueuedAgentMessages({
    readyThreadIds,
    submitRun,
    onDispatchError: handleQueuedDispatchError
  })

  const mergeThread = useCallback((thread: AgentThread): void => {
    threadProjectionRevisionRef.current += 1
    setThreads((current) => sortThreads([
      thread,
      ...current.filter((item) => item.id !== thread.id)
    ]))
    setSnapshots((current) => {
      const snapshot = current[thread.id]
      return snapshot
        ? { ...current, [thread.id]: { ...snapshot, thread } }
        : current
    })
  }, [])

  const acceptSnapshot = useCallback((
    snapshot: AgentThreadSnapshot,
    reconcilePendingRun = false
  ): void => {
    snapshot = displaySnapshot(snapshot)
    const projectedRun = snapshot.pendingRun ?? snapshot.settlingRun
    if (projectedRun) {
      projectedRunIdsRef.current.set(snapshot.thread.id, projectedRun.id)
    } else {
      projectedRunIdsRef.current.delete(snapshot.thread.id)
    }
    mergeThread(snapshot.thread)
    setProjection((current) => {
      const previous = current.snapshots[snapshot.thread.id]
      const liveStats = previous?.turnStats
      const stats = snapshot.turnStats
      // An earlier snapshot read may arrive after a live update.
      const turnStats = liveStats && liveStats.runId === projectedRun?.id &&
        (!stats || stats.modelCalls < liveStats.modelCalls || stats.toolCalls < liveStats.toolCalls)
        ? liveStats : stats
      const mergedSnapshot = {
        ...snapshot,
        turnStats,
        previousTurnStats: !turnStats && snapshot.pendingRun?.operation === 'agent'
          ? liveStats ?? previous?.previousTurnStats : undefined,
        activities: snapshot.activities.map((activity) => preserveEarlierActivities(
          previous?.activities.find((item) => item.runId === activity.runId),
          activity,
          current.runs[snapshot.thread.id]
        ))
      }
      return {
        snapshots: { ...current.snapshots, [snapshot.thread.id]: mergedSnapshot },
        runs: reconcilePendingRun ? reconcileRecoveredAgentRunViews(current.runs, mergedSnapshot) : current.runs
      }
    })
  }, [mergeThread])

  const finishProjectedRun = useCallback((run: AgentRun): void => {
    setProjection((current) => {
      const live = current.runs[run.threadId]
      const snapshot = current.snapshots[run.threadId]
      if (live ? live.runId !== run.id : snapshot?.pendingRun?.id !== run.id) return current
      const nextRuns = { ...current.runs }
      delete nextRuns[run.threadId]
      if (!snapshot) return { ...current, runs: nextRuns }

      // A cancellation before run_started has no live activity to archive.
      let activities = snapshot.activities
      if (live) {
        const stored = activities.find(activity => activity.runId === run.id)
        const settled = { ...live, status: run.status, error: run.error, backgroundCleanup: run.backgroundCleanup, updatedAt: run.updatedAt }
        const activity = displaySnapshot({ ...snapshot, activities: [stored ? mergeActivityPage(settled, stored) : settled] }).activities[0]
        activities = stored ? activities.map(item => item.runId === run.id ? activity : item) : [...activities, activity]
      }
      return {
        runs: nextRuns,
        snapshots: { ...current.snapshots, [run.threadId]: {
          ...snapshot,
          // Keep a visible preview until the cancellation snapshot arrives.
          // A preparation error already hid it, so stopping must not reveal it again.
          previousTurnStats: run.status === 'cancelled' && live?.error === undefined ? snapshot.previousTurnStats : undefined,
          pendingRun: snapshot.pendingRun?.id === run.id ? undefined : snapshot.pendingRun,
          settlingRun: snapshot.settlingRun?.id === run.id ? undefined : snapshot.settlingRun,
          activities
        } }
      }
    })
  }, [])

  const acceptRecoverySnapshot = useCallback((snapshot: AgentThreadSnapshot): void => {
    acceptSnapshot(snapshot, true)
  }, [acceptSnapshot])

  const acceptAuthoritativeSnapshot = useCallback((snapshot: AgentThreadSnapshot): void => {
    snapshotReadinessRef.current.markReady(snapshot.thread.id)
    acceptSnapshot(snapshot, true)
  }, [acceptSnapshot])

  const loadThreadSnapshot = useCallback(async (
    threadId: string,
    refresh = false
  ): Promise<void> => loadAgentThreadSnapshotAndRecover(
    window.gale.agent,
    snapshotReadinessRef.current,
    threadId,
    acceptRecoverySnapshot,
    refresh
  ), [acceptRecoverySnapshot])

  const reloadThreads = useCallback((): Promise<AgentThread[]> => {
    const existing = reloadThreadsInFlightRef.current
    if (existing) return existing
    const request = (async (): Promise<AgentThread[]> => {
      while (true) {
        const projectionRevision = threadProjectionRevisionRef.current
        const items = await window.gale.agent.threads.list()
        if (projectionRevision !== threadProjectionRevisionRef.current) continue
        setThreads(items)
        return items
      }
    })()
    reloadThreadsInFlightRef.current = request
    const release = (): void => {
      if (reloadThreadsInFlightRef.current === request) {
        reloadThreadsInFlightRef.current = undefined
      }
    }
    void request.then(release, release)
    return request
  }, [])

  const saveWorkspaceState = useCallback((state: AgentWorkspaceState): void => {
    if (sameWorkspaceState(workspaceStateRef.current, state)) return
    workspaceStateRef.current = state
    setWorkspaceState(state)
    void dispatchWorkspaceAction(() => window.gale.agent.workspace.set(state))
      .catch(() => {
        if (sameWorkspaceState(workspaceStateRef.current, state)) {
          workspaceStateRef.current = undefined
        }
        onAppError(t('chat.failed_save_workspace_state'))
      })
  }, [onAppError, t])

  useEffect(() => {
    let cancelled = false
    const restore = (async (): Promise<void> => {
      try {
        const [items, restoredWorkspace] = await Promise.all([
          reloadThreads(),
          window.gale.agent.workspace.get()
        ])
        if (cancelled) return
        workspaceStateRef.current = restoredWorkspace
        setWorkspaceState(restoredWorkspace)
        if (restoredWorkspace.mode === 'new_thread') {
          setDraftProjectId(restoredWorkspace.projectId)
          return
        }
        if (!items.some((thread) => thread.id === restoredWorkspace.threadId)) return
        setActiveThreadId(restoredWorkspace.threadId)
        try {
          await loadThreadSnapshot(restoredWorkspace.threadId, true)
        } catch (error) {
          if (!cancelled) {
            setThreadError(
              restoredWorkspace.threadId,
              agentActionError(translationRef.current('chat.failed_load_conversation'), error)
            )
          }
        }
      } catch {
        if (!cancelled) onAppErrorRef.current(translationRef.current('chat.failed_load_app'))
      } finally {
        if (!cancelled) setLoadingThreads(false)
      }
    })()
    initialRestoreRef.current = restore
    return () => {
      cancelled = true
    }
  }, [loadThreadSnapshot, reloadThreads, setThreadError])

  useEffect(() => window.gale.agent.onEvent((incoming: AgentRuntimeEvent) => {
    const event = displayEvent(incoming)
    const threadId = 'run' in event ? event.run.threadId : event.threadId
    if (
      event.type === 'run_started'
      || event.type === 'run_completed'
      || event.type === 'run_interrupted'
      || event.type === 'run_failed'
      || event.type === 'run_cancelled'
    ) {
      threadProjectionRevisionRef.current += 1
    }
    if (event.type === 'run_started') {
      setSnapshots(current => {
        const previous = current[threadId]
        if (!previous) return current
        return { ...current, [threadId]: { ...previous, modelRetries: undefined, ...statsForRun(previous, event.run) } }
      })
      setThreadError(threadId, undefined)
      projectedRunIdsRef.current.set(threadId, event.run.id)
      snapshotReadinessRef.current.markProjected(threadId)
      if (event.newUserTurn) {
        setThreads((current) => current.map((thread) =>
          thread.id === threadId
            ? thread.status === 'running'
              ? thread
              : { ...thread, userTurnCount: thread.userTurnCount + 1 }
            : thread
        ))
      }
      if (event.userMessage) {
        const userMessage = event.userMessage
        setSnapshots((current) => {
          const snapshot = current[threadId]
          return snapshot
            ? {
                ...current,
                [threadId]: {
                  ...updateMessage(snapshot, userMessage),
                  todos: []
                }
              }
            : current
        })
      }
      setRuns((current) => {
        const previous = current[threadId]?.runId === event.run.id
          ? current[threadId]
          : undefined
        return {
          ...current,
          [threadId]: {
            runId: event.run.id,
            operation: event.run.operation,
            status: 'running',
            error: event.run.error,
            backgroundCleanup: event.run.backgroundCleanup,
            createdAt: event.run.createdAt,
            updatedAt: event.run.updatedAt,
            models: previous?.models ?? [],
            tools: previous?.tools ?? [],
            subagents: previous?.subagents ?? [],
            memoryRecalls: previous?.memoryRecalls ?? [],
            summaries: previous?.summaries ?? [],
            activityWindow: previous?.activityWindow,
            interrupts: []
          }
        }
      })
      setThreads((current) => current.map((thread) =>
        thread.id === threadId ? { ...thread, status: 'running' } : thread
      ))
      return
    }
    if (event.type === 'run_cleanup') {
      if (!terminalEventMatchesRun(projectedRunIdsRef.current.get(threadId), event.run.id)) return
      const reply = event.reply
      if (reply) {
        setSnapshots((current) => {
          const snapshot = current[threadId]
          return snapshot ? { ...current, [threadId]: updateMessage(snapshot, reply) } : current
        })
      }
      setRuns((current) => {
        const run = current[threadId]
        if (!run || run.runId !== event.run.id) return current
        return { ...current, [threadId]: { ...run, backgroundCleanup: event.cleanup, updatedAt: event.run.updatedAt } }
      })
      return
    }
    if (event.type === 'run_recovery_failed') {
      const projectedRunId = projectedRunIdsRef.current.get(threadId)
      if (projectedRunId && projectedRunId !== event.run.id) return
      if (event.snapshot) {
        const authoritativeSnapshot = recoveryFailedSnapshotProjection(undefined, event.snapshot)
        snapshotReadinessRef.current.markReady(threadId)
        acceptSnapshot(authoritativeSnapshot)
      } else {
        projectedRunIdsRef.current.set(threadId, event.run.id)
        setSnapshots((current) => {
          const snapshot = current[threadId]
          const projected = recoveryFailedSnapshotProjection(snapshot)
          return projected
            ? { ...current, [threadId]: { ...projected, ...statsForRun(projected, event.run) } }
            : current
        })
      }
      setRuns((current) => reconcileRecoveryFailedAgentRunViews(
        current,
        event.run,
        event.error,
        event.snapshot
      ))
      setThreadError(threadId, event.error)
      return
    }
    if (event.type === 'turn_stats_updated') {
      if (projectedRunIdsRef.current.get(threadId) !== event.runId) return
      setSnapshots(current => {
        const snapshot = current[threadId]
        if (!snapshot) return current
        return { ...current, [threadId]: { ...snapshot, turnStats: event.stats, previousTurnStats: undefined } }
      })
      return
    }
    if (event.type === 'context_status_updated') {
      setProjection((current) => {
        const snapshot = current.snapshots[threadId]
        const run = current.runs[threadId]
        return {
          snapshots: snapshot ? { ...current.snapshots, [threadId]: { ...snapshot, contextStatus: event.status } } : current.snapshots,
          runs: run?.status === 'running' && run.runId === event.runId
            ? { ...current.runs, [threadId]: { ...run, liveContextStatus: event.status } } : current.runs
        }
      })
      return
    }
    if (event.type === 'direction_applied') {
      setSnapshots((current) => {
        const snapshot = current[threadId]
        return snapshot
          ? { ...current, [threadId]: updateMessage(snapshot, event.message) }
          : current
      })
      return
    }
    if (event.type === 'run_settled') {
      const projectedRunId = projectedRunIdsRef.current.get(threadId)
      if (['completed', 'failed', 'cancelled'].includes(event.status) && (!projectedRunId || projectedRunId === event.runId)) {
        // A snapshot requested between the terminal event and executor release
        // can still carry settlingRun. Invalidate that read and refresh any
        // already-restored owner once the executor has actually released it.
        snapshotReadinessRef.current.markProjected(threadId)
        if (projectedRunId || event.status === 'failed') {
          void loadThreadSnapshot(threadId, true)
            .catch(() => setThreadError(threadId, translationRef.current('chat.failed_load_app')))
        }
      }
      return
    }
    if (event.type === 'todos_updated') {
      setSnapshots((current) => {
        const snapshot = current[threadId]
        return snapshot
          ? {
              ...current,
              [threadId]: { ...snapshot, todos: event.todos }
            }
          : current
      })
      return
    }
    if (['model_started', 'model_completed', 'context_compression_started',
      'context_compression_completed', 'context_compression_discarded', 'model_delta', 'model_tool_calls',
      'tool_started', 'tool_approval_requested', 'tool_completed', 'subagent_updated'].includes(event.type)) {
      setRuns(current => {
        const run = current[threadId]
        if (!run) return current
        const updated = applyRunActivityEvent(run, event)
        return updated === run ? current : { ...current, [threadId]: boundedDisplayRun(threadId, updated) }
      })
      return
    }
    if (event.type === 'run_completed') {
      if (!terminalEventMatchesRun(
        projectedRunIdsRef.current.get(threadId),
        event.run.id
      )) return
      projectedRunIdsRef.current.delete(threadId)
      if (event.snapshot) {
        acceptAuthoritativeSnapshot(event.snapshot)
      } else {
        snapshotReadinessRef.current.markNotReady(threadId)
        setThreads((current) => current.map((thread) =>
          thread.id === threadId ? { ...thread, status: 'idle' } : thread
        ))
        void loadThreadSnapshot(threadId, true)
          .catch(() => setThreadError(
            threadId,
            translationRef.current('chat.failed_load_app')
          ))
      }
      finishProjectedRun(event.run)
      setThreadError(threadId, undefined)
      return
    }
    if (event.type === 'run_interrupted') {
      if (!terminalEventMatchesRun(
        projectedRunIdsRef.current.get(threadId),
        event.run.id
      )) return
      if (event.snapshot) {
        acceptAuthoritativeSnapshot(event.snapshot)
      } else {
        snapshotReadinessRef.current.markNotReady(threadId)
        setThreads((current) => current.map((thread) =>
          thread.id === threadId ? { ...thread, status: 'interrupted' } : thread
        ))
        void loadThreadSnapshot(threadId, true)
          .catch(() => setThreadError(
            threadId,
            translationRef.current('chat.failed_load_app')
          ))
      }
      setRuns((current) => {
        const previous = current[threadId]
        return {
          ...current,
          [threadId]: {
            runId: event.run.id,
            operation: event.run.operation,
            status: 'interrupted',
            error: event.run.error,
            backgroundCleanup: event.run.backgroundCleanup,
            createdAt: event.run.createdAt,
            updatedAt: event.run.updatedAt,
            models: previous?.models ?? [],
            tools: previous?.tools ?? [],
            subagents: previous?.subagents ?? [],
            memoryRecalls: previous?.memoryRecalls ?? [],
            summaries: previous?.summaries ?? [],
            activityWindow: previous?.activityWindow,
            interrupts: event.interrupts
          }
        }
      })
      setThreadError(threadId, undefined)
      return
    }
    if (event.type === 'run_failed' || event.type === 'run_cancelled') {
      if (!terminalEventMatchesRun(
        projectedRunIdsRef.current.get(threadId),
        event.run.id
      )) return
      projectedRunIdsRef.current.delete(threadId)
      snapshotReadinessRef.current.markNotReady(threadId)
      setThreads((current) => current.map((thread) =>
        thread.id === threadId
          ? { ...thread, status: event.type === 'run_failed' ? 'failed' : 'idle' }
          : thread
      ))
      finishProjectedRun(event.run)
      void loadThreadSnapshot(threadId, true)
        .catch(() => {
          if (event.type === 'run_cancelled' && !projectedRunIdsRef.current.has(threadId)) {
            setSnapshots(current => {
              const snapshot = current[threadId]
              return snapshot?.previousTurnStats
                ? { ...current, [threadId]: { ...snapshot, previousTurnStats: undefined } }
                : current
            })
          }
          setThreadError(threadId, translationRef.current('chat.failed_load_app'))
        })
      setThreadError(threadId, event.type === 'run_failed' ? event.error : undefined)
    }
  }, async () => {
    // Do not let the initial restore finish after this authoritative refresh
    // and overwrite its projection with an older response.
    await initialRestoreRef.current
    const [items, workspace] = await Promise.all([
      reloadThreads(),
      window.gale.agent.workspace.get()
    ])
    if (workspace.mode !== 'thread' || !items.some((thread) => thread.id === workspace.threadId)) return
    await loadThreadSnapshot(workspace.threadId, true)
  }, () => {
    onAppErrorRef.current(translationRef.current('chat.failed_load_app'))
  }), [acceptAuthoritativeSnapshot, acceptSnapshot, finishProjectedRun, loadThreadSnapshot, reloadThreads, setThreadError])

  const openThread = useCallback(async (threadId: string): Promise<void> => {
    setActiveThreadId(threadId)
    saveWorkspaceState({ mode: 'thread', threadId })
    try {
      await loadThreadSnapshot(threadId, true)
    } catch (error) {
      setThreadError(threadId, agentActionError(t('chat.failed_load_conversation'), error))
    }
  }, [loadThreadSnapshot, saveWorkspaceState, setThreadError, t])

  const startNewThread = useCallback((
    projectId = DEFAULT_WORKSPACE_PROJECT_ID,
    modelConfigId?: string,
    modelParameterPresetId: string | null = null
  ): void => {
    setActiveThreadId(undefined)
    setDraftProjectId(projectId)
    saveWorkspaceState({
      mode: 'new_thread',
      projectId,
      ...(modelConfigId ? { modelConfigId } : {}),
      modelParameterPresetId
    })
    setThreadError(undefined, undefined)
  }, [saveWorkspaceState, setThreadError])

  const setNewThreadWorkspace = useCallback((
    projectId: string,
    modelConfigId: string | undefined,
    modelParameterPresetId: string | null
  ): void => {
    setDraftProjectId(projectId)
    saveWorkspaceState({
      mode: 'new_thread',
      projectId,
      ...(modelConfigId ? { modelConfigId } : {}),
      modelParameterPresetId
    })
  }, [saveWorkspaceState])

  const send = useCallback(async (
    text: string,
    attachments: SelectedAttachment[],
    displayText = text,
    newThreadAccessMode?: AgentAccessMode,
    newThreadModelConfigId?: string,
    newThreadModelParameterPresetId?: string | null,
    review?: import('@shared/codeReview').CodeReviewRequest
  ): Promise<string> => {
    const thread = activeThreadId
      ? threads.find((item) => item.id === activeThreadId)
      : undefined
    const submission = await dispatchWorkspaceAction(() => submitRun({
      requestId: globalThis.crypto.randomUUID(),
      ...(thread
        ? { threadId: thread.id }
        : {
            newThread: {
              title: threadTitle(displayText || attachments[0]?.name || ''),
              projectId: draftProjectId,
              accessMode: newThreadAccessMode,
              modelConfigId: newThreadModelConfigId,
              modelParameterPresetId: newThreadModelParameterPresetId
            }
          }),
      text,
      displayText: displayText === text ? undefined : displayText,
      ...(review ? { review } : {}),
      attachments: attachments.map(selectedAttachmentInput)
    }), thread ? () => loadThreadSnapshot(thread.id) : undefined)
    if (!thread) {
      threadProjectionRevisionRef.current += 1
      setThreads((current) => current.some((item) => item.id === submission.thread.id)
        ? current
        : sortThreads([submission.thread, ...current]))
      setActiveThreadId(submission.thread.id)
      saveWorkspaceState({ mode: 'thread', threadId: submission.thread.id })
      if (submission.userMessage) {
        snapshotReadinessRef.current.markProjectionReady(submission.thread.id)
        const leanSubmission = { ...submission, userMessage: displayMessage(submission.thread.id, submission.userMessage) }
        setSnapshots((current) => projectInitialAgentSubmission(current, leanSubmission))
      } else {
        await loadThreadSnapshot(submission.thread.id, true)
      }
    } else {
      // The saved input is visible before runtime preparation emits run_started.
      try {
        await loadThreadSnapshot(submission.thread.id, true)
      } catch {
        // A display read failure must not turn an accepted send into a retry.
        setThreadError(submission.thread.id, translationRef.current('chat.failed_load_app'))
      }
    }
    return submission.thread.id
  }, [activeThreadId, draftProjectId, loadThreadSnapshot, saveWorkspaceState, setThreadError, submitRun, threads])

  const cancel = useCallback(async (threadId: string): Promise<void> => {
    const run = runs[threadId]
    if (!run) return
    const result = await window.gale.agent.runs.cancel({ threadId, runId: run.runId })
    if (result !== 'cancelled') return
    snapshotReadinessRef.current.markNotReady(threadId)
    await loadThreadSnapshot(threadId, true)
  }, [loadThreadSnapshot, runs])

  const compressContext = useCallback(async (threadId: string): Promise<void> => {
    await window.gale.agent.runs.compress(threadId)
  }, [])

  const retryModel = useCallback(async (threadId: string, retry: AgentModelRetryState,
    withholdToolResults: boolean, discardLaterMessages = false): Promise<void> => {
    await window.gale.agent.runs.retryModel({ threadId, runId: retry.runId,
      expectedRevisionId: retry.revisionId, withholdToolResults, discardLaterMessages })
    if (withholdToolResults) setProjection(current => {
      const snapshot = current.snapshots[threadId], run = current.runs[threadId]
      return { snapshots: snapshot ? { ...current.snapshots, [threadId]: { ...snapshot,
        activities: snapshot.activities.filter(activity => activity.runId !== retry.runId) } } : current.snapshots,
      runs: run?.runId === retry.runId ? { ...current.runs, [threadId]: { ...run, tools: [] } } : current.runs }
    })
    // Historical retries remove later messages and activities; refresh their complete window.
    await loadThreadSnapshot(threadId, true)
  }, [loadThreadSnapshot])

  const resume = useCallback(async (
    threadId: string,
    responses: AgentInterruptResponse[]
  ): Promise<void> => {
    const run = runs[threadId]
    if (!run || run.status !== 'interrupted') throw new Error('This thread is not waiting for approval.')
    try {
      await window.gale.agent.runs.resume({
        runId: run.runId,
        threadId,
        responses
      })
    } catch (error) {
      if (isApprovalGenerationMismatch(error)) {
        setRuns((current) => {
          const stale = current[threadId]
          if (!stale || stale.runId !== run.runId || stale.status !== 'interrupted') return current
          return {
            ...current,
            [threadId]: { ...stale, interrupts: [] }
          }
        })
        try {
          await loadThreadSnapshot(threadId, true)
        } catch {
          setThreadError(threadId, t('chat.failed_load_app'))
        }
      }
      throw error
    }
  }, [loadThreadSnapshot, runs, setThreadError, t])

  const renameThread = useCallback(async (threadId: string, title: string): Promise<void> => {
    mergeThread(await window.gale.agent.threads.update(threadId, { title }))
  }, [mergeThread])

  const togglePinned = useCallback(async (thread: AgentThread): Promise<void> => {
    mergeThread(await window.gale.agent.threads.update(thread.id, { pinned: !thread.pinned }))
  }, [mergeThread])

  const setAccessMode = useCallback(async (
    threadId: string,
    accessMode: AgentAccessMode
  ): Promise<void> => {
    mergeThread(await window.gale.agent.threads.setAccessMode(threadId, accessMode))
  }, [mergeThread])

  const setThreadModel = useCallback(async (
    threadId: string,
    modelConfigId: string,
    modelParameterPresetId: string | null
  ): Promise<void> => {
    mergeThread(await window.gale.agent.threads.update(threadId, { modelConfigId, modelParameterPresetId }))
  }, [mergeThread])

  const setThreadModelParameterPreset = useCallback(async (
    threadId: string,
    modelParameterPresetId: string | null
  ): Promise<void> => {
    mergeThread(await window.gale.agent.threads.update(threadId, { modelParameterPresetId }))
  }, [mergeThread])

  const deleteThread = useCallback(async (threadId: string): Promise<void> => {
    await window.gale.agent.threads.delete(threadId)
    threadProjectionRevisionRef.current += 1
    snapshotReadinessRef.current.forget(threadId)
    setThreads((current) => current.filter((thread) => thread.id !== threadId))
    setSnapshots((current) => {
      const next = { ...current }
      delete next[threadId]
      return next
    })
    setRuns((current) => {
      const next = { ...current }
      delete next[threadId]
      return next
    })
    setErrors((current) => forgetThreadErrors(current, [threadId]))
    queuedMessages.forgetThread(threadId)
    if (activeThreadId === threadId) startNewThread()
  }, [activeThreadId, queuedMessages, startNewThread])

  const truncateFromMessage = useCallback(async (
    threadId: string,
    messageId: string
  ): Promise<AgentThreadSnapshot> => {
    const guard = snapshotReadinessRef.current.guard(threadId)
    const snapshot = await window.gale.agent.messages.truncate({ threadId, messageId })
    if (guard.isCurrent()) acceptSnapshot(snapshot)
    return snapshot
  }, [acceptSnapshot])

  const prepareMessageEdit = useCallback(async (
    threadId: string,
    messageId: string
  ) => {
    const guard = snapshotReadinessRef.current.guard(threadId)
    const { snapshot, attachments, skillPath } = await window.gale.agent.messages.prepareEdit({ threadId, messageId })
    if (guard.isCurrent()) acceptSnapshot(snapshot)
    return { attachments, skillPath }
  }, [acceptSnapshot])

  const loadEarlierMessages = useCallback(async (
    threadId: string,
    signal: AbortSignal
  ): Promise<void> => {
    signal.throwIfAborted()
    const snapshot = snapshots[threadId]
    if (!snapshot || snapshot.messageWindow.remaining <= 0) return
    const guard = snapshotReadinessRef.current.guard(threadId)
    const earlier = await window.gale.agent.messages.loadEarlier({
      threadId,
      beforeIndex: snapshot.messageWindow.startIndex
    })
    signal.throwIfAborted()
    if (guard.isCurrent()) acceptSnapshot(earlier)
  }, [acceptSnapshot, snapshots])

  const regenerateMessage = useCallback(async (
    threadId: string,
    userMessageId: string,
    skillPromptText?: string
  ): Promise<void> => {
    const previousSnapshot = snapshots[threadId]
    if (!previousSnapshot) throw new Error('Thread state is not loaded.')
    const messageIndex = previousSnapshot.messages.findIndex((message) => message.id === userMessageId)
    if (messageIndex < 0) throw new Error('Message was not found.')
    const targetRunId = previousSnapshot.messages[messageIndex].runId
    if (!targetRunId) throw new Error('Message is missing its run association.')
    const guard = snapshotReadinessRef.current.guard(threadId, 'submission')
    const run = await window.gale.agent.messages.regenerate({
      threadId,
      messageId: userMessageId,
      skillPromptText
    })
    if (guard.isCurrent()) projectSubmittedRun(run)
    setSnapshots((current) => {
      const snapshot = current[threadId]
      if (!snapshot) return current
      const currentMessageIndex = snapshot.messages.findIndex(
        (message) => message.id === userMessageId
      )
      if (currentMessageIndex < 0 || snapshot.messages[currentMessageIndex].runId !== targetRunId) {
        return current
      }
      const currentActivityIndex = snapshot.activities.findIndex(
        (activity) => activity.runId === targetRunId
      )
      return {
        ...current,
        [threadId]: {
          ...snapshot,
          messages: snapshot.messages.slice(0, currentMessageIndex + 1).map((message, index) =>
            index === currentMessageIndex
              ? {
                  ...message,
                  runId: run.id,
                  createdAt: run.createdAt,
                  ...(skillPromptText && message.skillInvocation
                    ? {
                        skillInvocation: {
                          ...message.skillInvocation,
                          promptText: skillPromptText
                        }
                      }
                    : {})
                }
              : message
          ),
          activities: currentActivityIndex < 0
            ? snapshot.activities
            : snapshot.activities.slice(0, currentActivityIndex),
          todos: []
        }
      }
    })
  }, [projectSubmittedRun, snapshots])

  const removeThreads = useCallback((threadIds: string[]): void => {
    const ids = new Set(threadIds)
    if (ids.size > 0) threadProjectionRevisionRef.current += 1
    for (const threadId of ids) snapshotReadinessRef.current.forget(threadId)
    for (const threadId of ids) queuedMessages.forgetThread(threadId)
    setThreads((current) => current.filter((thread) => !ids.has(thread.id)))
    setSnapshots((current) => Object.fromEntries(
      Object.entries(current).filter(([threadId]) => !ids.has(threadId))
    ))
    setRuns((current) => Object.fromEntries(
      Object.entries(current).filter(([threadId]) => !ids.has(threadId))
    ))
    setErrors((current) => forgetThreadErrors(current, ids))
    if (activeThreadId && ids.has(activeThreadId)) startNewThread()
  }, [activeThreadId, queuedMessages, startNewThread])

  const activeSnapshot = activeThreadId ? snapshots[activeThreadId] : undefined
  const activeRun = activeThreadId ? runs[activeThreadId] : undefined
  const activeQueuedMessages = activeThreadId
    ? queuedMessages.messagesByThread[activeThreadId] ?? []
    : []
  const activeThread = activeThreadId
    ? threads.find((thread) => thread.id === activeThreadId)
    : undefined
  const activeError = threadErrorFor(errors, activeThreadId)

  return useMemo(() => ({
    activeRun,
    activeQueuedMessages,
    activeError,
    activeSnapshot,
    activeThread,
    activeThreadId,
    cancel,
    compressContext,
    deleteThread,
    draftProjectId,
    loadingThreads,
    loadEarlierMessages,
    openThread,
    queueMessage: queuedMessages.enqueue,
    removeQueuedMessage: queuedMessages.remove,
    retryQueuedMessage: queuedMessages.retry,
    reloadThreads,
    removeThreads,
    prepareMessageEdit,
    renameThread,
    regenerateMessage,
    resume,
    retryModel,
    runs,
    send,
    setActiveError,
    setAccessMode,
    setThreadError,
    setThreadModel,
    setThreadModelParameterPreset,
    setNewThreadWorkspace,
    startNewThread,
    steerQueuedMessage: queuedMessages.steer,
    threads,
    truncateFromMessage,
    togglePinned,
    workspaceState
  }), [
    activeRun,
    activeQueuedMessages,
    activeError,
    activeSnapshot,
    activeThread,
    activeThreadId,
    cancel,
    compressContext,
    deleteThread,
    draftProjectId,
    loadingThreads,
    loadEarlierMessages,
    openThread,
    queuedMessages,
    reloadThreads,
    removeThreads,
    prepareMessageEdit,
    renameThread,
    regenerateMessage,
    resume,
    retryModel,
    runs,
    send,
    setActiveError,
    setAccessMode,
    setThreadError,
    setThreadModel,
    setThreadModelParameterPreset,
    setNewThreadWorkspace,
    startNewThread,
    threads,
    truncateFromMessage,
    togglePinned,
    workspaceState
  ])
}
