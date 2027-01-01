import { expect, it } from 'vitest'
import { changeUsageEndpoint, normalizeUsageSettings, usageEndpoint } from './usageMeter'
import templates from '../../data/config/model-templates.json'
import { modelTemplates } from './modelTemplates'

const supported = 'https://api.deepseek.com/v1'
it.each([
  { provider: 'vercel', count: 3, kind: 'credits', url: 'https://ai-gateway.vercel.sh/v1/credits' },
  { provider: 'synthetic', count: 2, kind: 'plan', url: 'https://api.synthetic.new/v2/quotas' }
])('matches $provider across its protocols and keeps manual usage settings', ({ provider, count, kind, url }) => {
  const presets = modelTemplates.filter(t => t.templateId.startsWith('united-states/' + provider + '/'))
  expect(presets).toHaveLength(count)
  const first = presets[0].baseUrl
  const off = normalizeUsageSettings({ enabled: false }, first)
  for (const { baseUrl, usage } of presets) {
    expect(usageEndpoint(baseUrl + '/')).toEqual({ provider, kind, url })
    expect(usage?.enabled).toBe(true)
    expect(changeUsageEndpoint(off, first, baseUrl).enabled).toBe(false)
  }
  const { host, pathname } = new URL(first)
  for (const prefix of ['http://' + host, 'https://' + host + '.example', 'https://' + host + ':8443', 'https://test@' + host]) {
    expect(usageEndpoint(prefix + pathname)).toBeUndefined()
  }
  expect(usageEndpoint(first + '/models')).toBeUndefined()
})

it('keeps Kimi Code membership queries on the selected regional API and separate from Moonshot balances', () => {
  const presets = modelTemplates.filter(template => template.templateId.startsWith('china/kimi/kimi-code'))
  expect(presets).toHaveLength(6)
  for (const { templateId, baseUrl } of presets) {
    const host = templateId.includes('-global/') ? 'api.kimi.ai' : 'api.kimi.com'
    expect(usageEndpoint(`${baseUrl}/`)).toEqual({ provider: 'kimi', kind: 'plan', url: `https://${host}/coding/v1/usages` })
    expect(normalizeUsageSettings(undefined, baseUrl).enabled).toBe(true)
  }
  const base = 'https://api.kimi.com/coding'
  const off = normalizeUsageSettings({ enabled: false }, base)
  expect(changeUsageEndpoint(off, base, base + '/v1').enabled).toBe(false)
  expect(changeUsageEndpoint(off, base, 'https://api.moonshot.cn/v1').enabled).toBe(true)
  for (const url of ['http://api.kimi.com/coding', 'https://api.kimi.ai:8443/coding', 'https://api.kimi.com/v1',
    'https://api.kimi.com.example/coding', 'https://api.moonshot.cn/coding/v1', base + '/v2', base + '/v1/models']) {
    expect(usageEndpoint(url)).toBeUndefined()
  }
})

it('matches all StepFun templates and keeps account and Step Plan settings distinct', () => {
  const presets = modelTemplates.filter(template => template.templateId.startsWith('china/stepfun/'))
  expect(presets).toHaveLength(6)
  for (const { templateId, baseUrl } of presets) {
    const plan = templateId.includes('/step-plan/')
    expect(usageEndpoint(`${baseUrl}/`)).toEqual({
      provider: 'stepfun', kind: plan ? 'plan' : 'balance',
      url: plan ? 'https://api.stepfun.com/step_plan/v1/usage' : 'https://api.stepfun.com/v1/accounts'
    })
    expect(normalizeUsageSettings(undefined, baseUrl).enabled).toBe(true)
  }
  const base = 'https://api.stepfun.com'
  const off = normalizeUsageSettings({ enabled: false }, base)
  expect(changeUsageEndpoint(off, base, base + '/v1').enabled).toBe(false)
  expect(changeUsageEndpoint(off, base, base + '/step_plan').enabled).toBe(true)
  for (const url of [base + '/unknown', base + '/step_plan/v2', base + '.example/v1', 'https://proxy.example/step_plan/v1']) {
    expect(usageEndpoint(url)).toBeUndefined()
  }
})
it('uses Bailian RAM settings for the Beijing Qianwen AI gateways only', () => {
  const presets = modelTemplates.filter(template => template.templateId.startsWith('china/alibaba-cloud/qianwen/'))
  expect(presets).toHaveLength(6)
  for (const { baseUrl, templateId, usage } of presets) {
    const plan = templateId.includes('/token-plan/')
    const other = plan ? 'https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic' : 'https://dashscope.aliyuncs.com/compatible-mode/v1'
    expect(usageEndpoint(baseUrl + '/')).toEqual({ provider: 'bailian', kind: plan ? 'plan' : 'usage', region: 'cn-beijing' })
    expect(usage?.enabled).toBe(true)
    const off = normalizeUsageSettings({ enabled: false, bailianAccessKeyId: 'saved', bailianShowBalance: true }, other)
    expect(changeUsageEndpoint(off, other, baseUrl)).toEqual(off)
  }
  expect(usageEndpoint('https://cn-beijing.maas.qianwenaiapi.com/apps/anthropic')).toEqual(usageEndpoint('https://dashscope.aliyuncs.com/apps/anthropic'))
  for (const address of [
    'https://us-east-1.maas.qianwenaiapi.com/compatible-mode/v1', 'https://maas.qianwenaiapi.com.example/apps/anthropic',
    'https://maas.qianwenaiapi.com/compatible-mode/v1/models', 'https://proxy.qianwenaiapi.com/compatible-mode/v1',
    'https://token-plan.maas.qianwenaiapi.com:8443/apps/anthropic', 'http://maas.qianwenaiapi.com/apps/anthropic'
  ]) expect(usageEndpoint(address), address).toBeUndefined()
})

