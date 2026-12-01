import type { FormEvent, RefObject } from 'react'
import type { AppConfigSnapshot, McpToolStatus } from '@shared/types'
import { McpEditor } from './McpEditor'
import { McpListPane } from './McpListPane'
import type { McpDraft } from './mcpDraft'

interface McpSettingsProps {
  config: AppConfigSnapshot | undefined
  editingIndex?: number
  listRef: RefObject<HTMLDivElement | null>
  mcpDraft: McpDraft
  draftSession?: number
  pending?: boolean
  onRefresh?(): Promise<void>
  runtimeEnabled: boolean
  sectionClass: string
  status: McpToolStatus | undefined
  onAddServer: () => void | Promise<void>
  onFlushDraft(): Promise<string>
  onAutosizeInput: (event: FormEvent<HTMLTextAreaElement>) => void
  onDeleteServer: () => void | Promise<void>
  onEditServer: (index: number) => void | Promise<void>
  onMoveServer: (direction: -1 | 1) => void | Promise<void>
  onUpdateDraft: (update: Partial<McpDraft>) => void
}

export function McpSettings({
  config,
  editingIndex,
  listRef,
  mcpDraft,
  draftSession,
  pending = false,
  onRefresh,
  runtimeEnabled,
  sectionClass,
  status,
  onAddServer,
  onFlushDraft,
  onAutosizeInput,
  onDeleteServer,
  onEditServer,
  onMoveServer,
  onUpdateDraft
}: McpSettingsProps) {
  const selectedServer = editingIndex === undefined
    ? undefined
    : config?.mcpServers.find((server) => server.index === editingIndex)

  return (
    <section className={sectionClass}>
      <McpListPane
        disabled={pending}
        onRefresh={onRefresh}
        config={config}
        editingIndex={editingIndex}
        listRef={listRef}
        runtimeEnabled={runtimeEnabled}
        status={status}
        onAddServer={onAddServer}
        onDeleteServer={onDeleteServer}
        onEditServer={onEditServer}
        onMoveServer={onMoveServer}
      />

      <McpEditor
        key={draftSession}
        disabled={pending}
        mcpDraft={mcpDraft}
        onFlushDraft={onFlushDraft}
        selectedServer={selectedServer}
        status={status}
        onAutosizeInput={onAutosizeInput}
        onUpdateDraft={onUpdateDraft}
      />
    </section>
  )
}
