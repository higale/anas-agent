import { z } from 'zod'
import type { UsageContent, UsageLine } from '@shared/usageMeter'

const decimal = z.union([z.number(), z.string().trim().regex(/^\d+(?:\.\d+)?$/).transform(Number)])
const resetTime = z.iso.datetime({ offset: true }).transform(Date.parse)
// Each quota stands on its own. A bad timestamp only removes the reset
// label and prevents matching a counter to this window.
const quota = z.object({
  used_ratio: decimal.pipe(z.number().min(0).max(1)),
  reset_time: resetTime.optional().catch(undefined)
}).optional().catch(undefined)
const count = decimal.pipe(z.int().nonnegative())
// Exhausted windows may omit remaining. If supplied, it must agree with the counts.
const counter = z.object({ limit: count, used: count, remaining: count.optional(), resetTime })
  .refine(({ limit, used, remaining }) => limit > 0 && used <= limit && (remaining === undefined || remaining === limit - used))
const fiveHours = z.object({
  window: z.object({ duration: z.literal(300), timeUnit: z.literal('TIME_UNIT_MINUTE') }),
  detail: counter
}).transform(item => item.detail)
const membership = z.object({
  usages: z.object({
    limit_5h: quota,
    limit_7d: quota,
    limit_month_total: quota,
    limit_month_code: quota
  }),
  usage: counter.optional().catch(undefined),
  limits: z.array(fiveHours.optional().catch(undefined)).optional().catch(undefined)
})

export function parseKimiCode(payload: unknown, language: string): UsageContent {
  const result = membership.safeParse(payload)
  if (!result.success) throw new Error('response')
  const { usages, usage, limits } = result.data
  const zh = language.startsWith('zh')
  const lines: UsageLine[] = []
  const percent = (value: number) => `${Number((value * 100).toFixed(2))}%`
  const add = (entry: z.infer<typeof quota>, label: string, compactLabel: string, counters: (z.infer<typeof counter> | undefined)[] = []) => {
    if (!entry) return
    const reset = entry.reset_time
    // Only correct zeroed ratios with counts from the same window. The two
    // timestamps can differ by just under two seconds in reported responses.
    const matched = entry.used_ratio === 0 && reset !== undefined
      ? counters.find(item => item && item.used > 0 && Math.abs(item.resetTime - reset) < 2_000)
      : undefined
    const used = matched ? matched.used / matched.limit : entry.used_ratio
    const remaining = 1 - used
    const breakdown = [{ label: zh ? '已用' : 'Used', value: percent(used) }]
    lines.push({
      label: zh ? `${label}剩余` : `${label} remaining`, compactLabel,
      value: percent(remaining), progress: remaining,
      description: reset == null ? undefined : `${zh ? '重置' : 'Resets'} ${new Date(reset).toLocaleString(language)}`,
      explanation: matched ? (zh ? '接口已用比例为零，按同一周期的用量计数计算。' : 'The API reported a zero ratio. Calculated from matching usage counts.') : undefined,
      breakdown
    })
    return breakdown
  }
  add(usages.limit_5h, zh ? '5 小时额度' : '5-hour quota', '5h', limits)
  add(usages.limit_7d, zh ? '周额度' : 'Weekly quota', zh ? '周' : 'Week', [usage])
  const monthly = add(usages.limit_month_total, zh ? '月额度' : 'Monthly quota', zh ? '月' : 'Month')
  if (!lines.length) throw new Error('response')
  if (monthly && usages.limit_month_code) {
    monthly.push({ label: zh ? '其中 Kimi Code 占月总额度' : 'Kimi Code share of monthly quota', value: percent(usages.limit_month_code.used_ratio) })
  }
  return { title: 'Kimi Code', lines }
}
