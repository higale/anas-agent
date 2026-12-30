import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { normalizeUsageSettings } from '@shared/usageMeter'
import { bailianApi, createBailianClient, maskedMatch, signBailianRequest, unwrapBailian } from './bailian'
import { parseBailian } from './bailianPresentation'
import { createUsageService } from './usageService'
const url = 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'
const settings = normalizeUsageSettings({ bailianAccessKeyId: 'fixture-id', bailianAccessKeySecret: 'fixture-secret' }, url)
const model = { id: 'model', providerId: 'provider', baseUrl: url, model: 'qwen4-max', apiKey: 'sk-sp-123456789-middle-987654321abcdef', usage: settings }
const user = { uid: 'ram-fixture', parentUid: 'parent-fixture', nickName: 'Fixture user' }
const responses = () => ({
  [bailianApi.identity]: { loginStatus: 'ALIYUN_LOGINED', aliyun: user },
  [bailianApi.planKey]: { key_id: 'fixture-id', mask_apikey: 'sk-sp-123456789-****987654321abcdef' },
  [bailianApi.usage]: { per1MonthPercentage: .0361150145, per1MonthResetTime: 1797868800000 },
  [bailianApi.subscription]: { status: 'VALID', specCode: 'lite', autoRenewFlag: false, endTime: 1797868800000 },
  [bailianApi.keys]: { total: 1, items: [{ id: 'ordinary-id', key: 'sk-ord***ending' }] },
  [bailianApi.key]: { id: 'ordinary-id', key: 'sk-ordinary-fixture-ending', workspace_id: 'workspace-fixture', blocked: false },
  [bailianApi.free]: { freeTierQuotas: [{ model: 'qwen4-max', quotaStatus: 'VALID', quotaTotal: 0, quotaInitTotal: 100 }] },
  overview: { success: true, data: { metrics: [{ metricCode: 'TOKEN', value: '0', groups: [] }] } }
})
const fetcher = vi.fn()
const balanceResponse = { Code: '200', Success: true, Data: { Currency: 'CNY', AvailableCashAmount: '692.06', AvailableAmount: '700.00', CreditAmount: '7.94' } }
let data: Record<string, any>
beforeEach(() => {
  data = responses()
  fetcher.mockReset().mockImplementation(async (requestUrl: string) => {
    if (requestUrl.includes('generateAccessToken')) return Response.json({ cliAccessToken: 'fixture-token' })
    if (requestUrl.includes('/modelstudio/model-usage/overview')) return Response.json(data.overview)
    const api = new URL(requestUrl).searchParams.get('api')!
    return Response.json({ successResponse: true, data: { DataV2: { ret: ['SUCCESS::ok'], data: { success: true, data: data[api] } } } })
  })
  vi.stubGlobal('fetch', fetcher)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })
