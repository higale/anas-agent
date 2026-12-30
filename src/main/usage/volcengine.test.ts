// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { normalizeUsageSettings } from '@shared/usageMeter'
import { createUsageService } from './usageService'
import { renderUsageMeter } from './usageMeterTestView'

const origin = 'https://ark.cn-beijing.volces.com/api/'
function model(path = 'v3', options = {}) {
  const baseUrl = origin + path
  const usage = normalizeUsageSettings({ volcengineAccessKeyId: 'demo', volcengineSecretAccessKey: 'test', ...options }, baseUrl)
  return { id: 'm', model: 'demo', providerId: 'p', baseUrl, usage }
}
const success = (Result: unknown) => Response.json({ ResponseMetadata: {}, Result })
const failure = (Code: string, status: number) => Response.json({ ResponseMetadata: { Error: { Code, Message: 'private message' } } }, { status })
const balance = () => success({ AvailableBalance: '12.34', Currency: 'CNY', CashBalance: '9.00', FreezeAmount: '0.10', CreditLimit: '4.00' })
const fields = ['AccountID', 'OutputTokens', 'TotalTokens', 'ReqCnt', 'CacheTokensHit', 'InputTokens'].map(Name => ({ Name }))
const stats = () => success({ Fields: fields, DataCount: 2, Data: [
  ['123', '1', '10', '1', '2', '9'], ['123', '99', '1234490', '9', '20', '1234391']
] })
const plan = {
  PlanType: 'Large', AFPFiveHour: { Quota: '50.0', Used: '12.5', ResetTime: 1798001200000 },
  AFPDaily: { Quota: 100, Used: 22.5 }, AFPWeekly: { Quota: '500', Used: '500' }, AFPMonthly: { Quota: '2000', Used: '850.5' }
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

it('signs both OpenAPIs with independent cloud credentials and displays the seven-day account totals by field name', async () => {
  vi.useFakeTimers().setSystemTime(new Date('2026-12-22T09:35:30Z'))
  const service = createUsageService()
  const fetcher = vi.fn(async (url: string, _init: RequestInit) => url.includes('QueryBalanceAcct') ? balance() : stats())
  vi.stubGlobal('fetch', fetcher)
  const result = await service.read({ ...model(), apiKey: 'model-key' }, 'zh-CN')
  // Fixed vectors generated independently using the Volcengine V4 signing procedure.
  expect(fetcher).toHaveBeenCalledWith('https://ark.cn-beijing.volcengineapi.com/?Action=GetInferenceUsage&Version=2024-01-01', expect.objectContaining({
    method: 'POST', redirect: 'error', body: '{"StartTime":"2026-12-16","EndTime":"2026-12-22","QueryInterval":"Day"}',
    headers: expect.objectContaining({ Authorization: 'HMAC-SHA256 Credential=demo/20261222/cn-beijing/ark/request, SignedHeaders=content-type;host;x-content-sha256;x-date, Signature=2d0e9cc10695cc92e5d69a08bb4e9a2fea30b9eee5f182f12d637ee4e54dab47' })
  }))
  expect(fetcher).toHaveBeenCalledWith('https://open.volcengineapi.com/?Action=QueryBalanceAcct&Version=2022-01-01', expect.objectContaining({
    method: 'GET', redirect: 'error', body: undefined,
    headers: expect.objectContaining({ Authorization: 'HMAC-SHA256 Credential=demo/20261222/cn-beijing/billing/request, SignedHeaders=content-type;host;x-content-sha256;x-date, Signature=eeff80ad7537f0cae2f66994a350c645a06c5313e008d1e567367a5f7f7a3570' })
  }))
  expect(JSON.stringify(fetcher.mock.calls)).not.toContain('model-key')
  const meter = renderUsageMeter(result!, 'zh-CN')
  expect(meter.text).toBe('￥ 12.34')
  expect(meter.details).toContain('可用余额 (CNY) 12.34')
  expect(meter.details).not.toContain('现金余额')
  expect(meter.details).toContain('账户近 7 天推理 Token 1,234,500')
  expect(meter.details).not.toContain('请求次数: 10')
  expect(meter.details).not.toContain('缓存读取: 22')
  const en = await service.read(model('compatible', { volcengineShowBalance: false }), 'en')
  expect(en?.lines[0].label).toContain('Account inference')
  expect(en?.lines).toHaveLength(1)
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('treats an explicitly empty time range as zero and separates daily cache entries at Beijing midnight', async () => {
  vi.useFakeTimers().setSystemTime(new Date('2026-12-31T15:59:59Z'))
  const service = createUsageService()
  const fetcher = vi.fn(async (url: string, _init: RequestInit) => url.includes('QueryBalanceAcct') ? balance() : success({ Fields: fields, DataCount: 0 }))
  vi.stubGlobal('fetch', fetcher)
  expect((await service.read(model(), 'en'))?.lines.map(l => l.value)).toEqual(['12.34', '0'])
  vi.setSystemTime(new Date('2026-12-31T16:00:00Z'))
  await service.read(model(), 'en')
  expect(fetcher).toHaveBeenCalledTimes(3)
  expect(JSON.parse(String(fetcher.mock.calls.at(-1)![1].body))).toEqual({ StartTime: '2026-12-26', EndTime: '2027-01-01', QueryInterval: 'Day' })
})

it.each([-1, 0, undefined, null, 'unknown', 9e15])('keeps the text quotas when one reset time is unavailable (%s)', async ResetTime => {
  vi.stubGlobal('fetch', async () => success({
    PlanType: 'small', AFPFiveHour: { Quota: 2000, Used: 0, ResetTime },
    AFPDaily: { Quota: 10000, Used: 0, ResetTime: 1797955200000 },
    AFPWeekly: { Quota: 7000, Used: 3500, ResetTime: 1798387200000 },
    AFPMonthly: { Quota: 20000, Used: 4000, ResetTime: 1800633599000 }
  }))
  const result = await createUsageService().read(model('plan/v3', { volcengineShowBalance: false }), 'zh-CN')
  expect(result?.lines.map(line => line.label)).toEqual(['5 小时剩余', '周额度剩余', '月额度剩余'])
  expect(result?.lines.map(line => line.value)).toEqual(['100%', '50%', '80%'])
  expect(result?.lines[0].description).toBeUndefined()
  expect(result?.lines.slice(1).every(line => line.description?.includes('重置时间'))).toBe(true)
  expect(result?.error).toBeUndefined()
})

it('distinguishes signed request clock skew from a key failure or an invalid payload', async () => {
  vi.stubGlobal('fetch', async () => failure('InvalidTimestamp', 400))
  const result = await createUsageService().read(model('plan'), 'zh-CN')
  expect(result?.error).toContain('同步系统时间')
  expect(result?.notice).toContain('同步系统时间')
  expect(result?.configurationRequired).toBe(false)
})

it('ignores invalid daily data and keeps a lone monthly quota in the sidebar', async () => {
  vi.stubGlobal('fetch', async () => success({ PlanType: 'Small', AFPDaily: null, AFPMonthly: plan.AFPMonthly }))
  const result = await createUsageService().read(model('plan/v3', { volcengineShowBalance: false }), 'zh-CN')
  const compact = renderUsageMeter(result!, 'zh-CN')
  expect(compact.rings[0]).toBeCloseTo(.5748)
  expect(compact.details).toContain('月额度剩余 57.48%')
  expect(compact.details).not.toContain('日额度')
})

it('shows only Agent Plan text quotas in order, preserves zero remaining and clears readings when the plan disappears', async () => {
  const empty = { Quota: 0, Used: 0, ResetTime: 0 }
  const fetcher = vi.fn().mockResolvedValueOnce(success(plan)).mockResolvedValueOnce(success({
    PlanType: '', AFPFiveHour: empty, AFPDaily: empty, AFPWeekly: empty, AFPMonthly: empty
  }))
  vi.stubGlobal('fetch', fetcher)
  const service = createUsageService(), selected = model('plan', { volcengineShowBalance: false })
  const result = await service.read(selected, 'en')
  expect(fetcher).toHaveBeenCalledWith(expect.stringContaining('Action=GetAFPUsage&'), expect.objectContaining({ method: 'POST', body: '{}' }))
  expect(result?.title).toBe('Volcengine Ark Agent Plan')
  expect(result?.lines.map(l => l.value)).toEqual(['75%', '0%', '57.48%'])
  const expanded = renderUsageMeter(result!, 'en')
  expect(expanded.lines.map(line => line.label)).toEqual(['5h remaining', '1w remaining', '1mo remaining'])
  expect(expanded.details).not.toContain('1d remaining')
  expect(result?.lines[0].progress).toBe(0.75)
  expect(result?.lines[0].description).toContain('Resets')
  expect(expanded.details).not.toContain('AFP')
  expect(expanded.rings).toEqual([.75])
  const inactive = await service.read(selected, 'zh-CN', true)
  expect(inactive?.lines.map(l => l.value)).toEqual(['暂无有效套餐'])
  expect(inactive?.error).toBeUndefined()
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('shows expired Coding Plan status alongside the wallet and clears the warning on renewal', async () => {
  let status = 'Expired'
  vi.stubGlobal('fetch', async (url: string) => url.includes('QueryBalanceAcct') ? balance()
    : success({ PlanType: 'Pro', Status: status, EndTime: '2027-01-01T00:00:00+08:00' }))
  const service = createUsageService(), selected = model('coding/v3')
  const expired = renderUsageMeter((await service.read(selected, 'zh-CN'))!, 'zh-CN')
  expect(expired.text).toContain('￥ 12.34 · Pro · 已到期')
  expect(expired.text).toContain('!')
  expect(expired.rings).toHaveLength(0)
  status = 'Running'
  const renewed = renderUsageMeter((await service.read(selected, 'zh-CN', true))!, 'zh-CN')
  expect(renewed.text).toBe('￥ 12.34')
  expect(renewed.details).toContain('Coding Plan Pro')
})

it('uses the Coding Plan subscription status without inventing a quota or confusing a generic 404 with no plan', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(success({ PlanType: 'Pro', Status: 'Running', EndTime: '2027-01-01T00:00:00+08:00' }))
    .mockResolvedValueOnce(failure('ResourceNotFound.Plan', 404)).mockResolvedValueOnce(failure('ResourceNotFound', 404))
  vi.stubGlobal('fetch', fetcher)
  const service = createUsageService(), selected = model('coding/v3', { volcengineShowBalance: false })
  const result = await service.read(selected, 'en')
  expect(fetcher).toHaveBeenCalledWith(expect.stringContaining('Action=GetPersonalPlan&'), expect.objectContaining({ body: '{"Plan":"CodingPlan"}' }))
  expect(result?.lines[0]).toMatchObject({ label: 'Coding Plan', value: 'Pro', description: expect.stringContaining('Expires') })
  expect(result?.lines[0].progress).toBeUndefined()
  const inactive = await service.read(selected, 'en', true)
  expect(inactive?.lines[0].value).toBe('No active plan')
  expect(inactive?.error).toBeUndefined()
  expect((await service.read(selected, 'en', true))?.error).toContain('Unrecognized')
})

it.each([
  { Fields: fields, DataCount: 1 }, { Fields: fields, DataCount: 0, Data: [[]] },
  { Fields: [...fields, fields[2]], DataCount: 0 }, { Fields: [{ Name: 'ReqCnt' }], DataCount: 0 },
  ...['', '-1', '1.5', '9007199254740992', null].map(total => ({ Fields: [{ Name: 'TotalTokens' }], DataCount: 1, Data: [[total]] }))
])('retains the wallet but does not turn invalid token data into zero %#', async payload => {
  vi.stubGlobal('fetch', async (url: string) => url.includes('QueryBalanceAcct') ? balance() : success(payload))
  const result = await createUsageService().read(model(), 'en')
  expect(result?.lines.map(l => l.value)).toEqual(['12.34'])
  expect(result?.error).toBeUndefined()
  expect(result?.notice).toBeUndefined()
  expect(result?.notes?.join(' ')).toContain('Inference usage')
})

it.each([403, 400])('keeps a PAYG usage denial (HTTP %i) local to the reading when billing succeeds', async status => {
  let denyBalance = false
  vi.stubGlobal('fetch', async (url: string) => url.includes('QueryBalanceAcct') && !denyBalance
    ? balance() : failure('AccessDenied', status))
  const service = createUsageService()
  const selected = model()
  const result = await service.read(selected, 'zh-CN')
  const view = renderUsageMeter(result!, 'zh-CN')
  expect(view.text).toBe('￥ 12.34')
  expect(view.error).toBeUndefined()
  expect(view.details).toContain('未获查询推理用量的权限')
  expect(view.details).not.toMatch(/访问密钥|配置|private/)
  const translated = await service.read(selected, 'en', false, true)
  expect(translated?.notes).toContain('Inference usage query not authorized.')
  expect(translated?.configurationRequired).toBeFalsy()
  const noBalance = await service.read(model('v3', { volcengineShowBalance: false }), 'en')
  expect(noBalance?.error).toContain('Volcengine access key')
  expect(noBalance?.configurationRequired).toBe(true)
  denyBalance = true
  const denied = await service.read(selected, 'en', true)
  expect(denied?.configurationRequired).toBe(true)
  expect(denied?.error).toContain('Volcengine access key')
  expect(denied?.lines).toEqual([])
})

it('keeps each cached item on transient failure, clears only denied readings and never displays raw errors', async () => {
  const service = createUsageService()
  let phase = 0
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('QueryBalanceAcct')) return phase === 1 ? failure('Forbidden', 403) : balance()
    return phase === 0 ? success(plan) : phase === 1 ? failure('TooManyRequests', 429) : failure('InvalidAccessKey', 401)
  })
  await service.read(model('plan/v3'), 'en')
  phase++
  const partial = await service.read(model('plan/v3'), 'en', true)
  expect(partial?.lines[0].value).toBe('75%')
  expect(partial?.error).toContain('Rate limited')
  expect(partial?.notice).toContain('Account balance')
  expect(partial?.configurationRequired).toBe(true)
  phase++
  const denied = await service.read(model('plan/v3'), 'en', true)
  expect(denied?.lines.map(l => l.value)).toEqual(['12.34'])
  expect(denied?.error).toContain('Volcengine access key')
  expect(JSON.stringify(denied)).not.toContain('private message')
})

it('skips missing credentials and cancels the two old-account queries when the access key changes', async () => {
  const service = createUsageService()
  const signals: AbortSignal[] = []
  vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
    const signal = options.signal!
    signals.push(signal)
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    return balance()
  })
  const empty = await service.read(model('v3', { volcengineSecretAccessKey: '' }), 'en')
  expect(empty?.configurationRequired).toBe(true)
  expect(signals).toHaveLength(0)
  const pending = service.read(model(), 'en')
  await vi.waitFor(() => expect(signals).toHaveLength(2))
  service.reconcile([model('v3', { volcengineAccessKeyId: 'another' })])
  expect(signals.every(s => s.aborted)).toBe(true)
  expect(await pending).toBeNull()
})

it('does not publish yesterday’s only reading if the request finishes after Beijing midnight', async () => {
  vi.useFakeTimers().setSystemTime(new Date('2026-12-31T15:59:59Z'))
  const service = createUsageService(), selected = model('v3', { volcengineShowBalance: false })
  const fetcher = vi.fn(async () => {
    vi.setSystemTime(new Date('2026-12-31T16:00:00Z'))
    return stats()
  })
  vi.stubGlobal('fetch', fetcher)
  expect(await service.read(selected, 'en')).toBeNull()
  expect((await service.read(selected, 'en'))?.lines[0].value).toBe('1,234,500')
  expect(fetcher).toHaveBeenCalledTimes(2)
})
