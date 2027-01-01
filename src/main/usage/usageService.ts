import { createHash } from 'node:crypto'
import { manualUsageQueries, normalizeUsageSettings, usageEndpoint, type UsageContent, type UsageEndpoint, type UsageSettings } from '@shared/usageMeter'
import { requestJson } from './http'
import * as parsers from './parsers'
import * as tencent from './tencent'
import * as volcengine from './volcengine'
import { createBailianClient } from './bailian'
import { bailianBrand, parseBailian } from './bailianPresentation'
import { aliyunBalanceLine, queryAliyunBalance } from './aliyunBalance'
import { parseStepFunBalance, parseStepPlan } from './stepfun'
import { parseKimiCode } from './kimi'
import { parseSub2Api } from './sub2api'
import { parseNewApi } from './newApi'
import { parseNanoBalance, parseNanoDaily, parseNanoPlan, parsePolzaBalance, parsePolzaKey } from './gatewayUsage'

export interface UsageModel { id: string; providerId: string; model: string; baseUrl: string; apiKey?: string; usage?: UsageSettings }
const errors: Record<string, [string, string]> = {
  auth: ['请检查当前模型的 API Key。', 'Check the current model API key.'],
  rate: ['查询受到限流，请稍后刷新。', 'Rate limited. Try again later.'],
  network: ['用量查询失败，请稍后刷新。', 'Usage query failed. Try again later.'],
  connect_timeout: ['连接用量接口超时，请检查网络后重试。', 'Connection to the usage service timed out. Check your network and retry.'],
  response: ['无法识别用量数据，请稍后重试或更新 Anas。', 'Unrecognized usage data. Retry later or update Anas.'],
  timeout: ['用量查询超时，请稍后刷新。', 'Usage query timed out. Try again later.'],
  quota: ['套餐未返回通用额度。', 'The plan returned no general quota.'],
  glm_plan: ['当前账户未开通 GLM Coding Plan。', 'This account has no GLM Coding Plan.'],
  glm_quota: ['GLM Coding Plan 未返回可识别的额度。', 'No recognized GLM Coding Plan quota returned.'],
  tencent_config: ['请在模型设置的用量设置中填写 SecretId 和 SecretKey。', 'Enter SecretId and SecretKey in the model usage settings.'],
  tencent_auth: ['腾讯查询凭据无效，请检查 SecretId 和 SecretKey。', 'Check the Tencent SecretId and SecretKey.'],
  tencent_permission: ['腾讯查询权限不足，请检查云账户授权。', 'Check the Tencent cloud account permissions.'],
  tencent_root_only: [tencent.errors.zh.tencent_root_only, tencent.errors.en.tencent_root_only],
  tencent_pending: [tencent.errors.zh.tencent_pending, tencent.errors.en.tencent_pending],
  volcengine_config: ['请在用量查询设置中填写火山引擎 AccessKeyID 和 SecretAccessKey。', 'Enter the Volcengine AccessKeyID and SecretAccessKey in usage settings.'],
  volcengine_clock: ['火山引擎请求签名时间异常，请同步系统时间后重试。', 'Volcengine rejected the request timestamp. Sync your system clock and retry.'],
  volcengine_auth: ['请检查火山引擎访问密钥是否有效。', 'Check that your Volcengine access key is valid.'],
  bailian_config: ['请在模型设置的用量设置中填写 AccessKey ID 和 Secret。', 'Enter AccessKey ID and Secret in the model usage settings.'],
  bailian_token: ['百炼临时令牌获取失败，请检查 RAM AccessKey 及其阿里云 API 权限。', 'Could not obtain a Bailian token. Check the RAM AccessKey and Alibaba Cloud API permissions.'],
  bailian_member: ['请在百炼“账号管理”添加此 RAM 用户，再到“权限管理”配置北京业务空间权限。', 'Add this RAM user in Bailian Account Management, then configure Beijing workspace permissions in Permission Management.'],
  bailian_agent_permission: ['请在百炼“权限管理”中选择业务空间，同时勾选“智能体-操作”和“API-Key”两项权限。', 'In Bailian Permission Management, select the workspace and check both “Agent operations” (智能体-操作) and “API-Key”.'],
  bailian_permission: ['百炼查询权限不足，请检查用户授权，确认业务空间已授予“智能体-操作”和“API-Key”两项权限。', 'Check the Bailian user’s permissions. Make sure the workspace grants both “Agent operations” (智能体-操作) and “API-Key”.'],
  bailian_usage_permission: ['无法查询按量用量，请检查 RAM 用户的 modelstudio:GetModelUsageOverview 权限。', 'Could not query pay-as-you-go usage. Check the RAM user’s modelstudio:GetModelUsageOverview permission.'],
  bailian_expired: ['百炼临时令牌失效，请刷新或检查查询凭据。', 'Bailian token expired. Refresh or check the credentials.'],
  bailian_mismatch: ['当前模型 API Key 与查询账户不匹配，或查询账户无权读取完整 Key。', 'The model API key does not match the query account, or the account cannot read its full key.'],
  bailian_disabled: ['当前模型 API Key 已停用。', 'The model API key is disabled.'],
  bailian_key_type: ['当前 API Key 类型与 API 地址不匹配。', 'The API key type does not match this endpoint.'],
  bailian_balance_permission: ['阿里云余额查询无权限或凭据无效，请检查 RAM AccessKey 及 AliyunBSSReadOnlyAccess 权限。', 'Alibaba Cloud balance access was denied. Check the RAM AccessKey and AliyunBSSReadOnlyAccess permission.'],
  bailian_balance_failed: ['阿里云余额查询失败，请刷新重试。', 'Could not query the Alibaba Cloud balance. Refresh to retry.'],
  bailian_balance_timeout: ['阿里云余额查询超时，请刷新重试。', 'Alibaba Cloud balance query timed out. Refresh to retry.']
}

