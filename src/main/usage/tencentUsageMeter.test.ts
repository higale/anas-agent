import { renderUsageMeter } from './usageMeterTestView'
import { normalizeUsageSettings } from '@shared/usageMeter'
import { createUsageService } from './usageService'
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let service: ReturnType<typeof createUsageService>
let settings: Record<string, string | undefined>
const fetcher = vi.fn()
const model = { id: 'm1', model: 'hy4-flash', providerId: 'p1', providerName: 'Tencent', baseUrl: 'https://tokenhub.tencentmaas.com/v1', apiKey: 'model-key-unused-by-cloud-api' }
const balance = { RealBalance: 10963, CashAccountBalance: 10963, PresentAccountBalance: 0, FreezeAmount: 0, OweAmount: 0 }
const usage = { TotalStats: { TotalToken: 1200, InputTotalToken: 1000, OutputTotalToken: 200, CacheTotalToken: 500 } }
const personalPlan = { ProductType: 'personal-hunyuan', PackageStatus: 'ACTIVE', TotalCredits: '560', TotalUsed: '2.46858', CycleCredits: '560',
  TotalCycles: 1, CurrentCycle: 1, StartTime: '2026-11-24 16:03:37', ExpireTime: '2026-12-24 16:03:36', PeriodEndDate: '2026-12-24',
  AutoRenewFlag: 0, InputToken: 70291, OutputToken: 110 }
const planModel = { ...model, baseUrl: 'https://tokenhub.tencentmaas.com/plan/v3' }
const call = async (changes: Record<string, unknown> = {}) => {
  const selected = (changes.model ?? model) as typeof model
  const language = typeof changes.language === 'string' ? changes.language : 'zh-CN'
  const action = changes.action
  const usage = normalizeUsageSettings({ tencentSecretId: settings.tencent_secret_id, tencentSecretKey: settings.tencent_secret_key, tencentShowBalance: changes.showBalance }, selected.baseUrl)
  const content = await service.read({ ...selected, usage }, language, action === 'refresh', action === 'redisplay')
  return content && renderUsageMeter(content, language)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1795492800 * 1000)
  service = createUsageService()
  settings = { tencent_secret_id: 'AKIDfixture', tencent_secret_key: 'fixture-secret-key' }
  fetcher.mockReset().mockImplementation(async (_url, options) => Response.json({ Response:
    options.headers['X-TC-Action'] === 'DescribeTokenPlanList' ? { TotalCount: 0, TokenPlanSet: [] }
      : options.headers['X-TC-Action'] === 'DescribeAccountBalance' ? balance
      : options.headers['X-TC-Action'] === 'DescribeTokenPlanPersonalPackage'
        ? { ProductType: JSON.parse(options.body).ProductType, PackageStatus: 'UNPURCHASED' }
      : JSON.parse(options.body).Period === 60 ? usage : { TotalStats: { TotalToken: 0, InputTotalToken: 0, OutputTotalToken: 0, CacheTotalToken: 0 } } }))
  vi.stubGlobal('fetch', fetcher)
})
afterEach(() => { service.clear(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('signs read-only Cloud API calls, converts fen to yuan and explains the account/region scope', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(1795492800 * 1000)
  const result = await call({ model: { ...model, apiKey: '' } })
  expect(result?.title).toBe('Tencent TokenHub')
  expect(result?.text).toContain('109.63')
  expect(result?.details).toContain('1,200 tokens')
  expect(result?.details).not.toContain('缓存命中: 500 tokens')
  expect(result?.details).not.toContain('ap-guangzhou')
  expect(result?.details).not.toContain('不是当前模型密钥或对话的用量')
  expect(result?.error).toBeUndefined()
  expect(fetcher).toHaveBeenCalledTimes(3)
  expect(fetcher).toHaveBeenCalledWith('https://billing.tencentcloudapi.com/', expect.objectContaining({
    method: 'POST', body: '{}', redirect: 'error', headers: expect.objectContaining({ 'X-TC-Version': '2018-07-09',
      // Fixed TC3 fixture, independently calculated with Python's hashlib/hmac.
      Authorization: 'TC3-HMAC-SHA256 Credential=AKIDfixture/2026-11-24/billing/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=f0c124d6e3ed9cb37afaa432bafda447af6410a59037313e39bc49421250dd41'
    })
  }))
  const [, request] = fetcher.mock.calls.find(([, options]) => options.headers['X-TC-Action'] === 'DescribeUsageRankList')!
  expect(JSON.parse(request.body)).toMatchObject({ Dimension: 'model', StartTime: '2026-11-01T00:00:00+08:00', Period: 86400, ShowAll: true })
  expect(JSON.stringify(fetcher.mock.calls)).not.toContain('fixture-secret-key')
  expect(result?.html).not.toContain('AKIDfixture')
  expect(result?.html).not.toContain(model.apiKey)
})

it('asks for model settings without making requests when either credential is missing', async () => {
  for (const next of [{}, { tencent_secret_id: 'id' }, { tencent_secret_id: 'id', tencent_secret_key: '  ' }]) {
    settings = next
    expect((await call())?.error).toContain('模型设置')
  }
  expect(fetcher).not.toHaveBeenCalled()
})

it('reuses cached data across languages and models, and uses changed settings without restarting', async () => {
  const initial = await call()
  await call({ action: 'redisplay', language: 'en' })
  await call({ model: { ...model, model: 'other-model', apiKey: 'another-model-key' } })
  expect(fetcher).toHaveBeenCalledTimes(3)
  settings.tencent_secret_id = 'AKIDother-account'
  fetcher.mockImplementation(async (_url, options) => Response.json({ Response: options.headers['X-TC-Action'] === 'DescribeAccountBalance'
    ? { RealBalance: 500 } : { TotalStats: { TotalToken: 0 } } }))
  const switched = await call({ action: 'redisplay' })
  expect(switched?.html).not.toContain('109.63')
  expect(fetcher).toHaveBeenCalledTimes(3) // Presentation changes cannot query the provider.
  expect((await call())?.text).toContain('5.00')
  expect(fetcher).toHaveBeenCalledTimes(6)
  settings.tencent_secret_key = 'different-secret-key'
  await call()
  expect(fetcher).toHaveBeenCalledTimes(9)
  settings.tencent_secret_key = ''
  const cleared = await call()
  expect(cleared?.error).toContain('模型设置')
  expect(cleared?.html).not.toContain('5.00')
  expect(initial?.text).toContain('109.63')
})

it('queries the selected ordinary TokenHub region, and keeps Coding Plan URLs limited to cloud account balance', async () => {
  await call({ model: { ...model, baseUrl: 'https://tokenhub-intl.tencentmaas.com/' } })
  expect(fetcher.mock.calls.find(([, options]) => options.headers['X-TC-Action'] === 'DescribeUsageRankList')?.[1].headers['X-TC-Region']).toBe('ap-singapore')
  for (const baseUrl of ['https://api.lkeap.cloud.tencent.com/coding/v3', 'https://api.lkeap.cloud.tencent.com/coding/anthropic']) {
    fetcher.mockClear()
    const result = await call({ model: { ...model, baseUrl }, action: 'refresh' })
    expect(result?.title).toBe('Tencent Cloud')
    expect(result?.details).not.toContain('TokenHub')
    expect(result?.details).toContain('云账户可用余额')
    expect(result?.details).not.toContain('本月用量')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0][1].headers['X-TC-Action']).toBe('DescribeAccountBalance')
  }
  fetcher.mockClear()
  for (const baseUrl of ['https://tokenhub.tencentmaas.com.evil.test/v1', 'https://tokenhub.tencentmaas.com/unrecognized', 'https://api.lkeap.cloud.tencent.com/v1']) {
    expect(await call({ model: { ...model, baseUrl } })).toBeNull()
  }
  expect(fetcher).not.toHaveBeenCalled()
})

