import { z } from 'zod'
import { compactTokenReading, type UsageContent, type UsageLine } from '@shared/usageMeter'
import { remainingQuota, remainingFraction } from './gatewayUsage'

const amount = z.number().nonnegative()
const timestamp = z.iso.datetime({ offset: true }).nullish().catch(null)
const count = z.number().int().nonnegative().nullish().catch(null)
const totals = z.object({
  total_tokens: count,
  requests: count,
  actual_cost: amount.nullish().catch(null)
})
const cap = z.object({
  limit: amount,
  used: amount.nullish(),
  remaining: amount.nullish(),
  unit: z.literal('USD').optional()
})
const subscription = z.object({
  daily_limit_usd: amount.nullish(), daily_usage_usd: amount.nullish(),
  weekly_limit_usd: amount.nullish(), weekly_usage_usd: amount.nullish(),
  monthly_limit_usd: amount.nullish(), monthly_usage_usd: amount.nullish(),
  expires_at: timestamp
})
// /v1/usage returns a flat object. Top-level remaining has different meanings in all three cases.
const response = z.object({
  mode: z.enum(['unrestricted', 'quota_limited']),
  isValid: z.boolean().optional(),
  unit: z.literal('USD').optional(),
  error: z.never().nullish(),
  status: z.string().optional(),
  quota: cap.nullish(),
  rate_limits: z.array(cap.extend({ window: z.string(), reset_at: timestamp }).nullable().catch(null)).nullish(),
  expires_at: timestamp,
  balance: z.number().nullish(),
  planName: z.string().trim().max(256).nullish(),
  remaining: z.number().nullish(),
  subscription: subscription.nullish(),
  usage: z.object({ today: totals.nullish().catch(null), total: totals.nullish().catch(null) }).nullish().catch(null)
})

const windows = [
  ['5h', '5 小时', '5h'], ['1d', '每日', 'Daily'], ['7d', '每周', 'Weekly']
] as const
const periods = [
  ['daily', '每日', 'Daily'], ['weekly', '每周', 'Weekly'], ['monthly', '每月', 'Monthly']
] as const
const dollars = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 100, maximumSignificantDigits: 21, roundingPriority: 'morePrecision'
})
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2 })

function dateText(value: string | null | undefined, language: string) {
  if (value) return new Date(value).toLocaleString(language)
}

export function parseSub2Api(payload: unknown, language: string): UsageContent {
  const result = response.safeParse(payload)
  if (!result.success) throw new Error('response')
  const data = result.data
  const zh = language.startsWith('zh')
  const lines: UsageLine[] = []
  const content: UsageContent = { title: 'Sub2API', lines }
  if (data.isValid === false || data.status === 'disabled') throw new Error('auth')

  if (data.mode === 'quota_limited') {
    function addLimit(label: string, compactLabel: string, quota: z.infer<typeof cap>, resetAt?: string | null) {
      const { limit, remaining, used } = quota
      // Remove subtraction noise only when the server used this exact pair.
      // An independently reported remaining amount always takes precedence.
      const left = used != null && (remaining == null || remaining === limit - used)
        ? remainingQuota(limit, used) : remaining
      if (limit <= 0 || left == null) return
      const reset = dateText(resetAt, language)
      const usage = used == null ? undefined : `${zh ? '已用' : 'Used'} ${dollars.format(used)}`
      lines.push({
        label, compactRole: 'limit', compactLabel, compactValue: dollars.format(left),
        value: `${dollars.format(left)} / ${dollars.format(limit)}`, progress: remainingFraction(left, limit),
        description: [usage, reset && `${zh ? '重置' : 'Resets'} ${reset}`].filter(Boolean).join(' · ') || undefined
      })
    }
    if (data.quota) addLimit(zh ? '密钥剩余额度' : 'Key quota left', '', data.quota)
    for (const [window, cn, en] of windows) {
      const rate = data.rate_limits?.find(item => item?.window === window)
      if (rate) addLimit(zh ? `密钥${cn}剩余` : `${en} key quota left`, zh ? cn : en, rate, rate.reset_at)
    }
    const expiry = dateText(data.expires_at, language)
    if (expiry) lines.push({ label: zh ? '密钥到期' : 'Key expires', compactRole: 'detail', compactLabel: '', value: expiry })
    if (data.status === 'expired') content.notice = zh ? '密钥已过期' : 'API key expired'
    if (data.status === 'quota_exhausted') content.notice = zh ? '密钥额度已用尽' : 'Key quota exhausted'
  } else if (data.balance != null) {
    lines.push({ label: zh ? '钱包余额' : 'Wallet balance', compactRole: 'balance', compactLabel: '', value: dollars.format(data.balance) })
  } else if (data.subscription || data.planName) {
    const plan = data.subscription
    const expiry = dateText(plan?.expires_at, language)
    if (data.planName) lines.push({ label: zh ? '订阅套餐' : 'Plan', compactRole: 'detail', compactLabel: '', value: data.planName })
    if (plan) {
      for (const [period, cn, en] of periods) {
        const limit = plan[`${period}_limit_usd`], used = plan[`${period}_usage_usd`]
        if (!limit || used == null) continue
        const left = remainingQuota(limit, used)
        const progress = left / limit
        lines.push({
          label: zh ? `${cn}剩余` : `${en} remaining`, compactLabel: zh ? cn : en,
          value: `${percent.format(progress)} · ${dollars.format(left)} / ${dollars.format(limit)}`, progress
        })
      }
    }
    if (!lines.some(line => line.progress !== undefined)) {
      if (plan && data.remaining === -1 && !periods.some(([period]) => plan[`${period}_limit_usd`])) {
        lines.push({ label: zh ? '套餐额度' : 'Plan quota', compactLabel: '', value: zh ? '不限' : 'Unlimited' })
      } else content.notes = [zh ? '未返回可用的套餐额度。' : 'No subscription quota was returned.']
    }
    if (expiry) lines.push({ label: zh ? '套餐到期' : 'Plan expires', compactRole: 'detail', compactLabel: '', value: expiry })
  }

  for (const [key, label] of [['today', zh ? '今日' : 'Today'], ['total', zh ? '累计' : 'Total']] as const) {
    const stats = data.usage?.[key]
    if (!stats) continue
    const { requests, total_tokens: tokens, actual_cost: cost } = stats
    const counts = [
      tokens != null && `${tokens.toLocaleString(language)} ${zh ? 'Token' : 'tokens'}`,
      requests != null && `${requests.toLocaleString(language)}${zh ? ' 次请求' : requests === 1 ? ' request' : ' requests'}`
    ].filter(Boolean).join(' · ')
    if (cost != null) lines.push({
      label: zh ? `${label}实际消费` : `${label} spend`, value: dollars.format(cost),
      compactRole: 'spend', compactLabel: label, description: counts || undefined
    })
    else if (counts) lines.push({ label, value: counts,
      ...(tokens == null ? { compactRole: 'detail' as const, compactLabel: '' } : compactTokenReading(tokens)) })
  }
  if (!lines.length && !content.notice) throw new Error('response')
  return content
}