function errorCode(error: unknown): string {
  if (!(error instanceof Error)) return 'network'
  if (Object.hasOwn(errors, error.message)) return error.message
  // Node fetch can time out establishing a connection before our request deadline.
  const cause = error.cause
  if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'UND_ERR_CONNECT_TIMEOUT') return 'connect_timeout'
  return 'network'
}

interface UsageQuery extends UsageEndpoint { day?: string }
const utcDay = () => new Date().toISOString().slice(0, 10)

function presentation(endpoint: UsageQuery, data: any, model: UsageModel, language: string): UsageContent {
  const zh = language.startsWith('zh')
  const host = new URL(model.baseUrl).hostname
  let title = '', parsed: Partial<UsageContent> = {}
  switch (endpoint.provider) {
    case 'bailian': {
      const content: UsageContent = data.usage ? parseBailian(data.usage, language, model) : { title: bailianBrand(model.baseUrl, language), lines: [] }
      if (data.balance) content.lines.unshift(aliyunBalanceLine(data.balance, language))
      const failures: string[] = []
      const addError = (code?: string, label?: string) => {
        if (!code) return
        const message = (errors[code] ?? errors.network)[zh ? 0 : 1]
        failures.push(label ? `${label}: ${message}` : message)
        if (/^(auth|bailian_)/.test(code)) content.configurationRequired = true
      }
      addError(data.usageError)
      addError(data.usage?.freeError, zh ? '免费额度' : 'Free quota')
      addError(data.usage?.statsError, zh ? '在线用量' : 'Online usage')
      addError(data.balanceError)
      if (failures.length) content.error = failures.join('\n')
      // A balance or an alert replaces the empty state, but the plan still lacks quota data.
      if (content.emptyLabel && (content.lines.length || content.error || content.notice)) {
        content.notes = [...(content.notes ?? []), content.emptyLabel]
        delete content.emptyLabel
      }
      return content
    }
    case 'stepfun': return endpoint.kind === 'plan' ? parseStepPlan(data, language) : parseStepFunBalance(data, language)
    case 'polza': return endpoint.kind === 'key' ? parsePolzaKey(data, language) : parsePolzaBalance(data, language)
    case 'nanogpt':
      if (endpoint.day) return parseNanoDaily(data, language, endpoint.day)
      return endpoint.kind === 'plan' ? parseNanoPlan(data, language) : parseNanoBalance(data, language)
    case 'kimi': return parseKimiCode(data, language)
    case 'sub2api': return parseSub2Api(data, language)
    case 'newapi': return parseNewApi(data, language)
    case 'vercel': return parsers.parseVercel(data, language)
    case 'synthetic': return parsers.parseSynthetic(data, language)
    case 'tencent': title = tencent.title(endpoint.kind); parsed = tencent.parse(data, language); break
    case 'volcengine': return volcengine.parse(data, language)
    case 'minimax': title = 'MiniMax M Plan'; parsed = parsers.parseQuota(data, language); break
    case 'deepseek': title = `DeepSeek ${zh ? '余额' : 'Balance'}`; parsed = parsers.parseBalance(data, language); break
    case 'moonshot': title = `Moonshot ${zh ? '余额' : 'Balance'}`; parsed = parsers.parseMoonshot(data, language, host.endsWith('.cn') ? 'CNY' : 'USD'); break
    case 'openrouter':
      if (endpoint.kind === 'credits') return parsers.parseOpenRouterCredits(data, language)
      title = 'OpenRouter'; parsed = parsers.parseOpenRouter(data, language); break
    case 'glm': title = `${host === 'api.z.ai' ? 'Z.ai' : 'GLM'} ${endpoint.kind === 'plan' ? 'Coding Plan' : zh ? '余额' : 'Balance'}`; parsed = endpoint.kind === 'plan' ? parsers.parseGlmQuota(data, language) : parsers.parseGlmBalance(data, language); break
    case 'mimo':
      if (endpoint.day) return parsers.parseMimoDaily(data, language, endpoint.day)
      title = endpoint.kind === 'plan' ? 'MiMo Token Plan' : 'MiMo'
      parsed = endpoint.kind === 'plan' ? parsers.parseMimoQuota(data, language) : parsers.parseMimoBalance(data, language)
      break
  }
  return { title, lines: [], ...parsed }
}