function readFixture(selected: typeof model) {
  return createBailianClient(settings).read(selected, AbortSignal.timeout(5000), performance.now() + 5000)
}
it.each(['failure', 'clear', 'timeout'])('cancels every parallel request on %s and permits a subsequent refresh', async reason => {
  if (reason === 'timeout') vi.useFakeTimers()
  const signals: AbortSignal[] = []
  fetcher.mockImplementation(async (request: string, options: RequestInit) => {
    if (request.includes('generateAccessToken')) return Response.json({ cliAccessToken: 'fixture-token' })
    const api = new URL(request).searchParams.get('api')!
    if (api === bailianApi.usage && reason === 'failure') return Response.json({ success: false, message: 'NoPermission' })
    if (api === bailianApi.subscription || api === bailianApi.usage) {
      const signal = options.signal!
      signals.push(signal)
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    }
    return Response.json(data[api])
  })
  const service = createUsageService()
  const pending = service.read(model, 'en')
  await vi.waitFor(() => expect(signals.length).toBe(reason === 'failure' ? 1 : 2))
  if (reason === 'clear') service.clear()
  if (reason === 'timeout') await vi.advanceTimersByTimeAsync(30_000)
  const result = await pending
  expect(signals.every(signal => signal.aborted)).toBe(true)
  if (reason === 'clear') expect(result).toBeNull()
  else expect(result?.error).toContain(reason === 'failure' ? 'permissions' : 'timed out')
  fetcher.mockImplementation(async (request: string) => request.includes('generateAccessToken')
    ? Response.json({ cliAccessToken: 'fixture-token' }) : Response.json(data[new URL(request).searchParams.get('api')!]))
  expect((await service.read(model, 'en', true))?.lines[0].value).toBe('96.39%')
  service.clear()
})
it('uses the ACS3 empty-body signature with an independently calculated fixture', () => {
  const { init: request } = signBailianRequest('fixture-id', 'fixture-secret', { action: 'GenerateCLIAccessToken' }, new Date('2026-11-24T00:00:00Z'), 'fixture-nonce')
  expect((request.headers as Record<string, string>).Authorization).toContain('Signature=ee38b3265b116f684c08059bfdfdee44b1c8b2a73f9fc35e0bf4415bffe846b3')
  expect(request.body).toBe('')
  expect(JSON.stringify(request)).not.toContain('fixture-secret')
})
it('sorts real quota windows by duration and keeps exhausted windows and plan expiry', async () => {
  data[bailianApi.usage].per2DayPercentage = 1.2
  const result = await readFixture(model)
  const content = parseBailian(result, 'zh-CN', model)
  expect(content.lines.map(line => line.value)).toEqual(['0.00%', '96.39%'])
  expect(content.lines[1]).toMatchObject({ label: '月额度剩余', compactLabel: '月' })
  expect(content.lines[0]).toMatchObject({ label: '2 天 剩余', compactLabel: '2 天' })
  expect(parseBailian(result, 'en', model).lines[1].label).toBe('Monthly quota remaining')
  expect(content.notes).toEqual([expect.stringContaining('套餐到期')])
  expect(JSON.stringify(content)).not.toContain(model.apiKey)
  const calls = fetcher.mock.calls
  const gateway = calls.find(([request]) => request.includes('api.json'))!
  expect(gateway[1].headers.Authorization).toBe('Bearer fixture-token')
  const envelope = JSON.parse(new URLSearchParams(gateway[1].body).get('params')!)
  expect(envelope.Data.cornerstoneParam.switchUserType).toBe(3)
})
it('queries Qianwen AI through Bailian RAM and keeps provider readings and titles separate', async () => {
  const service = createUsageService()
  const plan = { ...model, providerId: 'qianwen', baseUrl: 'https://token-plan.maas.qianwenaiapi.com/apps/anthropic' }
  expect((await service.read(model, 'en'))?.title).toBe('Bailian · Token Plan')
  data[bailianApi.usage].per1MonthPercentage = .25
  const result = await service.read(plan, 'en')
  expect(result?.title).toBe('Qianwen AI · Token Plan')
  expect(result?.lines[0].value).toBe('75.00%')
  expect((await service.read(model, 'zh-CN'))?.lines[0].value).toBe('96.39%')
  expect((await service.read(plan, 'zh-CN', false, true))?.title).toBe('千问 AI · Token Plan')
  const payg = { ...plan, baseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1', apiKey: 'sk-ordinary-fixture-ending' }
  const ordinary = await service.read(payg, 'zh-CN')
  expect(ordinary?.title).toBe('千问 AI · 密钥用量')
  expect(ordinary?.lines.map(line => line.value)).toEqual(['0', '0'])
  expect(fetcher.mock.calls.some(([url]) => url.includes('qianwenaiapi.com'))).toBe(false)
  data[bailianApi.planKey].mask_apikey = 'sk-sp-987654321-****123456789abcdef'
  expect(await service.read(plan, 'en', true)).toMatchObject({ title: 'Qianwen AI', configurationRequired: true, lines: [] })
  service.clear()
})
it('never accepts a trivial mask or displays another account’s plan', async () => {
  expect(maskedMatch('sk-sp-***end', model.apiKey)).toBe(false)
  data[bailianApi.planKey].mask_apikey = 'sk-sp-987654321-****123456789abcdef'
  await expect(readFixture(model)).rejects.toThrow('bailian_mismatch')
  expect(fetcher.mock.calls.some(([request]) => request.includes(encodeURIComponent(bailianApi.usage)))).toBe(false)
})
it('checks errors at each envelope layer and separates the two permission stages', () => {
  expect(() => unwrapBailian({ successResponse: false, message: 'BailianGateway.Team.NotAuthorised' })).toThrow('bailian_member')
  expect(() => unwrapBailian({ data: { DataV2: { ret: ['FAIL::BailianGateway.AuthorityPolicies.NoPermission 智能体-操作'] } } })).toThrow('bailian_agent_permission')
  expect(() => unwrapBailian({ data: { success: false, private: 'do not expose' } })).toThrow('response')
})
it('refreshes an expired token once and coalesces concurrent token requests', async () => {
  let rejected = false
  fetcher.mockImplementation(async (request: string) => {
    if (request.includes('generateAccessToken')) return Response.json({ cliAccessToken: rejected ? 'new-token' : 'old-token' })
    if (!rejected) { rejected = true; return Response.json({ success: false, message: 'NotLogined' }) }
    return Response.json({ data: { result: true } })
  })
  const client = createBailianClient(settings), signal = AbortSignal.timeout(5000)
  await Promise.all([client.call('fixture-a', {}, signal), client.call('fixture-b', {}, signal)])
  expect(fetcher.mock.calls.filter(([request]) => request.includes('generateAccessToken'))).toHaveLength(2)
  fetcher.mockImplementation(async (request: string) => request.includes('generateAccessToken')
    ? Response.json({ cliAccessToken: 'bad' }) : Response.json({ success: false, message: 'NotLogined' }))
  await expect(createBailianClient(settings).call('fixture', {}, signal)).rejects.toThrow('bailian_expired')
})
const ordinary = { ...model, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKey: 'sk-ordinary-fixture-ending' }
const overviewRequests = () => fetcher.mock.calls.filter(([url]) => url.includes('/modelstudio/model-usage/overview'))
it('scopes the signed overview to the verified online key and the last 168 Beijing hours across New Year', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-31T16:42:00Z'))
  const result = await readFixture(ordinary)
  const content = parseBailian(result, 'zh-CN', ordinary)
  expect(content.lines.map(line => line.value)).toEqual(['0', '0'])
  expect(content.notes).toEqual([])
  expect(overviewRequests()).toHaveLength(1)
  const [[address, request]] = overviewRequests()
  expect(request.method).toBe('GET')
  expect(request.body).toBeUndefined()
  expect(request.headers['x-acs-action']).toBe('GetModelUsageOverview')
  expect(request.headers.Authorization).toMatch(/^ACS3-HMAC-SHA256 Credential=fixture-id,/)
  expect(address).not.toContain('+')
  const query = new URL(address).searchParams
  expect(query.get('granularity')).toBe('HOUR')
  expect(JSON.parse(query.get('timePeriod')!)).toEqual({ start: '2026-12-25 01', end: '2027-01-01 00' })
  expect(JSON.parse(query.get('groupBy')!)).toEqual([{ code: 'AMOUNT_TYPE' }])
  expect(JSON.parse(query.get('filter')!)).toEqual({ dimensions: [
    { code: 'API_KEY_ID', values: ['ordinary-id'], selectType: 'IN' },
    { code: 'WORKSPACE_ID', values: ['workspace-fixture'], selectType: 'IN' },
    { code: 'INFERENCE_TYPE', values: ['online'], selectType: 'IN' }
  ] })
  for (const sensitive of [ordinary.apiKey, 'fixture-secret', 'fixture-token']) expect(JSON.stringify([address, request])).not.toContain(sensitive)
  data[bailianApi.key].key = 'sk-ord***ending'
  await expect(readFixture(ordinary)).rejects.toThrow('bailian_mismatch')
  expect(overviewRequests()).toHaveLength(1)
})
it.each([{ id: [] }, { workspace_id: ' ' }, { id: Number.MAX_SAFE_INTEGER + 1 }])('never broadens the query for an invalid scope %j', async fields => {
  Object.assign(data[bailianApi.key], fields)
  await expect(readFixture(ordinary)).rejects.toThrow('response')
  expect(overviewRequests()).toHaveLength(0)
})
it('combines context tiers once, computes cache hits on input only and relocalizes cached key usage', async () => {
  data.overview.data.metrics = [
    { metricCode: 'MODEL_USAGE_CALL_COUNT', value: '22' },
    { metricCode: 'IMAGE_COUNT', value: '7' },
    { metricCode: 'TOKEN', value: '1250', groups: [
      { key: 'input_token_cache', value: '500' }, { key: 'input_token', value: '120' }, { key: 'output_token', value: '200' },
      { key: 'context_0-256k_input_token_cache', value: '300' }, { key: 'context_0-256k_input_token', value: 80 },
      { key: 'context_0-256k_output_token', value: 50 }
    ] },
    { metricCode: 'OTHER', value: '123.45' }
  ]
  const service = createUsageService()
  const key = { ...ordinary, baseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1' }
  const content = await service.read(key, 'zh-CN')
  expect(content?.lines.map(line => line.value)).toEqual(['0', '1,250'])
  expect(content?.lines[1].breakdown).toBeUndefined()
  const english = await service.read(key, 'en', false, true)
  expect(english?.lines[1].value).toBe('1,250')
  expect(overviewRequests()).toHaveLength(1)
  service.clear()
})
it('keeps unknown free quotas and missing statistics distinct from zero', async () => {
  data[bailianApi.free].freeTierQuotas[0] = { model: 'qwen4-max', quotaStatus: 'UNKNOWN' }
  data.overview.data.metrics = []
  const result = await readFixture(ordinary)
  expect(parseBailian(result, 'en', ordinary).lines).toEqual([])
})
it.each([
  { groups: [] }, { groups: [{ key: 'input_token_cache', value: 80 }] },
  { groups: [{ key: 'unknown', value: 20 }, { key: 'input_token_cache', value: 80 }] },
  { groups: [{ key: 'input_token_cache', value: 50 }, { key: 'input_token_cache', value: 50 }] }
])('keeps the token total without misleading subtotals for incomplete groups %j', async ({ groups }) => {
  data.overview.data.metrics = [{ metricCode: 'TOKEN', value: '100', groups }]
  const result = await readFixture(ordinary)
  expect(parseBailian(result, 'en', ordinary).lines.at(-1)?.value).toBe('100')
})
it.each([null, '', -1, '1.5', '9007199254740992'])('rejects malformed key counts %j', async value => {
  data.overview.data.metrics = [{ metricCode: 'TOKEN', value }]
  const service = createUsageService()
  const result = await service.read(ordinary, 'en')
  expect(result?.lines).toMatchObject([{ compactLabel: 'Free', value: '0' }])
  expect(result?.error).toContain('Online usage')
  service.clear()
})
it.each([200, 403])('explains RAM overview permission failures (HTTP %i) without disclosing the response or losing the balance', async status => {
  const original = fetcher.getMockImplementation()!
  fetcher.mockImplementation(async (...args) => {
    if (args[0] === 'https://business.aliyuncs.com/') return Response.json(balanceResponse)
    if (args[0].includes('/model-usage/overview')) return Response.json({ success: false, code: 'Forbidden', message: 'private payload' }, { status })
    return original(...args)
  })
  const service = createUsageService()
  const result = await service.read({ ...ordinary, usage: { ...settings, bailianShowBalance: true } }, 'zh-CN')
  expect(result).toMatchObject({ configurationRequired: true, lines: [{ value: '692.06' }, { compactLabel: '免费', value: '0' }] })
  expect(result?.error).toBeUndefined()
  expect(result?.notice).toBeUndefined()
  expect(result?.notes?.join(' ')).toContain('modelstudio:GetModelUsageOverview')
  expect(JSON.stringify(result)).not.toContain('private payload')
  service.clear()
})
it.each(['denied', 'http denied', 'malformed', 'invalid date', 'timeout'])('preserves online usage when free quota is %s', async reason => {
  const original = fetcher.getMockImplementation()!
  if (reason === 'timeout') vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort())
  data.overview.data.metrics = [{ metricCode: 'TOKEN', value: 123 }, { metricCode: 'OTHER' }]
  fetcher.mockImplementation(async (url, options) => {
    if (url.includes(bailianApi.free)) {
      options.signal.throwIfAborted()
      if (reason === 'http denied') return new Response(null, { status: 403 })
      if (reason === 'denied') return Response.json({ success: false, code: 'Forbidden', message: 'private response' })
      if (reason === 'malformed') return Response.json({ freeTierQuotas: null })
      if (reason === 'invalid date') data[bailianApi.free].freeTierQuotas[0].quotaValidityPeriod = 'bad'
    }
    return original(url, options)
  })
  const service = createUsageService()
  const result = await service.read(ordinary, 'zh-CN')
  expect(result?.lines.map(line => line.value)).toEqual(['123'])
  expect(result?.error).toContain('免费额度')
  if (reason.endsWith('denied')) expect(result?.configurationRequired).toBe(true)
  if (reason === 'timeout') expect(result?.error).toContain('超时')
  expect(JSON.stringify(result)).not.toContain('private response')
  expect(fetcher.mock.calls.filter(([url]) => url.includes(bailianApi.identity))).toHaveLength(2)
  const english = await service.read(ordinary, 'en', false, true)
  expect(english?.error).toContain('Free quota')
  expect(overviewRequests()).toHaveLength(1)
  service.clear()
})
it('keeps free quota if the overview times out or sends a malformed result', async () => {
  const original = fetcher.getMockImplementation()!
  const service = createUsageService()
  const controller = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal)
  fetcher.mockImplementation(async (url, options) => {
    if (url.includes('/model-usage/overview')) {
      await new Promise(resolve => setTimeout(resolve, 5))
      controller.abort()
      options.signal.throwIfAborted()
    }
    return original(url, options)
  })
  const result = await service.read(ordinary, 'en')
  expect(result?.error).toContain('timed out')
  expect(result?.lines).toMatchObject([{ compactLabel: 'Free', value: '0' }])
  expect(result?.notes).toEqual([])
  service.clear()
})
it.each([
  { balance: true, keyDelay: 11_000, stalled: 'overview' },
  { balance: false, keyDelay: 16_000, stalled: 'free' },
  { balance: true, keyDelay: 24_000, stalled: 'free' }
])('rechecks identity and retains the successful reading after a slow key lookup %j', async ({ balance, keyDelay, stalled }) => {
  vi.useFakeTimers()
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), ms)
    return controller.signal
  })
  const original = fetcher.getMockImplementation()!
  let checks = 0
  fetcher.mockImplementation(async (url, options) => {
    if (url === 'https://business.aliyuncs.com/') return Response.json(balanceResponse)
    const api = new URL(url).searchParams.get('api')
    if (api === bailianApi.key) await new Promise(resolve => setTimeout(resolve, keyDelay))
    if (api === bailianApi.identity && ++checks === 2) await new Promise(resolve => setTimeout(resolve, 200))
    if (stalled === 'free' ? api === bailianApi.free : url.includes('/model-usage/overview')) {
      const signal: AbortSignal = options.signal
      signal.throwIfAborted()
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    }
    return original(url, options)
  })
  const service = createUsageService()
  const pending = service.read({ ...ordinary, usage: { ...settings, bailianShowBalance: balance } }, 'en')
  await vi.advanceTimersByTimeAsync(30_000)
  const result = await pending
  expect(checks).toBe(2)
  expect(result?.lines.map(line => line.compactLabel)).toEqual([
    ...(balance ? ['CNY'] : []), stalled === 'free' ? '' : 'Free'
  ])
  const reason = balance ? result?.notes?.join(' ') : result?.error
  if (balance) expect(result?.error).toBeUndefined()
  expect(reason).toContain(stalled === 'free' ? 'Free quota' : 'Online usage')
  expect(reason).toContain('timed out')
  service.clear()
})
it('discards partial results when the query account changes and never reuses a failed reading', async () => {
  const service = createUsageService()
  const key = { ...ordinary, baseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1' }
  expect((await service.read(key, 'en'))?.lines).toHaveLength(2)
  data.overview = { success: false, code: 'Forbidden' }
  const partial = await service.read(key, 'en', true)
  expect(partial?.lines).toMatchObject([{ compactLabel: 'Free' }])
  expect(partial?.configurationRequired).toBe(true)
  const original = fetcher.getMockImplementation()!
  let checks = 0
  fetcher.mockImplementation(async (url, options) => {
    if (url.includes(bailianApi.identity) && ++checks === 2) return Response.json({ loginStatus: 'ALIYUN_LOGINED', aliyun: { uid: 'different' } })
    return original(url, options)
  })
  const changed = await service.read(key, 'en', true)
  expect(changed?.lines).toEqual([])
  expect(changed?.error).toContain('does not match')
  service.clear()
})
it('clears previous Bailian readings on a failed refresh and bounds cache lifetime', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const service = createUsageService()
  expect((await service.read(model, 'en'))?.lines[0].value).toBe('96.39%')
  fetcher.mockRejectedValue(new Error('private upstream payload'))
  const failed = await service.read(model, 'en', true)
  expect(failed?.lines).toEqual([])
  expect(JSON.stringify(failed)).not.toContain('private upstream')
  service.clear()
})

