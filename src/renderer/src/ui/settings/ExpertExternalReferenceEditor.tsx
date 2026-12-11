import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { expertExternalReferences, type ExpertExternalReference } from '@shared/expertResources'
import { CommitTextInput } from '../CommitTextField'
import { notice } from '../notice'
import { ResourceNameEditor } from '../ResourceIdentityFields'

export function ExpertExternalReferenceEditor({ value, disabled, onChange }: {
  value: ExpertExternalReference; disabled: boolean; onChange(value: ExpertExternalReference): void
}) {
  const { t } = useTranslation()
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof window.gale.experts.previewReference>>>()
  const [loading, setLoading] = useState(false)
  function commit(next: ExpertExternalReference) {
    try { onChange(expertExternalReferences([next])[0]); setPreview(undefined) }
    catch (error) { notice.error(String(error)) }
  }
  async function inspect() {
    setLoading(true); setPreview(undefined)
    try { setPreview(await window.gale.experts.previewReference(value)) }
    catch (error) { setPreview({ names: [], errors: [{ name: value.name, error: String(error) }] }) }
    finally { setLoading(false) }
  }
  return <fieldset className="ui-form-section" disabled={disabled || loading}>
    <strong>{t('expert.external_reference')}</strong>
    <div className="ui-row"><ResourceNameEditor value={value.name} disabled={disabled || loading}
      onCommit={name => commit({ ...value, name })} /></div>
    <label className="ui-field-stack">
      <span>{t('expert.external_reference_path')}</span>
      <CommitTextInput className="ui-input" value={value.path} placeholder={`~/.bailian/${value.kind}s`} preserveDirtyDraft
        onCommit={path => commit({ ...value, path })} />
    </label>
    <small className="ui-field-hint">{t('expert.external_reference_hint')}</small>
    <div className="ui-toolbar"><button type="button" className="ui-button" onClick={() => void inspect()}>{t('expert.preview_resources')}</button></div>
    {preview && <div aria-live="polite">
      <p className="ui-field-hint">{t('expert.external_preview_hint')}</p>
      {preview.names.length ? <ul>{preview.names.map(name => <li key={name}>{name}</li>)}</ul> : <p>{t('expert.group_empty')}</p>}
      {preview.errors.map((error, index) => <p key={index} className="ui-note ui-note-danger">{error.name}: {error.error}</p>)}
    </div>}
  </fieldset>
}
