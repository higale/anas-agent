import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Expert } from '@shared/expert'
import { serializeExpertMcpServers, validateExpertMcpServers, type ExpertMcpServer } from '@shared/expertMcp'
import type { McpServerConfigDetail, McpToolStatus } from '@shared/types'
import { McpEditor } from '../mcp/McpEditor'
import { buildMcpPayload, mcpDetailToDraft, validateMcpDraftForEnable, type McpDraft } from '../mcp/mcpDraft'
import { notice } from '../notice'
import { resizeAutosizeTextarea } from '../autosizeTextarea'

function draftSource(expert: Expert, server: McpServerConfigDetail | undefined) {
  return JSON.stringify([expert.key ?? expert.id, server?.key ?? server?.id,
    server && { ...mcpDetailToDraft(server), index: undefined }])
}

export function ExpertMcpSettings({ expert, serverId, disabled, revision, onChange, onSelect, onFlush }: {
  expert: Expert; serverId: string; disabled: boolean; revision: number; onChange(servers: ExpertMcpServer[]): void; onSelect(id: string): void; onFlush(): Promise<void>
}) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<McpToolStatus>()
  const [editing, setEditing] = useState<{ source: string; draft: McpDraft }>()
  const request = useRef({ version: 0 })
  const servers = expert.mcpServers ?? []
  const details = servers.map((server, index) => ({ ...server, index }))
  const index = servers.findIndex(server => server.id === serverId)
  const selected = details[index]
  const source = draftSource(expert, selected)
  if (editing && editing.source !== source) setEditing(undefined)
  const draft = selected && (editing?.source === source
    ? { ...editing.draft, index, originalId: selected.id } : mcpDetailToDraft(selected))
  const definition = JSON.stringify(serializeExpertMcpServers(servers))
  const report = (error: unknown) => notice.error(t('expert.operation_failed'), { description: String(error) })
  const refresh = useEffectEvent(async () => {
    const version = ++request.current.version
    try {
      await onFlush()
      const next = await window.gale.experts.mcpStatus(expert.id)
      if (request.current.version === version) setStatus(next)
    } catch (error) { if (request.current.version === version) report(error) }
  })
  useEffect(() => {
    const requests = request.current
    void refresh()
    return () => { requests.version++ }
  }, [expert.id, expert.key, definition, revision])

  function update(values: Partial<McpDraft>) {
    if (!selected || !draft) return
    try {
      const next = { ...draft, ...values }
      if (values.enabled) {
        const error = validateMcpDraftForEnable(next, t, status, true)
        if (error) throw new Error(error)
      }
      const payload = buildMcpPayload(next)
      const updated = validateExpertMcpServers(servers.map((server, position) => position === index ? { ...server, ...payload } : server))
      onChange(updated)
      // Preserve editable text across our normalized save; selection and external edits reset it.
      setEditing({ source: draftSource(expert, { ...updated[index], index }), draft: next })
      if (payload.id !== selected.id) onSelect(payload.id)
    } catch (error) { report(error) }
  }

  return selected && draft ? <McpEditor className="ui-form-section" key={selected.key ?? index} disabled={disabled} selectedServer={selected} mcpDraft={draft} status={status} allowUndiscoveredTools
      workingDirectoryPlaceholder={t('expert.mcp_working_directory')}
      onUpdateDraft={update} onFlushDraft={async () => { await onFlush(); return selected.id }} onAutosizeInput={event => resizeAutosizeTextarea(event.currentTarget)}
      runtimeActions={{
        setRunning: async (serverId, value) => {
          const next = await window.gale.experts.setMcpRunning(expert.id, serverId, value)
          setStatus(next); return next
        },
        setToolsEnabled: async (id, names, enabled) => {
          onChange(servers.map(server => {
            if (server.id !== id) return server
            const next = new Set(server.disabledTools)
            for (const name of names) { const local = name.replace(`mcp__${id}__`, ''); if (enabled) next.delete(local); else next.add(local) }
            return { ...server, disabledTools: [...next] }
          }))
          await onFlush()
          const next = await window.gale.experts.mcpStatus(expert.id)
          setStatus(next); return next
        }
      }} /> : null
}
