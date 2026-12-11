import { ResourceNameEditor } from '../ResourceIdentityFields'
import stableStringify from 'fast-json-stable-stringify'
import { SettingsSelectionActions } from './SettingsListActions'
import { errorDetail } from '@shared/recovery'
import { ListTree, Pencil } from 'lucide-react'
import { ToolsIcon } from '../ToolsIcon'
import { useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppConfigSnapshot } from '@shared/types'
import type { ToolLoadError, ToolPackage, ToolRoot, ToolSnapshot } from '@shared/toolPackages'
import type { PackageFileNode, PackageFilePreview } from '@shared/packageFiles'
import { getCustomToolCommandFile, type CustomToolSave } from '@shared/customTools'
import { PlatformValueDisplay } from '../PlatformValueEditor'
import { CustomToolEditor, type CustomToolEditorSection } from './CustomToolEditor'
import { ToolParameters } from './ToolParameters'
import { CheckboxButton } from '../CheckboxButton'
import { ConfirmDialog } from '../dialogs/ConfirmDialog'
import { notice } from '../notice'
import { PackageList, PackageTreeRoot, PackageTreeItem, PackageFileTree, PackageFileViewer, packageNodeKey } from './PackageTree'
import { SettingsAvailabilityBadge } from './SettingsAvailabilityBadge'
import { PackageActions } from './PackageActions'
import { useScrollReset } from '../useScrollReset'

const toolNoticeId = 'settings-tool-status'

type Selection = { kind: 'all' } | { kind: 'root'; id: string } | { kind: 'tool'; id: string } | { kind: 'file'; id: string; file: PackageFileNode }

