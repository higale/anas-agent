import { useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Settings } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { manualUsageBaseUrl, manualUsageQueries, normalizeUsageSettings, usageEndpoint, type UsageSettings } from '@shared/usageMeter'
import { SegmentedControl } from '../SegmentedControl'
import { CheckboxField } from '../CheckboxField'

const credentialForms = {
  tencent: {
    fields: [['tencentSecretId', 'SecretId'], ['tencentSecretKey', 'SecretKey']],
    balanceKey: 'tencentShowBalance', help: 'usage.tencent_help', balanceHelp: 'usage.tencent_balance_help'
  },
  volcengine: {
    fields: [['volcengineAccessKeyId', 'AccessKeyID'], ['volcengineSecretAccessKey', 'SecretAccessKey']],
    balanceKey: 'volcengineShowBalance', help: 'usage.volcengine_help', balanceHelp: 'usage.volcengine_balance_help'
  },
  bailian: {
    fields: [['bailianAccessKeyId', 'AccessKey ID'], ['bailianAccessKeySecret', 'AccessKey Secret']],
    balanceKey: 'bailianShowBalance', help: 'usage.bailian_help', balanceHelp: 'usage.balance_help'
  }
} as const

export function UsageSettingsField({ baseUrl, value, onChange }: {
  baseUrl: string; value: UsageSettings; onChange(value: UsageSettings): void
}) {
  const { t } = useTranslation()
  const settings = normalizeUsageSettings(value, baseUrl)
  const endpoint = usageEndpoint(baseUrl, settings.glmQuery)
  const manual = !endpoint && !!manualUsageBaseUrl(baseUrl)
  const configured = !!endpoint || settings.manualQuery !== 'none'
  const [draft, setDraft] = useState<UsageSettings>()
  const [visible, setVisible] = useState<string>()
  const provider = endpoint?.provider
  const form = provider === 'tencent' || provider === 'volcengine' || provider === 'bailian' ? credentialForms[provider] : undefined
  const extra = manual || endpoint?.glmQuerySelectable || form
  const help = manual ? 'usage.manual_help' : form?.help ?? 'usage.glm_help'
  function save(changes: UsageSettings) {
    const enabled = changes.manualQuery === settings.manualQuery ? settings.enabled : changes.manualQuery !== 'none'
    onChange({ ...changes, enabled })
    setDraft(undefined)
  }
  return <span className="ui-row usage-settings-actions">
    <CheckboxField checked={settings.enabled} disabled={!configured} label={t('usage.show')}
      tooltip={configured ? undefined : t(manual ? 'usage.choose_query' : 'usage.unsupported')}
      onChange={enabled => onChange({ ...settings, enabled })} />
    {extra && <button type="button" className="ui-tool-button" aria-label={t('usage.settings')} title={t('usage.settings')}
      onClick={() => { setVisible(undefined); setDraft({ ...settings }) }}><Settings size={16} /></button>}
    {extra && draft && <Dialog.Root open onOpenChange={open => { if (!open) setDraft(undefined) }}>
      <Dialog.Portal><Dialog.Overlay className="ui-backdrop" />
        <Dialog.Content className="ui-dialog ui-dialog-medium ui-dialog-font-scaled ui-dialog-centered ui-dialog-fixed-footer ui-popover"
          onPointerDownOutside={event => event.preventDefault()}>
          <header className="ui-dialog-header-group">
            <Dialog.Title>{t('usage.settings')}</Dialog.Title>
          </header>
          <div className="ui-dialog-body ui-form-section">
            <Dialog.Description asChild>
              <div className="ui-dialog-description ui-field-stack">
                {t(help).split('\n').map(paragraph => <div key={paragraph}>{paragraph}</div>)}
              </div>
            </Dialog.Description>
            {manual ? <SegmentedControl<UsageSettings['manualQuery']> ariaLabel={t('usage.query_type')}
              value={draft.manualQuery} onChange={manualQuery => setDraft({ ...draft, manualQuery })}
              options={[{ value: 'none', label: t('usage.no_query') }, ...manualUsageQueries]} />
            : !form ? <SegmentedControl<UsageSettings['glmQuery']> ariaLabel={t('usage.settings')}
              value={draft.glmQuery} onChange={glmQuery => setDraft({ ...draft, glmQuery })}
              options={[{ value: 'balance', label: t('usage.account_balance') }, { value: 'plan', label: 'Coding Plan' }]} /> : <>
              {form.fields.map(([key, label]) => <label className="ui-field-stack" key={key}>
                <span>{label}</span><input className="ui-input" value={draft[key]} maxLength={256}
                  type={key.endsWith('Id') || visible === key ? 'text' : 'password'} autoComplete="off" spellCheck={false}
                  onFocus={() => setVisible(key)} onBlur={() => setVisible(undefined)}
                  onChange={event => setDraft({ ...draft, [key]: event.target.value })} />
              </label>)}
              <CheckboxField label={t('usage.show_balance')} checked={draft[form.balanceKey]}
                tooltip={t(form.balanceHelp)}
                onChange={showBalance => setDraft({ ...draft, [form.balanceKey]: showBalance })} />
            </>}
          </div>
          <footer className="ui-dialog-footer">
            <button type="button" className="ui-button" onClick={() => setDraft(undefined)}>{t('common.cancel')}</button>
            <button type="button" className="ui-button ui-button-primary" onClick={() => save(draft)}>{t('common.save')}</button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>}
  </span>
}
