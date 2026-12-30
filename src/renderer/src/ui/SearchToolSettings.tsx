import { createContext, useState, type RefObject } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Settings } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { isSearchTool, searchEngines, searchToolConfig, type SearchToolConfig, type SearchToolId,
  type SearchToolSnapshot, type SearchTestResult } from '@shared/searchTools'
import { ProviderWebsite } from './model/ProviderWebsite'
import { ApiKeyInput } from './ApiKeyInput'
import { networkToolList, publishSearchTools, refreshSearchTools, useSearchToolSnapshot } from './searchToolSnapshot'
import { CheckboxField } from './CheckboxField'

export const SearchSettingsNavigation = createContext<{ open(): void; revealNetwork: RefObject<boolean> } | null>(null)

export function useSearchToolSettings(showAll: boolean) {
  const { t } = useTranslation()
  const state = useSearchToolSnapshot()
  const failed = state === 'failed'
  const snapshot = failed ? undefined : state
  const [editing, setEditing] = useState<SearchToolId>()

  function title(id: SearchToolId) {
    return t('search.settings', { name: id === 'baidu_search' ? t('search.baidu') : searchEngines[id].name })
  }

  function entry(id: string) {
    if (!isSearchTool(id)) return
    const disabled = snapshot && !searchToolConfig(snapshot.tools, id).enabled
    const issue = snapshot?.issues[id]
    const reason = failed ? t('search.load_failed') : disabled ? t('capabilities.globally_disabled') : issue ? t(`search.${issue}`) : undefined
    const label = title(id)
    return {
      reason, disabled,
      button: <button type="button" className="ui-tool-button" aria-label={label} data-tooltip={failed ? t('common.retry') : label}
        disabled={!snapshot && !failed} onClick={async () => {
          if (snapshot || await refreshSearchTools()) setEditing(id)
        }}><Settings size={16} /></button>
    }
  }
  return {
    entry,
    ...networkToolList(snapshot, showAll || failed),
    dialog: editing && <SearchSettingsDialog id={editing} title={title(editing)} config={searchToolConfig(snapshot?.tools, editing)}
      onClose={() => setEditing(undefined)} onSave={data => { publishSearchTools(data); setEditing(undefined) }} />
  }
}

function SearchSettingsDialog({ id, title, config, onClose, onSave }: {
  id: SearchToolId
  title: string
  config: SearchToolConfig
  onClose(): void
  onSave(data: SearchToolSnapshot): void
}) {
  const { t } = useTranslation()
  const engine = searchEngines[id]
  const [draft, setDraft] = useState(config)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [message, setMessage] = useState<{ text: string; failed: boolean }>()
  function update(value: Partial<SearchToolConfig>) {
    setMessage(undefined)
    setDraft(current => ({ ...current, ...value }))
  }
  async function test() {
    setTesting(true)
    setMessage(undefined)
    try {
      const result: SearchTestResult = await window.gale.config.testSearchTool(id, draft)
      setMessage('error' in result ? { text: t(`search.${result.error}`), failed: true }
        : { text: t('search.success', { count: result.count }), failed: false })
    } catch { setMessage({ text: t('search.network'), failed: true }) }
    finally { setTesting(false) }
  }
  async function save() {
    setSaving(true)
    try {
      onSave(await window.gale.config.saveSearchTool(id, draft))
    } catch {
      setMessage({ text: t('chat.failed_save_settings'), failed: true })
      setSaving(false)
    }
  }
  return <Dialog.Root open onOpenChange={open => { if (!open && !saving) onClose() }}>
    <Dialog.Portal><Dialog.Overlay className="ui-backdrop" />
      <Dialog.Content className="ui-dialog ui-dialog-medium ui-dialog-font-scaled ui-dialog-centered ui-dialog-fixed-footer ui-popover"
        onPointerDownOutside={event => event.preventDefault()}>
        <header className="ui-dialog-header-group ui-row-between">
          <Dialog.Title className="ui-dialog-title">{title}</Dialog.Title>
          <div className="ui-row ui-row-lg">
            <CheckboxField className="ui-checkbox-field-inline" label={t('settings.enabled')} checked={draft.enabled}
              disabled={saving || testing} onChange={enabled => update({ enabled })} />
            <ProviderWebsite website={engine.website} />
          </div>
        </header>
        <div className="ui-dialog-body ui-form-section">
          <Dialog.Description className="ui-dialog-description">{t('search.scope')}</Dialog.Description>
          <fieldset className="ui-form-section" disabled={saving || testing}>
            {engine.auth === 'instance' ? <label className="ui-field-stack">
              <span>{t('settings.base_url')}</span>
              <input className="ui-input" value={draft.baseUrl ?? ''} placeholder="https://searx.example.org"
                onChange={event => update({ baseUrl: event.target.value })} />
              <small className="ui-field-hint">{t('search.instance')}</small>
            </label> : <div className="ui-field-stack">
              <span>{t('settings.api_key')}</span>
              <ApiKeyInput value={draft.apiKey ?? ''} commitMode="change" onChange={apiKey => update({ apiKey })}
                placeholder={engine.auth === 'required' ? t('search.required') : undefined} />
              {engine.auth === 'optional' && <small className="ui-field-hint">{t('search.keyless')}</small>}
            </div>}
          </fieldset>
          {message && <div role="status" className={message.failed ? 'ui-status-warning' : 'ui-field-hint'}>{message.text}</div>}
        </div>
        <footer className="ui-dialog-footer">
          <button type="button" className="ui-button ui-dialog-footer-start" disabled={saving || testing}
            data-tooltip={t('search.test_hint')} onClick={() => void test()}>{t(testing ? 'search.testing' : 'search.test')}</button>
          <button type="button" className="ui-button" disabled={saving} onClick={onClose}>{t('common.cancel')}</button>
          <button type="button" className="ui-button ui-button-primary" disabled={saving || testing} onClick={() => void save()}>{t('common.save')}</button>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
