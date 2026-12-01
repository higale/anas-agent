import { createPortal } from 'react-dom'
import { FolderDown, FolderInput } from 'lucide-react'
import { useTranslation } from 'react-i18next'

/** Shared import and directory actions for resource packages. */
export function PackageActions({ resource, destination, disabled, pending, importLabel, onImport, addDirectory, target }: {
  resource: 'skill' | 'tool' | 'subagent' | 'expert'
  destination?: string
  disabled?: boolean
  pending?: boolean
  importLabel: string
  onImport(): void
  addDirectory: { label: string; onClick(): void }
  target?: HTMLElement | null
}) {
  const { t } = useTranslation()
  const importTooltip = destination ? t('settings.package_import_hint', { resource: t(`settings.package_kind_${resource}`), destination }) : t('settings.package_select_directory')
  const values = { resource: t(`settings.package_kind_${resource}`), destination }
  const actions = <>
    <button className="ui-button" type="button" disabled={disabled || !destination} inert={pending} aria-busy={pending || undefined}
      data-tooltip={importTooltip} onClick={pending ? undefined : onImport}>
      <FolderDown size={14} aria-hidden="true" />{importLabel}
    </button>
    <button className="ui-button" type="button" disabled={disabled} inert={pending} aria-busy={pending || undefined}
      data-tooltip={t('settings.package_add_directory_hint', values)} onClick={pending ? undefined : addDirectory.onClick}>
      <FolderInput size={14} aria-hidden="true" />{addDirectory.label}
    </button>
  </>
  return target === undefined ? actions : target ? createPortal(actions, target) : null
}
