import { useTranslation } from 'react-i18next'
import type { ResourceSelectionMode } from '@shared/resourceSelection'
import { SegmentedControl } from './SegmentedControl'

export interface CapabilityModeControlProps {
  ariaLabel: string
  value: ResourceSelectionMode
  disabled?: boolean
  embedded?: boolean
  onChange(mode: ResourceSelectionMode): void
}

export function CapabilityModeControl(props: CapabilityModeControlProps) {
  const { t } = useTranslation()
  return <SegmentedControl {...props} options={(['all', 'custom', 'off'] as const)
    .map(value => ({ value, label: t(`capabilities.${value}`) }))} />
}