it('turns off the independent balance call while preserving monthly usage and refreshing the correct cache', async () => {
  const initial = await call()
  expect(initial?.text).toContain('109.63')
  fetcher.mockClear()
  const off = await call({ showBalance: false })
  expect(off?.details).toContain('1,200 tokens')
  expect(off?.text).not.toContain('109.63')
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(fetcher.mock.calls.every(([, options]) => options.headers['X-TC-Action'] === 'DescribeUsageRankList')).toBe(true)
  const tokensOnly = await call({ showBalance: false, action: 'redisplay' })
  expect(tokensOnly?.text).toBe('1.2K')
  const restored = await call({ showBalance: true, action: 'redisplay' })
  expect(restored?.text).toBe('￥ 109.63')
  expect(restored?.details).toContain('本月用量 1,200 tokens')
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('keeps personal plan queries enabled with balance off and makes no calls for balance-only URLs', async () => {
  mockPlans(personalPlan)
  const plan = await call({ model: planModel, showBalance: false })
  expect(plan?.details).toContain('99.56%')
  expect(plan?.details).not.toContain('109.63')
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(fetcher.mock.calls.every(([, options]) => options.headers['X-TC-Action'] === 'DescribeTokenPlanPersonalPackage')).toBe(true)
  fetcher.mockClear()
  for (const baseUrl of ['https://api.lkeap.cloud.tencent.com/coding/anthropic', 'https://api.lkeap.cloud.tencent.com/coding/v3']) {
    expect(await call({ model: { ...model, baseUrl }, showBalance: false })).toBeNull()
  }
  expect(fetcher).not.toHaveBeenCalled()
})

function mockPlans(hy: Record<string, unknown>, general: Record<string, unknown> = { ProductType: 'personal', PackageStatus: 'UNPURCHASED' }) {
  fetcher.mockImplementation(async (_url, options) => {
    if (options.headers['X-TC-Action'] === 'DescribeAccountBalance') return Response.json({ Response: balance })
    return Response.json({ Response: JSON.parse(options.body).ProductType === 'personal' ? general : hy })
  })
}

const sgPlan = { ...model, baseUrl: 'https://tokenhub-intl.tencentmaas.com/plan/v3' }
const team = { TeamId: 'team-fixture', ProductType: 'enterprise', Status: 'enable', StopReason: 'NORMAL', Name: 'One',
  PackageInfo: { TotalQuota: '1000', TotalUsed: '250.5', ExpireTime: '2028-04-01T00:00:00Z' } }

it.each(['/plan/v3', '/plan/anthropic'])('queries Singapore plan APIs independently of the balance toggle through %s', async path => {
  const selected = { ...sgPlan, baseUrl: 'https://tokenhub-intl.tencentmaas.com' + path }
  const result = await call({ model: selected, showBalance: false })
  expect(result?.title).toBe('Tencent Token Plan')
  expect(result?.details).toContain('暂无有效套餐')
  expect(result?.details).not.toContain('暂无额度')
  expect(result?.details).not.toContain('云账户可用余额')
  expect(result?.error).toBeUndefined()
  expect(fetcher.mock.calls.map(([,req]) => req.headers['X-TC-Action'])).toEqual([
    'DescribeTokenPlanPersonalPackage', 'DescribeTokenPlanPersonalPackage', 'DescribeTokenPlanList'
  ])
  expect(fetcher.mock.calls.every(([,req]) => req.headers['X-TC-Region'] === 'ap-singapore')).toBe(true)
  expect(fetcher.mock.calls.map(([,req]) => JSON.parse(req.body))).toEqual([
    { ProductType: 'personal' }, { ProductType: 'personal-hunyuan' }, { Offset: 0, Limit: 100 }
  ])
  const other = await call({ model: planModel, showBalance: false })
  expect(other?.details).toContain('暂无有效套餐')
  expect(fetcher).toHaveBeenCalledTimes(5)
})

it('shows Singapore personal, pro and auto plans with independent units, paged by team', async () => {
  const original = fetcher.getMockImplementation()!
  const second = { ...team, TeamId: 'team-next', ProductType: 'enterprise-auto', Name: 'Two' }
  fetcher.mockImplementation(async (url, options) => {
    const params = JSON.parse(options.body)
    if (params.ProductType === 'personal-hunyuan') return Response.json({ Response: personalPlan })
    if (options.headers['X-TC-Action'] === 'DescribeTokenPlanList') return Response.json({ Response: {
      TotalCount: 2, TokenPlanSet: [params.Offset === 0 ? team : { ...second, PackageInfo: undefined }]
    } })
    if (options.headers['X-TC-Action'] === 'DescribeTokenPlan') {
      expect(params).toEqual({ TeamId: second.TeamId })
      return Response.json({ Response: { ...second, StopReason: 'none', PackageInfo: { TotalQuota: '4000', TotalUsed: '800' } } })
    }
    return original(url, options)
  })
  const result = await call({ model: sgPlan })
  expect(result?.title).toBe('Tencent Token Plan')
  expect(result?.error).toBeUndefined()
  expect(result?.text).toContain('109.63')
  expect(result?.lines.map(item => item.label)).toEqual(['Hy Token Plan', '企业专业 · One', '企业轻享 · Two'])
  expect(result?.lines.map(item => item.value)).toEqual(['99.56%', '74.95%', '80%'])
  expect(result?.rings).toEqual([expect.closeTo(.9956, 4)])
  expect(result?.details).toContain('企业轻享 · Two 80%')
  const en = await call({ model: sgPlan, action: 'redisplay', language: 'en' })
  expect(en?.details).toContain('Enterprise Pro · One 74.95%')
  expect(en?.details).not.toContain('749.5 Credits')
  expect(fetcher).toHaveBeenCalledTimes(6)
})

it.each([
  { Status: 'enable', StopReason: 'none', expected: '74.95%' },
  { Status: 'disable', StopReason: 'none', expected: '已停用' },
  { Status: 'enable', StopReason: 'none', ExpireTime: '2020-01-01T00:00:00Z', expected: '已到期' },
  { Status: 'enable', StopReason: 'FROZEN', expected: '已冻结' },
  { Status: 'enable', StopReason: 'ISOLATED', expected: '已隔离／欠费' },
  { Status: 'enable', StopReason: 'UNKNOWN', expected: '已停用' }
])('shows enterprise quota only for an available plan %j', async ({ Status, StopReason, ExpireTime, expected }) => {
  const original = fetcher.getMockImplementation()!
  const row = { ...team, Status, StopReason, PackageInfo: { ...team.PackageInfo, ExpireTime } }
  fetcher.mockImplementation(async (url, options) => options.headers['X-TC-Action'] === 'DescribeTokenPlanList'
    ? Response.json({ Response: { TotalCount: 1, TokenPlanSet: [row] } }) : original(url, options))
  const result = await call({ model: sgPlan, showBalance: false })
  expect(result?.error).toBeUndefined()
  expect(result?.details).toContain(expected)
  expect(result?.dom.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe(
    expected === '74.95%' ? undefined : expected)
  expect(result?.details).not.toContain('剩余额度:')
})

it('keeps healthy plans on malformed, missing, mismatched, or stopped enterprise packages', async () => {
  const original = fetcher.getMockImplementation()!
  const fields = [
    {}, { PackageInfo: { TotalQuota: 'broken', TotalUsed: '1' } }, { PackageInfo: undefined },
    { StopReason: 'FROZEN', Status: 'disable' }, { PackageInfo: { ...team.PackageInfo, ExpireTime: '2020-01-01T00:00:00Z' } }
  ]
  fetcher.mockImplementation(async (url, options) => {
    if (options.headers['X-TC-Action'] === 'DescribeTokenPlanList') return Response.json({ Response: {
      TotalCount: fields.length, TokenPlanSet: fields.map((item, i) => ({ ...team, TeamId: 'id-' + i, Name: 'Team ' + i, ...item }))
    } })
    if (options.headers['X-TC-Action'] === 'DescribeTokenPlan') return Response.json({ Response: { ...team, Name: 'Another team' } })
    return original(url, options)
  })
  const result = await call({ model: sgPlan })
  expect(result?.error).toContain('企业版')
  expect(result?.lines).toHaveLength(1)
  expect(result?.details).toContain('已冻结')
  expect(result?.details).toContain('已到期')
  expect(result?.details).not.toContain('Another team')
})

it.each(['rate', 'timeout'])('keeps complete teams after a detail request hits a %s limit and stops further requests', async failure => {
  const original = fetcher.getMockImplementation()!
  const controller = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal)
  const missing = { ...team, TeamId: 'needs-detail', PackageInfo: undefined }
  const rows = [missing, { ...missing, TeamId: 'also-missing' }, team,
    { ...missing, TeamId: 'stopped', Status: 'disable', StopReason: 'FROZEN' }]
  const details: string[] = []
  fetcher.mockImplementation(async (url, options) => {
    if (options.headers['X-TC-Action'] === 'DescribeTokenPlanList')
      return Response.json({ Response: { TotalCount: rows.length, TokenPlanSet: rows } })
    if (options.headers['X-TC-Action'] === 'DescribeTokenPlan') {
      details.push(JSON.parse(options.body).TeamId)
      if (failure === 'timeout') controller.abort()
      options.signal.throwIfAborted()
      return Response.json({ Response: { Error: { Code: 'RequestLimitExceeded' } } })
    }
    return original(url, options)
  })
  try {
    const result = await call({ model: sgPlan, showBalance: false })
    expect(result?.error).toContain(failure === 'timeout' ? '超时' : '限流')
    expect(result?.lines).toMatchObject([{ label: '企业专业 · One', value: '74.95%' }])
    expect(result?.details).toContain('已冻结')
    expect(details).toEqual(['needs-detail'])
  } finally { timeout.mockRestore() }
})

it('keeps valid teams when a row has no ID and a subsequent page fails', async () => {
  const original = fetcher.getMockImplementation()!
  const offsets: number[] = []
  fetcher.mockImplementation(async (url, options) => {
    if (options.headers['X-TC-Action'] !== 'DescribeTokenPlanList') return original(url, options)
    const { Offset } = JSON.parse(options.body)
    offsets.push(Offset)
    return Response.json({ Response: Offset === 0
      ? { TotalCount: 3, TokenPlanSet: [{ ...team, TeamId: '' }, team] }
      : { Error: { Code: 'RequestLimitExceeded' } } })
  })
  const result = await call({ model: sgPlan, showBalance: false })
  expect(result?.lines).toMatchObject([{ label: '企业专业 · One', value: '74.95%' }])
  expect(result?.error).toContain('限流')
  expect(result?.error).toContain('未返回可识别的数据')
  expect(offsets).toEqual([0, 2])
})

it('keeps Singapore personal plans when the enterprise list is unavailable', async () => {
  mockPlans(personalPlan)
  const original = fetcher.getMockImplementation()!
  fetcher.mockImplementation(async (url, options) => options.headers['X-TC-Action'] === 'DescribeTokenPlanList'
    ? Response.json({ Response: { Error: { Code: 'UnauthorizedOperation', Message: 'private' } } }) : original(url, options))
  const result = await call({ model: sgPlan, showBalance: false })
  expect(result?.details).toContain('Hy Token Plan')
  expect(result?.error).toContain('企业版')
  expect(result?.details).not.toContain('private')
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('preserves Singapore personal readings and balance on enterprise timeout', async () => {
  mockPlans(personalPlan)
  const original = fetcher.getMockImplementation()!
  const controller = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal)
  fetcher.mockImplementation(async (url, options) => {
    if (options.headers['X-TC-Action'] === 'DescribeTokenPlanList') {
      controller.abort()
      options.signal.throwIfAborted()
    }
    return original(url, options)
  })
  try {
    const result = await call({ model: sgPlan })
    expect(result?.details).toContain('99.56%')
    expect(result?.text).toContain('109.63')
    expect(result?.error).toContain('超时')
  } finally { timeout.mockRestore() }
})

it('retains the Tencent product title when credentials are missing', async () => {
  settings = {}
  expect((await call({ model: sgPlan }))?.title).toBe('Tencent Token Plan')
  expect((await call({ model: planModel }))?.title).toBe('Tencent Token Plan')
  expect((await call())?.title).toBe('Tencent TokenHub')
  expect(fetcher).not.toHaveBeenCalled()
})

it.each(['/plan/v3', '/plan/anthropic'])('shows personal plan credits and time precision through %s', async path => {
  vi.setSystemTime(new Date('2026-11-24T08:30:00Z'))
  mockPlans(personalPlan)
  const result = await call({ model: { ...model, baseUrl: 'https://tokenhub.tencentmaas.com' + path } })
  expect(result?.title).toBe('Tencent Token Plan')
  expect(result?.details).toContain('Hy Token Plan')
  expect(result?.details).toContain('99.56%')
  expect(result?.details).toContain('周期结束: 2026-12-24')
  expect(result?.details).not.toContain('通用 Token Plan')
  expect(result?.details).not.toContain('通用 Token Plan\n状态: 未购买')
  expect(result?.details).not.toContain('总额度: 560 积分')
  expect(result?.details).not.toContain('已用: 2.46858 积分')
  expect(result?.details).not.toContain('剩余额度: 557.53142 积分')
  expect(result?.text).toContain('109.63')
  expect(result!.details.indexOf('云账户可用余额')).toBeLessThan(result!.details.indexOf('Hy Token Plan'))
  expect(result?.details).toContain('云账户可用余额 (CNY) 109.63')
  expect(result?.details).not.toContain('输入: 70,291 tokens')
  expect(result?.details).not.toContain('输出: 110 tokens')
  expect(result?.details).not.toContain('缓存命中:')
  expect(result?.details).not.toContain('自动续费: 关闭')
  expect(result?.details).toContain(new Date('2026-12-24T08:03:36Z').toLocaleString('zh-CN'))
  expect(result?.details).not.toContain('未与当前模型 API Key 核对')
  expect(result?.rings).toHaveLength(1)
  expect(result?.error).toBeUndefined()
  expect(fetcher).toHaveBeenCalledTimes(3)
  const queries = fetcher.mock.calls.filter(([, options]) => options.headers['X-TC-Action'] === 'DescribeTokenPlanPersonalPackage')
  expect(queries.map(([, options]) => JSON.parse(options.body))).toEqual([{ ProductType: 'personal' }, { ProductType: 'personal-hunyuan' }])
  for (const [url, options] of queries) {
    expect(url).toBe('https://tokenhub.tencentcloudapi.com/')
    expect(options.headers['X-TC-Region']).toBe('ap-guangzhou')
    expect(options.headers['X-TC-Version']).toBe('2026-03-22')
    expect(options.headers.Authorization).toContain('TC3-HMAC-SHA256 Credential=AKIDfixture/')
  }
  const english = await call({ model: planModel, language: 'en', action: 'redisplay' })
  expect(english?.text).toBe('￥ 109.63')
  expect(english?.rings[0]).toBeCloseTo(.9956)
  expect(english?.details).not.toContain('557.53142 Credits')
  expect(english?.details).not.toContain('Auto-renew: Off')
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('keeps General and Hy quota independent when both subscriptions exist, without using the selected model to choose a plan', async () => {
  mockPlans(personalPlan, { ...personalPlan, ProductType: 'personal', TotalCredits: '1560', TotalUsed: '780', CycleCredits: '780', TotalCycles: 2, CurrentCycle: 2 })
  const result = await call({ model: { ...planModel, model: 'hy4' } })
  expect(result?.details).toContain('通用 Token Plan')
  expect(result?.details).toContain('50%')
  expect(result?.details).toContain('99.56%')
  expect(result?.details).not.toContain('本计费周期内较早到期')
  expect(result?.rings).toEqual([.5])
  const other = await call({ model: { ...planModel, model: 'glm-5.3' } })
  expect(other?.text).toEqual(result?.text)
  const compact = await call({ model: planModel, action: 'redisplay' })
  expect(compact?.text).toBe('￥ 109.63')
  expect(compact?.rings).toEqual([.5])
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('does not reuse Coding Plan balance-only cache for personal plans and vice versa', async () => {
  mockPlans(personalPlan)
  const codingModel = { ...model, baseUrl: 'https://api.lkeap.cloud.tencent.com/coding/v3' }
  await call({ model: codingModel })
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect((await call({ model: planModel }))?.details).toContain('99.56%')
  expect(fetcher).toHaveBeenCalledTimes(4)
  expect((await call({ model: codingModel }))?.details).not.toContain('99.56%')
  expect(fetcher).toHaveBeenCalledTimes(4)
})

it('preserves a successful plan when another query lacks permission', async () => {
  mockPlans(personalPlan, { Error: { Code: 'UnauthorizedOperation.CamNoAuth', Message: 'private upstream text' } })
  const result = await call({ model: planModel })
  expect(result?.details).toContain('99.56%')
  expect(result?.details).toContain('109.63')
  expect(result?.error).toContain('通用 Token Plan')
  expect(result?.error).toContain('查询权限')
  expect(result?.html).not.toContain('private upstream text')
})

it('does not invent quota for unpurchased, processing or stopped subscriptions', async () => {
  const unpurchased = await call({ model: planModel })
  expect(unpurchased?.rings).toHaveLength(0)
  expect(unpurchased?.details).toContain('暂无有效套餐')
  for (const [status, text] of [['PROCESSING', '处理中'], ['STOPPED', '已停止'], ['USED_UP', '额度用尽']]) {
    mockPlans({ ProductType: 'personal-hunyuan', PackageStatus: status })
    const result = await call({ model: planModel, action: 'refresh' })
    expect(result?.details).toContain(text)
    expect(result?.text).toContain(text)
    expect(result?.text).toContain('!')
    expect(result?.rings).toHaveLength(0)
    expect(result?.details).not.toContain('剩余额度: 0')
    expect(result?.error).toBeUndefined()
  }
})

it.each([
  { TotalCredits: '' }, { TotalUsed: undefined }, { TotalUsed: '-1' }, { TotalCredits: 'Infinity' },
  { ProductType: 'personal' }, { PeriodEndDate: '2026-02-30' }, { ExpireTime: '2026-12-24 24:00:00' },
  { InputToken: -1 }, { AutoRenewFlag: '0' }
])('reports malformed plan data instead of displaying false quota: %j', async change => {
  mockPlans({ ...personalPlan, ...change })
  const result = await call({ model: planModel })
  expect(result?.text).toContain('109.63')
  expect(result?.error).toContain('Hy Token Plan')
  expect(result?.rings).toHaveLength(0)
  expect(result?.html).not.toContain('NaN')
})

it('shows zero and overspent credits as zero remaining without negative progress', async () => {
  mockPlans({ ...personalPlan, TotalCredits: '0', TotalUsed: '0' })
  const zero = await call({ model: planModel })
  expect(zero?.details).toContain('0 积分')
  expect(zero?.rings).toHaveLength(0)
  expect(zero?.error).toBeUndefined()
  mockPlans({ ...personalPlan, TotalUsed: '561' })
  const overspent = await call({ model: planModel, action: 'refresh' })
  expect(overspent?.details).toContain('0%')
  expect(overspent?.rings).toEqual([0])
  expect(overspent?.details).not.toContain('已用: 561 积分')
})

it('does not reset credits or display expired cached quota as usable', async () => {
  mockPlans({ ...personalPlan, ExpireTime: '2026-11-24T04:01:00Z', StartTime: '2026-10-24 12:01:00', PeriodEndDate: '2026-11-24' })
  vi.setSystemTime(new Date('2026-11-24T04:00:00Z'))
  expect((await call({ model: planModel }))?.details).toContain('99.56%')
  vi.setSystemTime(new Date('2026-11-24T04:02:00Z'))
  const expired = await call({ model: planModel })
  expect(expired?.details).toContain('已到期，请刷新')
  expect(expired?.text).toContain('已到期')
  expect(expired?.text).toContain('!')
  expect(expired?.rings).toHaveLength(0)
  expect(fetcher).toHaveBeenCalledTimes(3)
  mockPlans({ ...personalPlan, PeriodEndDate: '2026-11-23' })
  const ended = await call({ model: planModel, action: 'refresh' })
  expect(ended?.details).toContain('周期已结束，请刷新')
  expect(ended?.rings).toHaveLength(0)
})

it('refreshes the monthly window at the China-time month boundary even while cached', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-30T15:59:30Z'))
  await call()
  vi.setSystemTime(new Date('2026-11-30T16:01:30Z'))
  await call()
  const requests = fetcher.mock.calls.filter(([, options]) => options.headers['X-TC-Action'] === 'DescribeUsageRankList')
  expect(requests).toHaveLength(3)
  expect(JSON.parse(requests[2][1].body).StartTime).toBe('2026-12-01T00:00:00+08:00')
  expect(JSON.parse(requests[2][1].body).Period).toBe(60)
})

it('adds disjoint historical and minute-level current-day usage instead of showing the daily rollup zero', async () => {
  const windows: { StartTime: string; EndTime: string; Period: number }[] = []
  fetcher.mockImplementation(async (_url, options) => {
    if (options.headers['X-TC-Action'] === 'DescribeAccountBalance') return Response.json({ Response: balance })
    const window = JSON.parse(options.body)
    windows.push(window)
    const stats = window.Period === 60
      ? { TotalToken: 1152567, InputTotalToken: 1141362, OutputTotalToken: 11205, CacheTotalToken: 977664 }
      : { TotalToken: 300, InputTotalToken: 280, OutputTotalToken: 20, CacheTotalToken: 100 }
    return Response.json({ Response: { TotalStats: stats } })
  })
  const result = await call()
  expect(result?.details).toContain('1,152,867 tokens')
  expect(result?.details).not.toContain('输入: 1,141,642 tokens')
  expect(result?.details).not.toContain('缓存命中: 977,764 tokens')
  expect(windows).toHaveLength(2)
  expect(windows[0]).toMatchObject({ StartTime: '2026-11-01T00:00:00+08:00', EndTime: '2026-11-24T00:00:00+08:00', Period: 86400 })
  expect(windows[1]).toMatchObject({ StartTime: windows[0].EndTime, Period: 60 })
  expect(Date.parse(windows[1].EndTime)).toBeLessThanOrEqual(Date.now())
  expect(result?.error).toBeUndefined()
})

it('does not present a successful segment as the entire month when another segment fails', async () => {
  fetcher.mockImplementation(async (_url, options) => {
    if (options.headers['X-TC-Action'] === 'DescribeAccountBalance') return Response.json({ Response: balance })
    return Response.json({ Response: JSON.parse(options.body).Period === 60 ? usage
      : { Error: { Code: 'UnauthorizedOperation.CamNoAuth', Message: 'denied' } } })
  })
  const result = await call()
  expect(result?.text).toContain('109.63')
  expect(result?.error).toBeUndefined()
  expect(result?.details).toContain('本月用量')
  expect(result?.details).toContain('查询权限')
  expect(result?.details).not.toContain('tokens')
  const onlyUsage = await call({ showBalance: false })
  expect(onlyUsage?.error).toContain('查询权限')
  expect(onlyUsage?.details).not.toContain('tokens')
})

it.each([model.baseUrl, 'https://tokenhub-intl.tencentmaas.com/v1'])('keeps workspace restrictions in the details with a zero balance at %s', async baseUrl => {
  const selected = { ...model, baseUrl }
  const original = fetcher.getMockImplementation()!
  fetcher.mockImplementation(async (_url, options) => Response.json({ Response: options.headers['X-TC-Action'] === 'DescribeAccountBalance'
    ? { RealBalance: 0 } : { Error: { Code: 'OperationDenied.WorkspaceRootOnly', Message: 'private upstream message' } } }))
  const result = await call({ model: selected })
  expect(result?.text).toBe('￥ 0.00')
  expect(result?.error).toBeUndefined()
  expect(result?.details).toContain('主账号')
  expect(result?.details).not.toMatch(/private|未返回可识别的数据|0 tokens/)
  expect(result?.dom.querySelector('[role="status"]')).toBeNull()
  const translated = await call({ model: selected, action: 'redisplay', language: 'en' })
  expect(translated?.details).toContain('root account')
  expect(translated?.error).toBeUndefined()
  expect(fetcher).toHaveBeenCalledTimes(3)
  const usageOnly = await call({ model: selected, showBalance: false })
  expect(usageOnly?.error).toContain('主账号')
  expect(usageOnly?.text).toContain('!')
  fetcher.mockImplementation(original)
  const recovered = await call({ model: selected, action: 'refresh' })
  expect(recovered?.details).toContain('1,200 tokens')
  expect(recovered?.details).not.toContain('主账号')
})

it.each(['balance', 'usage', 'cancel'])('preserves completed TokenHub readings on partial timeout but respects cancellation (%s)', async stalled => {
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), ms)
    return controller.signal
  })
  const blocked: AbortSignal[] = []
  fetcher.mockImplementation(async (_url, options) => {
    const billing = options.headers['X-TC-Action'] === 'DescribeAccountBalance'
    if (billing && stalled === 'usage') return Response.json({ Response: balance })
    if (!billing && (stalled !== 'usage' || JSON.parse(options.body).Period === 60)) {
      return Response.json({ Response: usage })
    }
    blocked.push(options.signal)
    return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }))
  })
  try {
    const pending = call()
    await vi.advanceTimersByTimeAsync(1)
    expect(blocked).toHaveLength(1)
    if (stalled === 'cancel') service.clear()
    else await vi.advanceTimersByTimeAsync(15_000)
    expect(blocked[0].aborted).toBe(true)
    const result = await pending
    if (stalled === 'cancel') {
      expect(result).toBeNull()
    } else if (stalled === 'balance') {
      expect(result?.text).toBe('2.4K!')
      expect(result?.details).toContain('本月用量 2,400 tokens')
      expect(result?.error).toContain('云账户可用余额')
      expect(result?.error).toContain('超时')
    } else {
      expect(result?.text).toBe('￥ 109.63')
      expect(result?.details).toContain('超时')
      expect(result?.details).not.toContain('tokens')
      expect(result?.error).toBeUndefined()
    }
  } finally { timeout.mockRestore() }
})

