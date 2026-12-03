import { useTranslation } from 'react-i18next'
import type { SubagentConfig } from '@shared/types'
import { isSubagentConfigured, type SubagentSelection } from '@shared/subagentSelection'
import { CapabilitySection } from './CapabilitySection'
import { CapabilityResourceRow } from './CapabilityResource'

export interface SubagentSelectionProps {
  value: SubagentSelection
  definitions: readonly Pick<SubagentConfig, 'id' | 'key' | 'name' | 'description' | 'systemPrompt' | 'enabled' | 'directory'>[]
  onChange(value: SubagentSelection): void
}

export function SubagentSelectionEditor({ value, definitions, onChange, disabled }: SubagentSelectionProps & {
  disabled: boolean
}) {
  const { t } = useTranslation()
  const items = [
    ...definitions.map((definition) => ({ ...definition, id: definition.key!, missing: false, status: !definition.enabled ? 'capabilities.globally_disabled' : isSubagentConfigured(definition) ? undefined : 'capabilities.subagent_incomplete' })),
    ...value.ids.filter((name) => !definitions.some((definition) => definition.key === name))
      .map((name) => ({ id: name, name: t('capabilities.deleted'), description: '', directory: undefined, missing: true, status: 'capabilities.deleted' }))
  ]
  const selected = new Set(value.mode === 'default' ? items.map(item => item.id) : value.mode === 'off' ? [] : value.ids)
  return <div className="ui-form-section ui-form-section-divided">
    <CapabilitySection label={t('settings.capability_subagents')} selected={items.filter(item => selected.has(item.id)).length} total={items.length}
      mode={value.mode === 'default' ? 'all' : value.mode} disabled={disabled}
      onSelectionChange={checked => onChange({ ...value, ids: checked ? items.filter(item => !item.missing || selected.has(item.id)).map(item => item.id) : [] })}
      onChange={mode => onChange({ ...value, mode: mode === 'all' ? 'default' : mode })}>
      <div className="ui-capability-list ui-grid-auto">
        {items.map((item) => <CapabilityResourceRow key={item.id} name={item.name} description={item.description} directory={item.directory}
          inactiveReason={item.status ? t(item.status) : undefined}
          label={item.name} enabled={selected.has(item.id)}
            disabled={disabled || (item.missing && !selected.has(item.id))}
            onChange={enabled => onChange({ mode: 'custom', ids: enabled ? [...new Set([...selected, item.id])] : [...selected].filter(name => name !== item.id) })} />)}
        {!items.length && <small>{t('settings.no_options')}</small>}
      </div>
    </CapabilitySection>
  </div>
}
