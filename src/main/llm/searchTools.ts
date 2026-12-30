import { searchToolConfig, searchToolIds, type SearchToolConfig, type SearchToolId,
  type SearchTools, type SearchFailure, type SearchTestResult } from '@shared/searchTools'
import { jsonToolResult, type ToolDefinition } from '../../runtime/toolDefinition'
import { searchCredentials, validateSearchConfig } from '../config/searchTools'
import { readJsonBody } from '../httpJson'
import { boundedOutput, row, type Row } from './search/common'
import { firecrawl } from './search/firecrawl'
import { baidu } from './search/baidu'
import { deepseekSearch } from './search/deepseek'
import { exa } from './search/exa'
import { tavily } from './search/tavily'
import { brave } from './search/brave'
import { perplexity } from './search/perplexity'
import { anysearch } from './search/anysearch'
import { searxng } from './search/searxng'

const specs = {
  firecrawl_search: firecrawl,
  baidu_search: baidu,
  deepseek_search: deepseekSearch,
  exa_search: exa,
  tavily_search: tavily,
  brave_search: brave,
  perplexity_search: perplexity,
  anysearch_search: anysearch,
  searxng_search: searxng
} satisfies Record<SearchToolId, unknown>

const failures: Record<SearchFailure, string> = {
  request: 'The service rejected the request. Check the parameters.',
  service: 'The service is temporarily unavailable.',
  network: 'Could not reach the service.', auth: 'Invalid credentials or access denied.',
  quota: 'Quota or rate limit reached.', response: 'Invalid service response.', timeout: 'Request timed out.'
}

function baiduFailure(code: unknown): SearchFailure | undefined {
  if (code === 216003 || code === '216003') return 'auth'
  if (code === 'InvalidArgument') return 'request'
  if (code === 'InternalError') return 'service'
}

async function search(id: SearchToolId, config: SearchToolConfig, key: string, args: Row, signal?: AbortSignal) {
  const spec = specs[id]
  const { url, headers, body, read, timeoutMs = 20_000, maxResponseBytes } = spec.request(args, key, config)
  const timeout = AbortSignal.timeout(timeoutMs)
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
    const data = row(await readJsonBody(response, maxResponseBytes))
    if (id === 'baidu_search') {
      const error = baiduFailure(data.code)
      if (error) return error
    }
    if (data.code === 'ip_rate_limit_exceeded') return 'quota'
    const result = read(data)
    return result ? boundedOutput(result) : 'response'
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
          : jsonToolResult({ ok: true, ...result })
      }
    }]
  })
}

export async function testSearchTool(id: SearchToolId, input: SearchToolConfig): Promise<SearchTestResult> {
  const config = validateSearchConfig(id, input)
  const { issue, key } = searchCredentials(id, config)
  if (issue) return { error: issue }
  const { args, list = 'results' } = specs[id].probe
  const result = await search(id, config, key ?? '', args)
  if (typeof result === 'string') return { error: result }
  const entries = result[list]
  return Array.isArray(entries) ? { count: entries.length } : { error: 'response' }
}