it('does not invent missing breakdown fields or accept overflowing aggregate counts', async () => {
  fetcher.mockImplementation(async (_url, options) => {
    if (options.headers['X-TC-Action'] === 'DescribeAccountBalance') return Response.json({ Response: balance })
    return Response.json({ Response: { TotalStats: JSON.parse(options.body).Period === 60 ? usage.TotalStats : { TotalToken: 300 } } })
  })
  const initial = await call()
  expect(initial?.details).toContain('1,500 tokens')
  expect(initial?.details).not.toContain('缓存命中:')
  fetcher.mockImplementation(async (_url, options) => Response.json({ Response: options.headers['X-TC-Action'] === 'DescribeAccountBalance'
    ? balance : { TotalStats: { TotalToken: Number.MAX_SAFE_INTEGER } } }))
  const overflow = await call({ action: 'refresh' })
  expect(overflow?.error).toBeUndefined()
  expect(overflow?.details).toContain('未返回可识别的数据')
  expect(overflow?.text).toContain('109.63')
  expect(overflow?.details).not.toContain('tokens')
})

it('reports pending statistics during the first minute of a new month without an invalid time range', async () => {
  vi.setSystemTime(new Date('2026-11-30T16:00:30Z'))
  const result = await call()
  expect(result?.text).toContain('109.63')
  expect(result?.error).toBeUndefined()
  expect(result?.details).toContain('尚未生成')
  expect(result?.html).not.toContain('0 tokens')
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(fetcher.mock.calls[0][1].headers['X-TC-Action']).toBe('DescribeAccountBalance')
  const tokensOnly = await call({ showBalance: false })
  expect(tokensOnly?.error).toContain('尚未生成')
  expect(tokensOnly?.card.textContent).not.toContain('配置')
})