function queries(baseUrl: string, settings: UsageSettings): UsageQuery[] {
  const endpoint = usageEndpoint(baseUrl, settings.glmQuery, settings.manualQuery)
  if (!endpoint || !settings.enabled) return []
  if (endpoint.provider === 'tencent' && !settings.tencentShowBalance && endpoint.kind === 'balance') return []
  if (endpoint.provider === 'volcengine') {
    const primary = endpoint.kind === 'usage' ? { ...endpoint, day: volcengine.beijingDay() } : endpoint
    return settings.volcengineShowBalance ? [primary, { provider: 'volcengine', kind: 'balance' }] : [primary]
  }
  if (endpoint.provider === 'openrouter') return [endpoint, { provider: 'openrouter', kind: 'credits', url: 'https://openrouter.ai/api/v1/credits' }]
  if (endpoint.provider === 'polza') return [endpoint, { provider: 'polza', kind: 'key', url: 'https://polza.ai/api/v1/key' }]
  if (endpoint.provider === 'nanogpt') {
    const day = utcDay()
    return [endpoint,
      { provider: 'nanogpt', kind: 'plan', url: 'https://api.nano-gpt.com/api/subscription/v1/usage' },
      { provider: 'nanogpt', kind: 'daily', day, url: `https://api.nano-gpt.com/api/v1/usage?from=${day}&to=${day}&group_by=day` }
    ]
  }
  if (endpoint.provider === 'mimo' && endpoint.kind === 'balance') {
    const day = utcDay()
    return [endpoint, { provider: 'mimo', kind: 'daily', day, url: `https://api.xiaomimimo.com/v1/platform/usage/daily?start_date=${day}&end_date=${day}` }]
  }
  return [endpoint]
}

function notices(...messages: (string | undefined)[]) {
  return [...new Set(messages.filter(Boolean))].join('\n') || undefined
}

interface UsagePart { endpoint: UsageQuery; content: UsageContent }

