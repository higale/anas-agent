import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppConfigSnapshot, McpToolStatus } from '@shared/types'
import { SettingsSelectionActions } from '../settings/SettingsListActions'
import { SettingsAvailabilityBadge } from '../settings/SettingsAvailabilityBadge'
import { mcpErrorStatus, mcpLoadedStatus, mcpServerRuntimeStatus } from './mcpDraft'

interface McpListPaneProps {
  config: Pick<AppConfigSnapshot, 'mcpServers'> | undefined
  disabled?: boolean
  onRefresh?(): Promise<void>
  editingIndex?: number
  listRef: RefObject<HTMLDivElement | null>
  runtimeEnabled: boolean
  status: McpToolStatus | undefined
  onAddServer: () => void | Promise<void>
  onDeleteServer: () => void | Promise<void>
  onEditServer: (index: number) => void | Promise<void>
  onMoveServer: (direction: -1 | 1) => void | Promise<void>
}

export function McpListPane({
  config,
  disabled = false,
  onRefresh,
  editingIndex,
  listRef,
  runtimeEnabled,
  status,
  onAddServer,
  onDeleteServer,
  onEditServer,
  onMoveServer
}: McpListPaneProps) {
  const { t } = useTranslation()
  const servers = config?.mcpServers ?? []
  const selectedPosition = servers.findIndex(server => server.index === editingIndex)
  const selectedServer = servers[selectedPosition]
  const selectedName = selectedServer ? selectedServer.name || selectedServer.id || t('settings.mcp_server_fallback_name', { index: selectedServer.index }) : undefined

  return (
    <div className="ui-list-pane">
      <SettingsSelectionActions
        refreshLabel={t('common.refresh')} onRefresh={onRefresh ? () => void onRefresh() : undefined}
        create={{ label: t('settings.new_mcp_server'), disabled: !config, onClick: () => void onAddServer() }}
        moveUpLabel={t('common.move_up')} moveDownLabel={t('common.move_down')}
        deleteLabel={t('settings.delete_mcp_server')} targetName={selectedName} disabled={disabled}
        onMoveUp={selectedPosition > 0 ? () => void onMoveServer(-1) : undefined}
        onMoveDown={selectedPosition >= 0 && selectedPosition < servers.length - 1 ? () => void onMoveServer(1) : undefined}
        onDelete={selectedServer ? () => void onDeleteServer() : undefined}
      />
      <div className="ui-scroll-list ui-list" ref={listRef}>
        {config && config.mcpServers.length === 0 && <div className="ui-empty-state ui-empty-state-compact">{t('settings.no_mcp_servers_configured')}</div>}
        {config?.mcpServers.map((server) => {
          const runtimeStatus = runtimeEnabled ? mcpServerRuntimeStatus(status, server) : undefined
          const loaded = runtimeEnabled ? mcpLoadedStatus(status, server) : undefined
          const errorText = runtimeEnabled ? mcpErrorStatus(status, server) : undefined
          const loading = runtimeStatus?.state === 'starting'
          const detailText = loaded
            ? t('settings.tools_count', { count: loaded.toolCount })
            : errorText
              ? t('settings.load_failed')
              : loading
                ? t('settings.waiting_for_tools')
                : ''
          return (
            <button
              className={server.index === editingIndex ? 'ui-list-item-split ui-list-item ui-list-item-active active' : 'ui-list-item-split ui-list-item'}
              key={server.id}
              type="button"
              disabled={disabled}
              aria-pressed={server.index === editingIndex}
              onClick={() => void onEditServer(server.index)}
            >
              <span>
                <strong>{server.name || t('settings.mcp_server_fallback_name', { index: server.index })}</strong>
                <small className="ui-list-item-meta">
                  {server.type.toUpperCase()}{detailText ? ` · ${detailText}` : ''}
                </small>
              </span>
              <span className="ui-row">
                {(!server.enabled || errorText) && <SettingsAvailabilityBadge disabled={!server.enabled} error={Boolean(errorText)} />}
                {runtimeStatus?.state === 'ready' ? (
                  <em className="ui-list-item-badge ui-badge-success">{t('settings.running')}</em>
                ) : loading ? (
                  <em className="ui-list-item-badge ui-badge-warning">{t('settings.pending')}</em>
                ) : null}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
