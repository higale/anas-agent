import { useTranslation } from 'react-i18next'
import { expertSelected, expertSelection, type Expert, type ExpertSelection } from '@shared/expert'
import { CapabilitySection } from './CapabilitySection'
import { ResourceLabel } from './ResourceLabel'
import { CheckboxField } from './CheckboxField'

export function ExpertSelectionEditor({ entries, value, subagent, disabled, onChange }: {
  entries: Expert[]; value?: ExpertSelection; subagent?: boolean; disabled?: boolean; onChange(value: ExpertSelection): void
}) {
  const { t } = useTranslation()
  const selection = expertSelection(value)
  const known = new Set(entries.map(item => item.key!))
  const choices = [...entries.map(item => ({ ...item, id: item.key! })), ...selection.ids.filter(id => !known.has(id)).map(id => ({ id, name: t('capabilities.deleted'), description: '', enabled: false }))]
  const selected = choices.filter(item => expertSelected(selection, item.id))
  return <CapabilitySection label={t('expert.title')} total={choices.length} selected={selected.length} mode={selection.mode} disabled={disabled}
    onChange={mode => onChange({ ...selection, mode })} onSelectionChange={checked => onChange({ mode: 'custom', ids: checked ? choices.map(item => item.id) : [] })}>
    <p className="ui-field-hint">{t(subagent ? 'expert.subagent_hint' : 'expert.project_hint')}</p>
    <div className="ui-grid-auto">{choices.map(item => <CheckboxField key={item.id} aria-label={item.name} label={<ResourceLabel name={item.name} />} checked={expertSelected(selection, item.id)} disabled={disabled}
      tooltip={item.description} inactiveReason={!known.has(item.id) ? t('capabilities.deleted') : item.enabled ? undefined : t('expert.disabled')}
      onChange={checked => onChange({ mode: 'custom', ids: [...selected.filter(other => other.id !== item.id).map(other => other.id), ...(checked ? [item.id] : [])] })} />)}</div>
  </CapabilitySection>
}
