import { useId, type ReactNode } from 'react'
import { CapabilityGroupActions } from './CapabilityGroupActions'
import { CapabilityModeControl, type CapabilityModeControlProps } from './CapabilityModeControl'

/** Inner resource groups remain visible whenever their top-level capability section is open. */
export function CapabilityResourceGroup({ label, labelContent, ariaLabel = label, count, actions, divider = false, tooltip, inactiveReason, onSelectionChange, allSelected = false, selectionDisabled, sourceMode, children }: {
  label: string
  labelContent?: ReactNode
  ariaLabel?: string
  count: ReactNode
  actions?: ReactNode
  divider?: boolean
  tooltip?: string
  inactiveReason?: string
  onSelectionChange?(checked: boolean): void
  allSelected?: boolean
  selectionDisabled?: boolean
  sourceMode?: Omit<CapabilityModeControlProps, 'ariaLabel' | 'embedded'>
  children: ReactNode
}) {
  const reasonId = useId()
  return <section className={`ui-form-section ui-capability-resource-group${divider ? ' ui-capability-resource-group-divider' : ''}`} aria-label={ariaLabel} aria-describedby={inactiveReason ? reasonId : undefined}>
    {inactiveReason && <span id={reasonId} hidden>{inactiveReason}</span>}
    <div className="ui-form-row ui-form-row-inline">
      <div className="ui-row ui-capability-source-heading">
        {labelContent ?? <span className={`ui-truncate${inactiveReason ? ' ui-resource-unavailable' : ''}`} data-tooltip={[inactiveReason, tooltip].filter(Boolean).join('\n') || undefined}>{label}</span>}<small>{count}</small>
        {onSelectionChange && <CapabilityGroupActions allSelected={allSelected} disabled={selectionDisabled} onChange={onSelectionChange} />}
        {sourceMode && <CapabilityModeControl {...sourceMode} ariaLabel={ariaLabel} embedded />}
      </div>
      {actions && <div className="ui-row">{actions}</div>}
    </div>
    <div className="ui-form-section">{children}</div>
  </section>
}
