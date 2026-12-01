import { ArrowDown, ArrowUp, Minus, Plus, RefreshCw, Trash2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { UI_ICON_SIZE_LARGE } from '../uiConstants'

interface SettingsListActionsProps {
  addLabel: string
  canDelete: boolean
  canMoveDown: boolean
  canMoveUp: boolean
  deleteLabel: string
  disabled?: boolean
  addControl?: ReactNode
  additionalActions?: ReactNode
  leading?: ReactNode
  onAdd: () => void | Promise<void>
  onDelete: () => void | Promise<void>
  onMove?: (direction: -1 | 1) => void | Promise<void>
}

export function SettingsListActions({
  addLabel,
  canDelete,
  canMoveDown,
  canMoveUp,
  deleteLabel,
  disabled = false,
  addControl,
  additionalActions,
  leading,
  onAdd,
  onDelete,
  onMove
}: SettingsListActionsProps) {
  const { t } = useTranslation()

  return (
    <div className={leading ? 'ui-toolbar ui-toolbar-between' : 'ui-toolbar'}>
      {leading}
      <div className="ui-toolbar">
        {additionalActions}
        {addControl ?? (
          <button className="ui-icon-button" type="button" aria-label={addLabel} data-tooltip={addLabel} disabled={disabled} onClick={() => void onAdd()}>
            <Plus size={UI_ICON_SIZE_LARGE} />
          </button>
        )}
        <button
          className="ui-icon-button"
          type="button"
          aria-label={deleteLabel}
          data-tooltip={deleteLabel}
          disabled={disabled || !canDelete}
          onClick={() => void onDelete()}
        >
          <Minus size={UI_ICON_SIZE_LARGE} />
        </button>
        {onMove && (
          <>
            <button
              className="ui-icon-button"
              type="button"
              aria-label={t('common.move_up')}
              data-tooltip={t('common.move_up')}
              disabled={disabled || !canMoveUp}
              onClick={() => void onMove(-1)}
            >
              <ArrowUp size={UI_ICON_SIZE_LARGE} />
            </button>
            <button
              className="ui-icon-button"
              type="button"
              aria-label={t('common.move_down')}
              data-tooltip={t('common.move_down')}
              disabled={disabled || !canMoveDown}
              onClick={() => void onMove(1)}
            >
              <ArrowDown size={UI_ICON_SIZE_LARGE} />
            </button>
          </>
        )}
      </div>
    </div>
  )
}

interface SettingsSelectionButtonsProps {
  create?: { label: string; tooltip?: string; disabled?: boolean; onClick(): void }
  createControl?: ReactNode
  moveUpLabel: string
  moveDownLabel: string
  deleteLabel: string
  targetName?: string
  disabled?: boolean
  pending?: boolean
  onMoveUp?: () => void
  onMoveDown?: () => void
  onDelete?: () => void
}

export function SettingsSelectionButtons({ create, createControl, moveUpLabel, moveDownLabel, deleteLabel, targetName, disabled, pending, onMoveUp, onMoveDown, onDelete }: SettingsSelectionButtonsProps) {
  const { t } = useTranslation()
  const tooltip = (action: string) => targetName ? t('settings.package_action_target', { action, name: targetName }) : action
  return <div className="ui-row" inert={pending} aria-busy={pending || undefined}>
    {createControl ?? (create && <button className="ui-icon-button" type="button" disabled={disabled || create.disabled} aria-label={create.label} data-tooltip={create.tooltip ?? create.label} onClick={pending ? undefined : create.onClick}><Plus size={14} aria-hidden="true" /></button>)}
    <button className="ui-icon-button" type="button" disabled={disabled || !onMoveUp} aria-label={moveUpLabel} data-tooltip={tooltip(moveUpLabel)} onClick={pending ? undefined : onMoveUp}><ArrowUp size={14} /></button>
    <button className="ui-icon-button" type="button" disabled={disabled || !onMoveDown} aria-label={moveDownLabel} data-tooltip={tooltip(moveDownLabel)} onClick={pending ? undefined : onMoveDown}><ArrowDown size={14} /></button>
    <button className="ui-icon-button ui-button-danger" type="button" disabled={disabled || !onDelete} aria-label={deleteLabel} data-tooltip={tooltip(deleteLabel)} onClick={pending ? undefined : onDelete}><Trash2 size={14} /></button>
  </div>
}

export function SettingsSelectionActions({ refreshLabel, refreshTooltip, refreshDisabled, onRefresh, ...selection }: SettingsSelectionButtonsProps & {
  refreshLabel?: string
  refreshTooltip?: string
  refreshDisabled?: boolean
  onRefresh?: () => void
}) {
  return <div className="ui-list-pane-header" inert={selection.pending} aria-busy={selection.pending || undefined}>
    <div className={onRefresh ? 'ui-toolbar ui-toolbar-between' : 'ui-toolbar'}>
      {onRefresh && <button className="ui-icon-button" type="button" disabled={refreshDisabled ?? selection.disabled} aria-label={refreshLabel} data-tooltip={refreshTooltip ?? refreshLabel} onClick={selection.pending ? undefined : onRefresh}><RefreshCw size={14} /></button>}
      <SettingsSelectionButtons {...selection} />
    </div>
  </div>
}
