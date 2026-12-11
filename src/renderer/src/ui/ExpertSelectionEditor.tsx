import { useTranslation } from 'react-i18next'
import { expertLoadMode, expertLoadModes, expertSelection, type Expert, type ExpertSelection } from '@shared/expert'
import { SegmentedControl } from './SegmentedControl'
import { CapabilitySection } from './CapabilitySection'
import { ResourceLabel } from './ResourceLabel'
import { CheckboxField } from './CheckboxField'

export function ExpertSelectionEditor({ entries, value, subagent, disabled, onChange }: {
  entries: Expert[]; value?: ExpertSelection; subagent?: boolean; disabled?: boolean; onChange(value: ExpertSelection): void
}) {
  const { t } = useTranslation()
  const selection = expertSelection(value)
  const known = new Set(entries.map(item => item.key!))
  const choices = [...entries.map(item => ({ ...item, id: item.key! })), ...selection.ids.filter(id => !known.has(id)).map(id => ({ id, name: t('capabilities.deleted'), enabled: false, defaultLoadMode: undefined }))]
  const selected = choices.filter(item => expertLoadMode(selection, item.id, item.defaultLoadMode) !== 'off')
  return <CapabilitySection label={t('expert.title')} total={choices.length} selected={selected.length} mode={selection.mode} disabled={disabled}
    onChange={mode => onChange({ ...selection, mode })} onSelectionChange={checked => onChange({ ...selection, mode: 'custom', ids: checked ? choices.map(item => item.id) : [] })}>
    <p className="ui-field-hint">{t(subagent ? 'expert.subagent_hint' : 'expert.project_hint')}</p>
    {!subagent ? <div className="ui-form-section">{choices.map(item => <div key={item.id} className="ui-form-row ui-form-row-inline">
      <ResourceLabel name={item.name} />
      <SegmentedControl embedded itemWidth="content" ariaLabel={item.name} value={expertLoadMode(selection, item.id, item.defaultLoadMode)} disabled={disabled}
        options={expertLoadModes.map(value => ({ value, label: t(`expert.mode_${value}`) }))}
        onChange={mode => onChange({ ...selection, mode: 'custom',
          ids: [...selection.ids.filter(id => id !== item.id), ...(mode === 'off' ? [] : [item.id])],
          lifecycles: { ...selection.lifecycles, ...(mode === 'off' ? {} : { [item.id]: mode }) } })} />
      {(!known.has(item.id) || !item.enabled) && <small className="ui-field-hint">{t(!known.has(item.id) ? 'capabilities.deleted' : 'expert.disabled')}</small>}
    </div>)}</div> : <div className="ui-grid-auto">{choices.map(item => <CheckboxField key={item.id} aria-label={item.name} label={<ResourceLabel name={item.name} />} checked={expertLoadMode(selection, item.id, item.defaultLoadMode) !== 'off'} disabled={disabled}
      inactiveReason={!known.has(item.id) ? t('capabilities.deleted') : item.enabled ? undefined : t('expert.disabled')}
      onChange={checked => onChange({ mode: 'custom', ids: [...selected.filter(other => other.id !== item.id).map(other => other.id), ...(checked ? [item.id] : [])] })} />)}</div>}
  </CapabilitySection>
}
