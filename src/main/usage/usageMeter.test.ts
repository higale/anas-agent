import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { UsageMeterContent } from '../../renderer/src/ui/model/UsageMeter'
import { normalizeUsageSettings } from '@shared/usageMeter'
import { createUsageService } from './usageService'
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let service: ReturnType<typeof createUsageService>
let displayMode: 'compact' | 'detailed' = 'detailed'
const model = { id: 'm1', model: 'MiniMax-M2.7', providerId: 'p1', providerName: 'MiniMax CN', baseUrl: 'https://api.minimaxi.com/anthropic', apiKey: 'test-secret' }
const row = { model_name: 'MiniMax-M*', current_interval_total_count: 1500, current_interval_usage_count: 1200,
  current_weekly_total_count: 0, current_weekly_usage_count: 0, end_time: 1776373200000 }
const payload = (changes = {}) => ({ base_resp: { status_code: 0 }, model_remains: [{ ...row, ...changes }] })
const fetcher = vi.fn()
// Observe the rendered HTML rather than a host-specific quota data schema.
const call = async (changes: Record<string, unknown> = {}) => {
  const selected = (changes.model ?? model) as typeof model
  const language = typeof changes.language === 'string' ? changes.language : 'zh-CN'
  const action = changes.action
  if (action === 'show_compact') displayMode = 'compact'
  if (action === 'show_detailed') displayMode = 'detailed'
  const usage = normalizeUsageSettings(undefined, selected.baseUrl)
  const content = await service.read({ ...selected, usage }, language, action === 'refresh', ['redisplay', 'show_compact', 'show_detailed'].includes(String(action)))
  const result = content && { title: content.title, html: renderToStaticMarkup(createElement(UsageMeterContent, { content, language, compact: displayMode === 'compact', onRefresh() {}, onToggle() {}, onSettings() {} })) }
  if (!result) return null
  const template = document.createElement('template')
  template.innerHTML = result.html
  const dom = template.content
  const details = dom.querySelector('[tabindex="0"]')?.getAttribute('data-tooltip')
  return { ...result, dom,
    lines: [...dom.querySelectorAll('progress')].map(progress => {
      const section = progress.closest('section')!
      return { label: progress.getAttribute('aria-label'), value: section.textContent?.match(/[\d.]+%/)?.[0], progress: progress.value,
        ...(section.querySelector('small') ? { description: section.querySelector('small')!.textContent } : {}),
        ...(section.getAttribute('data-tooltip') ? { detail: section.getAttribute('data-tooltip') } : {}) }
    }),
    error: dom.querySelector('[role="status"]')?.textContent,
    details,
    updatedAt: details?.split('\n').find(line => /^(更新于|Updated): /.test(line))
  }
}
beforeEach(() => {
  service = createUsageService()
  displayMode = 'detailed'
  fetcher.mockReset().mockImplementation(async () => Response.json(payload()))
  vi.stubGlobal('fetch', fetcher)
})
afterEach(() => { service.clear(); vi.unstubAllGlobals(); vi.useRealTimers() })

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
  expect(result?.details).toContain('累计充值: CNY 11')
  expect(result?.details).toContain('累计赠送: CNY 26')
  expect((await call({ model: stepFun, action: 'show_compact' }))?.dom.textContent).toContain('￥ 0')
  expect(fetcher).toHaveBeenCalledOnce()
})

it('keeps small StepFun balances and omits unavailable breakdowns', async () => {
  fetcher.mockResolvedValueOnce(Response.json({ object: 'account', type: 'postpaid', balance: 0.00012 }))
  const result = await call({ model: stepFun, language: 'en' })
  expect(result?.details).toContain('CNY available 0.00012')
  expect(result?.details).toContain('Postpaid')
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
  expect(result?.details).toContain('Token Plus')
  expect(result?.details).toContain('983,000,000')
  expect(result?.details).toContain('617,000,000')
  expect(result?.details).toContain(new Date(credits.expires_at_ms).toLocaleString('zh-CN'))
  expect(result?.details).toContain(new Date(2010000000000).toLocaleString('zh-CN'))
  expect(result?.details).not.toMatch(/重置|private-|test-secret/)
  const english = await call({ model: stepPlan, language: 'en', action: 'show_compact' })
  expect(english?.details).toContain('Remaining')
  expect(english?.dom.textContent).toContain('61.44%')
  expect(fetcher).toHaveBeenCalledOnce()
})

