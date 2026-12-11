import { ResourceLabel } from '../ResourceLabel'
import { Box, ChevronRight, File, FileCode2, Folder, Link2, Pencil, Puzzle, SquareChevronDown, SquareChevronRight, UserRound } from 'lucide-react'
import { useId, useRef, useState, type ReactNode, type Ref } from 'react'
import type { PackageFileNode, PackageFilePreview, PackageFileUpdate } from '@shared/packageFiles'
import type { SkillRootKind } from '@shared/types'
import { usePanelState } from '../agent/PanelViewState'
import { contentServices } from '../panels/contentServices'
import { CodeFileEditor } from '../CodeFileEditor'
import { SegmentedControl } from '../SegmentedControl'
import { PackageFileEditDialog } from './PackageFileEditDialog'
import { MarkdownText } from '../chat/MarkdownText'
import { localFilePathFromHref } from '../chat/localFileLinks'
import { SettingsAvailabilityBadge } from './SettingsAvailabilityBadge'

export function packageNodeKey(id: string, path = ''): string { return `${id}\0${path}` }

export function PackageList({ items, label, emptyLabel, onSelect, disabled, pending }: {
  items: readonly { id: string; name: string; description?: string; detail?: string; status?: ReactNode; icon?: ReactNode }[]
  label: string; emptyLabel: string; onSelect(id: string): void; disabled?: boolean; pending?: boolean
}) {
  if (!items.length) return <div className="ui-empty-state ui-empty-state-compact">{emptyLabel}</div>
  return <div className="ui-list ui-list-compact" role="list" aria-label={label} inert={pending} aria-busy={pending || undefined}>
    {items.map(item => <div role="listitem" key={item.id}>
      <button className="ui-list-item ui-list-item-split" type="button" disabled={disabled} onClick={() => { if (!pending) onSelect(item.id) }}>
        <span>
          <strong className={item.icon ? 'ui-row' : undefined}>{item.icon}<ResourceLabel name={item.name} /></strong>
          {item.description && <small>{item.description}</small>}
          {item.detail && <small>{item.detail}</small>}
        </span>
        <div className="ui-row">{item.status}<ChevronRight size={14} aria-hidden="true" /></div>
      </button>
    </div>)}
  </div>
}

export function PackageTreeRoot({ name, count, expanded, selected, onSelect, onExpand, expandLabel, children, icon, source, error }: {
  name: string; count: number; expanded: boolean; selected: boolean; onSelect(): void; onExpand(): void; expandLabel: string; children?: ReactNode; icon?: ReactNode
  source?: SkillRootKind; error?: boolean
}) {
  const SourceIcon = source === 'system' ? Box : source === 'user' ? UserRound : source === 'plugin' ? Puzzle : Folder
  return <div>
    <div className={`settings-skill-tree-row settings-skill-tree-split settings-skill-tree-root${selected ? ' active' : ''}`}>
      <button className="settings-skill-tree-toggle" type="button" aria-expanded={expanded} aria-label={expandLabel} onClick={onExpand}>
        {expanded ? <SquareChevronDown size={14} /> : <SquareChevronRight size={14} />}
      </button>
      <button className="settings-skill-tree-select" type="button" aria-pressed={selected} onClick={onSelect}>
        {icon ?? <SourceIcon size={15} className="settings-package-source-icon" data-source={source} aria-hidden="true" />}<span className="settings-skill-tree-label">{name}</span><em>{count}</em>
        <SettingsAvailabilityBadge disabled={false} error={error} />
      </button>
    </div>
    {expanded && children}
  </div>
}

