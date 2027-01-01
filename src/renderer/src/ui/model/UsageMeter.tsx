/// <reference lib="es2023.intl" />
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Gauge, LoaderCircle, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { IconFields } from '@shared/iconAppearance'
import { normalizeUsageSettings, type UsageContent, type UsageLine } from '@shared/usageMeter'
import type { ModelProviderConfig, ResolvedModelConfig } from '@shared/types'
import { observeAdaptiveText } from '../adaptiveText'
import { DetailsPopover } from '../DetailsPopover'
import { StatsDetails, StatsRow } from '../StatsDetails'
import { ProviderIcon } from './ProviderIcon'

const plainAmount = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2, useGrouping: false })
const groupedAmount = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

// Only format money in the sidebar. Keep currency prefixes and the two
// amounts of a remaining / limit pair separate from labels and time windows.
function sidebarAmount(value: string) {
  return value.split(' / ').map(part => {
    const match = /^([^\d]*)(\d+(?:,\d{3})*(?:\.\d+)?(?:e[+-]?\d+)?)$/i.exec(part)
    if (!match) return part
    const [, prefix, amount] = match
    const format = amount.includes(',') ? groupedAmount : plainAmount
    // Intl accepts decimal strings directly, without losing digits to a Number conversion.
    const raw = amount.replaceAll(',', '') as `${number}`
    const rounded = format.format(raw)
    // A tiny balance or debt is different from an exhausted account.
    if (rounded === '0' && Number(raw) > 0) return (prefix.includes('-') ? '>' : '<') + prefix + '0.01'
    return prefix + rounded
  }).join(' / ')
}

function reading(line: UsageLine) {
  const label = line.compactLabel === 'CNY' ? '￥' : line.compactLabel
  const raw = line.compactValue ?? line.value
  const value = line.compactRole === 'balance' || line.compactRole === 'limit' || line.compactRole === 'spend'
    ? sidebarAmount(raw) : raw
  return label ? `${label} ${value}` : value
}

function sidebarReadings(lines: UsageLine[], hasRing: boolean, unavailable?: UsageLine): string[] {
  const balances = lines.filter(line => line.compactRole === 'balance').map(reading)
  if (!hasRing && unavailable) {
    const state = unavailable.value
    return balances.length ? [[...balances, state].join(' · '), state] : [reading(unavailable), state]
  }
  if (balances.length > 1) return [balances.join(' · '), ...balances]
  if (hasRing || balances.length) return balances
  // A key limit, an amount without a total or a token count must not look like a subscription percentage.
  const fallback = lines.find(line => !line.compactRole) ?? lines.find(line => line.compactRole === 'limit') ?? lines.find(line => line.compactRole === 'spend')
  if (fallback) return [reading(fallback)]
  for (const line of lines) {
    const spend = line.breakdown?.find(row => row.compactSpendLabel)
    if (spend) return [`${spend.compactSpendLabel} ${sidebarAmount(spend.value)}`]
  }
  const tokens = lines.find(line => line.compactRole === 'tokens')
  return tokens ? [reading(tokens)] : []
}

function quotaTone(line: UsageLine) {
  // A plan may appear only in the details on a PAYG route. Key limits stay neutral.
  if (line.progress === undefined || line.compactRole === 'limit') return
  // Providers often report usage, so a remaining 10% may be represented as 1 - 0.9.
  const remaining = line.progress + Number.EPSILON
  if (remaining < 0.1) return 'danger'
  if (remaining < 0.2) return 'warning'
}

function QuotaRing({ line }: { line: UsageLine }) {
  return <svg className="usage-ring" width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <g data-tone={quotaTone(line)} transform="rotate(-90 10 10)" strokeWidth="1.75">
      <circle cx="10" cy="10" r="9" className="usage-ring-track" />
      <circle cx="10" cy="10" r="9" pathLength="1" stroke="currentColor" strokeDasharray={`${line.progress} 1`} />
    </g>
    <path d="M10 6 14 10 10 14 6 10Z" fill="var(--text-muted)" />
  </svg>
}

type UsageProps = {
  content: UsageContent
  provider?: IconFields
  language: string
  pending?: 'loading' | 'refreshing'
  onRefresh(): void
  onSettings(): void
}

function retryMessage({ content, pending, language }: UsageProps) {
  if (pending === 'refreshing' && content.error) return language.startsWith('zh') ? '正在重新查询…' : 'Retrying…'
}

