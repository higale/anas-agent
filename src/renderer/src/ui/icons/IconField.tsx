import { Trash2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { IconChoice } from '@shared/iconAppearance'
import { IconPicker } from './IconPicker'
import { IconPreview } from './IconPreview'
import { notice } from '../notice'

/** Shared resource editor; persistence stays with the enclosing form. */
export function IconField({ value, fallback, children, disabled, onChange, maxImageSize = 128, label, className, clearable = Boolean(value), clearLabel }: {
  value?: IconChoice; fallback?: ReactNode; children?: ReactNode; disabled?: boolean
  maxImageSize?: number; label?: string; className?: string; clearable?: boolean; clearLabel?: string
  onChange(value: IconChoice | undefined): void | Promise<void>
}) {
  const { t } = useTranslation()
  const [pending, setPending] = useState(false)
  async function reset() {
    setPending(true)
    try { await onChange(undefined) }
    catch { notice.error(t('icon_picker.save_failed')) }
    finally { setPending(false) }
  }
  return <div className="ui-corner-host ui-hover-reveal">
    <IconPicker value={value} maxImageSize={maxImageSize} label={label ?? t('icon_picker.icon')} disabled={disabled || pending}
      className={className ?? 'ui-avatar ui-avatar-lg ui-avatar-contain'} onPendingChange={setPending} onChange={onChange}>
      {children ?? <IconPreview value={value} fallback={fallback} size={32} />}
    </IconPicker>
    {clearable && <button type="button" disabled={disabled || pending} aria-label={clearLabel ?? t('common.delete')} data-tooltip={clearLabel}
      className="ui-corner-action ui-hover-reveal-target ui-icon-button ui-icon-button-xs ui-button-danger"
      onClick={() => { void reset() }}><Trash2 size={12} /></button>}
  </div>
}
