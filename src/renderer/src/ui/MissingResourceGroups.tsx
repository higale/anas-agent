import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { resourceLocalId } from '@shared/resourceIdentity'
import { CapabilityResourceGroup } from './CapabilityResourceGroup'
import { UI_ICON_SIZE_SMALL } from './uiConstants'

interface MissingResource {
  id: string
  name?: string
  rootId?: string
  rootName?: string
}

/** Group saved references for display only; never resolve them against a renamed directory. */
export function MissingResourceGroups<T extends MissingResource>({ items, roots = [], fallbackLabel, isAllSelected, onSelectionChange, onRemove, canRemove = () => true, selectionDisabled, renderItem }: {
  items: readonly T[]
  roots?: readonly { id: string; name: string }[]
  fallbackLabel: string
  isAllSelected(items: readonly T[]): boolean
  onSelectionChange?(items: readonly T[], checked: boolean): void
  onRemove?(items: readonly T[]): void
  canRemove?(item: T): boolean
  selectionDisabled?: boolean
  renderItem(item: T & { name: string }): ReactNode
}) {
  const { t } = useTranslation()
  const rootNames = new Map(roots.map(root => [root.id, root.name]))
  const groups = new Map<string, { name?: string; items: Array<T & { name: string }> }>()
  for (const item of items) {
    const separator = item.id.lastIndexOf(':')
    const rootId = item.rootId ?? (separator > 0 && separator < item.id.length - 1 ? item.id.slice(0, separator) : '')
    let group = groups.get(rootId)
    if (!group) {
      group = { name: rootNames.get(rootId) ?? item.rootName ?? (rootId ? resourceLocalId(rootId) : undefined), items: [] }
      groups.set(rootId, group)
    }
    group.items.push({ ...item, name: item.name ?? (rootId ? resourceLocalId(item.id) : item.id) })
  }
  return [...groups].map(([rootId, group]) => {
    const removable = group.items.filter(canRemove)
    return <CapabilityResourceGroup key={rootId}
      label={group.name ? `${group.name} · ${t('capabilities.missing_references')}` : fallbackLabel}
      ariaLabel={rootId || fallbackLabel} tooltip={rootId || undefined}
      inactiveReason={t('capabilities.missing_references')} count={group.items.length}
      allSelected={isAllSelected(group.items)} selectionDisabled={selectionDisabled}
      actions={onRemove && removable.length > 0 && <button type="button" className="ui-icon-button" disabled={selectionDisabled}
        aria-label={t('capabilities.remove_missing_group')} data-tooltip={t('capabilities.remove_missing_group')}
        onClick={() => onRemove(removable)}><X size={UI_ICON_SIZE_SMALL} aria-hidden="true" /></button>}
      onSelectionChange={onSelectionChange ? checked => onSelectionChange(group.items, checked) : undefined}>
      <div className="ui-grid-auto">{group.items.map(renderItem)}</div>
    </CapabilityResourceGroup>
  })
}
