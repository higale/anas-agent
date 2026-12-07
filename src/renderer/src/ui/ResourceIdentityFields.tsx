import { useTranslation } from 'react-i18next'
import { errorDetail } from '@shared/recovery'
import { useRef, useState, type ReactNode } from 'react'
import { isResourceId, requireResourceName, type ResourceDirectoryUpdate } from '@shared/resourceIdentity'
import { CommitTextInput } from './CommitTextField'
import { notice } from './notice'

const trimIdentityValue = (value: string) => value.trim()

/** Public invocation IDs are editable; source registration keys stay out of the UI. */
export function ResourceIdentityFields({ value, disabled, showId = true, icon, onCommit }: {
  value: ResourceDirectoryUpdate
  disabled?: boolean
  showId?: boolean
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
    {showId && <label className="ui-resource-identity-field"><span data-tooltip={t('resource.id_hint')}>{t('resource.id')}</span>
      <CommitTextInput className="ui-input" preserveDirtyDraft normalize={trimIdentityValue} disabled={disabled} readOnly={pending} value={value.id} maxLength={64}
        onCommit={id => commit({ ...value, id: id.trim() })} />
    </label>}
  </div>
  return icon ? <div className="ui-resource-identity" inert={pending}>{icon}{fields}</div> : fields
}