export function PackageTreeItem({ name, identifier, icon, depth, selected, expanded, badge, status, linked, expandLabel, onExpand, onSelect, onDoubleClick, buttonRef, children }: {
  name: string; identifier?: string; icon?: ReactNode; depth: number; selected: boolean; expanded?: boolean; badge?: string; status?: ReactNode; linked?: boolean
  expandLabel?: string; onExpand?(): void; onSelect(): void; onDoubleClick?(): void; children?: ReactNode
  buttonRef?: Ref<HTMLButtonElement>
}) {
  const identifierId = useId()
  return <div>
    <div className={`settings-skill-tree-row settings-skill-tree-split${selected ? ' active' : ''}`} style={{ paddingLeft: 10 + depth * 16 }}>
      {onExpand ? <button aria-expanded={expanded} aria-label={expandLabel} className="settings-skill-tree-toggle" type="button" onClick={onExpand}>
        {expanded ? <SquareChevronDown size={14} /> : <SquareChevronRight size={14} />}
      </button> : <span className="settings-skill-tree-spacer" />}
      <button className="settings-skill-tree-select" type="button" aria-pressed={selected} aria-label={identifier ? name : undefined} ref={buttonRef}
        aria-describedby={identifier ? identifierId : undefined} onClick={onSelect} onDoubleClick={onDoubleClick}>
        {linked ? <Link2 size={14} /> : icon}<span className="settings-skill-tree-label">{name}</span>
        {badge && <em>{badge}</em>}
        {status}
      </button>
    </div>
    {identifier && <span id={identifierId} hidden>{identifier}</span>}
    {expanded && children}
  </div>
}

export function PackageFileTree({ packageId, parentPath, depth = 0, childrenByKey, expanded, selectedPath, errorPaths = [], onSelect }: {
  packageId: string; parentPath?: string; depth?: number; childrenByKey: Record<string, PackageFileNode[]>; expanded: Set<string>
  selectedPath?: string; errorPaths?: readonly string[]; onSelect(file: PackageFileNode): void
}): ReactNode {
  return (childrenByKey[packageNodeKey(packageId, parentPath)] ?? []).map(file => {
    const expandable = file.kind === 'directory' || file.linkDirectory
    const isExpanded = expanded.has(`files:${packageNodeKey(packageId, file.relativePath)}`)
    const Icon = file.kind === 'symlink' ? Link2 : expandable ? Folder : file.kind === 'text' ? FileCode2 : File
    const path = file.path.replaceAll('\\', '/').replace(/\/$/, '')
    const hasError = errorPaths.some(error => {
      const normalized = error.replaceAll('\\', '/')
      return normalized === path || expandable && normalized.startsWith(path + '/')
    })
    return <div key={file.relativePath}>
      <button className={`settings-skill-tree-row${selectedPath === file.relativePath ? ' active' : ''}`} aria-current={selectedPath === file.relativePath ? 'true' : undefined} style={{ paddingLeft: 10 + depth * 16 }} type="button" onClick={() => onSelect(file)}>
        {expandable ? (isExpanded ? <SquareChevronDown size={14} /> : <SquareChevronRight size={14} />) : <span className="settings-skill-tree-spacer" />}
        <Icon size={14} /><span className="settings-skill-tree-label">{file.name}</span>
        {hasError && <SettingsAvailabilityBadge disabled={false} error />}
      </button>
      {expandable && isExpanded && <PackageFileTree {...{ packageId, childrenByKey, expanded, selectedPath, errorPaths, onSelect }} parentPath={file.relativePath} depth={depth + 1} />}
    </div>
  })
}

