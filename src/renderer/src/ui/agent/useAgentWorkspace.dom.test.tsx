import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentContextStatus,
  AgentRuntimeEvent,
  AgentRunActivity,
  AgentSubagentActivity,
  AgentThread,
  AgentThreadSnapshot,
  AgentWorkspaceState
} from '@shared/agentTypes'
import type { GaleApi } from '@shared/types'
import { useAgentWorkspace } from './useAgentWorkspace'

vi.mock('react-i18next', () => {
  const t = (key: string): string => key
  return { useTranslation: () => ({ t }) }
})

const thread: AgentThread = {
  id: 'thread-1',
  title: 'Restored thread',
  projectId: 'project-1',
  modelConfigId: 'model-2',
  modelParameterPresetId: 'thinking-on',
  pinned: false,
  accessMode: 'smart_approval',
  status: 'idle',
  userTurnCount: 1,
  createdAt: '2026-08-21T00:00:00.000Z',
  updatedAt: '2026-08-21T00:01:00.000Z'
}

const snapshot: AgentThreadSnapshot = {
  thread,
  messages: [],
  todos: [],
  interrupts: [],
  activities: [],
  messageWindow: {
    startIndex: 0,
    shown: 0,
    total: 0,
    remaining: 0
  }
}

function runningSnapshot(text: string): AgentThreadSnapshot {
  const run = {
    id: 'run-1',
    threadId: thread.id,
    operation: 'agent' as const,
    status: 'running' as const,
    createdAt: '2026-08-21T00:01:00.000Z',
    updatedAt: '2026-08-21T00:02:00.000Z'
  }
  return {
    ...snapshot,
    thread: { ...thread, status: 'running' },
    pendingRun: run,
    activities: [{
      runId: run.id,
      operation: run.operation,
      status: run.status,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      models: [{
        id: 'model-1',
        sequence: 0,
        status: 'running',
        text,
        reasoning: '',
        toolCallIds: []
      }],
      tools: [],
      subagents: []
    }]
  }
}

function interruptedSnapshot(approvalGeneration: string): AgentThreadSnapshot {
  const run = {
    id: 'run-1',
    threadId: thread.id,
    operation: 'agent' as const,
    status: 'interrupted' as const,
    createdAt: '2026-08-21T00:01:00.000Z',
    updatedAt: '2026-08-21T00:02:00.000Z'
  }
  return {
    ...snapshot,
    thread: { ...thread, status: 'interrupted' },
    pendingRun: run,
    interrupts: [{
      id: 'approval-1',
      approvalGeneration,
      value: {
        actionRequests: [{ name: 'pwsh', args: { command: 'echo ready' } }]
      }
    }],
    activities: [{
      runId: run.id,
      operation: run.operation,
      status: run.status,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      models: [],
      tools: [],
      subagents: []
    }]
  }
}

function activitySnapshot(start: number, end: number, status: 'running' | 'completed' = 'running'): AgentThreadSnapshot {
  const initial = runningSnapshot('activity')
  return {
    ...initial,
    thread: { ...thread, status: status === 'completed' ? 'idle' : 'running' },
    pendingRun: status === 'completed' ? undefined : initial.pendingRun,
    activities: [{
      ...initial.activities[0], status,
      models: Array.from({ length: end - start + 1 }, (_, index) => ({
        ...initial.activities[0].models[0], id: `model-${start + index}`, sequence: start + index,
        text: `body-${start + index}`, status: 'completed'
      })),
      activityWindow: { startSequence: start, endSequence: end, totalCount: end + 1, hasEarlier: start > 0 }
    }]
  }
}

function installAgentApi(restoredWorkspace: AgentWorkspaceState) {
  const setWorkspace = vi.fn(async () => undefined)
  const getThread = vi.fn(async () => snapshot)
  const listThreads = vi.fn(async () => [thread])
  const recover = vi.fn(async () => false)
  const resume = vi.fn(async () => undefined)
  const submit = vi.fn<GaleApi['agent']['runs']['submit']>()
  const regenerate = vi.fn<GaleApi['agent']['messages']['regenerate']>()
  const loadEarlierActivities = vi.fn<() => Promise<AgentRunActivity>>()
  const loadSubagentDetails = vi.fn<() => Promise<AgentSubagentActivity>>()
  const eventSubscriptions = new Set<{
    listener: (event: AgentRuntimeEvent) => void
    subscribed?: () => void | Promise<void>
  }>()
  const setAccessMode = vi.fn(async (_threadId: string, accessMode: AgentThread['accessMode']) => ({
    ...thread,
    accessMode
  }))
  Object.defineProperty(window, 'gale', {
    configurable: true,
    value: {
      agent: {
        workspace: {
          get: vi.fn(async () => restoredWorkspace),
          set: setWorkspace
        },
        threads: {
          list: listThreads,
          get: getThread,
          setAccessMode
        },
        queuedInputs: {
          list: vi.fn(async () => []),
          enqueue: vi.fn(),
          remove: vi.fn(),
          markFailed: vi.fn(),
          retry: vi.fn()
        },
        messages: { regenerate },
        runs: { recover, resume, submit },
        activities: { loadEarlier: loadEarlierActivities, subagent: loadSubagentDetails },
        onEvent: vi.fn((
          listener: (event: AgentRuntimeEvent) => void,
          onSubscribed?: () => void | Promise<void>
        ) => {
          const subscription = { listener, subscribed: onSubscribed }
          eventSubscriptions.add(subscription)
          return () => eventSubscriptions.delete(subscription)
        })
      }
    } as unknown as GaleApi
  })
  return {
    getThread,
    listThreads,
    recover,
    resume,
    submit,
    regenerate,
    loadEarlierActivities,
    loadSubagentDetails,
    setAccessMode,
    setWorkspace,
    async acknowledgeSubscription(): Promise<void> {
      await Promise.all([...eventSubscriptions].map(({ subscribed }) => subscribed?.()))
    },
    emit(event: AgentRuntimeEvent): void {
      for (const subscription of eventSubscriptions) subscription.listener(event)
    }
  }
}

