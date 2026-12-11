import type { FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppConfigSnapshot, McpServerType, McpToolStatus } from '@shared/types'
import { CheckboxButton } from '../CheckboxButton'
import { CommitTextInput, CommitTextarea } from '../CommitTextField'
import { SegmentedControl } from '../SegmentedControl'
import { UI_TEXTAREA_ROWS_COMPACT } from '../uiConstants'
import { McpRuntimeControls, type McpRuntimeActions } from './McpRuntimeControls'
import { McpHeadersField } from './McpHeadersField'
import { mcpDraftHasTools, type McpDraft } from './mcpDraft'

type SelectedMcpServer = AppConfigSnapshot['mcpServers'][number]

interface McpEditorProps {
  className?: string
  allowUndiscoveredTools?: boolean
  runtimeActions?: McpRuntimeActions
  workingDirectoryPlaceholder?: string
  disabled?: boolean
  mcpDraft: McpDraft
  onFlushDraft(): Promise<string>
  selectedServer?: SelectedMcpServer
  status: McpToolStatus | undefined
  onAutosizeInput: (event: FormEvent<HTMLTextAreaElement>) => void
  onUpdateDraft: (update: Partial<McpDraft>) => void
}

export function McpEditor({
  className = 'ui-editor',
  runtimeActions, allowUndiscoveredTools = false,
  workingDirectoryPlaceholder,
  disabled = false,
  mcpDraft,
  onFlushDraft,
  selectedServer,
  status,
  onAutosizeInput,
  onUpdateDraft
}: McpEditorProps) {
  const { t } = useTranslation()
  const enableBlocked = !allowUndiscoveredTools && !mcpDraft.enabled && !mcpDraftHasTools(mcpDraft, status)
  const transportOptions = [
    { value: 'stdio', label: 'STDIO' },
    { value: 'http', label: 'HTTP' },
    { value: 'sse', label: 'SSE' }
  ] as const

  return (
    <div className={className}>
      <div className="ui-toolbar ui-toolbar-between">
        <SegmentedControl<McpServerType>
          ariaLabel={t('settings.transport')}
          disabled={disabled}
          options={transportOptions}
          value={mcpDraft.type}
          onChange={(type) => onUpdateDraft({ type })}
        />
        <div className="ui-push-end"><CheckboxButton
          checked={mcpDraft.enabled}
          disabled={disabled || enableBlocked}
          tooltip={enableBlocked ? t('settings.mcp_tools_required_enable') : undefined}
          label={t('settings.enabled')}
          onChange={(enabled) => onUpdateDraft({ enabled })}
        /></div>
      </div>
      <div className="ui-resource-identity-fields">
        <label className="ui-resource-identity-field"><span>{t('settings.name')}</span>
          <CommitTextInput className="ui-input" value={mcpDraft.name} onCommit={name => onUpdateDraft({ name })} disabled={disabled} />
        </label>
        <label className="ui-resource-identity-field"><span data-tooltip={t('resource.id_hint')}>{t('resource.id')}</span>
          <CommitTextInput className="ui-input" value={mcpDraft.id} onCommit={id => onUpdateDraft({ id })} disabled={disabled} />
        </label>
      </div>
      {mcpDraft.type === 'stdio' ? (
        <>
          <label className="ui-field-stack">
            <span>{t('settings.command')}</span>
            <CommitTextInput value={mcpDraft.command} onCommit={(command) => onUpdateDraft({ command })} placeholder="npx" disabled={disabled} />
          </label>
          <label className="ui-field-stack">
            <span>{t('settings.arguments')}</span>
            <CommitTextInput
              value={mcpDraft.argsText}
              onCommit={(argsText) => onUpdateDraft({ argsText })}
              placeholder={'-y @modelcontextprotocol/server-filesystem "C:\\Users\\user\\My Files"'}
              disabled={disabled}
            />
          </label>
          <label className="ui-field-stack">
            <span>{t('settings.working_directory')}</span>
            <CommitTextInput
              value={mcpDraft.workingDir}
              onCommit={(workingDir) => onUpdateDraft({ workingDir })}
              placeholder={workingDirectoryPlaceholder ?? t('settings.mcp_working_directory_placeholder')}
              disabled={disabled}
            />
          </label>
          <label className="ui-field-stack">
            <span>{t('settings.environment')}</span>
            <CommitTextarea
              className="ui-autosize-textarea ui-code-textarea"
              data-max-height="none"
              value={mcpDraft.envText}
              onInput={onAutosizeInput}
              onCommit={(envText) => onUpdateDraft({ envText })}
              placeholder="KEY=value"
              rows={UI_TEXTAREA_ROWS_COMPACT}
              disabled={disabled}
            />
          </label>
        </>
      ) : (
        <>
          <label className="ui-field-stack">
            <span>{t('settings.url')}</span>
            <CommitTextInput value={mcpDraft.url} onCommit={(url) => onUpdateDraft({ url })} placeholder={mcpDraft.type === 'sse' ? 'https://example.com/sse' : 'https://example.com/mcp'} disabled={disabled} />
          </label>
          <McpHeadersField value={mcpDraft.headersText} onAutosizeInput={onAutosizeInput}
            onCommit={(headersText) => onUpdateDraft({ headersText })} disabled={disabled} />
        </>
      )}

      {selectedServer && <McpRuntimeControls key={selectedServer.id} id={selectedServer.id}
        enabled={mcpDraft.enabled} status={status} onFlushDraft={onFlushDraft} actions={runtimeActions} />}
    </div>
  )
}
