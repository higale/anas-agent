import { afterEach, expect, it, vi } from 'vitest'
import { OpenAiChatCompletions } from './openAiChatCompletions'
import { OpenAiResponses } from './openAiResponses'

afterEach(() => vi.unstubAllEnvs())

it.each(['chat', 'responses'])('ignores malformed environment headers before initializing %s', async protocol => {
  const unrelated = 'Invalid Header: unrelated\nX-Label: 中文'
  vi.stubEnv('OPENAI_CUSTOM_HEADERS', unrelated)
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({}))
  const options = { baseURL: 'https://fixture.invalid/v1', apiKey: 'selected', fetch, defaultHeaders: { 'X-Configured': 'expected' } }
  if (protocol === 'chat') await new OpenAiChatCompletions(options).complete({ model: 'fixture', messages: [] })
  else await new OpenAiResponses(options).complete({ model: 'fixture', input: [] })
  expect(fetch).toHaveBeenCalledOnce()
  const headers = new Headers(fetch.mock.calls[0][1]?.headers)
  expect(headers.get('authorization')).toBe('Bearer selected')
  expect(headers.get('x-configured')).toBe('expected')
  expect(process.env.OPENAI_CUSTOM_HEADERS).toBe(unrelated)
})

it.each(['chat', 'responses'])('isolates %s credentials and account headers by destination', async protocol => {
  vi.stubEnv('OPENAI_API_KEY', 'ambient-key')
  vi.stubEnv('OPENAI_ADMIN_KEY', 'ambient-admin')
  vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'Authorization: Bearer unrelated\nX-Ambient: unrelated')
  vi.stubEnv('OPENAI_ORG_ID', 'ambient-org')
  vi.stubEnv('OPENAI_PROJECT_ID', 'ambient-project')
  for (const [baseURL, official] of [
    ['https://api.minimax.cn/v1', false],
    ['https://api.openai.com.example/v1', false],
    ['http://127.0.0.1:8123/v1', false],
    ['https://API.OPENAI.COM:443/v1', true]
  ] as const) {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({}))
    const options = { baseURL, apiKey: 'selected', fetch, defaultHeaders: { 'X-Configured': 'expected' } }
    if (protocol === 'chat') await new OpenAiChatCompletions(options).complete({ model: 'fixture', messages: [] })
    else await new OpenAiResponses(options).complete({ model: 'fixture', input: [] })
    const headers = new Headers(fetch.mock.calls[0][1]?.headers)
    expect(headers.get('authorization')).toBe('Bearer selected')
    expect(headers.get('openai-organization')).toBe(official ? 'ambient-org' : null)
    expect(headers.get('openai-project')).toBe(official ? 'ambient-project' : null)
    expect(headers.has('x-ambient')).toBe(false)
    expect(headers.get('x-configured')).toBe('expected')
  }
})