describe('useAgentWorkspace startup restoration', () => {
  it('keeps a first submission failure visible until its executor actually starts', async () => {
    const api = installAgentApi({ mode: 'new_thread', projectId: thread.projectId, modelParameterPresetId: null })
    api.listThreads.mockResolvedValue([])
    const { result } = renderHook(() => useAgentWorkspace({ onAppError: vi.fn() }))
    await waitFor(() => expect(result.current.loadingThreads).toBe(false))
    const pending = runningSnapshot('')
    pending.activities = []
    const run = pending.pendingRun!
    const userMessage = { id: 'run-1:input', runId: run.id, role: 'user' as const, content: [] }
    api.submit.mockResolvedValue({ thread: pending.thread, run, userMessage })
    await act(async () => { await result.current.send('hello', []) })
    act(() => {
      api.emit({ type: 'run_recovery_failed', run, error: 'Preparation failed' })
      api.emit({ type: 'run_settled', threadId: thread.id, runId: run.id, operation: run.operation, status: 'running' })
    })
    expect(result.current.activeRun).toMatchObject({ runId: run.id, error: 'Preparation failed' })
    api.getThread.mockResolvedValue(pending)
    await act(async () => { await result.current.openThread(thread.id) })
    expect(result.current.activeRun?.error).toBe('Preparation failed')
    act(() => api.emit({ type: 'run_started', run, newUserTurn: false, userMessage }))
    expect(result.current.activeRun?.error).toBeUndefined()
    expect(result.current.activeError).toBeUndefined()
    act(() => api.emit({ type: 'run_recovery_failed', run: { ...run, id: 'older' }, error: 'Late failure' }))
    expect(result.current.activeRun).toMatchObject({ runId: run.id, status: 'running' })
    expect(result.current.activeError).toBeUndefined()
  })

  it.each(['restored', 'empty', 'read failure'])('keeps only a preview until cancellation is confirmed (%s)', async outcome => {
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    const stats = { runId: 'previous', modelCalls: 1, modelMs: 900, toolCalls: 0, toolMs: 0, usageCalls: 0 }
    api.getThread.mockResolvedValue({ ...snapshot, turnStats: stats })
    const { result } = renderHook(() => useAgentWorkspace({ onAppError: vi.fn() }))
    await waitFor(() => expect(result.current.activeSnapshot?.turnStats).toEqual(stats))
    const pending = runningSnapshot('')
    const run = pending.pendingRun!
    api.getThread.mockResolvedValue(pending)
    await act(async () => { await result.current.openThread(thread.id) })
    let resolveSnapshot!: (value: AgentThreadSnapshot) => void
    let rejectSnapshot!: (error: Error) => void
    api.getThread.mockImplementationOnce(() => new Promise((resolve, reject) => {
      resolveSnapshot = resolve
      rejectSnapshot = reject
    }))
    act(() => api.emit({ type: 'run_cancelled', run: { ...run, status: 'cancelled' } }))
    expect(result.current.activeRun).toBeUndefined()
    expect(result.current.activeSnapshot?.turnStats).toBeUndefined()
    expect(result.current.activeSnapshot?.previousTurnStats).toEqual(stats)
    await act(async () => {
      if (outcome === 'read failure') rejectSnapshot(new Error('Could not read snapshot'))
      else resolveSnapshot(outcome === 'restored' ? { ...snapshot, turnStats: stats } : snapshot)
    })
    expect(result.current.activeSnapshot?.turnStats).toEqual(outcome === 'restored' ? stats : undefined)
    expect(result.current.activeSnapshot?.previousTurnStats).toBeUndefined()
    expect(result.current.activeError).toBe(outcome === 'read failure' ? 'chat.failed_load_app' : undefined)
  })

  it('keeps turn totals through resume, repeated events and settlement, then resets on a new question', async () => {
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    const pending = runningSnapshot('')
    api.getThread.mockResolvedValue(pending)
    const { result } = renderHook(() => useAgentWorkspace({ onAppError: vi.fn() }))
    await waitFor(() => expect(result.current.activeRun?.runId).toBe('run-1'))
    const run = pending.pendingRun!
    const stats = { runId: run.id, modelCalls: 2, modelMs: 900, toolCalls: 1, toolMs: 80, usageCalls: 0 }
    const event = { type: 'turn_stats_updated' as const, runId: run.id, threadId: thread.id, stats }
    act(() => {
      api.emit(event)
      api.emit({ type: 'run_started', run, newUserTurn: false })
      api.emit(event)
    })
    expect(result.current.activeSnapshot?.turnStats).toEqual(stats)
    await act(async () => { await result.current.openThread(thread.id) })
    expect(result.current.activeSnapshot?.turnStats).toEqual(stats)
    act(() => api.emit({ type: 'run_completed', run: { ...run, status: 'completed' }, snapshot: { ...snapshot, turnStats: stats } }))
    expect(result.current.activeRun).toBeUndefined()
    expect(result.current.activeSnapshot?.turnStats).toEqual(stats)
    act(() => {
      api.emit({ type: 'run_started', run: { ...run, id: 'run-2' }, newUserTurn: true,
        userMessage: { id: 'next', role: 'user', content: [{ type: 'text', text: 'next' }] } })
      api.emit(event)
    })
    expect(result.current.activeSnapshot?.turnStats).toBeUndefined()
    expect(result.current.activeSnapshot?.previousTurnStats).toEqual(stats)
    const next = { ...stats, runId: 'run-2', modelCalls: 1, toolCalls: 0 }
    act(() => api.emit({ ...event, runId: next.runId, stats: next }))
    expect(result.current.activeSnapshot?.turnStats).toEqual(next)
    expect(result.current.activeSnapshot?.previousTurnStats).toBeUndefined()
  })

  async function renderPreviousTurn() {
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    const stats = { runId: 'previous', modelCalls: 1, modelMs: 900, toolCalls: 0, toolMs: 0, usageCalls: 0 }
    const original = { id: 'question', runId: stats.runId, role: 'user' as const, content: [] }
    api.getThread.mockResolvedValue({ ...snapshot, messages: [original], turnStats: stats })
    const { result } = renderHook(() => useAgentWorkspace({ onAppError: vi.fn() }))
    await waitFor(() => expect(result.current.activeSnapshot?.turnStats).toEqual(stats))
    const pending = runningSnapshot('')
    const run = pending.pendingRun!
    return { api, result, run, stats, original, pending }
  }

  it.each(['regenerate', 'queue'] as const)('projects a saved %s input before preparation and keeps failures separate from the previous stats', async (source) => {
    const { api, result, run, stats, original, pending } = await renderPreviousTurn()
    if (source === 'regenerate') {
      api.regenerate.mockRejectedValueOnce(new Error('Not saved')).mockResolvedValue(run)
      await act(async () => {
        await expect(result.current.regenerateMessage(thread.id, original.id)).rejects.toThrow('Not saved')
      })
      expect(result.current.activeSnapshot?.turnStats).toEqual(stats)
      await act(async () => { await result.current.regenerateMessage(thread.id, original.id) })
    } else {
      const userMessage = { ...original, id: 'queued:input', runId: run.id }
      vi.mocked(window.gale.agent.queuedInputs.enqueue).mockImplementation(async input => ({
        ...input, displayText: input.text, attachments: [], status: 'queued', createdAt: run.createdAt
      }))
      let acknowledge!: () => void
      api.submit.mockImplementation(() => new Promise(resolve => {
        acknowledge = () => resolve({ thread: pending.thread, run, userMessage })
      }))
      await act(async () => { await result.current.queueMessage(thread.id, 'Next') })
      await waitFor(() => expect(api.submit).toHaveBeenCalledOnce())
      // The user returns while the queued input is still being saved.
      act(() => result.current.startNewThread())
      await act(async () => { await result.current.openThread(thread.id) })
      expect(result.current.activeSnapshot?.turnStats).toEqual(stats)
      await act(async () => acknowledge())
      expect(result.current.activeQueuedMessages).toHaveLength(0)
    }
    expect(result.current.activeSnapshot?.turnStats).toBeUndefined()
    expect(result.current.activeSnapshot?.previousTurnStats).toEqual(stats)
    expect(result.current.activeSnapshot?.messages.at(-1)?.runId).toBe(run.id)
    expect(result.current.activeSnapshot?.pendingRun?.id).toBe(run.id)
    expect(result.current.activeRun).toBeUndefined()
    act(() => api.emit({ type: 'run_recovery_failed', run, error: 'Preparation failed' }))
    expect(result.current.activeRun?.error).toBe('Preparation failed')
    expect(result.current.activeSnapshot?.turnStats).toBeUndefined()
    act(() => api.emit({ type: 'run_started', run, newUserTurn: false }))
    expect(result.current.activeRun?.error).toBeUndefined()
    expect(result.current.activeSnapshot?.previousTurnStats).toEqual(stats)
    const next = { ...stats, runId: run.id }
    act(() => api.emit({ type: 'turn_stats_updated', threadId: thread.id, runId: run.id, stats: next }))
    expect(result.current.activeSnapshot?.turnStats).toEqual(next)
    expect(result.current.activeSnapshot?.previousTurnStats).toBeUndefined()
  })

  it('does not flash a hidden preview when stopping after a preparation error', async () => {
    const { api, result, run, original, stats } = await renderPreviousTurn()
    api.regenerate.mockResolvedValue(run)
    await act(async () => { await result.current.regenerateMessage(thread.id, original.id) })
    expect(result.current.activeSnapshot?.previousTurnStats).toEqual(stats)
    act(() => api.emit({ type: 'run_recovery_failed', run, error: 'Preparation failed' }))
    expect(result.current.activeRun?.error).toBe('Preparation failed')
    let refresh!: (snapshot: AgentThreadSnapshot) => void
    api.getThread.mockImplementationOnce(() => new Promise(resolve => { refresh = resolve }))
    act(() => api.emit({ type: 'run_cancelled', run: { ...run, status: 'cancelled' } }))
    expect(result.current.activeRun).toBeUndefined()
    expect(result.current.activeSnapshot?.turnStats).toBeUndefined()
    expect(result.current.activeSnapshot?.previousTurnStats).toBeUndefined()
    await act(async () => refresh({ ...snapshot, messages: [{ ...original, runId: run.id }] }))
    expect(result.current.activeSnapshot?.previousTurnStats).toBeUndefined()
  })

  it('releases an acknowledged input cancelled before execution even when the refresh fails', async () => {
    const { api, result, run, original } = await renderPreviousTurn()
    api.regenerate.mockResolvedValue(run)
    await act(async () => { await result.current.regenerateMessage(thread.id, original.id) })
    api.getThread.mockRejectedValueOnce(new Error('Read failed'))
    await act(async () => api.emit({ type: 'run_cancelled', run: { ...run, status: 'cancelled' } }))
    expect(result.current.activeError).toBe('chat.failed_load_app')
    expect(result.current.activeSnapshot?.pendingRun).toBeUndefined()
    expect(result.current.activeSnapshot?.previousTurnStats).toBeUndefined()
    expect(result.current.activeSnapshot?.turnStats).toBeUndefined()
  })

  it.each(['failure', 'response', 'completion'] as const)('preserves an early %s when regeneration acknowledgement arrives late', async (outcome) => {
    const { api, result, run, stats, original } = await renderPreviousTurn()
    let acknowledge!: () => void
    api.regenerate.mockImplementation(() => new Promise(resolve => { acknowledge = () => resolve(run) }))
    const submission = result.current.regenerateMessage(thread.id, original.id)
    const next = { ...stats, runId: run.id }
    act(() => {
      if (outcome === 'failure') api.emit({ type: 'run_recovery_failed', run, error: 'Preparation failed' })
      else {
        api.emit({ type: 'run_started', run, newUserTurn: false })
        api.emit({ type: 'turn_stats_updated', threadId: thread.id, runId: run.id, stats: next })
        if (outcome === 'completion') {
          api.emit({
            type: 'run_completed', run: { ...run, status: 'completed' },
            snapshot: { ...snapshot, messages: [{ ...original, runId: run.id }], turnStats: next }
          })
        }
      }
    })
    expect(result.current.activeSnapshot?.turnStats).toEqual(outcome === 'failure' ? undefined : next)
    await act(async () => { acknowledge(); await submission })
    expect(result.current.activeRun?.runId).toBe(outcome === 'completion' ? undefined : run.id)
    expect(result.current.activeRun?.error).toBe(outcome === 'failure' ? 'Preparation failed' : undefined)
    expect(result.current.activeSnapshot?.turnStats).toEqual(outcome === 'failure' ? undefined : next)
    expect(result.current.activeSnapshot?.messages[0].runId).toBe(run.id)
  })

  it('shows an acknowledged message in an existing conversation before any run event', async () => {
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    const stats = { runId: 'previous', modelCalls: 2, modelMs: 900, toolCalls: 1, toolMs: 80, usageCalls: 0 }
    api.getThread.mockResolvedValue({ ...snapshot, turnStats: stats })
    const { result } = renderHook(() => useAgentWorkspace({ onAppError: vi.fn() }))
    await waitFor(() => expect(result.current.activeSnapshot?.turnStats).toEqual(stats))
    const pending = runningSnapshot('')
    pending.activities = []
    pending.messages = [{ id: 'run-1:input', runId: 'run-1', role: 'user', content: [{ type: 'text', text: '你好' }] }]
    pending.messageWindow = { startIndex: 0, shown: 1, total: 1, remaining: 0 }
    api.submit.mockImplementation(async () => {
      api.getThread.mockResolvedValue(pending)
      return { thread: pending.thread, run: pending.pendingRun!, userMessage: pending.messages[0] }
    })
    await act(async () => { await result.current.send('你好', []) })
    expect(result.current.activeSnapshot?.messages).toEqual(pending.messages)
    expect(result.current.activeSnapshot?.pendingRun?.id).toBe('run-1')
    expect(result.current.activeSnapshot?.turnStats).toBeUndefined()
    expect(result.current.activeSnapshot?.previousTurnStats).toEqual(stats)
    act(() => api.emit({ type: 'run_started', run: pending.pendingRun!, newUserTurn: true, userMessage: pending.messages[0] }))
    expect(result.current.activeSnapshot?.messages).toHaveLength(1)
    expect(result.current.activeSnapshot?.previousTurnStats).toEqual(stats)

    const other = { ...snapshot, thread: { ...thread, id: 'other' } }
    api.getThread.mockResolvedValueOnce(other)
    await act(async () => { await result.current.openThread(other.thread.id) })
    expect(result.current.activeSnapshot?.previousTurnStats).toBeUndefined()
    await act(async () => { await result.current.openThread(thread.id) })
    expect(result.current.activeSnapshot?.previousTurnStats).toEqual(stats)
    api.getThread.mockResolvedValue(snapshot)
    await act(async () => api.emit({ type: 'run_cancelled', run: { ...pending.pendingRun!, status: 'cancelled' } }))
    expect(result.current.activeSnapshot?.turnStats).toBeUndefined()
    expect(result.current.activeSnapshot?.previousTurnStats).toBeUndefined()
  })

  it('shows the failed conversation path on startup and on a manual retry without reporting an app failure', async () => {
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    const onAppError = vi.fn()
    const error = (path: string) => new Error(`Error invoking remote method 'agent:threads:get': Error: Invalid directory: ${path}`)
    api.getThread.mockRejectedValue(error('db/projects/work'))
    const { result } = renderHook(() => useAgentWorkspace({ onAppError }))
    await waitFor(() => expect(result.current.activeError).toBe('chat.failed_load_conversation\nInvalid directory: db/projects/work'))
    api.getThread.mockRejectedValue(error('db/projects/work/conversations'))
    await act(async () => { await result.current.openThread(thread.id) })
    expect(result.current.activeError).toBe('chat.failed_load_conversation\nInvalid directory: db/projects/work/conversations')
    expect(onAppError).not.toHaveBeenCalled()
  })

  it('does not report an accepted send as failed when refreshing its display fails', async () => {
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    const { result } = renderHook(() => useAgentWorkspace({ onAppError: vi.fn() }))
    await waitFor(() => expect(result.current.activeSnapshot).toBeDefined())
    const pending = runningSnapshot('')
    api.submit.mockImplementation(async () => {
      api.getThread.mockRejectedValue(new Error('Display read failed'))
      return { thread: pending.thread, run: pending.pendingRun! }
    })
    await act(async () => { await expect(result.current.send('你好', [])).resolves.toBe(thread.id) })
    expect(api.submit).toHaveBeenCalledTimes(1)
    expect(result.current.activeError).toBe('chat.failed_load_app')
  })

  it('keeps restored context separate from reports emitted after the current run starts', async () => {
    const interrupted = interruptedSnapshot('context-approval')
    const stored = { runId: 'run-1', estimatedInputTokens: 100 } as AgentContextStatus
    interrupted.contextStatus = stored
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    api.getThread.mockResolvedValue(interrupted)
    const { result } = renderHook(() => useAgentWorkspace({ onAppError: vi.fn() }))
    await waitFor(() => expect(result.current.activeRun?.status).toBe('interrupted'))
    expect(result.current.activeRun?.liveContextStatus).toBeUndefined()
    const resumed = { ...interrupted.pendingRun!, status: 'running' as const }
    act(() => api.emit({ type: 'run_started', run: resumed, newUserTurn: false }))
    expect(result.current.activeSnapshot?.contextStatus).toEqual(stored)
    expect(result.current.activeRun?.liveContextStatus).toBeUndefined()

    // A later snapshot has a new object identity but still contains the report
    // from before resume. Loading it must not promote it to a live report.
    api.getThread.mockResolvedValue({ ...runningSnapshot('Resuming'), contextStatus: { ...stored } })
    await act(async () => result.current.openThread(thread.id))
    expect(result.current.activeRun?.status).toBe('running')
    expect(result.current.activeRun?.liveContextStatus).toBeUndefined()
    const live = { ...stored, estimatedInputTokens: 800 }
    act(() => api.emit({ type: 'context_status_updated', threadId: thread.id, runId: resumed.id, status: live }))
    expect(result.current.activeRun?.liveContextStatus).toEqual(live)
    expect(result.current.activeSnapshot?.contextStatus).toEqual(live)

    act(() => api.emit({ type: 'run_interrupted', run: interrupted.pendingRun!, interrupts: interrupted.interrupts,
      snapshot: { ...interrupted, contextStatus: live } }))
    act(() => api.emit({ type: 'run_started', run: resumed, newUserTurn: false }))
    expect(result.current.activeRun?.liveContextStatus).toBeUndefined()
  })

  it.each(['completed', 'unconfirmed'] as const)('continues cleanup updates after reopening the conversation (%s)', async (status) => {
    const initial = runningSnapshot('Reply')
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    api.getThread.mockResolvedValue(initial)
    const { result } = renderHook(() => useAgentWorkspace({ onAppError: vi.fn() }))
    await waitFor(() => expect(result.current.activeRun).toBeDefined())
    const cleanupRun = { ...initial.pendingRun!, status: 'completed' as const,
      backgroundCleanup: { status: 'running' as const, report: 'Cleaning' } }
    act(() => api.emit({ type: 'run_cleanup', run: cleanupRun, cleanup: cleanupRun.backgroundCleanup }))
    const reopened = activitySnapshot(0, 0, 'completed')
    reopened.settlingRun = cleanupRun
    reopened.activities[0].backgroundCleanup = cleanupRun.backgroundCleanup
    api.getThread.mockResolvedValue(reopened)
    await act(async () => { await result.current.openThread(thread.id) })
    expect(result.current.activeSnapshot?.pendingRun).toBeUndefined()
    expect(result.current.activeRun?.backgroundCleanup?.status).toBe('running')
    const completedRun = { ...cleanupRun, backgroundCleanup: { status, report: 'Finished' } }
    act(() => api.emit({ type: 'run_cleanup', run: completedRun, cleanup: completedRun.backgroundCleanup }))
    expect(result.current.activeRun?.backgroundCleanup?.status).toBe(status)
    const completedSnapshot = { ...reopened, settlingRun: undefined,
      activities: [{ ...reopened.activities[0], backgroundCleanup: completedRun.backgroundCleanup }] }
    act(() => api.emit({ type: 'run_completed', run: completedRun, snapshot: completedSnapshot }))
    expect(result.current.activeRun).toBeUndefined()
    expect(result.current.activeSnapshot?.activities[0].backgroundCleanup?.status).toBe(status)
  })

  it('releases a cleanup owner restored between completion and executor settlement', async () => {
    const settling = activitySnapshot(0, 0, 'completed')
    settling.settlingRun = { ...runningSnapshot('').pendingRun!, status: 'completed',
      backgroundCleanup: { status: 'completed', report: 'Finished' } }
    settling.activities[0].backgroundCleanup = settling.settlingRun.backgroundCleanup
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    api.getThread.mockResolvedValue(settling)
    const { result } = renderHook(() => useAgentWorkspace({ onAppError: vi.fn() }))
    await waitFor(() => expect(result.current.activeRun).toBeDefined())
    api.getThread.mockResolvedValue({ ...settling, settlingRun: undefined })
    act(() => api.emit({ type: 'run_settled', runId: 'run-1', threadId: thread.id, operation: 'agent', status: 'completed' }))
    await waitFor(() => expect(result.current.activeRun).toBeUndefined())
    expect(result.current.activeSnapshot?.settlingRun).toBeUndefined()
  })

  it('shows automatic cleanup progress without ending the active run or requesting input', async () => {
    const initial = runningSnapshot('cleanup')
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    api.getThread.mockResolvedValue(initial)
    const { result } = renderHook(() => useAgentWorkspace({ onAppError: vi.fn() }))
    await waitFor(() => expect(result.current.activeRun).toBeDefined())
    const reply = { id: 'cleanup-reply', runId: initial.pendingRun!.id, role: 'assistant' as const,
      content: [{ type: 'text' as const, text: 'Reply before cleanup' }] }
    const beginCleanup = { type: 'run_cleanup' as const, run: { ...initial.pendingRun!, status: 'completed' as const },
      cleanup: { status: 'running' as const, report: 'Cleanup in progress' }, reply }
    act(() => api.emit(beginCleanup))
    expect(result.current.activeSnapshot?.messages).toEqual([reply])
    expect(result.current.activeSnapshot?.thread.status).toBe('running')
    act(() => api.emit(beginCleanup))
    expect(result.current.activeSnapshot?.messages).toEqual([reply])
    expect(result.current.activeSnapshot?.messageWindow.shown).toBe(1)
    expect(result.current.activeRun).toMatchObject({ status: 'running', backgroundCleanup: { status: 'running', report: 'Cleanup in progress' }, interrupts: [] })
    expect(result.current.activeError).toBeUndefined()
    act(() => api.emit({ type: 'run_cleanup', run: { ...initial.pendingRun!, id: 'stale-run', status: 'failed' },
      cleanup: { status: 'running', report: 'Stale cleanup' }, reply: { ...reply, id: 'stale-reply', runId: 'stale-run' } }))
    expect(result.current.activeSnapshot?.messages).toEqual([reply])
    expect(result.current.activeError).toBeUndefined()
    act(() => api.emit({ type: 'run_cleanup', run: { ...initial.pendingRun!, status: 'completed' }, cleanup: { status: 'completed', report: 'Cleanup complete' } }))
    expect(result.current.activeRun?.backgroundCleanup).toEqual({ status: 'completed', report: 'Cleanup complete' })
  })

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('releases live activity records when the completed snapshot arrives', async () => {
    const initial = activitySnapshot(0, 4)
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    api.getThread.mockResolvedValue(initial)
    const { result } = renderHook(() => useAgentWorkspace({ onAppError: vi.fn() }))
    await waitFor(() => expect(result.current.activeRun?.display).toBeDefined())
    const completed = activitySnapshot(110, 209, 'completed')
    act(() => {
      for (const model of activitySnapshot(5, 209).activities[0].models) {
        api.emit({ type: 'model_completed', runId: 'run-1', threadId: thread.id, model })
      }
      api.emit({ type: 'run_completed', run: { ...initial.pendingRun!, status: 'completed' }, snapshot: completed })
    })
    expect(result.current.activeRun).toBeUndefined()
    expect(result.current.activeSnapshot?.activities[0].models.map((model) => model.sequence))
      .toEqual([])
    expect(result.current.activeSnapshot?.activities[0].display).toBeDefined()
  })

  it('does not retain tool bodies when completion and terminal projection share a React batch', async () => {
    const initial = activitySnapshot(0, 0)
    const call = { id: 'old-tool', name: 'test', args: {} }
    initial.activities[0].tools = [{ call, sequence: 1, status: 'running' }]
    initial.activities[0].activityWindow!.endSequence = 1
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    api.getThread.mockResolvedValue(initial)
    const { result } = renderHook(() => useAgentWorkspace({ onAppError: vi.fn() }))
    await waitFor(() => expect(result.current.activeRun?.tools).toHaveLength(1))
    act(() => {
      api.emit({ type: 'tool_completed', runId: 'run-1', threadId: thread.id, call, sequence: 1, output: 'COMPLETE_OUTPUT', completedAt: 'finished' })
      api.emit({ type: 'run_completed', run: { ...initial.pendingRun!, status: 'completed' }, snapshot: activitySnapshot(101, 200, 'completed') })
    })
    expect(result.current.activeSnapshot?.activities[0].tools).toEqual([])
    expect(JSON.stringify(result.current.activeSnapshot)).not.toContain('COMPLETE_OUTPUT')
  })

  it('keeps a run summary without activity bodies while loading a missing terminal snapshot', async () => {
    const initial = activitySnapshot(0, 0)
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    api.getThread.mockResolvedValue(initial)
    const { result } = renderHook(() => useAgentWorkspace({ onAppError: vi.fn() }))
    await waitFor(() => expect(result.current.activeRun).toBeDefined())
    let resolveSnapshot!: (snapshot: AgentThreadSnapshot) => void
    api.getThread.mockImplementation(() => new Promise((resolve) => { resolveSnapshot = resolve }))
    act(() => {
      api.emit({ type: 'model_completed', runId: 'run-1', threadId: thread.id, model: activitySnapshot(5, 5).activities[0].models[0] })
      api.emit({ type: 'run_completed', run: { ...initial.pendingRun!, status: 'completed' } })
    })
    expect(result.current.activeRun).toBeUndefined()
    expect(result.current.activeSnapshot?.activities[0].models).toEqual([])
    await act(async () => { resolveSnapshot(activitySnapshot(101, 200, 'completed')) })
    expect(result.current.activeSnapshot?.activities[0].models).toEqual([])
    expect(result.current.activeSnapshot?.activities[0].activityWindow?.hasEarlier).toBe(true)
  })

  it('restores and updates a new thread that has no conversation record yet', async () => {
    const restoredWorkspace: AgentWorkspaceState = {
      mode: 'new_thread',
      projectId: 'project-2',
      modelConfigId: 'model-3',
      modelParameterPresetId: 'thinking-off'
    }
    const api = installAgentApi(restoredWorkspace)
    const onAppError = vi.fn()
    const { result } = renderHook(() => useAgentWorkspace({ onAppError }))

    await waitFor(() => expect(result.current.loadingThreads).toBe(false))

    expect(result.current.activeThreadId).toBeUndefined()
    expect(result.current.draftProjectId).toBe('project-2')
    expect(result.current.workspaceState).toEqual(restoredWorkspace)
    expect(api.getThread).not.toHaveBeenCalled()

    act(() => result.current.setNewThreadWorkspace('project-4', 'model-3', 'thinking-off'))

    await waitFor(() => expect(api.setWorkspace).toHaveBeenCalledWith({
      mode: 'new_thread',
      projectId: 'project-4',
      modelConfigId: 'model-3',
      modelParameterPresetId: 'thinking-off'
    }))
  })

  it('allows the same workspace state to be retried after a save failure', async () => {
    const api = installAgentApi({
      mode: 'new_thread',
      projectId: 'project-2',
      modelConfigId: 'model-3',
      modelParameterPresetId: null
    })
    api.setWorkspace.mockRejectedValueOnce(new Error('database unavailable'))
    const onAppError = vi.fn()
    const { result } = renderHook(() => useAgentWorkspace({ onAppError }))
    await waitFor(() => expect(result.current.loadingThreads).toBe(false))

    act(() => result.current.setNewThreadWorkspace('project-4', 'model-4', null))
    await waitFor(() => expect(onAppError).toHaveBeenCalledWith(
      'chat.failed_save_workspace_state'
    ))

    act(() => result.current.setNewThreadWorkspace('project-4', 'model-4', null))
    await waitFor(() => expect(api.setWorkspace).toHaveBeenCalledTimes(2))
  })

  it('keeps the workspace projection stable while a visible reply continues streaming', async () => {
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    api.getThread.mockResolvedValue(runningSnapshot('Reply'))
    const { result } = renderHook(() => useAgentWorkspace({ onAppError: vi.fn() }))
    await waitFor(() => expect(result.current.activeRun?.models).toHaveLength(1))
    const previous = result.current.activeRun
    act(() => {
      for (let index = 0; index < 1000; index++) api.emit({ type: 'model_delta', threadId: thread.id, runId: 'run-1',
        modelId: 'model-1', delta: { type: 'text', text: 'more' } })
    })
    expect(result.current.activeRun).toBe(previous)
  })

  it('projects argument snapshots without creating executable tools, then clears them', async () => {
    const initial = runningSnapshot('')
    initial.activities[0].models[0].round = 42
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    api.getThread.mockResolvedValue(initial)
    const { result } = renderHook(() => useAgentWorkspace({ onAppError: vi.fn() }))
    await waitFor(() => expect(result.current.activeRun?.models).toHaveLength(1))
    const event: Extract<AgentRuntimeEvent, { type: 'model_tool_calls' }> = {
      type: 'model_tool_calls', runId: 'run-1', threadId: thread.id, modelId: 'model-1',
      progress: [{ index: 0, callId: 'call-1', name: 'apply_patch', characterCount: 9, complete: false }]
    }
    act(() => api.emit(event))
    expect(result.current.activeRun?.models[0].toolCallProgress).toEqual(event.progress)
    expect(result.current.activeRun?.tools).toEqual([])
    act(() => api.emit({ ...event, subagentId: 'different-agent', progress: [] }))
    expect(result.current.activeRun?.models[0].toolCallProgress).toEqual(event.progress)
    act(() => api.emit({ type: 'model_completed', runId: 'run-1', threadId: thread.id, model: {
      ...initial.activities[0].models[0], round: undefined, status: 'completed', toolCallIds: ['call-1']
    } }))
    expect(result.current.activeRun?.models[0].toolCallProgress).toEqual(event.progress)
    expect(result.current.activeRun?.models[0].round).toBe(42)
    act(() => api.emit({ ...event, progress: [] }))
    expect(result.current.activeRun?.models[0].toolCallProgress).toEqual([])
  })

  it('keeps newer run activity when recovery failure supplies an older authoritative snapshot', async () => {
    const authoritative = runningSnapshot('durable prefix')
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    api.getThread.mockResolvedValue(authoritative)
    const onAppError = vi.fn()
    const { result } = renderHook(() => useAgentWorkspace({ onAppError }))

    await waitFor(() => expect(result.current.activeRun?.models[0]).toMatchObject({ text: '', hasText: true }))
    act(() => api.emit({
      type: 'model_delta',
      runId: 'run-1',
      threadId: thread.id,
      modelId: 'model-1',
      delta: { type: 'text', text: ' plus live delta' }
    }))
    expect(result.current.activeRun?.models[0]).toMatchObject({ text: '', hasText: true })

    act(() => api.emit({
      type: 'run_recovery_failed',
      run: authoritative.pendingRun!,
      error: 'Recovery unavailable',
      snapshot: authoritative
    }))

    expect(result.current.activeRun).toMatchObject({
      runId: 'run-1',
      status: 'running',
      error: 'Recovery unavailable'
    })
    expect(result.current.activeRun?.models[0]).toMatchObject({ text: '', hasText: true })
  })

  it('settles live child projections when a terminal subagent update arrives', async () => {
    const live = runningSnapshot('Root work')
    const activity = live.activities[0]
    activity.models.push({
      id: 'child-model',
      sequence: 1,
      status: 'running',
      subagentId: 'child-1',
      text: 'Partial child work',
      reasoning: '',
      toolCallIds: ['child-tool']
    }, {
      id: 'sibling-model',
      sequence: 2,
      status: 'running',
      subagentId: 'sibling-1',
      text: 'Sibling work',
      reasoning: '',
      toolCallIds: []
    })
    activity.tools.push({
      call: { id: 'child-tool', name: 'apply_patch', args: {} },
      sequence: 3,
      status: 'running',
      subagentId: 'child-1',
      approval: {
        status: 'pending_approval',
        interruptId: 'child-approval',
        actionIndex: 0
      }
    })
    activity.subagents.push({
      id: 'child-1',
      name: 'reviewer',
      sequence: 4,
      status: 'running'
    }, {
      id: 'sibling-1',
      name: 'researcher',
      sequence: 5,
      status: 'running'
    })
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    api.getThread.mockResolvedValue(live)
    const { result } = renderHook(() => useAgentWorkspace({ onAppError: vi.fn() }))
    await waitFor(() => expect(result.current.activeRun?.subagents).toHaveLength(2))
    const completedAt = '2026-09-04T00:02:05.000Z'

    act(() => api.emit({
      type: 'subagent_updated',
      runId: 'run-1',
      threadId: thread.id,
      subagent: {
        id: 'child-1',
        name: 'reviewer',
        sequence: 4,
        status: 'failed',
        error: 'Child failed.',
        completedAt
      }
    }))

    expect(result.current.activeRun?.models.find((model) => model.id === 'child-model'))
      .toMatchObject({ status: 'completed', text: '', hasText: true, completedAt })
    const childTool = result.current.activeRun?.tools.find((tool) => tool.call.id === 'child-tool')
    expect(childTool).toMatchObject({ status: 'completed', completedAt })
    expect(childTool).not.toHaveProperty('approval')
    expect(result.current.activeRun?.models.find((model) => model.id === 'sibling-model')?.status)
      .toBe('running')
    expect(result.current.activeRun?.subagents).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'child-1', status: 'failed', error: 'Child failed.' }),
      expect.objectContaining({ id: 'sibling-1', status: 'running' })
    ]))
  })

  it('refreshes the authoritative approval after a stale generation rejection', async () => {
    const stale = interruptedSnapshot('generation-1')
    const current = interruptedSnapshot('generation-2')
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    api.getThread
      .mockResolvedValueOnce(stale)
      .mockResolvedValueOnce(current)
    api.resume.mockRejectedValueOnce(new Error(
      'Resume response for interrupt approval-1 does not match its current approval generation.'
    ))
    const onAppError = vi.fn()
    const { result } = renderHook(() => useAgentWorkspace({ onAppError }))

    await waitFor(() => expect(result.current.activeRun).toMatchObject({
      status: 'interrupted',
      interrupts: [{ approvalGeneration: 'generation-1' }]
    }))

    await act(async () => {
      await expect(result.current.resume(thread.id, [{
        interruptId: 'approval-1',
        expectedGeneration: 'generation-1',
        decisions: [{ type: 'approve' }]
      }])).rejects.toThrow('does not match its current approval generation')
    })

    expect(api.getThread).toHaveBeenCalledTimes(2)
    expect(api.recover).toHaveBeenCalledTimes(2)
    expect(result.current.activeRun?.interrupts[0]?.approvalGeneration).toBe('generation-2')
  })

  it('does not keep a stale approval visible when its authoritative refresh fails', async () => {
    const stale = interruptedSnapshot('generation-1')
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    api.getThread
      .mockResolvedValueOnce(stale)
      .mockRejectedValueOnce(new Error('snapshot unavailable'))
    api.resume.mockRejectedValueOnce(new Error(
      'Resume response for interrupt approval-1 does not match its current approval generation.'
    ))
    const onAppError = vi.fn()
    const { result } = renderHook(() => useAgentWorkspace({ onAppError }))
    await waitFor(() => expect(result.current.activeRun?.interrupts).toHaveLength(1))

    await act(async () => {
      await expect(result.current.resume(thread.id, [{
        interruptId: 'approval-1',
        expectedGeneration: 'generation-1',
        decisions: [{ type: 'approve' }]
      }])).rejects.toThrow('does not match its current approval generation')
    })

    expect(result.current.activeRun?.interrupts).toEqual([])
    expect(result.current.activeError).toBe('chat.failed_load_app')
  })

  it('refreshes after event subscription acknowledgement to close the initial IPC gap', async () => {
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    api.getThread
      .mockResolvedValueOnce(runningSnapshot('before subscription'))
      .mockResolvedValueOnce(snapshot)
    const onAppError = vi.fn()
    const { result } = renderHook(() => useAgentWorkspace({ onAppError }))

    await waitFor(() => expect(result.current.activeRun?.models[0]).toMatchObject({ text: '', hasText: true }))
    await act(() => api.acknowledgeSubscription())

    await waitFor(() => expect(result.current.activeRun).toBeUndefined())
    expect(api.getThread).toHaveBeenCalledTimes(2)
  })

  it('does not let an older thread-list response overwrite a live run projection', async () => {
    const api = installAgentApi({ mode: 'thread', threadId: thread.id })
    const onAppError = vi.fn()
    const { result } = renderHook(() => useAgentWorkspace({ onAppError }))
    await waitFor(() => expect(result.current.loadingThreads).toBe(false))
    let resolveStale!: (items: AgentThread[]) => void
    const staleResponse = new Promise<AgentThread[]>((resolve) => {
      resolveStale = resolve
    })
    api.listThreads
      .mockImplementationOnce(() => staleResponse)
      .mockResolvedValueOnce([{ ...thread, status: 'running' }])

    let reload!: Promise<AgentThread[]>
    act(() => {
      reload = result.current.reloadThreads()
    })
    await waitFor(() => expect(api.listThreads).toHaveBeenCalledTimes(2))
    act(() => api.emit({
      type: 'run_started',
      run: {
        id: 'run-1',
        threadId: thread.id,
        operation: 'agent',
        status: 'running',
        createdAt: '2026-08-21T00:02:00.000Z',
        updatedAt: '2026-08-21T00:02:00.000Z'
      },
      newUserTurn: false
    }))
    resolveStale([thread])
    await act(() => reload)

    expect(api.listThreads).toHaveBeenCalledTimes(3)
    expect(result.current.activeThread?.status).toBe('running')
  })
})
