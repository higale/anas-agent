import { createProviderRequestCaptureFetch } from './providerRequestCapture'
import { encodeConversationMessage, decodeConversationMessage } from '../../runtime/conversationStorage'
import { presentConversationMessage, toolInputChange, toolRequestOutput } from './conversationPresentation'
import { describe, expect, it, vi } from 'vitest'
import type { ResolvedModelConfig } from '@shared/types'
import type { CodeReviewSnapshot } from '@shared/codeReview'
import type { ConversationMessage } from '../../runtime/conversationMessage'
import { modelContextKey } from '@shared/modelConfig'
import { codeReviewToolDeclaration } from '../../runtime/codeReviewReport'
import { ModelContextOverflowError, ModelRequestChangedError, ModelSelectionError } from '../../runtime/errors'
import { prepareConversationModelCall, type PreparedConversationContext } from './conversationRequest'
import { conversationContextTokens, conversationRequestKey, countConversationTokens, projectConversationSkills } from './conversationContext'
import { codeReviewPrompt } from './codeReview'

vi.mock('../config/apiKeys', () => ({ resolveModelApiKey: (model: ResolvedModelConfig) => model.apiKey }))
vi.mock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))
vi.mock('../projectStore', () => ({ getProject: vi.fn() }))
vi.mock('../gitChanges', () => ({ queryGitChanges: vi.fn() }))

const model: ResolvedModelConfig = {
  id: 'fixture', displayName: '', providerId: 'provider', providerName: 'Fixture', protocol: 'openai_chat_completions',
  baseUrl: 'https://fixture.invalid/v1', model: 'fixture', apiKey: 'fixture-key', parameters: {}, parameterPresetMode: 'none',
  capabilities: { vision: true, toolUse: true }, stream: false, maxContextTokens: 128000, maxOutputTokens: 16000,
  contextCompressionThreshold: 0.8, contextCompressionEnabled: true
}
const context = (): PreparedConversationContext => ({ messages: [{ id: 'user', kind: 'user', content: 'hello' }],
  systemMessage: { kind: 'system', content: 'Instructions' }, tools: [], requiresTools: false })
const response = (calls: unknown[] = []) => Response.json({ id: 'response', object: 'chat.completion', model: 'fixture', created: 1,
  choices: [{ index: 0, finish_reason: calls.length ? 'tool_calls' : 'stop', message: { role: 'assistant', content: 'Answer', tool_calls: calls } }],
  usage: { prompt_tokens: 9000, completion_tokens: 2, total_tokens: 9002 } })
const options = () => ({ runId: 'run', signal: new AbortController().signal, resolveModel: async () => model,
  now: () => '2026-10-27T00:00:00.000Z', providerFetch: vi.fn(async () => response()) })
const review: CodeReviewSnapshot = { id: 'a'.repeat(64), projectId: 'project', capturedAt: '2026-10-27T00:00:00.000Z',
  request: { kind: 'recorded', threadId: 'thread', runId: 'source', version: 'b'.repeat(64), target: 'recorded' },
  description: 'Fixture change', limitations: [], files: [{ id: 'file', path: 'a.ts', patch: '-old\n+new', before: [{ start: 1, end: 1 }], after: [{ start: 1, end: 1 }] }] }

