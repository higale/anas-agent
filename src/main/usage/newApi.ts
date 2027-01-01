import { z } from 'zod'
import type { UsageContent, UsageLine } from '@shared/usageMeter'
import { remainingQuota, remainingFraction } from './gatewayUsage'

// New API can return an error envelope with HTTP 200 on either billing route.
const billingResponse = z.object({ error: z.never().nullish(), success: z.literal(true).optional() })
const billing = z.tuple([
  billingResponse.extend({
    hard_limit_usd: z.number().nonnegative(),
    access_until: z.number().int().positive().max(8_640_000_000_000).nullish().catch(null)
  }),
  billingResponse.extend({ total_usage: z.number().nonnegative() })
])
const units = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 21 })
// GetSubscription uses this placeholder for an unlimited key. It is not a wallet balance.
const unlimitedLimit = 100_000_000

// GetUsage multiplies a float by 100. Only accept a shorter decimal if it
// reproduces the exact reported number, including at an exhausted limit.
function billingUsage(totalUsage: number, limit: number) {
  if (limit * 100 === totalUsage) return limit
  const amount = totalUsage / 100
  for (const digits of [15, 16]) {
    const candidate = Number(amount.toPrecision(digits))
    if (candidate * 100 === totalUsage) return candidate
  }
  // An exact decimal from the server need not round-trip through binary multiplication.
  const [mantissa, exponent = '0'] = String(totalUsage).split('e')
  return Number(`${mantissa}e${Number(exponent) - 2}`)
}

export function parseNewApi(payload: unknown, language: string): UsageContent {
  const result = billing.safeParse(payload)
  if (!result.success) throw new Error('response')
  const [{ hard_limit_usd: limit, access_until: expiry }, { total_usage }] = result.data
  // Both the scope (account/key) and the units are site settings, despite the USD field name.
  const used = billingUsage(total_usage, limit)
  const zh = language.startsWith('zh')
  const lines: UsageLine[] = []
  if (limit === unlimitedLimit) {
    lines.push({ label: zh ? '累计已用' : 'Total used', compactRole: 'spend', compactLabel: zh ? '已用' : 'Used', value: units.format(used) })
  } else {
    const left = remainingQuota(limit, used)
    lines.push({
      label: zh ? '剩余额度' : 'Quota left', compactRole: 'limit', compactLabel: '', compactValue: units.format(left),
      value: `${units.format(left)} / ${units.format(limit)}`, progress: remainingFraction(left, limit),
      description: `${zh ? '已用' : 'Used'} ${units.format(used)}`
    })
  }
  if (expiry) lines.push({
    label: zh ? '密钥到期' : 'Key expires', compactRole: 'detail', compactLabel: '',
    value: new Date(expiry * 1000).toLocaleString(language)
  })
  return { title: 'New API', lines }
}