export function PackageFileViewer({ preview, file, onOpen, t, onSave, onEdit, emptyText, foldMetadata = true, pending }: {
  preview?: PackageFilePreview; file?: PackageFileNode; onOpen?(path: string): void | Promise<void>; t(key: string): string
  onEdit?(): void; emptyText?: string; foldMetadata?: boolean; pending?: boolean
  onSave?(update: PackageFileUpdate): Promise<void>
}) {
  const [editing, setEditing] = useState<{ preview: PackageFilePreview; onSave: NonNullable<typeof onSave> }>()
  const [source, setSource] = usePanelState('packageFileSource', false)
  const markdown = preview?.kind === 'text' && /\.(md|markdown)$/i.test(preview.name)
  let content: ReactNode = null
  if (preview) {
    let body: ReactNode
    if (markdown && !source) {
      body = !preview.content && emptyText ? <div className="ui-empty-state ui-empty-state-compact">{emptyText}</div>
        : <PackageMarkdownPreview preview={preview} t={t} foldMetadata={foldMetadata} />
    } else if (preview.kind === 'text') {
      body = <CodeFileEditor key={`${preview.path}:${preview.revision ?? preview.content}`} path={preview.path} content={preview.content ?? ''} />
    } else {
      body = <div className="ui-empty-state">{t('settings.skill_binary_preview_unavailable')}</div>
    }
    content = <>
      <div className="settings-detail-heading ui-toolbar ui-toolbar-between"><div>{onOpen ? <button className="ui-link-button" type="button" data-tooltip={t('chat.show_in_folder')} onClick={() => void onOpen(preview.path)}>{preview.relativePath}</button> : <strong>{preview.relativePath}</strong>}</div><div className="ui-row">
        {preview.kind === 'text' && preview.editable && preview.revision && (onEdit || onSave) && <button className="ui-icon-button" type="button" aria-label={t('common.edit')} data-tooltip={t('common.edit')} onClick={onEdit ?? (() => { if (onSave) setEditing({ preview, onSave }) })}><Pencil size={14} /></button>}
        {markdown && <SegmentedControl ariaLabel={t('settings.file_view_mode')} value={source ? 'source' : 'preview'}
          options={[{ value: 'preview', label: t('settings.file_preview') }, { value: 'source', label: t('settings.file_source') }]}
          onChange={value => setSource(value === 'source')} />}
      </div></div>
      {preview.linkTarget && <div className="ui-note"><Link2 size={14} /> {preview.linkTarget} → {preview.resolvedPath}</div>}
      {body}
    </>
  } else if (file) {
    content = <>
      <div className="settings-detail-heading ui-toolbar ui-toolbar-between"><div><button className="ui-link-button" type="button" data-tooltip={t('chat.show_in_folder')} disabled={!onOpen || file.kind === 'symlink' && !file.resolvedPath} onClick={() => void onOpen?.(file.path)}>{file.relativePath}</button></div></div>
      {file.linkTarget && <div className="ui-note"><Link2 size={14} /> {file.linkTarget} → {file.resolvedPath ?? t('settings.skill_link_unavailable')}</div>}
      <div className="ui-empty-state">{t(file.kind === 'directory' || file.linkDirectory ? 'settings.skill_directory_preview' : 'settings.skill_file_preview_unavailable')}</div>
    </>
  }
  return <>
    {content}
    {editing && <PackageFileEditDialog preview={editing.preview} onSave={editing.onSave} onClose={() => setEditing(undefined)} pending={pending} />}
  </>
}

export function PackageMarkdownPreview({ preview, t, foldMetadata = true }: { preview: Pick<PackageFilePreview, 'content' | 'resolvedPath'>; t(key: string): string; foldMetadata?: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const text = preview.content ?? ''
  const metadata = foldMetadata && /^\uFEFF?---[ \t]*\r?\n((?:[^\n]*\n)*?)(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text)
  return <div className="settings-package-markdown" ref={root}>
    {metadata && <details className="settings-package-metadata"><summary>{t('settings.file_metadata')}</summary><pre>{metadata[1].trimEnd()}</pre></details>}
    <MarkdownText text={metadata ? text.slice(metadata[0].length) : text} documentPath={preview.resolvedPath} onNavigate={async href => {
      if (href.startsWith('#')) {
        const id = `document-${decodeURIComponent(href.slice(1))}`
        Array.from(root.current?.querySelectorAll<HTMLElement>('[id]') ?? []).find(element => element.id === id)?.scrollIntoView({ block: 'start' })
      } else {
        const path = localFilePathFromHref(href)
        if (path) await contentServices().files.showItemInFolder(path)
        else await contentServices().app.openExternalUrl(href)
      }
    }} />
  </div>
}
