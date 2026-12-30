import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseSearchTools, searchToolIssues } from '../config/searchTools'
import { searchToolDefinitions, testSearchTool } from './searchTools'
import { searchToolIds, type SearchToolId, type SearchTools } from '@shared/searchTools'
import { capabilityFeatures, defaultCapabilities } from '@shared/agentCapabilities'
import { runtimeToolDefinitions } from './runtimeTools'
import { serializeToolDefinition } from '../toolSchemaSerialization'
import { modelToolDeclaration } from '../agent/modelToolDeclarations'
import { validateCapabilityInput } from '../../runtime/toolInput'

const source = { title: 'Python', url: 'https://example.org/docs' }
const getTools = (settings?: SearchTools) => searchToolDefinitions(settings, () => true)
const response = (data: unknown, status = 200) => {
  const send = vi.fn(async (_url: string, _options: RequestInit) => Response.json(data, { status }))
  vi.stubGlobal('fetch', send)
  return send
}
const configuredTool = (id: SearchToolId) => getTools({
  [id]: id === 'searxng_search' ? { enabled: true, baseUrl: 'https://example.org' } : { enabled: true, apiKey: 'test-key' }
}).find(tool => tool.name === id)!

async function run(id: SearchToolId, args: Record<string, unknown>, data: unknown) {
  const send = response(data)
  const tool = configuredTool(id)
  const input = { summary: 'Private activity label', ...args }
  await validateCapabilityInput(tool, input)
  const result = await tool.execute(input, {})
  expect(send).toHaveBeenCalledOnce()
  const [url, init] = send.mock.calls[0]
  expect(url + String(init.body)).not.toContain('Private')
  return { url: new URL(url), headers: new Headers(init.headers), body: init.body && JSON.parse(String(init.body)), output: JSON.parse(String(result.content)) }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('built-in search', () => {
  it('enables Firecrawl and AnySearch by default and exposes only configured or keyless engines', () => {
    expect(getTools().map(tool => tool.name)).toEqual(['firecrawl_search', 'anysearch_search'])
    expect(searchToolIssues({})).toEqual({})
    expect(searchToolIssues(Object.fromEntries(searchToolIds.map(id => [id, { enabled: true }])))).toEqual({
      baidu_search: 'missing_key', exa_search: 'missing_key', brave_search: 'missing_key',
      deepseek_search: 'missing_key',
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
    expect(JSON.parse(String(result.content))).toEqual({ ok: true, web: [{ ...source, description: 'x'.repeat(1500) }] })
  })

  it('validates Baidu queries and maps the standard web request and reference fields', async () => {
    const send = response({ references: [{ ...source, date: '2026-01-01', snippet: 'Docs' }] })
    const tool = getTools({ baidu_search: { enabled: true, apiKey: 'baidu-test' } }).find(tool => tool.name === 'baidu_search')!
    await expect(tool.execute({ query: '中'.repeat(37) }, {})).rejects.toThrow('72')
    expect(send).not.toHaveBeenCalled()
    const result = await tool.execute({ query: '北京天气', search_recency_filter: 'week' }, {})
    const [url, init] = send.mock.calls[0]
    expect(url).toBe('https://qianfan.baidubce.com/v2/ai_search/web_search')
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer baidu-test')
    expect(JSON.parse(String(init.body))).toMatchObject({ messages: [{ role: 'user', content: '北京天气' }],
      search_recency_filter: 'week', resource_type_filter: [{ type: 'web', top_k: 5 }] })
    expect(JSON.parse(String(result.content)).references).toEqual([{ ...source, snippet: 'Docs', date: '2026-01-01' }])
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
    await expect(tool.execute({ q: 'one '.repeat(76) }, {})).rejects.toThrow('75')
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
    await tool.execute({ q: 'a&b', language: 'en' }, {})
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

describe('engine-specific search contracts', () => {
  it.each([
    ['firecrawl_search', 'sources', 'scrapeOptions'], ['baidu_search', 'resource_type_filter', 'query_policy'],
    ['deepseek_search', 'query', 'image'],
    ['exa_search', 'objective', 'additionalQueries'], ['tavily_search', 'search_depth', 'chunks_per_source'],
    ['brave_search', 'q', 'offset'], ['perplexity_search', 'search_type', 'search_language_filter'],
    ['anysearch_search', 'discover', 'tag'], ['searxng_search', 'engines', 'pageno']
  ] as const)('shows the same %s contract in the catalog and all three model protocols', (id, first, second) => {
    const preview = searchToolDefinitions({}, () => true, true).find(tool => tool.name === id)!
    const schema = serializeToolDefinition(preview).inputSchema
    expect(schema).toMatchObject({ type: 'object', properties: { [first]: expect.any(Object), [second]: expect.any(Object) } })
    const tool = configuredTool(id)
    expect(modelToolDeclaration(tool, 'openai_chat_completions')).toMatchObject({ function: { parameters: schema } })
    expect(modelToolDeclaration(tool, 'openai_responses').parameters).toEqual(schema)
    expect(modelToolDeclaration(tool, 'anthropic_messages').input_schema).toEqual(schema)
  })

  it('sends the DeepSeek search key and options and keeps ranked page content', async () => {
    const tool = configuredTool('deepseek_search')
    const args = { query: 'site:example.org after:2026-01-01', count: 1, need_content: true, localization: '203.0.113.1', ori_question: '新文档' }
    const item = { ...source, summary: 'Page summary', snippet: 'Intro', date: '2026-01-02T01:00:00+08:00',
      rerank_score: 2.3, authority: 3, site_name: 'Docs', content: 'Main text' }
    const send = response({ type: 'text', results: [item, item] })
    const result = await tool.execute({ ...args, summary: 'UI only' }, {})
    const [url, init] = send.mock.calls[0]
    expect(url).toBe('https://api.deepseek.com/v1/tools/search')
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer test-key')
    expect(JSON.parse(String(init.body))).toEqual(args)
    expect(JSON.parse(String(result.content))).toEqual({ ok: true, type: 'text', results: [item] })
  })

  it('accepts empty DeepSeek searches and limits the probe to a single result', async () => {
    const config = { enabled: false, apiKey: 'test-key' }
    const search = response({ type: 'text', results: [] })
    expect(await testSearchTool('deepseek_search', config)).toEqual({ count: 0 })
    expect(JSON.parse(String(search.mock.calls[0][1].body))).toEqual({ query: 'Python', count: 1 })
  })

  it('supports both DeepSeek image search modes and preserves ranked images and ordered content', async () => {
    const item = { ...source, image: { originurl: 'https://example.org/a.jpg', image_alt: 'Photo',
      url: 'https://example.org/full', thumbnail_url: 'https://example.org/thumb' },
      content: [{ type: 'text', text: 'caption' }, { type: 'image', img_url: 'https://example.org/b.jpg', img_alt: 'Example' }] }
    for (const args of [{ type: 'text_to_image', query: 'tree' },
      { type: 'image_to_image', image: { url: source.url, region: { x_min: 0, x_max: 0.6 } } },
      { type: 'image_to_image', query: 'tree', image: { base64: 'YWJj' } }]) {
      const input = { ...args, need_content: true }
      const { output, body } = await run('deepseek_search', input, { type: args.type, results: [item] })
      expect(body).toEqual(input)
      expect(output).toEqual({ ok: true, type: args.type, results: [item] })
    }
    const query = '🌍'.repeat(10_000)
    expect((await run('deepseek_search', { query }, { type: 'text', results: [] })).body.query).toBe(query)
  })

  it('applies the Firecrawl limit separately to pages, images, news and papers without URLs', async () => {
    const args = { query: 'RAG', limit: 1, sources: ['web', 'images', 'news', 'papers'], date: { from: '2025-02-01' },
      includeDomains: ['example.org'], highlights: false, scrapeOptions: { formats: ['markdown'], onlyMainContent: true } }
    const groups = { web: [{ ...source, markdown: 'Full text' }], images: [{ title: 'Image', imageUrl: source.url }],
      news: [{ ...source, date: 'yesterday' }], papers: [{ paperId: '123', title: 'Paper', abstract: 'Abstract', authors: ['A'] }] }
    const { body, output } = await run('firecrawl_search', args, { success: true, data: { ...groups, web: [...groups.web, source] } })
    expect(body).toEqual(args)
    expect(output).toEqual({ ok: true, ...groups })
  })

  it('sends Baidu multimodal quotas and nested filters and retains media and authority scores', async () => {
    const image = { url: source.url, width: '800' }
    const filters = { edition: 'standard', search_filter: { range: { geo: { city: ['北京'] }, page_time: { gte: 'now-1w/d', lt: 'now/d' } },
      match: { image: { size: 6, format: 4 } } }, query_policy: { enable_rewrite: true }, block_websites: ['example.com'],
      resource_type_filter: [{ type: 'web', top_k: 20 }, { type: 'image', top_k: 1 }, { type: 'aladdin', top_k: 1 }] }
    const references = [{ ...source, type: 'web', authority_score: 0.91 }, { type: 'image', image }, { aladdin: { text: 'Card' } }]
    const { body, output } = await run('baidu_search', { query: '故宫', ...filters }, { references })
    expect(body).toEqual({ ...filters, search_source: 'baidu_search_v2', messages: [{ role: 'user', content: '故宫' }] })
    expect(output).toEqual({ ok: true, references })
  })

  it('targets Baidu code search under match and sends only the requested pro options', async () => {
    const vertical = { category: 'code', resource_tags: { include: 'github' } }
    const args = { query: 'Python 文档解析', edition: 'pro', search_filter: { match: { vertical } },
      query_policy: { query_plan_type: 'deep' }, chunks_per_doc: 2 }
    const { body } = await run('baidu_search', args, { references: [source] })
    expect(body).toMatchObject({ edition: 'pro', query_policy: { query_plan_type: 'deep' }, chunks_per_doc: 2,
      search_filter: { match: { vertical } } })
    expect(body).not.toHaveProperty('vertical')
    expect(body).not.toHaveProperty('sort')
  })

  it('keeps the Exa research goal, alternatives, content options and separate passages', async () => {
    const args = { query: 'RAG', type: 'deep', additionalQueries: ['retrieval evaluation'], objective: 'Find benchmarks',
      includeDomains: ['example.org/bench'], numResults: 12, contents: { highlights: true, text: { maxCharacters: 900 },
        summary: { query: 'Metrics?' }, maxAgeHours: 0 } }
    const results = [{ ...source, highlights: ['One', 'Two'], text: 'Method', author: 'Alice', summary: 'Result' }]
    const synthesis = { content: 'Overview', grounding: [{ url: source.url }] }
    const input = { ...args, outputSchema: { type: 'text', description: 'Short comparison' } }
    const { body, output } = await run('exa_search', input, { results, output: synthesis, warnings: [{ message: 'internal' }] })
    expect(body).toEqual(input)
    expect(output).toEqual({ ok: true, results, output: synthesis })
  })

  it('keeps a source and text excerpt when one document exceeds the output budget', async () => {
    const item = { ...source, markdown: 'A'.repeat(100_000) }
    const { output } = await run('firecrawl_search', { query: 'Python', scrapeOptions: { formats: ['markdown'] } },
      { success: true, data: { web: [item, source] } })
    expect(output).toMatchObject({ ok: true, truncated: true, web: [{ ...source, markdown: expect.stringMatching(/^A+$/) }, source] })
    expect(JSON.stringify(output).length).toBeLessThan(65_536)
  })

  it('keeps a full DeepSeek page with line breaks and non-BMP characters when it fits', async () => {
    const args = { query: 'Python', need_content: true }
    for (const content of ['Example line.\n'.repeat(1500).slice(0, 15999) + '🌍' + 'Example line.\n'.repeat(1000), '🌍'.repeat(30000)]) {
      const { output } = await run('deepseek_search', args, { type: 'text', results: [{ ...source, content }] })
      expect(output.results[0].content === content).toBe(true)
      expect(output.truncated).toBeUndefined()
    }
    const { output } = await run('deepseek_search', args, { type: 'text', results: [{ ...source, content: 'a'.repeat(1_100_000) }] })
    expect(output.truncated).toBe(true)
    expect(output.results[0].content).toMatch(/^a+$/)
  })

  it('keeps only complete source and image URLs when links alone exceed the budget', async () => {
    const results = Array.from({ length: 50 }, (_, index) => ({
      title: 'Page', url: source.url + '/' + index + '/' + 'a'.repeat(1600), summary: 'Excerpt'
    }))
    const { output } = await run('deepseek_search', { query: 'page', count: 50 }, { type: 'text', results })
    expect(output.truncated).toBe(true)
    expect(output.results.length).toBeGreaterThan(1)
    expect(output.results.map((entry: typeof source) => entry.url)).toEqual(results.slice(0, output.results.length).map(entry => entry.url))
    const images = results.map(entry => entry.url)
    const pictures = results.map((entry, i) => ({ ...entry, image: { url: images[i], thumbnail_url: source.url } }))
    const { output: picturesOutput } = await run('deepseek_search', { query: 'page', count: 50, type: 'text_to_image' },
      { type: 'text_to_image', results: pictures })
    expect(picturesOutput.results.length).toBeGreaterThan(0)
    expect(picturesOutput.results).toMatchObject(pictures.slice(0, picturesOutput.results.length).map(({ url, image }) => ({ url, image })))
    const { output: tavily } = await run('tavily_search', { query: 'page', include_images: true }, { results: [source], images })
    expect(tavily.images.length).toBeGreaterThan(0)
    expect(tavily.images).toEqual(images.slice(0, tavily.images.length))
    expect(tavily.results).toEqual([source])
    for (const result of [output, picturesOutput, tavily]) expect(JSON.stringify(result).length).toBeLessThanOrEqual(64_000)
  })

  it('keeps the entire fitting prefix when only the final source needs to be dropped', async () => {
    const results = Array.from({ length: 16 }, (_, i) => ({
      url: source.url + i + 'a'.repeat(4008), title: 'x'.repeat(200)
    }))
    const { output } = await run('deepseek_search', { query: 'page', count: 16 }, { type: 'text', results })
    expect(output.truncated).toBe(true)
    expect(output.results).toEqual(results.slice(0, 15))
    expect(JSON.stringify(output).length).toBeLessThanOrEqual(64_000)
  })

  it('respects provider title and description limits without splitting a surrogate pair', async () => {
    const title = 't'.repeat(399), description = 'd'.repeat(1499)
    const item = { url: source.url, title: title + '🌍', description: description + '🌍' }
    const { output } = await run('firecrawl_search', { query: 'test' }, { success: true, data: { web: [item] } })
    expect(output.web[0]).toEqual({ title, url: source.url, description })
    const { output: exa } = await run('exa_search', { query: 'test' }, { results: [item] })
    expect(exa.results[0].title).toEqual(title)
  })

  it('keeps Baidu media links even when the media description alone exceeds the budget', async () => {
    const filters = [{ type: 'video', top_k: 1 }, { type: 'image', top_k: 1 }]
    const references = filters.map(({ type }) => ({
      title: type, [type]: { url: source.url + '/' + type, description: 'a'.repeat(70000) }
    }))
    const { output } = await run('baidu_search', { query: 'Python', resource_type_filter: filters }, { references })
    expect(output.references).toMatchObject(filters.map(({ type }) => ({
      title: type, [type]: { url: source.url + '/' + type, description: expect.stringMatching(/^a+$/) }
    })))
    expect(output.truncated).toBe(true)
    expect(JSON.stringify(output).length).toBeLessThanOrEqual(64_000)
  })

  it('budgets the serialized envelope and shares space across multiple long pages', async () => {
    const results = Array.from({ length: 10 }, (_, i) => ({ url: source.url + i, content: '🌍'.repeat(8000) }))
    results[9].url += 'a'.repeat(7000)
    const { output } = await run('deepseek_search', { query: 'page', need_content: true }, { type: 'text', results })
    expect(output.truncated).toBe(true)
    expect(output.results).toHaveLength(results.length)
    for (const [i, entry] of results.entries()) {
      expect(output.results[i].url).toBe(entry.url)
      expect(output.results[i].content).toMatch(/^(?:🌍)+$/u)
    }
    expect(JSON.stringify(output).length).toBeLessThanOrEqual(64_000)
  })

  it('keeps Exa synthesis and grounding alongside the results when the answer is long', async () => {
    const grounding = [{ url: source.url }]
    const { output } = await run('exa_search', { query: 'test', type: 'deep', outputSchema: { type: 'text' } },
      { results: [source], output: { content: 'A'.repeat(80000), grounding } })
    expect(output).toMatchObject({ results: [source], output: { content: expect.stringMatching(/^A+$/), grounding }, truncated: true })
    expect(JSON.stringify(output).length).toBeLessThanOrEqual(64_000)
  })

  it('keeps ordered image search blocks and shortens only the text at the budget boundary', async () => {
    const start = [{ type: 'text', text: 'Title' }, { type: 'image', img_url: source.url, img_alt: 'Picture' }]
    const image = { url: 'https://example.org/picture.jpg', image_alt: 'Picture' }
    const request = { type: 'text_to_image', query: 'picture', need_content: true }
    for (const size of [32_000, 90_000]) {
      const text = 'x'.repeat(size)
      const content = [...start, { type: 'text', text }, ...start]
      const { output } = await run('deepseek_search', request, { type: request.type, results: [{ ...source, image, content }] })
      expect(output.results[0]).toMatchObject({ ...source, image })
      if (size === 32_000) {
        expect(output.results[0].content).toEqual(content)
        expect(output.truncated).toBeUndefined()
      } else {
        expect(output.truncated).toBe(true)
        expect(output.results[0].content).toEqual([...start, { type: 'text', text: expect.stringMatching(/^x+$/) }])
        expect(JSON.stringify(output).length).toBeLessThanOrEqual(64_000)
      }
    }
  })

  it.each([
    ['deepseek_search', { query: 'Python', need_content: true }, 'content'],
    ['tavily_search', { query: 'Python', include_raw_content: true }, 'raw_content'],
    ['exa_search', { query: 'Python', contents: { text: true } }, 'text']
  ] as const)('preserves complete characters and later sources when clipping %s', async (id, args, field) => {
    const text = 'a'.repeat(15999) + '🌍' + '\n"\\\t🌍'.repeat(12000)
    const results = [{ ...source, [field]: text }, { ...source, url: 'https://example.org/next' }]
    const { output } = await run(id, args, { type: 'text', results })
    expect(output.truncated).toBe(true)
    expect(output.results).toMatchObject([source, results[1]])
    const excerpt = output.results[0][field]
    expect(excerpt.length).toBeGreaterThan(16000)
    expect(text.startsWith(excerpt)).toBe(true)
    expect(Buffer.from(excerpt).toString() === excerpt).toBe(true)
    expect(JSON.stringify(output).length).toBeLessThanOrEqual(64_000)
  })

  it('preserves Tavily answer, images, relevance and text, including zero and false options', async () => {
    const args = { query: 'markets', topic: 'finance', search_depth: 'advanced', chunks_per_source: 2, max_age_hours: 0,
      include_answer: 'advanced', include_images: true, include_raw_content: 'text', safe_search: false, max_results: 12 }
    const data = { answer: 'Report', images: [{ url: source.url }], results: [{ ...source, raw_content: 'Full', content: 'Text', score: 0.87 }] }
    const { body, output } = await run('tavily_search', args, data)
    expect(body).toEqual(args)
    expect(output).toEqual({ ok: true, ...data })
    const only = await run('tavily_search', { query: 'Python', max_results: 0, include_answer: true }, { results: [], answer: 'Answer' })
    expect(only.body.max_results).toBe(0)
    expect(only.output.answer).toBe('Answer')
  })

  it('paginates Brave web results independently from news and keeps extra excerpts', async () => {
    const web = { ...source, extra_snippets: ['Supporting text'] }
    const { url, output } = await run('brave_search', { q: 'C++ & Python', count: 1, offset: 0, country: 'all', search_lang: 'en',
      freshness: '2026-01-01to2026-06-30', result_filter: ['web', 'news'], extra_snippets: true, spellcheck: false },
    { type: 'search', query: { more_results_available: true }, web: { results: [web, source] }, news: { results: [source, source] } })
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ q: 'C++ & Python', count: '1', offset: '0', country: 'ALL',
      result_filter: 'web,news', extra_snippets: 'true', spellcheck: 'false', freshness: '2026-01-01to2026-06-30' })
    expect(output).toEqual({ ok: true, more_results_available: true, web: [web], news: [source, source] })
  })

  it('passes coordinates as Brave headers and preserves local results', async () => {
    const locations = [{ ...source, postal_address: { addressCountry: 'GB' }, distance: 5 }]
    const { url, headers, output } = await run('brave_search',
      { q: 'bookshop', result_filter: ['locations'], location: { latitude: 51.5, longitude: 0 } },
      { type: 'search', locations: { results: locations } })
    expect(url.searchParams.has('location')).toBe(false)
    expect(headers.get('x-loc-lat')).toBe('51.5')
    expect(headers.get('x-loc-long')).toBe('0')
    expect(output.locations).toEqual(locations)
  })

  it('combines Perplexity queries into a single request with one result budget and distinct timestamps', async () => {
    const args = { query: ['a', 'b'], max_results: 1, max_tokens_per_page: 250, search_language_filter: ['en', 'fr'],
      search_after_date_filter: '01/01/2025', last_updated_after_filter: '01/01/2026', search_domain_filter: ['example.org', '-blogs.example.org'] }
    const item = { ...source, date: '2025-01-05', last_updated: '2026-02-15' }
    const { body, output } = await run('perplexity_search', args, { results: [item, source] })
    expect(body).toEqual(args)
    expect(output.results).toEqual([item])
  })

  it('uses AnySearch discovery only when requested and passes the exact discovered tag and params to search', async () => {
    const domains = [{ domain: 'code', sub_domains: [{ sub_domain: 'code.snippet', params: { lang: { required: false } } }] }]
    const info = await run('anysearch_search', { discover: 'sub-domains', domain: ['code', 'finance'] }, { code: 0, data: { domains } })
    expect(info.url.href).toBe('https://api.anysearch.com/v1/sub-domains?domain=code&domain=finance')
    expect(info.body).toBeUndefined()
    expect(info.output).toEqual({ ok: true, domains })
    const args = { query: 'fetch', tag: 'code.snippet', params: { lang: 'ts', regex: false }, zone: 'intl', language: 'en', format: 'markdown', max_results: 3 }
    const results = [{ ...source, snippet: 'Summary', content: '# Contents', published_at: '3h ago' }]
    const { body, output } = await run('anysearch_search', args, { code: 0, data: { results } })
    expect(body).toEqual(args)
    expect(output).toEqual({ ok: true, results })
  })

  it('sends SearXNG instance options and keeps the whole page with engine attribution', async () => {
    const args = { q: 'search', engines: 'bing,google', categories: 'science,news', pageno: 2, safesearch: 0 }
    const data = { results: Array.from({ length: 12 }, () => ({ ...source, engines: ['bing', 'google'], category: 'news' })), suggestions: ['more'] }
    const { url, output } = await run('searxng_search', args, data)
    expect(Object.fromEntries(url.searchParams)).toEqual({ ...args, pageno: '2', safesearch: '0', format: 'json' })
    expect(output).toEqual({ ok: true, ...data })
  })

  it.each([
    ['firecrawl_search', { query: 'test', date: { to: '2025-03-04' }, tbs: 'qdr:w' }],
    ['firecrawl_search', { query: 'test', categories: ['developer', 'gov'] }],
    ['deepseek_search', { query: 'a'.repeat(10_001) }],
    ['deepseek_search', { query: 'test', localization: 'Berlin' }],
    ['deepseek_search', { query: 'test', count: 51 }],
    ['deepseek_search', { type: 'text_to_image', image: { url: source.url } }],
    ['deepseek_search', { type: 'image_to_image', query: 'test' }],
    ['deepseek_search', { type: 'image_to_image', image: { url: source.url, base64: 'YWJj' } }],
    ['deepseek_search', { type: 'image_to_image', image: { base64: 'data:image/jpeg;base64,YWJj' } }],
    ['deepseek_search', { type: 'image_to_image', image: { url: source.url, region: { x_min: 0.7, x_max: 0.5 } } }],
    ['deepseek_search', { type: 'image_to_image', image: { url: 'file:///test' } }],
    ['deepseek_search', { type: 'image_to_image', image: { url: 'https://test:password@example.org' } }],
    ['baidu_search', { query: 'test', resource_type_filter: [{ type: 'video', top_k: 11 }] }],
    ['baidu_search', { query: 'test', query_policy: { query_plan_type: 'deep' } }],
    ['baidu_search', { query: 'test', search_filter: { match: { vertical: { category: 'finance' } } } }],
    ['baidu_search', { query: 'test', edition: 'turbo', search_filter: { match: { vertical: { category: 'code' } } }, sort: { preference: 'quality' } }],
    ['baidu_search', { query: 'test', search_filter: { range: { page_time: { gte: 'now/d' } } } }],
    ['exa_search', { query: 'test', type: 'lite', contents: { maxAgeHours: 0 } }],
    ['exa_search', { query: 'test', type: 'lite', outputSchema: { type: 'text' } }],
    ['exa_search', { query: 'test', limit: 10 }],
    ['tavily_search', { query: 'test', search_depth: 'ultra-fast', chunks_per_source: 2 }],
    ['tavily_search', { query: 'test', topic: 'finance', country: 'china' }],
    ['brave_search', { q: 'test', offset: 10 }],
    ['brave_search', { q: 'test', freshness: '2025-02-29to2026-01-01' }],
    ['perplexity_search', { query: ['a', 'b', 'c', 'd', 'e', 'f'] }],
    ['perplexity_search', { query: '文'.repeat(2731) }],
    ['perplexity_search', { query: 'a', search_after_date_filter: '12/01/2026', search_recency_filter: 'hour' }],
    ['anysearch_search', { query: 'test', params: { lang: 'go' } }],
    ['anysearch_search', { discover: 'domains', query: 'test' }],
    ['searxng_search', { q: 'test', pageno: 0 }]
  ] as const)('rejects invalid %s options before sending requests', async (id, args) => {
    const send = response({})
    const tool = configuredTool(id)
    await expect(validateCapabilityInput(tool, args)).rejects.toThrow()
    await expect(tool.execute(args, {})).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
  })
})
