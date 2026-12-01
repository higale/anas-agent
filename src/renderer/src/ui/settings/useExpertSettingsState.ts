import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppConfigSnapshot } from '@shared/types'
import type { Expert } from '@shared/expert'
import { expertSaveConflict, isExpertSaveConflict } from '@shared/expertPackages'
import { isResourceId } from '@shared/resourceIdentity'
import { notice } from '../notice'
import { useQueuedResourceSave } from '../useQueuedAutosave'

type ExpertAcknowledgement = { expert: Expert; previousId: string; before: string | undefined }
export const expertDefinitionKey = (expert: Expert | undefined) => expert && JSON.stringify([
  expert.id, expert.directory, expert.name, expert.description, expert.enabled, expert.skillDirectories ?? [], expert.toolDirectories ?? [], expert.capabilities
])
export const expertCatalogKey = (experts: Expert[] | undefined) => JSON.stringify((experts ?? []).map(expertDefinitionKey))


// This session belongs to App, like the subagent session. Closing the settings
// view must not cancel its queue or detach an acknowledgement from current config.
export function useExpertSettingsState({ config, setConfig, active }: {
  config: AppConfigSnapshot | undefined
  active: boolean
  setConfig: Dispatch<SetStateAction<AppConfigSnapshot | undefined>>
}) {
  const { t } = useTranslation()
  const configRef = useRef(config!)
  if (config) configRef.current = config
  const savedRef = useRef(config?.experts ?? [])
  savedRef.current = config?.experts ?? []
  const entriesRef = useRef(savedRef.current)
  const [editingId, setEditingId] = useState<string>()
  const revision = useRef(0)
  const failed = useRef(false)
  const conflict = useRef(false)
  const expected = useRef(new Map<string, Expert | null>())
  const editorBaseline = useRef<{ id: string; definition: Expert | null } | undefined>(undefined)
  const [editorRevision, setEditorRevision] = useState(0)
  const [working, setBusy] = useState(false)
  const [savingDirectory, setSavingDirectory] = useState(false)
  const busyRef = useRef(false)
  const noticeId = 'settings-expert'

  function publishCatalog(result: AppConfigSnapshot) {
    const experts = result.experts
    configRef.current = { ...configRef.current, experts }
    savedRef.current = experts ?? []
    setConfig(current => current ? { ...current, experts } : current)
  }
  function mergeRefreshedCatalog(result: AppConfigSnapshot, before: string): AppConfigSnapshot {
    const current = configRef.current
    const latest = expertCatalogKey(current.experts)
    if (latest !== before && latest !== expertCatalogKey(result.experts)) throw new Error(expertSaveConflict)
    return { ...current, experts: result.experts }
  }
  function verifyAcknowledgement({ expert, previousId, before }: ExpertAcknowledgement) {
    const previous = configRef.current.experts?.find(item => item.id === previousId)
    const published = configRef.current.experts?.find(item => item.id === expert.id)
    const latest = published ?? previous
    if (expertDefinitionKey(latest) !== before && expertDefinitionKey(latest) !== expertDefinitionKey(expert)
      || expert.id !== previousId && previous && (published || expertDefinitionKey(previous) !== before)) {
      conflict.current = true
      throw new Error(expertSaveConflict)
    }
  }
  function acknowledge(expert: Expert, previousId = expert.id) {
    const current = configRef.current, existing = current.experts ?? []
    const index = existing.findIndex(item => item.id === previousId || item.id === expert.id)
    const experts = existing.filter(item => item.id !== previousId && item.id !== expert.id)
    experts.splice(index < 0 ? experts.length : index, 0, expert)
    publishCatalog({ ...current, experts })
  }
  const edits = useQueuedResourceSave<Expert, ExpertAcknowledgement>({
    merge: (_previous, next) => next,
    persist: async (id, expert) => {
      const before = expertDefinitionKey(configRef.current.experts?.find(item => item.id === id))
      const acknowledged = await window.gale.experts.save(expert, expected.current.get(id) ?? null)
      return { expert: acknowledged, previousId: id, before }
    },
    onSaved: (id, result) => {
      verifyAcknowledgement(result)
      expected.current.set(id, result.expert)
      if (editorBaseline.current?.id === id) editorBaseline.current.definition = result.expert
      acknowledge(result.expert, id)
    },
    onSettled: (remaining, retry, errors) => {
      failed.current = Boolean(remaining)
      conflict.current = Object.values(errors).some(isExpertSaveConflict)
      for (const id of expected.current.keys()) if (!remaining?.[id]) expected.current.delete(id)
      if (remaining) notice.error(t(conflict.current ? 'expert.save_conflict' : 'expert.save_failed'), {
        id: noticeId, duration: Infinity, action: { label: t('common.retry'), onClick: retry }
      })
      else notice.dismiss(noticeId)
    }
  })
  const saved = config?.experts ?? []
  const pendingEntries = Object.values(edits.draft ?? {})
  const selectedId = editingId === undefined && editorBaseline.current ? editorBaseline.current.id
    : editingId && editorBaseline.current?.id === editingId ? editingId
    : [...saved, ...pendingEntries].find(item => item.id === editingId)?.id ?? saved[0]?.id ?? pendingEntries[0]?.id
  useEffect(() => {
    if (active && editingId === undefined && selectedId) setEditingId(selectedId)
  }, [active, editingId, selectedId])
  if (editorBaseline.current?.id !== selectedId && (active || editorBaseline.current)) {
    editorBaseline.current = selectedId ? { id: selectedId,
      definition: expected.current.has(selectedId) ? expected.current.get(selectedId)! : saved.find(item => item.id === selectedId) ?? null } : undefined
  }
  const entries = [...saved.map(item => edits.draft?.[item.id]
    ?? (editorBaseline.current?.id === item.id ? editorBaseline.current.definition : undefined) ?? item),
    ...pendingEntries.filter(item => !saved.some(entry => entry.id === item.id))]
  const selected = selectedId ? entries.find(item => item.id === selectedId) ?? editorBaseline.current?.definition ?? undefined : undefined
  entriesRef.current = selected && !entries.some(item => item.id === selected.id) ? [...entries, selected] : entries
  const selectedUnavailable = Boolean(selected && !saved.some(item => item.id === selected.id))

  function save(item: Expert) {
    if (!expected.current.has(item.id)) expected.current.set(item.id, editorBaseline.current?.id === item.id
      ? editorBaseline.current.definition : savedRef.current.find(entry => entry.id === item.id) ?? null)
    revision.current++
    const current = entriesRef.current
    entriesRef.current = current.some(entry => entry.id === item.id) ? current.map(entry => entry.id === item.id ? item : entry) : [...current, item]
    void edits.save({ [item.id]: item })
  }
  function update(id: string, values: Partial<Expert>) {
    const current = entriesRef.current.find(item => item.id === id)
    if (!current) return
    const next = { ...current, ...values }
    const error = !isResourceId(next.id) || !next.name.trim() || next.name.length > 100 ? t('expert.name_invalid')
      : !next.description.trim() ? t('expert.description_required')
      : entriesRef.current.some(item => item.id !== id && item.id.toLowerCase() === next.id.toLowerCase()) ? t('expert.duplicate_name') : undefined
    if (error) { notice.error(error, { id: noticeId }); return }
    save(next)
  }
  return { configRef, savedRef, entriesRef, revision, failed, conflict, expected, editorBaseline, editorRevision, setEditorRevision,
    working, setBusy, savingDirectory, setSavingDirectory, busyRef, edits, entries, selected, selectedUnavailable, setEditingId,
    publishCatalog, mergeRefreshedCatalog, verifyAcknowledgement, acknowledge, update }
}

export type ExpertSettingsState = ReturnType<typeof useExpertSettingsState>
