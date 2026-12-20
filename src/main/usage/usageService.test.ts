import { afterEach, expect, it, vi } from 'vitest'
import { normalizeUsageSettings } from '@shared/usageMeter'
import { createUsageService } from './usageService'
const model = { id: 'model', providerId: 'provider', model: 'deepseek-chat', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'fixture' }
const balance = (value: string) => Response.json({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: value, granted_balance: '0', topped_up_balance: value }] })
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

function requestGate() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

it.each(['key', 'credits'])('keeps completed OpenRouter %s data until its paired request settles under cache pressure', async fast => {
  const service = createUsageService()
  const release = requestGate()
  const providers = Array.from({ length: 17 }, (_, i) => ({
    ...model, providerId: 'p' + i, id: 'm' + i, baseUrl: 'https://openrouter.ai/api', apiKey: 'fixture-' + i
  }))
  const fetcher = vi.fn(async (url: string, options: RequestInit) => {
    const amount = Number(new Headers(options.headers).get('authorization')!.split('-').at(-1))
    if (amount !== 16 && !url.endsWith('/' + fast)) await release.promise
    return Response.json({ data: url.endsWith('/key')
      ? { limit: 100, limit_remaining: amount, usage: 100 - amount }
      : { total_credits: 100, total_usage: amount } })
  })
  vi.stubGlobal('fetch', fetcher)
  const pending = providers.slice(0, 16).map(provider => service.read(provider, 'en'))
  await vi.waitFor(async () => {
    const partial = await service.read(providers[0], 'en', false, true)
    expect(partial?.lines).toHaveLength(1)
  })
  const selected = providers[16]
  const latest = await service.read(selected, 'en')
  release.resolve()
  const results = [...await Promise.all(pending), latest]
  expect(fetcher).toHaveBeenCalledTimes(34)
  results.forEach((result, i) => expect(result?.lines.map(line => line.value)).toEqual(['USD ' + i, String(100 - i)]))
  const translated = await service.read(selected, 'zh-CN', false, true)
  expect(translated?.lines.map(line => line.value)).toEqual(['USD 16', '84'])
  expect((await service.read(selected, 'en'))?.lines).toEqual(latest?.lines)
  expect(fetcher).toHaveBeenCalledTimes(34)
  service.clear()
})

it('keeps the local limit warning on redraw and retries only the skipped account query', async () => {
  const service = createUsageService()
  const release = requestGate()
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith('/key')) return Response.json({ data: { limit: 5, limit_remaining: 5, usage: 0 } })
    if (url.endsWith('/credits')) return Response.json({ data: { total_credits: 0, total_usage: 0 } })
    await release.promise
    return balance('1')
  })
  vi.stubGlobal('fetch', fetcher)
  const pending = Array.from({ length: 31 }, (_, i) => service.read({ ...model, providerId: 'p' + i }, 'en'))
  const selected = { ...model, baseUrl: 'https://openrouter.ai/api' }
  const partial = await service.read(selected, 'en')
  const translated = await service.read(selected, 'zh-CN', false, true)
  release.resolve()
  await Promise.all(pending)
  expect(partial?.notice).toContain('Rate limited')
  expect(translated?.notice).toContain('限流')
  expect(translated?.lines.map(line => line.value)).toEqual(['USD 5'])
  expect(fetcher).toHaveBeenCalledTimes(32)
  expect((await service.read(selected, 'zh-CN'))?.lines.map(line => line.value)).toEqual(['USD 5', '0'])
  expect(fetcher).toHaveBeenCalledTimes(33)
  service.clear()
})

it.each(['bailian', 'deepseek'])('preserves %s configuration errors and retry timing through a locally skipped refresh', async provider => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const service = createUsageService()
  const release = requestGate()
  const url = 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'
  const selected = provider === 'bailian' ? {
    ...model, baseUrl: url, apiKey: '',
    usage: normalizeUsageSettings({ bailianShowBalance: true, bailianAccessKeyId: 'fixture', bailianAccessKeySecret: 'fixture' }, url)
  } : model
  const fetcher = vi.fn(async (requestUrl: string, options: RequestInit) => {
    if (requestUrl === 'https://business.aliyuncs.com/') {
      return Response.json({ Code: '200', Success: true, Data: { Currency: 'CNY', AvailableCashAmount: '9.00', AvailableAmount: '9.00' } })
    }
    if (new Headers(options.headers).get('authorization') === 'Bearer fixture') return new Response(null, { status: 403 })
    await release.promise
    return balance('1')
  })
  vi.stubGlobal('fetch', fetcher)
  await service.read(selected, 'en')
  vi.setSystemTime(Date.now() + 60_000)
  const previous = await service.read(selected, 'en')
  expect(previous?.configurationRequired).toBe(true)
  const pending = Array.from({ length: 32 }, (_, i) => service.read({ ...model, providerId: 'p' + i, apiKey: 'busy' }, 'en'))
  const skipped = await service.read(selected, 'en', true)
  release.resolve()
  await Promise.all(pending)
  expect(skipped?.error).toEqual(previous?.error)
  expect(skipped?.configurationRequired).toBe(true)
  expect(skipped?.notice).toContain('Rate limited')
  const redraw = await service.read(selected, 'zh-CN', false, true)
  expect(redraw?.error).toContain('API Key')
  expect(redraw?.configurationRequired).toBe(true)
  expect(redraw?.notice).toContain('限流')
  expect(redraw?.lines.map(line => line.value)).toEqual(provider === 'bailian' ? ['9.00'] : [])
  vi.setSystemTime(Date.now() + 60_000)
  await service.read(selected, 'en')
  expect(fetcher).toHaveBeenCalledTimes(34)
  vi.setSystemTime(Date.now() + 60_000)
  const retried = await service.read(selected, 'en')
  expect(fetcher).toHaveBeenCalledTimes(35)
  expect(retried?.notice).toBeUndefined()
  expect(retried?.error).toEqual(previous?.error)
  service.clear()
})