it('only enables Volcengine account queries on the official Beijing Ark template routes', () => {
  const presets = modelTemplates.filter(t => t.templateId.startsWith('china/volcengine/'))
  expect(presets).toHaveLength(9)
  const origin = 'https://ark.cn-beijing.volces.com'
  for (const { baseUrl, templateId, usage } of presets) {
    const kind = templateId.includes('/payg-api/') ? 'usage' : templateId.includes('/agent-plan/') ? 'plan' : 'coding'
    expect(usageEndpoint(baseUrl + '/')).toEqual({ provider: 'volcengine', kind })
    expect(usage?.enabled).toBe(true)
  }
  const base = origin + '/api/v3'
  const off = normalizeUsageSettings({ enabled: false, volcengineAccessKeyId: 'fixture' }, base)
  expect(off.volcengineShowBalance).toBe(true)
  expect(changeUsageEndpoint(off, base, origin + '/api/compatible')).toEqual(off)
  expect(changeUsageEndpoint(off, base, origin + '/api/plan')).toMatchObject({ enabled: true, volcengineAccessKeyId: 'fixture' })
  for (const url of [base.replace('https:', 'http:'), origin + ':8443/api/v3', origin + '.example/api/v3',
    base.replace('cn-beijing', 'cn-shanghai'), base + '/models', origin + '/api', origin + '/api/plan/v4']) {
    expect(usageEndpoint(url)).toBeUndefined()
  }
  for (const value of [{ volcengineAccessKeyId: 1 }, { volcengineSecretAccessKey: 'x'.repeat(257) }, { volcengineShowBalance: null }]) {
    expect(() => normalizeUsageSettings(value, base)).toThrow()
  }
})

