import { createHash, createHmac, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { UsageSettings } from '@shared/usageMeter'
import { requestJson } from './http'

export const bailianApi = {
  identity: 'zeldaEasy.cornerstone-portal.cs-console.loginInfo',
  planKey: 'zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/api-keys/getKeyByUid',
  usage: 'zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage',
  subscription: 'zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/subscription',
  keys: 'zeldaEasy.bailian-dash-workspace.api-key.listApiKeys4Agent',
  key: 'zeldaEasy.bailian-dash-workspace.api-key.getApiKey',
  free: 'zeldaEasy.bailian-commerce.freeTrial.queryFreeTierQuota'
}

type BailianRequest = { action: 'GenerateCLIAccessToken' } | { action: 'GetModelUsageOverview'; params: Record<string, string> }
export function signBailianRequest(id: string, secret: string, request: BailianRequest, now = new Date(), nonce: string = randomUUID()) {
  const overview = request.action === 'GetModelUsageOverview'
  const method = overview ? 'GET' : 'POST'
  const path = overview ? '/modelstudio/model-usage/overview' : '/modelstudio/cli/generateAccessToken'
  const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())
  const query = overview ? Object.keys(request.params).sort().map(key => `${encode(key)}=${encode(request.params[key])}`).join('&') : ''
  const hash = (value: string) => createHash('sha256').update(value).digest('hex')
  const headers: Record<string, string> = {
    host: 'modelstudio.cn-beijing.aliyuncs.com', 'content-type': 'application/json',
    'x-acs-action': request.action, 'x-acs-version': '2026-02-10',
    'x-acs-date': now.toISOString().replace(/\.\d{3}Z$/, 'Z'), 'x-acs-signature-nonce': nonce, 'x-acs-content-sha256': hash('')
  }
  const names = Object.keys(headers).sort()
  const canonical = [method, path, query, names.map(name => `${name}:${headers[name]}\n`).join(''), names.join(';'), hash('')].join('\n')
  const signature = createHmac('sha256', secret).update(`ACS3-HMAC-SHA256\n${hash(canonical)}`).digest('hex')
  headers.Authorization = `ACS3-HMAC-SHA256 Credential=${id},SignedHeaders=${names.join(';')},Signature=${signature}`
  return { url: `https://${headers.host}${path}${query ? '?' + query : ''}`, init: { method, headers, body: overview ? undefined : '' } }
}

function scopeId(value: unknown): string {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  throw new Error('response')
}

function overviewParams(key: { id: string; workspace: string }) {
  // The API accepts inclusive hour buckets in Beijing time.
  const hour = 3_600_000
  const beijingHour = (ms: number) => new Date(ms + 8 * hour).toISOString().slice(0, 13).replace('T', ' ')
  const now = Date.now()
  const period = { start: beijingHour(now - (7 * 24 - 1) * hour), end: beijingHour(now) }
  const dimensions = [
    { code: 'API_KEY_ID', values: [key.id], selectType: 'IN' },
    { code: 'WORKSPACE_ID', values: [key.workspace], selectType: 'IN' },
    { code: 'INFERENCE_TYPE', values: ['online'], selectType: 'IN' }
  ]
  return {
    locale: 'zh-CN', granularity: 'HOUR', timePeriod: JSON.stringify(period),
    groupBy: JSON.stringify([{ code: 'AMOUNT_TYPE' }]), filter: JSON.stringify({ dimensions }), zeroFilter: 'true'
  }
}

const count = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]).pipe(z.int().nonnegative())
const metrics = z.array(z.object({ metricCode: z.string().min(1), value: z.unknown().optional(), groups: z.unknown().optional() }))
const tokenGroups = z.array(z.object({ key: z.string(), value: count })).nonempty()

function tokenBreakdown(groups: unknown, total: number) {
  const parsed = tokenGroups.safeParse(groups)
  if (!parsed.success) return
  // Context-length tiers and untiered amounts can coexist for the same key.
  const seen = new Set<string>()
  let cached: number | undefined, uncached: number | undefined, output: number | undefined
  for (const { key, value } of parsed.data) {
    if (seen.has(key)) return
    seen.add(key)
    const kind = key.replace(/^context_[\da-z.-]+_/, '')
    if (kind === 'input_token_cache') cached = (cached ?? 0) + value
    else if (kind === 'input_token') uncached = (uncached ?? 0) + value
    else if (kind === 'output_token') output = (output ?? 0) + value
    else return
  }
  if ((cached ?? 0) + (uncached ?? 0) + (output ?? 0) !== total) return
  return { cached, uncached, output }
}

function parseOverview(value: unknown) {
  const parsed = metrics.safeParse(value)
  if (!parsed.success) throw new Error('response')
  const metric = (code: string) => {
    const rows = parsed.data.filter(item => item.metricCode === code)
    if (!rows.length) return
    const amount = count.safeParse(rows[0].value)
    if (rows.length !== 1 || !amount.success) throw new Error('response')
    return { amount: amount.data, groups: rows[0].groups }
  }
  const tokens = metric('TOKEN')
  return {
    calls: metric('MODEL_USAGE_CALL_COUNT')?.amount, images: metric('IMAGE_COUNT')?.amount,
    tokens: tokens?.amount, breakdown: tokens && tokenBreakdown(tokens.groups, tokens.amount)
  }
}

