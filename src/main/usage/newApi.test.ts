// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { normalizeUsageSettings } from '@shared/usageMeter'
import { parseNewApi } from './newApi'
import { createUsageService } from './usageService'
import { renderUsageMeter } from './usageMeterTestView'

const baseUrl = 'https://gateway.test:8443/team/v1/?unused=1#ignore'
const model = { id: 'm1', providerId: 'p1', model: 'demo', baseUrl, apiKey: 'fixture-key',
  usage: normalizeUsageSettings({ manualQuery: 'newapi' }, baseUrl) }
const view = (limit: number, usage: number, expiry?: number) => renderUsageMeter(
  parseNewApi([{ hard_limit_usd: limit, access_until: expiry }, { total_usage: usage }], 'en'), 'en')

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

it('computes a neutral quota in site units, without claiming a wallet balance or plan', () => {
  const result = view(80, 1234.56, 1924992000)
  expect(result.text).toBe('67.65')
  expect(result.rings).toEqual([])
  expect(result.lines).toEqual([{ label: 'Quota left', value: '67.6544 / 80', progress: 0.84568, description: 'Used 12.3456' }])
  expect(result.details).toContain(new Date(1924992000000).toLocaleString('en'))
  expect(result.details).not.toMatch(/USD|balance|subscription|\$/i)
  expect(view(0.3, 20).details).toContain('0.1 / 0.3')
  expect(view(1, 99.9998).text).toBe('<0.01')
})

it('keeps tiny quotas and monetary precision through conversion, subtraction and sidebar rounding', () => {
  expect(view(1e-9, 0)).toMatchObject({ text: '<0.01', lines: [{ value: '0.000000001 / 0.000000001', progress: 1 }] })
  expect(view(1, 99.9999999)).toMatchObject({ text: '<0.01', lines: [{ value: '0.000000001 / 1', progress: 1e-9 }] })
  expect(view(1.234999999, 0).text).toBe('1.23')
  expect(view(100_000_000, 1e-7).details).toContain('Total used 0.000000001')
  expect(view(1, 28.7).details).toContain('0.713 / 1')
})

it('reverses the server multiplication before deciding exhaustion or rounding a half cent', () => {
  for (const limit of [0.29, 1.15, 0.07, 0.000032]) {
    expect(view(limit, limit * 100)).toMatchObject({ text: '0', lines: [{ progress: 0, value: `0 / ${limit}` }] })
  }
  expect(view(0.085, 0.07 * 100)).toMatchObject({ text: '0.02', lines: [{ value: '0.015 / 0.085', description: 'Used 0.07' }] })
  expect(view(0.290002, 0.29 * 100).lines[0].value).toBe('0.000002 / 0.290002')
  expect(view(1, 99.99999999999999).lines[0].value).toBe('0.0000000000000001 / 1')
  expect(view(100_000_000, 0.28).details).toContain('Total used 0.0028')
})

it('distinguishes exhaustion, a zero ceiling and the unlimited-key placeholder', () => {
  expect(view(1, 100, 0)).toMatchObject({ text: '0', lines: [{ progress: 0 }] })
  expect(view(1, 125).details).toContain('Used 1.25')
  expect(view(0, 0)).toMatchObject({ text: '0', lines: [] })
  const unlimited = view(100_000_000, 125, 0)
  expect(unlimited).toMatchObject({ text: 'Used 1.25', lines: [], rings: [] })
  expect(unlimited.details).not.toMatch(/expires|Quota|100,000,000/)
  expect(view(100_000_000, 0).text).toBe('Used 0')
})

it('keeps valid quota data when the optional expiry is missing or invalid', () => {
  for (const expiry of [undefined, 0, -1, 1e18]) {
    const result = view(50, 1500, expiry)
    expect(result.text).toBe('35')
    expect(result.details).not.toContain('Key expires')
  }
})