it.each([url, 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1'])('keeps a missing plan quota distinct from a successful balance at %s', async baseUrl => {
  const original = fetcher.getMockImplementation()!
  let balanceDenied = false
  fetcher.mockImplementation(async (...args) => args[0] === 'https://business.aliyuncs.com/'
    ? Response.json(balanceDenied ? { Success: false, Code: 'NoPermission' } : balanceResponse) : original(...args))
  const service = createUsageService()
  const selected = { ...model, baseUrl, usage: { ...settings, bailianShowBalance: true } }
  data[bailianApi.usage] = {}
  const result = await service.read(selected, 'zh-CN')
  expect(result?.lines.map(line => line.value)).toEqual(['692.06'])
  expect(result?.notes).toContain('套餐未返回额度数据。')
  expect((await service.read(selected, 'en', false, true))?.notes).toContain('No quota data returned for this plan.')
  const noBalance = await service.read({ ...model, baseUrl }, 'zh-CN')
  expect(noBalance?.emptyLabel).toBe('套餐未返回额度数据。')
  expect(noBalance?.notes).not.toContain('套餐未返回额度数据。')
  balanceDenied = true
  const denied = await service.read(selected, 'zh-CN', true)
  expect(denied?.error).toContain('AliyunBSSReadOnlyAccess')
  expect(denied?.notes).toContain('套餐未返回额度数据。')
  balanceDenied = false
  data[bailianApi.usage] = { per1MonthPercentage: 1 }
  const exhausted = await service.read(selected, 'zh-CN', true)
  expect(exhausted?.notes).not.toContain('套餐未返回额度数据。')
  expect(exhausted?.lines[1].progress).toBe(0)
})

