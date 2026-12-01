import { useCallback, useEffect, useEffectEvent, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { TFunction } from 'i18next'
import type { AppConfigSnapshot, SubagentConfig } from '@shared/types'
import { isSubagentSaveConflict } from '@shared/subagentPackages'
import type { ConfirmDialogRequest } from '../dialogs/AppDialogs'
import { notice } from '../notice'
import { scrollListToBottom } from '../chat/scrollUtils'
import { useQueuedAutosave } from '../useQueuedAutosave'
import {
  createSubagentDraft,
  subagentSavePayload,
  subagentToDraft,
  validateSubagentForEnable,
  validateSubagentName,
  type SubagentDraft
} from './subagentDraft'

interface UseSubagentSettingsStateOptions {
  config: AppConfigSnapshot | undefined
  openConfirmDialog: (request: ConfirmDialogRequest) => void
  setConfig: Dispatch<SetStateAction<AppConfigSnapshot | undefined>>
  t: TFunction
}

type SavedPackage = { id: string; directory?: string }
function sourceDirectoryChanged(draft: SubagentDraft, config: AppConfigSnapshot | undefined, saved?: SavedPackage): boolean {
  if (!draft.originalId) return false
  const current = config?.subagents.find(agent => agent.id === (saved?.id ?? draft.originalId))
  const directory = saved?.directory ?? draft.directory
  return Boolean(current?.directory && directory && current.directory !== directory)
}
function definitionKey(agent: SubagentConfig | undefined): string | undefined {
  if (!agent) return undefined
  const { index: _index, ...definition } = agent
  return JSON.stringify(definition)
}

export function useSubagentSettingsState({
  config,
  openConfirmDialog,
  setConfig,
  t
}: UseSubagentSettingsStateOptions) {
  const [editingIndex, setEditingIndex] = useState<number | undefined>()
  const [draft, setDraft] = useState<SubagentDraft>(() => createSubagentDraft(config, t))
  const [draftSession, setDraftSession] = useState(0)
  const [creating, setCreating] = useState(false)
  const [identityPending, setIdentityPending] = useState(false)
  const [sourceRefreshPending, setSourceRefreshPending] = useState(false)
  const sourceRefreshPendingRef = useRef(false)
  const [deleting, setDeleting] = useState(false)
  const deletingRef = useRef(false)
  const pendingIdentitySaves = useRef(0)
  const draftRef = useRef(draft)
  const baselineRef = useRef<SubagentConfig | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const autosave = useQueuedAutosave()
  const additions = useQueuedAutosave()
  const creationRef = useRef<{ index?: number; id?: string; source?: { id: string; path: string } }>({})
  const savedPackages = useRef(new Map<string, SavedPackage>())
  const sourceChanged = useRef(false)
  const saveFailed = useRef(false)
  const configRef = useRef(config)
  configRef.current = config
  const noticeId = 'settings-subagent'
  const beginDraftSession = useCallback((next: SubagentDraft, baseline: SubagentConfig | null) => {
    sourceChanged.current = false
    baselineRef.current = baseline ? structuredClone(baseline) : null
    draftRef.current = next
    setDraft(next)
    setDraftSession(session => session + 1)
  }, [])
  const reportSourceChangeEffect = useEffectEvent(reportSourceChange)

  useEffect(() => {
    if (!config || creating) return
    const originalId = draftRef.current.originalId
    const selected = config.subagents.find(a => a.id === (originalId ? savedPackages.current.get(originalId)?.id ?? originalId : undefined))
      ?? config.subagents.find(a => a.id === draftRef.current.id)
    if (!selected && originalId) {
      if (pendingIdentitySaves.current === 0 && !sourceChanged.current) {
        sourceChanged.current = true
        saveFailed.current = true
        reportSourceChangeEffect()
      }
      return
    }
    if (selected) {
      if (!sourceChanged.current && sourceDirectoryChanged(draftRef.current, config, originalId ? savedPackages.current.get(originalId) : undefined)) {
        sourceChanged.current = true
        saveFailed.current = true
        setIdentityPending(pendingIdentitySaves.current > 0)
        reportSourceChangeEffect()
      }
      if (selected.index !== editingIndex) setEditingIndex(selected.index)
      if (draftRef.current.index !== selected.index) {
        const next = { ...draftRef.current, index: selected.index }
        draftRef.current = next
        setDraft(next)
      }
      return
    }
    const first = config.subagents[0]
    if (first) {
      const next = subagentToDraft(first)
      beginDraftSession(next, first)
      setEditingIndex(first.index)
    } else {
      const next = createSubagentDraft(config, t)
      beginDraftSession(next, null)
      setEditingIndex(undefined)
    }
  }, [config, creating, editingIndex, t, beginDraftSession])

  function reportSourceChange(): void {
    notice.error(t('settings.subagent_source_changed'), { id: noticeId, duration: Infinity,
      action: { label: t('common.refresh'), onClick: confirmRefresh } })
  }
  function rejectChangedSource(next = draftRef.current, snapshot = configRef.current): boolean {
    if (sourceRefreshPendingRef.current) return true
    if (!sourceChanged.current && !sourceDirectoryChanged(next, snapshot, next.originalId ? savedPackages.current.get(next.originalId) : undefined)) return false
    sourceChanged.current = true
    saveFailed.current = true
    reportSourceChange()
    return true
  }
  function confirmRefresh(): void {
    if (deletingRef.current || sourceRefreshPendingRef.current) return
    openConfirmDialog({ title: t('common.refresh'), description: t('settings.subagent_source_refresh_confirm'), confirmText: t('common.refresh'),
      onConfirm: async () => {
        if (deletingRef.current || sourceRefreshPendingRef.current) return
        sourceRefreshPendingRef.current = true; setSourceRefreshPending(true)
        try { await refreshSubagents(undefined, true) }
        catch {
          if (sourceChanged.current) reportSourceChange()
          else notice.error(t('settings.subagent_failed_refresh'), { id: noticeId, duration: Infinity,
            action: { label: t('common.refresh'), onClick: confirmRefresh } })
        }
        finally { sourceRefreshPendingRef.current = false; setSourceRefreshPending(false) }
      } })
  }

  async function saveImmediately(nextDraft: SubagentDraft): Promise<void> {
    const creation = creationRef.current
    const acknowledgedId = nextDraft.originalId ? savedPackages.current.get(nextDraft.originalId)?.id ?? nextDraft.originalId : creation.id
    const changesIdentity = pendingIdentitySaves.current > 0
      || Boolean(nextDraft.originalId && nextDraft.id !== nextDraft.originalId)
      || Boolean(acknowledgedId && nextDraft.id !== acknowledgedId)
    if (changesIdentity) { pendingIdentitySaves.current++; setIdentityPending(true) }
    const revision = autosave.revise(nextDraft.index === undefined
      ? 'subagent:new'
      : `subagent:${nextDraft.index}`)
    try { await autosave.enqueue(revision, async (request) => {
      try {
        if (rejectChangedSource(nextDraft)) return
        const previous = baselineRef.current
        const before = definitionKey(configRef.current?.subagents.find(agent => agent.id === (previous?.id ?? nextDraft.id)))
        const acknowledged = await window.gale.config.saveSubagent(
          subagentSavePayload({ ...nextDraft, index: nextDraft.index ?? creation.index, originalId: nextDraft.originalId ? savedPackages.current.get(nextDraft.originalId)?.id ?? nextDraft.originalId : creation.id }), previous, creation.source
        )
        if (rejectChangedSource(nextDraft)) return
        const latestAcknowledged = configRef.current?.subagents.find(agent => agent.id === acknowledged.id)
        const latestOriginal = configRef.current?.subagents.find(agent => agent.id === previous?.id)
        const latest = latestAcknowledged ?? latestOriginal
        if (previous && previous.id !== acknowledged.id && latestOriginal && latestAcknowledged
          || definitionKey(latest) !== before && definitionKey(latest) !== definitionKey(acknowledged)) {
          sourceChanged.current = true
          saveFailed.current = true
          reportSourceChange()
          return
        }
        baselineRef.current = structuredClone(acknowledged)
        if (nextDraft.originalId) savedPackages.current.set(nextDraft.originalId, { id: nextDraft.id, directory: acknowledged.directory })
        if (nextDraft.index === undefined) { creation.index ??= acknowledged.index; creation.id = nextDraft.id }
        const current = configRef.current!
        const index = current.subagents.findIndex(item => item.id === (nextDraft.originalId ?? previous?.id) || item.id === acknowledged.id)
        const subagents = current.subagents.filter(item => item.id !== nextDraft.originalId && item.id !== previous?.id && item.id !== acknowledged.id)
        subagents.splice(index < 0 ? Math.min(acknowledged.index, subagents.length) : index, 0, acknowledged)
        const nextConfig = { ...current, subagents: subagents.map((agent, index) => ({ ...agent, index })) }
        configRef.current = nextConfig
        // Publish every committed write; a newer queued draft may still fail.
        setConfig(current => current ? { ...current, subagents: nextConfig.subagents } : current)
        if (!request.isCurrent()) return
        savedPackages.current.clear()
        saveFailed.current = false
        notice.dismiss(noticeId)
        if (nextDraft.index !== undefined && draftRef.current.id === nextDraft.id) {
          draftRef.current = { ...draftRef.current, originalId: nextDraft.id, directory: acknowledged.directory }
          setDraft(draftRef.current)
        }
        if (nextDraft.index === undefined) {
          const created = nextConfig.subagents.find(item => item.id === nextDraft.id)
          if (created) {
            setEditingIndex(created.index)
            const savedDraft = subagentToDraft(created)
            draftRef.current = savedDraft
            setDraft(savedDraft)
            window.requestAnimationFrame(() => scrollListToBottom(listRef.current))
          }
        }
        setCreating(false)
      } catch (reason) {
        if (!request.isCurrent()) return
        if (isSubagentSaveConflict(reason)) {
          sourceChanged.current = true
          saveFailed.current = true
          reportSourceChange()
          return
        }
        if (rejectChangedSource(nextDraft)) return
        saveFailed.current = true
        notice.error(
          t('settings.subagent_failed_save'),
          { id: noticeId, duration: Infinity,
            action: { label: t('common.retry'), onClick: () => { if (request.isCurrent()) void saveImmediately(draftRef.current) } } }
        )
      }
    }) } finally {
      if (changesIdentity) pendingIdentitySaves.current--
      setIdentityPending(pendingIdentitySaves.current > 0 || !sourceChanged.current && [...savedPackages.current].some(([original, saved]) => original !== saved.id))
    }
  }

  async function updateDraft(update: Partial<SubagentDraft>): Promise<void> {
    const next = {
      ...draftRef.current,
      ...update
    }
    const nameError = validateSubagentName(next, config?.subagents, t)
    if (nameError) {
      notice.error(nameError, { id: noticeId })
      return
    }
    if (update.enabled === true) {
      const enableError = validateSubagentForEnable(next, t)
      if (enableError) {
        notice.error(enableError, { id: noticeId })
        return
      }
    }
    draftRef.current = next
    setDraft(next)
    await saveImmediately(next)
    // A later queued edit may be the request that acknowledges a renamed ID.
    await autosave.waitForIdle()
  }

  async function addSubagent(source: { id: string; path: string }): Promise<void> {
    await additions.enqueue(additions.revise('add'), async () => {
      await autosave.waitForIdle()
      if (rejectChangedSource()) return
      if (saveFailed.current) return
      creationRef.current = { source }
      savedPackages.current.clear()
      const next = createSubagentDraft(configRef.current, t)
      try { next.id = await window.gale.config.nextSubagentName(source.id) }
      catch { notice.error(t('settings.subagent_failed_save'), { id: noticeId }); return }
      if (rejectChangedSource()) return
      setCreating(true)
      setEditingIndex(undefined)
      beginDraftSession(next, null)
      await saveImmediately(next)
    })
  }

  async function editSubagent(index: number): Promise<void> {
    const id = configRef.current?.subagents.find(subagent => subagent.index === index)?.id
    if (!id) return
    await additions.waitForIdle()
    await autosave.waitForIdle()
    if (rejectChangedSource()) throw new Error(t('settings.subagent_source_changed'))
    if (saveFailed.current) throw new Error(t('settings.subagent_failed_save'))
    const selected = configRef.current?.subagents.find((subagent) => subagent.id === id)
    if (!selected) return
    if (draftRef.current.originalId === selected.id) return
    const next = subagentToDraft(selected)
    savedPackages.current.clear()
    setCreating(false)
    setEditingIndex(selected.index)
    beginDraftSession(next, selected)
  }

  function deleteSubagent(): void {
    if (deletingRef.current || rejectChangedSource()) return
    const selected = baselineRef.current
    if (!selected || selected.builtIn) return
    openConfirmDialog({
      title: t('settings.subagent_delete_title', { name: selected.name }),
      description: t('settings.cannot_be_undone'),
      confirmText: t('common.delete'),
      variant: 'danger',
      onConfirm: async () => {
        if (deletingRef.current) return
        deletingRef.current = true
        setDeleting(true)
        try {
          await additions.waitForIdle()
          await autosave.waitForIdle()
          if (rejectChangedSource()) return
          const baseline = baselineRef.current
          if (!baseline || baseline.id !== selected.id) return
          await window.gale.config.deleteSubagent(selected.id, baseline)
          const current = configRef.current!
          const nextConfig = { ...current, subagents: current.subagents
            .filter(agent => agent.id !== selected.id || definitionKey(agent) !== definitionKey(baseline))
            .map((agent, index) => ({ ...agent, index })) }
          configRef.current = nextConfig
          setConfig(current => current ? { ...current, subagents: nextConfig.subagents } : current)
          if (draftRef.current.originalId === selected.id) {
            saveFailed.current = false
            notice.dismiss(noticeId)
            const next = nextConfig.subagents[Math.min(selected.index, nextConfig.subagents.length - 1)]
            setEditingIndex(next?.index)
            beginDraftSession(next ? subagentToDraft(next) : createSubagentDraft(nextConfig, t), next ?? null)
            setCreating(false)
          }
        } catch (reason) {
          if (isSubagentSaveConflict(reason)) {
            sourceChanged.current = true
            saveFailed.current = true
            reportSourceChange()
            return
          }
          notice.error(
            t('settings.subagent_failed_delete'),
            { id: noticeId }
          )
        } finally { deletingRef.current = false; setDeleting(false) }
      }
    })
  }

  async function moveSubagent(direction: -1 | 1): Promise<void> {
    const id = configRef.current?.subagents.find(agent => agent.index === editingIndex)?.id
    if (!id) return
    try {
      await additions.waitForIdle()
      await autosave.waitForIdle()
      if (rejectChangedSource()) return
      if (saveFailed.current) return
      if (!configRef.current?.subagents.some(agent => agent.id === id)) return
      const acknowledged = await window.gale.config.moveSubagent(id, direction)
      const order = new Map(acknowledged.map((agent, index) => [agent.id, index]))
      const current = configRef.current!
      const subagents = [...current.subagents].sort((a, b) =>
        (order.get(a.id) ?? acknowledged.length + a.index) - (order.get(b.id) ?? acknowledged.length + b.index))
        .map((agent, index) => ({ ...agent, index }))
      const nextConfig = { ...current, subagents }
      configRef.current = nextConfig
      setConfig(current => current ? { ...current, subagents: nextConfig.subagents } : current)
      setEditingIndex(nextConfig.subagents.find(agent => agent.id === id)?.index)
      setCreating(false)
    } catch {
      notice.error(
        t('settings.subagent_failed_move'),
        { id: noticeId }
      )
    }
  }

  async function refreshSubagents(importSource?: { id: string; path: string }, discardChangedSource = false): Promise<void> {
    await additions.waitForIdle()
    await autosave.waitForIdle()
    if (!discardChangedSource && rejectChangedSource()) {
      confirmRefresh()
      throw new Error(t('settings.subagent_source_changed'))
    }
    if (saveFailed.current && !discardChangedSource) {
      confirmRefresh()
      throw new Error(t('settings.subagent_failed_save'))
    }
    const originalId = draftRef.current.originalId
    const currentId = discardChangedSource && originalId ? savedPackages.current.get(originalId)?.id ?? originalId : draftRef.current.id
    let imported: string[] | null = null
    if (importSource) {
      imported = await window.gale.config.importSubagentPackage(importSource)
      if (!imported) return
      notice.success(t('settings.subagents_imported', { count: imported.length }), { id: noticeId })
    }
    const agentsBeforeRead = configRef.current?.subagents
    const catalogBeforeRead = JSON.stringify(agentsBeforeRead?.map(definitionKey))
    let loaded: AppConfigSnapshot
    try { loaded = await window.gale.config.get() }
    catch (reason) {
      if (!imported) throw reason
      notice.error(t('settings.subagent_failed_refresh'), { id: `${noticeId}-refresh` })
      return
    }
    if (!loaded) return
    const currentCatalog = JSON.stringify(configRef.current?.subagents.map(definitionKey))
    if (currentCatalog !== catalogBeforeRead && currentCatalog !== JSON.stringify(loaded.subagents.map(definitionKey))) {
      if (definitionKey(configRef.current?.subagents.find(agent => agent.id === currentId))
        === definitionKey(agentsBeforeRead?.find(agent => agent.id === currentId))) {
        if (imported) { notice.error(t('settings.subagent_failed_refresh'), { id: `${noticeId}-refresh` }); return }
        throw new Error(t('settings.subagent_failed_refresh'))
      }
      sourceChanged.current = true
      saveFailed.current = true
      reportSourceChange()
      if (!discardChangedSource) confirmRefresh()
      throw new Error(t('settings.subagent_source_changed'))
    }
    const nextConfig = { ...configRef.current!, subagents: loaded.subagents }
    if (!discardChangedSource && (rejectChangedSource() || rejectChangedSource(draftRef.current, nextConfig))) {
      confirmRefresh()
      throw new Error(t('settings.subagent_source_changed'))
    }
    savedPackages.current.clear()
    creationRef.current = {}
    setCreating(false)
    setIdentityPending(false)
    saveFailed.current = false
    sourceChanged.current = false
    notice.dismiss(noticeId)
    configRef.current = nextConfig
    setConfig(current => current ? { ...current, subagents: nextConfig.subagents } : current)
    const selected = (imported ? nextConfig.subagents.find(a => imported.includes(a.id)) : undefined)
      ?? nextConfig.subagents.find(a => a.id === currentId) ?? nextConfig.subagents[0]
    setEditingIndex(selected?.index)
    beginDraftSession(selected ? subagentToDraft(selected) : createSubagentDraft(nextConfig, t), selected ?? null)
  }

  return {
    refreshSubagents,
    addSubagent,
    deleteSubagent,
    draft,
    draftSession,
    editSubagent,
    editingIndex,
    identityPending,
    sourceRefreshPending: sourceRefreshPending || deleting,
    listRef,
    moveSubagent,
    updateDraft
  }
}
