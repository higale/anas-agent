import { getModelProviderConfig } from './config/appConfig'
import { resolveModelApiKey } from './config/apiKeys'
import { modelListCacheFileName, normalizeModelList, readModelListCache, writeModelListCache } from './modelListCache'
import { normalizeUsageSettings } from '@shared/usageMeter'
import type { VolcengineCredentials } from '@shared/volcengine'
import { listAgentPlanModels } from './volcengineApi'
import { requireModelProtocol } from '@shared/modelConfig'
import { resolveModelListEndpoint } from '@shared/modelListEndpoint'
import type { ModelListRequest, ModelListResponse, ModelProviderConfig } from '@shared/types'

function modelListHeaders(endpoint: string, apiKey: string | undefined): Record<string, string> {
  if (!apiKey) return {}
  if (new URL(endpoint).hostname === 'api.anthropic.com') {
    return {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    }
  }
  return {
    Authorization: `Bearer ${apiKey}`
  }
}

type ModelListRequestRuntime = { endpoint: string; cacheCredential: string | undefined } & (
  | { volcengineCredentials: VolcengineCredentials }
  | { apiKey: string | undefined }
)

async function modelListRequestRuntime(request: ModelListRequest): Promise<ModelListRequestRuntime | { error: 'volcengine_config' }> {
  const existing = request.providerId === undefined ? undefined : await getModelProviderConfig(request.providerId)
  const provider: ModelProviderConfig = {
    id: existing?.id ?? 'model-list-request',
    name: request.name?.trim() || existing?.name || 'Model',
    protocol: requireModelProtocol(request.protocol, 'modelList.protocol'),
    baseUrl: request.baseUrl.trim(),
    modelListUrl: request.modelListUrl === undefined
      ? existing?.modelListUrl ?? ''
      : request.modelListUrl.trim(),
    apiKey: request.apiKey?.trim() || existing?.apiKey,
    parameters: existing?.parameters ?? {},
    models: existing?.models ?? []
  }
  if (!provider.baseUrl) throw new Error('Base URL is required.')
  const { url: endpoint, source } = resolveModelListEndpoint(provider)
  if (source === 'agentPlan') {
    const settings = normalizeUsageSettings(request.volcengineCredentials ?? existing?.usage, provider.baseUrl)
    const volcengineCredentials = {
      volcengineAccessKeyId: settings.volcengineAccessKeyId.trim(),
      volcengineSecretAccessKey: settings.volcengineSecretAccessKey.trim()
    }
    if (!volcengineCredentials.volcengineAccessKeyId || !volcengineCredentials.volcengineSecretAccessKey) return { error: 'volcengine_config' }
    return { endpoint, volcengineCredentials, cacheCredential: JSON.stringify(volcengineCredentials) }
  }
  const apiKey = resolveModelApiKey(provider)
  return { endpoint, apiKey, cacheCredential: apiKey }
}

function modelListItems(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (!value || typeof value !== 'object') return []
  const record = value as Record<string, unknown>
  if (Array.isArray(record.data)) return record.data
  return Array.isArray(record.models) ? record.models : []
}

function modelListItemId(value: unknown, catalog: 'tencent' | 'cohere' | 'standard'): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const model = value as Record<string, unknown>
  if (catalog === 'tencent' && model.status !== 'online') return undefined
  if (catalog === 'cohere' && model.is_deprecated === true) return undefined
  const id = catalog === 'cohere' ? model.name : model.id
  return typeof id === 'string' && id.trim().length > 0 ? id : undefined
}

export async function getCachedAvailableModels(request: ModelListRequest): Promise<ModelListResponse | null> {
  const runtime = await modelListRequestRuntime(request)
  if ('error' in runtime) return null
  const cache = await readModelListCache(runtime.endpoint, runtime.cacheCredential)
  return cache
    ? {
        models: cache.models
      }
    : null
}

async function requestModelList(runtime: ModelListRequestRuntime): Promise<string[]> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10000)
  try {
    if ('volcengineCredentials' in runtime) {
      return normalizeModelList(await listAgentPlanModels(runtime.volcengineCredentials, controller.signal))
    }
    const { endpoint, apiKey } = runtime
    const headers = modelListHeaders(endpoint, apiKey)
    const response = await fetch(endpoint, { headers, signal: controller.signal })
    const text = await response.text()
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 240)}`)
    // Tencent's public catalog includes unavailable models; only online entries are usable.
    const url = new URL(endpoint)
    const catalog = url.pathname.replace(/\/+$/, '') !== '/v1/models' ? 'standard'
      : ['tokenhub.tencentmaas.com', 'tokenhub-intl.tencentmaas.com'].includes(url.hostname) ? 'tencent'
        : url.origin === 'https://api.cohere.com' ? 'cohere' : 'standard'
    return normalizeModelList(modelListItems(JSON.parse(text))
      .map(item => modelListItemId(item, catalog)))
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw new Error('Model list request timed out.')
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

// Assign order before resolving provider settings, which can also finish out of order.
let nextRefreshId = 0
let activeRefreshes = 0
const cacheWrites = new Map<string, { latestId: number; pending: Promise<void> }>()

export async function fetchAvailableModels(request: ModelListRequest): Promise<ModelListResponse> {
  const id = ++nextRefreshId
  activeRefreshes++
  try {
    const runtime = await modelListRequestRuntime(request)
    if ('error' in runtime) throw new Error(runtime.error)
    const key = modelListCacheFileName(runtime.endpoint, runtime.cacheCredential)
    const writes = cacheWrites.get(key) ?? { latestId: id, pending: Promise.resolve() }
    writes.latestId = Math.max(writes.latestId, id)
    cacheWrites.set(key, writes)
    const models = await requestModelList(runtime)
    if (!models.length) throw new Error('No models were returned.')
    if (writes.latestId === id) {
      const published = writes.pending.then(() => {
        if (writes.latestId === id) return writeModelListCache(runtime.endpoint, runtime.cacheCredential, models)
      })
      writes.pending = published.catch(() => undefined)
      await published
    }
    return { models }
  } finally {
    // A still-resolving older refresh may yet resolve to any cached key.
    if (--activeRefreshes === 0) cacheWrites.clear()
  }
}
