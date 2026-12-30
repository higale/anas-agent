import { compactTokenReading, type UsageContent } from '@shared/usageMeter'

function number(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value) && value >= 0 }
function date(value: unknown, language: string): string | undefined {
  if (value === undefined || value === null) return
  if (!number(value) || value > 8.64e15) throw new Error('response')
  return new Date(value).toLocaleString(language)
}

export function bailianBrand(baseUrl: string, language: string): string {
  const zh = language.startsWith('zh')
  if (new URL(baseUrl).hostname.endsWith('.qianwenaiapi.com')) return zh ? '千问 AI' : 'Qianwen AI'
  return zh ? '百炼' : 'Bailian'
}

export function parseBailian(data: any, language: string, { model, baseUrl }: { model: string; baseUrl: string }): UsageContent {
  const zh = language.startsWith('zh'), format = (value: number) => new Intl.NumberFormat(language).format(value)
  const content: UsageContent = { title: `${bailianBrand(baseUrl, language)} · ${data.plan ? 'Token Plan' : zh ? '密钥用量' : 'Key usage'}`, lines: [], notes: [] }
  if (data.plan) {
    const hours: Record<string, number> = { Hour: 1, Day: 24, Week: 168, Month: 720 }
    const periods = Object.keys(data.usage).flatMap(key => {
      const match = /^per(\d+)(Hour|Day|Week|Month)Percentage$/.exec(key)
      return match ? [{ key, match, duration: Number(match[1]) * hours[match[2]] }] : []
    })
    for (const { key, match } of periods.sort((a, b) => a.duration - b.duration)) {
      const used = data.usage[key]
      if (used === undefined || used === null) continue
      if (!number(used) || Number(match[1]) <= 0) throw new Error('response')
      const units: Record<string, string> = zh ? { Hour: '小时', Day: '天', Week: '周', Month: '月' } : { Hour: 'h', Day: 'd', Week: 'w', Month: 'mo' }
      const label = `${match[1]} ${units[match[2]]}`, remaining = Math.max(0, 1 - used)
      const monthly = Number(match[1]) === 1 && match[2] === 'Month'
      const reset = date(data.usage[key.replace('Percentage', 'ResetTime')], language)
      const percent = (remaining * 100).toFixed(2)
      content.lines.push({ label: monthly ? (zh ? '月额度剩余' : 'Monthly quota remaining') : `${label} ${zh ? '剩余' : 'remaining'}`,
        compactLabel: monthly ? (zh ? '月' : 'Month') : label, compactValue: `${Number(percent)}%`, value: `${percent}%`, progress: remaining,
        description: reset ? `${zh ? '重置时间' : 'Resets'}: ${reset}` : undefined })
    }
    const sub = data.subscription
    const expiry = date(sub.endTime, language)
    if (expiry) content.notes!.push((zh ? '套餐到期: ' : 'Plan expires: ') + expiry)
    if (['EXPIRED', 'INVALID'].includes(sub.status)) content.notice = zh ? '套餐已到期或失效，请核对订阅状态。' : 'The plan has expired or is inactive. Check the subscription.'
    if (!content.lines.length) content.emptyLabel = zh ? '套餐未返回额度数据。' : 'No quota data returned for this plan.'
  } else {
    for (const row of data.free ?? []) {
      content.lines.push({ label: `${zh ? '当前模型免费额度' : 'Current model free quota'} · ${model}`, compactRole: 'detail', compactLabel: zh ? '免费' : 'Free', value: format(row.quotaTotal),
        description: row.expiry ? `${zh ? '额度到期' : 'Quota expires'}: ${date(row.expiry, language)}` : undefined })
    }
    const tokens = data.stats?.tokens
    if (tokens !== undefined) content.lines.push({
      label: zh ? '此 Key 近 7 天在线 Token' : 'This key: online tokens over 7 days',
      ...compactTokenReading(tokens), value: format(tokens)
    })
  }
  return content
}
