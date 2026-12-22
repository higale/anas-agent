import { Database, Timer } from 'lucide-react'
import { useRef, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentTurnStats } from '@shared/agentTypes'
import { DetailsPopover } from '../DetailsPopover'
import { StatsDetails, StatsRow } from '../StatsDetails'
import { tokenCount, tokenUsageDetails } from '../tokenUsage'

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 })
const duration = (ms: number) => ms < 100 ? `${Math.round(ms)} ms` : `${Number((ms / 1000).toFixed(ms < 1000 ? 2 : 1))} s`

interface ReadingProps {
  stats: AgentTurnStats
  previewGroup: RefObject<HTMLDivElement | null>
}

function Usage({ stats, usage, previewGroup }: ReadingProps & { usage: NonNullable<AgentTurnStats['usage']> }) {
  const { t } = useTranslation()
  const { hitRate, rows } = tokenUsageDetails(t, usage)
  const partial = stats.usageCalls < stats.modelCalls
  const total = `${partial ? '≥' + tokenCount(usage.totalTokens) : compact.format(usage.totalTokens)} tok`
  const label = t('chat.turn_usage')
  const cache = !partial && hitRate && t('chat.turn_cache', { rate: hitRate })
  return <DetailsPopover className="composer-stat" previewGroup={previewGroup} label={label} ariaLabel={[label, total, cache].filter(Boolean).join(' · ')}
    text={<StatsDetails title={label} value={`${tokenCount(usage.totalTokens)} tok`}>
      {partial && <span>{t('chat.turn_partial', { reported: stats.usageCalls, total: stats.modelCalls })}</span>}
      {cache && hitRate && <StatsRow label={t('chat.turn_hit_rate')} value={hitRate} />}
      {rows.map(([name, value, detail]) => value !== undefined &&
        <StatsRow key={name} label={name} value={tokenCount(value)} detail={detail} />)}
    </StatsDetails>}>
    <Database size={14} aria-hidden="true" /><span className="ui-truncate">{total}</span>
    {cache && <span className="composer-stat-cache ui-truncate">· {cache}</span>}
  </DetailsPopover>
}

function Readings({ stats, previewGroup }: ReadingProps) {
  const { t } = useTranslation()
  const { modelCalls, modelMs, averageFirstTokenMs, tokensPerSecond, toolCalls, toolMs, usage } = stats
  const first = averageFirstTokenMs === undefined ? undefined : duration(averageFirstTokenMs)
  const speed = tokensPerSecond === undefined ? undefined : `${Number(tokensPerSecond.toFixed(1))} tok/s`
  const label = t('chat.turn_performance')
  const rounds = t('chat.turn_calls', { count: modelCalls })
  const summary = [first, speed].filter(Boolean).join(' · ') || rounds
  return <>
    <DetailsPopover className="composer-stat" previewGroup={previewGroup} label={label} ariaLabel={`${label} · ${summary}`}
      text={<StatsDetails title={label} value={rounds}>
        <StatsRow label={t('chat.turn_model_time')} value={duration(modelMs)} />
        {toolCalls > 0 && <StatsRow label={t('chat.turn_tools', { count: toolCalls })} value={duration(toolMs)} />}
        {first && <StatsRow label={t('chat.turn_ttft')} value={first} />}
        {speed && <StatsRow label={t('chat.turn_tps')} value={speed} />}
      </StatsDetails>}>
      <Timer size={15} aria-hidden="true" /><span className="ui-truncate">{summary}</span>
    </DetailsPopover>
    {usage && <Usage stats={stats} usage={usage} previewGroup={previewGroup} />}
  </>
}

export function ComposerTurnStats({ stats, pending = false }: { stats?: AgentTurnStats; pending?: boolean }) {
  const { t } = useTranslation()
  const group = useRef<HTMLDivElement>(null)
  return <div className="composer-stats" ref={group} aria-busy={pending} inert={pending && !!stats}>
    {stats ? <Readings key={pending ? null : stats.runId} stats={stats} previewGroup={group} />
      : pending && <span className="composer-stat" role="status">
        <Timer size={15} aria-hidden="true" />{t('chat.turn_pending')}
      </span>}
  </div>
}
