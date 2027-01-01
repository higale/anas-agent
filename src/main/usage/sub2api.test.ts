// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { normalizeUsageSettings } from '@shared/usageMeter'
import { parseSub2Api } from './sub2api'
import { createUsageService } from './usageService'
import { renderUsageMeter } from './usageMeterTestView'

const wallet = { mode: 'unrestricted', isValid: true, balance: 12.34, remaining: 12.34, unit: 'USD', planName: '钱包余额' }
const reset = '2031-03-04T05:06:07.123456+08:00'
const plan = { mode: 'unrestricted', planName: 'Pro', remaining: 0, subscription: {
  monthly_usage_usd: 51, monthly_limit_usd: 100, daily_usage_usd: 9.5, daily_limit_usd: 10,
  weekly_usage_usd: 52, weekly_limit_usd: 50, expires_at: reset
} }
const view = (data: unknown) => renderUsageMeter(parseSub2Api(data, 'en'), 'en')
const baseUrl = 'https://gateway.test/tenant/v1/'
const model = { id: 'm1', providerId: 'p1', model: 'demo', baseUrl, apiKey: 'test-key', usage: normalizeUsageSettings({ manualQuery: 'sub2api' }, baseUrl) }
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

it('prefers the wallet and shows only actual costs and reported token and request totals', () => {
  const meter = view({ ...wallet, usage: {
    today: { total_tokens: 12345, requests: 7, cost: 22, actual_cost: 0.00125 },
    total: { total_tokens: 99999, requests: 23, cost: 40, actual_cost: 3.5 }
  } })
  expect(meter.text).toBe('$12.34')
  expect(meter.rings).toEqual([])
  for (const reading of ['Today spend $0.00125', '12,345 tokens · 7 requests', 'Total spend $3.50', '99,999 tokens · 23 requests']) {
    expect(meter.details).toContain(reading)
  }
  expect(meter.details).not.toMatch(/\$22|\$40/)
  expect(view({ ...wallet, balance: 0 }).text).toBe('$0')
  expect(view({ ...wallet, balance: -2 }).text).toBe('-$2')
  const partial = view({ ...wallet, usage: { today: { cost: 10, requests: 0 } } })
  expect(partial.details).toContain('0 requests')
  expect(partial.details).not.toMatch(/spend|tokens|\$10/)
})

it('distinguishes small balances and debts from exhaustion without double rounding', () => {
  const tiny = view({ ...wallet, balance: 1e-9, usage: { today: { actual_cost: 1e-9 } } })
  expect(tiny.text).toBe('<$0.01')
  expect(tiny.details).toContain('Wallet balance $0.000000001')
  expect(tiny.details).toContain('Today spend $0.000000001')
  expect(view({ ...wallet, balance: -1e-9 }).text).toBe('>-$0.01')
  expect(view({ ...wallet, balance: 1.234999999 }).text).toBe('$1.23')
  const key = view({ mode: 'quota_limited', quota: { limit: 1, used: 0.999999999 } })
  expect(key).toMatchObject({ text: '<$0.01', lines: [{ value: '$0.000000001 / $1.00', progress: 1e-9 }] })
  const monthly = view({ ...plan, subscription: { monthly_limit_usd: 0.3, monthly_usage_usd: 0.2 } })
  expect(monthly.details).toContain('$0.10 / $0.30')
})

it('cleans up server subtraction noise while respecting independent remaining amounts', () => {
  const meter = view({ mode: 'quota_limited', quota: { limit: 0.3, used: 0.2, remaining: 0.3 - 0.2 },
    rate_limits: [
      { window: '5h', limit: 1, used: 0.9, remaining: 1 - 0.9 },
      { window: '1d', limit: 1, used: 0.8, remaining: 0.15 },
      { window: '7d', limit: 1, used: 1, remaining: 1e-12 }
    ] })
  expect(meter.lines.map(line => line.value)).toEqual(['$0.10 / $0.30', '$0.10 / $1.00', '$0.15 / $1.00', '$0.000000000001 / $1.00'])
  expect(meter.lines.map(line => line.progress)).toEqual([0.1 / 0.3, 0.1, 0.15, 1e-12])
})