export type BailianOverview = ReturnType<typeof parseOverview>

function freeQuotas(data: unknown, model: string) {
  const parsed = z.object({ freeTierQuotas: z.array(z.object({
    model: z.string(), quotaStatus: z.string().optional(), quotaTotal: z.unknown().optional(), quotaValidityPeriod: z.unknown().optional()
  })) }).safeParse(data)
  if (!parsed.success) throw new Error('response')
  return parsed.data.freeTierQuotas
    .filter(row => row.model === model && row.quotaStatus === 'VALID' && row.quotaTotal != null)
    .map(({ quotaTotal, quotaValidityPeriod }) => {
      const expiry = quotaValidityPeriod ?? 0
      if (typeof quotaTotal !== 'number' || !Number.isFinite(quotaTotal) || quotaTotal < 0 ||
          typeof expiry !== 'number' || !Number.isFinite(expiry) || expiry < 0 || expiry > 8.64e15) throw new Error('response')
      return { quotaTotal, expiry }
    })
}

async function readPart<T>(signal: AbortSignal, timeoutMs: number, read: (partSignal: AbortSignal) => Promise<T>) {
  const timeout = AbortSignal.timeout(timeoutMs)
  try {
    const value = await read(AbortSignal.any([signal, timeout]))
    timeout.throwIfAborted()
    return { value }
  } catch (error) {
    signal.throwIfAborted()
    if (timeout.aborted) return { error: 'timeout' }
    const code = error instanceof Error ? error.message : ''
    if (code === 'auth') return { error: 'bailian_permission' }
    return { error: /^(bailian_[a-z_]+|response|rate)$/.test(code) ? code : 'network' }
  }
}

function failure(value: unknown): Error {
  const text = JSON.stringify(value)
  if (/NotLogined/i.test(text)) return new Error('bailian_expired')
  if (/Team.NotAuthorised/i.test(text)) return new Error('bailian_member')
  if (/AuthorityPolicies.NoPermission/i.test(text)) return new Error(/智能体.?操作/.test(text) ? 'bailian_agent_permission' : 'bailian_permission')
  if (/NoPermission|Forbidden|NotAuthorized|AccessDenied/i.test(text)) return new Error('bailian_permission')
  return new Error('response')
}
export function unwrapBailian(value: any): any {
  let data = value
  for (let depth = 0; depth < 8 && data && typeof data === 'object'; depth++) {
    if (data.success === false || data.failed === true || data.successResponse === false) throw failure(data)
    if (data.ret !== undefined && (!Array.isArray(data.ret) || !data.ret.every((item: unknown) => typeof item === 'string' && item.startsWith('SUCCESS')))) throw failure(data)
    if (data.Code || data.code && ![200, '200', 'SUCCESS'].includes(data.code)) throw failure(data)
    if (data.DataV2 !== undefined) { data = data.DataV2; continue }
    if (data.data !== undefined) { data = data.data; continue }
    return data
  }
  throw new Error('response')
}
export function maskedMatch(mask: unknown, key: string): boolean {
  if (typeof mask !== 'string') return false
  const match = /^(sk-sp-[^*…]+)\*+([^*…]+)$/.exec(mask)
  return Boolean(match && match[1].length >= 15 && match[2].length >= 15 && key.length > match[1].length + match[2].length && key.startsWith(match[1]) && key.endsWith(match[2]))
}