it('keeps the scoped OpenRouter permission warning when the credits refresh is locally limited', async () => {
  const service = createUsageService()
  const release = requestGate()
  const selected = { ...model, baseUrl: 'https://openrouter.ai/api' }
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/key')) return Response.json({ data: { limit: 5, limit_remaining: 5, usage: 0 } })
    if (url.endsWith('/credits')) return new Response(null, { status: 403 })
    await release.promise
    return balance('1')
  })
  await service.read(selected, 'en')
  const pending = Array.from({ length: 31 }, (_, i) => service.read({ ...model, providerId: 'p' + i }, 'en'))
  const result = await service.read(selected, 'en', true)
  release.resolve()
  await Promise.all(pending)
  expect(result?.lines.map(line => line.value)).toEqual(['USD 5'])
  expect(result?.notice).toContain('Organization')
  expect(result?.notice).toContain('Rate limited')
  expect(result?.configurationRequired).toBeFalsy()
  service.clear()
})

it('bounds simultaneous requests and releases cache slots after reads finish', async () => {
  const service = createUsageService()
  const release = requestGate()
  const fetcher = vi.fn(async () => { await release.promise; return balance('1') })
  fetcher.mockResolvedValueOnce(balance('7'))
  vi.stubGlobal('fetch', fetcher)
  await service.read(model, 'en')
  fetcher.mockClear()
  const providers = Array.from({ length: 33 }, (_, i) => ({ ...model, providerId: 'p' + i }))
  const pending = providers.slice(0, 32).map(provider => service.read(provider, 'en'))
  const cached = await service.read(model, 'en', true)
  expect(cached?.error).toContain('Rate limited')
  expect(cached?.lines[0].value).toBe('7')
  const limited = await service.read(providers[32], 'en')
  expect(limited?.error).toContain('Rate limited')
  expect(fetcher).toHaveBeenCalledTimes(32)
  release.resolve()
  await Promise.all(pending)
  expect((await service.read(providers[32], 'en'))?.lines[0]?.value).toBe('1')
  await service.read(providers[31], 'en')
  expect(fetcher).toHaveBeenCalledTimes(33)
  await service.read(providers[0], 'en')
  expect(fetcher).toHaveBeenCalledTimes(34)
  service.clear()
})

it('aborts discarded contexts and prevents late old-account results from being published', async () => {
  const service = createUsageService()
  let complete!: (value: Response) => void
  let signal!: AbortSignal
  const fetcher = vi.fn((_url, options) => { signal = options.signal; return new Promise<Response>(resolve => { complete = resolve }) })
  vi.stubGlobal('fetch', fetcher)
  const pending = service.read(model, 'en')
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce())
  service.reconcile([{ ...model, apiKey: 'replacement' }])
  expect(signal.aborted).toBe(true)
  complete(balance('123'))
  expect(await pending).toBeNull()
  service.clear()
})
it('does not query when disabled or unsupported and allows refresh after a missing-credential failure', async () => {
  const service = createUsageService(), fetcher = vi.fn(async () => balance('1'))
  vi.stubGlobal('fetch', fetcher)
  expect(await service.read({ ...model, usage: normalizeUsageSettings({ enabled: false }, model.baseUrl) }, 'en')).toBeNull()
  expect(await service.read({ ...model, baseUrl: 'https://unknown.test' }, 'en')).toBeNull()
  expect(fetcher).not.toHaveBeenCalled()
  expect((await service.read({ ...model, apiKey: '' }, 'en'))?.error).toBeTruthy()
  expect((await service.read(model, 'en', true))?.lines[0].value).toBe('1')
  service.clear()
})
it('keeps language and layout redraws independent of expired network caches', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const service = createUsageService(), fetcher = vi.fn(async () => balance('1'))
  vi.stubGlobal('fetch', fetcher)
  await service.read(model, 'en')
  vi.setSystemTime(Date.now() + 360_000)
  expect((await service.read(model, 'zh-CN', false, true))?.title).toContain('余额')
  expect(fetcher).toHaveBeenCalledOnce()
  service.clear()
})
