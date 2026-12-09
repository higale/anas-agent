import { ResourceLabel } from './ResourceLabel'
import { CheckboxField } from './CheckboxField'

export function CapabilityResourceRow({ name, inactiveReason, label = name, enabled, disabled, onChange }: {
  name: string; inactiveReason?: string
  label?: string; enabled: boolean; disabled?: boolean; onChange(enabled: boolean): void
}) {
  return <div className="ui-field-stack">
    <CheckboxField className="ui-checkbox-field-inline" aria-label={label} checked={enabled} disabled={disabled} onChange={onChange}
      inactiveReason={inactiveReason} label={<ResourceLabel name={name} />} />
  </div>
}
