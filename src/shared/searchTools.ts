export const searchEngines = {
  firecrawl_search: { name: 'Firecrawl', website: 'https://www.firecrawl.dev/search', auth: 'optional' },
  baidu_search: { name: 'Baidu', website: 'https://cloud.baidu.com/doc/qianfan-api/s/Wmbq4z7e5', auth: 'required' },
  deepseek_search: { name: 'DeepSeek', website: 'https://api-docs.deepseek.com/zh-cn/guides/search/', auth: 'required' },
  exa_search: { name: 'Exa', website: 'https://exa.ai/', auth: 'required' },
  tavily_search: { name: 'Tavily', website: 'https://www.tavily.com/', auth: 'optional' },
  brave_search: { name: 'Brave', website: 'https://brave.com/search/api/', auth: 'required' },
  perplexity_search: { name: 'Perplexity', website: 'https://docs.perplexity.ai/api-reference/search-post', auth: 'required' },
  anysearch_search: { name: 'AnySearch', website: 'https://www.anysearch.com/', auth: 'optional' },
  searxng_search: { name: 'SearXNG', website: 'https://docs.searxng.org/', auth: 'instance' }
} as const

export type SearchToolId = keyof typeof searchEngines
export const searchToolIds = Object.keys(searchEngines) as SearchToolId[]
export function isSearchTool(id: string): id is SearchToolId {
  return Object.hasOwn(searchEngines, id)
}

export interface SearchToolConfig {
  enabled: boolean
  apiKey?: string
  baseUrl?: string
}

export type SearchTools = Partial<Record<SearchToolId, SearchToolConfig>>
export type SearchIssue = 'missing_key' | 'invalid_key' | 'missing_variable' | 'env_unavailable' | 'invalid_url'
export interface SearchToolSnapshot {
  tools: SearchTools
  issues: Partial<Record<SearchToolId, SearchIssue>>
}

export type SearchFailure = 'network' | 'auth' | 'quota' | 'response' | 'timeout' | 'request' | 'service'
export type SearchTestResult = { count: number } | { error: SearchIssue | SearchFailure }

export function searchToolConfig(tools: SearchTools | undefined, id: SearchToolId): SearchToolConfig {
  return tools?.[id] ?? { enabled: id === 'firecrawl_search' || id === 'anysearch_search' }
}

export function searchInstanceUrl(input: string | undefined): URL | undefined {
  if (!input) return
  try {
    const url = new URL(input)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return
    url.pathname = url.pathname.replace(/\/+$/, '') + '/search'
    return url
  } catch { return }
}
