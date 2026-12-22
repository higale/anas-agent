import { z } from 'zod'
import { compactTokenReading, type UsageContent, type UsageLine, type UsageSettings } from '@shared/usageMeter'
import { requestVolcengine as request } from '../volcengineApi'

const dayMs = 86_400_000
export const beijingDay = () => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)

export function title(kind: string, language: string) {
  const brand = language.startsWith('zh') ? '火山方舟' : 'Volcengine Ark'
  if (kind === 'plan') return brand + ' Agent Plan'
  if (kind === 'coding') return brand + ' Coding Plan'
  return brand
}

type Reading =
  | { kind: 'balance' | 'plan' | 'coding'; value: unknown }
  | { kind: 'usage'; value: unknown; start: string; end: string }

export async function query(endpoint: { kind: string; day?: string }, settings: UsageSettings, signal: AbortSignal): Promise<Reading> {
  const { kind } = endpoint
  switch (kind) {
    case 'balance': return { kind, value: await request('QueryBalanceAcct', '', settings, signal) }
    case 'plan': return { kind, value: await request('GetAFPUsage', '{}', settings, signal) }
    case 'coding': return { kind, value: await request('GetPersonalPlan', '{"Plan":"CodingPlan"}', settings, signal) }
    case 'usage': {
      const EndTime = endpoint.day
      if (!EndTime) throw new Error('response')
      const StartTime = new Date(Date.parse(EndTime) - 6 * dayMs).toISOString().slice(0, 10)
      const usage = await request('GetInferenceUsage', JSON.stringify({ StartTime, EndTime, QueryInterval: 'Day' }), settings, signal)
      return { kind, value: usage, start: StartTime, end: EndTime }
    }
    default: throw new Error('response')
  }
}

const amount = z.string().regex(/^-?\d+(\.\d+)?$/).refine(value => Number.isFinite(Number(value)))
const balanceSchema = z.object({
  Currency: z.string().regex(/^[A-Z]{3}$/).optional(), AvailableBalance: amount, CashBalance: amount.optional(), FreezeAmount: amount.optional(),
  CreditLimit: amount.optional(), ArrearsBalance: amount.optional()
})

function balanceLine(raw: unknown, zh: boolean): UsageLine {
  const result = balanceSchema.safeParse(raw)
  if (!result.success) throw new Error('response')
  const { Currency = 'CNY', AvailableBalance, CashBalance, FreezeAmount, CreditLimit, ArrearsBalance } = result.data
  const rows = [
    [zh ? '现金余额' : 'Cash balance', CashBalance], [zh ? '冻结金额' : 'Frozen funds', FreezeAmount],
    [zh ? '信控额度' : 'Credit limit', CreditLimit], [zh ? '欠费金额' : 'Arrears', ArrearsBalance]
  ] as const
  return {
    label: zh ? '火山引擎可用余额' : 'Volcengine available balance', compactRole: 'balance', compactLabel: Currency, value: AvailableBalance,
    detail: zh ? '访问密钥对应的火山引擎账户' : 'Volcengine account associated with the access key',
    breakdown: rows.flatMap(([label, value]) => value === undefined ? [] : [{ label, value: Currency + ' ' + value }])
  }
}

const usageSchema = z.object({
  Fields: z.array(z.object({ Name: z.string().min(1) })), DataCount: z.number().int().nonnegative(),
  Data: z.array(z.array(z.unknown())).nullish()
})

function usageLine(raw: unknown, start: string, end: string, language: string): UsageLine {
  const result = usageSchema.safeParse(raw)
  if (!result.success) throw new Error('response')
  const { Fields, Data, DataCount } = result.data
  // Ark omits Data entirely for an empty period. DataCount must still confirm the row count.
  const rows = Data ?? [], names = Fields.map(field => field.Name)
  if (rows.length !== DataCount || new Set(names).size !== names.length || rows.some(row => row.length !== names.length)) throw new Error('response')
  function sum(field: string) {
    const index = names.indexOf(field)
    if (index < 0) return
    let total = 0
    for (const row of rows) {
      const raw = row[index]
      const value = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('response')
      total += value
      if (!Number.isSafeInteger(total)) throw new Error('response')
    }
    return total
  }
  const tokens = sum('TotalTokens')
  if (tokens === undefined) throw new Error('response')
  const zh = language.startsWith('zh')
  const format = (n: number) => n.toLocaleString(language)
  const fields = [
    ['InputTokens', zh ? '输入 Token' : 'Input tokens'], ['CacheTokensHit', zh ? '缓存读取' : 'Cache reads'],
    ['OutputTokens', zh ? '输出 Token' : 'Output tokens'], ['ReqCnt', zh ? '请求次数' : 'Requests'],
    ['ImageCount', zh ? '图片数量' : 'Images']
  ]
  return {
    label: zh ? '账户近 7 天推理 Token' : 'Account inference tokens over 7 days',
    ...compactTokenReading(tokens), value: format(tokens),
    breakdown: !rows.length ? [] : fields.flatMap(([key, label]) => {
      const count = sum(key)
      return count === undefined ? [] : [{ label, value: format(count) }]
    }),
    detail: start + ' – ' + end + ' (UTC+8)',
    explanation: zh ? '访问密钥对应的账户总量，包含其他模型和 API Key。' : 'Account totals include other models and API keys.'
  }
}

