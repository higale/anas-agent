import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { CapabilityResourceGroup } from './CapabilityResourceGroup'
import { UI_ICON_SIZE_SMALL } from './uiConstants'
import type { ResourceSelectionMode } from '@shared/resourceSelection'

interface MissingResource {
  id: string
  name?: string
  rootId?: string
  rootName?: string
}

/** Group saved references for display only; never resolve them against a renamed directory. */
export function MissingResourceGroups<T extends MissingResource>({ items, roots = [], fallbackLabel, isAllSelected, onSelectionChange, onRemove, canRemove = () => true, selectionDisabled, renderItem, sourceModes = {}, onSourceModeChange }: {
  items: readonly T[]
  roots?: readonly { id: string; name: string }[]
  fallbackLabel: string
  isAllSelected(items: readonly T[]): boolean
  onSelectionChange?(items: readonly T[], checked: boolean): void
  onRemove?(items: readonly T[], missingSource?: string): void
  sourceModes?: Record<string, ResourceSelectionMode>
  onSourceModeChange?(ids: readonly string[], mode: ResourceSelectionMode): void
  canRemove?(item: T): boolean
  selectionDisabled?: boolean
  renderItem(item: T & { name: string }): ReactNode
}) {
  const { t } = useTranslation()
  const rootNames = new Map(roots.map(root => [root.id, root.name]))
  const groups = new Map<string, { name?: string; items: Array<T & { name: string }> }>()
  for (const id of Object.keys(sourceModes)) if (!rootNames.has(id)) groups.set(id, { items: [] })
  for (const item of items) {
    const separator = item.id.lastIndexOf(':')
    const rootId = item.rootId ?? (separator > 0 && separator < item.id.length - 1 ? item.id.slice(0, separator) : '')
    let group = groups.get(rootId)
    if (!group) {
      group = { name: rootNames.get(rootId) ?? item.rootName, items: [] }
      groups.set(rootId, group)
    }
    group.items.push({ ...item, name: item.name ?? t('capabilities.deleted') })
  }
  return [...groups].map(([rootId, group]) => {
    const removable = group.items.filter(canRemove)
    return <CapabilityResourceGroup key={rootId}
      label={group.name ? `${group.name} · ${t('capabilities.missing_references')}` : fallbackLabel}
      ariaLabel={group.name || fallbackLabel}
      inactiveReason={t('capabilities.missing_references')} count={group.items.length}
      allSelected={isAllSelected(group.items)} selectionDisabled={selectionDisabled || Boolean(onSelectionChange && sourceModes[rootId] && sourceModes[rootId] !== 'custom') || !group.items.length}
      sourceMode={onSourceModeChange && Object.hasOwn(sourceModes, rootId) ? { value: sourceModes[rootId], disabled: selectionDisabled,
        onChange: mode => onSourceModeChange([rootId], mode) } : undefined}
      actions={onRemove && (removable.length > 0 || !rootNames.has(rootId) && Object.hasOwn(sourceModes, rootId)) && <button type="button" className="ui-icon-button" disabled={selectionDisabled}
        aria-label={t('capabilities.remove_missing_group')} data-tooltip={t('capabilities.remove_missing_group')}
        onClick={() => onRemove(removable, rootNames.has(rootId) ? undefined : rootId)}><X size={UI_ICON_SIZE_SMALL} aria-hidden="true" /></button>}
      onSelectionChange={onSelectionChange ? checked => onSelectionChange(group.items, checked) : undefined}>
      <div className="ui-grid-auto">{group.items.map(renderItem)}</div>
    </CapabilityResourceGroup>
  })
}
