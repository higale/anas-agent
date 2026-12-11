import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { errorDetail } from '@shared/recovery'
import type { GaleApi, McpToolStatus } from '@shared/types'
import { CapabilityGroupActions } from '../CapabilityGroupActions'
import { notice } from '../notice'
import { CheckboxField } from '../CheckboxField'

export type McpRuntimeActions = Pick<GaleApi['mcp'], 'setRunning' | 'setToolsEnabled'>
export function McpRuntimeControls({ id, status, onFlushDraft, actions = window.gale.mcp }: {
  id: string
  status?: McpToolStatus
  onFlushDraft(): Promise<string>
  actions?: McpRuntimeActions
}) {
  const { t } = useTranslation()
  const runtime = status?.servers.find(server => server.id === id)
  const catalog = status?.loaded.find(server => server.id === id)
  const [pendingDisabledTools, setPendingDisabledTools] = useState<string[]>()
  const choicesPending = useRef(false)
  const [pendingAction, setPendingAction] = useState(false)
  const actionPending = useRef(false)
  const disabledTools = pendingDisabledTools ?? runtime?.disabledTools ?? []
  const names = catalog?.toolNames ?? []
  const missingNames = (runtime?.disabledTools ?? []).filter(name => !names.includes(name))
  const displayedNames = [...names, ...missingNames]
  const starting = runtime?.state === 'starting'
  const running = runtime?.state === 'ready'
  async function setRunning(value: boolean) {
    if (actionPending.current) return
    actionPending.current = true
    setPendingAction(true)
    try {
      const savedId = await onFlushDraft()
      await actions.setRunning(savedId, value)
    } catch (error) { notice.error(t('settings.failed_start_mcp'), { description: errorDetail(error) }) }
    finally { actionPending.current = false; setPendingAction(false) }
  }
  async function setTools(names: string[], enabled: boolean) {
    if (choicesPending.current) return
    choicesPending.current = true
    const next = new Set(disabledTools)
    for (const name of names) {
      if (enabled) next.delete(name)
      else next.add(name)
    }
    setPendingDisabledTools([...next])
    try { await actions.setToolsEnabled(id, names, enabled) }
    catch (error) { notice.error(t('settings.failed_save_mcp_tools'), { description: errorDetail(error) }) }
    finally { choicesPending.current = false; setPendingDisabledTools(undefined) }
  }
  return <>
    <div className="ui-row">
      <button type="button" className="ui-button" disabled={running || starting}
        aria-busy={pendingAction || undefined} onClick={() => void setRunning(true)}>{t('settings.mcp_start')}</button>
      <button type="button" className="ui-button" disabled={!runtime || ['idle', 'stopped'].includes(runtime.state)}
        onClick={() => void actions.setRunning(id, false).catch(error => notice.error(t('settings.failed_stop_mcp'), { description: errorDetail(error) }))}>{t('settings.mcp_stop')}</button>
      <span className="ui-muted">{t(starting ? 'settings.mcp_starting' : running ? 'settings.running' : 'settings.mcp_stopped')}</span>
    </div>
    {runtime?.lastError && <p className="ui-status-danger">{runtime.lastError}</p>}
    <div className="ui-field-stack">
      <div className="ui-row">
        <strong>{t('settings.tools_page')}</strong>
        {catalog && <span className="ui-muted">{names.filter(name => !disabledTools.includes(name)).length}/{names.length}</span>}
        {displayedNames.length > 0 && <CapabilityGroupActions allSelected={displayedNames.every(name => !disabledTools.includes(name))}
          busy={Boolean(pendingDisabledTools)} onChange={enabled => void setTools(enabled ? displayedNames : names, enabled)} />}
      </div>
      {names.length === 0 && <div className="ui-muted">{t(catalog ? 'settings.mcp_empty_catalog' : 'settings.mcp_no_catalog')}</div>}
      {displayedNames.length > 0 && <div className="ui-capability-list ui-grid-auto">
        {displayedNames.map(name => <CheckboxField key={name}
          label={<code className="ui-tool-name">{name.replace(`mcp__${id}__`, '')}</code>}
          checked={!disabledTools.includes(name)} aria-disabled={Boolean(pendingDisabledTools) || undefined} aria-busy={Boolean(pendingDisabledTools) || undefined}
          inactiveReason={missingNames.includes(name) ? t('settings.mcp_missing_disabled_tool') : undefined}
          onChange={value => void setTools([name], value)} />)}
      </div>}
    </div>
  </>
}
