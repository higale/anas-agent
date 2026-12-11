import * as Dialog from '@radix-ui/react-dialog'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Pencil, Plus, X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { errorDetail } from '@shared/recovery'
import { isPlatformValue, mapPlatformValue, matchPlatformKey, platformKeys, type PlatformKey, type PlatformValue, type ResourcePlatform } from '@shared/platformValue'
import { CommitTextInput, CommitTextarea } from './CommitTextField'
import { DropdownMenuContent, DropdownMenuRoot, DropdownMenuTrigger } from './DropdownMenuShell'
import { PlatformIcon } from './PlatformIcon'

export function usePlatformSelection<T>(value: PlatformValue<T>, active = false) {
  const [platform, setPlatform] = useState<ResourcePlatform>()
  const [error, setError] = useState<string>()
  const needed = active || isPlatformValue(value)
  useEffect(() => {
    if (!needed) return
    let current = true
    void window.gale.app.getResourcePlatform().then(target => { if (current) { setPlatform(target); setError(undefined) } }, reason => { if (current) setError(errorDetail(reason)) })
    return () => { current = false }
  }, [needed])
  const key = isPlatformValue(value) && platform ? matchPlatformKey(value, platform) : undefined
  const current = isPlatformValue(value) ? key === undefined ? undefined : value.$platform[key] : value
  return { platform, key, current, error }
}

interface FieldProps<T> { value: T; onChange(value: T): void; disabled: boolean; label: string; labelIcon?: ReactNode; actions?: ReactNode; inputActions?: ReactNode }