/** One client per provider context. Resetting that context aborts all work and discards this token. */
export function createBailianClient(settings: UsageSettings) {
  const id = settings.bailianAccessKeyId.trim(), secret = settings.bailianAccessKeySecret.trim()
  let token: { value: string; until: number } | undefined
  let pending: Promise<string> | undefined
  function requestApi(request: BailianRequest, signal: AbortSignal) {
    const { url, init } = signBailianRequest(id, secret, request)
    return requestJson(url, { ...init, signal })
  }
  async function readOverview(key: { id: string; workspace: string }, signal: AbortSignal) {
    try {
      const result = await requestApi({ action: 'GetModelUsageOverview', params: overviewParams(key) }, signal)
      if (result?.success !== true) throw failure(result)
      return parseOverview(result.data?.metrics)
    } catch (error) {
      if (error instanceof Error && (error.message === 'auth' || error.message === 'bailian_permission')) throw new Error('bailian_usage_permission')
      throw error
    }
  }
  async function getToken(signal: AbortSignal): Promise<string> {
    if (!id || !secret) throw new Error('bailian_config')
    if (token && token.until > Date.now()) return token.value
    pending ??= requestApi({ action: 'GenerateCLIAccessToken' }, signal)
      .then(data => {
        if (typeof data.cliAccessToken !== 'string' || !data.cliAccessToken) throw new Error('bailian_token')
        token = { value: data.cliAccessToken, until: Date.now() + 5 * 60_000 }
        return token.value
      }).catch(() => { throw new Error('bailian_token') }).finally(() => { pending = undefined })
    return pending
  }
  async function call(api: string, data: Record<string, unknown>, signal: AbortSignal): Promise<any> {
    for (let attempt = 0; ; attempt++) {
      const bearer = await getToken(signal)
      try {
        return unwrapBailian(await requestJson(`https://bailian-cs.console.aliyun.com/cli/api.json?action=BroadScopeAspnGateway&product=sfm_bailian&api=${encodeURIComponent(api)}`, {
          method: 'POST', signal, headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ region: 'cn-beijing', params: JSON.stringify({ Api: api, V: '1.0', Data: {
            ...data, cornerstoneParam: { protocol: 'V2', console: 'ONE_CONSOLE', productCode: 'p_efm', switchUserType: 3, consoleSite: 'BAILIAN_ALIYUN' }
          } }) }).toString()
        }))
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'bailian_expired' || attempt !== 0) throw error
        if (token?.value === bearer) token = undefined
      }
    }
  }
  async function identity(signal: AbortSignal) {
    const info = await call(bailianApi.identity, {}, signal)
    if (info.loginStatus !== 'ALIYUN_LOGINED') throw new Error('bailian_expired')
    if (!info.aliyun || typeof info.aliyun.uid !== 'string' || !info.aliyun.uid) throw new Error('response')
    return { uid: info.aliyun.uid, parentUid: info.aliyun.parentUid, name: info.aliyun.nickName || info.aliyun.userName || info.aliyun.uid }
  }
  async function read(model: { baseUrl: string; apiKey: string; model: string }, signal: AbortSignal, deadline: number) {
    if (!model.apiKey || model.apiKey.includes('*')) throw new Error('auth')
    const plan = new URL(model.baseUrl).hostname.startsWith('token-plan.')
    if (plan !== model.apiKey.startsWith('sk-sp-')) throw new Error('bailian_key_type')
    const user = await identity(signal)
    let result: any
    if (plan) {
      const key = await call(bailianApi.planKey, {}, signal)
      if (!key.key_id || !maskedMatch(key.mask_apikey, model.apiKey)) throw new Error('bailian_mismatch')
      const [usage, subscription] = await Promise.all([
        call(bailianApi.usage, {}, signal), call(bailianApi.subscription, { queryInstanceInfoRequest: {} }, signal)
      ])
      if (Array.isArray(usage) || Array.isArray(subscription)) throw new Error('response')
      result = { plan, usage, subscription }
    } else {
      let keyInfo: { id: string; workspace: string; workspaceName?: string } | undefined
      for (let pageNo = 1; pageNo <= 50; pageNo++) {
        const page = await call(bailianApi.keys, { pageNo, pageSize: 50 }, signal)
        if (!Array.isArray(page.items) || !Number.isSafeInteger(page.total) || page.total < 0) throw new Error('response')
        for (const item of page.items) {
          if (typeof item.key !== 'string') throw new Error('response')
          const parts = item.key.split(/\*+/)
          if (!(parts.length === 1 ? item.key === model.apiKey : parts.length === 2 && parts.every(Boolean) && model.apiKey.startsWith(parts[0]) && model.apiKey.endsWith(parts[1]))) continue
          const detail = await call(bailianApi.key, { reqDTO: { id: item.id }, _params: { apiKeyId: item.id } }, signal)
          if (typeof detail.key !== 'string' || detail.key.includes('*') || detail.key !== model.apiKey) continue
          if (detail.blocked || item.deleted) throw new Error('bailian_disabled')
          keyInfo = { id: scopeId(detail.id), workspace: scopeId(detail.workspace_id), workspaceName: detail.workspace_name }
          break
        }
        if (keyInfo || pageNo * 50 >= page.total) break
        if (!page.items.length || pageNo === 50) throw new Error('response')
      }
      if (!keyInfo) throw new Error('bailian_mismatch')
      // Reserve time for the final identity check even after a slow, paginated key lookup.
      const remaining = deadline - performance.now()
      const reserve = Math.min(3_000, remaining / 2)
      const timeoutMs = Math.floor(Math.min(15_000, remaining - reserve))
      if (timeoutMs <= 0) throw new Error('timeout')
      const [free, stats] = await Promise.all([
        readPart(signal, timeoutMs, async partSignal => freeQuotas(await call(bailianApi.free, {
          queryFreeTierQuotaRequest: { models: [model.model] }
        }, partSignal), model.model)),
        readPart(signal, timeoutMs, partSignal => readOverview(keyInfo, partSignal))
      ])
      result = { plan, keyInfo, free: free.value, stats: stats.value, freeError: free.error, statsError: stats.error }
    }
    signal.throwIfAborted()
    const after = await identity(signal)
    if (after.uid !== user.uid || after.parentUid !== user.parentUid) throw new Error('bailian_mismatch')
    return { ...result, user }
  }
  return { read, call }
}
