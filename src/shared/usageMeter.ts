import { providerUrlForMatching } from './modelProviderUrl'
import type { VolcengineCredentials } from './volcengine'

export const manualUsageQueries = [
  { value: 'sub2api', label: 'Sub2API' },
  { value: 'newapi', label: 'New API' }
] as const
type ManualUsageProvider = typeof manualUsageQueries[number]['value']
export type UsageProvider = 'minimax' | 'deepseek' | 'moonshot' | 'kimi' | 'openrouter' | 'glm' | 'mimo' | 'stepfun' | 'tencent' | 'volcengine' | 'bailian' | 'vercel' | 'synthetic' | 'polza' | 'nanogpt' | ManualUsageProvider
export interface UsageEndpoint {
  provider: UsageProvider
  kind: string
  url?: string
  region?: string
  glmQuerySelectable?: boolean
  /** Companion query whose readings belong only in the details for this model route. */
  detailOnlyKind?: 'plan' | 'daily'
}

/** A self-hosted deployment must keep the original origin, including the port and any path prefix. */
export function manualUsageBaseUrl(baseUrl: string): string | undefined {
  if (!/^https?:\/\//i.test(baseUrl.trim())) return
  let url: URL
  try { url = new URL(baseUrl) } catch { return }
  if (url.username || url.password) return
  const path = url.pathname.replace(/\/+$/, '')
  return `${url.origin}${path}${path.endsWith('/v1') ? '' : '/v1'}`
}

/** Known routes always win. Never try a self-hosted query without a provider opt-in. */
export function usageEndpoint(baseUrl: string, glmQuery: UsageSettings['glmQuery'] = 'balance', manualQuery: UsageSettings['manualQuery'] = 'none'): UsageEndpoint | undefined {
  const known = automaticUsageEndpoint(baseUrl, glmQuery)
  if (known || manualQuery === 'none') return known
  const base = manualUsageBaseUrl(baseUrl)
  if (!base) return
  if (manualQuery === 'sub2api') return { provider: manualQuery, kind: 'usage', url: `${base}/usage` }
  if (manualQuery === 'newapi') return { provider: manualQuery, kind: 'billing', url: `${base}/dashboard/billing` }
}

function automaticUsageEndpoint(baseUrl: string, glmQuery: UsageSettings['glmQuery']): UsageEndpoint | undefined {
  const url = providerUrlForMatching(baseUrl)
  if (!url) return
  const host = url.hostname, path = url.pathname.replace(/\/+$/, '')
  if (url.origin === 'https://polza.ai' && ['/api', '/api/v1'].includes(path)) {
    return { provider: 'polza', kind: 'balance', url: 'https://polza.ai/api/v2/balance' }
  }
  if (url.origin === 'https://api.nano-gpt.com' && ['/api', '/api/v1', '/api/subscription/v1'].includes(path)) {
    return { provider: 'nanogpt', kind: 'balance', url: 'https://api.nano-gpt.com/api/check-balance',
      detailOnlyKind: path === '/api/subscription/v1' ? 'daily' : 'plan' }
  }
  if (url.origin === 'https://ai-gateway.vercel.sh' && ['', '/v1'].includes(path)) {
    return { provider: 'vercel', kind: 'credits', url: 'https://ai-gateway.vercel.sh/v1/credits' }
  }
  if (url.origin === 'https://api.synthetic.new' && ['/openai/v1', '/v1', '/anthropic'].includes(path)) {
    return { provider: 'synthetic', kind: 'plan', url: 'https://api.synthetic.new/v2/quotas' }
  }
  if (['api.minimax.cn', 'api.minimax.io', 'www.minimax.cn', 'www.minimax.io'].includes(host)) {
    if (!['', '/v1', '/anthropic'].includes(path)) return
    const api = host.endsWith('.io') ? 'api.minimax.io' : 'api.minimax.cn'
    return { provider: 'minimax', kind: 'plan', url: `https://${api}/backend/account/token_plan/remains_percent` }
  }
  if (host === 'api.deepseek.com' && ['', '/v1', '/anthropic'].includes(path)) return { provider: 'deepseek', kind: 'balance', url: 'https://api.deepseek.com/user/balance' }
  if (['api.moonshot.cn', 'api.moonshot.ai'].includes(host) && ['', '/v1', '/anthropic'].includes(path)) return { provider: 'moonshot', kind: 'balance', url: `https://${host}/v1/users/me/balance` }
  if (['https://api.kimi.com', 'https://api.kimi.ai'].includes(url.origin) && ['/coding', '/coding/v1'].includes(path)) {
    return { provider: 'kimi', kind: 'plan', url: `${url.origin}/coding/v1/usages` }
  }
  if (host === 'openrouter.ai' && ['/api/v1', '/api'].includes(path)) return { provider: 'openrouter', kind: 'key', url: 'https://openrouter.ai/api/v1/key' }
  if (['open.bigmodel.cn', 'api.z.ai'].includes(host)) {
    const domestic = host === 'open.bigmodel.cn'
    const shared = domestic && ['/api/v1', '/api/anthropic'].includes(path)
    if ((domestic && path === '/api/paas/v4') || (shared && glmQuery === 'balance')) {
      return { provider: 'glm', kind: 'balance', glmQuerySelectable: shared, url: `https://${host}/api/biz/account/query-customer-account-report` }
    }
    if (shared || path === '/api/coding/paas/v4' || (!domestic && path === '/api/anthropic')) {
      return { provider: 'glm', kind: 'plan', glmQuerySelectable: shared, url: `https://${host}/api/monitor/usage/quota/limit` }
    }
  }
  if (['api.xiaomimimo.com', 'token-plan-cn.xiaomimimo.com', 'token-plan-sgp.xiaomimimo.com', 'token-plan-ams.xiaomimimo.com'].includes(host) && ['/v1', '/anthropic'].includes(path)) {
    const kind = host === 'api.xiaomimimo.com' ? 'balance' : 'plan'
    return { provider: 'mimo', kind, url: `https://${host}/v1/platform/${kind === 'plan' ? 'token_plan' : 'balance'}` }
  }
  if (url.origin === 'https://api.stepfun.com') {
    if (['', '/v1'].includes(path)) return { provider: 'stepfun', kind: 'balance', url: 'https://api.stepfun.com/v1/accounts' }
    if (['/step_plan', '/step_plan/v1'].includes(path)) return { provider: 'stepfun', kind: 'plan', url: 'https://api.stepfun.com/step_plan/v1/usage' }
  }
  if (url.origin === 'https://ark.cn-beijing.volces.com') {
    if (['/api/v3', '/api/compatible'].includes(path)) return { provider: 'volcengine', kind: 'usage' }
    if (['/api/plan/v3', '/api/plan'].includes(path)) return { provider: 'volcengine', kind: 'plan' }
    if (['/api/coding/v3', '/api/coding'].includes(path)) return { provider: 'volcengine', kind: 'coding' }
  }
  if (['tokenhub.tencentmaas.com', 'tokenhub-intl.tencentmaas.com'].includes(host)) {
    const region = host.includes('-intl.') ? 'ap-singapore' : 'ap-guangzhou'
    if (['', '/v1'].includes(path)) return { provider: 'tencent', kind: 'usage', region }
    if (['/plan/v3', '/plan/anthropic'].includes(path)) return { provider: 'tencent', kind: 'plan', region }
  }
  if (host === 'api.lkeap.cloud.tencent.com' && ['/coding/v3', '/coding/anthropic'].includes(path)) return { provider: 'tencent', kind: 'balance', region: 'ap-guangzhou' }
  if (host === 'dashscope.aliyuncs.com' && ['/compatible-mode/v1', '/apps/anthropic'].includes(path)) return { provider: 'bailian', kind: 'usage', region: 'cn-beijing' }
  if (host === 'token-plan.cn-beijing.maas.aliyuncs.com' && ['/compatible-mode/v1', '/v1', '/apps/anthropic'].includes(path)) return { provider: 'bailian', kind: 'plan', region: 'cn-beijing' }
  // Only the Beijing gateways share the existing Bailian RAM queries.
  if (path === '/compatible-mode/v1' || path === '/apps/anthropic') {
    if (url.origin === 'https://maas.qianwenaiapi.com') return { provider: 'bailian', kind: 'usage', region: 'cn-beijing' }
    if (url.origin === 'https://token-plan.maas.qianwenaiapi.com') return { provider: 'bailian', kind: 'plan', region: 'cn-beijing' }
  }
}

export interface UsageSettings extends VolcengineCredentials {
  enabled: boolean
  manualQuery: 'none' | ManualUsageProvider
  glmQuery: 'balance' | 'plan'
  tencentSecretId: string
  tencentSecretKey: string
  tencentShowBalance: boolean
  volcengineShowBalance: boolean
  bailianAccessKeyId: string
  bailianAccessKeySecret: string
  bailianShowBalance: boolean
}
export const usageCredentialKeys = ['tencentSecretId', 'tencentSecretKey', 'volcengineAccessKeyId', 'volcengineSecretAccessKey', 'bailianAccessKeyId', 'bailianAccessKeySecret'] as const
export function normalizeUsageSettings(value: unknown, baseUrl: string): UsageSettings {
  if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value))) throw new Error('Invalid usage settings.')
  const raw = (value ?? {}) as Partial<UsageSettings>
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') throw new Error('Invalid usage enabled setting.')
  if (raw.manualQuery !== undefined && raw.manualQuery !== 'none' && !manualUsageQueries.some(query => query.value === raw.manualQuery)) throw new Error('Invalid manual usage query.')
  if (raw.glmQuery !== undefined && !['balance', 'plan'].includes(raw.glmQuery)) throw new Error('Invalid GLM usage query.')
  if (raw.bailianShowBalance !== undefined && typeof raw.bailianShowBalance !== 'boolean') throw new Error('Invalid Bailian balance setting.')
  if (raw.tencentShowBalance !== undefined && typeof raw.tencentShowBalance !== 'boolean') throw new Error('Invalid Tencent balance setting.')
  if (raw.volcengineShowBalance !== undefined && typeof raw.volcengineShowBalance !== 'boolean') throw new Error('Invalid Volcengine balance setting.')
  const endpoint = usageEndpoint(baseUrl, raw.glmQuery, raw.manualQuery)
  const result: UsageSettings = { enabled: Boolean(endpoint) && raw.enabled !== false,
    manualQuery: endpoint && endpoint.provider === raw.manualQuery ? endpoint.provider : 'none',
    glmQuery: raw.glmQuery ?? 'balance',
    tencentSecretId: '', tencentSecretKey: '', tencentShowBalance: raw.tencentShowBalance ?? true,
    volcengineAccessKeyId: '', volcengineSecretAccessKey: '', volcengineShowBalance: raw.volcengineShowBalance ?? true,
    bailianAccessKeyId: '', bailianAccessKeySecret: '', bailianShowBalance: raw.bailianShowBalance ?? false }
  for (const key of usageCredentialKeys) {
    if (raw[key] !== undefined && (typeof raw[key] !== 'string' || raw[key].length > 256)) throw new Error('Invalid usage credentials.')
    result[key] = raw[key] ?? ''
  }
  return result
}
export function changeUsageEndpoint(settings: UsageSettings | undefined, previous: string, next: string): UsageSettings {
  const value = normalizeUsageSettings(settings, previous)
  const before = usageEndpoint(previous, value.glmQuery, value.manualQuery)
  if (value.manualQuery !== 'none' && manualUsageBaseUrl(previous) !== manualUsageBaseUrl(next)) value.manualQuery = 'none'
  const after = usageEndpoint(next, value.glmQuery, value.manualQuery)
  return normalizeUsageSettings({ ...value, enabled: !after ? false : !before || before.provider !== after.provider || before.kind !== after.kind ? true : value.enabled }, next)
}

export interface UsageLine {
  label: string
  compactLabel: string
  /** Only plan quotas have no role. Other readings stay out of the rings. */
  compactRole?: 'balance' | 'limit' | 'spend' | 'tokens' | 'detail'
  compactValue?: string
  value: string
  progress?: number
  /** A reported plan state, such as expiry or exhaustion, that prevents use. */
  planUnavailable?: boolean
  description?: string
  breakdown?: { label: string; value: string; compactSpendLabel?: string }[]
}

const compactCount = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 })
export function compactTokenReading(tokens: number) {
  return { compactRole: 'tokens' as const, compactLabel: '', compactValue: compactCount.format(tokens) }
}
export interface UsageContent {
  title: string
  lines: UsageLine[]
  notes?: string[]
  emptyLabel?: string
  notice?: string
  error?: string
  stale?: boolean
  updatedAt?: number
  configurationRequired?: boolean
}
export interface UsageApi {
  read(modelId: string, refresh?: boolean, presentationOnly?: boolean): Promise<UsageContent | null>
}