/** The field owns its input/format; platform branches, draft isolation and preview are shared. */
export function PlatformValueEditor<T>({ label, value, emptyValue, disabled = false, onChange, validate, renderField }: {
  label: string; value: PlatformValue<T>; emptyValue: T; disabled?: boolean
  onChange(value: PlatformValue<T>): void | Promise<void>
  validate?(value: T): void
  renderField(props: FieldProps<T>): ReactNode
}) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState<{ original: string; values: Partial<Record<PlatformKey, T>> }>()
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const addedPlatform = useRef<PlatformKey | undefined>(undefined)
  const selected = usePlatformSelection(value, Boolean(editing))
  const mapped = isPlatformValue(value)
  const busy = disabled || saving
  const open = () => {
    setError(undefined)
    setEditing({ original: JSON.stringify(value), values: structuredClone(isPlatformValue(value) ? value.$platform : { default: value }) })
  }
  function changeCurrent(next: T) {
    if (!busy && !mapped) void onChange(next)
  }
  async function save(common = false) {
    if (!editing || busy) return
    setSaving(true); setError(undefined)
    try {
      if (editing.original !== JSON.stringify(value)) throw new Error(t('platform_value.changed'))
      if (!Object.keys(editing.values).length) throw new Error(t('platform_value.required'))
      const next = { $platform: editing.values }
      mapPlatformValue(next, item => { validate?.(item); return item })
      const key = selected.platform ? matchPlatformKey(next, selected.platform) : undefined
      if (common && key === undefined) throw new Error(t('platform_value.unconfigured'))
      await onChange(common ? editing.values[key!]! : next)
      setEditing(undefined)
    } catch (reason) { setError(errorDetail(reason)) }
    finally { setSaving(false) }
  }
  return <>
    {renderField({ label, value: selected.current ?? emptyValue, onChange: changeCurrent, disabled: busy || mapped,
      inputActions: <button ref={trigger} className="ui-tool-button" type="button" disabled={busy}
        aria-label={t('platform_value.edit_field', { name: label })} data-tooltip={t('platform_value.edit')} onClick={open}><Pencil size={16} /></button>,
      actions: mapped && <small className={`ui-field-hint${selected.current === undefined ? ' ui-status-warning' : ''}`}>
          {selected.platform ? selected.key ? t('platform_value.effective', { platform: `${selected.platform.platform}-${selected.platform.arch}`, branch: t(`platform_value.${selected.key}`) })
            : t('platform_value.unconfigured') : selected.error ? t('platform_value.detect_failed') : t('platform_value.detecting')}
        </small> })}
    <Dialog.Root open={Boolean(editing)} onOpenChange={open => { if (!open && !saving) setEditing(undefined) }}>
      <Dialog.Portal><Dialog.Overlay className="ui-backdrop" /><Dialog.Content className="ui-dialog ui-dialog-wide ui-dialog-fixed-footer ui-dialog-centered ui-dialog-safe-area ui-popover"
        onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus() }}>
        <header className="ui-dialog-header"><div className="ui-dialog-icon"><Pencil size={18} /></div><div>
          <Dialog.Title className="ui-dialog-title">{t('platform_value.edit_field', { name: label })}</Dialog.Title>
          <Dialog.Description className="ui-dialog-description">{t('platform_value.rules')}</Dialog.Description></div></header>
        <div ref={body} className="ui-dialog-body ui-form-section">
          {platformKeys.filter(key => editing && Object.hasOwn(editing.values, key)).map(key => <div key={key} data-platform={key}>
            {renderField({ label: t(`platform_value.${key}`), labelIcon: <PlatformIcon platform={key} />, value: editing!.values[key]!, disabled: busy,
              onChange: next => setEditing(current => current && { ...current, values: { ...current.values, [key]: next } }),
              actions: <button type="button" className="ui-tool-button ui-tool-button-small" disabled={busy}
                aria-label={t('platform_value.remove', { name: t(`platform_value.${key}`) })} onClick={() => setEditing(current => {
                  if (!current) return current
                  const values = { ...current.values }; delete values[key]
                  return { ...current, values }
                })}><X size={14} /></button> })}
          </div>)}
          {error && <div role="alert"><p className="ui-status-danger">{t('platform_value.save_failed')}</p><pre className="ui-code-block">{error}</pre></div>}
        </div>
        <footer className="ui-dialog-footer">
          <DropdownMenuRoot><DropdownMenuTrigger className="ui-button ui-dialog-footer-start" disabled={busy || Object.keys(editing?.values ?? {}).length === platformKeys.length}>
            <Plus size={14} />{t('platform_value.add')}</DropdownMenuTrigger>
            <DropdownMenu.Portal><DropdownMenuContent className="ui-menu ui-menu-list" align="start" side="top" sideOffset={5} collisionPadding={10} onCloseAutoFocus={event => {
              const key = addedPlatform.current
              addedPlatform.current = undefined
              if (!key) return
              const input = body.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-platform="${key}"] input:not(:disabled), [data-platform="${key}"] textarea:not(:disabled)`)
              if (!input) return
              event.preventDefault()
              input.focus()
              input.setSelectionRange(input.value.length, input.value.length)
              input.scrollTop = input.scrollHeight
            }}>
              {platformKeys.filter(key => !Object.hasOwn(editing?.values ?? {}, key)).map(key => <DropdownMenu.Item key={key} className="ui-menu-item ui-menu-item-row"
                onSelect={() => {
                  addedPlatform.current = key
                  setEditing(current => current && { ...current, values: { ...current.values, [key]: structuredClone(selected.current ?? emptyValue) } })
                }}>
                <PlatformIcon platform={key} />{t(`platform_value.${key}`)}</DropdownMenu.Item>)}
            </DropdownMenuContent></DropdownMenu.Portal>
          </DropdownMenuRoot>
          {mapped && <button type="button" className="ui-button" disabled={busy || !selected.platform || !editing || matchPlatformKey({ $platform: editing.values }, selected.platform) === undefined}
            onClick={() => void save(true)}>{t('platform_value.use_common')}</button>}
          <button type="button" className="ui-button" disabled={saving} onClick={() => setEditing(undefined)}>{t('common.cancel')}</button>
          <button type="button" className="ui-button ui-button-primary" disabled={busy} onClick={() => void save()}>{t('common.save')}</button>
        </footer>
      </Dialog.Content></Dialog.Portal>
    </Dialog.Root>
  </>
}

export function PlatformTextField({ label, value, onCommit, disabled, placeholder, multiline, live, preserveDirtyDraft, actions, validate }: {
  label: string; value: PlatformValue<string>; onCommit(value: PlatformValue<string>): void; disabled?: boolean
  placeholder?: string; multiline?: boolean; live?: boolean; preserveDirtyDraft?: boolean; actions?: ReactNode; validate?(value: string): void
}) {
  return <PlatformValueEditor label={label} value={value} emptyValue="" disabled={disabled} onChange={onCommit} validate={validate}
    renderField={props => <PlatformTextInput {...props} placeholder={placeholder} multiline={multiline} live={live} preserveDirtyDraft={preserveDirtyDraft} extraActions={actions} />} />
}

function PlatformTextInput({ label, labelIcon, value, onChange, disabled, actions, inputActions, extraActions, placeholder, multiline, live, preserveDirtyDraft }: FieldProps<string> & {
  extraActions?: ReactNode; placeholder?: string; multiline?: boolean; live?: boolean; preserveDirtyDraft?: boolean
}) {
  const id = useId()
  const props = { id, value, disabled, placeholder, preserveDirtyDraft, onCommit: onChange, ...(live ? { onDraftChange: onChange } : {}) }
  const input = multiline ? <CommitTextarea {...props} className="ui-autosize-textarea ui-code-textarea" rows={3} data-max-height="none" /> : <CommitTextInput {...props} className="ui-input" />
  return <div className="ui-field-stack">
    <div className="ui-row"><label className="ui-field-label ui-row" htmlFor={id}>{labelIcon}{label}</label>{extraActions}{actions}</div>
    {inputActions ? <div className="ui-input-action">{input}{inputActions}</div> : input}
  </div>
}

export function PlatformValueDisplay({ value, children }: { value: PlatformValue<string>; children?(value: string): ReactNode }) {
  const { t } = useTranslation()
  const selected = usePlatformSelection(value)
  return selected.current === undefined ? <span className="ui-status-warning">{t(selected.platform ? 'platform_value.unconfigured' : selected.error ? 'platform_value.detect_failed' : 'platform_value.detecting')}</span>
    : children ? children(selected.current) : <code>{selected.current}</code>
}
