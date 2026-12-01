import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { TFunction } from 'i18next'
import type { AppConfigSnapshot, McpServerConfigDetail, McpToolStatus } from '@shared/types'
import { errorDetail } from '@shared/recovery'
import { isMcpSaveConflict, mcpDefinitionKey, mcpSaveConflict } from '@shared/mcpConfigIdentity'
import type { ConfirmDialogRequest } from '../dialogs/AppDialogs'
import { notice } from '../notice'
import { useQueuedAutosave } from '../useQueuedAutosave'
import { buildMcpPayload, emptyMcpDraft, mcpDetailToDraft, nextMcpServerId, validateMcpDraftId,
  validateMcpDraftIdUnique, validateMcpDraftArguments, validateMcpDraftHeaders, validateMcpDraftForEnable, type McpDraft } from './mcpDraft'

interface UseMcpSettingsStateOptions {
  config: AppConfigSnapshot | undefined
  openConfirmDialog: (request: ConfirmDialogRequest) => void
  setConfig: Dispatch<SetStateAction<AppConfigSnapshot | undefined>>
  t: TFunction
}

export function useMcpSettingsState({ config, openConfirmDialog, setConfig, t }: UseMcpSettingsStateOptions) {
  const [mcpStatus, setMcpStatus] = useState<McpToolStatus>()
  const [mcpDraft, setMcpDraft] = useState<McpDraft>(() => emptyMcpDraft(t))
  const [mcpDraftSession, setMcpDraftSession] = useState(0)
  const [mcpPending, setMcpPending] = useState(false)
  const pending = useRef(false)
  const draftRef = useRef(mcpDraft)
  const baseline = useRef<McpServerConfigDetail | null>(null)
  const initialized = useRef(false)
  const editingSession = useRef(0)
  const failed = useRef(false)
  const conflicted = useRef(false)
  const autosave = useQueuedAutosave()
  const additions = useQueuedAutosave()
  const configRef = useRef(config)
  configRef.current = config
  const noticeId = 'settings-mcp-status'
  const editingMcpIndex = config?.mcpServers.find(server => server.id === baseline.current?.id)?.index

  useEffect(() => {
    let cancelled = false, received = false
    void window.gale.mcp.status().then(status => { if (!cancelled && !received && status) setMcpStatus(status) }).catch(() => undefined)
    const unsubscribe = window.gale.mcp.onStatus(status => { received = true; if (!cancelled) setMcpStatus(status) })
    return () => { cancelled = true; unsubscribe() }
  }, [])

  useEffect(() => {
    if (!config) return
    if (!initialized.current) { initialized.current = true; begin(config.mcpServers[0] ?? null); return }
    const selected = config.mcpServers.find(server => server.id === baseline.current?.id)
    if (selected && draftRef.current.index !== selected.index) {
      draftRef.current = { ...draftRef.current, index: selected.index }
      setMcpDraft(draftRef.current)
    }
  }, [config])

  function begin(server: McpServerConfigDetail | null) {
    editingSession.current++
    baseline.current = server ? structuredClone(server) : null
    draftRef.current = server ? mcpDetailToDraft(server) : emptyMcpDraft(t)
    setMcpDraft(draftRef.current); setMcpDraftSession(value => value + 1)
    failed.current = false; conflicted.current = false
  }
  function publish(update: (servers: McpServerConfigDetail[]) => McpServerConfigDetail[]) {
    const normalize = (servers: McpServerConfigDetail[]) => update(servers).map((server, index) => ({ ...server, index }))
    if (configRef.current) configRef.current = { ...configRef.current, mcpServers: normalize(configRef.current.mcpServers) }
    setConfig(current => current ? { ...current, mcpServers: normalize(current.mcpServers) } : current)
  }
  function reportConflict() {
    conflicted.current = true; failed.current = true
    notice.error(t('settings.mcp_save_conflict'), { id: noticeId, duration: Infinity,
      action: { label: t('common.refresh'), onClick: () => void refreshMcpServers() } })
  }
  async function saveImmediately(draft: McpDraft): Promise<void> {
    const revision = autosave.revise('mcp')
    await autosave.enqueue(revision, async request => {
      if (conflicted.current) { reportConflict(); return }
      try {
        const error = validateMcpDraftArguments(draft, t) ?? validateMcpDraftHeaders(draft, t)
        if (error) throw new Error(error)
        const previous = baseline.current
        const before = mcpDefinitionKey(configRef.current?.mcpServers.find(server => server.id === (previous?.id ?? draft.id)))
        const acknowledged = await window.gale.config.saveMcpServer(buildMcpPayload(draft), previous)
        const latest = configRef.current?.mcpServers.find(server => server.id === acknowledged.id)
        const old = configRef.current?.mcpServers.find(server => server.id === previous?.id)
        if (previous && previous.id !== acknowledged.id && old && latest
          || mcpDefinitionKey(latest ?? old) !== before && mcpDefinitionKey(latest ?? old) !== mcpDefinitionKey(acknowledged)) {
          reportConflict(); return
        }
        baseline.current = structuredClone(acknowledged)
        publish(servers => {
          const index = servers.findIndex(server => server.id === previous?.id || server.id === acknowledged.id)
          const next = servers.filter(server => server.id !== previous?.id && server.id !== acknowledged.id)
          next.splice(index < 0 ? next.length : index, 0, acknowledged)
          return next
        })
        // Every acknowledgement advances the editing identity, even if a newer edit is queued.
        draftRef.current = { ...draftRef.current, index: acknowledged.index, originalId: acknowledged.id }
        setMcpDraft(draftRef.current)
        if (!request.isCurrent()) return
        failed.current = false; notice.dismiss(noticeId)
      } catch (reason) {
        if (!request.isCurrent()) return
        if (isMcpSaveConflict(reason)) { reportConflict(); return }
        failed.current = true
        notice.error(t('settings.failed_save_mcp'), { id: noticeId, duration: Infinity, description: errorDetail(reason),
          action: { label: t('common.retry'), onClick: () => { if (request.isCurrent()) void saveImmediately(draftRef.current) } } })
      }
    })
  }
  function updateMcpDraft(update: Partial<McpDraft>): void {
    if (pending.current) return
    const draft = { ...draftRef.current, ...update }
    const error = validateMcpDraftId(draft, t) ?? validateMcpDraftIdUnique(draft, configRef.current?.mcpServers, t)
      ?? (update.enabled === true ? validateMcpDraftForEnable(draft, t, mcpStatus) : undefined)
    if (error) { notice.error(error, { id: noticeId }); return }
    draftRef.current = draft; setMcpDraft(draft)
    void saveImmediately(draft)
  }
  async function addMcpServer(): Promise<void> {
    if (pending.current) return
    await additions.enqueue(additions.revise('add'), async () => {
      await autosave.waitForIdle()
      if (failed.current) { await refreshMcpServers(); return }
      begin(null)
      draftRef.current = { ...draftRef.current, id: nextMcpServerId(configRef.current?.mcpServers) }
      setMcpDraft(draftRef.current)
      await saveImmediately(draftRef.current)
    })
  }
  async function editMcpServer(index: number): Promise<void> {
    const id = configRef.current?.mcpServers.find(server => server.index === index)?.id
    if (!id || pending.current) return
    await additions.waitForIdle(); await autosave.waitForIdle()
    if (failed.current) { await refreshMcpServers(); return }
    const selected = configRef.current?.mcpServers.find(server => server.id === id)
    if (selected && baseline.current?.id !== id) begin(selected)
  }
  async function deleteEditingMcpServer(): Promise<void> {
    const selected = baseline.current, session = editingSession.current
    if (!selected || pending.current) return
    openConfirmDialog({ title: t('settings.delete_mcp_title', { name: selected.name }), description: t('settings.cannot_be_undone'),
      confirmText: t('common.delete'), variant: 'danger', onConfirm: async () => {
        if (pending.current || session !== editingSession.current) return
        pending.current = true; setMcpPending(true)
        try {
          await additions.waitForIdle(); await autosave.waitForIdle()
          if (session !== editingSession.current) return
          const expected = baseline.current
          if (!expected) throw new Error(mcpSaveConflict)
          await window.gale.config.deleteMcpServer(expected.id, expected)
          publish(servers => servers.filter(server => server.id !== expected.id || mcpDefinitionKey(server) !== mcpDefinitionKey(expected)))
          begin(configRef.current?.mcpServers[Math.min(selected.index, (configRef.current?.mcpServers.length ?? 0) - 1)] ?? null)
          notice.dismiss(noticeId)
        } catch (reason) {
          if (isMcpSaveConflict(reason)) reportConflict()
          else notice.error(t('settings.failed_delete_mcp'), { id: noticeId })
        } finally { pending.current = false; setMcpPending(false) }
      } })
  }
  async function moveEditingMcpServer(direction: -1 | 1): Promise<void> {
    const session = editingSession.current
    if (!baseline.current || pending.current) return
    await additions.waitForIdle(); await autosave.waitForIdle()
    if (session !== editingSession.current) return
    const id = baseline.current?.id
    if (!id) return
    if (failed.current) { await refreshMcpServers(); return }
    pending.current = true; setMcpPending(true)
    try {
      const ids = await window.gale.config.moveMcpServer(id, direction)
      const order = new Map(ids.map((id, index) => [id, index]))
      publish(servers => [...servers].sort((a, b) => (order.get(a.id) ?? ids.length + a.index) - (order.get(b.id) ?? ids.length + b.index)))
    } catch (reason) {
      if (isMcpSaveConflict(reason)) reportConflict()
      else notice.error(t('settings.failed_move_mcp'), { id: noticeId })
    } finally { pending.current = false; setMcpPending(false) }
  }
  function confirmRefresh() {
    openConfirmDialog({ title: t('common.refresh'), description: t('settings.mcp_refresh_confirm'), confirmText: t('common.refresh'),
      onConfirm: () => refreshMcpServers(true) })
  }
  async function refreshMcpServers(discard = false): Promise<void> {
    if (pending.current) return
    // Failed additions may ask to discard from inside their own queue; confirmation executes later.
    if (failed.current && !discard) { confirmRefresh(); return }
    pending.current = true; setMcpPending(true)
    try {
      await additions.waitForIdle(); await autosave.waitForIdle()
      if (failed.current && !discard) { confirmRefresh(); return }
      const id = baseline.current?.id
      const before = JSON.stringify(configRef.current?.mcpServers.map(mcpDefinitionKey))
      const loaded = (await window.gale.config.get()).mcpServers
      const latest = JSON.stringify(configRef.current?.mcpServers.map(mcpDefinitionKey))
      if (latest !== before && latest !== JSON.stringify(loaded.map(mcpDefinitionKey))) throw new Error(mcpSaveConflict)
      publish(() => loaded)
      begin(loaded.find(server => server.id === id) ?? loaded[0] ?? null)
      notice.dismiss(noticeId)
    } catch (reason) {
      if (isMcpSaveConflict(reason)) reportConflict()
      else notice.error(t('settings.mcp_refresh_failed'), { id: `${noticeId}-refresh` })
    } finally { pending.current = false; setMcpPending(false) }
  }
  return { addMcpServer, deleteEditingMcpServer, editMcpServer, editingMcpIndex, mcpDraft, mcpDraftSession, mcpPending,
    mcpRuntimeEnabled: Boolean(config), mcpStatus, moveEditingMcpServer, updateMcpDraft, refreshMcpServers,
    flushMcpDraft: async () => {
      const session = editingSession.current
      await autosave.waitForIdle()
      if (session !== editingSession.current) throw new Error(mcpSaveConflict)
      if (failed.current) throw new Error(t('settings.failed_save_mcp'))
      return baseline.current?.id ?? draftRef.current.id
    } }
}