it('rejects incomplete or invalid pairs, including HTTP 200 error envelopes', () => {
  const limit = { hard_limit_usd: 10 }
  const used = { total_usage: 0 }
  for (const data of [null, [], [limit], [{}, used], [limit, {}], [{ soft_limit_usd: 10 }, used],
    [{ hard_limit_usd: -1 }, used],
    [limit, { total_usage: null }], [limit, { total_usage: -5 }], [limit, { total_usage: '10' }],
    [{ ...limit, error: { message: 'private' } }, used], [limit, { ...used, success: false }]]) {
    expect(() => parseNewApi(data, 'en')).toThrow('response')
  }
})

it('reads only the two configured routes, reuses a complete pair and discards it on denied access', async () => {
  const service = createUsageService()
  let limit = 50
  let usage: unknown = { total_usage: 125 }
  const fetcher = vi.fn(async (url: string) => url.endsWith('/subscription')
    ? Response.json({ hard_limit_usd: limit }) : usage instanceof Response ? usage : Response.json(usage))
  vi.stubGlobal('fetch', fetcher)
  expect(await service.read({ ...model, usage: undefined }, 'en')).toBeNull()
  expect(await service.read({ ...model, usage: { ...model.usage, enabled: false } }, 'en', true)).toBeNull()
  expect(await service.read({ ...model, apiKey: undefined }, 'en')).toMatchObject({ title: 'New API', configurationRequired: true })
  expect(fetcher).not.toHaveBeenCalled()
  const first = await Promise.all([service.read(model, 'en'), service.read(model, 'en')])
  expect(first[0]).toEqual(first[1])
  expect(first[0]?.lines[0].value).toBe('48.75 / 50')
  expect((await service.read(model, 'zh-CN', false, true))?.lines[0].label).toBe('剩余额度')
  expect(fetcher).toHaveBeenCalledTimes(2)
  for (const part of ['subscription', 'usage']) {
    expect(fetcher).toHaveBeenCalledWith('https://gateway.test:8443/team/v1/dashboard/billing/' + part,
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer fixture-key' }), redirect: 'error' }))
  }
  limit = 100
  usage = { error: 'private' }
  const stale = await service.read(model, 'en', true)
  expect(stale).toMatchObject({ stale: true, lines: [{ value: '48.75 / 50' }] })
  expect(stale?.error).toContain('Unrecognized')
  expect(JSON.stringify(stale)).not.toMatch(/private|fixture-key/)
  usage = { total_usage: 500 }
  expect(await service.read(model, 'en', true)).toMatchObject({ stale: false, lines: [{ value: '95 / 100' }] })
  usage = new Response(null, { status: 403 })
  expect(await service.read(model, 'en', true)).toMatchObject({ configurationRequired: true, lines: [] })
})

it('cancels both reads when switching query types and bounds a stalled companion request', async () => {
  vi.useFakeTimers()
  const service = createUsageService()
  const signals: AbortSignal[] = []
  let returnLimit = false
  vi.stubGlobal('fetch', vi.fn((url: string, { signal }: RequestInit) => {
    signals.push(signal!)
    if (returnLimit && url.endsWith('/subscription')) return Promise.resolve(Response.json({ hard_limit_usd: 10 }))
    return new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(new Error('aborted'))))
  }))
  const first = service.read(model, 'en')
  await vi.advanceTimersByTimeAsync(1)
  service.reconcile([{ ...model, usage: normalizeUsageSettings({ manualQuery: 'sub2api' }, baseUrl) }])
  expect(signals).toHaveLength(2)
  expect(signals.every(signal => signal.aborted)).toBe(true)
  expect(await first).toBeNull()
  returnLimit = true
  const retry = service.read(model, 'en')
  await vi.advanceTimersByTimeAsync(15001)
  expect(await retry).toMatchObject({ lines: [], error: expect.stringContaining('timed out') })
  expect(signals.every(signal => signal.aborted)).toBe(true)
})
