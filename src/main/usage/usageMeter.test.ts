import { renderUsageMeter } from './usageMeterTestView'
import { normalizeUsageSettings, type UsageContent } from '@shared/usageMeter'
import { aliyunBalanceLine } from './aliyunBalance'
import { parseBailian } from './bailianPresentation'
import { createUsageService } from './usageService'
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let service: ReturnType<typeof createUsageService>
const model = { id: 'm1', model: 'MiniMax-M2.7', providerId: 'p1', providerName: 'MiniMax CN', baseUrl: 'https://api.minimax.cn/anthropic', apiKey: 'test-secret' }
const row = { model_name: 'general', current_interval_status: 1, current_interval_total_percent: '100%', current_interval_used_percent: '20%',
  current_weekly_status: 3, current_weekly_total_percent: '100%', current_weekly_used_percent: '1%', end_time: 1776373200000 }
const payload = (changes = {}) => ({ base_resp: { status_code: 0 }, model_remains: [{ ...row, ...changes }] })
const fetcher = vi.fn()
// Observe the rendered HTML rather than a host-specific quota data schema.
const call = async (changes: Record<string, unknown> = {}) => {
  const selected = (changes.model ?? model) as typeof model
  const language = typeof changes.language === 'string' ? changes.language : 'zh-CN'
  const action = changes.action
  const usage = normalizeUsageSettings(changes.usage, selected.baseUrl)
  const content = await service.read({ ...selected, usage }, language, action === 'refresh', action === 'redisplay')
  return content && renderUsageMeter(content, language)
}
beforeEach(() => {
  service = createUsageService()
  fetcher.mockReset().mockImplementation(async (url: string) => Response.json(url.endsWith('/credits') ? { data: { total_credits: 0, total_usage: 0 } }
    : url.includes('/platform/usage/daily') ? { object: 'list', data: [] } : payload()))
  vi.stubGlobal('fetch', fetcher)
})
afterEach(() => { service.clear(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('shows available free quota and seven-day tokens without request or image counts', () => {
  const input = { user: { name: 'test' }, keyInfo: { workspace: 'test' }, free: [{ quotaTotal: 4500 }] }
  const selected = { ...model, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' }
  const summary = (tokens?: number) => renderUsageMeter(parseBailian({
    ...input, stats: { calls: 25, images: 3, tokens }
  }, 'zh-CN', selected), 'zh-CN')
  expect(summary(0).text).toBe('0')
  const usage = summary(1275000)
  expect(usage.text).toBe('1.28M')
  expect(usage.details).toContain('此 Key 近 7 天在线 Token 1,275,000')
  const missing = summary()
  expect(missing.rings).toHaveLength(0)
  expect(missing.details).toContain('4,500')
  expect(missing.details).not.toContain('近 7 天在线调用 25')
  expect(missing.details).not.toContain('图片数量: 3')
})

it('shows the shortest Bailian quota alongside a balance and all exact percentages in details', () => {
  const plan = parseBailian({
    user: { name: 'test' }, plan: true, subscription: {}, usage: { per5HourPercentage: 0.0009, per1MonthPercentage: 0.865 }
  }, 'zh-CN', { ...model, baseUrl: 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1' })
  expect(renderUsageMeter(plan, 'zh-CN').rings).toEqual([0.9991])
  plan.lines.unshift(aliyunBalanceLine({ Currency: 'CNY', AvailableCashAmount: '123.79', AvailableAmount: '123.79' }, 'zh-CN'))
  const compact = renderUsageMeter(plan, 'zh-CN')
  expect(compact.text).toBe('￥ 123.79')
  expect(compact.rings).toEqual([0.9991])
  expect(compact.details).toContain('5 小时 剩余 99.91%')
  expect(compact.details).toContain('月额度剩余 13.50%')
})

it('prioritizes even zero reported spend over tokens without hiding either in details', () => {
  const content: UsageContent = { title: 'Usage', lines: [
    { compactRole: 'balance', label: 'Balance', compactLabel: 'USD', value: '15' },
    { compactRole: 'tokens', label: 'Tokens', compactLabel: '', value: '8,000', compactValue: '8K' },
    { compactRole: 'spend', label: 'Spend today', compactLabel: 'Today', value: '$0' }
  ] }
  const compact = renderUsageMeter(content, 'en')
  expect(compact.text).toBe('USD 15')
  expect(renderUsageMeter({ ...content, lines: content.lines.slice(1) }, 'en').text).toBe('Today $0')
  expect(compact.details).toContain('Tokens 8,000')
  expect(compact.details).toContain('Spend today $0')
})

const vercel = { ...model, baseUrl: 'https://ai-gateway.vercel.sh/v1' }
const synthetic = { ...model, baseUrl: 'https://api.synthetic.new/anthropic' }
it('keeps Vercel team credits, Token Pass and its rolling limit separate across languages', async () => {
  const reset = '2027-01-01T00:00:00.000Z'
  fetcher.mockResolvedValueOnce(Response.json({
    balance: '95.50', total_used: '4.50',
    token_pass: { remaining: '12.34', resets_at: reset, window: { limit: '4.00', used: '1.25', resets_at: reset } }
  }))
  const result = await call({ model: vercel })
  expect(fetcher).toHaveBeenCalledWith('https://ai-gateway.vercel.sh/v1/credits',
    expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-secret' }), redirect: 'error' }))
  expect(result?.details).toContain('团队余额 (USD) 95.5')
  expect(result?.details).toContain('累计消费: USD 4.5')
  expect(result?.details).toContain('Token Pass 剩余 $12.34')
  expect(result?.details).toContain(new Date(reset).toLocaleString('zh-CN'))
  expect(result?.lines[0].progress).toBeCloseTo(2.75 / 4)
  const compact = await call({ model: vercel, action: 'redisplay', language: 'en' })
  expect(compact?.text).toBe('USD 95.5')
  expect(compact?.rings).toEqual([2.75 / 4])
  expect(compact?.dom.textContent).not.toContain('Spent')
  expect(compact?.details).toContain('Team balance')
  expect(fetcher).toHaveBeenCalledOnce()
})

it.each([null, { remaining: null, window: null }])('keeps team credits without reporting a missing pass as exhausted', async pass => {
  fetcher.mockResolvedValueOnce(Response.json({ balance: '0', token_pass: pass }))
  const result = await call({ model: vercel })
  expect(result?.details).toContain('团队余额 (USD) 0')
  expect(result?.details).not.toContain('Token Pass 剩余')
  expect(Boolean(result?.error)).toBe(pass !== null)
  expect(result?.lines).toHaveLength(0)
})

it.each([[0, 135], [31.5, 103.5], [140, 0]])('shows the Synthetic subscription after %s requests', async (requests, left) => {
  const renewsAt = '2027-01-01T05:00:00Z'
  fetcher.mockResolvedValueOnce(Response.json({ subscription: { requests, limit: 135, renewsAt } }))
  const result = await call({ model: synthetic, language: 'en' })
  expect(fetcher).toHaveBeenCalledWith('https://api.synthetic.new/v2/quotas',
    expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-secret' }), redirect: 'error' }))
  expect(result?.details).toContain('Requests remaining ' + left + ' / 135')
  expect(result?.lines[0].progress).toBeCloseTo(left / 135)
  expect(result?.details).toContain(new Date(renewsAt).toLocaleString('en'))
})

it.each([
  [vercel, { balance: '' }], [vercel, { balance: '1.50 USD' }],
  [synthetic, { subscription: { limit: 135 } }], [synthetic, { subscription: { limit: 135, requests: -1 } }]
] as const)('does not invent a balance or quota from an invalid reading', async (selected, body) => {
  fetcher.mockResolvedValueOnce(Response.json(body))
  const result = await call({ model: selected })
  expect(result?.error).toContain('无法识别')
  expect(result?.lines).toHaveLength(0)
})

const kimi = { ...model, baseUrl: 'https://api.kimi.com/coding/v1', model: 'kimi-for-coding' }
const kimiReset = '2027-02-08T13:19:04Z'
it('shows only the available Kimi Code windows and keeps the coding share within the monthly breakdown', async () => {
  fetcher.mockResolvedValueOnce(Response.json({ usages: {
    limit_5h: { used_ratio: '0.1234', reset_time: kimiReset },
    limit_month_total: { used_ratio: 0.72 },
    limit_month_code: { used_ratio: 0.41 }
  }, usage: { limit: '100', remaining: '70' } }))
  const result = await call({ model: kimi })
  expect(fetcher).toHaveBeenCalledWith('https://api.kimi.com/coding/v1/usages',
    expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-secret' }), redirect: 'error' }))
  expect(result?.title).toBe('Kimi Code')
  expect(result?.lines.map(line => line.value)).toEqual(['87.66%', '28%'])
  expect(result?.lines[0].progress).toBeCloseTo(0.8766)
  expect(result?.details).toContain(new Date(kimiReset).toLocaleString('zh-CN'))
  expect(result?.details).not.toContain('已用: 12.34%')
  expect(result?.details).not.toContain('Kimi Code 占月总额度: 41%')
  expect(result?.details).not.toContain('周额度')
  const compact = await call({ model: kimi, language: 'en', action: 'redisplay' })
  expect(compact?.rings).toEqual([0.8766])
  expect(compact?.details).toContain('Monthly quota remaining')
  expect(fetcher).toHaveBeenCalledOnce()
})

it('queries the global Kimi Code host for Anthropic and preserves zero usage and exhausted weekly quota', async () => {
  fetcher.mockResolvedValueOnce(Response.json({ usages: { limit_5h: { used_ratio: 0 }, limit_7d: { used_ratio: 1 } } }))
  const result = await call({ model: { ...kimi, baseUrl: 'https://api.kimi.ai/coding/' }, language: 'en' })
  expect(fetcher).toHaveBeenCalledWith('https://api.kimi.ai/coding/v1/usages', expect.anything())
  expect(result?.lines.map(line => line.progress)).toEqual([1, 0])
  expect(result?.details).toContain('Weekly quota remaining 0%')
  expect(result?.details).not.toMatch(/Monthly|Resets/)
})

it('checks zeroed Kimi ratios against consistent counters for the same window only', async () => {
  const empty = { used_ratio: 0, reset_time: kimiReset }
  const window = { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' }
  const resetTime = '2027-02-08T13:19:05.300Z'
  const usage = { limit: '100', used: '82', remaining: '18', resetTime }
  const detail = { ...usage, used: '100', remaining: '0' }
  const usages = { limit_5h: empty, limit_7d: empty }
  fetcher.mockResolvedValueOnce(Response.json({ usages, usage, limits: [
    { window: { duration: 1, timeUnit: 'TIME_UNIT_DAY' }, detail: usage }, { window, detail }
  ] }))
  const measured = await call({ model: kimi })
  expect(measured?.lines.map(line => line.value)).toEqual(['0%', '18%'])
  expect(measured?.details).not.toContain('同一周期')
  fetcher.mockResolvedValueOnce(Response.json({ usages, usage: { ...usage, resetTime: '2027-02-09T13:19:04Z' },
    limits: [{ window, detail: { ...detail, used: '23' } }] }))
  expect((await call({ model: kimi, action: 'refresh' }))?.lines.map(line => line.value)).toEqual(['100%', '100%'])
})

it('shows exhausted Kimi windows when zero remaining is omitted and keeps truly unused windows full', async () => {
  const empty = { used_ratio: 0, reset_time: kimiReset }
  const window = { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' }
  const resetTime = '2027-02-08T13:19:05.465054Z'
  const exhausted = { limit: '100', used: '100', resetTime }
  const unused = { limit: '100', remaining: '100', resetTime }
  const usages = { limit_5h: empty, limit_7d: empty }
  fetcher.mockResolvedValueOnce(Response.json({ usages, usage: unused, limits: [
    { window, detail: { limit: '100', used: '40', resetTime: '2027-02-08T08:19:05Z' } },
    { window, detail: exhausted }
  ] }))
  const result = await call({ model: kimi })
  expect(result?.lines.map(line => line.progress)).toEqual([0, 1])
  expect(result?.details).toContain('5 小时额度剩余 0%')
  fetcher.mockResolvedValueOnce(Response.json({ usages, usage: exhausted, limits: [{ window, detail: unused }] }))
  const refreshed = await call({ model: kimi, action: 'refresh' })
  expect(refreshed?.lines.map(line => line.progress)).toEqual([1, 0])
  expect(refreshed?.details).toContain('周额度剩余 0%')
})

it('does not use out-of-range Kimi counts or match counters without a valid reset time', async () => {
  const detail = { limit: 100, used: 101, resetTime: kimiReset }
  fetcher.mockResolvedValueOnce(Response.json({
    usages: { limit_5h: { used_ratio: 0, reset_time: kimiReset }, limit_7d: { used_ratio: 0, reset_time: '' } },
    limits: [{ window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' }, detail }],
    usage: { ...detail, used: 100 }
  }))
  const result = await call({ model: kimi })
  expect(result?.lines.map(line => line.value)).toEqual(['100%', '100%'])
  expect(result?.details).not.toContain('同一周期')
})

it('refreshes valid Kimi quotas independently of missing ratios, invalid reset times and unrelated counters', async () => {
  fetcher.mockResolvedValueOnce(Response.json({ usages: { limit_7d: { used_ratio: 0.1 } } }))
  expect((await call({ model: kimi }))?.lines[0].value).toBe('90%')
  fetcher.mockResolvedValueOnce(Response.json({ usages: {
    limit_5h: { used_ratio: 0.3, reset_time: '' },
    limit_7d: { reset_time: kimiReset },
    limit_month_total: { used_ratio: '0.42', reset_time: kimiReset },
    limit_month_code: { used_ratio: 'invalid' }
  }, limits: [null] }))
  const result = await call({ model: kimi, action: 'refresh' })
  expect(result?.error).toBeUndefined()
  expect(result?.lines.map(line => line.value)).toEqual(['70%', '58%'])
  expect(result?.lines[0].description).toBeUndefined()
  expect(result?.lines[1].description).toContain(new Date(kimiReset).toLocaleString('zh-CN'))
  expect(result?.details).not.toMatch(/周额度|占月总额度|Invalid Date/)
})

it.each(['', 'invalid', 42])('keeps a valid Kimi ratio without displaying an invalid reset time (%j)', async reset_time => {
  fetcher.mockResolvedValueOnce(Response.json({ usages: { limit_month_total: { used_ratio: 0.5, reset_time } } }))
  const result = await call({ model: kimi })
  expect(result?.lines.map(line => line.value)).toEqual(['50%'])
  expect(result?.details).not.toContain('重置')
})

it.each([{}, { limit_month_code: { used_ratio: 0.1 } }, { limit_5h: { used_ratio: '' } },
  { limit_7d: { used_ratio: 2 } }, { limit_month_total: { reset_time: kimiReset } }
])('rejects unrecognized Kimi Code quota data without inventing a remaining amount', async usages => {
  fetcher.mockResolvedValueOnce(Response.json({ usages, message: 'private-response' }))
  const result = await call({ model: kimi })
  expect(result?.error).toContain('无法识别')
  expect(result?.lines).toHaveLength(0)
  expect(result?.html).not.toContain('private-response')
})

const stepFun = { ...model, baseUrl: 'https://api.stepfun.com/v1' }
const stepPlan = { ...model, baseUrl: 'https://api.stepfun.com/step_plan' }
const credits = { type: 'subscription', total: '1600000000', remaining: '983000000', used_percent: 38.5625,
  resets_at_ms: null, expires_at_ms: 2000000000000 }
const planUsage = (changes = {}) => ({
  schema_version: 1, account: { id: 'private-account' },
  plan: { state: 'known', name: 'Token Plus', subscription: { id: 'private-subscription', expires_at_ms: 2010000000000 } },
  quota: { state: 'known', allowed: true, reason: null, windows: [], credit_buckets: [credits], ...changes }
})

it('uses the StepFun account balance without adding top-ups or vouchers to it', async () => {
  fetcher.mockResolvedValueOnce(Response.json({ object: 'account', type: 'prepaid', balance: 0,
    total_cash_balance: 11, total_voucher_balance: 26 }))
  const result = await call({ model: stepFun })
  expect(fetcher).toHaveBeenCalledWith('https://api.stepfun.com/v1/accounts',
    expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-secret' }), redirect: 'error' }))
  expect(result?.details).toContain('可用余额 0')
  expect(result?.details).not.toContain('累计充值: CNY 11')
  expect(result?.details).not.toContain('累计赠送: CNY 26')
  expect((await call({ model: stepFun, action: 'redisplay' }))?.dom.textContent).toContain('￥ 0')
  expect(fetcher).toHaveBeenCalledOnce()
})

it('keeps small StepFun balances and omits unavailable breakdowns', async () => {
  fetcher.mockResolvedValueOnce(Response.json({ object: 'account', type: 'postpaid', balance: 0.00012 }))
  const result = await call({ model: stepFun, language: 'en' })
  expect(result?.details).toContain('CNY available 0.00012')
  expect(result?.details).not.toContain('Postpaid')
  expect(result?.details).not.toMatch(/top-ups|vouchers/)
})

it('shows a zero-sized Step Plan allowance as credits without a percentage', async () => {
  fetcher.mockResolvedValueOnce(Response.json(planUsage({ credit_buckets: [{ type: 'subscription', total: '0', remaining: '0' }] })))
  const result = await call({ model: stepPlan })
  expect(result?.dom.textContent).toContain('0 Credits')
  expect(result?.lines).toHaveLength(0)
  expect(result?.details).not.toMatch(/%|NaN|Infinity/)
})

it('renders Step Plan remaining credits with separate reset, bucket expiry and subscription dates', async () => {
  fetcher.mockResolvedValueOnce(Response.json(planUsage()))
  const result = await call({ model: stepPlan })
  expect(fetcher).toHaveBeenCalledWith('https://api.stepfun.com/step_plan/v1/usage',
    expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-secret' }) }))
  expect(result?.lines[0]).toMatchObject({ value: '61.44%', progress: 0.614375 })
  expect(result?.details).not.toContain('Token Plus')
  expect(result?.details).not.toContain('983,000,000')
  expect(result?.details).toContain(new Date(credits.expires_at_ms).toLocaleString('zh-CN'))
  expect(result?.details).toContain(new Date(2010000000000).toLocaleString('zh-CN'))
  expect(result?.details).not.toMatch(/重置|private-|test-secret/)
  const english = await call({ model: stepPlan, language: 'en', action: 'redisplay' })
  expect(english?.details).toContain('Plan remaining 61.44%')
  expect(english?.details).toContain('61.44%')
  expect(fetcher).toHaveBeenCalledOnce()
})

it('distinguishes multiple credit sources, exhausted credits and no active Step Plan', async () => {
  fetcher.mockResolvedValueOnce(Response.json(planUsage({ allowed: false, reason: 'private-reason', credit_buckets: [
    { ...credits, total: '9007199254740993', remaining: '0', used_percent: 100, resets_at_ms: 1990000000000 },
    { ...credits, type: 'bonus', total: '100', remaining: '30', used_percent: 70 }
  ] })))
  const blocked = await call({ model: stepPlan })
  expect(blocked?.lines.map(line => line.progress)).toEqual([0, 0.3])
  expect(blocked?.details).not.toContain('9,007,199,254,740,993')
  expect(blocked?.details).toContain('重置')
  expect(blocked?.error).toContain('暂不可调用')
  expect(blocked?.html).not.toContain('private-reason')
  fetcher.mockResolvedValueOnce(Response.json({ ...planUsage({ allowed: false, reason: 'no_active_subscription', credit_buckets: [] }),
    plan: { state: 'known', name: null, subscription: null } }))
  const inactive = await call({ model: stepPlan, action: 'refresh' })
  expect(inactive?.details).toContain('暂无有效套餐')
  expect(inactive?.error).toBeUndefined()
  expect(inactive?.lines).toHaveLength(0)
})

it.each([
  [stepFun, { object: 'account', type: 'prepaid', total_cash_balance: 1 }],
  [stepPlan, { ...planUsage(), schema_version: 2 }],
  [stepPlan, planUsage({ state: 'unknown' })],
  [stepPlan, planUsage({ credit_buckets: [{ ...credits, remaining: 'invalid' }] })],
  [stepPlan, planUsage({ credit_buckets: [{ ...credits, remaining: '1600000001' }] })],
] as const)('rejects malformed StepFun responses without inventing a balance or quota', async (selected, body) => {
  fetcher.mockResolvedValueOnce(Response.json(body))
  const result = await call({ model: selected })
  expect(result?.error).toContain('无法识别')
  expect(result?.lines).toHaveLength(0)
})

it('recognizes exact provider hosts across protocols and hides other providers without a request', async () => {
  for (const baseUrl of ['https://example.com/minimax', 'https://api.minimax.cn.evil.test/v1', 'invalid']) {
    expect(await call({ model: { ...model, baseUrl } })).toBeNull()
  }
  expect(fetcher).not.toHaveBeenCalled()
  for (const host of ['api.minimax.cn', 'api.minimax.io']) {
    for (const path of ['/v1', '/anthropic']) {
      fetcher.mockClear()
      await call({ model: { ...model, baseUrl: `https://${host}${path}` }, action: 'refresh' })
      expect(fetcher).toHaveBeenCalledExactlyOnceWith(`https://${host}/backend/account/token_plan/remains_percent`,
        expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-secret' }) }))
    }
  }
})

it('reads both MiniMax M Plan percentages and honors exhausted windows independently', async () => {
  fetcher.mockResolvedValueOnce(Response.json(payload({ current_interval_used_percent: '8%',
    current_weekly_status: 1, current_weekly_used_percent: '19%' })))
  expect((await call())?.lines.map(line => line.value)).toEqual(['92%', '81%'])
  fetcher.mockResolvedValueOnce(Response.json(payload({ current_interval_status: 2, current_interval_used_percent: '99.99%',
    current_weekly_status: 1, current_weekly_used_percent: '58%' })))
  const current = await call({ action: 'refresh' })
  expect(current?.lines.map(line => line.value)).toEqual(['0%', '42%'])
  expect(current?.error).toBeUndefined()
})

it('normalizes boosted percentages against the actual limits and keeps the exact values in details', async () => {
  fetcher.mockResolvedValueOnce(Response.json(payload({ current_interval_used_percent: '10%', end_time: Date.now() + 3600000,
    current_weekly_status: 1, current_weekly_used_percent: '1.5%', current_weekly_total_percent: '150%' })))
  const result = await call()
  expect(result?.lines).toMatchObject([{ label: '5 小时剩余', value: '90%', progress: .9 }, { label: '周额度剩余', value: '148.5% / 150%', progress: .99 }])
  expect(result?.dom.textContent).not.toContain('总额度')
  expect(result?.dom.textContent).not.toContain('已用')
  expect(result?.details).not.toContain('总额度: 100%\n已用: 10%')
  expect(result?.details).not.toContain('总额度: 150%\n已用: 1.5%')
  expect(result?.details).toContain('重置')
  const chineseCompact = await call({ action: 'redisplay' })
  expect(chineseCompact?.rings).toEqual([.9])
  expect(chineseCompact?.dom.querySelector('button')?.getAttribute('aria-label')).toContain('5 小时剩余 90% · 周额度剩余 148.5% / 150%')
  const compact = await call({ action: 'redisplay', language: 'en' })
  expect(compact?.rings).toEqual([.9])
  expect(compact?.dom.querySelector('button')?.getAttribute('aria-label')).toContain('5h remaining 90% · Weekly quota remaining 148.5% / 150%')
  expect(compact?.details).toContain('Weekly quota remaining 148.5% / 150%')
  fetcher.mockResolvedValueOnce(Response.json(payload({ current_interval_status: 2, current_interval_used_percent: '100%',
    current_weekly_status: 2, current_weekly_total_percent: '150%', current_weekly_used_percent: '150%' })))
  const exhausted = await call({ action: 'redisplay' })
  // A redraw reuses the last snapshot until the next refresh.
  expect(exhausted?.lines[1].value).toBe('148.5% / 150%')
  const refreshed = await call({ action: 'refresh' })
  expect(refreshed?.lines).toMatchObject([{ value: '0%', progress: 0 }, { value: '0% / 150%', progress: 0 }])
  expect(refreshed?.rings).toEqual([0])
})

it('keeps a valid reading on malformed MiniMax percentages, statuses and missing totals', async () => {
  const initial = await call()
  for (const changes of [{ current_interval_status: 4 }, { current_interval_total_percent: '0%' },
    { current_interval_used_percent: 20 }, { current_interval_used_percent: '-1%' }, { current_interval_used_percent: '101%' },
    { current_interval_used_percent: '20' }, { current_interval_total_percent: null }]) {
    fetcher.mockResolvedValueOnce(Response.json(payload(changes)))
    const invalid = await call({ action: 'refresh' })
    expect(invalid?.error).toContain('无法识别')
    expect(invalid?.lines).toEqual(initial?.lines)
  }
})

it('shows a weekly-only MiniMax subscription without adding a five-hour window', async () => {
  fetcher.mockResolvedValueOnce(Response.json(payload({ current_interval_status: 3, current_weekly_status: 1 })))
  const weekly = await call()
  expect(weekly?.lines).toMatchObject([{ label: '周额度剩余', value: '99%' }])
  expect(weekly?.details).not.toContain('5h')
  fetcher.mockResolvedValueOnce(Response.json(payload({ current_interval_status: 3, current_weekly_status: 3 })))
  const notEntitled = await call({ model: { ...model, apiKey: 'no-plan' } })
  expect(notEntitled?.lines).toEqual([])
  expect(notEntitled?.error).toContain('通用额度')
})

it.each([1003, 1016])('recognizes MiniMax subscription key errors (%s)', async status_code => {
  fetcher.mockResolvedValueOnce(Response.json({ base_resp: { status_code, status_msg: 'private' } }))
  const result = await call()
  expect(result?.error).toContain('API Key')
  expect(result?.html).not.toContain('private')
})

it('reads the account general bucket regardless of the selected model and reuses its cache across models', async () => {
  fetcher.mockResolvedValueOnce(Response.json({ base_resp: { status_code: 0 }, model_remains: [
    { ...row, model_name: 'video' },
    { ...row, current_interval_used_percent: '0%', current_weekly_status: 1 }
  ] }))
  const first = await call({ model: { ...model, model: 'MiniMax-M3.1-Flash-Preview' } })
  expect(first?.lines.map(line => line.value)).toEqual(['100%', '99%'])
  const next = await call({ model: { ...model, id: 'another', model: 'MiniMax-M3' } })
  expect(next?.lines).toEqual(first?.lines)
  expect(next?.error).toBeUndefined()
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('shows plan quota categories and recomputes reset countdowns from cached data in both languages', async () => {
  vi.useFakeTimers()
  const now = Date.parse('2026-10-15T08:00:00Z')
  vi.setSystemTime(now)
  fetcher.mockResolvedValueOnce(Response.json(payload({ model_name: 'general', start_time: now - 4 * 3600000,
    end_time: now + 3600000, weekly_start_time: now - 4 * 86400000, weekly_end_time: now + 3 * 86400000,
    current_weekly_status: 1 })))
  const initial = await call({ model: { ...model, providerName: 'MiniMax' } })
  expect(initial?.title).toBe('MiniMax M Plan')
  expect(initial?.lines).toMatchObject([
    { label: '5 小时剩余', value: '80%', description: '约 1 小时后重置' },
    { label: '周额度剩余', value: '99%', description: '约 3 天后重置' }
  ])
  expect(initial?.details).not.toContain('总额度: 100%')
  expect(initial?.details).toContain('重置')
  vi.setSystemTime(now + 60000)
  const cached = await call({ language: 'en' })
  expect(cached?.lines).toMatchObject([
    { label: '5h remaining', description: 'Resets in 59m' },
    { label: 'Weekly quota remaining', description: 'Resets in 2d 23h' }
  ])
  expect(initial?.updatedAt).toBe(now)
  expect(cached?.updatedAt).toBe(now)
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('keeps the five-hour category when the API returns a shorter current interval', async () => {
  vi.useFakeTimers()
  const now = Date.parse('2026-10-15T12:00:00Z')
  vi.setSystemTime(now)
  fetcher.mockResolvedValueOnce(Response.json(payload({ model_name: 'general', start_time: now, end_time: now + 4 * 3600000 })))
  const detailed = await call()
  expect(detailed?.lines[0]).toMatchObject({ label: '5 小时剩余', description: '约 4 小时后重置' })
  expect(detailed?.details).toContain('约 4 小时后重置')
  const compact = await call({ action: 'redisplay' })
  expect(compact?.details).toContain('80%')
  const english = await call({ action: 'redisplay', language: 'en' })
  expect(english?.lines[0]).toMatchObject({ label: '5h remaining', description: 'Resets in 4h' })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('does not invent missing reset times or plan expiry, and marks elapsed windows without assuming replenishment', async () => {
  vi.useFakeTimers()
  const now = Date.parse('2026-10-15T08:00:00Z')
  vi.setSystemTime(now)
  fetcher.mockResolvedValueOnce(Response.json(payload({ start_time: now - 86370000, end_time: now + 30000 })))
  expect((await call())?.lines[0]).toMatchObject({ label: '5 小时剩余', description: '不到 1 分钟后重置' })
  vi.setSystemTime(now + 60000)
  const elapsed = await call()
  expect(elapsed?.lines[0]).toMatchObject({ value: '80%', description: '周期已结束，待刷新' })
  fetcher.mockResolvedValueOnce(Response.json(payload({ end_time: null })))
  const missing = await call({ action: 'refresh' })
  expect(missing?.lines).toEqual([{ label: '5 小时剩余', value: '80%', progress: .8 }])
  fetcher.mockResolvedValueOnce(Response.json(payload({ end_time: 'invalid', weekly_end_time: -1 })))
  expect((await call({ action: 'refresh' }))?.lines).toEqual(missing?.lines)
})

it('coalesces refreshes, caches automatically, and invalidates when credentials change', async () => {
  let complete!: (value: Response) => void
  fetcher.mockImplementationOnce(() => new Promise<Response>(resolve => { complete = resolve }))
  const first = call(), second = call({ action: 'refresh' })
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))
  complete(Response.json(payload()))
  await Promise.all([first, second])
  await call()
  expect(fetcher).toHaveBeenCalledTimes(1)
  await call({ model: { ...model, apiKey: 'replacement' } })
  expect(fetcher).toHaveBeenCalledTimes(2)
  await call({ action: 'refresh' })
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('preserves the last successful reading on malformed responses, backs off, and exposes no raw errors', async () => {
  const initial = await call()
  fetcher.mockResolvedValueOnce(Response.json(payload({ current_interval_used_percent: '-1%' })))
  const failed = await call({ action: 'refresh' })
  expect(failed?.lines).toEqual(initial?.lines)
  expect(failed?.updatedAt).toBe(initial?.updatedAt)
  expect(failed?.error).toBeTruthy()
  await call()
  expect(fetcher).toHaveBeenCalledTimes(2)
  fetcher.mockRejectedValueOnce(new Error('Bearer test-secret'))
  expect(JSON.stringify(await call({ action: 'refresh' }))).not.toContain('test-secret')
})

it('does not substitute another quota bucket and reports missing credentials and auth failures', async () => {
  expect((await call({ model: { ...model, apiKey: '' } }))?.error).toContain('API Key')
  expect(fetcher).not.toHaveBeenCalled()
  fetcher.mockResolvedValueOnce(new Response('', { status: 401 }))
  expect((await call())?.error).toContain('API Key')
  fetcher.mockResolvedValueOnce(Response.json({ base_resp: { status_code: 0 }, model_remains: [{ ...row, model_name: 'speech-hd' }] }))
  expect((await call({ action: 'refresh' }))?.lines).toEqual([])
})

it('bounds response size and request time', async () => {
  fetcher.mockResolvedValueOnce(new Response('x'.repeat(1024 * 1024 + 1)))
  expect((await call())?.error).toBeTruthy()
  vi.useFakeTimers()
  fetcher.mockImplementationOnce((_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new Error('cancelled')))
  }))
  const pending = call({ action: 'refresh' })
  await vi.advanceTimersByTimeAsync(15_000)
  expect((await pending)?.error).toContain('超时')
})

it('uses a fixed title regardless of provider name and renders native refresh controls', async () => {
  const providerName = '<script>alert("name")</script> & Quota'
  const result = await call({ model: { ...model, providerName } })
  expect(result?.dom.querySelector('script')).toBeNull()
  expect(result?.title).toBe('MiniMax M Plan')
  expect(result?.card.querySelector('strong')?.textContent).toBe('MiniMax M Plan')
  expect(result?.dom.textContent).not.toContain(providerName)
  expect(result?.details).not.toContain(providerName)
  expect(result?.card.querySelector('button[aria-label="立即刷新"]')).not.toBeNull()
})

it.each(['zh-CN', 'en'])('shows a cache timestamp in the card only after a failed refresh (%s)', async language => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const now = Date.now()
  const result = await call({ language })
  const updated = new Date(now).toLocaleString(language)
  expect(result?.details).not.toContain(updated)
  expect(result?.dom.textContent).not.toContain(updated)
  expect(result?.dom.querySelector('time, footer')).toBeNull()
  expect(result?.dom.querySelector('[data-details]')).toBeNull()
  const title = result?.dom.querySelector('button.usage-meter-summary')
  expect(result?.rings).toEqual([.8])
  expect(title?.getAttribute('aria-label')).toContain(result?.title)
  expect(title?.getAttribute('aria-label')).toContain('80%')
  expect(title?.getAttribute('aria-haspopup')).toBe('dialog')
  const compactInitial = await call({ language, action: 'redisplay' })
  expect(compactInitial?.details).toBe(result?.details)
  await call({ language, action: 'redisplay' })

  vi.setSystemTime(now + 60_000)
  const cached = await call({ language })
  expect(cached?.details).not.toContain(updated)
  expect(cached?.updatedAt).toBe(now)
  expect(fetcher).toHaveBeenCalledTimes(1)
  fetcher.mockResolvedValueOnce(new Response('', { status: 429 }))
  const failed = await call({ language, action: 'refresh' })
  expect(failed?.details).toContain(updated)
  expect(failed?.updatedAt).toBe(now)
  expect(failed?.error).toBeTruthy()
  const compact = await call({ language, action: 'redisplay' })
  expect(compact?.details).toBe(failed?.details)
})

it('keeps reset details available while redisplaying the same ring without refetching', async () => {
  const now = Date.now()
  fetcher.mockResolvedValueOnce(Response.json(payload({ model_name: 'general', start_time: now - 4 * 3600000,
    end_time: now + 3600000, weekly_start_time: now - 6 * 86400000, weekly_end_time: now + 86400000,
    current_weekly_status: 1 })))
  const compact = await call()
  expect(compact?.rings).toEqual([.8])
  const details = compact?.details
  expect(details).toContain('MiniMax M Plan')
  expect(details).toContain('重置')
  expect(details).not.toContain('更新于')
  expect(compact?.card.querySelector('button')?.getAttribute('aria-label')).toBe('立即刷新')
  const detailed = await call({ action: 'redisplay' })
  expect(detailed?.rings).toEqual(compact?.rings)
  const english = await call({ language: 'en', action: 'redisplay' })
  expect(english?.rings).toEqual(compact?.rings)
  expect(english?.details).toContain('Resets')
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('keeps compact cached quota with an accessible failure indicator', async () => {
  await call()
  await call({ action: 'redisplay' })
  fetcher.mockResolvedValueOnce(new Response('', { status: 429 }))
  const failed = await call({ action: 'refresh' })
  expect(failed?.rings).toEqual([.8])
  expect(failed?.dom.querySelector('[role="status"]')?.getAttribute('aria-label')).toContain('限流')
  expect(failed?.details).toContain('限流')
})

const mimo = { ...model, providerName: 'MiMo', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.6-pro' }
const mimoPlan = { ...mimo, baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1' }
const mimoBalancePayload = (changes = {}, isAvailable = true) => ({ object: 'balance', is_available: isAvailable, balance_infos: [{
  currency: 'CNY', cash_balance: '100.50', gift_balance: '20.00', frozen_balance: '10.25',
  credit_limit: '500.00', credit_available: '380.00', total_available: '500.50', ...changes
}] })
const mimoPlanPayload = (changes = {}) => ({ object: 'token_plan', plan_code: 'pro',
  period: { start_at: '2026-09-21 23:59:59', end_at: '2027-09-21 23:59:59' },
  quota: { total_credits: 10_000_000, used_credits: 1_500_000, remaining_credits: 8_500_000 },
  auto_renew: false, claw_enabled: true, ...changes })

it('queries the MiMo wallet across protocols and subtracts frozen funds without rounding errors', async () => {
  fetcher.mockImplementation(async (url: string) => Response.json(url.includes('/platform/usage/daily') ? { object: 'list', data: [] } : mimoBalancePayload()))
  for (const path of ['/v1', '/v1/', '/anthropic', '/anthropic/']) {
    const result = await call({ model: { ...mimo, baseUrl: `https://api.xiaomimimo.com${path}` }, action: 'refresh' })
    expect(fetcher).toHaveBeenCalledWith('https://api.xiaomimimo.com/v1/platform/balance', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer test-secret' }), redirect: 'error'
    }))
    expect(result?.title).toBe('MiMo')
    expect(result?.dom.textContent).toContain('490.25')
    expect(result?.rings).toHaveLength(0)
    expect(result?.details).not.toMatch(/总余额|现金余额|赠金余额|冻结金额|授信额度/)
  }
  const compact = await call({ model: mimo, action: 'redisplay', language: 'en' })
  expect(compact?.dom.textContent).toContain('￥ 490.25')
  expect(compact?.details).not.toContain('Frozen balance: CNY 10.25')
  expect(fetcher).toHaveBeenCalledTimes(8)
})

it.each([
  ['0.30', '0.29', '0.01', true, '0.01'], ['0.00', '0.01', '-0.01', false, '-0.01'],
  ['0.00', '0.00', '0.00', false, '0'], ['9007199254740993.20', '0.10', '9007199254740993.10', true, '9007199254740993.1']
])('preserves exact MiMo monetary values: %s minus %s', async (total, frozen, available, isAvailable, compact) => {
  fetcher.mockResolvedValueOnce(Response.json(mimoBalancePayload({ currency: 'USD', total_available: total, frozen_balance: frozen }, isAvailable)))
  const result = await call({ model: mimo, language: 'en' })
  expect(result?.text).toBe(`USD ${compact}${isAvailable ? '' : '!'}`)
  expect(result?.details).toContain(`USD available ${available}`)
  expect(result?.error).toBe(isAvailable ? undefined : 'Insufficient balance for API calls.')
})

it.each(['cn', 'sgp', 'ams'])('queries the MiMo %s plan host without switching region or using the wallet endpoint', async region => {
  vi.useFakeTimers().setSystemTime(new Date('2026-11-08T00:00:00Z'))
  fetcher.mockImplementation(async () => Response.json(mimoPlanPayload()))
  for (const path of ['/v1', '/anthropic/']) {
    const result = await call({ model: { ...mimoPlan, baseUrl: `https://token-plan-${region}.xiaomimimo.com${path}` }, action: 'refresh' })
    expect(fetcher).toHaveBeenLastCalledWith(`https://token-plan-${region}.xiaomimimo.com/v1/platform/token_plan`, expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer test-secret' })
    }))
    expect(result?.title).toBe('MiMo Token Plan')
    expect(result?.lines).toMatchObject([{ label: '套餐额度剩余', value: '85%', progress: .85,
      description: `周期结束: ${new Date('2027-09-21T23:59:59Z').toLocaleString('zh-CN')}` }])
    expect(result?.details).not.toMatch(/总额度|已用|自动续费|MiMo Claw/)
    expect(result?.details).not.toContain('月额度')
    expect(result?.error).toBeUndefined()
  }
})

it('sums daily MiMo model and plugin rows in millionths by currency and changes days at UTC midnight', async () => {
  vi.useFakeTimers().setSystemTime(new Date('2026-11-08T23:59:45Z'))
  const date = '2026-11-08', resource = { date, currency: 'CNY', masked_api_key: 'hidden-key', request_count: 2 }
  const rows = [
    { ...resource, resource_type: 'model', total_tokens: 1000, consumed_amount: '0.012345' },
    { ...resource, resource_type: 'plugin', consumed_amount: '0.000001', request_count: 1 },
    { ...resource, currency: 'USD', resource_type: 'model', total_tokens: 1, consumed_amount: '9007199254740993.000001' }
  ]
  fetcher.mockImplementation(async (url: string) => {
    if (url.endsWith('/balance')) return Response.json(mimoBalancePayload())
    return Response.json({ object: 'list', data: url.endsWith(date) ? rows : [] })
  })
  const first = await call({ model: mimo })
  expect(fetcher).toHaveBeenCalledWith('https://api.xiaomimimo.com/v1/platform/usage/daily?start_date=2026-11-08&end_date=2026-11-08',
    expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-secret' }) }))
  expect(first?.details).toContain('账户今日消费（UTC） CNY 0.012346')
  expect(first?.details).toContain('USD 9007199254740993.000001')
  expect(first?.details).toContain('模型 Token 数: 1,000')
  expect(first?.details).not.toContain('请求次数: 3')
  expect(first?.details).not.toContain('hidden-key')
  vi.advanceTimersByTime(20000)
  const next = await call({ model: mimo, language: 'en' })
  expect(next?.details).not.toContain('USD 0')
  expect(next?.details).not.toContain('0.012346')
  expect(next?.details).toContain('490.25')
  expect(fetcher).toHaveBeenCalledTimes(3)
  expect(fetcher.mock.calls[2][0]).toContain('start_date=2026-11-09&end_date=2026-11-09')
})

it('keeps the MiMo wallet on malformed daily data and only retries the failed query', async () => {
  vi.useFakeTimers().setSystemTime(new Date('2026-11-08T12:00:00Z'))
  fetcher.mockImplementation(async (url: string) => Response.json(url.endsWith('/balance') ? mimoBalancePayload() :
    { object: 'list', data: [{ date: '2026-11-08', resource_type: 'plugin', currency: 'CNY', consumed_amount: '12x', request_count: 1 }] }))
  const result = await call({ model: mimo })
  expect(result?.details).toContain('490.25')
  expect(result?.details).toContain('今日消费暂不可用')
  expect(result?.error).toBeUndefined()
  expect(result?.text).not.toContain('!')
  vi.advanceTimersByTime(60000)
  fetcher.mockResolvedValueOnce(Response.json({ object: 'list', data: [] }))
  expect((await call({ model: mimo }))?.details).not.toContain('今日消费暂不可用')
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('marks cached daily spend on transient failures and discards it across UTC midnight', async () => {
  vi.useFakeTimers().setSystemTime(new Date('2026-11-08T23:59:10Z'))
  const daily = { object: 'list', data: [{ date: '2026-11-08', resource_type: 'plugin', currency: 'CNY', consumed_amount: '0.123456', request_count: 1 }] }
  fetcher.mockResolvedValueOnce(Response.json(mimoBalancePayload())).mockResolvedValueOnce(Response.json(daily))
  await call({ model: mimo })
  fetcher.mockImplementation(async (url: string) => url.endsWith('/balance') ? Response.json(mimoBalancePayload({}, false)) : Response.json({}))
  const failed = await call({ model: mimo, action: 'refresh' })
  expect(failed?.error).toContain('余额不足')
  expect(failed?.error).not.toContain('今日消费刷新失败')
  expect(failed?.details).toContain('今日消费刷新失败')
  expect(failed?.details).toContain('0.123456')
  const compact = await call({ model: mimo, action: 'redisplay', language: 'en' })
  expect(compact?.text).toContain('!')
  expect(compact?.details).toContain('Daily spend refresh failed')
  expect(compact?.details).toContain('Account spend today (UTC) CNY 0.123456')
  vi.advanceTimersByTime(50000)
  const next = await call({ model: mimo })
  expect(next?.details).not.toContain('0.123456')
  expect(next?.details).toContain('今日消费暂不可用')
  expect(fetcher).toHaveBeenCalledTimes(5)
})

it('keeps MiMo wallet, plan, region and credential caches separate and never reuses stale account data', async () => {
  vi.useFakeTimers().setSystemTime(new Date('2026-11-08T00:00:00Z'))
  fetcher.mockImplementation(async (url: string) => Response.json(url.endsWith('/balance') ? mimoBalancePayload()
    : url.endsWith('/token_plan') ? mimoPlanPayload() : { object: 'list', data: [] }))
  await call({ model: mimo })
  await call({ model: mimoPlan })
  const plan = await call({ model: mimoPlan, action: 'redisplay', language: 'en' })
  expect(plan?.rings).toEqual([.85])
  expect(plan?.details).not.toContain('Auto-renew: Off')
  expect((await call({ model: mimo, action: 'redisplay' }))?.dom.textContent).toContain('490.25')
  expect(fetcher).toHaveBeenCalledTimes(3)
  fetcher.mockResolvedValueOnce(new Response('', { status: 403 }))
  const otherKey = await call({ model: { ...mimoPlan, apiKey: 'other-key' } })
  expect(otherKey?.lines).toEqual([])
  expect(otherKey?.details).not.toContain('85%')
  expect(otherKey?.error).toContain('API Key')
  fetcher.mockResolvedValueOnce(new Response('', { status: 429 }))
  const otherRegion = await call({ model: { ...mimoPlan, baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1' } })
  expect(otherRegion?.lines).toEqual([])
  expect(otherRegion?.error).toContain('限流')
  expect((await call({ model: mimoPlan }))?.lines[0].value).toBe('85%')
  expect(fetcher).toHaveBeenCalledTimes(5)
})

it('shows exhausted and zero-total MiMo plans and marks ended cached periods without inventing a reset', async () => {
  vi.useFakeTimers().setSystemTime(new Date('2027-09-21T23:59:00Z'))
  fetcher.mockResolvedValueOnce(Response.json(mimoPlanPayload({ quota: { total_credits: 100, used_credits: 120, remaining_credits: 0 } })))
  const result = await call({ model: mimoPlan })
  expect(result?.lines).toMatchObject([{ value: '0%', progress: 0 }])
  vi.setSystemTime(new Date('2027-09-22T00:00:00Z'))
  const ended = await call({ model: mimoPlan })
  expect(ended?.error).toContain('周期已结束')
  expect(ended?.lines[0].value).toBe('0%')
  expect(fetcher).toHaveBeenCalledTimes(1)
  fetcher.mockResolvedValueOnce(Response.json(mimoPlanPayload({ quota: { total_credits: 0, used_credits: 0, remaining_credits: 0 } })))
  const zero = await call({ model: mimoPlan, action: 'refresh' })
  expect(zero?.rings).toHaveLength(0)
  expect(zero?.dom.textContent).toContain('0 Credits')
  expect(zero?.dom.textContent).not.toContain('NaN')
})

it('preserves MiMo readings on malformed financial data and rejects invalid periods and quota values', async () => {
  vi.useFakeTimers().setSystemTime(new Date('2026-11-08T00:00:00Z'))
  fetcher.mockResolvedValueOnce(Response.json(mimoBalancePayload()))
  const balance = await call({ model: mimo })
  for (const bad of [mimoBalancePayload({ total_available: null }), mimoBalancePayload({ frozen_balance: '-1.00' }),
    mimoBalancePayload({ gift_balance: '<script>secret</script>' }), { ...mimoBalancePayload(), balance_infos: [] }]) {
    fetcher.mockResolvedValueOnce(Response.json(bad))
    const result = await call({ model: mimo, action: 'refresh' })
    expect(result?.dom.textContent).toContain('490.25')
    expect(result?.updatedAt).toBe(balance?.updatedAt)
    expect(result?.error).toContain('无法识别')
    expect(result?.html).not.toContain('secret')
  }
  fetcher.mockResolvedValueOnce(Response.json(mimoPlanPayload()))
  const plan = await call({ model: mimoPlan })
  for (const changes of [{ quota: { total_credits: 100, used_credits: 10, remaining_credits: 100 } },
    { quota: { total_credits: 100, used_credits: -1, remaining_credits: 101 } },
    { quota: { total_credits: 1e20, used_credits: 0, remaining_credits: 1e20 } },
    { period: { start_at: '2026-02-30 00:00:00', end_at: '2027-09-21 23:59:59' } },
    { period: { start_at: '2027-09-21 23:59:59', end_at: '2026-09-21 23:59:59' } }, { auto_renew: 'false' }]) {
    fetcher.mockResolvedValueOnce(Response.json(mimoPlanPayload(changes)))
    const result = await call({ model: mimoPlan, action: 'refresh' })
    expect(result?.lines).toEqual(plan?.lines)
    expect(result?.error).toContain('无法识别')
  }
})

it('hides unsupported MiMo hosts and paths without querying', async () => {
  for (const baseUrl of ['https://api.xiaomimimo.com.example/v1', 'https://token-plan-us.xiaomimimo.com/v1',
    'https://proxy.example/api.xiaomimimo.com/v1', 'https://api.xiaomimimo.com/proxy/v1', 'https://token-plan-cn.xiaomimimo.com/v10']) {
    expect(await call({ model: { ...mimo, baseUrl } })).toBeNull()
  }
  expect(fetcher).not.toHaveBeenCalled()
})

const deepseek = { ...model, providerName: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash' }
const balance = { currency: 'CNY', total_balance: '110.00001', granted_balance: '10.00', topped_up_balance: '100.00001' }
const balancePayload = (changes = {}) => ({ is_available: true, balance_infos: [balance], ...changes })

it('recognizes DeepSeek URLs and keeps exact balances in the details without breakdowns or quota progress', async () => {
  fetcher.mockImplementation(async () => Response.json(balancePayload()))
  for (const baseUrl of ['https://api.deepseek.com', 'https://api.deepseek.com/v1', 'https://api.deepseek.com/anthropic']) {
    const result = await call({ model: { ...deepseek, baseUrl }, action: 'refresh' })
    expect(fetcher).toHaveBeenLastCalledWith('https://api.deepseek.com/user/balance', expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-secret' }) }))
    expect(result?.title).toBe('DeepSeek 余额')
    expect(result?.details).toContain('CNY 可用余额')
    expect(result?.text).toBe('￥ 110')
    expect(result?.details).toContain('110.00001')
    expect(result?.dom.textContent).not.toContain('赠金余额')
    expect(result?.details).not.toMatch(/赠金余额|充值余额/)
    expect(result?.dom.querySelector('button.usage-meter-summary')).not.toBeNull()
    expect(result?.dom.querySelector('footer')).toBeNull()
    expect(result?.rings).toHaveLength(0)
    expect(result?.dom.textContent).not.toMatch(/重置|%/)
    expect(result?.error).toBeUndefined()
  }
  const compact = await call({ model: { ...deepseek, model: 'another-model' }, action: 'redisplay' })
  expect(compact?.text).toBe('￥ 110')
  expect(compact?.details).not.toContain('赠金余额: 10.00\n充值余额: 100.00001')
  expect(fetcher).toHaveBeenCalledTimes(3)
  for (const baseUrl of ['https://api.deepseek.com.example/v1', 'https://proxy.example/deepseek']) expect(await call({ model: { ...deepseek, baseUrl } })).toBeNull()
  expect(fetcher).toHaveBeenCalledTimes(3)
  await call()
  expect(fetcher).toHaveBeenCalledTimes(4)
  expect(fetcher.mock.calls[3][0]).toContain('minimax.cn')
})

it('keeps currencies separate and reports zero or negative unavailable balances', async () => {
  fetcher.mockResolvedValueOnce(Response.json(balancePayload({ balance_infos: [balance, { ...balance, currency: 'USD', total_balance: '0.000001' }] })))
  await call({ model: deepseek })
  const multi = await call({ model: deepseek, action: 'redisplay', language: 'en' })
  expect(multi?.dom.textContent).toContain('￥ 110 · USD <0.01')
  expect(multi?.details).not.toContain('Granted balance')
  const detailed = await call({ model: deepseek, action: 'redisplay', language: 'en' })
  expect(detailed?.details).toContain('CNY available 110.00001\n\nUSD available 0.000001')
  await call({ model: deepseek, action: 'redisplay' })
  fetcher.mockResolvedValueOnce(Response.json(balancePayload({ is_available: false, balance_infos: [{ ...balance, total_balance: '0.00', granted_balance: '0.00', topped_up_balance: '0.00' }] })))
  const empty = await call({ model: deepseek, action: 'refresh' })
  expect(empty?.text).toBe('￥ 0!')
  expect(empty?.dom.querySelector('[role="status"]')?.getAttribute('aria-label')).toContain('余额不足')
  fetcher.mockResolvedValueOnce(Response.json(balancePayload({ is_available: false, balance_infos: [{ ...balance, total_balance: '-0.001' }] })))
  expect((await call({ model: deepseek, action: 'refresh' }))?.text).toBe('￥ >-0.01!')
})

it('retains the last DeepSeek balance on invalid responses and clears notices after recovery', async () => {
  fetcher.mockResolvedValueOnce(Response.json(balancePayload()))
  const initial = await call({ model: deepseek })
  for (const data of [null, { error: { message: 'secret' } }, balancePayload({ is_available: 'false' }), balancePayload({ balance_infos: [balance, balance] }),
    balancePayload({ balance_infos: [{ ...balance, total_balance: 'NaN' }] }), balancePayload({ balance_infos: [{ ...balance, granted_balance: null }] })]) {
    fetcher.mockResolvedValueOnce(Response.json(data))
    const failed = await call({ model: deepseek, action: 'refresh' })
    expect(failed?.text).toBe('￥ 110!')
    expect(failed?.details).toContain('110.00001')
    expect(failed?.updatedAt).toBe(initial?.updatedAt)
    expect(failed?.error).toBeTruthy()
    expect(failed?.html).not.toContain('secret')
  }
  fetcher.mockResolvedValueOnce(new Response('', { status: 401 }))
  expect((await call({ model: deepseek, action: 'refresh' }))?.error).toContain('API Key')
  fetcher.mockResolvedValueOnce(Response.json(balancePayload({ is_available: false, balance_infos: [] })))
  expect((await call({ model: deepseek, action: 'refresh' }))?.error).toContain('余额不足')
  fetcher.mockResolvedValueOnce(Response.json(balancePayload()))
  expect((await call({ model: deepseek, action: 'refresh' }))?.error).toBeUndefined()
})

it('queries Moonshot regional balances without summing negative cash and vouchers', async () => {
  const data = { code: 0, status: true, scode: '0x0', data: { available_balance: 46.58893, voucher_balance: 46.58893, cash_balance: -3.00001 } }
  fetcher.mockImplementation(async () => Response.json(data))
  for (const [host, currency, compactCurrency] of [['api.moonshot.cn', 'CNY', '￥'], ['api.moonshot.ai', 'USD', 'USD']]) {
    const provider = { ...model, providerName: 'Kimi', baseUrl: `https://${host}/v1` }
    const result = await call({ model: provider })
    expect(fetcher).toHaveBeenLastCalledWith(`https://${host}/v1/users/me/balance`, expect.anything())
    expect(result?.details).toContain(`${currency} 可用余额`)
    expect(result?.dom.textContent).toContain('46.59')
    expect(result?.dom.textContent).not.toContain('-3.00001')
    expect(result?.details).not.toContain('现金余额: -3.00001')
    expect(result?.details).toContain(`${currency} 可用余额 46.58893`)
    expect(result?.rings).toHaveLength(0)
    const compact = await call({ model: provider, action: 'redisplay', language: 'en' })
    expect(compact?.text).toBe(`${compactCurrency} 46.59`)
    expect(compact?.details).not.toContain('Voucher balance')
    await call({ model: provider, action: 'redisplay' })
  }
  expect(fetcher).toHaveBeenCalledTimes(2)
  const provider = { ...model, baseUrl: 'https://api.moonshot.cn/v1' }
  fetcher.mockResolvedValueOnce(Response.json({ ...data, code: 1 }))
  const failed = await call({ model: provider, action: 'refresh' })
  expect(failed?.dom.textContent).toContain('46.59')
  expect(failed?.details).toContain('46.58893')
  expect(failed?.error).toBeTruthy()
  fetcher.mockResolvedValueOnce(Response.json({ ...data, data: { available_balance: 0, voucher_balance: 0, cash_balance: 0 } }))
  expect((await call({ model: provider, action: 'refresh' }))?.error).toContain('余额不足')
})

it('keeps OpenRouter account and key readings separate and handles organization restrictions', async () => {
  const provider = { ...model, baseUrl: 'https://openrouter.ai/api' }
  const key = { data: { limit: 20, limit_remaining: 15, usage: 5 } }
  const credits = { data: { total_credits: 100.5, total_usage: 25.75, grant_credits: 250, grant_usage: 102.43 } }
  fetcher.mockImplementation(async (url: string) => Response.json(url.endsWith('/key') ? key : credits))
  const result = await call({ model: provider })
  expect(fetcher).toHaveBeenCalledWith('https://openrouter.ai/api/v1/credits',
    expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-secret' }) }))
  expect(result?.details).toContain('密钥剩余额度 USD 15')
  expect(result?.details).toContain('账户剩余积分 74.75')
  expect(result?.card.querySelectorAll('progress')).toHaveLength(1)
  expect(result?.card.querySelector('progress')?.position).toBe(.75)
  expect(result?.rings).toHaveLength(0)
  expect(result?.details).not.toContain('有效赠额: 250')
  expect(result?.details).not.toContain('赠额已用（含预留）: 102.43')
  expect((await call({ model: provider, action: 'redisplay', language: 'en' }))?.details).toContain('Account credits left 74.75')
  expect(fetcher).toHaveBeenCalledTimes(2)
  fetcher.mockImplementation(async (url: string) => url.endsWith('/key') ? Response.json(key) : new Response('private', { status: 403 }))
  const denied = await call({ model: provider, action: 'refresh' })
  expect(denied?.details).toContain('组织账户')
  expect(denied?.details).not.toMatch(/74.75|private/)
  expect(denied?.dom.textContent).toContain('USD 15')
  expect(denied?.text).toContain('!')
  expect(denied?.card.textContent).not.toContain('配置')
  fetcher.mockImplementation(async (url: string) => url.endsWith('/key') ? Response.json(key) : new Response('', { status: 500 }))
  expect((await call({ model: provider, action: 'refresh' }))?.details).not.toContain('74.75')
})

it('limits an OpenRouter key permission failure to its own reading when credits succeed', async () => {
  const provider = { ...model, baseUrl: 'https://openrouter.ai/api' }
  let creditsDenied = false
  fetcher.mockImplementation(async (url: string) => url.endsWith('/key') || creditsDenied
    ? new Response('private', { status: 403 }) : Response.json({ data: { total_credits: 10, total_usage: 10 } }))
  const result = await call({ model: provider })
  expect(result?.text).toBe('账户 0')
  expect(result?.details).toContain('未获查询密钥额度的权限')
  expect(result?.details).not.toMatch(/配置|API Key|private/)
  expect(result?.error).toBeUndefined()
  const en = await call({ model: provider, action: 'redisplay', language: 'en' })
  expect(en?.details).toContain('Key limit query not authorized')
  creditsDenied = true
  const denied = await call({ model: provider, action: 'refresh' })
  expect(denied?.error).toContain('API Key')
  expect(denied?.card.textContent).toContain('配置')
})

it('shows OpenRouter key query errors only in details when account credits are available', async () => {
  const provider = { ...model, baseUrl: 'https://openrouter.ai/api' }
  fetcher.mockImplementation(async (url: string) => url.endsWith('/key') ? new Response('', { status: 429 })
    : Response.json({ data: { total_credits: 10, total_usage: 10 } }))
  const result = await call({ model: provider })
  expect(result?.text).toBe('账户 0')
  expect(result?.error).toBeUndefined()
  expect(result?.details).toContain('密钥额度暂不可用')
  expect(result?.details).toContain('限流')
})

it('keeps zero account credits visible with a scoped warning until an independent retry succeeds', async () => {
  vi.useFakeTimers().setSystemTime(new Date('2026-11-08T12:00:00Z'))
  const provider = { ...model, baseUrl: 'https://openrouter.ai/api' }
  const key = { data: { limit: 100, limit_remaining: 100, usage: 0 } }
  fetcher.mockResolvedValueOnce(Response.json(key))
  await call({ model: provider })
  await call({ model: provider, action: 'redisplay' })
  vi.advanceTimersByTime(300000)
  fetcher.mockResolvedValueOnce(Response.json(key)).mockResolvedValueOnce(new Response('private', { status: 429 }))
  const limited = await call({ model: provider })
  expect(limited?.text).toBe('账户 0!')
  expect(limited?.details).toContain('累计消费: USD 0')
  expect(limited?.details).toContain('密钥剩余额度 USD 100')
  expect(limited?.details).toContain('账户积分刷新失败')
  expect(limited?.details).toContain('限流')
  expect(limited?.details).not.toContain('private')
  const details = await call({ model: provider, action: 'redisplay', language: 'en' })
  expect(details?.error).toContain('Account credits refresh failed')
  expect(details?.error).toContain(new Date('2026-11-08T12:00:00Z').toLocaleString('en'))
  vi.advanceTimersByTime(60000)
  fetcher.mockResolvedValueOnce(Response.json({ data: { total_credits: 2, total_usage: 1 } }))
  const recovered = await call({ model: provider })
  expect(recovered?.error).toBeUndefined()
  expect(recovered?.details).toContain('账户剩余积分 1')
  expect(recovered?.details).not.toMatch(/更新于|刷新失败/)
  expect(fetcher).toHaveBeenCalledTimes(5)
  expect(fetcher.mock.calls[4][0]).toMatch(/\/credits$/)
})

it('reports each failed OpenRouter reading without leaking old values to another key', async () => {
  const provider = { ...model, baseUrl: 'https://openrouter.ai/api' }
  fetcher.mockResolvedValueOnce(Response.json({ data: { limit: 100, limit_remaining: 45, usage: 55 } }))
  await call({ model: provider })
  fetcher.mockImplementation(async () => new Response('', { status: 500 }))
  const failed = await call({ model: provider, action: 'refresh' })
  expect(failed?.error).toContain('密钥额度刷新失败')
  expect(failed?.error).toContain('账户积分刷新失败')
  const changed = await call({ model: { ...provider, apiKey: 'changed' } })
  expect(changed?.details).not.toMatch(/USD 45|账户剩余积分 0/)
  expect(changed?.error).toContain('账户积分暂不可用')
  expect(changed?.error).toContain('密钥额度暂不可用')
  const missing = await call({ model: { ...provider, apiKey: '' } })
  expect(missing?.error).toBe('请检查当前模型的 API Key。')
  expect(missing?.card.textContent).toContain('配置')
})

it('discards both readings if the account request is invalidated after the key query completed', async () => {
  const provider = { ...model, baseUrl: 'https://openrouter.ai/api' }
  let finish!: (response: Response) => void
  fetcher.mockResolvedValueOnce(Response.json({ data: { limit: 10, limit_remaining: 5, usage: 5 } }))
    .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
  const pending = service.read(provider, 'en')
  await vi.waitFor(async () => expect((await service.read(provider, 'en', false, true))?.lines[0]?.value).toBe('USD 5'))
  service.reconcile([{ ...provider, apiKey: 'changed' }])
  expect(fetcher.mock.calls[1][1].signal.aborted).toBe(true)
  finish(Response.json({ data: { total_credits: 12, total_usage: 2 } }))
  expect(await pending).toBeNull()
})

it('does not publish stale credits if a concurrent refresh loses access while the key request is pending', async () => {
  const provider = { ...model, baseUrl: 'https://openrouter.ai/api' }
  let finish!: (response: Response) => void
  fetcher.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
    .mockResolvedValueOnce(Response.json({ data: { total_credits: 105, total_usage: 20 } }))
    .mockResolvedValueOnce(new Response('', { status: 403 }))
  const snapshot = () => service.read(provider, 'en', false, true)
  const first = service.read(provider, 'en')
  await vi.waitFor(async () => expect((await snapshot())?.lines[0]?.value).toBe('85'))
  const refreshed = service.read(provider, 'en', true)
  await vi.waitFor(async () => expect((await snapshot())?.notice).toContain('Organization'))
  finish(Response.json({ data: { limit: 5, limit_remaining: 1, usage: 4 } }))
  for (const result of await Promise.all([first, refreshed])) {
    expect(result?.lines.map(line => line.value)).toEqual(['USD 1'])
    expect(result?.notice).toContain('Organization')
    expect(result?.configurationRequired).toBeFalsy()
  }
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('shows OpenRouter key limits and spend without presenting them as account balance', async () => {
  const provider = { ...model, providerName: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' }
  const data = { limit: 100, limit_remaining: 74.5, limit_reset: 'monthly', usage: 25.5, usage_daily: 0, usage_weekly: 3.5, usage_monthly: 5.5, expires_at: '2027-12-31T23:59:59Z' }
  fetcher.mockResolvedValueOnce(Response.json({ data }))
  const result = await call({ model: provider })
  expect(fetcher).toHaveBeenCalledWith('https://openrouter.ai/api/v1/key', expect.anything())
  expect(result?.details).toContain('USD 74.5')
  expect(result?.details).toContain('密钥剩余额度')
  expect(result?.dom.textContent).not.toMatch(/消费|重置周期|密钥到期/)
  expect(result?.details).toContain('今日消费（UTC）: USD 0')
  expect(result?.details).toContain('额度重置周期: 每月')
  expect(result?.details).toContain('密钥到期时间')
  expect(result?.details).not.toContain('不代表账户余额')
  expect(result?.rings).toHaveLength(0)
  await call({ model: provider, action: 'redisplay' })
  expect(fetcher).toHaveBeenCalledTimes(2)
  fetcher.mockResolvedValueOnce(Response.json({ data: { ...data, limit: null, limit_remaining: null, limit_reset: null, expires_at: null } }))
  const unlimited = await call({ model: provider, action: 'refresh', language: 'en' })
  expect(unlimited?.text).toBe('Account 0')
  expect(unlimited?.dom.textContent).not.toContain('No cap')
  expect(unlimited?.details).toContain('Key remaining credits No cap')
  expect(unlimited?.card.querySelector('progress')).toBeNull()
  expect(unlimited?.details).not.toContain('not the account balance')
  fetcher.mockResolvedValueOnce(Response.json({ data: { ...data, limit: 0, limit_remaining: 0 } }))
  const zeroLimit = await call({ model: provider, action: 'refresh' })
  expect(zeroLimit?.details).toContain('密钥剩余额度 USD 0')
  expect(zeroLimit?.card.querySelector('progress')).toBeNull()
  fetcher.mockResolvedValueOnce(Response.json({ data: { ...data, limit_remaining: null } }))
  const failedKey = await call({ model: provider, action: 'refresh' })
  expect(failedKey?.text).toBe('账户 0')
  expect(failedKey?.details).toContain('密钥额度刷新失败')
  expect(failedKey?.error).toBeUndefined()
})

it.each([[0, 0], [-1, 0], [74.5, .745], [101, 1]])('bounds the OpenRouter key bar without changing the reported USD %s', async (remaining, position) => {
  const provider = { ...model, baseUrl: 'https://openrouter.ai/api/v1' }
  fetcher.mockResolvedValueOnce(Response.json({ data: { limit: 100, limit_remaining: remaining, usage: 5 } }))
  const result = await call({ model: provider })
  const bar = result?.card.querySelector('progress')
  expect(bar?.position).toBe(position)
  expect(bar?.parentElement?.dataset.tone).toBeUndefined()
  expect(result?.details).toContain(`密钥剩余额度 USD ${remaining}`)
  expect(result?.rings).toHaveLength(0)
})

const glm = { ...model, providerName: 'GLM', baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4', model: 'glm-5.3' }
const glmPayload = (limits: unknown[]) => ({ code: 200, success: true, data: { limits } })
const glmOrdinary = { ...glm, baseUrl: 'https://open.bigmodel.cn/api/paas/v4' }
const glmResponses = { ...glm, baseUrl: 'https://open.bigmodel.cn/api/v1' }
const glmBalancePayload = (changes = {}) => ({ code: 200, success: true, data: {
  availableBalance: 0.123456789, balance: 99, rechargeAmount: 20, totalSpendAmount: 18.5, frozenBalance: .25, ...changes
} })

it.each(['anthropic', 'v1'])('discards pending GLM balance reads after switching the shared %s address to plan quota', async path => {
  const baseUrl = 'https://open.bigmodel.cn/api/' + path
  const selected = { ...glm, baseUrl }
  let finish!: (response: Response) => void
  fetcher.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
  const pending = service.read(selected, 'en')
  await vi.waitFor(() => expect(finish).toBeDefined())
  const plan = { ...selected, usage: normalizeUsageSettings({ glmQuery: 'plan' }, baseUrl) }
  service.reconcile([plan])
  expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true)
  fetcher.mockResolvedValueOnce(Response.json(glmPayload([{ type: 'CREDIT_LIMIT', unit: 3, percentage: 23 }])))
  const quota = await service.read(plan, 'en')
  expect(quota?.lines[0].value).toBe('77%')
  expect(fetcher.mock.calls[1][0]).toContain('/monitor/usage/quota/limit')
  finish(Response.json(glmBalancePayload()))
  expect(await pending).toBeNull()
  expect(await service.read(plan, 'en')).toEqual(quota)
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it.each(['open.bigmodel.cn', 'api.z.ai'])('reads GLM quotas from %s with raw-key authentication across model protocols', async host => {
  fetcher.mockImplementation(async () => Response.json(glmPayload([
    { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 15 },
    { type: 'TIME_LIMIT', unit: 5, number: 1, percentage: 40 },
    { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 25 }
  ])))
  for (const path of ['/api/anthropic', '/api/anthropic/', '/api/coding/paas/v4', '/api/coding/paas/v4/']) {
    const result = await call({ model: { ...glm, providerName: '', baseUrl: `https://${host}${path}` }, usage: { glmQuery: 'plan' }, action: 'refresh' })
    expect(fetcher).toHaveBeenLastCalledWith(`https://${host}/api/monitor/usage/quota/limit`, expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'test-secret' }), redirect: 'error'
    }))
    expect(result?.title).toBe(`${host === 'api.z.ai' ? 'Z.ai' : 'GLM'} Coding Plan`)
    expect(result?.lines).toMatchObject([
      { label: '5 小时额度剩余', value: '75%', progress: .75 },
      { label: '每周额度剩余', value: '85%', progress: .85 },
      { label: 'MCP 每月额度剩余', value: '60%', progress: .6 }
    ])
    expect(result?.dom.textContent).not.toMatch(/余额|重置/)
    expect(result?.details).not.toContain('更新于')
    expect(result?.details).not.toContain('重置')
  }
  for (const baseUrl of [`https://${host}.example/api/anthropic`, `https://proxy.example/${host}`]) {
    expect(await call({ model: { ...glm, baseUrl } })).toBeNull()
  }
  expect(fetcher).toHaveBeenCalledTimes(4)
})

it.each(['open.bigmodel.cn', 'api.z.ai'])('hides unsupported %s API paths without a request', async host => {
  for (const path of [...(host === 'api.z.ai' ? ['/api/paas/v4', '/api/paas/v4/', '/api/v1', '/api/v1/'] : []), '/', '/api',
    '/api/paas/v40', '/api/paas/v4-other', '/api/v10', '/api/v1-other', '/proxy/api/v1',
    '/api/coding/paas/v40', '/api/anthropic-other', '/proxy/api/coding/paas/v4']) {
    expect(await call({ model: { ...glm, baseUrl: `https://${host}${path}` }, action: 'refresh' })).toBeNull()
  }
  expect(fetcher).not.toHaveBeenCalled()
})

it('keeps balance and plan caches separate when switching paths with the same key', async () => {
  fetcher.mockResolvedValueOnce(Response.json(glmPayload([{ type: 'CREDIT_LIMIT', unit: 3, percentage: 25 }])))
  const plan = await call({ model: glm })
  expect(plan?.lines[0].value).toBe('75%')
  fetcher.mockResolvedValueOnce(Response.json(glmBalancePayload()))
  const balance = await call({ model: glmOrdinary })
  expect(balance?.title).toBe('GLM 余额')
  expect(balance?.text).toBe('￥ 0.12')
  expect(balance?.details).toContain('0.123456789')
  expect(balance?.rings).toHaveLength(0)
  expect((await call({ model: glm }))?.lines).toEqual(plan?.lines)
  expect((await call({ model: glmOrdinary }))?.html).toBe(balance?.html)
  expect((await call({ model: glmResponses }))?.html).toBe(balance?.html)
  expect(fetcher).toHaveBeenCalledTimes(2)
  fetcher.mockResolvedValueOnce(Response.json(glmBalancePayload({ availableBalance: 8 })))
  expect((await call({ model: { ...glmOrdinary, apiKey: 'replacement' } }))?.dom.textContent).toContain('8')
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it.each([glmOrdinary, glmResponses, { ...glm, baseUrl: 'https://open.bigmodel.cn/api/anthropic' }])('queries the domestic GLM wallet for $baseUrl with a raw key and preserves small balances in both display modes', async provider => {
  fetcher.mockImplementation(async () => Response.json(glmBalancePayload()))
  for (const suffix of ['', '/', '?route=/api/coding/paas/v4']) {
    const result = await call({ model: { ...provider, baseUrl: provider.baseUrl + suffix }, action: 'refresh' })
    expect(fetcher).toHaveBeenLastCalledWith('https://open.bigmodel.cn/api/biz/account/query-customer-account-report', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'test-secret' }), redirect: 'error'
    }))
    expect(result?.title).toBe('GLM 余额')
    expect(result?.details).toContain('CNY 可用余额')
    expect(result?.text).toBe('￥ 0.12')
    expect(result?.details).toContain('0.123456789')
    expect(result?.dom.textContent).not.toMatch(/累计充值|累计消费|冻结余额/)
    expect(result?.details).not.toContain('累计充值: CNY 20')
    expect(result?.details).toContain('累计消费: CNY 18.5')
    expect(result?.details).not.toContain('冻结余额: CNY 0.25')
    expect(result?.rings).toHaveLength(0)
    expect(result?.error).toBeUndefined()
  }
  const compact = await call({ model: provider, action: 'redisplay', language: 'en' })
  expect(compact?.title).toBe('GLM Balance')
  expect(compact?.text).toBe('￥ 0.12')
  expect(compact?.details).toContain('All-time spend: CNY 18.5')
  expect(compact?.details).not.toContain('Total top-ups: CNY 20')
  expect(compact?.details).not.toContain('excludes resource packages and Coding Plan quotas')
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('keeps zero and negative GLM balances without inferring model availability or inventing missing breakdowns', async () => {
  fetcher.mockResolvedValueOnce(Response.json(glmBalancePayload({ availableBalance: 0, rechargeAmount: null, totalSpendAmount: undefined, frozenBalance: 0 })))
  const result = await call({ model: glmOrdinary })
  expect(result?.details).not.toContain('冻结余额: CNY 0')
  expect(result?.details).not.toMatch(/累计充值|累计消费/)
  expect(result?.dom.textContent).not.toContain('余额不足')
  expect(result?.error).toBeUndefined()
  fetcher.mockResolvedValueOnce(Response.json(glmBalancePayload({ availableBalance: -0.001 })))
  const negative = await call({ model: glmOrdinary, action: 'refresh' })
  expect(negative?.text).toBe('￥ >-0.01')
  expect(negative?.details).toContain('-0.001')
  expect(negative?.error).toBeUndefined()
})

it('retains the last GLM wallet reading on bad data and reports errors without raw diagnostics', async () => {
  fetcher.mockResolvedValueOnce(Response.json(glmBalancePayload()))
  const initial = await call({ model: glmOrdinary })
  for (const data of [null, { code: 200, success: true }, { ...glmBalancePayload(), success: false },
    glmBalancePayload({ availableBalance: null }), glmBalancePayload({ availableBalance: undefined }),
    glmBalancePayload({ availableBalance: '0.1' }), glmBalancePayload({ frozenBalance: 'invalid' }),
    { code: 500, success: false, msg: 'test-secret' }]) {
    fetcher.mockResolvedValueOnce(Response.json(data))
    const failed = await call({ model: glmOrdinary, action: 'refresh' })
    expect(failed?.text).toBe('￥ 0.12!')
    expect(failed?.details).toContain('0.123456789')
    expect(failed?.updatedAt).toBe(initial?.updatedAt)
    expect(failed?.error).toBeTruthy()
    expect(failed?.html).not.toContain('test-secret')
  }
  for (const [code, error] of [[401, 'API Key'], [403, 'API Key'], [1001, 'API Key'], [1002, 'API Key'], [1003, 'API Key'], [429, '限流']]) {
    fetcher.mockResolvedValueOnce(Response.json({ code, success: false, msg: 'test-secret' }))
    expect((await call({ model: glmOrdinary, action: 'refresh' }))?.error).toContain(error)
  }
  fetcher.mockResolvedValueOnce(Response.json(glmBalancePayload({ availableBalance: 1 })))
  expect((await call({ model: glmOrdinary, action: 'refresh' }))?.error).toBeUndefined()
})

it('uses credit-plan percentages without mixing in old token or MCP allowances', async () => {
  fetcher.mockResolvedValueOnce(Response.json(glmPayload([
    { type: 'TOKENS_LIMIT', unit: 3, percentage: 80 },
    { type: 'TIME_LIMIT', unit: 5, percentage: 50 },
    { type: 'CREDIT_LIMIT', unit: 3, number: 5, percentage: 0, usage: 0, currentValue: 0 },
    { type: 'CREDIT_LIMIT', unit: 6, number: 1, percentage: 100 }
  ])))
  const result = await call({ model: glm })
  expect(result?.lines.map(line => line.value)).toEqual(['100%', '0%'])
  const compact = await call({ model: { ...glm, id: 'next', model: 'glm-5.3-flash' }, action: 'redisplay', language: 'en' })
  expect(compact?.rings).toEqual([1])
  expect(compact?.details).toContain('Weekly quota remaining 0%')
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('uses GLM reset timestamps independently and recomputes countdowns from the cached response', async () => {
  vi.useFakeTimers()
  const now = Date.parse('2026-10-15T12:00:00Z')
  vi.setSystemTime(now)
  fetcher.mockResolvedValueOnce(Response.json(glmPayload([
    { type: 'CREDIT_LIMIT', unit: 3, percentage: 12.3, nextResetTime: now + 3600000 },
    { type: 'CREDIT_LIMIT', unit: 6, percentage: 42, nextResetTime: now + 86400000 }
  ])))
  const initial = await call({ model: glm })
  expect(initial?.lines).toMatchObject([
    { value: '87.7%', description: '约 1 小时后重置' },
    { value: '58%', description: '约 1 天后重置' }
  ])
  expect(initial?.details).toContain('1 小时后重置')
  expect(initial?.details).toContain('1 天后重置')
  vi.setSystemTime(now + 60000)
  const cached = await call({ model: glm, language: 'en' })
  expect(cached?.lines).toMatchObject([{ description: 'Resets in 59m' }, { description: 'Resets in 23h 59m' }])
  expect(initial?.updatedAt).toBe(now)
  expect(cached?.updatedAt).toBe(now)
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('reports a missing GLM plan and API failures without exposing raw diagnostics', async () => {
  fetcher.mockResolvedValueOnce(Response.json({ code: 500, success: false, msg: '当前用户不存在coding plan' }))
  expect((await call({ model: glm }))?.error).toBe('当前账户未开通 GLM Coding Plan。')
  expect((await call({ model: glm, language: 'en' }))?.error).toBe('This account has no GLM Coding Plan.')
  expect(fetcher).toHaveBeenCalledTimes(1)
  for (const code of [401, 403, 1001, 1002, 1003]) {
    fetcher.mockResolvedValueOnce(Response.json({ code, success: false, msg: 'test-secret' }))
    expect((await call({ model: glm, action: 'refresh' }))?.error).toContain('API Key')
  }
  fetcher.mockResolvedValueOnce(Response.json({ code: 429, success: false }))
  expect((await call({ model: glm, action: 'refresh' }))?.error).toContain('限流')
  for (const data of [glmPayload([]), glmPayload([{ type: 'NEW_LIMIT', percentage: 0 }]),
    { code: 500, success: false, msg: 'test-secret' }, { ...glmPayload([{ type: 'CREDIT_LIMIT', unit: 3, percentage: 0 }]), success: false }]) {
    fetcher.mockResolvedValueOnce(Response.json(data))
    const result = await call({ model: glm, action: 'refresh' })
    expect(result?.lines).toHaveLength(0)
    expect(result?.error).toBeTruthy()
    expect(result?.html).not.toContain('test-secret')
  }
})

it('retains GLM readings on malformed quota values without inventing periods or reset times', async () => {
  const row = { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 25 }
  fetcher.mockResolvedValueOnce(Response.json(glmPayload([row])))
  const initial = await call({ model: glm })
  for (const invalid of [{ percentage: -1 }, { percentage: 101 }, { percentage: '25' }, { percentage: null }, { number: 1 }, { unit: 99 }]) {
    fetcher.mockResolvedValueOnce(Response.json(glmPayload([{ ...row, ...invalid }])))
    const failed = await call({ model: glm, action: 'refresh' })
    expect(failed?.lines).toEqual(initial?.lines)
    expect(failed?.updatedAt).toBe(initial?.updatedAt)
    expect(failed?.error).toBeTruthy()
  }
  fetcher.mockResolvedValueOnce(Response.json(glmPayload([row, row])))
  expect((await call({ model: glm, action: 'refresh' }))?.error).toBeTruthy()
  fetcher.mockResolvedValueOnce(Response.json(glmPayload([{ ...row, percentage: 0, nextResetTime: 'invalid' }])))
  const recovered = await call({ model: glm, action: 'refresh' })
  expect(recovered?.lines).toEqual([{ label: '5 小时额度剩余', value: '100%', progress: 1 }])
  expect(recovered?.error).toBeUndefined()
})

it('redraws cold, expired and in-flight readings without waiting for or starting a provider query', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const cold = await call({ action: 'redisplay' })
  expect(cold?.details).toContain('暂无额度')
  expect(fetcher).not.toHaveBeenCalled()
  await call()
  vi.setSystemTime(Date.now() + 600_000)
  expect((await call({ action: 'redisplay' }))?.lines[0].value).toBe('80%')
  expect(fetcher).toHaveBeenCalledTimes(1)
  let finish!: (response: Response) => void
  fetcher.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
  const checking = call()
  expect((await call({ action: 'redisplay' }))?.details).toContain('80%')
  expect((await call({ action: 'redisplay', language: 'en' }))?.details).toContain('80%')
  expect(fetcher).toHaveBeenCalledTimes(2)
  finish(Response.json(payload({ current_interval_used_percent: '60%' })))
  expect((await checking)?.details).toContain('40%')
})