export function CustomToolsGroup({ actionsTarget = null, tools, onConfigChange, catalogNavigation, catalogView, catalogKey, onSelectCustom }: {
  actionsTarget?: HTMLElement | null
  tools: ToolPackage[]; onConfigChange: Dispatch<SetStateAction<AppConfigSnapshot | undefined>>
  catalogNavigation?: ReactNode; catalogView?: ReactNode; catalogKey?: string; onSelectCustom?(): void
}) {
  const { t } = useTranslation()
  const [snapshot, setSnapshot] = useState<ToolSnapshot>()
  const [selection, setSelection] = useState<Selection>()
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [children, setChildren] = useState<Record<string, PackageFileNode[]>>({})
  const [preview, setPreview] = useState<PackageFilePreview>()
  const [editing, setEditing] = useState<(ToolPackage | { rootId: string }) & { expected: CustomToolSave['expected']; initialSection?: CustomToolEditorSection }>()
  const [deleting, setDeleting] = useState<ToolPackage & { rootPath: string }>()
  const [removing, setRemoving] = useState<ToolRoot>()
  const [creating, setCreating] = useState<{ tool: ToolPackage; path: string }>()
  const [working, setBusy] = useState(false)
  const [savingDirectory, setSavingDirectory] = useState(false)
  const [directoryRefresh, setDirectoryRefresh] = useState<{ selection: Selection; error?: string }>()
  const directoryRefreshBusy = useRef(false)
  const directoryPending = savingDirectory || Boolean(directoryRefresh)
  const busy = working || directoryPending
  const [savingEnabled, setSavingEnabled] = useState(false)
  const tree = useRef<HTMLDivElement>(null)
  const request = useRef(0)
  const catalogRequest = useRef(0)
  const catalogIdentity = useRef('')
  const mounted = useRef(false)
  const showingCatalog = Boolean(catalogView)
  const detailRef = useScrollReset(showingCatalog ? `catalog:${catalogKey}` : JSON.stringify([
    selection?.kind, selection && 'id' in selection ? selection.id : undefined, selection?.kind === 'file' ? selection.file.relativePath : undefined]))
  const selected = selection && 'id' in selection ? snapshot?.tools.find(tool => tool.id === selection.id) : undefined
  const root = selection?.kind === 'root' ? snapshot?.roots.find(root => root.id === selection.id) : undefined
  const groupTools = selection?.kind === 'all' ? snapshot?.tools ?? []
    : root ? snapshot?.tools.filter(tool => tool.rootId === root.id) ?? [] : undefined
  const external = snapshot?.roots.filter(root => root.source === 'external') ?? []
  const rootIndex = external.findIndex(item => item.id === root?.id)
  const peers = snapshot?.tools.filter(tool => tool.rootId === selected?.rootId) ?? []
  const index = peers.findIndex(tool => tool.id === selected?.id)
  const roots = [...(snapshot?.roots ?? [])].sort((a, b) => ({ system: -2, subagent: -1, user: 0, project: 1, external: 2, expert: 3 }[a.source] - { system: -2, subagent: -1, user: 0, project: 1, external: 2, expert: 3 }[b.source]))
  const rootLabel = (root: ToolRoot) => root.source === 'user' ? t('settings.skill_group_user') : root.source === 'system' ? t('settings.skill_group_system') : root.name
  const selectedRoot = !showingCatalog ? root ?? roots.find(item => item.id === selected?.rootId) : undefined
  const actionRoot = selectedRoot && !selectedRoot.error && (selectedRoot.source === 'user' || selectedRoot.source === 'external') ? selectedRoot : undefined
  const selectedTool = !showingCatalog && selection?.kind === 'tool' && (selected?.source === 'user' || selected?.source === 'external') ? selected : undefined
  const loadErrorText = (error: ToolLoadError) => [
    t(`custom_tools.load_error_${error.code}`), error.path,
    ['invalid_json', 'invalid_definition', 'read_failed'].includes(error.code) ? error.detail : undefined
  ].filter(Boolean).join('\n')
  const renderLoadError = (error: ToolLoadError) => <div role="alert" className="ui-note ui-note-danger">
    {loadErrorText(error).split('\n').map((line, index) => <p key={index}>{line}</p>)}
  </div>

  useEffect(() => {
    if (directoryPending) return
    let active = true
    const generation = ++catalogRequest.current
    void window.gale.tools.get().then(value => {
      if (!active || generation !== catalogRequest.current) return
      setSnapshot(value); notice.dismiss(toolNoticeId)
      const identity = JSON.stringify([value.roots.map(root => [root.id, root.path]), value.tools.map(tool => [tool.id, tool.directory])])
      if (identity !== catalogIdentity.current) {
        catalogIdentity.current = identity
        setChildren({}); setPreview(undefined); request.current++
        setExpanded(current => new Set([...current].filter(key => !key.startsWith('files:'))))
      }
    }).catch(reason => { if (active && generation === catalogRequest.current) notice.error(errorDetail(reason), { id: toolNoticeId }) })
    return () => { active = false }
  }, [tools, directoryPending])

  useEffect(() => {
    mounted.current = true
    const pendingRequest = request
    const pendingCatalog = catalogRequest
    return () => { mounted.current = false; pendingRequest.current++; pendingCatalog.current++; notice.dismiss(toolNoticeId) }
  }, [])

  useEffect(() => {
    if (!showingCatalog) return
    request.current++
    notice.dismiss(toolNoticeId)
  }, [showingCatalog])

  useEffect(() => {
    if (selection?.kind === 'file') tree.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [selection])

  async function refresh(nextSelection?: Selection) {
    const generation = ++catalogRequest.current
    request.current++; notice.dismiss(toolNoticeId)
    try {
      const value = await window.gale.tools.get()
      if (generation !== catalogRequest.current) return
      setSnapshot(value); setChildren({}); setPreview(undefined); request.current++
      if (nextSelection) setSelection(nextSelection)
      setExpanded(current => new Set([...current].filter(key => !key.startsWith('files:'))))
      const config = await window.gale.tools.refresh()
      if (generation === catalogRequest.current) onConfigChange(current => current ? { ...current, customTools: config.customTools } : current)
    } catch (reason) {
      if (generation === catalogRequest.current) throw reason
    }
  }
  async function refreshAfterWrite() {
    const generation = ++catalogRequest.current
    try {
      const value = await window.gale.tools.get()
      if (generation !== catalogRequest.current) return
      setSnapshot(value)
    } catch (reason) {
      if (generation === catalogRequest.current) notice.error(errorDetail(reason), { id: toolNoticeId })
    }
    if (generation !== catalogRequest.current) return
    try {
      const config = await window.gale.tools.refresh()
      if (generation === catalogRequest.current) onConfigChange(current => current ? { ...current, customTools: config.customTools } : current)
    } catch (reason) {
      if (generation === catalogRequest.current) notice.error(errorDetail(reason), { id: toolNoticeId })
    }
  }
  async function mutate(action: () => Promise<unknown>) {
    setBusy(true); notice.dismiss(toolNoticeId)
    try { if (await action() !== false) await refresh() }
    catch (reason) { notice.error(errorDetail(reason), { id: toolNoticeId }) }
    finally { setBusy(false) }
  }
  async function updateDirectory(id: string, value: { id: string; name: string }) {
    setSavingDirectory(true)
    try {
      await window.gale.tools.updateDirectory(id, value)
      const next: Selection = { kind: 'root', id: value.id }
      setDirectoryRefresh({ selection: next })
      await refreshDirectory(next)
    } finally { setSavingDirectory(false) }
  }
  async function refreshDirectory(next: Selection) {
    if (directoryRefreshBusy.current) return
    directoryRefreshBusy.current = true
    setDirectoryRefresh({ selection: next })
    try { await refresh(next); setDirectoryRefresh(undefined) }
    catch (reason) {
      // The ID write succeeded. Keep stale tool IDs inert and retry only the catalog read.
      setDirectoryRefresh({ selection: next, error: errorDetail(reason) })
    } finally { directoryRefreshBusy.current = false }
  }
  async function updateEnabled(id: string, enabled: boolean) {
    const original = snapshot?.tools.find(tool => tool.id === id)
    if (!original) return
    const applyEnabled = (items: ToolPackage[]) => {
      let changed = false
      const next = items.map(tool => {
        if (tool.id !== id || tool.source !== original.source || tool.directory !== original.directory
          || stableStringify(tool.definition) !== stableStringify(original.definition) || tool.enabled === enabled) return tool
        changed = true
        return { ...tool, enabled }
      })
      return changed ? next : items
    }
    catalogRequest.current++
    setSavingEnabled(true); notice.dismiss(toolNoticeId)
    try {
      await window.gale.tools.setEnabled(id, enabled)
      // The committed write belongs to the application, even if its settings view closed.
      onConfigChange(current => {
        if (!current) return current
        const customTools = applyEnabled(current.customTools)
        return customTools === current.customTools ? current : { ...current, customTools }
      })
      if (!mounted.current) return
      setSnapshot(current => {
        if (!current) return current
        const tools = applyEnabled(current.tools)
        return tools === current.tools ? current : { ...current, tools }
      })
      // Reads started before the write committed can still contain the old switch value.
      const generation = ++catalogRequest.current
      try {
        const config = await window.gale.tools.refresh()
        if (generation !== catalogRequest.current) return
        setSnapshot(current => current ? { ...current, tools: config.customTools } : current)
        onConfigChange(current => current ? { ...current, customTools: config.customTools } : current)
      } catch (reason) {
        if (generation === catalogRequest.current) notice.error(errorDetail(reason), { id: toolNoticeId })
      }
    } catch (reason) { notice.error(errorDetail(reason), { id: toolNoticeId }) }
    finally { if (mounted.current) setSavingEnabled(false) }
  }
  function toggle(key: string) {
    setExpanded(current => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next })
  }
  function editTool(tool: ToolPackage, initialSection?: CustomToolEditorSection) {
    const root = roots.find(root => root.id === tool.rootId)
    if (!root || !tool.definition) return
    setEditing({ ...tool, initialSection, expected: { rootPath: root.resolvedPath ?? root.path, definition: structuredClone(tool.definition) } })
  }
  function select(value: Selection, toolRootId?: string) {
    request.current++; notice.dismiss(toolNoticeId); setPreview(undefined); setSelection(value); onSelectCustom?.()
    if (value.kind === 'tool') {
      const rootId = toolRootId ?? snapshot?.tools.find(tool => tool.id === value.id)?.rootId
      if (rootId) setExpanded(current => current.has('all') ? current : new Set([...current, rootId]))
    }
  }
  async function expandFiles(id: string, path?: string) {
    notice.dismiss(toolNoticeId)
    const revision = request.current
    try {
      const key = packageNodeKey(id, path)
      if (!children[key]) {
        const items = await window.gale.tools.listFiles(id, path)
        if (request.current !== revision) return
        setChildren(current => ({ ...current, [key]: items }))
      }
      toggle(`files:${key}`)
    } catch (reason) { if (revision === request.current) notice.error(errorDetail(reason), { id: toolNoticeId }) }
  }
  async function selectFile(id: string, file: PackageFileNode) {
    select({ kind: 'file', id, file })
    if (file.kind === 'directory' || file.linkDirectory) { await expandFiles(id, file.relativePath); return }
    const revision = request.current
    try {
      const value = await window.gale.tools.readFile(id, file.relativePath)
      if (revision === request.current) setPreview(value)
    } catch (reason) { if (revision === request.current) notice.error(errorDetail(reason), { id: toolNoticeId }) }
  }
  async function locateCommandFile(tool: ToolPackage, path: string) {
    const revision = ++request.current
    notice.dismiss(toolNoticeId)
    const loaded: Record<string, PackageFileNode[]> = {}
    const parents: string[] = []
    let parent: string | undefined
    let file: PackageFileNode | undefined
    const parts = path.split('/')
    try {
      const exists = await window.gale.tools.fileExists(tool.id, path)
      if (request.current !== revision) return
      if (!exists) {
        if (tool.source === 'system') notice.error(t('custom_tools.command_file_unlisted'), { description: path })
        else setCreating({ tool, path })
        return
      }
      for (const [index, name] of parts.entries()) {
        const key = packageNodeKey(tool.id, parent)
        const nodes = await window.gale.tools.listFiles(tool.id, parent)
        if (request.current !== revision) return
        loaded[key] = nodes
        parents.push(`files:${key}`)
        file = nodes.find(node => node.name === name)
        if (!file) {
          const matches = nodes.filter(node => node.name.toLowerCase() === name.toLowerCase())
          if (matches.length === 1) file = matches[0]
        }
        if (!file) {
          notice.error(t('custom_tools.command_file_unlisted'), { id: toolNoticeId, description: path })
          return
        }
        if (index < parts.length - 1 && file.kind !== 'directory' && !file.linkDirectory) {
          notice.error(t('custom_tools.load_error_not_directory'), { id: toolNoticeId, description: file.relativePath })
          return
        }
        parent = file.relativePath
      }
      if (!file) return
      if (file.kind === 'directory' || file.linkDirectory) {
        notice.error(t('custom_tools.load_error_not_file'), { id: toolNoticeId, description: path })
        return
      }
      setChildren(current => ({ ...current, ...loaded }))
      setExpanded(current => new Set([...current, tool.rootId, ...parents]))
      await selectFile(tool.id, file)
    } catch (reason) {
      if (request.current === revision) notice.error(t('custom_tools.command_file_failed'), { id: toolNoticeId, description: errorDetail(reason) })
    }
  }
  async function createCommandFile(tool: ToolPackage, path: string) {
    const revision = ++request.current
    setBusy(true)
    try {
      await window.gale.tools.createFile(tool.id, path, tool.definition?.directory ?? tool.directory)
      if (request.current === revision) await locateCommandFile(tool, path)
    } catch (reason) {
      if (request.current === revision) notice.error(t('custom_tools.command_file_create_failed'), { id: toolNoticeId, description: errorDetail(reason) })
    } finally { setBusy(false) }
  }
  function renderTool(tool: ToolPackage, showSource = false) {
    const isExpanded = expanded.has(`files:${packageNodeKey(tool.id)}`)
    return <PackageTreeItem key={tool.id} name={tool.name} icon={<ToolsIcon size={14} aria-hidden="true" />} depth={1} selected={selection?.kind === 'tool' && selection.id === tool.id && !catalogView}
      expanded={isExpanded} badge={showSource ? rootLabel(roots.find(root => root.id === tool.rootId)!) : undefined}
      status={<SettingsAvailabilityBadge disabled={tool.enabled === false} error={Boolean(tool.error)} />}
      expandLabel={t(isExpanded ? 'custom_tools.collapse' : 'custom_tools.expand', { name: tool.name })}
      onExpand={() => void expandFiles(tool.id)} onSelect={() => select({ kind: 'tool', id: tool.id })}
      onDoubleClick={() => { if ((tool.source === 'user' || tool.source === 'external') && tool.definition) editTool(tool) }}>
      <PackageFileTree packageId={tool.id} depth={2} childrenByKey={children} expanded={expanded}
        errorPaths={tool.error ? [tool.error.path] : []}
        selectedPath={selection?.kind === 'file' && selection.id === tool.id ? selection.file.relativePath : undefined}
        onSelect={file => void selectFile(tool.id, file)} />
    </PackageTreeItem>
  }
  async function showItemInFolder(path: string): Promise<void> {
    await window.gale.files.showItemInFolder(path).catch(reason => notice.error(errorDetail(reason), { id: toolNoticeId }))
  }
  async function importDirectories(root: ToolRoot) {
    const result = await window.gale.tools.importDirectories(root.id, root.resolvedPath ?? root.path)
    if (result.status === 'cancelled') return false
    if (result.status === 'error') throw new Error([
      t(`custom_tools.import_error_${result.error.code}`, { name: result.error.name }),
      result.error.issue ? loadErrorText(result.error.issue) : result.error.detail
    ].filter(Boolean).join('\n'))
    select({ kind: 'tool', id: result.ids[0] }, root.id)
    notice.success(t('custom_tools.imported', { count: result.ids.length }))
  }

  return <>
    <PackageActions resource="tool" destination={actionRoot ? rootLabel(actionRoot) : undefined}
      target={actionsTarget} disabled={working} pending={directoryPending}
      addDirectory={{ label: t('custom_tools.add_directory'), onClick: () => void mutate(async () => (await window.gale.tools.addDirectory()).status !== 'cancelled') }}
      importLabel={t('custom_tools.import')} onImport={() => { if (actionRoot) void mutate(() => importDirectories(actionRoot)) }} />
    <div className="ui-list-pane">
      <SettingsSelectionActions refreshLabel={t('common.refresh')} disabled={working} pending={directoryPending}
        create={{ label: t('custom_tools.add'), disabled: !actionRoot,
          tooltip: actionRoot ? t('settings.package_new_hint', { resource: t('settings.package_kind_tool'), destination: rootLabel(actionRoot) }) : t('settings.package_select_directory'),
          onClick: () => { if (actionRoot) setEditing({ rootId: actionRoot.id, expected: { rootPath: actionRoot.resolvedPath ?? actionRoot.path } }) } }}
        moveUpLabel={t('common.move_up')} moveDownLabel={t('common.move_down')}
        deleteLabel={t(!showingCatalog && root?.source === 'external' ? 'custom_tools.remove_directory' : 'custom_tools.delete')}
        targetName={!showingCatalog ? root ? rootLabel(root) : selection?.kind === 'tool' ? selected?.name : undefined : undefined}
        onMoveUp={!showingCatalog && root && rootIndex > 0 ? () => void mutate(() => window.gale.tools.moveDirectory(root.id, -1))
          : selectedTool && index > 0 ? () => void mutate(() => window.gale.config.moveCustomTool(selectedTool.id, -1)) : undefined}
        onMoveDown={!showingCatalog && root && rootIndex >= 0 && rootIndex < external.length - 1 ? () => void mutate(() => window.gale.tools.moveDirectory(root.id, 1))
          : selectedTool && index >= 0 && index < peers.length - 1 ? () => void mutate(() => window.gale.config.moveCustomTool(selectedTool.id, 1)) : undefined}
        onDelete={!showingCatalog && root?.source === 'external' ? () => setRemoving(root)
          : selectedTool && actionRoot ? () => setDeleting({ ...selectedTool, rootPath: actionRoot.resolvedPath ?? actionRoot.path }) : undefined}
        onRefresh={() => void mutate(async () => {})} />
      <div className="ui-scroll-list settings-skill-tree" ref={tree} inert={busy}>
        {catalogNavigation && <nav className="settings-tool-navigation" aria-label={t('settings.tools_page')}>{catalogNavigation}</nav>}
        <PackageTreeRoot name={t('custom_tools.all')} count={snapshot?.tools.length ?? 0} expanded={expanded.has('all')} selected={!catalogView && selection?.kind === 'all'} icon={<ListTree size={15} />}
          error={roots.some(root => Boolean(root.error)) || snapshot?.tools.some(tool => Boolean(tool.error))}
          expandLabel={t(expanded.has('all') ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: t('custom_tools.all') })}
          onExpand={() => toggle('all')} onSelect={() => select({ kind: 'all' })}>{snapshot?.tools.map(tool => renderTool(tool, true))}</PackageTreeRoot>
        {roots.map(root => <PackageTreeRoot key={root.id} name={rootLabel(root)} source={root.source} count={snapshot?.tools.filter(tool => tool.rootId === root.id).length ?? 0}
          error={Boolean(root.error) || snapshot?.tools.some(tool => tool.rootId === root.id && Boolean(tool.error))}
          expanded={expanded.has(root.id)} selected={!catalogView && selection?.kind === 'root' && selection.id === root.id}
          expandLabel={t(expanded.has(root.id) ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: rootLabel(root) })}
          onExpand={() => toggle(root.id)} onSelect={() => select({ kind: 'root', id: root.id })}>
          {snapshot?.tools.filter(tool => tool.rootId === root.id).map(tool => renderTool(tool))}
        </PackageTreeRoot>)}
      </div>
    </div>
    <div className="ui-editor settings-skill-viewer" inert={working} ref={detailRef}>
      {directoryRefresh?.error && <div role="alert" className="ui-row">
        <span>{t('custom_tools.update_failed')}: {directoryRefresh.error}</span>
        <button type="button" className="ui-button" onClick={() => void refreshDirectory(directoryRefresh.selection)}>{t('common.retry')}</button>
      </div>}
      {catalogView ?? <>
        {root && <>
          <div className="settings-detail-heading ui-toolbar ui-toolbar-between"><div><div className="ui-row" inert={Boolean(directoryRefresh)}>
            <ResourceNameEditor key={root.path} value={root.name} disabled={working}
              onCommit={root.source === 'external' ? name => updateDirectory(root.id, { id: root.id, name }) : undefined}>
              <button className="ui-link-button" type="button" disabled={Boolean(root.error)} data-tooltip={t('chat.show_in_folder')} onClick={() => void showItemInFolder(root.path)}>{rootLabel(root)}</button>
            </ResourceNameEditor></div><small>{root.path}</small></div></div>
          {root.error && renderLoadError(root.error)}
        </>}
        {selected && selection?.kind === 'tool' && <>
          <div className="settings-detail-heading ui-toolbar ui-toolbar-between"><div><button className="ui-link-button" type="button" data-tooltip={t('chat.show_in_folder')} onClick={() => void showItemInFolder(selected.directory)}>{selected.name}</button></div><div className="ui-toolbar">
            <CheckboxButton label={t('settings.enabled')} checked={selected.enabled !== false} disabled={busy || savingEnabled || Boolean(selected.error)}
              onChange={enabled => void updateEnabled(selected.id, enabled)} />
            {(selected.source === 'user' || selected.source === 'external') && <>
              <button className="ui-icon-button" disabled={busy || !selected.definition} type="button" aria-label={t('custom_tools.edit_information')} data-tooltip={t('custom_tools.edit_information')} onClick={() => editTool(selected)}><Pencil size={14} /></button>
            </>}
          </div></div>
          <p>{selected.description}</p>
          {selected.error && renderLoadError(selected.error)}
          <dl className="settings-skill-metadata">
            <dt>{t('custom_tools.path')}</dt><dd><button className="ui-link-button" type="button" data-tooltip={t('chat.show_in_folder')}
              onClick={() => void showItemInFolder(selected.directory)}>{selected.directory}</button></dd>
            {selected.definition && <>
              <dt>{t('custom_tools.command')}</dt><dd><PlatformValueDisplay value={selected.definition.command}>{command => {
                const commandFile = getCustomToolCommandFile(command)
                return <code>{commandFile ? <>
                  {command.slice(0, commandFile.start)}<button className="ui-link-button settings-tool-command-link" type="button" disabled={busy}
                    data-tooltip={t('custom_tools.command_file_locate')} onClick={() => void locateCommandFile(selected, commandFile.relativePath)}>
                    {command.slice(commandFile.start, commandFile.end)}</button>{command.slice(commandFile.end)}
                </> : command}</code>
              }}</PlatformValueDisplay></dd>
              <dt>{t('custom_tools.timeout')}</dt><dd>{selected.definition.timeoutSeconds || t('settings.max_model_calls_unlimited')}</dd>
              <dt>{t('custom_tools.interactive')}</dt><dd>{t(selected.definition.interactive ? 'settings.enabled' : 'settings.disabled')}</dd>
            </>}
          </dl>
          {selected.definition && <ToolParameters key={selected.id} value={JSON.stringify(selected.definition.inputSchema, null, 2)} disabled={busy}
            onEdit={selected.source === 'user' || selected.source === 'external' ? () => editTool(selected, 'parameters') : undefined} />}
        </>}
        {selection?.kind === 'all' && <div className="settings-detail-heading ui-toolbar ui-toolbar-between">
          <strong>{t('custom_tools.all')}</strong>
        </div>}
        {groupTools && <PackageList label={t('custom_tools.title')} emptyLabel={t('custom_tools.group_empty')} disabled={working} pending={directoryPending}
          onSelect={id => select({ kind: 'tool', id })} items={groupTools.map(tool => ({
            id: tool.id, name: tool.name, description: tool.description,
            detail: selection?.kind === 'all' ? `${rootLabel(roots.find(root => root.id === tool.rootId)!)} · ${tool.directory}` : undefined,
            status: <SettingsAvailabilityBadge disabled={tool.enabled === false} error={Boolean(tool.error)} />
          }))} />}
        <PackageFileViewer onSave={preview && selected ? async update => {
          const saved = await window.gale.tools.saveFile(selected.id, preview.relativePath, update)
          setPreview(saved)
          await refreshAfterWrite()
        } : undefined} preview={preview} file={selection?.kind === 'file' ? selection.file : undefined} onOpen={showItemInFolder} t={t} />
        {!selection && <div className="ui-empty-state">{t('custom_tools.select_item')}</div>}
      </>}
    </div>
    {editing && <CustomToolEditor key={'id' in editing ? editing.id : editing.rootId} tool={'id' in editing ? editing.definition : undefined} initialSection={editing.initialSection} onClose={() => setEditing(undefined)} onSave={async tool => {
      const id = await window.gale.config.saveCustomTool({ ...tool, rootId: editing.rootId, expected: editing.expected })
      select({ kind: 'tool', id }, editing.rootId)
      await refreshAfterWrite()
    }} />}
    <ConfirmDialog request={creating ? { title: t('custom_tools.command_file_create'),
      description: t('custom_tools.command_file_create_hint', { path: `${creating.tool.directory}/${creating.path}` }),
      confirmText: t('custom_tools.command_file_create'), onConfirm: () => createCommandFile(creating.tool, creating.path)
    } : undefined} onClose={() => setCreating(undefined)} />
    <ConfirmDialog request={deleting ? { title: t('custom_tools.delete'), description: t('custom_tools.delete_hint', { name: deleting.name, path: deleting.directory }), variant: 'danger',
      onConfirm: () => mutate(async () => { await window.gale.config.deleteCustomTool(deleting.id, { directory: deleting.directory, definition: deleting.definition, rootPath: deleting.rootPath }); setSelection(undefined) }) } : undefined} onClose={() => setDeleting(undefined)} />
    <ConfirmDialog request={removing ? { title: t('custom_tools.remove_directory'), description: t('custom_tools.remove_directory_hint'), variant: 'danger',
      onConfirm: () => mutate(async () => { await window.gale.tools.removeDirectory(removing.id); setSelection(undefined) }) } : undefined} onClose={() => setRemoving(undefined)} />
  </>
}
