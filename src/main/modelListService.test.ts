import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getModelProviderConfig: vi.fn(),
  cacheDir: '',
  resolveModelApiKey: vi.fn()
}))

vi.mock('./config/appConfig', () => ({ getModelProviderConfig: mocks.getModelProviderConfig }))
vi.mock('./config/apiKeys', () => ({ resolveModelApiKey: mocks.resolveModelApiKey }))
vi.mock('./config/dataDir', () => ({ getCacheDir: () => mocks.cacheDir }))
vi.mock('./runtimeLogger', () => ({ runtimeLog: vi.fn() }))
vi.mock('./modelListCache', { spy: true })

import { readModelListCache, writeModelListCache } from './modelListCache'
import { fetchAvailableModels, getCachedAvailableModels } from './modelListService'

describe('model list configuration', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mocks.getModelProviderConfig.mockReset()
    mocks.resolveModelApiKey.mockReset()
    mocks.cacheDir = await mkdtemp(join(tmpdir(), 'anas-model-list-'))
  })
  afterEach(async () => {
    vi.unstubAllGlobals()
    await rm(mocks.cacheDir, { recursive: true, force: true })
  })

  const arkUrl = 'https://ark.cn-beijing.volcengineapi.com/?Action=ListArkAgentPlanModel&Version=2024-01-01'
  const credentials = { volcengineAccessKeyId: 'catalog-id', volcengineSecretAccessKey: 'catalog-secret' }
  const arkRequest = { protocol: 'openai_responses', baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3' } as const

  it.each([
    ['openai_responses', '/v3'], ['openai_chat_completions', '/v3/'], ['anthropic_messages', '']
  ] as const)('uses only the signed personal Agent Plan catalog for %s, even with a custom URL', async (protocol, suffix) => {
    const fetch = vi.fn(async () => Response.json({ ResponseMetadata: {}, Result: { Datas: [
      { ModelID: 'ark-code-latest' }, { ModelID: 'ARK-CODE-LATEST' }, { ModelID: 'other', ModelCapability: { OutputModalities: ['video'] } }
    ] } }))
    vi.stubGlobal('fetch', fetch)
    mocks.getModelProviderConfig.mockResolvedValue({
      id: 'ark', modelListUrl: 'https://other.example/models', usage: { ...credentials, enabled: false }
    })
    const request = { providerId: 'ark', protocol, baseUrl: 'https://ark.cn-beijing.volces.com/api/plan' + suffix, apiKey: 'inference-key' }
    const expected = { models: ['ark-code-latest', 'other'] }
    expect(await fetchAvailableModels(request)).toEqual(expected)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith(arkUrl, expect.objectContaining({
      method: 'POST', redirect: 'error', body: '{"Edition":"personal"}',
      headers: expect.objectContaining({ Authorization: expect.stringMatching(/^HMAC-SHA256 Credential=catalog-id\//) })
    }))
    expect(JSON.stringify(fetch.mock.calls)).not.toMatch(/inference-key|catalog-secret/)
    expect(mocks.resolveModelApiKey).not.toHaveBeenCalled()
    expect(await getCachedAvailableModels({ ...request, modelListUrl: '/invalid' })).toEqual(expected)
    for (const change of [{ volcengineAccessKeyId: 'next' }, { volcengineSecretAccessKey: 'next' }]) {
      expect(await getCachedAvailableModels({ ...request, volcengineCredentials: { ...credentials, ...change } })).toBeNull()
    }
  })

  it('does not fall back to a saved key, a custom URL or an inference key when the draft key is cleared', async () => {
    mocks.getModelProviderConfig.mockResolvedValue({ id: 'ark', usage: credentials })
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const request = { ...arkRequest, providerId: 'ark', modelListUrl: 'https://other.example',
      volcengineCredentials: { ...credentials, volcengineSecretAccessKey: ' ' } }
    expect(await getCachedAvailableModels(request)).toBeNull()
    expect(readModelListCache).not.toHaveBeenCalled()
    await expect(fetchAvailableModels(request)).rejects.toThrow('volcengine_config')
    expect(fetch).not.toHaveBeenCalled()
    expect(mocks.resolveModelApiKey).not.toHaveBeenCalled()
  })

  it('keeps ordinary model discovery on its configured URL after leaving Agent Plan', async () => {
    mocks.resolveModelApiKey.mockReturnValue('inference-key')
    const fetch = vi.fn(async () => Response.json({ data: [{ id: 'chat' }] }))
    vi.stubGlobal('fetch', fetch)
    for (const baseUrl of ['https://ark.cn-beijing.volces.com/api/coding/v3', 'https://ark.cn-beijing.volces.com/api/v3',
      'https://ark.cn-beijing.volces.com.example/api/plan/v3', 'https://ark.cn-beijing.volces.com:8443/api/plan/v3']) {
      await fetchAvailableModels({ ...arkRequest, baseUrl, volcengineCredentials: credentials, modelListUrl: 'https://custom.example/models' })
      expect(fetch).toHaveBeenLastCalledWith('https://custom.example/models', expect.objectContaining({
        headers: { Authorization: 'Bearer inference-key' }
      }))
    }
    expect(JSON.stringify(fetch.mock.calls)).not.toContain('catalog-id')
  })

  it('rejects denied, malformed and empty signed catalogs without writing a cache', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response('', { status: 403 }))
      .mockResolvedValueOnce(Response.json({ ResponseMetadata: {}, Result: { Datas: [{ id: 'unknown' }] } }))
      .mockResolvedValueOnce(Response.json({ ResponseMetadata: {}, Result: { Datas: [] } }))
    vi.stubGlobal('fetch', fetch)
    const request = { ...arkRequest, volcengineCredentials: credentials }
    for (const error of ['volcengine_auth', 'response', 'No models were returned']) {
      await expect(fetchAvailableModels(request)).rejects.toThrow(error)
    }
    expect(writeModelListCache).not.toHaveBeenCalled()
  })

  it('uses active model names from the Cohere chat catalog without changing other catalogs', async () => {
    const fetch = vi.fn(async () => Response.json({ models: [
      { name: 'command-a', id: 'not-the-model-id' }, { name: 'retired', is_deprecated: true }, { name: 42 }
    ] }))
    vi.stubGlobal('fetch', fetch)
    const request = { protocol: 'openai_chat_completions' as const, baseUrl: 'https://api.cohere.com/compatibility/v1' }
    expect(await fetchAvailableModels(request)).toEqual({ models: ['command-a'] })
    expect(fetch).toHaveBeenCalledWith('https://api.cohere.com/v1/models?endpoint=chat&page_size=1000', expect.anything())
    expect(await getCachedAvailableModels(request)).toEqual({ models: ['command-a'] })
    expect(await fetchAvailableModels({ ...request, modelListUrl: 'https://example.org/v1/models' }))
      .toEqual({ models: ['not-the-model-id'] })
  })

  it('uses the same catalog for cache reads and refreshes after clearing a saved custom URL', async () => {
    const apiKey = 'fixture'
    mocks.getModelProviderConfig.mockResolvedValue({ id: 'provider', modelListUrl: 'https://old.example/catalog' })
    mocks.resolveModelApiKey.mockReturnValue(apiKey)
    const fetch = vi.fn(async () => Response.json({ data: [{ id: 'example-model' }] }))
    vi.stubGlobal('fetch', fetch)
    const request = { providerId: 'provider', protocol: 'anthropic_messages' as const, baseUrl: 'https://dashscope.aliyuncs.com/apps/anthropic' }
    await fetchAvailableModels(request)
    expect(fetch).toHaveBeenLastCalledWith('https://old.example/catalog', expect.anything())
    const automatic = { ...request, modelListUrl: '' }
    expect(await getCachedAvailableModels(automatic)).toBeNull()
    await fetchAvailableModels(automatic)
    expect(fetch).toHaveBeenLastCalledWith('https://dashscope.aliyuncs.com/compatible-mode/v1/models', expect.anything())
    expect(await getCachedAvailableModels(automatic)).toEqual({ models: ['example-model'] })
    const next = { ...automatic, protocol: 'openai_responses' as const, baseUrl: 'https://api.x.ai/v1' }
    expect(await getCachedAvailableModels(next)).toBeNull()
    await fetchAvailableModels(next)
    expect(fetch).toHaveBeenLastCalledWith('https://api.x.ai/v1/language-models', expect.anything())
  })

  it('keeps requests and caches on the selected Qianwen Beijing host when sharing a template', async () => {
    const fetch = vi.fn(async () => Response.json({ data: [{ id: 'example-model' }] }))
    vi.stubGlobal('fetch', fetch)
    for (const host of ['maas.qianwenaiapi.com', 'cn-beijing.maas.qianwenaiapi.com']) {
      const request = { protocol: 'anthropic_messages' as const, baseUrl: `https://${host}/apps/anthropic` }
      expect(await getCachedAvailableModels(request)).toBeNull()
      await fetchAvailableModels(request)
      expect(fetch).toHaveBeenLastCalledWith(`https://${host}/compatible-mode/v1/models`, expect.anything())
      expect(await getCachedAvailableModels(request)).toEqual({ models: ['example-model'] })
    }
  })

  it('does not request models or read cached results when resolving a variable fails', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    mocks.resolveModelApiKey.mockImplementationOnce(() => { throw new Error('API key environment variable MISSING is missing or empty.') })
    await expect(fetchAvailableModels({ protocol: 'openai_chat_completions', baseUrl: 'https://example.com/v1', apiKey: '${MISSING}' }))
      .rejects.toThrow('MISSING is missing or empty')
    expect(fetch).not.toHaveBeenCalled()
    expect(readModelListCache).not.toHaveBeenCalled()
  })

  it('rejects an unknown provider before selecting credentials or a fallback protocol', async () => {
    await expect(getCachedAvailableModels({
      protocol: 'unknown' as never,
      baseUrl: 'https://example.com/v1',
    })).rejects.toThrow('modelList.protocol')
    expect(mocks.resolveModelApiKey).not.toHaveBeenCalled()
    expect(readModelListCache).not.toHaveBeenCalled()
  })

  it('retains the latest refresh in the disk cache when an earlier response arrives last', async () => {
    const request = { protocol: 'openai_responses' as const, baseUrl: 'https://example.test' }
    const fetch = vi.fn()
    let finishOld!: (response: Response) => void
    fetch.mockReturnValueOnce(new Promise<Response>(resolve => { finishOld = resolve }))
      .mockResolvedValueOnce(Response.json([{ id: 'new' }]))
    vi.stubGlobal('fetch', fetch)
    const old = fetchAvailableModels(request)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    await expect(fetchAvailableModels(request)).resolves.toEqual({ models: ['new'] })
    finishOld(Response.json([{ id: ' old ' }, { id: 'OLD' }]))
    await expect(old).resolves.toEqual({ models: ['old'] })
    await expect(getCachedAvailableModels(request)).resolves.toEqual({ models: ['new'] })
  })

  it('orders overlapping writes for one cache without delaying another endpoint', async () => {
    const request = { protocol: 'openai_responses' as const, baseUrl: 'https://first.test' }
    const other = { ...request, baseUrl: 'https://other.test' }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json([{ id: 'old' }]))
      .mockResolvedValueOnce(Response.json([{ id: 'new' }]))
      .mockResolvedValueOnce(Response.json([{ id: 'independent' }])))
    const actualCache = await vi.importActual<typeof import('./modelListCache')>('./modelListCache')
    let release!: () => void
    const writing = new Promise<void>(resolve => { release = resolve })
    vi.mocked(writeModelListCache).mockImplementationOnce(async (...args) => {
      await writing
      await actualCache.writeModelListCache(...args)
    })
    const old = fetchAvailableModels(request)
    await vi.waitFor(() => expect(writeModelListCache).toHaveBeenCalledOnce())
    const latest = fetchAvailableModels(request)
    try {
      await fetchAvailableModels(other)
      await expect(getCachedAvailableModels(other)).resolves.toEqual({ models: ['independent'] })
    } finally { release() }
    await Promise.all([old, latest])
    await expect(getCachedAvailableModels(request)).resolves.toEqual({ models: ['new'] })
  })

  it('preserves invocation order even if earlier provider settings resolve after the newer write', async () => {
    const request = { protocol: 'openai_responses' as const, baseUrl: 'https://example.test', providerId: 'example' }
    let finishSettings!: () => void
    mocks.getModelProviderConfig.mockReturnValueOnce(new Promise<void>(resolve => { finishSettings = resolve }))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json([{ id: 'new' }]))
      .mockResolvedValueOnce(Response.json([{ id: 'old' }])))
    const old = fetchAvailableModels(request)
    await fetchAvailableModels(request)
    finishSettings()
    await old
    await expect(getCachedAvailableModels(request)).resolves.toEqual({ models: ['new'] })
  })

  it('uses an explicit model list URL instead of inferring from the Base URL', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: [{ id: 'example-model' }] })
    })
    vi.stubGlobal('fetch', fetchMock)
    mocks.resolveModelApiKey.mockReturnValue(undefined)

    await expect(fetchAvailableModels({
      protocol: 'openai_chat_completions',
      baseUrl: 'https://api.example.com/v1',
      modelListUrl: ' https://catalog.example.com/models ',
    })).resolves.toEqual({ models: ['example-model'] })

    expect(fetchMock).toHaveBeenCalledWith(
      'https://catalog.example.com/models',
      expect.objectContaining({ headers: {} })
    )
  })

  it.each(['anthropic_messages', 'openai_chat_completions', 'openai_responses'] as const)(
    'uses Anthropic headers for the official endpoint with %s', async (protocol) => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        text: async () => JSON.stringify({ data: [{ id: 'claude-example' }] })
      })
      vi.stubGlobal('fetch', fetchMock)
      mocks.resolveModelApiKey.mockReturnValue('anthropic-secret')

      await fetchAvailableModels({
        protocol,
        baseUrl: 'https://api.anthropic.com',
      })

      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.anthropic.com/v1/models',
        expect.objectContaining({
          headers: {
            'x-api-key': 'anthropic-secret',
            'anthropic-version': '2023-06-01'
          }
        })
      )
  })

  it('keeps Bearer authentication for a third-party Anthropic-compatible provider', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: [{ id: 'third-party-model' }] })
    })
    vi.stubGlobal('fetch', fetchMock)
    mocks.resolveModelApiKey.mockReturnValue('third-party-secret')

    await fetchAvailableModels({
      protocol: 'anthropic_messages',
      baseUrl: 'https://api.third-party.example/anthropic',
      modelListUrl: 'https://api.third-party.example/v1/models',
    })

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.third-party.example/v1/models',
      expect.objectContaining({ headers: { Authorization: 'Bearer third-party-secret' } })
    )
  })

  it.each([
    ['https://api.third-party.example/v1', 'https://api.anthropic.com/v1/models', true],
    ['https://api.anthropic.com', 'https://catalog.example.com/models', false],
    ['https://api.anthropic.com', 'https://api.anthropic.com.example/v1/models', false],
    ['https://api.anthropic.com', 'https://example.com/api.anthropic.com/models', false],
    ['https://api.anthropic.com', '{origin}/v1/models', true]
  ] as const)('chooses headers from the resolved URL: %s → %s', async (baseUrl, modelListUrl, anthropic) => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: [{ id: 'example-model' }] })
    })
    vi.stubGlobal('fetch', fetchMock)
    mocks.resolveModelApiKey.mockReturnValue('test-secret')

    await fetchAvailableModels({ protocol: 'anthropic_messages', baseUrl, modelListUrl })

    const endpoint = modelListUrl.replace('{origin}', new URL(baseUrl).origin)
    expect(fetchMock).toHaveBeenCalledWith(endpoint, expect.objectContaining({
      headers: anthropic
        ? { 'x-api-key': 'test-secret', 'anthropic-version': '2023-06-01' }
        : { Authorization: 'Bearer test-secret' }
    }))
    expect(writeModelListCache).toHaveBeenCalledWith(endpoint, 'test-secret', ['example-model'])
  })

  it('accepts a top-level model array while strictly ignoring entries without a non-empty string id', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify([
        { id: 'first-model' },
        { id: '' },
        { id: 42 },
        'not-a-model',
        { id: 'second-model' }
      ])
    })
    vi.stubGlobal('fetch', fetchMock)
    mocks.resolveModelApiKey.mockReturnValue(undefined)

    await expect(fetchAvailableModels({
      protocol: 'openai_chat_completions',
      baseUrl: 'https://api.array.example/v1',
    })).resolves.toEqual({ models: ['first-model', 'second-model'] })

    expect(writeModelListCache).toHaveBeenCalledWith(
      'https://api.array.example/v1/models',
      undefined,
      ['first-model', 'second-model']
    )
  })

  it.each([
    'https://tokenhub.tencentmaas.com/v1/models',
    'https://tokenhub-intl.tencentmaas.com/v1/models/'
  ])('offers and caches only online models from the Tencent catalog: %s', async (modelListUrl) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      data: [
        { id: 'available-model', status: 'online' },
        { id: 'retired-model', status: 'offline' },
        { id: 'pending-model', status: 'pending' },
        { id: 'unknown-model' },
        null
      ]
    })))
    const request = {
      protocol: 'openai_responses' as const,
      baseUrl: new URL(modelListUrl).origin + '/v1',
      modelListUrl
    }

    await expect(fetchAvailableModels(request)).resolves.toEqual({ models: ['available-model'] })
    await expect(getCachedAvailableModels(request)).resolves.toEqual({ models: ['available-model'] })
  })

  it('does not interpret another provider\'s model status using Tencent rules', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      data: [{ id: 'ready-model', status: 'ready' }, { id: 'standard-model' }]
    })))

    await expect(fetchAvailableModels({
      protocol: 'openai_responses',
      baseUrl: 'https://example.test/v1'
    })).resolves.toEqual({ models: ['ready-model', 'standard-model'] })
  })

  it('accepts an xAI-style models wrapper', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({
        models: [
          { id: 'grok-example' },
          { id: '' },
          { name: 'missing-id' }
        ]
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    mocks.resolveModelApiKey.mockReturnValue('xai-secret')

    await expect(fetchAvailableModels({
      protocol: 'openai_chat_completions',
      baseUrl: 'https://api.x.ai/v1',
      modelListUrl: 'https://api.x.ai/v1/language-models',
    })).resolves.toEqual({ models: ['grok-example'] })

    expect(writeModelListCache).toHaveBeenCalledWith(
      'https://api.x.ai/v1/language-models',
      'xai-secret',
      ['grok-example']
    )
  })
})
