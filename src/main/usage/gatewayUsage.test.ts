// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createUsageService } from './usageService'
import { renderUsageMeter } from './usageMeterTestView'
import { normalizeUsageSettings } from '@shared/usageMeter'
import { parseNanoPlan, parsePolzaKey } from './gatewayUsage'
import { parseOpenRouter } from './parsers'

const polza = { id: 'model', model: 'sample', providerId: 'p', baseUrl: 'https://polza.ai/api', apiKey: 'fixture' }
const nano = { ...polza, baseUrl: 'https://api.nano-gpt.com/api/v1' }
const nanoPro = { ...nano, baseUrl: 'https://api.nano-gpt.com/api/subscription/v1' }
const key = {
  limit: 100, limit_remaining: 73.25, limit_reset: 'monthly', usage_daily: 5, usage_monthly: 26.75, usage: 350
}
const plan = {
  active: true,
  limits: { dailyInputTokens: 500, weeklyInputTokens: 2000 },
  dailyInputTokens: { remaining: 0, resetAt: 1788652800000 },
  weeklyInputTokens: { remaining: 1800, resetAt: 1788739200000 }
}
const daily = (day: string) => ({
  object: 'usage', scope: 'current_key', timezone: 'UTC', from: day, to: day,
  totals: { requests: 5, netCostUsd: 0.125, totalTokens: 234 }
})
async function nanoResponse(url: string) {
  if (url.endsWith('/check-balance')) return Response.json({ usd_balance: '3.14000000', nano_balance: '2.125' })
  if (url.endsWith('/subscription/v1/usage')) return Response.json(plan)
  return Response.json(daily(new URL(url).searchParams.get('from')!))
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

it('does not reuse an automatic provider response for a manual query at the same URL', async () => {
  const service = createUsageService()
  vi.stubGlobal('fetch', vi.fn(nanoResponse))
  await service.read(nanoPro, 'en')
  const baseUrl = 'https://api.nano-gpt.com/api/subscription'
  const manual = { ...nano, baseUrl, usage: normalizeUsageSettings({ manualQuery: 'sub2api' }, baseUrl) }
  service.reconcile([manual])
  const fetcher = vi.fn(async () => Response.json({ mode: 'unrestricted', balance: 5 }))
  vi.stubGlobal('fetch', fetcher)
  const result = await service.read(manual, 'en')
  expect(result).toMatchObject({ title: 'Sub2API', lines: [{ value: '$5.00' }] })
  expect(fetcher).toHaveBeenCalledOnce()
})

it('uses the Polza spendable balance and current key allowance independently, with ordinary Bearer credentials', async () => {
  const service = createUsageService()
  let deny = false
  const fetcher = vi.fn(async (url: string) => url.endsWith('/key')
    ? deny ? new Response(null, { status: 403 }) : Response.json(key)
    : Response.json({ available: '19.12500000', amount: '80.00000000', reservedAmount: '1.00000000' }))
  vi.stubGlobal('fetch', fetcher)
  const result = await service.read(polza, 'en')
  expect(result?.lines.map(l => l.value)).toEqual(['19.125', '₽73.25 / 100'])
  expect(result?.lines[0].breakdown).toBeUndefined()
  expect(result?.lines[1].progress).toBe(0.7325)
  for (const path of ['/api/v2/balance', '/api/v1/key']) {
    expect(fetcher).toHaveBeenCalledWith('https://polza.ai' + path, expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer fixture' }), redirect: 'error'
    }))
  }
  const translated = await service.read({ ...polza, baseUrl: 'https://polza.ai/api/v1' }, 'zh-CN')
  expect(translated?.lines[1].label).toBe('密钥月额度剩余')
  expect(fetcher).toHaveBeenCalledTimes(2)
  deny = true
  const partial = await service.read(polza, 'en', true)
  expect(partial?.lines.map(l => l.value)).toEqual(['19.125'])
  expect(partial?.notice).toBeUndefined()
  expect(partial?.notes?.join(' ')).toContain('Key limit')
})