it('distinguishes multiple credit sources, exhausted credits and no active Step Plan', async () => {
  fetcher.mockResolvedValueOnce(Response.json(planUsage({ allowed: false, reason: 'private-reason', credit_buckets: [
    { ...credits, total: '9007199254740993', remaining: '0', used_percent: 100, resets_at_ms: 1990000000000 },
    { ...credits, type: 'bonus', total: '100', remaining: '30', used_percent: 70 }
  ] })))
  const blocked = await call({ model: stepPlan })
  expect(blocked?.lines.map(line => line.progress)).toEqual([0, 0.3])
  expect(blocked?.details).toContain('9,007,199,254,740,993')
  expect(blocked?.details).toContain('重置')
  expect(blocked?.error).toContain('暂不可调用')
  expect(blocked?.html).not.toContain('private-reason')
  fetcher.mockResolvedValueOnce(Response.json({ ...planUsage({ allowed: false, reason: 'no_active_subscription', credit_buckets: [] }),
    plan: { state: 'known', name: null, subscription: null } }))
  const inactive = await call({ model: stepPlan, action: 'refresh' })
  expect(inactive?.dom.textContent).toContain('暂无有效套餐')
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
  for (const baseUrl of ['https://example.com/minimax', 'https://api.minimaxi.com.evil.test/v1', 'invalid']) {
    expect(await call({ model: { ...model, baseUrl } })).toBeNull()
  }
  expect(fetcher).not.toHaveBeenCalled()
  for (const [baseUrl, host] of [['https://api.minimaxi.com/v1', 'www.minimaxi.com'], ['https://api.minimax.io/anthropic', 'www.minimax.io'], ['https://api.minimax.cn/v1', 'www.minimax.cn']]) {
    await call({ model: { ...model, baseUrl }, action: 'refresh' })
    expect(fetcher).toHaveBeenLastCalledWith(`https://${host}/v1/token_plan/remains`, expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-secret' }) }))
  }
})

it('shows legacy remaining counts and authoritative percentages, including zero-count plans', async () => {
  const legacy = await call()
  expect(legacy?.lines).toHaveLength(1)
  expect(legacy?.lines[0]).toMatchObject({ value: '80%', progress: .8 })
  fetcher.mockResolvedValueOnce(Response.json(payload({ current_interval_remaining_percent: 0, current_interval_total_count: 0,
    current_weekly_remaining_percent: 42 })))
  const current = await call({ action: 'refresh' })
  expect(current?.lines.map(line => line.value)).toEqual(['0%', '42%'])
  expect(current?.error).toBeUndefined()
})

it('shows boosted remaining quota in both modes and moves totals and usage into details', async () => {
  fetcher.mockResolvedValueOnce(Response.json(payload({ current_interval_remaining_percent: 90,
    current_weekly_remaining_percent: 99, weekly_boost_permille: 1500 })))
  const result = await call()
  expect(result?.lines).toMatchObject([{ label: '5h 限额', value: '90%', progress: .9 }, { label: '周限额', value: '148.5%', progress: .99 }])
  expect(result?.dom.textContent).not.toContain('总额度')
  expect(result?.dom.textContent).not.toContain('已用')
  expect(result?.details).toContain('总额度: 100%\n已用: 10%')
  expect(result?.details).toContain('总额度: 150%\n已用: 1.5%')
  expect(result?.details).toContain('套餐加成')
  expect(result?.details).toContain('重置时间')
  const chineseCompact = await call({ action: 'show_compact' })
  expect(chineseCompact?.dom.querySelector('[data-full-text]')?.textContent).toBe('5h 90% · 周 148.5%')
  const compact = await call({ action: 'show_compact', language: 'en' })
  expect(compact?.dom.querySelector('[data-full-text]')?.textContent).toBe('5h 90% · 1w 148.5%')
  expect(compact?.dom.querySelector('[tabindex="0"]')?.getAttribute('data-tooltip')).toContain('Weekly limit\nTotal quota: 150%\nUsed: 1.5%')
  fetcher.mockResolvedValueOnce(Response.json(payload({ current_interval_remaining_percent: 0,
    current_weekly_remaining_percent: 0, weekly_boost_permille: 1500 })))
  const exhausted = await call({ action: 'show_detailed' })
  // Layout changes reuse the previous snapshot; an explicit refresh gets new data.
  expect(exhausted?.lines[1].value).toBe('148.5%')
  const refreshed = await call({ action: 'refresh' })
  expect(refreshed?.lines).toMatchObject([{ value: '0%', progress: 0 }, { value: '0%', progress: 0 }])
  expect(refreshed?.details).toContain('总额度: 150%\n已用: 150%')
})

it('retains the last reading on invalid weekly boosts and treats missing or null boosts as the base quota', async () => {
  fetcher.mockResolvedValueOnce(Response.json(payload({ current_weekly_remaining_percent: 99 })))
  const initial = await call()
  expect(initial?.details).toContain('总额度: 100%')
  expect(initial?.lines[1].value).toBe('99%')
  for (const weekly_boost_permille of [0, -1, '1500']) {
    fetcher.mockResolvedValueOnce(Response.json(payload({ current_weekly_remaining_percent: 99, weekly_boost_permille })))
    const invalid = await call({ action: 'refresh' })
    expect(invalid?.error).toBeTruthy()
    expect(invalid?.lines).toEqual(initial?.lines)
  }
  fetcher.mockResolvedValueOnce(Response.json(payload({ current_weekly_remaining_percent: 99, weekly_boost_permille: null })))
  const recovered = await call({ action: 'refresh' })
  expect(recovered?.error).toBeUndefined()
  expect(recovered?.lines).toEqual(initial?.lines)
})

it('shows unlimited quota without fabricating consumption and rejects a non-entitled general bucket', async () => {
  fetcher.mockResolvedValueOnce(Response.json(payload({ current_weekly_status: 3, current_weekly_remaining_percent: 100 })))
  const unlimited = await call()
  expect(unlimited?.lines).toHaveLength(1)
  expect(unlimited?.dom.querySelectorAll('section')[1].textContent).toContain('不限')
  const compact = await call({ action: 'show_compact', language: 'en' })
  expect(compact?.dom.textContent).toContain('1w Unlimited')
  fetcher.mockResolvedValueOnce(Response.json(payload({ current_interval_status: 3, current_weekly_status: 3,
    current_interval_total_count: 0, current_weekly_total_count: 0 })))
  await call({ action: 'show_detailed' })
  const notEntitled = await call({ model: { ...model, apiKey: 'no-plan' } })
  expect(notEntitled?.lines).toEqual([])
  expect(notEntitled?.error).toContain('通用额度')
})

it('reads the account general bucket regardless of the selected model and reuses its cache across models', async () => {
  fetcher.mockResolvedValueOnce(Response.json({ base_resp: { status_code: 0 }, model_remains: [
    { ...row, model_name: 'video', current_interval_remaining_percent: 20, current_weekly_remaining_percent: 30 },
    { ...row, model_name: 'general', current_interval_total_count: 0, current_interval_usage_count: 0,
      current_interval_remaining_percent: 100, current_weekly_remaining_percent: 99 }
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
    current_weekly_remaining_percent: 99 })))
  const initial = await call({ model: { ...model, providerName: 'MiniMax' } })
  expect(initial?.title).toBe('MiniMax Token Plan')
  expect(initial?.lines).toMatchObject([
    { label: '5h 限额', value: '80%', description: '约 1 小时后重置', detail: expect.stringContaining('重置时间') },
    { label: '周限额', value: '99%', description: '约 3 天后重置' }
  ])
  expect(initial?.details).toContain('总额度: 100%')
  expect(initial?.details).toContain('重置时间')
  vi.setSystemTime(now + 60000)
  const cached = await call({ language: 'en' })
  expect(cached?.lines).toMatchObject([
    { label: '5h limit', description: 'Resets in 59m' },
    { label: 'Weekly limit', description: 'Resets in 2d 23h' }
  ])
  expect(initial?.updatedAt).toBe(`更新于: ${new Date(now).toLocaleString('zh-CN')}`)
  expect(cached?.updatedAt).toBe(`Updated: ${new Date(now).toLocaleString('en')}`)
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('keeps the five-hour category when the API returns a shorter current interval', async () => {
  vi.useFakeTimers()
  const now = Date.parse('2026-10-15T12:00:00Z')
  vi.setSystemTime(now)
  fetcher.mockResolvedValueOnce(Response.json(payload({ model_name: 'general', start_time: now, end_time: now + 4 * 3600000 })))
  const detailed = await call()
  expect(detailed?.lines[0]).toMatchObject({ label: '5h 限额', description: '约 4 小时后重置' })
  expect(detailed?.lines[0].detail).toContain(new Date(now + 4 * 3600000).toLocaleString('zh-CN'))
  const compact = await call({ action: 'show_compact' })
  expect(compact?.dom.textContent).toContain('5h 80%')
  const english = await call({ action: 'show_detailed', language: 'en' })
  expect(english?.lines[0]).toMatchObject({ label: '5h limit', description: 'Resets in 4h' })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('does not invent missing reset times or plan expiry, and marks elapsed windows without assuming replenishment', async () => {
  vi.useFakeTimers()
  const now = Date.parse('2026-10-15T08:00:00Z')
  vi.setSystemTime(now)
  fetcher.mockResolvedValueOnce(Response.json(payload({ start_time: now - 86370000, end_time: now + 30000 })))
  expect((await call())?.lines[0]).toMatchObject({ label: '5h 限额', description: '不到 1 分钟后重置' })
  vi.setSystemTime(now + 60000)
  const elapsed = await call()
  expect(elapsed?.lines[0]).toMatchObject({ value: '80%', description: '周期已结束，待刷新' })
  fetcher.mockResolvedValueOnce(Response.json(payload({ end_time: null })))
  const missing = await call({ action: 'refresh' })
  expect(missing?.lines).toEqual([{ label: '5h 限额', value: '80%', progress: .8 }])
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
  fetcher.mockResolvedValueOnce(Response.json(payload({ current_interval_remaining_percent: -1 })))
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
  expect(result?.title).toBe('MiniMax Token Plan')
  expect(result?.dom.querySelector('header')?.textContent).toContain('MiniMax Token Plan')
  expect(result?.dom.textContent).not.toContain(providerName)
  expect(result?.details).not.toContain(providerName)
  expect(result?.dom.querySelector('button')?.getAttribute('aria-label')).toBe('立即刷新')
})

it.each(['zh-CN', 'en'])('shares complete hover details between the title and compact summary (%s)', async language => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const now = Date.now()
  const result = await call({ language })
  const updated = `${language === 'zh-CN' ? '更新于' : 'Updated'}: ${new Date(now).toLocaleString(language)}`
  expect(result?.updatedAt).toBe(updated)
  expect(result?.dom.textContent).not.toContain(updated)
  expect(result?.dom.querySelector('time, footer')).toBeNull()
  expect(result?.dom.querySelector('[data-details]')).toBeNull()
  const title = result?.dom.querySelector('header [tabindex="0"]')
  expect(title?.textContent).toBe(result?.title)
  expect(title?.getAttribute('aria-label')).toBe(result?.details)
  expect(result?.dom.querySelectorAll('button')).toHaveLength(2)
  const compactInitial = await call({ language, action: 'show_compact' })
  expect(compactInitial?.details).toBe(result?.details)
  await call({ language, action: 'show_detailed' })

  vi.setSystemTime(now + 60_000)
  const cached = await call({ language })
  expect(cached?.updatedAt).toBe(updated)
  expect(fetcher).toHaveBeenCalledTimes(1)
  fetcher.mockResolvedValueOnce(new Response('', { status: 429 }))
  const failed = await call({ language, action: 'refresh' })
  expect(failed?.updatedAt).toBe(updated)
  expect(failed?.error).toBeTruthy()
  const compact = await call({ language, action: 'show_compact' })
  expect(compact?.details).toBe(failed?.details)
})

it('defaults to a compact summary with reset details on hover and switches layouts without refetching quota', async () => {
  displayMode = 'compact'
  const now = Date.now()
  fetcher.mockResolvedValueOnce(Response.json(payload({ model_name: 'general', start_time: now - 4 * 3600000,
    end_time: now + 3600000, weekly_start_time: now - 6 * 86400000, weekly_end_time: now + 86400000,
    current_weekly_remaining_percent: 99 })))
  const compact = await call()
  expect(compact?.dom.textContent).toContain('5h 80% · 周 99%')
  expect(compact?.dom.querySelector('progress')).toBeNull()
  const details = compact?.dom.querySelector('[tabindex="0"]')?.getAttribute('data-tooltip')
  expect(details).toContain('MiniMax Token Plan')
  expect(details).toContain('重置时间')
  expect(details).toContain('更新于')
  expect(compact?.dom.querySelector('button')?.getAttribute('aria-label')).toBe('立即刷新')
  const detailed = await call({ action: 'show_detailed' })
  expect(detailed?.dom.querySelectorAll('progress')).toHaveLength(2)
  const english = await call({ language: 'en', action: 'show_compact' })
  expect(english?.dom.textContent).toContain('5h 80% · 1w 99%')
  expect(english?.dom.querySelector('[tabindex="0"]')?.getAttribute('data-tooltip')).toContain('Resets')
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('keeps compact cached quota with an accessible failure indicator', async () => {
  await call()
  await call({ action: 'show_compact' })
  fetcher.mockResolvedValueOnce(new Response('', { status: 429 }))
  const failed = await call({ action: 'refresh' })
  expect(failed?.dom.textContent).toContain('80%')
  expect(failed?.dom.querySelector('[role="status"]')?.getAttribute('aria-label')).toContain('限流')
  expect(failed?.dom.querySelector('[role="status"]')?.getAttribute('data-tooltip')).toContain('限流')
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
  fetcher.mockImplementation(async () => Response.json(mimoBalancePayload()))
  for (const path of ['/v1', '/v1/', '/anthropic', '/anthropic/']) {
    const result = await call({ model: { ...mimo, baseUrl: `https://api.xiaomimimo.com${path}` }, action: 'refresh' })
    expect(fetcher).toHaveBeenLastCalledWith('https://api.xiaomimimo.com/v1/platform/balance', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer test-secret' }), redirect: 'error'
    }))
    expect(result?.title).toBe('MiMo 余额')
    expect(result?.dom.textContent).toContain('490.25')
    expect(result?.dom.querySelector('progress')).toBeNull()
    expect(result?.details).toContain('总余额（含冻结）: CNY 500.50')
    expect(result?.details).toContain('现金余额: CNY 100.50')
    expect(result?.details).toContain('赠金余额: CNY 20.00')
    expect(result?.details).toContain('冻结金额: CNY 10.25')
    expect(result?.details).toContain('授信额度: CNY 500.00')
    expect(result?.details).toContain('可用授信额度: CNY 380.00')
  }
  const compact = await call({ model: mimo, action: 'show_compact', language: 'en' })
  expect(compact?.dom.textContent).toContain('￥ 490.25')
  expect(compact?.details).toContain('Frozen balance: CNY 10.25')
  expect(fetcher).toHaveBeenCalledTimes(4)
})

it.each([
  ['0.30', '0.29', '0.01', true], ['0.00', '0.01', '-0.01', false],
  ['0.00', '0.00', '0.00', false], ['9007199254740993.20', '0.10', '9007199254740993.10', true]
])('preserves exact MiMo monetary values: %s minus %s', async (total, frozen, available, isAvailable) => {
  fetcher.mockResolvedValueOnce(Response.json(mimoBalancePayload({ currency: 'USD', total_available: total, frozen_balance: frozen }, isAvailable)))
  const result = await call({ model: mimo, language: 'en' })
  expect(result?.dom.textContent).toContain(available)
  expect(result?.dom.textContent).toContain('USD available')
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
    expect(result?.details).toContain('总额度: 10,000,000 Credits')
    expect(result?.details).toContain('已用: 1,500,000 Credits')
    expect(result?.details).toContain('剩余额度: 8,500,000 Credits')
    expect(result?.details).toContain('自动续费: 关闭')
    expect(result?.details).toContain('MiMo Claw: 开启')
    expect(result?.details).not.toContain('月额度')
    expect(result?.error).toBeUndefined()
  }
})

it('keeps MiMo wallet, plan, region and credential caches separate and never reuses stale account data', async () => {
  vi.useFakeTimers().setSystemTime(new Date('2026-11-08T00:00:00Z'))
  fetcher.mockResolvedValueOnce(Response.json(mimoBalancePayload())).mockResolvedValueOnce(Response.json(mimoPlanPayload()))
  await call({ model: mimo })
  await call({ model: mimoPlan })
  const plan = await call({ model: mimoPlan, action: 'show_compact', language: 'en' })
  expect(plan?.dom.textContent).toContain('Plan 85%')
  expect(plan?.details).toContain('Auto-renew: Off')
  expect((await call({ model: mimo, action: 'show_detailed' }))?.dom.textContent).toContain('490.25')
  expect(fetcher).toHaveBeenCalledTimes(2)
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
  expect(fetcher).toHaveBeenCalledTimes(4)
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
  expect(zero?.dom.querySelector('progress')).toBeNull()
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

it('recognizes DeepSeek URLs and displays exact balances and breakdowns without quota progress', async () => {
  fetcher.mockImplementation(async () => Response.json(balancePayload()))
  for (const baseUrl of ['https://api.deepseek.com', 'https://api.deepseek.com/v1', 'https://api.deepseek.com/anthropic']) {
    const result = await call({ model: { ...deepseek, baseUrl }, action: 'refresh' })
    expect(fetcher).toHaveBeenLastCalledWith('https://api.deepseek.com/user/balance', expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-secret' }) }))
    expect(result?.title).toBe('DeepSeek 余额')
    expect(result?.dom.textContent).toContain('CNY 可用余额')
    expect(result?.dom.textContent).toContain('110.00001')
    expect(result?.dom.textContent).not.toContain('赠金余额')
    expect(result?.details).toContain('CNY 可用余额 110.00001\n赠金余额: 10.00\n充值余额: 100.00001')
    expect(result?.dom.querySelector('header [tabindex="0"]')).not.toBeNull()
    expect(result?.dom.querySelector('footer')).toBeNull()
    expect(result?.dom.querySelector('progress')).toBeNull()
    expect(result?.dom.textContent).not.toMatch(/重置|%/)
    expect(result?.error).toBeUndefined()
  }
  const compact = await call({ model: { ...deepseek, model: 'another-model' }, action: 'show_compact' })
  expect(compact?.dom.textContent).toContain('￥ 110.00001')
  expect(compact?.dom.querySelector('[tabindex="0"]')?.getAttribute('data-tooltip')).toContain('赠金余额: 10.00\n充值余额: 100.00001')
  expect(fetcher).toHaveBeenCalledTimes(3)
  for (const baseUrl of ['https://api.deepseek.com.example/v1', 'https://proxy.example/deepseek']) expect(await call({ model: { ...deepseek, baseUrl } })).toBeNull()
  expect(fetcher).toHaveBeenCalledTimes(3)
  await call()
  expect(fetcher).toHaveBeenCalledTimes(4)
  expect(fetcher.mock.calls[3][0]).toContain('minimaxi.com')
})

it('keeps currencies separate and reports zero or negative unavailable balances', async () => {
  fetcher.mockResolvedValueOnce(Response.json(balancePayload({ balance_infos: [balance, { ...balance, currency: 'USD', total_balance: '0.000001' }] })))
  await call({ model: deepseek })
  const multi = await call({ model: deepseek, action: 'show_compact', language: 'en' })
  expect(multi?.dom.textContent).toContain('￥ 110.00001 · USD 0.000001')
  expect(multi?.dom.querySelector('[tabindex="0"]')?.getAttribute('data-tooltip')).toContain('Granted balance')
  const detailed = await call({ model: deepseek, action: 'show_detailed', language: 'en' })
  expect(detailed?.details).toContain('CNY available 110.00001\nGranted balance: 10.00\nTopped-up balance: 100.00001\n\nUSD available 0.000001\nGranted balance: 10.00\nTopped-up balance: 100.00001')
  await call({ model: deepseek, action: 'show_compact' })
  fetcher.mockResolvedValueOnce(Response.json(balancePayload({ is_available: false, balance_infos: [{ ...balance, total_balance: '0.00', granted_balance: '0.00', topped_up_balance: '0.00' }] })))
  const empty = await call({ model: deepseek, action: 'refresh' })
  expect(empty?.dom.textContent).toContain('￥ 0.00')
  expect(empty?.dom.querySelector('[role="status"]')?.getAttribute('aria-label')).toContain('余额不足')
  fetcher.mockResolvedValueOnce(Response.json(balancePayload({ is_available: false, balance_infos: [{ ...balance, total_balance: '-0.001' }] })))
  expect((await call({ model: deepseek, action: 'refresh' }))?.dom.textContent).toContain('￥ -0.001')
})

it('retains the last DeepSeek balance on invalid responses and clears notices after recovery', async () => {
  fetcher.mockResolvedValueOnce(Response.json(balancePayload()))
  const initial = await call({ model: deepseek })
  for (const data of [null, { error: { message: 'secret' } }, balancePayload({ is_available: 'false' }), balancePayload({ balance_infos: [balance, balance] }),
    balancePayload({ balance_infos: [{ ...balance, total_balance: 'NaN' }] }), balancePayload({ balance_infos: [{ ...balance, granted_balance: null }] })]) {
    fetcher.mockResolvedValueOnce(Response.json(data))
    const failed = await call({ model: deepseek, action: 'refresh' })
    expect(failed?.dom.textContent).toContain('110.00001')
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
    expect(result?.dom.textContent).toContain(`${currency} 可用余额`)
    expect(result?.dom.textContent).toContain('46.58893')
    expect(result?.dom.textContent).not.toContain('-3.00001')
    expect(result?.details).toContain('现金余额: -3.00001')
    expect(result?.details).toContain(`${currency} 可用余额 46.58893`)
    expect(result?.dom.querySelector('progress')).toBeNull()
    const compact = await call({ model: provider, action: 'show_compact', language: 'en' })
    expect(compact?.dom.textContent).toContain(`${compactCurrency} 46.58893`)
    expect(compact?.dom.querySelector('[tabindex="0"]')?.getAttribute('data-tooltip')).toContain('Voucher balance')
    await call({ model: provider, action: 'show_detailed' })
  }
  expect(fetcher).toHaveBeenCalledTimes(2)
  const provider = { ...model, baseUrl: 'https://api.moonshot.cn/v1' }
  fetcher.mockResolvedValueOnce(Response.json({ ...data, code: 1 }))
  const failed = await call({ model: provider, action: 'refresh' })
  expect(failed?.dom.textContent).toContain('46.58893')
  expect(failed?.error).toBeTruthy()
  fetcher.mockResolvedValueOnce(Response.json({ ...data, data: { available_balance: 0, voucher_balance: 0, cash_balance: 0 } }))
  expect((await call({ model: provider, action: 'refresh' }))?.error).toContain('余额不足')
})

it('shows OpenRouter key limits and spend without presenting them as account balance', async () => {
  const provider = { ...model, providerName: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' }
  const data = { limit: 100, limit_remaining: 74.5, limit_reset: 'monthly', usage: 25.5, usage_daily: 0, usage_weekly: 3.5, usage_monthly: 5.5, expires_at: '2027-12-31T23:59:59Z' }
  fetcher.mockResolvedValueOnce(Response.json({ data }))
  const result = await call({ model: provider })
  expect(fetcher).toHaveBeenCalledWith('https://openrouter.ai/api/v1/key', expect.anything())
  expect(result?.dom.textContent).toContain('USD 74.5')
  expect(result?.dom.textContent).toContain('密钥剩余额度')
  expect(result?.dom.textContent).not.toMatch(/消费|重置周期|密钥到期/)
  expect(result?.details).toContain('今日消费（UTC）: USD 0')
  expect(result?.details).toContain('额度重置周期: 每月')
  expect(result?.details).toContain('密钥到期时间')
  expect(result?.details).toContain('不代表账户余额')
  expect(result?.dom.querySelector('progress')).toBeNull()
  await call({ model: provider, action: 'show_compact' })
  expect(fetcher).toHaveBeenCalledTimes(1)
  fetcher.mockResolvedValueOnce(Response.json({ data: { ...data, limit: null, limit_remaining: null, limit_reset: null, expires_at: null } }))
  const unlimited = await call({ model: provider, action: 'refresh', language: 'en' })
  expect(unlimited?.dom.textContent).toContain('Key No cap')
  expect(unlimited?.dom.querySelector('[tabindex="0"]')?.getAttribute('data-tooltip')).toContain('not the account balance')
  fetcher.mockResolvedValueOnce(Response.json({ data: { ...data, limit: 0, limit_remaining: 0 } }))
  expect((await call({ model: provider, action: 'refresh' }))?.dom.textContent).toContain('密钥 USD 0')
  fetcher.mockResolvedValueOnce(Response.json({ data: { ...data, limit_remaining: null } }))
  expect((await call({ model: provider, action: 'refresh' }))?.dom.querySelector('[role="status"]')).not.toBeNull()
})

const glm = { ...model, providerName: 'GLM', baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4', model: 'glm-5.3' }
const glmPayload = (limits: unknown[]) => ({ code: 200, success: true, data: { limits } })
const glmOrdinary = { ...glm, baseUrl: 'https://open.bigmodel.cn/api/paas/v4' }
const glmResponses = { ...glm, baseUrl: 'https://open.bigmodel.cn/api/v1' }
const glmBalancePayload = (changes = {}) => ({ code: 200, success: true, data: {
  availableBalance: 0.123456789, balance: 99, rechargeAmount: 20, totalSpendAmount: 18.5, frozenBalance: .25, ...changes
} })

it.each(['open.bigmodel.cn', 'api.z.ai'])('reads GLM quotas from %s with raw-key authentication across model protocols', async host => {
  fetcher.mockImplementation(async () => Response.json(glmPayload([
    { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 15 },
    { type: 'TIME_LIMIT', unit: 5, number: 1, percentage: 40 },
    { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 25 }
  ])))
  for (const path of ['/api/anthropic', '/api/anthropic/', '/api/coding/paas/v4', '/api/coding/paas/v4/']) {
    const result = await call({ model: { ...glm, providerName: '', baseUrl: `https://${host}${path}` }, action: 'refresh' })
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
    expect(result?.updatedAt).toMatch(/^更新于: /)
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
  expect(balance?.dom.textContent).toContain('0.123456789')
  expect(balance?.dom.querySelector('progress')).toBeNull()
  expect((await call({ model: glm }))?.lines).toEqual(plan?.lines)
  expect((await call({ model: glmOrdinary }))?.html).toBe(balance?.html)
  expect((await call({ model: glmResponses }))?.html).toBe(balance?.html)
  expect(fetcher).toHaveBeenCalledTimes(2)
  fetcher.mockResolvedValueOnce(Response.json(glmBalancePayload({ availableBalance: 8 })))
  expect((await call({ model: { ...glmOrdinary, apiKey: 'replacement' } }))?.dom.textContent).toContain('8')
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it.each([glmOrdinary, glmResponses])('queries the domestic GLM wallet for $baseUrl with a raw key and preserves small balances in both display modes', async provider => {
  fetcher.mockImplementation(async () => Response.json(glmBalancePayload()))
  for (const suffix of ['', '/', '?route=/api/coding/paas/v4']) {
    const result = await call({ model: { ...provider, baseUrl: provider.baseUrl + suffix }, action: 'refresh' })
    expect(fetcher).toHaveBeenLastCalledWith('https://open.bigmodel.cn/api/biz/account/query-customer-account-report', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'test-secret' }), redirect: 'error'
    }))
    expect(result?.title).toBe('GLM 余额')
    expect(result?.dom.textContent).toContain('CNY 可用余额')
    expect(result?.dom.textContent).toContain('0.123456789')
    expect(result?.dom.textContent).not.toMatch(/累计充值|累计消费|冻结余额/)
    expect(result?.details).toContain('累计充值: CNY 20')
    expect(result?.details).toContain('累计消费: CNY 18.5')
    expect(result?.details).toContain('冻结余额: CNY 0.25')
    expect(result?.dom.querySelector('progress')).toBeNull()
    expect(result?.error).toBeUndefined()
  }
  const compact = await call({ model: provider, action: 'show_compact', language: 'en' })
  expect(compact?.title).toBe('GLM Balance')
  expect(compact?.dom.textContent).toContain('￥ 0.123456789')
  expect(compact?.dom.querySelector('[tabindex="0"]')?.getAttribute('data-tooltip')).toContain('Total top-ups: CNY 20')
  expect(compact?.dom.querySelector('[tabindex="0"]')?.getAttribute('data-tooltip')).toContain('excludes resource packages and Coding Plan quotas')
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('keeps zero and negative GLM balances without inferring model availability or inventing missing breakdowns', async () => {
  fetcher.mockResolvedValueOnce(Response.json(glmBalancePayload({ availableBalance: 0, rechargeAmount: null, totalSpendAmount: undefined, frozenBalance: 0 })))
  const result = await call({ model: glmOrdinary })
  expect(result?.details).toContain('冻结余额: CNY 0')
  expect(result?.details).not.toMatch(/累计充值|累计消费/)
  expect(result?.dom.textContent).not.toContain('余额不足')
  expect(result?.error).toBeUndefined()
  fetcher.mockResolvedValueOnce(Response.json(glmBalancePayload({ availableBalance: -0.001 })))
  const negative = await call({ model: glmOrdinary, action: 'refresh' })
  expect(negative?.dom.textContent).toContain('-0.001')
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
    expect(failed?.dom.textContent).toContain('0.123456789')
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
  const compact = await call({ model: { ...glm, id: 'next', model: 'glm-5.3-flash' }, action: 'show_compact', language: 'en' })
  expect(compact?.dom.textContent).toContain('5h 100% · 1w 0%')
  expect(compact?.dom.querySelector('[tabindex="0"]')?.getAttribute('data-tooltip')).toContain('Weekly quota remaining 0%')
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
  expect(initial?.details).toContain(new Date(now + 3600000).toLocaleString('zh-CN'))
  expect(initial?.details).toContain(new Date(now + 86400000).toLocaleString('zh-CN'))
  vi.setSystemTime(now + 60000)
  const cached = await call({ model: glm, language: 'en' })
  expect(cached?.lines).toMatchObject([{ description: 'Resets in 59m' }, { description: 'Resets in 23h 59m' }])
  expect(initial?.updatedAt).toBe(`更新于: ${new Date(now).toLocaleString('zh-CN')}`)
  expect(cached?.updatedAt).toBe(`Updated: ${new Date(now).toLocaleString('en')}`)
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
  const cold = await call({ action: 'show_compact' })
  expect(cold?.dom.textContent).toContain('暂无额度')
  expect(fetcher).not.toHaveBeenCalled()
  await call()
  vi.setSystemTime(Date.now() + 600_000)
  expect((await call({ action: 'show_detailed' }))?.lines[0].value).toBe('80%')
  expect(fetcher).toHaveBeenCalledTimes(1)
  let finish!: (response: Response) => void
  fetcher.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
  const checking = call()
  expect((await call({ action: 'show_compact' }))?.dom.textContent).toContain('80%')
  expect((await call({ action: 'redisplay', language: 'en' }))?.dom.textContent).toContain('80%')
  expect(fetcher).toHaveBeenCalledTimes(2)
  finish(Response.json(payload({ current_interval_remaining_percent: 40 })))
  expect((await checking)?.dom.textContent).toContain('40%')
})
