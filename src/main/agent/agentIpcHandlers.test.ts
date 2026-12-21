import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentRuntimeEvent } from '../../shared/agentTypes'
import type { ModelImageLimits } from '@shared/modelImageLimits'
import { createInstance } from 'i18next'
import en from '../../../data/lang/en.json'
import zhCN from '../../../data/lang/zh-CN.json'

vi.mock('../config/dataDir', () => ({ getDataDir: () => '/isolated-agent-ipc-data' }))
vi.mock('../languageStore', () => ({ getConfiguredTranslator: async (language: string) => createInstance().init({
  lng: language, fallbackLng: 'en', interpolation: { escapeValue: false },
  resources: { en: { translation: en }, 'zh-CN': { translation: zhCN } }
}) }))

function runtimeForStorage<T extends object>(storage: { conversationForThread: (threadId: string) => object }, runtime: T) {
  return Object.assign(runtime, {
    restoreExpertSessions: vi.fn(async () => {}),
    takeExpertSessions: vi.fn(),
    memory: { settingsChanged: vi.fn(), start: vi.fn() },
    databaseForThread: storage.conversationForThread,
    storageForOperation: () => storage,
    useStorage: (operation: (storage: object) => unknown) => operation(storage)
  })
}

function conversationStorage<T extends object>(database: T) {
  const connection = { ...database, readModel: database, resources: database }
  return { ...database, captureWorkspaceSpeech: () => null, conversationForThread: () => connection, conversationForRun: () => connection, previewDatabase: () => connection }
}

afterEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
})

