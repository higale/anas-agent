import { observeAdaptiveText } from '../adaptiveText'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Gauge, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { normalizeUsageSettings, type UsageContent, type UsageLine, type UsageSettings } from '@shared/usageMeter'
import type { ResolvedModelConfig } from '@shared/types'
import { DetailsPopover } from '../DetailsPopover'
import { StatsDetails, StatsRow } from '../StatsDetails'

// Free-form explanations and localized label/value pairs share the same detail fields.
function DetailText({ text, detail }: { text: string; detail?: boolean }) {
  return text.split('\n').map((line, index) => {
    const pair = /^([^:：]+)(?:: |：)(.+)$/.exec(line)
    return pair ? <StatsRow key={index} label={pair[1]} value={pair[2]} detail={detail} />
      : line && <span key={index} className="ui-muted">{line}</span>
  })
}

function UsageReading({ line, groups }: { line: UsageLine; groups?: string[] }) {
  return <div className="usage-meter-detail">
    <StatsRow label={line.label} value={line.value} />
    {line.breakdown?.map((item, index) => <StatsRow key={index} {...item} detail />)}
    {groups?.map((text, index) => <DetailText key={index} text={text} detail />)}
    {line.description && <DetailText text={line.description} detail />}
    {line.detail && <DetailText text={line.detail} detail />}
    {line.explanation && <DetailText text={line.explanation} detail />}
  </div>
}

export function usageDetails(content: UsageContent, language: string) {
  // Only a unique label can associate a group with a specific reading.
  const byLabel = new Map<string, string[] | undefined>()
  const counts = new Map<string, number>()
  for (const { label, metricId = label } of content.lines) {
    byLabel.set(label, byLabel.has(label) ? undefined : [])
    counts.set(metricId, (counts.get(metricId) ?? 0) + 1)
  }
  const other = []
  for (const group of content.detailGroups ?? []) {
    const matches = group.summary && byLabel.get(group.summary)
    if (matches) matches.push(group.text)
    else other.push(group)
  }
  const readings = content.lines.map((line, index) =>
    <UsageReading key={index} line={line} groups={byLabel.get(line.label)} />)
  const summary = <StatsDetails title={content.title}>
    {readings}
    {!content.lines.length && !content.error && content.emptyLabel && <span>{content.emptyLabel}</span>}
    {other.map(({ summary, text }, index) => <div className="usage-meter-detail" key={index}>
      {summary && <b>{summary}</b>}
      <DetailText text={text} detail={!!summary} />
    </div>)}
    {content.notes?.map((note, index) => <DetailText key={index} text={note} />)}
    {content.notice && <span className="usage-meter-message">{content.notice}</span>}
    {content.error && <span className="usage-meter-message usage-meter-error">{content.error}</span>}
    {content.updatedAt !== undefined && <div className="usage-meter-updated">
      <StatsRow label={language.startsWith('zh') ? '更新于' : 'Updated'} value={new Date(content.updatedAt).toLocaleString(language)} />
    </div>}
  </StatsDetails>
  const lines = content.lines.map((line, index) => {
    const groups = byLabel.get(line.label)
    // Keep the pin with the metric across refreshes. Remount ambiguous rows if their contents change.
    const id = line.metricId ?? line.label
    const key = counts.get(id) === 1 ? id : JSON.stringify([line, index])
    const card = line.detail || line.breakdown?.length || line.explanation || groups?.length
      ? <StatsDetails title={content.title}>{readings[index]}</StatsDetails>
      : undefined
    return { key, card }
  })
  return { summary, lines }
}

function readingItems(values: string[]) {
  return values.map((value, index) => (
    <span key={index}>{index > 0 && <span aria-hidden="true"> · </span>}{value}</span>
  ))
}

function reading(line: UsageLine) {
  const label = line.compactLabel === 'CNY' ? '￥' : line.compactLabel
  const value = line.compactValue ?? line.value
  return label ? `${label} ${value}` : value
}

function compactReadings(lines: UsageLine[]) {
  const quotas = lines.filter(line => !line.compactRole || line.compactRole === 'optionalQuota')
  const balances = lines.filter(line => line.compactRole === 'balance').map(reading)
  if (quotas.length) {
    const values = quotas.map(line => line.compactValue ?? line.value)
    const required = values.filter((_, index) => !quotas[index].compactRole)
    const canOmitQuota = required.length > 0 && required.length < values.length
    return {
      full: [...balances, ...values],
      medium: balances.length && canOmitQuota ? values : undefined,
      short: canOmitQuota ? required : balances.length ? values : undefined,
      labelled: [...balances, ...quotas.map(reading)]
    }
  }

  // A key cap can stand in for an unavailable wallet only with its own label.
  const remaining = balances.length ? balances : lines.filter(line => line.compactRole === 'limit').map(reading)
  const spend = lines.flatMap(line => {
    if (line.compactRole === 'spend') return [reading(line)]
    const item = line.breakdown?.find(row => row.compactSpendLabel)
    return item ? [`${item.compactSpendLabel} ${item.value}`] : []
  })
  const used = spend.length ? spend : lines.filter(line => line.compactRole === 'tokens').map(reading)
  return { full: [...remaining, ...used], short: remaining.length && used.length ? remaining : undefined }
}

