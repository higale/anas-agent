import { z } from 'zod'
import type { UsageContent, UsageLine } from '@shared/usageMeter'

const accountSchema = z.object({
  object: z.literal('account'),
  type: z.enum(['prepaid', 'postpaid']),
  balance: z.number(),
  total_cash_balance: z.number().nullish(),
  total_voucher_balance: z.number().nullish()
})

export function parseStepFunBalance(payload: unknown, language: string): UsageContent {
  const result = accountSchema.safeParse(payload)
  if (!result.success) throw new Error('response')
  const account = result.data, zh = language.startsWith('zh')
  const breakdown = []
  if (account.total_cash_balance != null) breakdown.push({ label: zh ? '累计充值' : 'Total top-ups', value: `CNY ${account.total_cash_balance}` })
  if (account.total_voucher_balance != null) breakdown.push({ label: zh ? '累计赠送' : 'Total vouchers', value: `CNY ${account.total_voucher_balance}` })
  return {
    title: zh ? 'StepFun 余额' : 'StepFun Balance',
    lines: [{
      label: zh ? 'CNY 可用余额' : 'CNY available', compactRole: 'balance', compactLabel: 'CNY', value: String(account.balance), breakdown,
      explanation: account.type === 'prepaid' ? (zh ? '预付费账户' : 'Prepaid account') : (zh ? '后付费账户' : 'Postpaid account')
    }]
  }
}

const milliseconds = z.number().int().positive().max(8.64e15).nullish()
const creditAmount = z.string().max(128).regex(/^\d+$/).transform(value => BigInt(value))
const planSchema = z.object({
  schema_version: z.literal(1),
  plan: z.object({
    name: z.string().trim().max(256).nullish(),
    subscription: z.object({ expires_at_ms: milliseconds }).nullish()
  }),
  quota: z.object({
    state: z.literal('known'),
    allowed: z.boolean(),
    reason: z.string().nullish(),
    credit_buckets: z.array(z.object({
      type: z.string().min(1),
      total: creditAmount,
      remaining: creditAmount,
      resets_at_ms: milliseconds,
      expires_at_ms: milliseconds
    }))
  })
})

export function parseStepPlan(payload: unknown, language: string): UsageContent {
  const result = planSchema.safeParse(payload)
  if (!result.success) throw new Error('response')
  const { plan, quota } = result.data
  const zh = language.startsWith('zh'), title = 'Step Plan'
  if (!quota.allowed && quota.reason === 'no_active_subscription') {
    return { title, lines: [], emptyLabel: zh ? '暂无有效套餐' : 'No active plan' }
  }
  const credits = (value: bigint) => `${value.toLocaleString(language)} Credits`
  const date = (ms: number) => new Date(ms).toLocaleString(language)
  const lines = quota.credit_buckets.map((bucket, index): UsageLine => {
    const { total, remaining, resets_at_ms: reset, expires_at_ms: expiry } = bucket
    if (remaining > total) throw new Error('response')
    // Keep integer counts exact even when the API rounds its used percentage.
    const progress = total > 0n ? Number(remaining) / Number(total) : undefined
    const source = bucket.type === 'subscription' ? (zh ? '套餐' : 'Plan') : (zh ? '额度' : 'Credits')
    const label = quota.credit_buckets.length > 1 ? `${source} ${index + 1}` : source
    return {
      metricId: JSON.stringify([bucket.type, total.toString(), reset, expiry]),
      label: zh ? `${label}剩余` : `${label} remaining`, compactLabel: label, progress,
      value: progress === undefined ? credits(remaining) : `${Number((progress * 100).toFixed(2))}%`,
      description: [
        reset && `${zh ? '重置' : 'Resets'} ${date(reset)}`,
        expiry && `${zh ? '到期' : 'Expires'} ${date(expiry)}`
      ].filter(Boolean).join(' · '),
      breakdown: [
        { label: zh ? '总额度' : 'Total quota', value: credits(total) },
        { label: zh ? '已用' : 'Used', value: credits(total - remaining) },
        { label: zh ? '剩余额度' : 'Remaining credits', value: credits(remaining) }
      ]
    }
  })
  const expires = plan.subscription?.expires_at_ms
  const details = [plan.name, expires && `${zh ? '订阅到期' : 'Subscription expires'} ${date(expires)}`].filter(Boolean).join('\n')
  return {
    title, lines,
    detailGroups: details ? [{ text: details }] : undefined,
    notice: quota.allowed ? undefined : (zh ? '当前套餐暂不可调用。' : 'Calls are currently unavailable on this plan.')
  }
}