const afp = z.union([z.string().regex(/^\d+(\.\d+)?$/).transform(Number), z.number()]).pipe(z.number().finite().nonnegative())
// A window that has not started can report -1. Its quota remains valid.
const resetTime = z.number().int().positive().max(8.64e15).optional().catch(undefined)
const windowSchema = z.object({ Quota: afp, Used: afp, ResetTime: resetTime }).optional()
const agentPlan = z.object({
  PlanType: z.string().optional(), AFPFiveHour: windowSchema, AFPWeekly: windowSchema, AFPMonthly: windowSchema
})
const codingPlan = z.object({ Status: z.enum(['Running', 'Expired']), PlanType: z.enum(['Lite', 'Pro']), EndTime: z.string().datetime({ offset: true }) })

export function parse(data: Reading, language: string): UsageContent {
  const zh = language.startsWith('zh'), heading = title(data.kind, language)
  if (data.kind === 'balance') return { title: heading, lines: [balanceLine(data.value, zh)] }
  if (data.kind === 'usage') return { title: heading, lines: [usageLine(data.value, data.start, data.end, language)] }

  const label = data.kind === 'coding' ? 'Coding Plan' : 'Agent Plan'
  const inactive = { title: heading, lines: [{ label, compactLabel: label, value: zh ? '暂无有效套餐' : 'No active plan' }] }
  if (data.value === null) return inactive
  if (data.kind === 'coding') {
    const result = codingPlan.safeParse(data.value)
    if (!result.success) throw new Error('response')
    const { Status, PlanType, EndTime } = result.data
    const status = Status === 'Running' ? (zh ? '生效中' : 'Active') : (zh ? '已到期' : 'Expired')
    return { title: heading, lines: [{ label, compactLabel: label, value: PlanType + ' · ' + status,
      description: (zh ? '到期时间: ' : 'Expires: ') + new Date(EndTime).toLocaleString(language),
      detail: zh ? '个人版套餐信息，接口未提供剩余额度。' : 'Personal subscription. This API does not report remaining quota.' }] }
  }
  const result = agentPlan.safeParse(data.value)
  if (!result.success) throw new Error('response')
  // Agent Plan text generation uses the five-hour, weekly and monthly quotas.
  const { PlanType, AFPFiveHour, AFPWeekly, AFPMonthly } = result.data
  const windows = [
    [zh ? '5 小时' : '5h', AFPFiveHour],
    [zh ? '周额度' : '1w', AFPWeekly],
    [zh ? '月额度' : '1mo', AFPMonthly, 'optionalQuota']
  ] as const
  // GetAFPUsage can return empty windows and an empty tier without a subscription.
  if (PlanType === '' && windows.every(([, w]) => w?.Quota === 0 && w.Used === 0)) return inactive
  const lines: UsageLine[] = []
  for (const [period, window, compactRole] of windows) {
    if (!window || !window.Quota) continue
    const { Quota, Used, ResetTime } = window
    const progress = Math.max(0, 1 - Used / Quota)
    lines.push({
      label: period + (zh ? '剩余' : ' remaining'), compactLabel: period, compactRole, value: Number((progress * 100).toFixed(2)) + '%', progress,
      description: ResetTime ? (zh ? '重置时间: ' : 'Resets: ') + new Date(ResetTime).toLocaleString(language) : undefined,
      breakdown: [{ label: zh ? '已用' : 'Used', value: Used + ' AFP' }, { label: zh ? '总额度' : 'Quota', value: Quota + ' AFP' }]
    })
  }
  if (!lines.length) throw new Error('response')
  return { title: heading, lines, detailGroups: PlanType ? [{ text: (zh ? '个人版套餐: ' : 'Personal plan: ') + PlanType }] : [] }
}