describe('native prepared conversation request', () => {
  it('sends the expanded Skill context and binds reported usage to the exact request', async () => {
    const source = context(), requests: Record<string, unknown>[] = []
    source.messages = [{ id: 'skill', kind: 'user', content: '/review\n\n<skill>\nReview carefully.\n</skill>', context: { displayText: '/review' } }]
    const before = structuredClone(source)
    const call = await prepareConversationModelCall(model, source, { ...options(), providerFetch: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)))
      return response()
    } })
    const result = await call.invoke()
    expect(requests[0].messages).toEqual([
      { role: 'system', content: 'Instructions' }, { role: 'user', content: '/review' }, { role: 'user', content: '<skill>\nReview carefully.\n</skill>' }
    ])
    expect(result.message.context).toEqual({ runId: 'run', createdAt: '2026-10-27T00:00:00.000Z', modelContextKey: modelContextKey(model),
      requestKey: call.requestKey, toolRequest: { protocol: model.protocol, ids: [] } })
    expect(conversationContextTokens({ ...source, messages: [...source.messages, result.message], protocol: model.protocol, modelContextKey: modelContextKey(model) }))
      .toBe(9000 + countConversationTokens([result.message], [], { protocol: model.protocol }))
    expect(conversationRequestKey({ ...source, messages: projectConversationSkills(source.messages), protocol: model.protocol })).toBe(call.requestKey)
    expect(source).toEqual(before)
  })

  it('does not send a request after model settings change during preparation or before dispatch', async () => {
    const current = options(), changed = { ...model, model: 'changed' }
    await expect(prepareConversationModelCall(model, context(), { ...current, resolveModel: async () => changed })).rejects.toBeInstanceOf(ModelRequestChangedError)
    let selected = model
    const call = await prepareConversationModelCall(model, context(), { ...current, resolveModel: async () => selected })
    selected = changed
    await expect(call.invoke()).rejects.toBeInstanceOf(ModelRequestChangedError)
    expect(current.providerFetch).not.toHaveBeenCalled()
  })

  it('retains an already returned response when model selection changes during transport', async () => {
    let selected = model
    const call = await prepareConversationModelCall(model, context(), { ...options(), resolveModel: async () => selected,
      providerFetch: async () => { selected = { ...model, model: 'next' }; return response() } })
    const result = await call.invoke()
    expect(result.text).toBe('Answer')
    expect(result.message.context?.modelContextKey).toBe(modelContextKey(model))
  })

  it.each(['default', 'configured', 'empty'] as const)('preserves Anthropic %s cache behavior', async mode => {
    const parameters = mode === 'configured' ? { cache_control: { type: 'ephemeral', ttl: '1h' } } : {}
    const selected = { ...model, protocol: 'anthropic_messages' as const, parameters }
    const source = context(), requests: Record<string, unknown>[] = []
    if (mode === 'empty') { source.messages = []; source.systemMessage = { kind: 'system', content: '' } }
    const before = structuredClone(source)
    const call = await prepareConversationModelCall(selected, source, { ...options(), resolveModel: async () => selected, providerFetch: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)))
      return Response.json({ id: 'response', type: 'message', role: 'assistant', model: 'fixture', content: [{ type: 'text', text: 'Answer' }], stop_reason: 'end_turn' })
    } })
    await call.invoke()
    if (mode === 'empty') expect(requests[0].cache_control).toBeUndefined()
    else {
      expect(requests[0].cache_control).toEqual({ type: 'ephemeral', ttl: mode === 'configured' ? '1h' : '5m' })
      expect(requests[0].system).toEqual([{ type: 'text', text: 'Instructions', cache_control: { type: 'ephemeral' } }])
    }
    expect(source).toEqual(before)
  })

  it('reinstates the fixed review scope once and requires an investigation or report tool', async () => {
    const source = { ...context(), review }, requests: Record<string, unknown>[] = []
    const declaration = codeReviewToolDeclaration(review.id)
    source.tools = [declaration]
    source.messages = [{ kind: 'user', content: codeReviewPrompt(review) }]
    const call = await prepareConversationModelCall(model, source, { ...options(), providerFetch: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)))
      return response([{ type: 'function', id: 'call', function: { name: declaration.function.name, arguments: '{}' } }])
    } })
    expect((await call.invoke()).message.calls?.[0].name).toBe(declaration.function.name)
    expect(requests[0].tool_choice).toBe('required')
    expect(requests[0].tools).toHaveLength(1)
    expect(requests[0].messages).toHaveLength(2)
    const incomplete = await prepareConversationModelCall(model, { ...context(), review }, options())
    await expect(incomplete.invoke()).rejects.toThrow('required structured report')
  })

  it('stops unsupported tools, images and excessive context before transport', async () => {
    const current = options()
    const noTools = { ...model, capabilities: { ...model.capabilities, toolUse: false } }
    await expect(prepareConversationModelCall(noTools, { ...context(), requiresTools: true }, { ...current, resolveModel: async () => noTools })).rejects.toBeInstanceOf(ModelSelectionError)
    const noImages = { ...model, capabilities: { ...model.capabilities, vision: false } }
    await expect(prepareConversationModelCall(noImages, { ...context(), messages: [{ kind: 'user', content: [{ type: 'image_url', image_url: { url: 'https://fixture.invalid/image.png' } }] }] },
      { ...current, resolveModel: async () => noImages })).rejects.toBeInstanceOf(ModelSelectionError)
    const small = { ...model, maxContextTokens: 100, maxOutputTokens: 10 }
    await expect(prepareConversationModelCall(small, { ...context(), messages: [{ kind: 'user', content: 'Required history '.repeat(200) }] },
      { ...current, resolveModel: async () => small })).rejects.toBeInstanceOf(ModelContextOverflowError)
    await expect(prepareConversationModelCall(small, { ...context(), review }, { ...current, resolveModel: async () => small })).rejects.toThrow('captured review is too large')
    expect(current.providerFetch).not.toHaveBeenCalled()
  })

  it('does not calibrate against usage whose original image input is now consumed', () => {
    const messages: ConversationMessage[] = [
      { kind: 'assistant', content: '', calls: [{ id: 'image', name: 'view_image', args: {} }] },
      { kind: 'tool', resultFor: 'image', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } }] }
    ]
    const key = conversationRequestKey({ messages, tools: [], protocol: model.protocol })
    messages.push({ kind: 'assistant', content: 'Saw it', usage: { input_tokens: 50000, output_tokens: 1, total_tokens: 50001 }, context: { requestKey: key } })
    expect(conversationContextTokens({ messages, tools: [], protocol: model.protocol })).toBeLessThan(1000)
    expect(messages[1].content).toEqual([{ type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } }])
  })
})


