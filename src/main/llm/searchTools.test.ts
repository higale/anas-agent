import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseSearchTools, searchToolIssues } from '../config/searchTools'
import { searchToolDefinitions, testSearchTool } from './searchTools'
import { searchToolIds, type SearchTools } from '@shared/searchTools'
import { capabilityFeatures, defaultCapabilities } from '@shared/agentCapabilities'
import { runtimeToolDefinitions } from './runtimeTools'
import { serializeToolDefinition } from '../toolSchemaSerialization'

const source = { title: 'Python', url: 'https://example.org/docs' }
const getTools = (settings?: SearchTools) => searchToolDefinitions(settings, () => true)
const response = (data: unknown, status = 200) => {
  const send = vi.fn(async (_url: string, _options: RequestInit) => Response.json(data, { status }))
  vi.stubGlobal('fetch', send)
  return send
}
afterEach(() => { vi.unstubAllGlobals() })

describe('built-in search', () => {
  it('enables Firecrawl and AnySearch by default and exposes only configured or keyless engines', () => {
    expect(getTools().map(tool => tool.name)).toEqual(['firecrawl_search', 'anysearch_search'])
    expect(searchToolIssues({})).toEqual({})
    expect(searchToolIssues(Object.fromEntries(searchToolIds.map(id => [id, { enabled: true }])))).toEqual({
      baidu_search: 'missing_key', exa_search: 'missing_key', brave_search: 'missing_key',
      perplexity_search: 'missing_key', searxng_search: 'invalid_url'
    })
    const configured = parseSearchTools({
      firecrawl_search: { enabled: false }, anysearch_search: { enabled: false }, tavily_search: { enabled: true },
      baidu_search: { enabled: true, api_key: 'test-key' }, exa_search: { api_key: 'test-key' },
      searxng_search: { enabled: true, base_url: 'https://example.org' }
    })
    expect(getTools(configured).map(tool => tool.name)).toEqual(['baidu_search', 'tavily_search', 'searxng_search'])
    expect(searchToolDefinitions({}, () => true, true).map(tool => tool.name)).toEqual(searchToolIds)
    for (const raw of [null, [], { bad: {} }, { exa_search: { enabled: 1 } }, { exa_search: { api_key: null } }]) {
      expect(() => parseSearchTools(raw as never)).toThrow()
    }
  })

  it('supports a search-only network selection without granting http_request or unconfigured engines', async () => {
    const tools = ['baidu_search', 'exa_search']
    const features = capabilityFeatures({ ...defaultCapabilities, toolMode: 'selected', tools })
    const runtime = await runtimeToolDefinitions({ enabled: true, shell: false, network: features.networkAccess,
      primaryFolder: '.', toolNames: tools, searchTools: { baidu_search: { enabled: true, apiKey: 'baidu-test' }, exa_search: { enabled: true } } })
    expect(runtime.map(tool => tool.name)).toEqual(['baidu_search'])
    expect(JSON.stringify(serializeToolDefinition(runtime[0]))).not.toContain('baidu-test')
    expect(searchToolIssues({ exa_search: { enabled: true }, searxng_search: { enabled: true, baseUrl: 'file:///tmp' } }))
      .toEqual({ exa_search: 'missing_key', searxng_search: 'invalid_url' })
  })

  it('sends keyless Firecrawl queries and returns bounded sources only', async () => {
    const send = response({ success: true, data: { web: [{ ...source, description: 'x'.repeat(2000) }, source] } })
    const [tool] = getTools()
    const result = await tool.execute({ summary: 'Check docs', query: 'Python', limit: 1, country: 'cn' }, {})
    const [url, init] = send.mock.calls[0]
    expect(url).toBe('https://api.firecrawl.dev/v2/search')
    expect(new Headers(init.headers).has('authorization')).toBe(false)
    expect(JSON.parse(String(init.body))).toEqual({ query: 'Python', limit: 1, country: 'CN', sources: ['web'] })
    expect(JSON.parse(String(result.content))).toEqual({ ok: true, results: [{ ...source, snippet: 'x'.repeat(1500) }] })
  })

  it('validates Baidu queries and maps the standard web request and reference fields', async () => {
    const send = response({ references: [{ ...source, date: '2026-01-01', snippet: 'Docs' }] })
    const tool = getTools({ baidu_search: { enabled: true, apiKey: 'baidu-test' } }).find(tool => tool.name === 'baidu_search')!
    await expect(tool.execute({ query: '中'.repeat(37) }, {})).rejects.toThrow('72')
    expect(send).not.toHaveBeenCalled()
    const result = await tool.execute({ query: '北京天气', recency: 'week' }, {})
    const [url, init] = send.mock.calls[0]
    expect(url).toBe('https://qianfan.baidubce.com/v2/ai_search/web_search')
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer baidu-test')
    expect(JSON.parse(String(init.body))).toMatchObject({ messages: [{ role: 'user', content: '北京天气' }],
      search_recency_filter: 'week', resource_type_filter: [{ type: 'web', top_k: 5 }] })
    expect(JSON.parse(String(result.content)).results).toEqual([{ ...source, snippet: 'Docs', date: '2026-01-01' }])
  })

  it.each([
    ['exa_search', { results: [{ ...source, highlights: ['a', 'b'] }] }, 'x-api-key', 'test-key'],
    ['tavily_search', { results: [{ ...source, content: 'Docs' }] }, 'X-Tavily-Access-Mode', 'keyless'],
    ['perplexity_search', { results: [source] }, 'authorization', 'Bearer test-key'],
    ['brave_search', { web: { results: [source] } }, 'X-Subscription-Token', 'test-key'],
    ['anysearch_search', { code: 0, data: { results: [source] } }, 'authorization', 'Bearer test-key']
  ] as const)('uses the provider’s own authentication and search response for %s', async (id, data, name, value) => {
    const send = response(data)
    expect(await testSearchTool(id, { enabled: false, apiKey: id === 'tavily_search' ? '' : 'test-key' })).toEqual({ count: 1 })
    expect(new Headers(send.mock.calls[0][1].headers).get(name)).toBe(value)
    expect(send.mock.calls[0][1].redirect).toBe('error')
  })

  it('accepts empty Brave web results only in a search response and rejects oversized queries locally', async () => {
    const config = { enabled: true, apiKey: 'test-key' }
    const send = response({ type: 'search', web: null })
    const tool = getTools({ brave_search: config }).find(tool => tool.name === 'brave_search')!
    await expect(tool.execute({ query: 'one '.repeat(76) }, {})).rejects.toThrow('75')
    expect(send).not.toHaveBeenCalled()
    expect(await testSearchTool('brave_search', config)).toEqual({ count: 0 })
    expect(new URL(send.mock.calls[0][0]).searchParams.get('result_filter')).toBe('web')
    response({ type: 'search' })
    expect(await testSearchTool('brave_search', config)).toEqual({ count: 0 })
    response({})
    expect(await testSearchTool('brave_search', config)).toEqual({ error: 'response' })
  })

  it.each([
    ['tavily_search', 432, undefined, 'quota'],
    ['tavily_search', 433, undefined, 'quota'],
    ['tavily_search', 434, undefined, 'service'],
    ['baidu_search', 200, 'InvalidArgument', 'request'],
    ['baidu_search', 200, 'InternalError', 'service'],
    ['baidu_search', 400, 216003, 'auth'],
    ['baidu_search', 200, 216003, 'auth'],
    ['exa_search', 422, undefined, 'request'],
    ['firecrawl_search', 503, undefined, 'service']
  ] as const)('classifies %s HTTP %s code %s without disclosing service details', async (id, status, code, error) => {
    response({ code, message: 'private information', references: [] }, status)
    const config = { enabled: true, apiKey: 'test-key' }
    expect(await testSearchTool(id, config)).toEqual({ error })
    const tool = getTools({ [id]: config }).find(tool => tool.name === id)!
    const result = await tool.execute({ query: 'test' }, {})
    expect(result.status).toBe('error')
    expect(JSON.stringify(result)).not.toContain('private information')
  })

  it('targets the configured SearXNG base path and encodes the query without credentials', async () => {
    const send = response({ results: [source] })
    const tool = getTools({ searxng_search: { enabled: true, baseUrl: 'http://localhost:8080/meta/' } }).find(tool => tool.name === 'searxng_search')!
    await tool.execute({ query: 'a&b', language: 'en' }, {})
    expect(send.mock.calls[0][0]).toBe('http://localhost:8080/meta/search?format=json&q=a%26b&language=en')
    expect(new Headers(send.mock.calls[0][1].headers).has('authorization')).toBe(false)
  })

  it('does not disclose upstream errors, accept malformed responses, retry with a different provider or swallow cancellation', async () => {
    const [tool] = getTools()
    for (const [status, code] of [[401, 'auth'], [429, 'quota'], [200, 'response']] as const) {
      const send = response({ message: 'sensitive' }, status)
      const result = await tool.execute({ query: 'test' }, {})
      expect(result.status).toBe('error')
      expect(JSON.stringify(result)).not.toContain('sensitive')
      expect(send).toHaveBeenCalledOnce()
      await expect(testSearchTool('firecrawl_search', { enabled: false })).resolves.toEqual({ error: code })
    }
    const send = response({})
    const controller = new AbortController()
    controller.abort()
    await expect(tool.execute({ query: 'test' }, { signal: controller.signal })).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
  })
})
