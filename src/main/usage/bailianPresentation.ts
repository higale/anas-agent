import { compactTokenReading, type UsageContent, type UsageLine } from '@shared/usageMeter'
import type { BailianOverview } from './bailian'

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

function addOverview(content: UsageContent, stats: BailianOverview, language: string) {
  const zh = language.startsWith('zh')
  const format = (value: number) => value.toLocaleString(language)
  const { calls, images, tokens, breakdown } = stats
  const period = zh ? '按北京时间统计最近 168 个小时段，含当前小时。' : 'Last 168 hourly periods in Beijing time, including the current hour.'
  const imageCount = images === undefined ? undefined : { label: zh ? '图片数量' : 'Images', value: format(images) }
  if (calls !== undefined) {
    content.lines.push({ label: zh ? '此 Key 近 7 天在线调用' : 'This key: online calls over 7 days',
      compactRole: 'detail', compactLabel: zh ? '7天调用' : '7d calls', value: format(calls), explanation: period,
      breakdown: imageCount && [imageCount] })
  } else if (imageCount) {
    content.lines.push({ ...imageCount, compactRole: 'detail', compactLabel: zh ? '7天图片' : '7d images', explanation: period })
  }
  const unavailable = zh ? '接口未返回此 Key 的完整 Token 明细。' : 'No complete token breakdown was returned for this key.'
  if (tokens === undefined) {
    content.notes!.push(unavailable)
    return
  }
  const rows: NonNullable<UsageLine['breakdown']> = []
  if (breakdown) {
    const { cached, uncached, output } = breakdown
    const input = (cached ?? 0) + (uncached ?? 0)
    if (cached !== undefined || uncached !== undefined) rows.push({ label: zh ? '输入 Token' : 'Input tokens', value: format(input) })
    if (cached !== undefined) {
      rows.push({ label: zh ? '缓存读取' : 'Cache reads', value: format(cached) })
      if (uncached !== undefined) rows.push({ label: zh ? '未缓存输入' : 'Uncached input', value: format(uncached) })
      if (input > 0) rows.push({ label: zh ? '缓存命中率' : 'Cache hit rate', value: (cached / input).toLocaleString(language, { style: 'percent', maximumFractionDigits: 2 }) })
    }
    if (output !== undefined) rows.push({ label: zh ? '输出 Token' : 'Output tokens', value: format(output) })
  }
  content.lines.push({ label: zh ? '此 Key 近 7 天在线 Token' : 'This key: online tokens over 7 days',
    ...compactTokenReading(tokens), value: format(tokens), breakdown: rows,
    detail: breakdown ? undefined : unavailable, explanation: calls === undefined && !imageCount ? period : undefined })
}

export function parseBailian(data: any, language: string, { model, baseUrl }: { model: string; baseUrl: string }): UsageContent {
  const zh = language.startsWith('zh'), format = (value: number) => new Intl.NumberFormat(language).format(value)
  const content: UsageContent = { title: `${bailianBrand(baseUrl, language)} · ${data.plan ? 'Token Plan' : zh ? '密钥用量' : 'Key usage'}`, lines: [], detailGroups: [], notes: [] }
  content.detailGroups!.push({ text: `${zh ? '查询账户' : 'Query account'}: ${data.user.name}` })
  if (data.plan) {
    for (const key of Object.keys(data.usage)) {
      const match = /^per(\d+)(Hour|Day|Week|Month)Percentage$/.exec(key)
      if (!match) continue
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
    const sub = data.subscription, details: string[] = []
    const statuses: Record<string, string> = zh
      ? { VALID: '有效', EXPIRED: '已到期', INVALID: '已失效' }
      : { VALID: 'Valid', EXPIRED: 'Expired', INVALID: 'Invalid' }
    if (typeof sub.status === 'string') details.push(`${zh ? '状态' : 'Status'}: ${Object.hasOwn(statuses, sub.status) ? statuses[sub.status] : sub.status}`)
    if (typeof sub.autoRenewFlag === 'boolean') details.push(`${zh ? '自动续费' : 'Auto-renew'}: ${sub.autoRenewFlag ? (zh ? '开启' : 'On') : (zh ? '关闭' : 'Off')}`)
    const expiry = date(sub.endTime, language)
    if (expiry) details.push(`${zh ? '套餐到期' : 'Plan expires'}: ${expiry}`)
    content.detailGroups!.push({ summary: typeof sub.specCode === 'string' ? sub.specCode : 'Token Plan', text: details.join('\n') })
    if (['EXPIRED', 'INVALID'].includes(sub.status)) content.notice = zh ? '套餐已到期或失效，请核对订阅状态。' : 'The plan has expired or is inactive. Check the subscription.'
    if (!content.lines.length) content.emptyLabel = zh ? '套餐未返回额度数据。' : 'No quota data returned for this plan.'
  } else {
    content.detailGroups!.push({ text: `${zh ? '工作空间' : 'Workspace'}: ${data.keyInfo.workspaceName || data.keyInfo.workspace}` })
    for (const row of data.free ?? []) {
      content.lines.push({ label: `${zh ? '当前模型免费额度' : 'Current model free quota'} · ${model}`, compactRole: 'detail', compactLabel: zh ? '免费' : 'Free', value: format(row.quotaTotal),
        description: row.expiry ? `${zh ? '额度到期' : 'Quota expires'}: ${date(row.expiry, language)}` : undefined })
    }
    if (data.free?.length === 0) content.notes!.push(zh ? '当前模型免费额度未知或不可用。' : 'Current model free quota is unknown or unavailable.')
    if (data.stats) addOverview(content, data.stats, language)
  }
  return content
}
