import { createHash, createHmac } from 'node:crypto'
import { z } from 'zod'
import { volcengineApiUrl, type VolcengineAction, type VolcengineCredentials } from '@shared/volcengine'
import { readJsonBody } from './usage/http'

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

// Sign the exact path, headers and bytes sent to the fixed OpenAPI host.
export async function requestVolcengine(action: VolcengineAction, body: string, settings: VolcengineCredentials, signal: AbortSignal) {
  const id = settings.volcengineAccessKeyId.trim(), secret = settings.volcengineSecretAccessKey.trim()
  if (!id || !secret) throw new Error('volcengine_config')
  const billing = action === 'QueryBalanceAcct'
  const service = billing ? 'billing' : 'ark', method = billing ? 'GET' : 'POST'
  const url = volcengineApiUrl(action)
  const { host, search } = new URL(url)
  const date = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '')
  const scope = [date.slice(0, 8), 'cn-beijing', service, 'request']
  const headers = { 'content-type': 'application/json', host, 'x-content-sha256': sha256(body), 'x-date': date }
  const names = Object.keys(headers).join(';')
  const canonicalHeaders = Object.entries(headers).map(([name, value]) => name + ':' + value + '\n').join('')
  const canonical = [method, '/', search.slice(1), canonicalHeaders, names, headers['x-content-sha256']].join('\n')
  const toSign = ['HMAC-SHA256', date, scope.join('/'), sha256(canonical)].join('\n')
  let key: Uint8Array = Buffer.from(secret)
  for (const part of scope) key = createHmac('sha256', key).update(part).digest()
  const signature = createHmac('sha256', key).update(toSign).digest('hex')
  const Authorization = 'HMAC-SHA256 Credential=' + id + '/' + scope.join('/') + ', SignedHeaders=' + names + ', Signature=' + signature
  const response = await fetch(url, {
    method, headers: { ...headers, Authorization }, body: billing ? undefined : body, signal, redirect: 'error'
  })
  if (!response.ok && response.status !== 400 && response.status !== 404) {
    await response.body?.cancel()
    if (response.status === 401 || response.status === 403) throw new Error('volcengine_auth')
    throw new Error(response.status === 429 ? 'rate' : 'network')
  }
  const parsed = envelope.safeParse(await readJsonBody(response))
  if (!parsed.success) throw new Error('response')
  const code = parsed.data.ResponseMetadata.Error?.Code
  if (code === 'ResourceNotFound.Plan' && (action === 'GetPersonalPlan' || action === 'GetAFPUsage')) return null
  if (code === 'InvalidTimestamp') throw new Error('volcengine_clock')
  if (code && /Auth|AccessKey|Denied|Forbidden|Signature|Permission|InvalidCredential/i.test(code)) throw new Error('volcengine_auth')
  if (code && /LimitExceeded|Throttl|TooManyRequests/i.test(code)) throw new Error('rate')
  if (code || !response.ok || !parsed.data.Result) throw new Error('response')
  return parsed.data.Result
}

const envelope = z.object({
  ResponseMetadata: z.object({ Error: z.object({ Code: z.string().min(1) }).optional() }),
  Result: z.unknown().optional()
})

const catalog = z.object({ Datas: z.array(z.object({ ModelID: z.string() })) })

export async function listAgentPlanModels(credentials: VolcengineCredentials, signal: AbortSignal): Promise<string[]> {
  const response = await requestVolcengine('ListArkAgentPlanModel', '{"Edition":"personal"}', credentials, signal)
  const result = catalog.safeParse(response)
  if (!result.success) throw new Error('response')
  return result.data.Datas.map(item => item.ModelID)
}