it('supports every bundled Bailian protocol and plan template', () => {
  const urls: string[] = []
  function visit(value: unknown): void {
    if (!value || typeof value !== 'object') return
    if ('base_url' in value && typeof value.base_url === 'string' && /aliyuncs\.com/.test(value.base_url)) urls.push(value.base_url)
    for (const child of Object.values(value)) visit(child)
  }
  visit(templates)
  expect(urls).toHaveLength(6)
  for (const url of urls) {
    expect(usageEndpoint(url)?.provider).toBe('bailian')
    expect(normalizeUsageSettings(undefined, url).enabled).toBe(true)
  }
})
it('defaults supported endpoints on and unsupported endpoints off without dropping credentials', () => {
  expect(normalizeUsageSettings(undefined, supported).enabled).toBe(true)
  expect(normalizeUsageSettings(undefined, supported).bailianShowBalance).toBe(false)
  expect(normalizeUsageSettings(undefined, supported).tencentShowBalance).toBe(true)
  expect(normalizeUsageSettings({ tencentShowBalance: false }, supported).tencentShowBalance).toBe(false)
  expect(normalizeUsageSettings({ bailianShowBalance: false }, supported).bailianShowBalance).toBe(false)
  expect(normalizeUsageSettings(undefined, 'invalid').enabled).toBe(false)
  expect(normalizeUsageSettings({ enabled: true, tencentSecretId: 'saved' }, 'https://unsupported.test/v1')).toMatchObject({ enabled: false, tencentSecretId: 'saved' })
  expect(normalizeUsageSettings({ enabled: false }, supported).enabled).toBe(false)
})
it('resets the switch when support changes and preserves a manual choice within the same type', () => {
  const off = normalizeUsageSettings({ enabled: false }, supported)
  expect(changeUsageEndpoint(off, supported, 'https://api.deepseek.com').enabled).toBe(false)
  const unsupported = changeUsageEndpoint({ ...off, enabled: true }, supported, 'https://custom.test')
  expect(unsupported.enabled).toBe(false)
  expect(changeUsageEndpoint(unsupported, 'https://custom.test', supported).enabled).toBe(true)
  expect(changeUsageEndpoint(off, supported, 'https://api.minimax.cn/anthropic').enabled).toBe(true)
})
it('distinguishes provider paths and regions without guessing proxy URLs', () => {
  expect(usageEndpoint('https://open.bigmodel.cn/api/paas/v4')?.kind).toBe('balance')
  expect(usageEndpoint('https://open.bigmodel.cn/api/coding/paas/v4')?.kind).toBe('plan')
  expect(usageEndpoint('https://api.z.ai/api/paas/v4')).toBeUndefined()
  expect(usageEndpoint('https://tokenhub-intl.tencentmaas.com/plan/v3')).toMatchObject({ region: 'ap-singapore', kind: 'plan' })
  for (const url of ['https://api.deepseek.com.evil.test/v1', 'https://proxy.test/deepseek/v1', 'file:///v1', 'https://api.deepseek.com/unknown']) expect(usageEndpoint(url)).toBeUndefined()
})
it.each([['sub2api', '/usage'], ['newapi', '/dashboard/billing']] as const)('limits manual %s queries to one HTTP deployment and preserves automatic routes', (manualQuery, suffix) => {
  for (const [base, expected] of [
    ['https://gateway.test', 'https://gateway.test/v1'],
    ['https://gateway.test/v1///', 'https://gateway.test/v1'],
    ['http://localhost:8080/prefix/v1/?x=1#abc', 'http://localhost:8080/prefix/v1'],
    ['https://example.test/foo%20bar/deploy/', 'https://example.test/foo%20bar/deploy/v1'],
    ['https://apihub.agnes-ai.cn/custom', 'https://apihub.agnes-ai.cn/custom/v1']
  ]) {
    expect(usageEndpoint(base)).toBeUndefined()
    expect(normalizeUsageSettings({ enabled: true }, base)).toMatchObject({ manualQuery: 'none', enabled: false })
    expect(usageEndpoint(base, 'balance', manualQuery)).toMatchObject({ provider: manualQuery, url: expected + suffix })
  }
  for (const url of ['', 'invalid', 'file:///tmp', 'ftp://example.test', 'https://user:pass@example.test']) {
    expect(usageEndpoint(url, 'balance', manualQuery)).toBeUndefined()
  }
  expect(usageEndpoint(supported, 'balance', manualQuery)).toEqual(usageEndpoint(supported))
  const base = 'https://gateway.test/proxy'
  const on = normalizeUsageSettings({ manualQuery }, base)
  expect(on.enabled).toBe(true)
  expect(changeUsageEndpoint(on, base, base + '/v1/')).toEqual(on)
  const off = { ...on, enabled: false }
  expect(changeUsageEndpoint(off, base, base + '/v1')).toEqual(off)
  for (const target of [base + '/other', 'http://gateway.test/proxy', 'https://gateway.test:8443/proxy', 'https://other.test/proxy', '']) {
    expect(changeUsageEndpoint(on, base, target)).toMatchObject({ manualQuery: 'none', enabled: false })
  }
  expect(changeUsageEndpoint(off, base, supported)).toMatchObject({ manualQuery: 'none', enabled: true })
})
it('rejects invalid settings while preserving false, empty fields and display preferences', () => {
  for (const manualQuery of [false, 'other', null, '']) expect(() => normalizeUsageSettings({ manualQuery }, supported)).toThrow()
  expect(normalizeUsageSettings({ enabled: false, bailianAccessKeySecret: '' }, supported)).toMatchObject({ enabled: false, bailianAccessKeySecret: '' })
  for (const value of [null, [], { enabled: 0 }, { tencentSecretKey: 123 }, { glmQuery: 'auto' }, { glmQuery: null }, { bailianShowBalance: 'true' }, { tencentShowBalance: 0 }]) expect(() => normalizeUsageSettings(value, supported)).toThrow()
})