export function UsageDetails(props: UsageProps) {
  const { content, provider, language, pending, onRefresh, onSettings } = props
  const busy = !!pending
  const retry = retryMessage(props)
  const zh = language.startsWith('zh')
  const refresh = zh ? '立即刷新' : 'Refresh now'
  const actions = <button type="button" className="ui-tool-button ui-tool-button-small usage-meter-refresh" aria-disabled={busy} onClick={busy ? undefined : onRefresh}
    aria-label={refresh} data-tooltip={refresh}>
    <RefreshCw size={14} className={busy ? 'agent-spin' : undefined} />
  </button>
  return <StatsDetails icon={<ProviderIcon {...provider} size={16} />} title={content.title} value={actions}>
    {content.lines.map((line, index) => <div key={index} className="usage-meter-detail" data-tone={quotaTone(line)}>
      <StatsRow label={line.label} value={line.value} />
      {line.progress !== undefined && <progress aria-label={line.label} max={1} value={line.progress} />}
      {line.description && <small className="ui-muted">{line.description}</small>}
      {line.breakdown?.map((row, i) => <StatsRow key={i} label={row.label} value={row.value} detail />)}
    </div>)}
    {!content.lines.length && !content.error && !content.notice && <span>{content.emptyLabel}</span>}
    {content.notes?.map((note, index) => <span key={index} className="ui-muted">{note}</span>)}
    {content.notice && <span className="usage-meter-message">{content.notice}</span>}
    {retry ? <span className="ui-muted" role="status">{retry}</span>
      : content.error && <span className="usage-meter-message usage-meter-error">{content.error}</span>}
    {content.stale && content.updatedAt !== undefined && <StatsRow label={zh ? '缓存时间' : 'Cached at'} value={new Date(content.updatedAt).toLocaleString(language)} />}
    {content.configurationRequired && <button type="button" className="ui-button" onClick={onSettings}>{zh ? '配置' : 'Configure'}</button>}
  </StatsDetails>
}

export function UsageMeterContent(props: UsageProps) {
  const { content, pending } = props
  const root = useRef<HTMLElement>(null)
  useLayoutEffect(() => root.current ? observeAdaptiveText(root.current) : undefined, [content])
  const quota = content.lines.find(line => !line.compactRole && line.progress !== undefined)
  const unavailable = content.lines.find(line => line.planUnavailable)
  const readings = sidebarReadings(content.lines, !!quota, unavailable)
  const retry = retryMessage(props)
  const status = [content.notice, !retry && content.error, unavailable?.value].filter(Boolean).join('\n')
  const label = [content.title, ...content.lines.map(line => `${line.label} ${line.value}`),
    !retry && !content.lines.length && content.emptyLabel, content.notice, retry ?? content.error].filter(Boolean).join(' · ')
  const fallback = pending === 'loading' || (retry && !quota && !readings.length)
    ? <LoaderCircle className="agent-spin" size={20} aria-hidden="true" />
    : !quota && !status && <Gauge size={16} aria-hidden="true" />
  return <section ref={root} className="usage-meter" aria-label={content.title} aria-busy={!!pending}>
    <DetailsPopover className="usage-meter-summary" previewOnFocus interactive
      label={content.title} ariaLabel={label} text={<UsageDetails {...props} />}>
      {readings.length ? <span className="ui-numeric ui-adaptive-text">
        {readings.map((text, index) => <span key={index} data-full-text>{text}</span>)}
        <span data-short-text>{fallback}</span>
      </span> : fallback}
      {quota && <QuotaRing line={quota} />}
      {status && <span role="status" aria-label={status}>!</span>}
    </DetailsPopover>
  </section>
}

export function UsageMeter({ model, provider, active, onSettings }: {
  model?: ResolvedModelConfig; provider?: ModelProviderConfig; active: boolean; onSettings(): void
}) {
  const { i18n, t } = useTranslation()
  const settings = normalizeUsageSettings(provider?.usage, model?.baseUrl ?? '')
  const enabled = active && settings.enabled
  const identity = JSON.stringify([model?.id, model?.baseUrl, model?.apiKey, model?.model, settings])
  const latest = useRef({ t, language: i18n.language })
  latest.current = { t, language: i18n.language }
  const redraw = useRef<() => void>(() => {})
  const [state, setState] = useState<{ identity: string; content?: UsageContent | null; busy: boolean }>({ identity, busy: false })
  const refresh = useRef<() => void>(() => {})
  useEffect(() => {
    let disposed = false, pending = false
    async function read(force = false, presentationOnly = false) {
      if (!enabled || !model?.id || pending || document.visibilityState === 'hidden') return
      pending = true
      setState(old => ({ identity, content: old.identity === identity ? old.content : undefined, busy: true }))
      try {
        const language = latest.current.language
        let content = await window.gale.usage.read(model.id, force, presentationOnly)
        if (language !== latest.current.language && !disposed) content = await window.gale.usage.read(model.id, false, true)
        if (!disposed) setState({ identity, content, busy: false })
      } catch {
        if (!disposed) setState({ identity, content: { title: latest.current.t('usage.title'), lines: [], error: latest.current.t('usage.failed') }, busy: false })
      } finally { pending = false }
    }
    refresh.current = () => { void read(true) }
    redraw.current = () => { void read(false, true) }
    const shown = () => { void read() }
    shown()
    const timer = window.setInterval(shown, 60_000)
    document.addEventListener('visibilitychange', shown)
    return () => { disposed = true; clearInterval(timer); document.removeEventListener('visibilitychange', shown) }
  }, [identity, enabled, model?.id])
  useEffect(() => { redraw.current() }, [i18n.language])
  if (!enabled) return null
  const content = state.identity === identity ? state.content : undefined
  if (content === null) return null
  const pending = content === undefined ? 'loading' : state.busy ? 'refreshing' : undefined
  return <UsageMeterContent key={model?.id} provider={provider} content={content ?? { title: t('usage.title'), lines: [], emptyLabel: t('common.loading') }}
    language={i18n.language} pending={pending} onRefresh={() => refresh.current()} onSettings={onSettings} />
}
