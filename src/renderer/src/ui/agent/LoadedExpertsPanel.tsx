import { useEffect, useRef, useState } from 'react'
import { RefreshCw, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ConversationExpertsApi } from '@shared/conversationExperts'
import { contentServices } from '../panels/contentServices'
import { panelError } from '../panels/panelError'
import { usePanelReady, usePanelScroll } from './PanelViewState'
import { IconPreview } from '../icons/IconPreview'
import { ExpertIcon } from '../ExpertIcon'

export function LoadedExpertsPanel({ threadId, visible = true }: { threadId: string; visible?: boolean }) {
  const { t } = useTranslation()
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<ConversationExpertsApi['list']>>>()
  const [error, setError] = useState(''), [clearing, setClearing] = useState(false), [refresh, setRefresh] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const loaded = Boolean(snapshot)
  const scroll = usePanelScroll(root, Boolean(snapshot))
  usePanelReady(Boolean(snapshot), Boolean(error))
  useEffect(() => {
    if (!visible && loaded) return
    let active = true, timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      try {
        const value = await contentServices().agent.experts.list({ threadId })
        if (active) { setSnapshot(value); setError('') }
      } catch (reason) { if (active) setError(panelError(reason, t)) }
      finally { if (active && visible) timer = setTimeout(() => { void read() }, 2000) }
    }
    void read()
    return () => { active = false; clearTimeout(timer) }
  }, [threadId, visible, refresh, t, loaded])
  async function clear(key?: string) {
    setClearing(true)
    try { await contentServices().agent.experts.clear({ threadId, key }); setRefresh(value => value + 1) }
    catch (reason) { setError(panelError(reason, t)) }
    finally { setClearing(false) }
  }
  const disabled = clearing || snapshot?.busy || Boolean(error)
  return <div ref={root} className="process-list-panel" onScroll={scroll} aria-label={t('agent.loaded_experts')}>
    <div className="ui-row">
      <span className="ui-field-hint">{t(snapshot?.busy ? 'expert.sessions_busy' : 'expert.sessions_hint')}</span>
      <button type="button" className="ui-tool-button ui-tool-button-square ui-push-end" aria-label={t('common.refresh')}
        disabled={clearing} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={16} /></button>
      <button type="button" className="ui-button" disabled={disabled || !snapshot?.experts.length} onClick={() => void clear()}>{t('expert.clear_all')}</button>
    </div>
    {error && <p role="alert" className="ui-status-danger">{error}</p>}
    {!snapshot && !error && <p role="status">{t('common.loading')}</p>}
    {snapshot?.experts.length === 0 && <p role="status">{t('expert.sessions_empty')}</p>}
    {snapshot?.experts.map(expert => <section key={expert.key} className="process-list-call">
      <div className="ui-row">
        <IconPreview value={expert.iconChoice} fallback={<ExpertIcon size={16} />} size={16} />
        <strong className="ui-truncate">{expert.name}</strong>
        <button type="button" className="ui-tool-button ui-tool-button-square ui-push-end" disabled={disabled}
          aria-label={t('expert.clear_one', { name: expert.name })} data-tooltip={t('expert.clear_one', { name: expert.name })}
          onClick={() => void clear(expert.key)}><X size={16} /></button>
      </div>
      <p className="ui-field-hint">{t(`expert.mode_${expert.mode}`)}</p>
      {expert.errors.length > 0 && <details className="ui-status-danger"><summary>{t('expert.sessions_error')}</summary><pre>{expert.errors.join('\n')}</pre></details>}
    </section>)}
  </div>
}