it('keeps valid balances on partial failures and previous readings on total failures without exposing server errors', async () => {
  fetcher.mockImplementation(async (_url, options) => Response.json({ Response: options.headers['X-TC-Action'] === 'DescribeAccountBalance'
    ? balance : { Error: { Code: 'UnauthorizedOperation.CamNoAuth', Message: 'upstream private request' } } }))
  const partial = await call()
  expect(partial?.text).toContain('109.63')
  expect(partial?.error).toBeUndefined()
  expect(partial?.details).toContain('查询权限')
  expect(partial?.details).not.toContain('upstream private request')
  fetcher.mockResolvedValue(Response.json({ Response: { Error: { Code: 'AuthFailure.SignatureFailure', Message: 'private signature' } } }))
  const failed = await call({ action: 'refresh' })
  expect(failed?.text).toContain('109.63')
  expect(failed?.error).toContain('SecretId')
  expect(failed?.html).not.toContain('private signature')
})

it('does not turn missing or invalid fields into zero balance or usage', async () => {
  fetcher.mockResolvedValue(Response.json({ Response: {} }))
  const missing = await call()
  expect(missing?.error).toBeTruthy()
  expect(missing?.html).not.toContain('0.00')
  fetcher.mockImplementation(async (_url, options) => Response.json({ Response: options.headers['X-TC-Action'] === 'DescribeAccountBalance'
    ? { RealBalance: -125 } : { TotalStats: { TotalToken: -1 } } }))
  const partial = await call({ action: 'refresh' })
  expect(partial?.text).toContain('-1.25')
  expect(partial?.error).toBeUndefined()
  expect(partial?.details).toContain('未返回可识别的数据')
  expect(partial?.details).not.toContain('-1 tokens')
})
