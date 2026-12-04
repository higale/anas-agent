import { useId, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { UI_ICON_SIZE_SMALL } from './uiConstants'
import { CapabilityGroupActions } from './CapabilityGroupActions'
import { CapabilityModeControl } from './CapabilityModeControl'

export type CapabilityMode = 'all' | 'custom' | 'off'

export function CapabilitySection({ label, selected, total, countSuffix, actions, mode, disabled, onChange, onSelectionChange, allSelected = selected === total, selectionDisabled, lockContent = true, children }: {
  label: string; selected: number; total: number; countSuffix?: ReactNode
  mode: CapabilityMode; disabled?: boolean; onChange(mode: CapabilityMode): void
  actions?: ReactNode; children: ReactNode
  onSelectionChange?(checked: boolean): void
  allSelected?: boolean; selectionDisabled?: boolean
  /** Mixed directory management views apply mode locking to their selection controls. */
  lockContent?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const contentId = useId()
  return <section className="ui-form-section ui-capability-section" aria-label={label}>
    <div className="ui-form-row ui-form-row-inline">
      <div className="ui-row">
        <button className="ui-disclosure-trigger ui-row" type="button" aria-label={label}
          aria-expanded={expanded} aria-controls={contentId} onClick={() => setExpanded(value => !value)}>
          <span>{label}</span><small>{selected}/{total}{countSuffix}</small>
          <ChevronRight className="ui-disclosure-chevron" size={UI_ICON_SIZE_SMALL} aria-hidden="true" />
        </button>
        {mode === 'custom' && onSelectionChange && <CapabilityGroupActions allSelected={allSelected}
          disabled={disabled || (selectionDisabled ?? total === 0)} onChange={onSelectionChange} />}
        {actions && <div className="ui-row">{actions}</div>}
      </div>
      <CapabilityModeControl ariaLabel={label} value={mode} disabled={disabled} onChange={onChange} />
    </div>
    <fieldset className="ui-fieldset" id={contentId} hidden={!expanded} disabled={disabled || lockContent && mode !== 'custom'}>{children}</fieldset>
  </section>
}
