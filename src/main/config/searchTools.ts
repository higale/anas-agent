import { z } from 'zod/v3'
import { isModelApiKeyReferenceInvalid, missingModelApiKeyEnvironmentVariable } from '@shared/modelConfig'
import { isSearchTool, searchEngines, searchInstanceUrl, searchToolConfig, searchToolIds,
  type SearchToolId, type SearchToolConfig, type SearchTools, type SearchIssue } from '@shared/searchTools'
import { resolveModelApiKey } from './apiKeys'

export type RawSearchTools = Partial<Record<SearchToolId, { enabled?: boolean; api_key?: string; base_url?: string }>>

const fields = z.object({ enabled: z.boolean(), apiKey: z.string().trim().optional(), baseUrl: z.string().trim().optional() }).strict()

export function validateSearchConfig(id: SearchToolId, input: unknown): SearchToolConfig {
  if (typeof id !== 'string' || !isSearchTool(id)) throw new Error('Unknown search tool.')
  const config = fields.safeParse(input)
  if (!config.success || (searchEngines[id].auth === 'instance' ? config.data.apiKey !== undefined : config.data.baseUrl !== undefined)) {
    throw new Error(`Invalid settings for ${id}.`)
  }
  return config.data
}

export function parseSearchTools(raw: RawSearchTools | undefined): SearchTools {
  if (raw === undefined) return {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid settings.search_tools.')
  const tools: SearchTools = {}
  for (const [id, item] of Object.entries(raw)) {
    if (!isSearchTool(id) || !item || typeof item !== 'object' || Array.isArray(item)
      || Object.keys(item).some(key => !['enabled', 'api_key', 'base_url'].includes(key))) throw new Error('Invalid search tool settings.')
    tools[id] = validateSearchConfig(id, {
      enabled: item.enabled === undefined ? searchToolConfig(undefined, id).enabled : item.enabled,
      apiKey: item.api_key, baseUrl: item.base_url
    })
  }
  return tools
}

export function searchCredentials(id: SearchToolId, config: SearchToolConfig): { key?: string; issue?: SearchIssue } {
  const auth = searchEngines[id].auth
  if (auth === 'instance') return searchInstanceUrl(config.baseUrl) ? {} : { issue: 'invalid_url' }
  const value = config.apiKey?.trim()
  if (!value) return auth === 'required' ? { issue: 'missing_key' } : {}
  if (isModelApiKeyReferenceInvalid(value)) return { issue: 'invalid_key' }
  try {
    const key = resolveModelApiKey(config)
    return key && /^[\x21-\x7e]+$/.test(key) ? { key } : { issue: 'invalid_key' }
  } catch (error) {
    return { issue: missingModelApiKeyEnvironmentVariable(error) ? 'missing_variable' : 'env_unavailable' }
  }
}

export function searchToolIssues(tools: SearchTools): Partial<Record<SearchToolId, SearchIssue>> {
  const issues: Partial<Record<SearchToolId, SearchIssue>> = {}
  for (const id of searchToolIds) {
    const config = searchToolConfig(tools, id)
    if (!config.enabled) continue
    const { issue } = searchCredentials(id, config)
    if (issue) issues[id] = issue
  }
  return issues
}