it('keeps key caps and reset windows separate from wallet and plan progress', () => {
  const meter = view({ mode: 'quota_limited', status: 'active', remaining: 0, expires_at: reset,
    quota: { limit: 100, used: 97, remaining: 3, unit: 'USD' },
    rate_limits: [
      { window: '7d', limit: 50, used: 51, remaining: 0 },
      { window: '5h', limit: 5, used: 2, remaining: 3, reset_at: reset },
      { window: '1d', limit: 20, used: 8, window_start: null },
      { window: 'unknown', limit: 2, used: 1 }
    ] })
  expect(meter.text).toBe('$3')
  expect(meter.rings).toEqual([])
  expect(meter.details).toContain('Key quota left $3.00 / $100.00')
  expect(meter.details).toContain('Used $97.00')
  expect(meter.details).toContain('Resets ' + new Date(reset).toLocaleString('en'))
  expect(meter.details).toContain('Key expires')
  expect(meter.details).not.toContain('Wallet')
  expect([...meter.card.querySelectorAll('progress')].map(bar => bar.value)).toEqual([0.03, 0.6, 0.6, 0])
  expect(meter.card.querySelector('[data-tone]')).toBeNull()
  const exhausted = view({ mode: 'quota_limited', status: 'quota_exhausted', quota: { limit: 5, used: 6, remaining: 0 } })
  expect(exhausted.text).toBe('$0!')
  expect(exhausted.error).toContain('exhausted')
  const windowOnly = view({ mode: 'quota_limited', rate_limits: [{ window: '5h', limit: 2, remaining: 1 }] })
  expect(windowOnly.text).toBe('5h $1')
  expect(windowOnly.details).not.toContain('Used')
})

it('uses the shortest available plan window for the ring and never treats remaining as wallet balance', () => {
  const meter = view(plan)
  expect(meter.rings).toEqual([0.05])
  expect(meter.details).toContain('Plan Pro')
  expect(meter.details).toContain('5% · $0.50 / $10.00')
  expect(meter.details).toContain('Plan expires')
  expect(meter.details).not.toContain('Wallet')
  expect([...meter.card.querySelectorAll('progress')].map(bar => bar.value)).toEqual([0.05, 0, 0.49])
  expect(meter.card.querySelectorAll('[data-tone="danger"]')).toHaveLength(2)
  const partial = view({ ...plan, subscription: { daily_limit_usd: 3, weekly_usage_usd: 8.5, weekly_limit_usd: 10, monthly_limit_usd: null } })
  expect(partial.rings).toEqual([0.15])
  expect(partial.card.querySelectorAll('[data-tone="warning"]')).toHaveLength(1)
  expect(partial.details).not.toMatch(/Daily|Monthly/)
  const unlimited = view({ ...plan, remaining: -1, subscription: { daily_limit_usd: null, weekly_limit_usd: 0, monthly_limit_usd: null } })
  expect(unlimited.text).toBe('Unlimited')
  expect(unlimited.rings).toEqual([])
  const incomplete = view({ mode: 'unrestricted', planName: 'Pro', usage: { total: { total_tokens: 123 } } })
  expect(incomplete.details).toContain('No subscription quota')
  expect(incomplete.details).not.toMatch(/Wallet|Unlimited/)
})

it('retains meaningful readings if secondary limits, dates or statistics are unavailable', () => {
  const partial = view({ mode: 'quota_limited', quota: { limit: 40, remaining: 12, used: 28 },
    rate_limits: [{ window: '5h', used: 2 }, { window: '1d', limit: 30, remaining: 20, reset_at: 'invalid' }],
    usage: { today: { total_tokens: 'invalid' }, total: { actual_cost: 0 } } })
  expect(partial.text).toBe('$12')
  expect(partial.details).toContain('Daily key quota left')
  expect(partial.details).toContain('Total spend $0.00')
  expect(partial.details).not.toMatch(/5h|Today|invalid|Resets/)
})

