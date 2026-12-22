import { z } from 'zod/v3'
import { searchInstanceUrl, searchToolConfig, searchToolIds, type SearchToolConfig, type SearchToolId,
  type SearchTools, type SearchFailure, type SearchTestResult } from '@shared/searchTools'
import { jsonToolResult, type ToolDefinition } from '../../runtime/toolDefinition'
import { searchCredentials, validateSearchConfig } from '../config/searchTools'
import { readJsonBody } from '../httpJson'
import { toolSummarySchema } from './toolSummary'

interface SearchRequest {
  url: string
  headers?: Record<string, string>
  body?: Record<string, unknown>
}

type Row = Record<string, unknown>
function row(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function searchSpec<T extends z.ZodRawShape>(
  description: string, parameters: T,
  request: (args: z.output<z.ZodObject<T>>, key: string, config: SearchToolConfig) => SearchRequest,
  results: (payload: Row) => unknown = payload => payload.results
) {
  const inputSchema = z.object(parameters).strict()
  return { description, inputSchema, results,
    request: (args: Row, key: string, config: SearchToolConfig) => request(inputSchema.parse(args), key, config) }
}

const base = {
  summary: toolSummarySchema,
  query: z.string().trim().min(1).max(512).describe('Web search query.'),
  limit: z.number().int().min(1).max(10).optional().describe('Maximum number of results, default 5.')
}
const country = z.string().regex(/^[A-Za-z]{2}$/).optional().describe('Two-letter country code for region-specific results.')
const domains = z.array(z.string().trim().min(1).max(253)).min(1).max(10).optional().describe('Restrict to these domains, e.g. example.org.')
const bearer = (key: string) => key ? { Authorization: 'Bearer ' + key } : undefined

const specs = {
  firecrawl_search: searchSpec(
    'Search the public web with Firecrawl for current information, documentation and source links. Supports site: queries and location targeting.',
    { ...base, country, location: z.string().trim().min(1).max(150).optional().describe('Location to target, e.g. Paris, France.') },
    ({ query, limit = 5, country, location }, key) => ({
      url: 'https://api.firecrawl.dev/v2/search', headers: bearer(key),
      body: { query, limit, sources: ['web'], country: country?.toUpperCase(), location }
    }), data => data.success === true ? row(data.data).web : undefined),
  baidu_search: searchSpec(
    'Search Chinese websites and local news with Baidu AI Search. Prefer short Chinese keywords. Filter by publication recency when relevant.',
    {
      ...base,
      query: z.string().trim().min(1).max(72).refine(value =>
        Array.from(value).reduce((n, c) => n + (/\p{Script=Han}/u.test(c) ? 2 : 1), 0) <= 72,
      'Use at most 72 characters, counting each Chinese character twice.').describe('Up to 72 characters, counting each Chinese character twice.'),
      recency: z.enum(['week', 'month', 'semiyear', 'year']).optional()
    },
    ({ query, limit = 5, recency }, key) => ({
      url: 'https://qianfan.baidubce.com/v2/ai_search/web_search', headers: bearer(key),
      body: { messages: [{ role: 'user', content: query }], search_source: 'baidu_search_v2', edition: 'standard',
        resource_type_filter: [{ type: 'web', top_k: limit }], search_recency_filter: recency }
    }), data => data.code && data.code !== '0' ? undefined : data.references),
  exa_search: searchSpec(
    'Search the web semantically with Exa using natural-language descriptions. Returns relevant passages and source links. Can restrict results to specific domains.',
    { ...base, include_domains: domains },
    ({ query, limit = 5, include_domains }, key) => ({
      url: 'https://api.exa.ai/search', headers: { 'x-api-key': key },
      body: { query, type: 'auto', numResults: limit, includeDomains: include_domains, contents: { highlights: true } }
    })),
  tavily_search: searchSpec(
    'Search general web pages or recent news with Tavily. Use the topic and time filters for time-sensitive questions.',
    { ...base, topic: z.enum(['general', 'news']).optional(), time_range: z.enum(['day', 'week', 'month', 'year']).optional() },
    ({ query, limit = 5, topic, time_range }, key) => ({
      url: 'https://api.tavily.com/search', headers: bearer(key) ?? { 'X-Tavily-Access-Mode': 'keyless' },
      body: { query, max_results: limit, topic, time_range, search_depth: 'basic' }
    })),
  brave_search: searchSpec(
    'Search Brave’s independent web index. Supports country targeting and freshness filters for recent changes.',
    { ...base, country,
      query: base.query.refine(value => value.split(/\s+/u).length <= 75, 'Use at most 75 words.').describe('Web search query, up to 75 words.'),
      freshness: z.enum(['pd', 'pw', 'pm', 'py']).optional().describe('Past day, week, month or year respectively.') },
    ({ query, limit = 5, country, freshness }, key) => {
      const params = new URLSearchParams({ q: query, count: String(limit), text_decorations: 'false', result_filter: 'web' })
      if (country) params.set('country', country.toUpperCase())
      if (freshness) params.set('freshness', freshness)
      return { url: 'https://api.search.brave.com/res/v1/web/search?' + params, headers: { 'X-Subscription-Token': key } }
    }, data => data.type === 'search' && data.web == null ? [] : row(data.web).results),
  perplexity_search: searchSpec(
    'Retrieve ranked web sources with Perplexity Search. Use for source verification with domain and publication-time filters.',
    { ...base, include_domains: domains, recency: z.enum(['hour', 'day', 'week', 'month', 'year']).optional() },
    ({ query, limit = 5, include_domains, recency }, key) => ({
      url: 'https://api.perplexity.ai/search', headers: bearer(key),
      body: { query, max_results: limit, search_domain_filter: include_domains, search_recency_filter: recency }
    })),
  anysearch_search: searchSpec(
    'Search the web with AnySearch. Send one concise query per call to retrieve ranked links, snippets and publication dates.',
    base, ({ query, limit = 5 }, key) => ({
      url: 'https://api.anysearch.com/v1/search', headers: bearer(key), body: { query, max_results: limit }
    }), data => data.code === 0 ? row(data.data).results : undefined),
  searxng_search: searchSpec(
    'Search across engines on the configured SearXNG instance. Use a language or time range to narrow results.',
    { ...base, language: z.string().trim().min(1).max(32).optional().describe('Language code, e.g. zh-CN.'),
      time_range: z.enum(['day', 'month', 'year']).optional() },
    ({ query, language, time_range }, _key, config) => {
      const url = searchInstanceUrl(config.baseUrl)!
      url.searchParams.set('format', 'json')
      url.searchParams.set('q', query)
      if (language) url.searchParams.set('language', language)
      if (time_range) url.searchParams.set('time_range', time_range)
      return { url: url.href }
    })
} satisfies Record<SearchToolId, unknown>

function normalizeResults(items: unknown, limit: number) {
  if (!Array.isArray(items)) return
  const results = []
  for (const item of items) {
    const entry = row(item)
    const url = text(entry.url)
    if (url.length > 4096 || !/^https?:\/\//i.test(url) || !URL.canParse(url)) continue
    const highlights = Array.isArray(entry.highlights) ? entry.highlights.map(text).join(' ') : ''
    const snippet = text(entry.snippet) || text(entry.description) || text(entry.content) || highlights
    const date = text(entry.publishedDate) || text(entry.published_at) || text(entry.published_date) || text(entry.date) || text(entry.page_age)
    results.push({ title: text(entry.title).slice(0, 400), url, snippet: snippet.slice(0, 1500), ...(date ? { date: date.slice(0, 64) } : {}) })
    if (results.length === limit) break
  }
  if (results.length || !items.length) return results
}

const failures: Record<SearchFailure, string> = {
  request: 'The search service rejected the request. Check the query and parameters.',
  service: 'The search service is temporarily unavailable.',
  network: 'Could not reach the search service.', auth: 'Search credentials or access denied.',
  quota: 'Search quota or rate limit reached.', response: 'Invalid response from the search service.', timeout: 'Search timed out.'
}

function baiduFailure(code: unknown): SearchFailure | undefined {
  if (code === 216003 || code === '216003') return 'auth'
  if (code === 'InvalidArgument') return 'request'
  if (code === 'InternalError') return 'service'
}

async function search(id: SearchToolId, config: SearchToolConfig, key: string, args: Row, signal?: AbortSignal) {
  const spec = specs[id]
  const { url, headers, body } = spec.request(args, key, config)
  const timeout = AbortSignal.timeout(20_000)
  signal?.throwIfAborted()
  try {
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET', redirect: 'error',
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined, signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    })
    if (!response.ok) {
      const { status } = response
      if (id === 'baidu_search' && status === 400) {
        const data = row(await readJsonBody(response).catch(() => undefined))
        signal?.throwIfAborted()
        return timeout.aborted ? 'timeout' : baiduFailure(data.code) ?? 'request'
      }
      await response.body?.cancel().catch(() => {})
      if (status === 401 || status === 403) return 'auth'
      if (status === 429 || status === 402 || (id === 'tavily_search' && (status === 432 || status === 433))) return 'quota'
      if (status === 408 || status === 504) return 'timeout'
      if (status >= 500 || (id === 'tavily_search' && status === 434)) return 'service'
      return 'request'
    }
    const data = row(await readJsonBody(response))
    if (id === 'baidu_search') {
      const error = baiduFailure(data.code)
      if (error) return error
    }
    if (data.code === 'ip_rate_limit_exceeded') return 'quota'
    return normalizeResults(spec.results(data), typeof args.limit === 'number' ? args.limit : 5) ?? 'response'
  } catch (error) {
    signal?.throwIfAborted()
    if (timeout.aborted) return 'timeout'
    return error instanceof Error && error.message === 'response' ? 'response' : 'network'
  }
}

export function searchToolDefinitions(settings: SearchTools | undefined, selected: (id: string) => boolean, preview = false): ToolDefinition[] {
  return searchToolIds.flatMap(id => {
    const config = searchToolConfig(settings, id)
    if (!selected(id) || (!preview && !config.enabled)) return []
    const credentials = preview ? {} : searchCredentials(id, config)
    if (credentials.issue) return []
    const { description, inputSchema } = specs[id]
    return [{
      name: id, description, inputSchema,
      async execute(args: Row, { signal }: { signal?: AbortSignal }) {
        if (preview) throw new Error('Search preview cannot run.')
        const result = await search(id, config, credentials.key ?? '', args, signal)
        return typeof result === 'string' ? jsonToolResult({ ok: false, error: failures[result] })
          : jsonToolResult({ ok: true, results: result })
      }
    }]
  })
}

export async function testSearchTool(id: SearchToolId, input: SearchToolConfig): Promise<SearchTestResult> {
  const config = validateSearchConfig(id, input)
  const { issue, key } = searchCredentials(id, config)
  if (issue) return { error: issue }
  const result = await search(id, config, key ?? '', { query: 'Python', limit: 1 })
  return typeof result === 'string' ? { error: result } : { count: result.length }
}
