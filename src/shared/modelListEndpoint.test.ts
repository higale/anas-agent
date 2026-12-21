import { describe, expect, it } from 'vitest'
import { resolveModelListEndpoint } from './modelListEndpoint'

function resolveUrl(baseUrl: string, modelListUrl: string) {
  return resolveModelListEndpoint({ protocol: 'openai_chat_completions', baseUrl, modelListUrl }).url
}

describe('model list endpoint', () => {
  it.each([
    ['openai_responses', 'https://open.bigmodel.cn/api/v1/', 'https://open.bigmodel.cn/api/paas/v4/models'],
    ['openai_chat_completions', 'https://tokenhub.tencentmaas.com/plan/v3', 'https://tokenhub.tencentmaas.com/v1/models'],
    ['anthropic_messages', 'https://maas.qianwenaiapi.com/apps/anthropic', 'https://maas.qianwenaiapi.com/compatible-mode/v1/models'],
    ['anthropic_messages', 'https://CN-BEIJING.maas.qianwenaiapi.com:443/apps/anthropic/', 'https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1/models'],
    ['openai_responses', 'https://ai-gateway.vercel.sh/v1', 'https://ai-gateway.vercel.sh/v1/models?type=language']
  ] as const)('resolves the %s template for %s only when no override is set', (protocol, baseUrl, url) => {
    const endpoint = (modelListUrl: string) => resolveModelListEndpoint({ protocol, baseUrl, modelListUrl })
    expect(endpoint('  ')).toMatchObject({ source: 'template', url })
    expect(endpoint(url)).toEqual({ source: 'custom', url })
    expect(endpoint('{origin}/my-catalog')).toEqual({ source: 'custom', url: new URL(baseUrl).origin + '/my-catalog' })
    expect(() => endpoint('/invalid')).toThrow('valid absolute URL')
  })

  it('uses the general rule when the template has no special path or the protocol or base URL differs', () => {
    const settings = { protocol: 'openai_chat_completions', baseUrl: 'https://open.bigmodel.cn/api/v1', modelListUrl: '' } as const
    expect(resolveModelListEndpoint(settings)).toEqual({ source: 'default', url: 'https://open.bigmodel.cn/api/v1/models' })
    for (const baseUrl of ['https://api.openai.com/v1', 'https://api.x.ai/v2', 'https://api.x.ai.example/v1', 'https://api.x.ai:8443/v1']) {
      expect(resolveModelListEndpoint({ ...settings, baseUrl })).toEqual({ source: 'default', url: baseUrl + '/models' })
    }
  })

  it.each([
    ['https://example.com', 'https://example.com/v1/models'],
    ['https://example.com/v1/', 'https://example.com/v1/models'],
    ['https://example.com/anthropic', 'https://example.com/v1/models'],
    ['https://example.com/compatible', 'https://example.com/v1/models'],
    ['http://anthropic', 'http://anthropic/v1/models'],
    ['http://compatible', 'http://compatible/v1/models'],
    ['https://example.com/v1/?tenant=abc#section', 'https://example.com/v1/models?tenant=abc'],
    ['http://[::1]:8080/api?path=/anthropic', 'http://[::1]:8080/api/models?path=/anthropic']
  ])('infers %s as %s', (baseUrl, endpoint) => {
    expect(resolveUrl(baseUrl, '')).toBe(endpoint)
  })

  it.each([
    ['openai_responses', '/api/models'],
    ['openai_chat_completions', '/api/models'],
    ['anthropic_messages', '/api/v1/models']
  ] as const)('infers the list path under an unversioned gateway for %s', (protocol, path) => {
    expect(resolveModelListEndpoint({ protocol, baseUrl: 'https://example.com/api/', modelListUrl: '' }))
      .toEqual({ source: 'default', url: 'https://example.com' + path })
  })

  it.each([
    ['https://api.kimi.com/coding', 'https://api.kimi.com/coding/v1/models'],
    ['https://api.kimi.ai/coding', 'https://api.kimi.ai/coding/v1/models'],
    ['https://openrouter.ai/api', 'https://openrouter.ai/api/v1/models'],
    ['https://example.com/api/v1/', 'https://example.com/api/v1/models'],
    ['https://example.com/v2/gateway', 'https://example.com/v2/gateway/models'],
    ['https://example.com/api/v1beta', 'https://example.com/api/v1beta/models'],
    ['https://example.com/api?tenant=1#test', 'https://example.com/api/v1/models?tenant=1'],
    ['https://example.com/gw/compatible/', 'https://example.com/gw/v1/models'],
    ['http://localhost:10100/inference/anthropic?x=1', 'http://localhost:10100/inference/v1/models?x=1']
  ])('uses the general Anthropic rule for %s', (baseUrl, url) => {
    expect(resolveModelListEndpoint({ protocol: 'anthropic_messages', baseUrl, modelListUrl: '' }))
      .toEqual({ source: 'default', url })
  })

  it('matches equivalent template hosts and ports but respects path case and query parameters', () => {
    expect(resolveUrl('https://API.X.AI:443/v1///', '')).toBe('https://api.x.ai/v1/language-models')
    expect(resolveUrl('https://api.x.ai/V1', '')).toBe('https://api.x.ai/V1/models')
    expect(resolveUrl('https://api.x.ai/v1?tenant=1', '')).toBe('https://api.x.ai/v1/models?tenant=1')
  })

  it('keeps explicit URLs independent of automatic resolution and rejects invalid bases in automatic mode', () => {
    expect(resolveUrl('', '')).toBe('')
    expect(resolveUrl('invalid', 'https://catalog.example.com/list')).toBe('https://catalog.example.com/list')
    expect(() => resolveUrl('invalid', '')).toThrow('valid absolute URL')
    expect(() => resolveUrl('file:///tmp', '')).toThrow('HTTP or HTTPS')
    expect(() => resolveUrl('https://example.com/{broken', '')).toThrow('malformed placeholder')
  })

  it('prefers an explicit model list URL', () => {
    expect(resolveUrl(
      'https://example.com/v1',
      ' https://models.example.com/catalog '
    )).toBe('https://models.example.com/catalog')
  })

  it('falls back to inference when the explicit URL is empty', () => {
    expect(resolveUrl('https://example.com/v1', '   '))
      .toBe('https://example.com/v1/models')
  })

  it('resolves origin and Base URL expressions dynamically', () => {
    expect(resolveUrl(
      'http://localhost:22434/custom/path',
      '{origin}/v1/models'
    )).toBe('http://localhost:22434/v1/models')
    expect(resolveUrl(
      'https://proxy.example.com/openai/v1/',
      '{base_url}/models'
    )).toBe('https://proxy.example.com/openai/v1/models')
  })

  it('rejects invalid origins and unsupported placeholders', () => {
    expect(() => resolveUrl('not a URL', '{origin}/v1/models'))
      .toThrow('Base URL must be valid')
    expect(() => resolveUrl('https://example.com/v1', '{host}/models'))
      .toThrow('{host}')
  })

  it('rejects malformed, relative, and non-HTTP endpoints', () => {
    expect(() => resolveUrl('https://example.com/v1', 'https://example.com/{broken'))
      .toThrow('malformed placeholder')
    expect(() => resolveUrl('https://example.com/v1', 'models'))
      .toThrow('valid absolute URL')
    expect(() => resolveUrl('https://example.com/v1', 'file:///tmp/models.json'))
      .toThrow('HTTP or HTTPS')
  })
})