it('rejects unrelated, malformed or failed responses without exposing server text', () => {
  for (const payload of [null, {}, [], { mode: 'other', balance: 5 }, { mode: 'unrestricted', remaining: 10 },
    { ...wallet, balance: '10' }, { ...wallet, unit: 'EUR' }, { ...wallet, error: 'private' },
    { mode: 'quota_limited', balance: 1 }, { mode: 'quota_limited', quota: { limit: -5, used: -2 } }]) {
    expect(() => parseSub2Api(payload, 'en')).toThrow('response')
  }
  expect(() => parseSub2Api({ ...wallet, isValid: false }, 'en')).toThrow('auth')
})

it('shares the existing cache and failure policy and never probes an unselected server', async () => {
  const service = createUsageService()
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(wallet)).mockResolvedValueOnce(Response.json(plan))
    .mockResolvedValueOnce(Response.json({ message: 'private' })).mockResolvedValueOnce(new Response(null, { status: 403 }))
  vi.stubGlobal('fetch', fetcher)
  expect(await service.read({ ...model, usage: undefined }, 'en', true)).toBeNull()
  expect(await service.read({ ...model, usage: { ...model.usage, enabled: false } }, 'en')).toBeNull()
  expect(fetcher).not.toHaveBeenCalled()
  const [first, second] = await Promise.all([service.read(model, 'en'), service.read(model, 'en')])
  expect(first).toEqual(second)
  expect((await service.read(model, 'zh-CN', false, true))?.lines[0].label).toBe('钱包余额')
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect((await service.read(model, 'en', true))?.lines[0].value).toBe('Pro')
  const stale = await service.read(model, 'en', true)
  expect(stale?.stale).toBe(true)
  expect(stale?.error).not.toContain('private')
  expect(await service.read(model, 'en', true)).toMatchObject({ configurationRequired: true, lines: [] })
})

it('cancels pending work when the URL, credentials or opt-in change and discards late data', async () => {
  const service = createUsageService()
  for (const next of [{ ...model, baseUrl: 'https://other.test' }, { ...model, apiKey: 'changed' }, { ...model, usage: undefined }]) {
    let resolve!: (response: Response) => void
    const pending = new Promise<Response>(finish => { resolve = finish })
    const fetcher = vi.fn((_url: string, _options: RequestInit) => pending)
    vi.stubGlobal('fetch', fetcher)
    const reading = service.read(model, 'en')
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce())
    service.reconcile([next])
    expect(fetcher.mock.calls[0][1].signal?.aborted).toBe(true)
    resolve(Response.json(wallet))
    expect(await reading).toBeNull()
  }
})

it('allows immediate retries through request and connection timeouts without leaking credentials', async () => {
  vi.useFakeTimers()
  const service = createUsageService()
  const fetcher = vi.fn<typeof fetch>().mockImplementationOnce((_url, { signal } = {}) => new Promise((_resolve, reject) => {
    signal!.addEventListener('abort', () => reject(new Error(model.apiKey)))
  })).mockRejectedValueOnce(new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT', address: model.apiKey } }))
    .mockResolvedValueOnce(Response.json(wallet))
  vi.stubGlobal('fetch', fetcher)
  const reading = service.read(model, 'en')
  await vi.advanceTimersByTimeAsync(15001)
  const result = await reading
  expect(result?.error).toContain('timed out')
  expect(JSON.stringify(result)).not.toContain(model.apiKey)
  expect((await service.read(model, 'en'))?.error).toBe(result?.error)
  expect(fetcher).toHaveBeenCalledOnce()
  const retry = await service.read(model, 'zh-CN', true)
  expect(retry?.error).toContain('连接用量接口超时')
  expect(JSON.stringify(retry)).not.toContain(model.apiKey)
  expect((await service.read(model, 'en', false, true))?.error).toContain('Connection to the usage service timed out')
  const recovered = await service.read(model, 'en', true)
  expect(recovered?.error).toBeUndefined()
  expect(recovered).toMatchObject({ stale: false, lines: [{ value: '$12.34' }] })
  expect(fetcher).toHaveBeenCalledTimes(3)
})