it('queries balance only when enabled and invalidates cached balances immediately when disabled', async () => {
  const original = fetcher.getMockImplementation()!
  fetcher.mockImplementation(async (...args) => args[0] === 'https://business.aliyuncs.com/' ? Response.json(balanceResponse) : original(...args))
  const service = createUsageService()
  await service.read(model, 'zh-CN')
  expect(fetcher.mock.calls.some(([url]) => url === 'https://business.aliyuncs.com/')).toBe(false)
  const enabled = { ...model, usage: { ...settings, bailianShowBalance: true } }
  service.reconcile([enabled])
  const result = await service.read(enabled, 'zh-CN')
  expect(result?.lines).toMatchObject([{ label: '阿里云账户余额 (CNY)', compactLabel: 'CNY', value: '692.06' }, { value: '96.39%' }])
  expect(result?.lines[0].breakdown).toBeUndefined()
  expect(fetcher.mock.calls.filter(([url]) => url === 'https://business.aliyuncs.com/')).toHaveLength(1)
  const count = fetcher.mock.calls.length
  expect((await service.read(enabled, 'en', false, true))?.lines[0].label).toBe('Alibaba Cloud account balance (CNY)')
  expect(fetcher).toHaveBeenCalledTimes(count)
  service.reconcile([model])
  expect((await service.read(model, 'zh-CN', false, true))?.lines).toEqual([])
  expect((await service.read(model, 'zh-CN'))?.lines).toHaveLength(1)
  expect(fetcher.mock.calls.filter(([url]) => url === 'https://business.aliyuncs.com/')).toHaveLength(1)
  service.clear()
})