function displayUsage(parts: UsagePart[], route: UsageEndpoint, language: string): UsageContent {
  const zh = language.startsWith('zh')
  const [{ endpoint, content: primary }] = parts
  // The current route matters even when PAYG and subscription endpoints share a cache.
  const payg = route.kind !== 'plan' && route.kind !== 'coding' && route.detailOnlyKind !== 'daily'
  const balanceReady = payg && parts.some(({ content }) =>
    !content.stale && content.lines.some(line => line.compactRole === 'balance'))
  if (parts.length === 1) {
    if (!balanceReady || !primary.error) return primary
    return { ...primary, error: undefined, notes: [...(primary.notes ?? []), ...primary.error.split('\n')] }
  }
  const titles: Partial<Record<UsageEndpoint['provider'], string>> = { openrouter: 'OpenRouter', mimo: 'MiMo', polza: 'Polza AI', nanogpt: 'NanoGPT' }
  const title = titles[endpoint.provider] ?? primary.title
  const labels: Record<string, string> = {
    balance: zh ? '账户余额' : 'Account balance',
    key: zh ? '密钥额度' : 'Key limit',
    credits: zh ? '账户积分' : 'Account credits',
    plan: zh ? '套餐额度' : 'Subscription quota',
    coding: zh ? '套餐状态' : 'Subscription status',
    usage: zh ? '推理用量' : 'Inference usage',
    daily: zh ? '今日消费' : 'Daily spend'
  }
  const messages = parts.map(({ content }) => content.notice)
  if (parts.every(({ content }) => content.configurationRequired)) return { ...primary, title, notice: notices(...messages) }
  function failure({ content, endpoint }: UsagePart) {
    if (!content.error) return
    const label = labels[endpoint.kind]
    if (content.updatedAt !== undefined) {
      const time = new Date(content.updatedAt).toLocaleString(language)
      return zh ? `${label}刷新失败，显示 ${time} 的数据。${content.error}` : `${label} refresh failed. Showing data from ${time}. ${content.error}`
    }
    if (content.configurationRequired && endpoint.kind === 'credits') {
      return zh ? '此 Key 无权查询账户积分，组织账户需由管理员创建的 Key。' : 'Account credits unavailable. Organization accounts require an admin-created key.'
    }
    if (content.configurationRequired && endpoint.kind === 'daily') {
      return zh ? '此 Key 无权查询今日消费。' : 'This key cannot access daily spend.'
    }
    if (balanceReady && content.configurationRequired) {
      return zh ? `未获查询${label}的权限。` : `${label} query not authorized.`
    }
    return zh ? `${label}暂不可用。${content.error}` : `${label} unavailable. ${content.error}`
  }

  const notes = parts.flatMap(({ content }) => content.notes ?? [])
  const failures = parts.map(failure)
  if (balanceReady) {
    for (const message of failures) if (message) notes.push(message)
  }
  const readings = endpoint.provider === 'volcengine' ? [...parts].reverse() : parts
  // These endpoints share credentials. A failed companion read alone does not require reconfiguration.
  const configurationRequired = endpoint.provider === 'volcengine'
    ? parts.some(({ content }) => content.configurationRequired) : primary.configurationRequired
  return {
    ...primary, title, lines: readings.flatMap(({ content }) => content.lines), notes, updatedAt: undefined, stale: false,
    configurationRequired: !balanceReady && configurationRequired,
    notice: notices(...messages, ...(balanceReady ? [] : failures.slice(1))),
    error: balanceReady ? undefined : failures[0]
  }
}

const maxIdleEndpoints = 32
const maxPendingQueries = 32

interface Entry {
  signature: string
  providerId: string
  modelName: string
  endpoint: UsageQuery
  data?: any
  updatedAt?: number
  error?: string
  locallyLimited?: boolean
  nextAt: number
  failures: number
  readers: number
  pending?: Promise<void>
  controller?: AbortController
  bailian?: ReturnType<typeof createBailianClient>
}