describe('image limits in prepared protocol requests', () => {
  it.each([{ maxCount: 0 }, { maxBytes: 0 }])('estimates blocked attachments without allowing transport %j', async imageLimits => {
    const selected = { ...model, imageLimits }, source = context(), current = options()
    source.messages = [{ kind: 'user', content: [{ type: 'image', mimeType: 'image/png', data: 'SU1BR0U=' }] }]
    expect(conversationContextTokens({ ...source, protocol: model.protocol, imageLimits })).toBe(
      conversationContextTokens({ ...source, protocol: model.protocol }))
    await expect(prepareConversationModelCall(selected, source, { ...current, resolveModel: async () => selected }))
      .rejects.toBeInstanceOf(ModelSelectionError)
    expect(current.providerFetch).not.toHaveBeenCalled()
  })

  it.each((['openai_chat_completions', 'openai_responses', 'anthropic_messages'] as const).flatMap(protocol => [false, true].map(stream => ({ protocol, stream }))))(
    'projects actual $protocol stream=$stream requests consistently with budgets and identity', async ({ protocol, stream }) => {
      const selected = { ...model, protocol, stream, imageLimits: { maxCount: 1 } }
      const image = { type: 'image', mimeType: 'image/png', data: 'SU1BR0U=' }
      const source = context()
      source.messages = [{ kind: 'user', content: [{ type: 'text', text: 'Capture' }, image] },
        { kind: 'assistant', content: '', calls: [{ id: 'call', name: 'capture', args: {} }] },
        { kind: 'tool', name: 'capture', resultFor: 'call', resultStatus: 'success', content: [{ type: 'text', text: 'Tool succeeded' }, image] }]
      const before = structuredClone(source)
      let body: unknown
      const prepared = await prepareConversationModelCall(selected, source, { ...options(), resolveModel: async () => selected,
        providerFetch: createProviderRequestCaptureFetch(request => { body = request.body }) })
      await expect(prepared.invoke()).rejects.toThrow()
      expect(body).toBeDefined()
      expect(JSON.stringify(body)).not.toContain(image.data)
      expect(JSON.stringify(body)).toContain('entire batch of 2')
      expect(JSON.stringify(body)).toContain('Tool succeeded')
      expect(source).toEqual(before)
      expect(prepared.requestKey).toBe(conversationRequestKey({ ...prepared, protocol }))
      expect(conversationContextTokens({ ...source, protocol, imageLimits: selected.imageLimits })).toBe(
        countConversationTokens([prepared.systemMessage, ...prepared.messages], prepared.tools, { protocol }))
    })

  it('persists omission reasons as response context for UI without overwriting tool results', async () => {
    const selected = { ...model, imageLimits: { maxCount: 1 } }
    const source = context()
    source.messages = [{ kind: 'user', content: [{ type: 'image', data: 'SU1BR0U=', mimeType: 'image/png' }] },
      { kind: 'assistant', content: '', calls: [{ id: 'call', name: 'capture', args: {} }] },
      { kind: 'tool', id: 'capture-result', resultFor: 'call', content: [{ type: 'image', data: 'SU1BR0U=', mimeType: 'image/png' }] }]
    let sent: unknown
    const prepared = await prepareConversationModelCall(selected, source, { ...options(), resolveModel: async () => selected,
      providerFetch: async (_url, init) => {
        sent = JSON.parse(String(init?.body)).messages.at(-1).content
        return response()
      } })
    const result = await prepared.invoke()
    const restored = decodeConversationMessage(encodeConversationMessage(result.message))
    expect(presentConversationMessage(restored, 'response').imageLimitWarnings).toEqual([
      expect.stringContaining('Attachment'), expect.stringContaining('Tool')])
    expect(toolRequestOutput(source.messages[2], source.messages[1], { protocol: restored.context!.toolRequest!.protocol,
      change: toolInputChange(restored.context, source.messages[2].id) })).toEqual(sent)
    expect(JSON.stringify(sent)).not.toContain('SU1BR0U=')
    expect(source.messages[0].content).toEqual(source.messages[2].content)
  })

  it('does not repeat omission warnings from an earlier assistant response', async () => {
    const selected = { ...model, imageLimits: { maxCount: 0 } }
    const source = context()
    source.messages = [{ kind: 'assistant', content: 'Earlier answer', context: { imageLimitWarnings: ['Earlier omitted image'] } },
      { kind: 'user', content: 'Continue' }]
    const prepared = await prepareConversationModelCall(selected, source, { ...options(), resolveModel: async () => selected })
    expect((await prepared.invoke()).message.context?.imageLimitWarnings).toBeUndefined()
  })
})