it('keeps key labels in the details only for standalone limits and spend readings', () => {
  const polzaLimit = renderUsageMeter(parsePolzaKey(key, 'zh-CN'), 'zh-CN')
  expect(polzaLimit.text).toBe('₽73.25 / 100')
  expect(polzaLimit.details).toContain('密钥月额度剩余')
  const router = (data: object) => renderUsageMeter({ title: 'OpenRouter', ...parseOpenRouter({ data }, 'zh-CN') }, 'zh-CN')
  const limited = router({ limit: 20, limit_remaining: 12, usage: 8 })
  expect(limited.text).toBe('USD 12')
  expect(limited.details).toContain('密钥剩余额度')
  const unlimited = { limit: null, limit_remaining: null, usage: 8 }
  expect(router(unlimited).text).toBe('累计 USD 8')
  expect(router({ ...unlimited, usage_daily: 0 }).text).toBe('今日 USD 0')
})

it('does not invent a remaining limit for an unrestricted Polza key', () => {
  const content = parsePolzaKey({ ...key, limit: null, limit_remaining: null, limit_reset: null }, 'en')
  expect(content.lines[0]).toMatchObject({ label: 'Key spend today', value: '₽5' })
  expect(renderUsageMeter(content, 'en').text).toBe('Today ₽5')
  expect(content.lines[0].progress).toBeUndefined()
  expect(() => parsePolzaKey({ ...key, limit_remaining: null }, 'en')).toThrow('response')
})

it('keeps NanoGPT compact priorities tied to the current route across shared requests and cached redraws', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const service = createUsageService()
  const fetcher = vi.fn(nanoResponse)
  vi.stubGlobal('fetch', fetcher)
  const [payg, pro] = await Promise.all([service.read(nano, 'en'), service.read(nanoPro, 'en')])
  const ordinary = renderUsageMeter(payg!, 'en')
  const subscription = renderUsageMeter(pro!, 'en')
  expect(ordinary.text).toBe('USD 3.14')
  expect(ordinary.rings).toEqual([])
  expect(subscription.text).toBe('USD 3.14')
  expect(subscription.rings).toEqual([0])
  expect(ordinary.details).toContain('Daily input tokens left 0 / 500')
  expect(subscription.details).toContain('Key net spend today $0.125')
  expect(ordinary.details).toBe(subscription.details)
  for (const { card } of [ordinary, subscription]) {
    const daily = card.querySelector('progress[aria-label="Daily input tokens left"]')
    expect(daily?.parentElement?.dataset.tone).toBe('danger')
  }
  const other = { ...nano, baseUrl: 'https://api.nano-gpt.com/api/' }
  service.reconcile([other])
  const cached = await service.read(other, 'zh-CN', false, true)
  expect(renderUsageMeter(cached!, 'zh-CN').rings).toEqual([])
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it.each(['plan', 'daily'])('does not promote the other NanoGPT reading when %s is unavailable', async missing => {
  const service = createUsageService()
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/check-balance')) return Response.json({ usd_balance: '0', nano_balance: '0' })
    const kind = url.endsWith('/subscription/v1/usage') ? 'plan' : 'daily'
    return kind === missing ? new Response(null, { status: 403 }) : nanoResponse(url)
  }))
  const content = await service.read(missing === 'plan' ? nanoPro : nano, 'en')
  const compact = renderUsageMeter(content!, 'en')
  expect(compact.text).toBe(missing === 'plan' ? 'USD 0!' : 'USD 0')
  const other = await service.read(missing === 'plan' ? nano : nanoPro, 'en', false, true)
  expect(renderUsageMeter(other!, 'en').text).toBe(missing === 'plan' ? 'USD 0' : 'USD 0!')
  const payg = missing === 'plan' ? other : content
  const subscription = missing === 'plan' ? content : other
  expect(payg?.configurationRequired).toBeFalsy()
  expect(payg?.notes?.join(' ')).not.toContain('API key')
  expect(subscription?.notice).toContain(missing === 'plan' ? 'Subscription quota' : 'daily spend')
  if (missing === 'plan') {
    expect(payg?.notes).toContain('Subscription quota query not authorized.')
    const translated = await service.read(nano, 'zh-CN', false, true)
    expect(translated?.notes).toContain('未获查询套餐额度的权限。')
    expect(renderUsageMeter(translated!, 'zh-CN').details).not.toMatch(/配置|API Key/)
  }
  expect(compact.details).toContain(missing === 'plan' ? 'Subscription quota' : 'daily spend')
  expect(compact.details).toContain(missing === 'plan' ? 'Key net spend today $0.125' : 'Daily input tokens left 0 / 500')
})