export function createUsageService() {
  const cache = new Map<string, Entry>()
  const signature = (model: UsageModel, settings: UsageSettings, endpoint: UsageEndpoint) => {
    const credentials = endpoint.provider === 'tencent' ? [settings.tencentSecretId, settings.tencentSecretKey]
      : endpoint.provider === 'volcengine' ? [settings.volcengineAccessKeyId, settings.volcengineSecretAccessKey]
      : endpoint.provider === 'bailian' ? [model.apiKey, settings.bailianAccessKeyId, settings.bailianAccessKeySecret] : [model.apiKey]
    // A manual deployment prefix can resolve to the same URL as a built-in provider's API.
    return createHash('sha256').update(JSON.stringify([endpoint.provider, endpoint.url ?? endpoint, credentials, endpoint.provider === 'tencent' ? tencent.monthStart() : '',
      endpoint.provider === 'tencent' ? settings.tencentShowBalance : endpoint.provider === 'bailian' && settings.bailianShowBalance])).digest('hex')
  }
  function clear() { for (const entry of cache.values()) entry.controller?.abort(); cache.clear() }
  function reconcile(models: UsageModel[]) {
    for (const [key, entry] of cache) {
      const model = models.find(model => model.providerId === entry.providerId && (entry.endpoint.provider !== 'bailian' || entry.endpoint.kind === 'plan' || model.model === entry.modelName))
      if (model) {
        const settings = normalizeUsageSettings(model.usage, model.baseUrl)
        if (queries(model.baseUrl, settings).some(endpoint => signature(model, settings, endpoint) === entry.signature)) continue
      }
      entry.controller?.abort()
      cache.delete(key)
    }
  }
  async function read(model: UsageModel, language: string, refresh = false, presentationOnly = false): Promise<UsageContent | null> {
    const settings = normalizeUsageSettings(model.usage, model.baseUrl)
    const endpoints = queries(model.baseUrl, settings)
    if (!endpoints.length) return null
    const entries = endpoints.map(endpoint => prepareEndpoint(model, settings, endpoint, language, refresh, presentationOnly))
    // A completed endpoint still belongs to every read waiting for its companion.
    for (const { current } of entries) current.readers++
    try {
      if (!presentationOnly && entries.some(({ current }) => current.pending)) {
        await Promise.all(entries.map(({ current }) => current.pending))
      }
      // Different model routes can share all cached responses. Apply the current route on each read.
      const { detailOnlyKind } = endpoints[0]
      const parts: UsagePart[] = []
      for (const { key, current } of entries) {
        const { endpoint } = current
        if (endpoint.day && endpoint.day !== (endpoint.provider === 'volcengine' ? volcengine.beijingDay() : utcDay())) continue
        if (cache.get(key) !== current) return null
        const content = cachedContent(current, model, language)
        if (endpoint.kind === detailOnlyKind) {
          for (const line of content.lines) line.compactRole = 'detail'
        }
        parts.push({ endpoint, content })
      }
      if (!parts.length) return null
      return displayUsage(parts, endpoints[0], language)
    } finally {
      for (const { current } of entries) current.readers--
      if (cache.size > maxIdleEndpoints) {
        // Reads still in progress must not displace a more recently used result.
        const idle = [...cache].filter(([, entry]) => !entry.readers)
        for (const [key] of idle.slice(0, -maxIdleEndpoints)) cache.delete(key)
      }
    }
  }
  function prepareEndpoint(model: UsageModel, settings: UsageSettings, endpoint: UsageQuery,
    language: string, refresh: boolean, presentationOnly: boolean) {
    const hash = signature(model, settings, endpoint)
    const key = `${model.providerId}:${hash}:${endpoint.provider === 'bailian' && endpoint.kind !== 'plan' ? model.model : ''}`
    let entry = cache.get(key)
    const shouldQuery = !presentationOnly && !entry?.pending &&
      (!entry || refresh || Date.now() >= entry.nextAt || (entry.locallyLimited && !entry.failures))
    if (entry) {
      cache.delete(key)
    } else {
      entry = { signature: hash, endpoint, providerId: model.providerId, modelName: model.model, nextAt: 0, failures: 0, readers: 0, bailian: endpoint.provider === 'bailian' ? createBailianClient(settings) : undefined }
    }
    cache.set(key, entry)
    const current = entry
    if (shouldQuery) {
      if (cache.size >= maxPendingQueries && [...cache.values()].filter(item => item.pending).length >= maxPendingQueries) {
        // A skipped refresh must preserve the provider's last result and retry schedule.
        current.locallyLimited = true
        return { key, current }
      }
      const controller = new AbortController()
      current.controller = controller
      const timeoutMs = endpoint.provider === 'bailian' ? 30_000 : 15_000
      const startedAt = performance.now()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      current.pending = Promise.resolve().then(async () => {
        try {
          let data: any
          if (endpoint.provider === 'tencent') {
            if (!settings.tencentSecretId.trim() || !settings.tencentSecretKey.trim()) throw new Error('tencent_config')
            data = await tencent.query({ ...endpoint, showBalance: settings.tencentShowBalance }, { id: settings.tencentSecretId.trim(), key: settings.tencentSecretKey.trim() }, requestJson, controller.signal)
          } else if (endpoint.provider === 'volcengine') {
            data = await volcengine.query(endpoint, settings, controller.signal)
          } else if (current.bailian) {
            const queryModel = { ...model, apiKey: model.apiKey ?? '' }
            if (!settings.bailianShowBalance) data = { usage: await current.bailian.read(queryModel, controller.signal, startedAt + timeoutMs) }
            else {
              const usageController = new AbortController()
              const usageTimeoutMs = 25_000
              const usageSignal = AbortSignal.any([controller.signal, usageController.signal, AbortSignal.timeout(usageTimeoutMs)])
              const [usage, balance] = await Promise.allSettled([
                current.bailian.read(queryModel, usageSignal, startedAt + usageTimeoutMs).then(value => { parseBailian(value, language, model); return value })
                  .catch(error => { throw new Error(usageSignal.aborted ? 'timeout' : errorCode(error)) })
                  .finally(() => usageController.abort()),
                queryAliyunBalance(settings, AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]))
              ])
              data = { ...(usage.status === 'fulfilled' ? { usage: usage.value } : { usageError: errorCode(usage.reason) }),
                ...(balance.status === 'fulfilled' ? { balance: balance.value } : { balanceError: errorCode(balance.reason) }) }
            }
          }
          else {
            if (!model.apiKey) throw new Error('auth')
            const request: RequestInit = endpoint.provider === 'nanogpt' && endpoint.kind === 'balance'
              ? { method: 'POST', headers: { 'x-api-key': model.apiKey } }
              : { headers: { Authorization: endpoint.provider === 'glm' ? model.apiKey : `Bearer ${model.apiKey}`, 'Content-Type': 'application/json' } }
            const options = { ...request, signal: controller.signal }
            // Remaining quota requires both readings from the same refresh. Cache and cancel them together.
            data = endpoint.provider === 'newapi'
              ? await Promise.all([requestJson(`${endpoint.url}/subscription`, options), requestJson(`${endpoint.url}/usage`, options)])
              : await requestJson(endpoint.url!, options)
          }
          controller.signal.throwIfAborted()
          const content = presentation(endpoint, data, model, language)
          current.data = data; current.updatedAt = Date.now(); current.error = undefined
          current.nextAt = Date.now() + (content.error ? Math.min(300_000, 60_000 * 2 ** Math.min(current.failures++, 3)) : 300_000)
          if (!content.error) current.failures = 0
        } catch (error) {
          current.error = controller.signal.aborted ? 'timeout' : errorCode(error)
          const denied = current.error === 'auth' && (endpoint.provider === 'openrouter' || endpoint.provider === 'polza' || manualUsageQueries.some(query => query.value === endpoint.provider)
            || endpoint.provider === 'nanogpt' || (endpoint.provider === 'mimo' && endpoint.kind !== 'plan'))
          if (endpoint.provider === 'bailian' || denied || current.error === 'volcengine_auth') { current.data = undefined; current.updatedAt = undefined }
          current.nextAt = Date.now() + Math.min(300_000, 60_000 * 2 ** Math.min(current.failures++, 3))
        } finally {
          // Promise.all can reject while sibling provider requests are still pending.
          controller.abort()
          clearTimeout(timer)
          current.locallyLimited = false
          current.pending = undefined
          current.controller = undefined
        }
      })
    }
    return { key, current }
  }
  function cachedContent(current: Entry, model: UsageModel, language: string): UsageContent {
    const { endpoint, error } = current
    const zh = language.startsWith('zh')
    const content: UsageContent = current.data ? presentation(endpoint, current.data, model, language)
      : { title: endpoint.provider === 'bailian' ? bailianBrand(model.baseUrl, language)
        : endpoint.provider === 'volcengine' ? volcengine.title(endpoint.kind, language)
        : endpoint.provider === 'tencent' ? tencent.title(endpoint.kind)
        : manualUsageQueries.find(query => query.value === endpoint.provider)?.label ?? endpoint.provider, lines: [] }
    if (error) {
      content.error = errors[error][zh ? 0 : 1]
      content.configurationRequired = /^(auth|tencent_(config|auth|permission)|bailian_|volcengine_config|volcengine_auth)/.test(error)
    }
    if (current.locallyLimited) {
      const warning = zh ? '本地并发查询已达上限，本次刷新受到限流。' : 'Rate limited locally. Too many usage queries are running.'
      if (content.error) content.notice = notices(content.notice, warning)
      else content.error = warning
    }
    return { ...content, emptyLabel: content.emptyLabel ?? (zh ? '暂无额度' : 'Quota unavailable'), updatedAt: current.updatedAt,
      stale: current.updatedAt !== undefined && (!!error || current.locallyLimited) }
  }
  return { read, clear, reconcile }
}