export function UsageMeterContent({ content, language, compact, busy, onRefresh, onToggle, onSettings }: {
  content: UsageContent; language: string; compact: boolean; busy?: boolean; onRefresh(): void; onToggle(): void; onSettings(): void
}) {
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => root.current ? observeAdaptiveText(root.current) : undefined, [content, compact])
  const details = useMemo(() => usageDetails(content, language), [content, language])
  const zh = language.startsWith('zh')
  const toggle = compact ? (zh ? '展开用量详情' : 'Show usage details') : (zh ? '收起用量详情' : 'Collapse usage details')
  const status = [content.notice, content.error].filter(Boolean).join('\n')
  const { full: readings, medium, short, labelled = readings } = compact ? compactReadings(content.lines)
    : { full: content.lines.map(line => `${line.label} ${line.value}`), short: undefined, medium: undefined }
  const shortest = short && <span data-short-text className="usage-meter-readings">{readingItems(short)}</span>
  const empty = content.lines.length ? (zh ? '查看用量' : 'View usage') : content.emptyLabel || (zh ? '暂无用量数据' : 'Usage unavailable')
  const refreshButton = <button type="button" className="ui-tool-button ui-tool-button-small usage-meter-refresh" disabled={busy} onClick={onRefresh}
    data-tooltip={zh ? '立即刷新' : 'Refresh now'} aria-label={zh ? '立即刷新' : 'Refresh now'}>
    {compact && <Gauge size={16} className="usage-meter-indicator" aria-hidden="true" />}
    <RefreshCw size={14} className={`${compact ? 'usage-meter-refresh-icon' : ''}${busy ? ' agent-spin' : ''}`} />
  </button>
  return <div ref={root} className="ui-stack ui-stack-tight">
    <header className={`ui-row-between usage-meter-header${compact ? ' ui-row-tight' : ''}`}>
      {compact && refreshButton}
      <DetailsPopover className="usage-meter-summary ui-row ui-row-tight ui-truncate" previewOnFocus previewGroup={root}
        label={content.title} ariaLabel={[content.title, ...labelled, !readings.length && empty, status].filter(Boolean).join(' · ')}
        text={details.summary}>
        {!compact ? content.title : !readings.length ? empty
          : short
            ? <span className="ui-numeric ui-adaptive-text">
                <span data-full-text>{readings.join(' · ')}</span>
                {medium ? <span data-short-text className="ui-adaptive-text">
                  <span data-full-text>{medium.join(' · ')}</span>
                  {shortest}
                </span> : shortest}
              </span>
            : <span className="ui-numeric usage-meter-readings">{readingItems(readings)}</span>}
        {compact && status && <span role="status" aria-label={status}>!</span>}
      </DetailsPopover>
      <span className="ui-row ui-row-tight">
        {!compact && refreshButton}
        <button type="button" className="ui-tool-button ui-tool-button-small" onClick={onToggle} data-tooltip={toggle} aria-label={toggle} aria-expanded={!compact}>
          {compact ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      </span>
    </header>
    {!compact && <>
      {content.lines.map((line, index) => {
        const reading = <>
          <span className="ui-row-between ui-muted"><span>{line.label}</span><span className="ui-numeric">{line.value}</span></span>
          {line.progress !== undefined && <progress aria-label={line.label} max={1} value={line.progress} />}
          {line.description && <small className="ui-field-hint">{line.description}</small>}
        </>
        const { key, card } = details.lines[index]
        return <section key={key}>{card
          ? <DetailsPopover className="usage-meter-line" side="right" previewOnFocus previewGroup={root}
              label={line.label} ariaLabel={`${line.label} ${line.value}`}
              text={card}>
              {reading}
            </DetailsPopover>
          : reading}</section>
      })}
      {!content.lines.length && !content.error && <p className="ui-field-hint">{content.emptyLabel}</p>}
      {content.notes?.map((note, index) => <small key={index} className="ui-field-hint">{note}</small>)}
      {status && <p className="ui-field-hint" role="status">{status}</p>}
    </>}
    {content.configurationRequired && <button type="button" className="ui-button" onClick={onSettings}>{zh ? '配置' : 'Configure'}</button>}
  </div>
}

export function UsageMeter({ model, usage, active, onSettings, onDisplayMode }: {
  model?: ResolvedModelConfig; usage?: UsageSettings; active: boolean; onSettings(): void; onDisplayMode(mode: 'compact' | 'detailed'): Promise<void>
}) {
  const { i18n, t } = useTranslation()
  const { displayMode, ...settings } = normalizeUsageSettings(usage, model?.baseUrl ?? '')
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
  return <section className="usage-meter" aria-label={t('usage.title')} aria-busy={state.busy}>
    <UsageMeterContent content={content ?? { title: t('usage.title'), lines: [], emptyLabel: t('common.loading') }} language={i18n.language}
      compact={displayMode === 'compact'} busy={state.busy} onRefresh={() => refresh.current()}
      onToggle={() => { void onDisplayMode(displayMode === 'compact' ? 'detailed' : 'compact').catch(() => setState({ identity, busy: false, content: { title: latest.current.t('usage.title'), lines: [], error: latest.current.t('usage.failed') } })) }} onSettings={onSettings} />
  </section>
}