it('reads NanoGPT balance, input quotas and per-key daily net spend and refreshes just spend at UTC rollover', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T23:59:50Z'))
  const service = createUsageService()
  const fetcher = vi.fn(nanoResponse)
  vi.stubGlobal('fetch', fetcher)
  const result = await service.read(nano, 'en')
  expect(result?.lines.map(l => l.value)).toEqual(['3.14', '0 / 500', '1,800 / 2,000', '$0.125'])
  expect(result?.lines[1].progress).toBe(0)
  expect(result?.lines[2].progress).toBe(0.9)
  expect(result?.lines[2].description).toContain('Resets')
  expect(result?.lines[0].breakdown?.[0].value).toBe('XNO 2.125')
  expect(fetcher).toHaveBeenCalledWith('https://api.nano-gpt.com/api/check-balance', expect.objectContaining({
    method: 'POST', headers: { 'x-api-key': 'fixture' }, redirect: 'error'
  }))
  for (const path of ['/subscription/v1/usage', '/v1/usage?from=2026-10-10&to=2026-10-10&group_by=day']) {
    expect(fetcher).toHaveBeenCalledWith('https://api.nano-gpt.com/api' + path, expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer fixture' })
    }))
  }
  vi.setSystemTime(new Date('2026-10-11T00:00:01Z'))
  const updated = await service.read(nanoPro, 'zh-CN')
  expect(updated?.lines[3].breakdown?.[0].label).toContain('UTC')
  expect(renderUsageMeter(updated!, 'zh-CN').rings).toEqual([0])
  expect(fetcher).toHaveBeenCalledTimes(4)
})

it('keeps independent readings on partial failure and omits inactive subscriptions', async () => {
  const service = createUsageService()
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/check-balance')) return Response.json({ usd_balance: 'bad', nano_balance: '2' })
    if (url.endsWith('/subscription/v1/usage')) return Response.json({ active: false })
    return Response.json(daily(new URL(url).searchParams.get('from')!))
  }))
  const result = await service.read(nano, 'en')
  expect(result?.lines.map(l => l.value)).toEqual(['$0.125'])
  expect(renderUsageMeter(result!, 'en').text).toBe('Today $0.13!')
  expect(result?.error).toContain('Account balance')
  expect(result?.notice).toBeUndefined()
})

it('distinguishes missing windows, degraded counters and a real zero token balance', () => {
  const read = parseNanoPlan({
    ...plan, dailyInputTokens: null, weeklyInputTokens: { degraded: true, remaining: null },
    tokenLimits: { total: 100 }, tokens: { remaining: 0 }
  }, 'en')
  expect(read.lines.map(l => l.value)).toEqual(['Unknown', '0 / 100'])
  expect(read.lines[0].progress).toBeUndefined()
  expect(read.lines[1].progress).toBe(0)
  expect(() => parseNanoPlan({ error: 'unavailable' }, 'en')).toThrow('response')
})

it('does not query unsupported, disabled or lookalike endpoints', async () => {
  const service = createUsageService()
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  for (const baseUrl of [
    'https://zenmux.ai/api/v1', 'https://api.proxyapi.ru/v1', 'https://api.nano-gpt.com/api/other',
    'https://api.nano-gpt.com:9443/api/v1', 'http://polza.ai/api', 'https://other.polza.ai/api/v1',
    'https://polza.ai.example.com/api', 'https://api.nano-gpt.com@other.net/api/v1'
  ]) expect(await service.read({ ...polza, baseUrl }, 'en')).toBeNull()
  expect(await service.read({ ...nano, usage: normalizeUsageSettings({ enabled: false }, nano.baseUrl) }, 'en')).toBeNull()
  expect(fetcher).not.toHaveBeenCalled()
})
