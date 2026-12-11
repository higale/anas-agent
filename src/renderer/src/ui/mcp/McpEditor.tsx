import type { FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppConfigSnapshot, McpServerType, McpToolStatus } from '@shared/types'
import { CheckboxButton } from '../CheckboxButton'
import { CommitTextInput } from '../CommitTextField'
import { SegmentedControl } from '../SegmentedControl'
import { PlatformTextField, PlatformValueEditor } from '../PlatformValueEditor'
import { literalCommandTokens } from '@shared/commandArguments'
import { parseMcpHttpHeaders } from '@shared/mcpHeaders'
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
          <PlatformTextField label={t('settings.command')} value={mcpDraft.command} onCommit={command => onUpdateDraft({ command })} placeholder="npx" disabled={disabled} />
          <PlatformTextField label={t('settings.arguments')} value={mcpDraft.argsText} onCommit={argsText => onUpdateDraft({ argsText })}
            placeholder={'-y @modelcontextprotocol/server-filesystem "C:\\Users\\user\\My Files"'} disabled={disabled} validate={literalCommandTokens} />
          <PlatformTextField label={t('settings.working_directory')} value={mcpDraft.workingDir} onCommit={workingDir => onUpdateDraft({ workingDir })}
            placeholder={workingDirectoryPlaceholder ?? t('settings.mcp_working_directory_placeholder')} disabled={disabled} />
          <PlatformTextField label={t('settings.environment')} value={mcpDraft.envText} onCommit={envText => onUpdateDraft({ envText })}
            placeholder="KEY=value" disabled={disabled} multiline />
        </>
      ) : (
        <>
          <PlatformTextField label={t('settings.url')} value={mcpDraft.url} onCommit={url => onUpdateDraft({ url })}
            placeholder={mcpDraft.type === 'sse' ? 'https://example.com/sse' : 'https://example.com/mcp'} disabled={disabled} />
          <PlatformValueEditor label={t('settings.mcp_headers')} value={mcpDraft.headersText} emptyValue="" disabled={disabled}
            onChange={headersText => onUpdateDraft({ headersText })} validate={parseMcpHttpHeaders}
            renderField={({ label, labelIcon, value, onChange, disabled, actions, inputActions }) => <McpHeadersField label={label} labelIcon={labelIcon} value={value} labelActions={actions} inputActions={inputActions}
              onAutosizeInput={onAutosizeInput} onCommit={onChange} disabled={disabled} />} />
        </>
      )}

      {selectedServer && <McpRuntimeControls key={selectedServer.id} id={selectedServer.id}
        status={status} onFlushDraft={onFlushDraft} actions={runtimeActions} />}
    </div>
  )
}
