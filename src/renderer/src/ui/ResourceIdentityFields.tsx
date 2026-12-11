import { useTranslation } from 'react-i18next'
import { errorDetail } from '@shared/recovery'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Pencil } from 'lucide-react'
import { isResourceId, requireResourceName, type ResourceDirectoryUpdate } from '@shared/resourceIdentity'
import { CommitTextInput } from './CommitTextField'
import { notice } from './notice'
import { UI_ICON_SIZE_SMALL } from './uiConstants'

const trimIdentityValue = (value: string) => value.trim()

/** Public invocation IDs are editable; source registration keys stay out of the UI. */
export function ResourceIdentityFields({ value, disabled, icon, onCommit }: {
  value: ResourceDirectoryUpdate
  disabled?: boolean
  icon?: ReactNode
  onCommit(update: ResourceDirectoryUpdate): void | Promise<void>
}) {
  const { t } = useTranslation()
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  async function commit(update: ResourceDirectoryUpdate) {
    if (disabled || pendingRef.current) return
    pendingRef.current = true
    setPending(true)
    try {
      if (!isResourceId(update.id)) throw new Error(t('resource.invalid_id'))
      await onCommit({ id: update.id, name: requireResourceName(update.name) })
    } catch (error) { notice.error(t('resource.save_failed'), { description: errorDetail(error) }) }
    finally { pendingRef.current = false; setPending(false) }
  }
  const fields = <div className="ui-resource-identity-fields" inert={pending} aria-busy={pending || undefined}>
    <label className="ui-resource-identity-field"><span>{t('resource.name')}</span>
      <CommitTextInput className="ui-input" preserveDirtyDraft normalize={trimIdentityValue} disabled={disabled} readOnly={pending} value={value.name} maxLength={100}
        onCommit={name => commit({ ...value, name })} />
    </label>
    <label className="ui-resource-identity-field"><span data-tooltip={t('resource.id_hint')}>{t('resource.id')}</span>
      <CommitTextInput className="ui-input" preserveDirtyDraft normalize={trimIdentityValue} disabled={disabled} readOnly={pending} value={value.id} maxLength={64}
        onCommit={id => commit({ ...value, id: id.trim() })} />
    </label>
  </div>
  return icon ? <div className="ui-resource-identity" inert={pending}>{icon}{fields}</div> : fields
}

/** Directory names are edited in place; failed or unacknowledged drafts remain available. */
export function ResourceNameEditor({ value, disabled, children, onCommit }: {
  value: string; disabled?: boolean; children?: ReactNode; onCommit?(name: string): void | Promise<void>
}) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState(false), [pending, setPending] = useState(false)
  const pendingRef = useRef(false), draft = useRef<string | undefined>(undefined), submitted = useRef<string | undefined>(undefined)
  useEffect(() => {
    // An untouched or acknowledged field follows refreshed values, just like CommitTextInput.
    if (draft.current === value) draft.current = undefined
    if (!pending && submitted.current === value && draft.current === undefined) setEditing(false)
  }, [pending, value])
  async function commit(name: string) {
    if (disabled || pendingRef.current || !onCommit) return
    pendingRef.current = true; setPending(true)
    try {
      const normalized = requireResourceName(name)
      await onCommit(normalized)
      submitted.current = normalized
    } catch (error) { notice.error(t('resource.save_failed'), { description: errorDetail(error) }) }
    finally { pendingRef.current = false; setPending(false) }
  }
  return editing ? <span className="ui-resource-name-editor" aria-busy={pending || undefined}>
    <CommitTextInput className="ui-input" aria-label={t('resource.name')} autoFocus onFocus={event => event.currentTarget.select()}
      preserveDirtyDraft normalize={trimIdentityValue} disabled={disabled} readOnly={pending} value={value} maxLength={100}
      onDraftChange={name => { draft.current = name }} onCommit={commit}
      onBlur={() => { if (!pendingRef.current && (draft.current ?? value).trim() === value) setEditing(false) }} />
  </span> : <>
    {children ?? <span className="ui-truncate">{value}</span>}
    {onCommit && <button type="button" className="ui-tool-button" disabled={disabled} aria-label={t('common.edit')} data-tooltip={t('common.edit')}
      onClick={() => { draft.current = undefined; submitted.current = undefined; setEditing(true) }}>
      <Pencil size={UI_ICON_SIZE_SMALL} aria-hidden="true" />
    </button>}
  </>
}