describe('agent IPC recovery', () => {
  it.each(['reopen', 'close-failure', 'restore-failure', 'quit-while-closed'] as const)(
    'preserves retained expert ownership across maintenance %s', async scenario => {
      const session = { close: vi.fn(async () => {}) }
      type Session = typeof session
      let generation = 0, failRestore = scenario === 'restore-failure'
      const adopted: Session[] = []
      const close = vi.fn()
      if (scenario === 'close-failure') close.mockImplementationOnce(() => { throw new Error('database close failed') })
      vi.doMock('./agentStorage', () => ({ AgentStorage: { openNative: () => ({ close }) } }))
      vi.doMock('./nativeRuntimeCoordinator', () => ({ NativeRuntimeCoordinator: vi.fn(function () {
        let owned: Session | undefined = generation++ === 0 ? session : undefined
        return {
          memory: { start: vi.fn() }, waitForStartupCleanup: vi.fn(), resumeAfterIncompleteShutdown: vi.fn(),
          shutdown: async (options: { preserveExpertSessions?: boolean }) => {
            if (!options.preserveExpertSessions && owned) { await owned.close(); owned = undefined }
            return { drained: true }
          },
          takeExpertSessions: (sessions: Map<string, Session>) => { if (owned) { sessions.set('thread', owned); owned = undefined } },
          restoreExpertSessions: async (sessions: Map<string, Session>) => {
            if (!sessions.size) return
            if (failRestore) { failRestore = false; throw new Error('database reopen failed') }
            owned = sessions.get('thread'); adopted.push(owned!); sessions.delete('thread')
          }
        }
      }) }))
      vi.doMock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))
      const module = await import('./agentIpcHandlers')
      await module.initializeAgentRuntime()
      const closing = module.closeAgentRuntime({ preserveExpertSessions: true })
      if (scenario === 'close-failure') await expect(closing).rejects.toThrow('database close failed')
      else await expect(closing).resolves.toBe(true)
      expect(session.close).not.toHaveBeenCalled()
      if (scenario === 'quit-while-closed') {
        session.close.mockRejectedValueOnce(new Error('service still stopping'))
        await expect(module.closeAgentRuntime({ allowIncomplete: true })).resolves.toBe(false)
        expect(adopted).toEqual([])
      } else {
        if (scenario === 'restore-failure') await expect(module.initializeAgentRuntime()).rejects.toThrow('database reopen failed')
        await module.initializeAgentRuntime()
        expect(adopted).toEqual([session])
        expect(session.close).not.toHaveBeenCalled()
      }
      await expect(module.closeAgentRuntime()).resolves.toBe(true)
      expect(session.close).toHaveBeenCalledTimes(scenario === 'quit-while-closed' ? 2 : 1)
    })

  it.each(['submit', 'compress', 'recover', 'resume', 'regenerate'] as const)(
    'subscribes before %s dispatch and forwards direct host events exactly once', async (operation) => {
      const handlers = new Map<string, (...args: unknown[]) => unknown>()
      const handle = vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) })
      const thread = { id: 'thread', projectId: 'project', modelConfigId: 'model' }
      const run = { id: 'run', threadId: thread.id, operation: 'agent' as const, status: 'running' as const,
        createdAt: '2026-10-27T00:00:00.000Z', updatedAt: '2026-10-27T00:00:00.000Z' }
      let publish!: (event: AgentRuntimeEvent) => void
      const started: AgentRuntimeEvent = { type: 'run_started', run, newUserTurn: false }
      const settled: AgentRuntimeEvent = { type: 'run_settled', runId: run.id, threadId: thread.id, operation: 'agent', status: 'completed' }
      const dispatch = vi.fn(() => { publish(started); return { thread, run } })
      const database = { getThread: () => thread }
      vi.doMock('../ipcSecurity', () => ({ handleMainIpc: handle }))
      vi.doMock('./agentStorage', () => ({ AgentStorage: { openNative: () => conversationStorage(database) } }))
      vi.doMock('./nativeRuntimeCoordinator', () => ({ NativeRuntimeCoordinator: vi.fn(function (storage, sink) {
        publish = sink.push
        return runtimeForStorage(storage, { getRunSubmission: vi.fn(), submitRunWithAttachments: dispatch,
          startCompression: dispatch, recoverRun: dispatch, resumeRun: dispatch, regenerateMessage: dispatch })
      }) }))
      vi.doMock('../projectStore', () => ({ getProject: async () => ({  }), recoverProjectDeletion: vi.fn() }))
      vi.doMock('../config/appConfig', () => ({ onAppConfigChanged: vi.fn(), getAppConfigSnapshot: async () => ({}), findResolvedModelConfig: () => ({ id: 'model', capabilities: {} }) }))
      vi.doMock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))
      const module = await import('./agentIpcHandlers')
      module.registerAgentIpcHandlers()
      const sender = { isDestroyed: () => false, send: vi.fn(), once: vi.fn() }
      const channel = operation === 'regenerate' ? 'agent:messages:regenerate' : `agent:runs:${operation}`
      const input = operation === 'compress' || operation === 'recover' ? thread.id : {
        requestId: '718b5ec8-dbb4-4bd2-8dd0-d9073f14185d', threadId: thread.id, runId: run.id,
        messageId: 'message', text: 'Continue', responses: []
      }
      const result = await handlers.get(channel)!({ sender }, input)
      expect(result).toEqual(operation === 'recover' ? true : operation === 'submit' ? { thread, run } : run)
      expect(dispatch).toHaveBeenCalledOnce()
      expect(sender.send).toHaveBeenCalledExactlyOnceWith('agent:event', expect.objectContaining({ event: started }))
      publish(settled)
      await Promise.resolve()
      expect(sender.send).toHaveBeenCalledTimes(2)
      const replacement = { isDestroyed: () => false, send: vi.fn(), once: vi.fn() }
      expect(handlers.get('agent:events:subscribe')!({ sender: replacement }, { afterRevision: 0 })).toMatchObject({
        replayComplete: true, replay: [{ event: started }, { event: settled }]
      })
    }
  )

  it.each(['en', 'zh-CN'])('localizes image count and historical image failures in %s before creating a run', async language => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const handle = vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) })
    const thread = { id: 'thread', projectId: 'project', modelConfigId: 'model' }
    const bytes = Buffer.alloc(33)
    Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(bytes)
    bytes.writeUInt32BE(8, 16); bytes.writeUInt32BE(6, 20)
    const image = { type: 'image', data: bytes.toString('base64'), mimeType: 'image/png' }
    let imageLimits: ModelImageLimits = { maxCount: 1 }
    const history = { context: { summary: { cutoffIndex: 1 } }, messages: [0, 1].map(index => ({
      id: `old-${index}`, value: { kind: 'user', content: [image] }
    })) }
    const database = { getThread: () => thread, runs: { store: { readHistory: () => history } },
      listAttachmentsForThread: () => [] }
    const run = { id: 'run', threadId: thread.id }
    const submitRunWithAttachments = vi.fn(async () => ({ thread, run }))
    vi.doMock('../ipcSecurity', () => ({ handleMainIpc: handle }))
    vi.doMock('./agentStorage', () => ({ AgentStorage: { openNative: () => conversationStorage(database) } }))
    vi.doMock('./nativeRuntimeCoordinator', () => ({ NativeRuntimeCoordinator: vi.fn(function (storage) {
      return runtimeForStorage(storage, { getRunSubmission: vi.fn(), submitRunWithAttachments })
    }) }))
    vi.doMock('../projectStore', () => ({ getProject: async () => ({  }), recoverProjectDeletion: vi.fn() }))
    vi.doMock('../config/appConfig', () => ({ onAppConfigChanged: vi.fn(), getAppConfigSnapshot: async () => ({ settings: { language } }),
      findResolvedModelConfig: () => ({ id: 'model', capabilities: { vision: true }, imageLimits }) }))
    vi.doMock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))
    const module = await import('./agentIpcHandlers')
    module.registerAgentIpcHandlers()
    const sender = { isDestroyed: () => false, send: vi.fn(), once: vi.fn() }
    const input = { requestId: '718b5ec8-dbb4-4bd2-8dd0-d9073f14185d', threadId: thread.id, text: 'Keep draft', content: [image] }
    await expect(handlers.get('agent:runs:submit')!({ sender }, input)).rejects.toThrow(language === 'en'
      ? 'This request contains 2 embedded images, exceeding the limit of 1. Remove attachments or change the model image limits and send again.'
      : '本次请求包含 2 张内嵌图片，超过 1 张的上限。 请移除附件或调整模型图片限制后重新发送。')
    expect(submitRunWithAttachments).not.toHaveBeenCalled()
    history.context.summary.cutoffIndex = 2
    await expect(handlers.get('agent:runs:submit')!({ sender }, input)).resolves.toEqual({ thread, run })
    expect(submitRunWithAttachments).toHaveBeenCalledOnce()
    history.context.summary.cutoffIndex = 1
    imageLimits = { minShortSide: 10 }
    await expect(handlers.get('agent:runs:submit')!({ sender }, { ...input, content: [] })).rejects.toThrow(language === 'en'
      ? 'Attachment image 1 in message old-1: Dimensions 8×6 px: short side 6 px is below the minimum of 10 px. Change the attachment or model and send again.'
      : '消息 old-1 的第 1 张附件图片：图片尺寸为 8×6 像素：短边 6 像素，小于 10 像素的下限。 请更换附件或模型后重新发送。')
    expect(submitRunWithAttachments).toHaveBeenCalledOnce()
    expect(input.text).toBe('Keep draft')
  })

  it('allows model changes during a run and rejects deleted selections when submitting again', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const handle = vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) })
    const thread = { id: 'thread', status: 'running', modelConfigId: 'model' as string | undefined, modelParameterPresetId: 'removed-preset' }
    const database = { getThread: vi.fn(() => thread) }
    const runtime = {
      updateThread: vi.fn((_id, update) => ({ ...thread, ...update })),
      getRunSubmission: vi.fn(), submitRunWithAttachments: vi.fn()
    }
    const selectedModel = { id: 'model', capabilities: { vision: true }, parameterPresets: [] }
    const findResolvedModelConfig = vi.fn((_config, id) => id === 'model' ? selectedModel : undefined)
    vi.doMock('../ipcSecurity', () => ({ handleMainIpc: handle }))
    vi.doMock('./agentStorage', () => ({ AgentStorage: { openNative: vi.fn(() => conversationStorage(database)) } }))
    vi.doMock('./nativeRuntimeCoordinator', () => ({ NativeRuntimeCoordinator: vi.fn(function (storage) { return runtimeForStorage(storage, runtime) }) }))
    vi.doMock('../config/appConfig', () => ({ onAppConfigChanged: vi.fn(), getAppConfigSnapshot: vi.fn(async () => ({ defaultModelId: 'model' })), findResolvedModelConfig }))
    vi.doMock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))
    const module = await import('./agentIpcHandlers')
    module.registerAgentIpcHandlers()
    const update = handlers.get('agent:threads:update')!
    await expect(update({}, thread.id, { modelConfigId: 'model', modelParameterPresetId: null })).resolves.toMatchObject({ status: 'running' })
    expect(runtime.updateThread).toHaveBeenCalledExactlyOnceWith(thread.id, { modelConfigId: 'model', modelParameterPresetId: null })
    const submit = handlers.get('agent:runs:submit')!
    const input = { requestId: '718b5ec8-dbb4-4bd2-8dd0-d9073f14185d', threadId: thread.id, text: 'Continue' }
    await expect(submit({}, input)).rejects.toThrow('Model parameter preset not found: removed-preset')
    thread.modelConfigId = 'deleted'
    await expect(submit({}, input)).rejects.toThrow('selected model or its provider no longer exists: deleted')
    thread.modelConfigId = undefined
    await expect(submit({}, input)).rejects.toThrow('No model is selected')
    expect(runtime.submitRunWithAttachments).not.toHaveBeenCalled()
  })

  it('closes only model inputs whose source was removed by a committed history change', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const content = { kind: 'modelInput' as const, threadId: 'thread', projectId: 'project', runId: 'run', callId: 'removed' }
    const windows = [content, { ...content, callId: 'kept' }, { ...content, threadId: 'other' },
      { ...content, subagentId: 'child', runId: 'removed' }, { ...content, subagentId: 'kept' }]
    const { panelPages } = await import('../panels/panelRegistry')
    const closed = vi.spyOn(panelPages, 'closeWhere').mockImplementation(predicate => {
      for (const item of [...windows]) if (predicate(item)) windows.splice(windows.indexOf(item), 1)
    })
    const database = { getThread: () => ({ projectId: 'project' }), getRun: (id: string) => id === 'run' ? { threadId: 'thread' } : undefined,
      messages: { toolInputSource: (_thread: string, run: string, id: string, child?: string) =>
        run === 'run' && (child ?? id) === 'kept' ? { next: 'response' } : undefined } }
    let committed!: (threadId: string) => void
    const truncateMessages = vi.fn(async () => { committed('thread'); throw new Error('snapshot failed') })
      .mockRejectedValueOnce(new Error('busy'))
    vi.doMock('../ipcSecurity', () => ({ handleMainIpc: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler) }))
    vi.doMock('./agentStorage', () => ({ AgentStorage: { openNative: () => conversationStorage(database) } }))
    vi.doMock('./nativeRuntimeCoordinator', () => ({ NativeRuntimeCoordinator: vi.fn(function (storage, events) {
      committed = events.historyCommitted
      return runtimeForStorage(storage, { truncateMessages })
    }) }))
    vi.doMock('../config/appConfig', () => ({ onAppConfigChanged: vi.fn() }))
    try {
      const module = await import('./agentIpcHandlers')
      module.registerAgentIpcHandlers()
      const truncate = () => handlers.get('agent:messages:truncate')!({}, { threadId: 'thread', messageId: 'message' })
      await expect(truncate()).rejects.toThrow('busy')
      expect(closed).not.toHaveBeenCalled()
      await expect(truncate()).rejects.toThrow('snapshot failed')
      expect(windows).toEqual([{ ...content, callId: 'kept' }, { ...content, threadId: 'other' }, { ...content, subagentId: 'kept' }])
      expect(() => module.validatePanelContext(content)).toThrow('PANEL_TARGET_UNAVAILABLE')
      expect(() => module.validatePanelContext({ ...content, subagentId: 'child' })).toThrow('PANEL_TARGET_UNAVAILABLE')
      expect(() => module.validatePanelContext({ ...content, callId: 'kept' })).not.toThrow()
      expect(() => module.validatePanelContext({ ...content, subagentId: 'kept' })).not.toThrow()
    } finally { closed.mockRestore() }
  })

  it('validates activity cursors and confines subagent details to the selected run and thread', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const handle = vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) })
    const result = { version: '1', items: [], removed: [] }
    const loadActivityDirectory = vi.fn((_input: unknown, _signal: AbortSignal): Promise<typeof result> => Promise.resolve(result))
    const database = {
      listAttachmentsForMessages: (threadId: string, ids: string[]) => threadId === 'thread' && ids[0] === 'direction' ? [{ name: 'notes.txt' }] : [],
      messages: { activities: { getDisplayDetail: vi.fn(({ field }: { field?: string }) =>
        field === 'usage' ? { usage: { inputTokens: 12, outputTokens: 3, totalTokens: 15 }, text: 'Hidden' } :
        field === 'reasoningPreview' ? { reasoningPreview: [{ offset: 7, text: 'Latest' }], reasoning: 'Hidden\nLatest' } :
        field === 'hasModelInput' ? { hasModelInput: true } : field === 'modelInput' ? { modelInput: 'Omitted', toolInputState: 'dispatched' }
          : { output: { content: [{ type: 'image', data: 'A'.repeat(250000), mimeType: 'image/png' }] } }) },
      displayMessageDetail: (_threadId: string, runId: string, id: string) => ({
        message: { id, runId, content: [], skillInvocation: id === 'plain' ? undefined : { promptText: id === 'direction' ? 'Queued skill' : 'Full skill instructions' } }
      }) },
      getRun: vi.fn((id: string) => id === 'run' ? { threadId: 'thread' } : undefined),
      getSubagentActivity: vi.fn((_runId: string, id: string) => id === 'child' ? { id: 'child', result: 'complete result' } : undefined)
    }
    vi.doMock('../ipcSecurity', () => ({ handleMainIpc: handle }))
    vi.doMock('./agentStorage', () => ({ AgentStorage: { openNative: vi.fn(() => conversationStorage(database)) } }))
    vi.doMock('./nativeRuntimeCoordinator', () => ({ NativeRuntimeCoordinator: vi.fn(function (storage) { return runtimeForStorage(storage, { loadActivityDirectory }) }) }))
    vi.doMock('../config/appConfig', () => ({ onAppConfigChanged: vi.fn(), getAppConfigSnapshot: vi.fn(), findResolvedModelConfig: vi.fn() }))
    vi.doMock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))
    const module = await import('./agentIpcHandlers')
    module.registerAgentIpcHandlers()
    const earlier = handlers.get('agent:activities:directory')!
    const sender = { once: vi.fn() }, event = { sender }
    const pageInput = { threadId: 'thread', runId: 'run', requestId: 'read' }
    await expect(earlier(event, pageInput)).resolves.toEqual(result)
    expect(loadActivityDirectory).toHaveBeenCalledExactlyOnceWith(pageInput, expect.any(AbortSignal))
    await expect(earlier(event, { ...pageInput, limit: 50 })).rejects.toThrow()
    await expect(earlier(event, { ...pageInput, members: true })).rejects.toThrow()
    // A cancellation belongs to the requesting window, including reused IDs.
    loadActivityDirectory.mockImplementation((_input, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    const cancelled = earlier(event, pageInput)
    const cancellation = expect(cancelled).resolves.toEqual({ cancelled: true })
    const signal = loadActivityDirectory.mock.calls.at(-1)![1]
    handlers.get('agent:activities:cancel')!({ sender: { once: vi.fn() } }, 'read')
    expect(signal.aborted).toBe(false)
    handlers.get('agent:activities:cancel')!(event, 'read')
    await cancellation
    const replaced = earlier(event, pageInput)
    const replacing = earlier(event, pageInput)
    await expect(replaced).resolves.toEqual({ cancelled: true })
    expect(loadActivityDirectory.mock.calls.at(-1)![1].aborted).toBe(false)
    handlers.get('agent:activities:cancel')!(event, 'read')
    await expect(replacing).resolves.toEqual({ cancelled: true })
    const abandoned = earlier(event, { ...pageInput, requestId: 'closed-window' })
    const closed = expect(abandoned).resolves.toEqual({ cancelled: true })
    sender.once.mock.calls.find(call => call[0] === 'destroyed')![1]()
    await closed
    loadActivityDirectory.mockRejectedValueOnce(new Error('database read failed'))
    await expect(earlier({ sender: { once: vi.fn() } }, pageInput)).rejects.toThrow('database read failed')
    loadActivityDirectory.mockImplementationOnce((_input, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('independent storage failure')), { once: true })
    }))
    const failed = earlier(event, pageInput)
    const failure = expect(failed).rejects.toThrow('independent storage failure')
    handlers.get('agent:activities:cancel')!(event, 'read')
    await failure
    const detail = handlers.get('agent:activities:subagent')!
    const input = { threadId: 'thread', runId: 'run', subagentId: 'child' }
    expect(detail({}, input)).toMatchObject({ id: 'child', result: undefined, detailsDeferred: true, detail: { id: 'child', kind: 'subagent' } })
    expect(() => detail({}, { ...input, threadId: 'other' })).toThrow('another conversation')
    expect(() => detail({}, { ...input, runId: 'missing' })).toThrow('another conversation')
    expect(() => detail({}, { ...input, subagentId: 'missing' })).toThrow('not found')
    expect(database.getSubagentActivity).toHaveBeenCalledTimes(2)
    const skill = handlers.get('agent:activities:detail')!
    const ref = { threadId: 'thread', runId: 'run', kind: 'tool', id: 'capture', subagentId: 'child' }
    expect(skill(event, { ...ref, kind: 'model', field: 'usage' })).toEqual({ usage: { inputTokens: 12, outputTokens: 3, totalTokens: 15 } })
    expect(() => skill(event, { ...ref, field: 'usage' })).toThrow()
    expect(skill(event, { ...ref, kind: 'model', field: 'reasoningPreview' })).toEqual({ reasoningPreview: [{ offset: 7, text: 'Latest' }] })
    const block = { ...ref, kind: 'model', field: 'reasoningPreview', previewFrom: 7 }
    expect(skill(event, block)).toEqual({ reasoningPreview: [{ offset: 7, text: 'Latest' }] })
    expect(database.messages.activities.getDisplayDetail).toHaveBeenCalledWith(block)
    for (const previewFrom of [-1, 0.5]) expect(() => skill(event, { ...block, previewFrom })).toThrow()
    expect(() => skill(event, { ...block, field: 'reasoning' })).toThrow()
    expect(() => skill(event, { ...block, kind: 'tool' })).toThrow()
    expect(skill(event, ref)).toEqual({
      output: { content: [{ type: 'image', data: 'A'.repeat(250000), mimeType: 'image/png' }] }
    })
    expect(skill(event, { ...ref, field: 'hasModelInput' })).toEqual({ hasModelInput: true })
    expect(skill(event, { ...ref, field: 'modelInput' })).toEqual({ modelInput: 'Omitted', toolInputState: 'dispatched' })
    expect(skill({}, { threadId: 'thread', runId: 'run', kind: 'message', id: 'direction' })).toMatchObject({
      message: { attachments: [{ name: 'notes.txt' }], skillInvocation: { promptText: '', detail: {
        threadId: 'thread', runId: 'run', kind: 'skill', id: 'direction' } } }
    })
    expect(skill({}, { threadId: 'thread', runId: 'run', kind: 'skill', id: 'skill-input' })).toEqual({ text: 'Full skill instructions' })
    expect(skill({}, { threadId: 'thread', runId: 'run', kind: 'skill', id: 'direction' })).toEqual({ text: 'Queued skill' })
    expect(() => skill({}, { threadId: 'thread', runId: 'run', kind: 'skill', id: 'plain' })).toThrow('Skill activity was not found')
  })

  it('captures a review once before submission and ignores renderer-supplied snapshots', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const handle = vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) })
    const scope = { id: 'main-owned-snapshot' }
    const capture = vi.fn(async () => scope)
    const database = { getThread: vi.fn(() => ({ id: 'thread', projectId: 'project', modelConfigId: 'model' })) }
    let committed = false
    const result = { thread: { id: 'thread' }, run: { id: 'run' } }
    const runtime = { getRunSubmission: vi.fn(() => committed ? result : undefined), submitRunWithAttachments: vi.fn(async () => { committed = true; return result }) }
    vi.doMock('../ipcSecurity', () => ({ handleMainIpc: handle }))
    vi.doMock('./agentStorage', () => ({ AgentStorage: { openNative: vi.fn(() => conversationStorage(database)) } }))
    vi.doMock('./nativeRuntimeCoordinator', () => ({ NativeRuntimeCoordinator: vi.fn(function (storage) { return runtimeForStorage(storage, runtime) }) }))
    vi.doMock('./codeReview', () => ({ captureCodeReview: capture, codeReviewPrompt: () => 'main-owned review prompt' }))
    vi.doMock('../config/appConfig', () => ({ onAppConfigChanged: vi.fn(), getAppConfigSnapshot: vi.fn(async () => ({})), findResolvedModelConfig: vi.fn(() => ({ id: 'model', capabilities: { toolUse: true } })) }))
    vi.doMock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))
    try {
      const module = await import('./agentIpcHandlers')
      module.registerAgentIpcHandlers()
      const submit = handlers.get('agent:runs:submit')!
      const review = { kind: 'recorded', threadId: 'thread', runId: 'source-run', version: 'a'.repeat(64), target: 'recorded' }
      const input = { requestId: '718b5ec8-dbb4-4bd2-8dd0-d9073f14185d', threadId: 'thread', text: 'Code review', displayText: 'Short title', review, codeReview: { id: 'renderer-owned' } }
      const event = { sender: { once: vi.fn(), isDestroyed: () => false, send: vi.fn() } }
      await expect(submit(event, input)).resolves.toEqual(result)
      await expect(submit(event, input)).resolves.toEqual(result)
      expect(capture).toHaveBeenCalledExactlyOnceWith(database, review, 'project')
      expect(runtime.submitRunWithAttachments).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ codeReview: scope, text: 'main-owned review prompt' }), null)
      expect(runtime.submitRunWithAttachments).not.toHaveBeenCalledWith(expect.objectContaining({ displayText: expect.any(String) }))
    } finally { vi.doUnmock('./codeReview') }
  })
  it('restricts Git reads to a selected source folder of the actual workspace project', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const handle = vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) })
    const queryGitChanges = vi.fn(async () => ({ scope: 'workspace' }))
    const getProject = vi.fn(async () => ({ sourceFolders: ['/project'] }))
    vi.doMock('electron', () => ({ ipcMain: { handle } }))
    vi.doMock('../ipcSecurity', () => ({ handleMainIpc: handle }))
    vi.doMock('../gitChanges', () => ({ queryGitChanges }))
    vi.doMock('../projectStore', () => ({ getProject, recoverProjectDeletion: vi.fn() }))
    vi.doMock('./agentStorage', () => ({ AgentStorage: { openNative: vi.fn() } }))
    vi.doMock('./nativeRuntimeCoordinator', () => ({ NativeRuntimeCoordinator: vi.fn(function (storage) { return runtimeForStorage(storage, {}) }) }))
    vi.doMock('../config/appConfig', () => ({ onAppConfigChanged: vi.fn(), getAppSettings: async () => ({ projectDefaultDirectory: '/isolated/default' }), getAppConfigSnapshot: vi.fn(), findResolvedModelConfig: vi.fn() }))
    vi.doMock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))
    const module = await import('./agentIpcHandlers')
    module.registerAgentIpcHandlers()
    const read = handlers.get('agent:changes:git')!
    const event = { sender: { once: vi.fn() } }
    const requestId = '718b5ec8-dbb4-4bd2-8dd0-d9073f14185d'
    const input = { projectId: 'project', sourceFolder: '/project', scope: 'workspace' }
    await expect(read(event, input, requestId)).resolves.toEqual({ scope: 'workspace' })
    expect(queryGitChanges).toHaveBeenCalledExactlyOnceWith(input, expect.any(AbortSignal))
    await expect(read(event, { ...input, sourceFolder: '/outside' }, requestId)).rejects.toThrow('does not belong')
    await expect(read(event, { ...input, limit: 21 }, requestId)).rejects.toThrow()
    await expect(read(event, { ...input, force: true }, requestId)).rejects.toThrow()
    getProject.mockResolvedValueOnce({ sourceFolders: [] })
    await expect(read(event, input, requestId)).rejects.toThrow('does not belong')
    expect(queryGitChanges).toHaveBeenCalledTimes(1)
    getProject.mockResolvedValueOnce({ sourceFolders: [] })
    await expect(read(event, { ...input, sourceFolder: '/isolated/default' }, requestId)).resolves.toEqual({ scope: 'workspace' })
    const { GitReadError } = await import('@shared/gitChanges')
    queryGitChanges.mockRejectedValueOnce(new GitReadError('not_repository', 'fatal: not a git repository'))
    await expect(read(event, input, requestId)).resolves.toEqual({ error: 'not_repository' })
    queryGitChanges.mockRejectedValueOnce(new Error('Git executable unavailable'))
    await expect(read(event, input, requestId)).resolves.toEqual({ error: 'read_failed' })
  })

  it('validates recorded-change scope and queries only runs owned by the selected conversation', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const handle = vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) })
    const query = vi.fn(() => ({ runId: 'run', files: [] }))
    const availability = vi.fn(() => [{ runId: 'run', state: 'available', relatedRunIds: ['run'] }])
    const database = { getRun: vi.fn((id: string) => id === 'run' ? { threadId: 'thread' } : undefined),
      fileChanges: { queryRoundFiles: query, roundAvailability: availability } }
    vi.doMock('electron', () => ({ ipcMain: { handle } }))
    vi.doMock('../ipcSecurity', () => ({ handleMainIpc: handle }))
    vi.doMock('./agentStorage', () => ({ AgentStorage: { openNative: vi.fn(() => conversationStorage(database)) } }))
    vi.doMock('./nativeRuntimeCoordinator', () => ({ NativeRuntimeCoordinator: vi.fn(function (storage) { return runtimeForStorage(storage, {}) }) }))
    vi.doMock('../config/appConfig', () => ({ onAppConfigChanged: vi.fn(), getAppConfigSnapshot: vi.fn(), findResolvedModelConfig: vi.fn() }))
    vi.doMock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))
    const module = await import('./agentIpcHandlers')
    module.registerAgentIpcHandlers()
    const read = handlers.get('agent:changes:roundFiles')!
    const event = { sender: { once: vi.fn() } }
    const requestId = '718b5ec8-dbb4-4bd2-8dd0-d9073f14185d'
    const input = { threadId: 'thread', runId: 'run', filePath: '/project/one', limit: 5 }
    expect(await read(event, input, requestId)).toEqual({ runId: 'run', files: [] })
    expect(query).toHaveBeenCalledExactlyOnceWith(input)
    for (const invalid of [
      { ...input, threadId: 'other' }, { ...input, runId: 'missing' },
      { ...input, limit: 101 }, { ...input, after: -1 }, { ...input, version: 'invalid' },
      { ...input, maxChars: 40001 }, { ...input, extra: true }
    ]) await expect(Promise.resolve().then(() => read(event, invalid, requestId))).rejects.toThrow()
    expect(query).toHaveBeenCalledTimes(1)
    const readAvailability = handlers.get('agent:changes:availability')!
    await expect(readAvailability(event, { threadId: 'thread', runIds: ['run'] })).resolves.toEqual([
      { runId: 'run', state: 'available', relatedRunIds: ['run'] }
    ])
    for (const invalid of [
      { threadId: 'thread', runIds: [] }, { threadId: 'thread', runIds: Array(33).fill('run') },
      { threadId: '', runIds: ['run'] }, { threadId: 'thread', runIds: [''] }, { threadId: 'thread', runIds: ['run'], extra: true }
    ]) await expect(readAvailability(event, invalid)).rejects.toThrow()
    expect(availability).toHaveBeenCalledExactlyOnceWith({ threadId: 'thread', runIds: ['run'] })
  })

  it('serializes workspace writes and waits for them before closing the database', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const handle = vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    })
    let releaseFirstProject!: () => void
    const firstProject = new Promise<void>((resolve) => {
      releaseFirstProject = resolve
    })
    const getProject = vi.fn()
      .mockImplementationOnce(async () => firstProject)
      .mockResolvedValue({ id: 'project-2' })
    const setWorkspaceState = vi.fn()
    const close = vi.fn()
    const database = { close, setWorkspaceState }

    vi.doMock('electron', () => ({ ipcMain: { handle } }))
    vi.doMock('../ipcSecurity', () => ({ handleMainIpc: handle }))
    vi.doMock('./agentStorage', () => ({ AgentStorage: { openNative: vi.fn(() => conversationStorage(database)) } }))
    vi.doMock('./nativeRuntimeCoordinator', () => ({ NativeRuntimeCoordinator: vi.fn(function (storage) { return runtimeForStorage(storage, {}) }) }))
    vi.doMock('../config/appConfig', () => ({ onAppConfigChanged: vi.fn(),
      getAppConfigSnapshot: vi.fn(),
      findResolvedModelConfig: vi.fn()
    }))
    vi.doMock('../projectStore', () => ({
      getProject,
      recoverProjectDeletion: vi.fn()
    }))
    vi.doMock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))

    const module = await import('./agentIpcHandlers')
    module.registerAgentIpcHandlers()
    const save = handlers.get('agent:workspace:set')
    if (!save) throw new Error('agent:workspace:set was not registered.')
    const firstState = {
      mode: 'new_thread',
      projectId: 'project-1',
      modelParameterPresetId: null
    }
    const secondState = {
      mode: 'new_thread',
      projectId: 'project-2',
      modelParameterPresetId: null
    }

    const firstWrite = save({}, firstState) as Promise<void>
    const secondWrite = save({}, secondState) as Promise<void>
    await vi.waitFor(() => expect(getProject).toHaveBeenCalledTimes(1))
    const closing = module.closeAgentRuntime()
    expect(close).not.toHaveBeenCalled()

    releaseFirstProject()
    await Promise.all([firstWrite, secondWrite, closing])

    expect(setWorkspaceState).toHaveBeenNthCalledWith(1, firstState)
    expect(setWorkspaceState).toHaveBeenNthCalledWith(2, secondState)
    expect(close).toHaveBeenCalledOnce()
  })

  it('coalesces duplicate submissions and returns the durable thread and run without forwarding twice', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const handle = vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    })
    let release!: () => void
    const barrier = new Promise<void>((resolve) => {
      release = resolve
    })
    const durable = {
      thread: {
        id: 'thread-1',
        title: 'Only once',
        pinned: false,
        accessMode: 'smart_approval',
        status: 'running',
        userTurnCount: 1,
        createdAt: '2026-08-11T00:00:00.000Z',
        updatedAt: '2026-08-11T00:00:00.000Z'
      },
      run: {
        id: 'run-main-owned',
        threadId: 'thread-1',
        operation: 'agent',
        status: 'running',
        createdAt: '2026-08-11T00:00:00.000Z',
        updatedAt: '2026-08-11T00:00:00.000Z'
      },
      userMessage: {
        id: 'run-main-owned:input',
        role: 'user',
        runId: 'run-main-owned',
        content: [{ type: 'text', text: 'Send once' }]
      }
    } as const
    const forwardedEvent = {
      type: 'run_started' as const,
      run: durable.run,
      newUserTurn: false as const
    }
    let publish!: (event: AgentRuntimeEvent) => void
    let committed = false
    const getRunSubmission = vi.fn(() => committed ? durable : undefined)
    const submitRunWithAttachments = vi.fn(async () => {
      await barrier
      committed = true
      publish(forwardedEvent)
      return durable
    })
    const runtime = { getRunSubmission, submitRunWithAttachments }
    const database = { close: vi.fn() }
    const AgentRuntime = vi.fn(function AgentRuntimeMock(storage, sink) {
      publish = sink.push
      return runtimeForStorage(storage, runtime)
    })
    const firstSender = {
      id: 1,
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
      once: vi.fn()
    }
    const selectedModel = {
      id: 'model-1',
      capabilities: { vision: true },
      parameterPresets: [{ id: 'thinking-on', name: 'Thinking on', parameters: { enable_thinking: true } }],
      defaultParameterPresetId: 'thinking-on'
    }
    const getAppConfigSnapshot = vi.fn(async () => ({ defaultModelId: selectedModel.id }))
    const findResolvedModelConfig = vi.fn(() => selectedModel)

    vi.doMock('electron', () => ({ ipcMain: { handle } }))
    vi.doMock('../ipcSecurity', () => ({ handleMainIpc: handle }))
    vi.doMock('./agentStorage', () => ({ AgentStorage: { openNative: vi.fn(() => conversationStorage(database)) } }))
    vi.doMock('./nativeRuntimeCoordinator', () => ({ NativeRuntimeCoordinator: AgentRuntime }))
    vi.doMock('../config/appConfig', () => ({ onAppConfigChanged: vi.fn(),
      getAppConfigSnapshot,
      findResolvedModelConfig
    }))
    vi.doMock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))

    const module = await import('./agentIpcHandlers')
    module.registerAgentIpcHandlers()
    const submit = handlers.get('agent:runs:submit')
    if (!submit) throw new Error('agent:runs:submit was not registered.')
    const input = {
      requestId: '718b5ec8-dbb4-4bd2-8dd0-d9073f14185d',
      newThread: { title: 'Only once', projectId: 'default-workspace' },
      text: 'Send once'
    }

    const first = submit({ sender: firstSender }, input)
    const second = submit({ sender: { ...firstSender, id: 2 } }, input)
    await vi.waitFor(() => expect(submitRunWithAttachments).toHaveBeenCalledOnce())
    release()

    await expect(Promise.all([first, second])).resolves.toEqual([durable, durable])
    await expect(submit({ sender: { ...firstSender, id: 3 } }, input)).resolves.toEqual(durable)
    expect(getAppConfigSnapshot).toHaveBeenCalledOnce()
    expect(submitRunWithAttachments).toHaveBeenCalledOnce()
    expect(submitRunWithAttachments).toHaveBeenCalledWith(expect.objectContaining({
      newThread: expect.objectContaining({
        modelConfigId: 'model-1',
        modelParameterPresetId: 'thinking-on'
      })
    }), undefined)
    await vi.waitFor(() => expect(firstSender.send).toHaveBeenCalledOnce())
    expect(firstSender.send).toHaveBeenCalledWith(
      'agent:event',
      expect.objectContaining({ event: forwardedEvent })
    )
  })

  it('sends the same bounded tool headers live and on replay while keeping the original result in the host', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    let publish!: (event: AgentRuntimeEvent) => void
    vi.doMock('../ipcSecurity', () => ({ handleMainIpc: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler) }))
    vi.doMock('./agentStorage', () => ({ AgentStorage: { openNative: () => conversationStorage({}) } }))
    vi.doMock('./nativeRuntimeCoordinator', () => ({ NativeRuntimeCoordinator: vi.fn(function (storage, sink) {
      publish = sink.push
      return runtimeForStorage(storage, { recoverRun: () => true })
    }) }))
    vi.doMock('../config/appConfig', () => ({ onAppConfigChanged: vi.fn() }))
    const module = await import('./agentIpcHandlers')
    module.registerAgentIpcHandlers()
    const subscriber = () => ({ isDestroyed: () => false, send: vi.fn(), once: vi.fn() })
    const main = subscriber(), panel = subscriber()
    const subscribe = handlers.get('agent:events:subscribe')!
    handlers.get('agent:runs:recover')!({ sender: main }, 'thread')
    subscribe({ sender: panel })
    const data = 'AAAA'.repeat(65536), args = { summary: 'View image', input: data }
    const output = { content: [{ type: 'image', mimeType: 'image/png', data }], _meta: { path: 'hidden' } }
    const common = { threadId: 'thread', runId: 'run', sequence: 1, call: { name: 'mcp__test__view', id: 'view', args } }
    publish({ ...common, type: 'tool_started' })
    publish({ ...common, type: 'tool_approval_requested', approval: { status: 'pending_approval', interruptId: 'approve', actionIndex: 0 } })
    publish({ ...common, type: 'tool_completed', output })
    publish({ ...common, type: 'tool_completed', sequence: 2, call: { name: 'start_subagent', id: 'start', args: {} },
      output: { subagent_id: 'child', result: data } })
    publish({ threadId: 'thread', runId: 'run', type: 'subagent_updated',
      subagent: { id: 'child', name: 'Worker', sequence: 3, status: 'completed', result: data } })
    const { replay } = subscribe({ sender: subscriber() }, { afterRevision: 0 }) as { replay: unknown[] }
    expect(replay).toMatchObject([
      { event: { type: 'tool_started', call: { args: { summary: 'View image' } } } },
      { event: { type: 'tool_approval_requested', approval: { interruptId: 'approve' } } },
      { event: { type: 'tool_completed', call: { id: 'view' }, output: undefined } },
      { event: { type: 'tool_completed', output: { subagent_id: 'child' } } },
      { event: { type: 'subagent_updated', subagent: { id: 'child', detailsDeferred: true, result: undefined } } }
    ])
    for (const { send } of [main, panel]) {
      const events = send.mock.calls.map(([, envelope]) => envelope)
      expect(JSON.stringify(events).length).toBeLessThan(2048)
      expect(events).toEqual(replay)
    }
    expect(output.content[0].data).toBe(data)
    expect(common.call.args.input).toBe(data)
  })

  it('continues forwarding an existing run to a replacement renderer subscriber', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const handle = vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    })
    let releaseFirst!: () => void
    let releaseSecond!: () => void
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
    const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve })
    const run = {
      id: 'replacement-run',
      threadId: 'replacement-thread',
      operation: 'agent' as const,
      status: 'running' as const,
      createdAt: '2026-08-11T00:00:00.000Z',
      updatedAt: '2026-08-11T00:00:00.000Z'
    }
    const firstEvent = {
      type: 'run_started' as const,
      run,
      newUserTurn: false as const
    }
    const secondEvent = {
      type: 'model_delta' as const,
      runId: run.id,
      threadId: run.threadId,
      modelId: 'model-1',
      delta: { type: 'text' as const, text: 'Still running' }
    }
    const previewEvent = {
      type: 'model_tool_calls' as const, runId: run.id, threadId: run.threadId, modelId: 'model-1',
      progress: [{ index: 0, name: 'apply_patch', characterCount: 6, complete: false }]
    }
    let publish!: (event: AgentRuntimeEvent) => void
    const emit = async () => {
      await firstGate
      publish(firstEvent)
      await secondGate
      publish(secondEvent)
      for (let index = 0; index < 100; index++) publish(previewEvent)
    }
    const runtime = {
      recoverRun: vi.fn(() => { void emit(); return { run } }),
      shutdown: vi.fn(async () => ({
        drained: true,
        lingeringRunIds: [],
        lingeringCallIds: []
      }))
    }
    let firstDestroyed = false
    let onFirstDestroyed: (() => void) | undefined
    const firstSender = {
      isDestroyed: vi.fn(() => firstDestroyed),
      send: vi.fn(),
      once: vi.fn((name: string, listener: () => void) => {
        if (name === 'destroyed') onFirstDestroyed = listener
      })
    }
    const secondSender = {
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
      once: vi.fn()
    }

    vi.doMock('electron', () => ({ ipcMain: { handle } }))
    vi.doMock('../ipcSecurity', () => ({ handleMainIpc: handle }))
    vi.doMock('./agentStorage', () => ({
      AgentStorage: { openNative: vi.fn(() => conversationStorage({ close: vi.fn() })) }
    }))
    vi.doMock('./nativeRuntimeCoordinator', () => ({
      NativeRuntimeCoordinator: vi.fn(function AgentRuntimeMock(storage, sink) { publish = sink.push; return runtimeForStorage(storage, runtime) })
    }))
    vi.doMock('../config/appConfig', () => ({ onAppConfigChanged: vi.fn(),
      getAppConfigSnapshot: vi.fn(),
      findResolvedModelConfig: vi.fn()
    }))
    vi.doMock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))

    const module = await import('./agentIpcHandlers')
    module.registerAgentIpcHandlers()
    const recover = handlers.get('agent:runs:recover')
    const subscribe = handlers.get('agent:events:subscribe')
    if (!recover || !subscribe) throw new Error('Agent event handlers were not registered.')

    expect(recover({ sender: firstSender }, 'replacement-thread')).toBe(true)
    releaseFirst()
    await vi.waitFor(() => expect(firstSender.send).toHaveBeenCalledWith(
      'agent:event',
      expect.objectContaining({ event: firstEvent })
    ))

    firstDestroyed = true
    onFirstDestroyed?.()
    const subscription = subscribe({ sender: secondSender }) as {
      replay: Array<{ event: unknown }>
    }
    expect(subscription.replay.map((envelope) => envelope.event)).toEqual([firstEvent])
    subscribe({ sender: secondSender }, { afterRevision: 0 })
    expect(secondSender.once).toHaveBeenCalledOnce()
    releaseSecond()

    await vi.waitFor(() => expect(secondSender.send).toHaveBeenCalledWith(
      'agent:event',
      expect.objectContaining({ event: secondEvent })
    ))
    expect(firstSender.send).not.toHaveBeenCalledWith(
      'agent:event',
      expect.objectContaining({ event: secondEvent })
    )
    const compacted = subscribe({ sender: secondSender }, { afterRevision: 1 }) as {
      replay: Array<{ event: { type: string } }>; replayComplete: boolean
    }
    expect(compacted.replay.filter(({ event }) => event.type === 'model_tool_calls')).toHaveLength(1)
    expect(compacted.replayComplete).toBe(true)
    await module.closeAgentRuntime()
  })

  it('retains interrupted-run replay through nested subagent output and releases it at settlement', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const handle = vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    })
    let releaseParentSettlement!: () => void
    let releaseNestedSettlement!: () => void
    const parentSettlementGate = new Promise<void>((resolve) => {
      releaseParentSettlement = resolve
    })
    const nestedSettlementGate = new Promise<void>((resolve) => {
      releaseNestedSettlement = resolve
    })
    const runningRun = {
      id: 'interrupted-parent-run',
      threadId: 'interrupted-parent-thread',
      operation: 'agent' as const,
      status: 'running' as const,
      createdAt: '2026-08-11T00:00:00.000Z',
      updatedAt: '2026-08-11T00:00:00.000Z'
    }
    const interruptedRun = { ...runningRun, status: 'interrupted' as const }
    const parentActivity = {
      id: 'parent-subagent',
      name: 'parent',
      sequence: 1,
      status: 'running' as const
    }
    const nestedActivity = {
      id: 'nested-subagent',
      name: 'nested',
      sequence: 2,
      status: 'running' as const,
      parentSubagentId: parentActivity.id
    }
    const initialDelta = {
      type: 'model_delta' as const,
      runId: runningRun.id,
      threadId: runningRun.threadId,
      modelId: 'nested-model-1',
      subagentId: nestedActivity.id,
      delta: { type: 'text' as const, text: 'before resume' }
    }
    const resumedDelta = {
      ...initialDelta,
      delta: { type: 'text' as const, text: 'after resume' }
    }
    let publish!: (event: AgentRuntimeEvent) => void
    const emit = async (events: AsyncIterable<AgentRuntimeEvent>) => { for await (const event of events) publish(event) }
    const firstEvents = (async function *() {
      yield { type: 'run_started' as const, run: runningRun, newUserTurn: false as const }
      // The durable call lookup must also cover the case where interruption is
      // projected before queued subagent activity updates reach this publisher.
      yield { type: 'run_interrupted' as const, run: interruptedRun, interrupts: [] }
      yield {
        type: 'subagent_updated' as const,
        runId: runningRun.id,
        threadId: runningRun.threadId,
        subagent: parentActivity
      }
      yield {
        type: 'subagent_updated' as const,
        runId: runningRun.id,
        threadId: runningRun.threadId,
        subagent: nestedActivity
      }
      yield initialDelta
    })()
    const secondEvents = (async function *() {
      yield { type: 'run_started' as const, run: runningRun, newUserTurn: false as const }
      yield resumedDelta
      yield { type: 'run_interrupted' as const, run: interruptedRun, interrupts: [] }
      await parentSettlementGate
      yield {
        type: 'subagent_updated' as const,
        runId: runningRun.id,
        threadId: runningRun.threadId,
        subagent: { ...parentActivity, status: 'completed' as const }
      }
      await nestedSettlementGate
      yield {
        type: 'subagent_updated' as const,
        runId: runningRun.id,
        threadId: runningRun.threadId,
        subagent: { ...nestedActivity, status: 'completed' as const }
      }
    })()
    const recoveryFailedRun = {
      ...runningRun,
      id: 'recovery-failed-run',
      threadId: 'recovery-failed-thread'
    }
    const recoveryFailedEvent = {
      type: 'run_recovery_failed' as const,
      run: recoveryFailedRun,
      error: 'checkpoint unavailable'
    }
    const recoveryFailedEvents = (async function *() {
      yield {
        type: 'run_started' as const,
        run: recoveryFailedRun,
        newUserTurn: false as const
      }
      yield recoveryFailedEvent
    })()
    const runtime = {
      recoverRun: vi.fn()
        .mockImplementationOnce(() => { void emit(firstEvents); return { run: runningRun } })
        .mockImplementationOnce(() => { void emit(secondEvents); return { run: runningRun } })
        .mockImplementationOnce(() => { void emit(recoveryFailedEvents); return { run: recoveryFailedRun } }),
      shutdown: vi.fn(async () => ({
        drained: true,
        lingeringRunIds: [],
        lingeringCallIds: []
      }))
    }
    const activeCalls = {
      [runningRun.id]: [{
        id: parentActivity.id,
        childRunId: 'parent-child-run',
        status: 'running'
      }],
      'parent-child-run': [{
        id: nestedActivity.id,
        childRunId: 'nested-child-run',
        status: 'running'
      }]
    }
    const database = {
      close: vi.fn(),
      listSubagentCallsForParentRun: vi.fn((runId: string) => (
        activeCalls[runId as keyof typeof activeCalls] ?? []
      ))
    }
    const sender = {
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
      once: vi.fn()
    }
    const subscriptionSender = () => ({
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
      once: vi.fn()
    })

    vi.doMock('electron', () => ({ ipcMain: { handle } }))
    vi.doMock('../ipcSecurity', () => ({ handleMainIpc: handle }))
    vi.doMock('./agentStorage', () => ({
      AgentStorage: { openNative: vi.fn(() => conversationStorage(database)) }
    }))
    vi.doMock('./nativeRuntimeCoordinator', () => ({
      NativeRuntimeCoordinator: vi.fn(function AgentRuntimeMock(storage, sink) { publish = sink.push; return runtimeForStorage(storage, runtime) })
    }))
    vi.doMock('../config/appConfig', () => ({ onAppConfigChanged: vi.fn(),
      getAppConfigSnapshot: vi.fn(),
      findResolvedModelConfig: vi.fn()
    }))
    vi.doMock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))

    const module = await import('./agentIpcHandlers')
    module.registerAgentIpcHandlers()
    const recover = handlers.get('agent:runs:recover')
    const subscribe = handlers.get('agent:events:subscribe')
    if (!recover || !subscribe) throw new Error('Agent event handlers were not registered.')

    expect(recover({ sender }, runningRun.threadId)).toBe(true)
    await vi.waitFor(() => expect(sender.send).toHaveBeenCalledWith(
      'agent:event',
      expect.objectContaining({ event: initialDelta, replayActive: true })
    ))
    const interruptedReplay = subscribe({ sender: subscriptionSender() }) as {
      replay: Array<{ event: { type: string }; replayActive: boolean }>
    }
    expect(interruptedReplay.replay[0]?.event.type).toBe('run_started')
    expect(interruptedReplay.replay.at(-1)?.replayActive).toBe(true)

    expect(recover({ sender }, runningRun.threadId)).toBe(true)
    await vi.waitFor(() => expect(sender.send).toHaveBeenCalledWith(
      'agent:event',
      expect.objectContaining({ event: resumedDelta, replayActive: true })
    ))
    const resumedReplay = subscribe({ sender: subscriptionSender() }) as {
      replay: Array<{ event: unknown }>
    }
    expect(resumedReplay.replay.map(({ event }) => event)).toEqual(expect.arrayContaining([
      { ...initialDelta, delta: { ...initialDelta.delta, text: '', hasText: true } },
      { ...resumedDelta, delta: { ...resumedDelta.delta, text: '', hasText: true } }
    ]))
    expect(resumedReplay.replay[0]?.event).toMatchObject({ type: 'run_started' })

    releaseParentSettlement()
    await vi.waitFor(() => expect(sender.send).toHaveBeenCalledWith(
      'agent:event',
      expect.objectContaining({
        event: expect.objectContaining({
          type: 'subagent_updated',
          subagent: expect.objectContaining({ id: parentActivity.id, status: 'completed' })
        }),
        replayActive: true
      })
    ))
    const nestedStillRunning = subscribe({ sender: subscriptionSender() }) as {
      replay: Array<{ event: { type: string } }>
    }
    expect(nestedStillRunning.replay[0]?.event.type).toBe('run_started')

    releaseNestedSettlement()
    await vi.waitFor(() => expect(sender.send).toHaveBeenCalledWith(
      'agent:event',
      expect.objectContaining({
        event: expect.objectContaining({
          type: 'subagent_updated',
          subagent: expect.objectContaining({ id: nestedActivity.id, status: 'completed' })
        }),
        replayActive: false
      })
    ))
    const settledReplay = subscribe({ sender: subscriptionSender() }) as {
      replay: unknown[]
    }
    expect(settledReplay.replay).toEqual([])

    expect(recover({ sender }, recoveryFailedRun.threadId)).toBe(true)
    await vi.waitFor(() => expect(sender.send).toHaveBeenCalledWith(
      'agent:event',
      expect.objectContaining({ event: recoveryFailedEvent, replayActive: false })
    ))
    const recoveryFailedReplay = subscribe({ sender: subscriptionSender() }) as {
      replay: unknown[]
    }
    expect(recoveryFailedReplay.replay).toEqual([])
    await module.closeAgentRuntime()
  })

  it('releases a failed main-process submission so the same request can retry immediately', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const handle = vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    })
    const durable = {
      thread: {
        id: 'retry-thread',
        title: 'Retry',
        pinned: false,
        accessMode: 'smart_approval',
        status: 'running',
        userTurnCount: 1,
        createdAt: '2026-08-11T00:00:00.000Z',
        updatedAt: '2026-08-11T00:00:00.000Z'
      },
      run: {
        id: 'retry-run',
        threadId: 'retry-thread',
        operation: 'agent',
        status: 'running',
        createdAt: '2026-08-11T00:00:00.000Z',
        updatedAt: '2026-08-11T00:00:00.000Z'
      }
    } as const
    const runtime = {
      getRunSubmission: vi.fn(() => undefined),
      submitRunWithAttachments: vi.fn(async () => durable)
    }
    const getAppConfigSnapshot = vi.fn()
      .mockRejectedValueOnce(new Error('configuration unavailable'))
      .mockResolvedValueOnce({ defaultModelId: 'model-1' })
    const findResolvedModelConfig = vi.fn(() => ({ id: 'model-1', capabilities: { vision: true } }))

    vi.doMock('electron', () => ({ ipcMain: { handle } }))
    vi.doMock('../ipcSecurity', () => ({ handleMainIpc: handle }))
    vi.doMock('./agentStorage', () => ({ AgentStorage: { openNative: vi.fn(() => conversationStorage({ close: vi.fn() })) } }))
    vi.doMock('./nativeRuntimeCoordinator', () => ({
      NativeRuntimeCoordinator: vi.fn(function AgentRuntimeMock(storage) {
        return runtimeForStorage(storage, runtime)
      })
    }))
    vi.doMock('../config/appConfig', () => ({ onAppConfigChanged: vi.fn(),
      getAppConfigSnapshot,
      findResolvedModelConfig
    }))
    vi.doMock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))

    const module = await import('./agentIpcHandlers')
    module.registerAgentIpcHandlers()
    const submit = handlers.get('agent:runs:submit')
    if (!submit) throw new Error('agent:runs:submit was not registered.')
    const input = {
      requestId: 'dfbbb9f0-ed7f-428a-8ab4-b168f7eb3c91',
      newThread: { title: 'Retry', projectId: 'default-workspace' },
      text: 'Retry me'
    }

    await expect(submit({ sender: { id: 1 } }, input)).rejects.toThrow('configuration unavailable')
    await expect(submit({ sender: { id: 1 } }, input)).resolves.toEqual(durable)
    expect(getAppConfigSnapshot).toHaveBeenCalledTimes(2)
    expect(runtime.submitRunWithAttachments).toHaveBeenCalledOnce()
  })

  it('starts recovery only after the renderer explicitly accepts the initial snapshot', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const handle = vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    })
    const recoveryEvent = {
      type: 'run_settled' as const,
      runId: 'run-1',
      threadId: 'thread-1',
      operation: 'agent' as const,
      status: 'completed' as const
    }
    let publish!: (event: AgentRuntimeEvent) => void
    const snapshot = { thread: { id: 'thread-1' }, messages: [], activities: [] }
    const recoverRun = vi.fn()
      .mockImplementationOnce(() => { publish(recoveryEvent); return { run: { id: recoveryEvent.runId, threadId: recoveryEvent.threadId } } })
      .mockReturnValue(undefined)
    const getSnapshot = vi.fn().mockResolvedValue(snapshot)
    const loadEarlierMessages = vi.fn().mockResolvedValue(snapshot)
    const shutdown = vi.fn(async (_options: { timeoutMs: number }) => ({
      drained: true,
      lingeringRunIds: [],
      lingeringCallIds: []
    }))
    const runtime = { recoverRun, getSnapshot, loadEarlierMessages, shutdown }
    const close = vi.fn()
    const database = { close }
    const open = vi.fn(() => database)
    const AgentRuntime = vi.fn(function AgentRuntimeMock(storage, sink) {
      publish = sink.push
      return runtimeForStorage(storage, runtime)
    })

    vi.doMock('electron', () => ({ ipcMain: { handle } }))
    vi.doMock('../ipcSecurity', () => ({ handleMainIpc: handle }))
    vi.doMock('./agentStorage', () => ({ AgentStorage: { openNative: () => conversationStorage(open()) } }))
    vi.doMock('./nativeRuntimeCoordinator', () => ({ NativeRuntimeCoordinator: AgentRuntime }))
    vi.doMock('../config/appConfig', () => ({ onAppConfigChanged: vi.fn(),
      getAppConfigSnapshot: vi.fn(),
      findResolvedModelConfig: vi.fn()
    }))
    vi.doMock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))

    const module = await import('./agentIpcHandlers')
    module.registerAgentIpcHandlers()
    const getThread = handlers.get('agent:threads:get')
    if (!getThread) throw new Error('agent:threads:get was not registered.')
    const recover = handlers.get('agent:runs:recover')
    if (!recover) throw new Error('agent:runs:recover was not registered.')
    const loadEarlier = handlers.get('agent:messages:loadEarlier')
    if (!loadEarlier) throw new Error('agent:messages:loadEarlier was not registered.')
    const sender = {
      id: 1,
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
      once: vi.fn()
    }

    await expect(getThread({ sender }, 'thread-1')).resolves.toEqual(snapshot)
    await expect(getThread({ sender }, 'thread-1')).resolves.toEqual(snapshot)
    await expect(loadEarlier({}, {
      threadId: 'thread-1',
      beforeIndex: 10
    })).resolves.toEqual(snapshot)

    expect(recoverRun).not.toHaveBeenCalled()
    expect(sender.send).not.toHaveBeenCalled()
    expect(loadEarlierMessages).toHaveBeenCalledWith({
      threadId: 'thread-1',
      beforeIndex: 10
    })

    expect(recover({ sender }, 'thread-1')).toBe(true)
    await vi.waitFor(() => expect(sender.send).toHaveBeenCalledOnce())
    expect(recover({ sender }, 'thread-1')).toBe(false)

    expect(recoverRun).toHaveBeenNthCalledWith(1, 'thread-1')
    expect(recoverRun).toHaveBeenNthCalledWith(2, 'thread-1')
    expect(getSnapshot).toHaveBeenCalledTimes(2)
    expect(sender.send).toHaveBeenCalledWith(
      'agent:event',
      expect.objectContaining({ event: recoveryEvent })
    )

    await module.closeAgentRuntime()
    expect(shutdown).toHaveBeenCalledOnce()
    const remaining = shutdown.mock.calls[0]?.[0]?.timeoutMs
    expect(remaining).toBeGreaterThan(0)
    expect(remaining).toBeLessThanOrEqual(5_000)
    expect(close).toHaveBeenCalledOnce()
  })

  it('saves the complete captured model request selected by the user', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const handle = vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    })
    const writeFile = vi.fn(async () => {})
    const showModalSaveDialog = vi.fn(async () => ({
      canceled: false,
      filePath: '/tmp/complete-model-request.json'
    }))

    vi.doMock('electron', () => ({ ipcMain: { handle } }))
    vi.doMock('node:fs/promises', async (importOriginal) => ({
      ...await importOriginal<typeof import('node:fs/promises')>(),
      writeFile
    }))
    vi.doMock('../ipcSecurity', () => ({ handleMainIpc: handle }))
    vi.doMock('../modalDialog', () => ({
      dialogParentFromEvent: vi.fn(() => undefined),
      showModalSaveDialog
    }))
    vi.doMock('./agentStorage', () => ({ AgentStorage: { openNative: vi.fn() } }))
    vi.doMock('./nativeRuntimeCoordinator', () => ({ NativeRuntimeCoordinator: vi.fn(function (storage) { return runtimeForStorage(storage, {}) }) }))
    vi.doMock('../config/appConfig', () => ({ onAppConfigChanged: vi.fn(),
      getAppConfigSnapshot: vi.fn(),
      findResolvedModelConfig: vi.fn()
    }))
    vi.doMock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))

    const module = await import('./agentIpcHandlers')
    module.registerAgentIpcHandlers()
    const save = handlers.get('agent:context:saveModelRequest')
    if (!save) throw new Error('agent:context:saveModelRequest was not registered.')
    const content = '{"authorization":"Bearer complete-api-key"}'

    await expect(save({ sender: { id: 1 } }, content))
      .resolves.toBe('/tmp/complete-model-request.json')
    expect(writeFile).toHaveBeenCalledWith(
      '/tmp/complete-model-request.json',
      `${content}\n`,
      'utf8'
    )
  })
})