it.each(['balance denied', 'usage denied', 'bad usage', 'bad balance'])('keeps the independent successful result when %s', async failure => {
  const original = fetcher.getMockImplementation()!
  if (failure === 'bad usage') data[bailianApi.usage].per1MonthPercentage = 'invalid'
  fetcher.mockImplementation(async (...args) => {
    if (args[0] === 'https://business.aliyuncs.com/') {
      if (failure === 'balance denied') return Response.json({ Code: 'NoPermission', Success: false, Message: 'private response' })
      if (failure === 'bad balance') return Response.json({ ...balanceResponse, Data: { ...balanceResponse.Data, AvailableCashAmount: null } })
      return Response.json(balanceResponse)
    }
    if (failure === 'usage denied') return new Response('private response', { status: 403 })
    return original(...args)
  })
  const service = createUsageService(), enabled = { ...model, usage: { ...settings, bailianShowBalance: true } }
  const result = await service.read(enabled, 'zh-CN')
  expect(result?.lines).toHaveLength(1)
  expect(result?.lines[0].value).toBe(failure.includes('balance') ? '96.39%' : '692.06')
  expect(result?.error).toBeTruthy()
  expect(JSON.stringify(result)).not.toContain('private response')
  if (failure === 'balance denied') expect(result?.error).toContain('AliyunBSSReadOnlyAccess')
  service.clear()
})

it('cancels a pending balance query when settings change and discards its late response', async () => {
  const original = fetcher.getMockImplementation()!
  let signal!: AbortSignal, complete!: (response: Response) => void
  fetcher.mockImplementation(async (...args) => {
    if (args[0] !== 'https://business.aliyuncs.com/') return original(...args)
    signal = args[1].signal
    return new Promise<Response>(resolve => { complete = resolve })
  })
  const service = createUsageService(), enabled = { ...model, usage: { ...settings, bailianShowBalance: true } }
  const pending = service.read(enabled, 'en')
  await vi.waitFor(() => expect(signal).toBeDefined())
  service.reconcile([model])
  expect(signal.aborted).toBe(true)
  complete(Response.json(balanceResponse))
  expect(await pending).toBeNull()
  service.clear()
})
