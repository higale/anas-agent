import { z } from 'zod'
import type { UsageContent, UsageLine } from '@shared/usageMeter'

const decimal = z.string().regex(/^-?\d+(?:\.\d+)?$/).transform(Number).pipe(z.number())
const balance = z.object({ available: decimal, amount: decimal, reservedAmount: decimal.optional() })
const keyUsage = z.object({
  limit: z.number().nonnegative().nullable(), limit_remaining: z.number().nullable(),
  limit_reset: z.enum(['daily', 'weekly', 'monthly', 'never']).nullable(),
  usage: z.number(), usage_daily: z.number(), usage_monthly: z.number()
})

export function parsePolzaBalance(payload: unknown, language: string): UsageContent {
  const result = balance.safeParse(payload)
  if (!result.success) throw new Error('response')
  const { available } = result.data
  const zh = language.startsWith('zh')
  return { title: 'Polza AI', lines: [{
    label: zh ? '可用余额 (RUB)' : 'Available (RUB)', compactRole: 'balance', compactLabel: 'RUB', value: String(available)
  }] }
}

export function parsePolzaKey(payload: unknown, language: string): UsageContent {
  const result = keyUsage.safeParse(payload)
  if (!result.success) throw new Error('response')
  const { limit, limit_remaining: left, limit_reset: period, usage, usage_daily, usage_monthly } = result.data
  if ((limit == null) !== (left == null) || (limit == null) !== (period == null)) throw new Error('response')
  const zh = language.startsWith('zh')
  const breakdown = [
    { label: zh ? '密钥今日消费' : 'Key spend today', value: `RUB ${usage_daily}`, compactSpendLabel: zh ? '今日' : 'Today' },
    { label: zh ? '密钥本月消费' : 'Key spend this month', value: `RUB ${usage_monthly}` },
    { label: zh ? '密钥累计消费' : 'Key spend to date', value: `RUB ${usage}` }
  ]
  if (limit === null || left === null || !period) return { title: 'Polza AI', lines: [{
    label: zh ? '密钥今日消费' : 'Key spend today', compactRole: 'spend', compactLabel: zh ? '今日' : 'Today', value: `₽${usage_daily}`,
    breakdown: breakdown.slice(1)
  }] }
  const periods = zh ? { daily: '日', weekly: '周', monthly: '月', never: '总' }
    : { daily: 'daily', weekly: 'weekly', monthly: 'monthly', never: 'lifetime' }
  return { title: 'Polza AI', lines: [{
    label: zh ? `密钥${periods[period]}额度剩余` : `Key ${periods[period]} remaining`, compactRole: 'limit', compactLabel: '',
    value: `₽${left} / ${limit}`, progress: remainingFraction(left, limit), breakdown
  }] }
}

export function remainingFraction(remaining: number, limit: number) {
  return limit > 0 ? Math.max(0, Math.min(1, remaining / limit)) : undefined
}

// Align the reported decimals before subtraction. Floating-point subtraction
// can otherwise turn 0.3 - 0.2 into 0.09999999999999998 or obscure a small remainder.
function decimalParts(value: number) {
  const [mantissa, exponent = '0'] = String(value).split('e')
  const [whole, fraction = ''] = mantissa.split('.')
  return { digits: BigInt(whole + fraction), scale: fraction.length - Number(exponent) }
}

export function remainingQuota(limit: number, used: number) {
  const total = decimalParts(limit)
  const spent = decimalParts(used)
  const scale = Math.max(total.scale, spent.scale)
  const left = total.digits * 10n ** BigInt(scale - total.scale) - spent.digits * 10n ** BigInt(scale - spent.scale)
  return left > 0n ? Number(`${left}e${-scale}`) : 0
}

const nanoBalance = z.object({ usd_balance: decimal, nano_balance: decimal })
const nanoUsage = z.object({
  object: z.literal('usage'), scope: z.enum(['current_key', 'api_key']), timezone: z.literal('UTC'),
  from: z.string(), to: z.string(),
  totals: z.object({ netCostUsd: z.number(), requests: z.number().int().nonnegative(), totalTokens: z.number().int().nonnegative() })
})

export function parseNanoBalance(payload: unknown, language: string): UsageContent {
  const result = nanoBalance.safeParse(payload)
  if (!result.success) throw new Error('response')
  const { usd_balance, nano_balance } = result.data
  const zh = language.startsWith('zh')
  return { title: 'NanoGPT', lines: [{
    label: zh ? '账户余额 (USD)' : 'Account balance (USD)', compactRole: 'balance', compactLabel: 'USD', value: String(usd_balance),
    breakdown: [{ label: zh ? 'Nano 余额' : 'Nano balance', value: `XNO ${nano_balance}` }]
  }] }
}

export function parseNanoDaily(payload: unknown, language: string, day: string): UsageContent {
  const result = nanoUsage.safeParse(payload)
  if (!result.success || result.data.from !== day || result.data.to !== day) throw new Error('response')
  const { netCostUsd, totalTokens } = result.data.totals
  const zh = language.startsWith('zh')
  return { title: 'NanoGPT', lines: [{
    label: zh ? '密钥今日净消费' : 'Key net spend today', compactRole: 'spend', compactLabel: zh ? '今日' : 'Today', value: `$${netCostUsd}`,
    breakdown: [
      { label: zh ? '今日 Token (UTC)' : 'Tokens today (UTC)', value: totalTokens.toLocaleString(language) }
    ]
  }] }
}

const limit = z.number().int().nonnegative().nullish()
const windowUsage = z.object({
  remaining: z.number().int().nullable(), degraded: z.boolean().optional(),
  resetAt: z.number().int().positive().max(8.64e15).nullish()
}).nullish()
const nanoPlan = z.object({
  active: z.boolean(),
  limits: z.object({ dailyInputTokens: limit, weeklyInputTokens: limit }).nullish(),
  dailyInputTokens: windowUsage, weeklyInputTokens: windowUsage,
  tokenLimits: z.object({ total: limit }).nullish(), tokens: windowUsage
})

export function parseNanoPlan(payload: unknown, language: string): UsageContent {
  const result = nanoPlan.safeParse(payload)
  if (!result.success) throw new Error('response')
  const plan = result.data, zh = language.startsWith('zh')
  const lines: UsageLine[] = []
  function add(label: string, compactLabel: string, total: z.infer<typeof limit>, window: z.infer<typeof windowUsage>) {
    if (!window || total == null) return
    const left = window.degraded ? null : window.remaining
    lines.push({
      label, compactLabel,
      value: left === null ? (zh ? '未知' : 'Unknown') : `${left.toLocaleString(language)} / ${total.toLocaleString(language)}`,
      progress: left === null ? undefined : remainingFraction(left, total),
      description: window.resetAt ? `${zh ? '重置' : 'Resets'} ${new Date(window.resetAt).toLocaleString(language)}` : undefined
    })
  }
  if (plan.active) {
    add(zh ? '每日输入剩余' : 'Daily input tokens left', zh ? '日' : 'Day', plan.limits?.dailyInputTokens, plan.dailyInputTokens)
    add(zh ? '每周输入剩余' : 'Weekly input tokens left', zh ? '周' : 'Week', plan.limits?.weeklyInputTokens, plan.weeklyInputTokens)
    add(zh ? '试用 Token 剩余' : 'Trial tokens left', zh ? '试用' : 'Trial', plan.tokenLimits?.total, plan.tokens)
  }
  return { title: 'NanoGPT', lines }
}
