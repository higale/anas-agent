import { SettingsSelectionActions } from '../settings/SettingsListActions'
import { useEffect, useEffectEvent, useRef, useState, type FormEvent, type RefObject } from 'react'
import { Bot, ListTree } from 'lucide-react'
import { IconPreview } from '../icons/IconPreview'
import { useTranslation } from 'react-i18next'
import { useScrollReset } from '../useScrollReset'
import type { AppConfigSnapshot, McpToolStatus, RuntimeToolStatus, SkillSnapshot, SubagentConfig } from '@shared/types'
import type { SubagentRootSummary, SubagentDirectoryUpdate } from '@shared/subagentPackages'
import type { PackageFileNode, PackageFilePreview } from '@shared/packageFiles'
import { notice } from '../notice'
import { ResourceNameEditor } from '../ResourceIdentityFields'
import { CheckboxButton } from '../CheckboxButton'
import { ConfirmDialog } from '../dialogs/ConfirmDialog'
import { PackageList, PackageTreeRoot, PackageTreeItem, PackageFileTree, PackageFileViewer, packageNodeKey } from '../settings/PackageTree'
import { SettingsAvailabilityBadge } from '../settings/SettingsAvailabilityBadge'
import { PackageActions } from '../settings/PackageActions'
import { SubagentEditor } from './SubagentEditor'
import type { SubagentDraft } from './subagentDraft'
import { PackageLoadErrors, UnavailablePackageItems, packageRelativePath } from '../settings/PackageLoadErrors'
import { PackageFileEditDialog } from '../settings/PackageFileEditDialog'
import { usePackageResourceCatalogs } from '../usePackageResourceCatalogs'

interface SubagentSettingsProps {
  actionsTarget: HTMLDivElement | null
  config: AppConfigSnapshot | undefined
  draft: SubagentDraft
  draftSession: number
  editingIndex?: number
  identityPending: boolean
  sourceRefreshPending?: boolean
  listRef: RefObject<HTMLDivElement | null>
  mcpStatus: McpToolStatus | undefined
  runtimeToolStatus: RuntimeToolStatus | undefined
  sectionClass: string
  skills: SkillSnapshot | undefined
  onRefresh: (importSource?: { id: string; path: string }) => Promise<void>
  onAdd: (source: { id: string; path: string }) => void | Promise<void>
  onAutosizeInput: (event: FormEvent<HTMLTextAreaElement>) => void
  onDelete: () => void | Promise<void>
  onEdit: (index: number) => void | Promise<void>
  onMove: (direction: -1 | 1) => void | Promise<void>
  onUpdate: (update: Partial<SubagentDraft>) => void | Promise<void>
}
type Selection = { kind: 'unavailable'; path: string } | { kind: 'all' | 'agent' } | { kind: 'root'; id: string } | { kind: 'file'; id: string; directory?: string; file: PackageFileNode }

export function SubagentSettings({ actionsTarget, config, draft, draftSession, editingIndex, identityPending, sourceRefreshPending = false, listRef, mcpStatus, runtimeToolStatus, sectionClass,
  skills, onRefresh, onAdd, onAutosizeInput, onDelete, onEdit, onMove, onUpdate }: SubagentSettingsProps) {
  const { t } = useTranslation()
  const [roots, setRoots] = useState<SubagentRootSummary[]>([])
  const [selection, setSelection] = useState<Selection>()
  const [removingRoot, setRemovingRoot] = useState<SubagentRootSummary>()
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [children, setChildren] = useState<Record<string, PackageFileNode[]>>({})
  const [preview, setPreview] = useState<PackageFilePreview>()
  const [editingFile, setEditingFile] = useState<{ id: string; preview: PackageFilePreview }>()
  const [revision, setRevision] = useState(0)
  const [localWorking, setBusy] = useState(false)
  const working = localWorking || sourceRefreshPending
  const [savingDirectory, setSavingDirectory] = useState(false)
  const busy = working || identityPending || savingDirectory
  const busyRef = useRef(false)
  const requestRef = useRef(0)
  const treeRequest = useRef(0)
  const catalogRequest = useRef(0)
  const agents = config?.subagents ?? []
  const packageDirectories = JSON.stringify(agents.map(agent => [agent.id, agent.directory]))
  const packageCatalogs = usePackageResourceCatalogs(agents, revision, id => window.gale.config.subagentResources(id))
  const packageErrors = [...roots.flatMap(root => root.errors), ...packageCatalogs.errors]
  const agentFailed = (id: string) => packageErrors.some(issue => issue.packageId === id)
  const rootFailed = (root: SubagentRootSummary) => !root.available || Boolean(root.errors.length) || root.agentIds.some(agentFailed)
  const fileDirectory = selection?.kind === 'file' ? agents.find(agent => agent.id === selection.id)?.directory : undefined
  const selected = selection?.kind === 'agent' ? (draft.originalId
    ? agents.find(agent => agent.id === draft.originalId) ?? { ...draft, index: draft.index ?? -1 }
    : agents.find(agent => agent.index === editingIndex)) : undefined
  const root = selection?.kind === 'root' ? roots.find(root => root.id === selection.id) : undefined
  const selectedErrors = packageErrors.filter(issue => {
    if (selection?.kind === 'unavailable') return !issue.packageId && issue.path === selection.path
    if (selection?.kind === 'file') return issue.packageId === selection.id && issue.path.replaceAll('\\', '/') === selection.file.path.replaceAll('\\', '/')
    return selection?.kind === 'agent' && selected?.id && issue.packageId === selected.id && (issue.path === selected.directory || ['AGENT.json', 'PROMPT.md', 'skills', 'tools'].includes(packageRelativePath(selected.directory, issue.path) ?? ''))
  })
  const editableErrorPaths = selected && !selected.builtIn ? selectedErrors.filter(issue => {
    const path = packageRelativePath(selected.directory, issue.path)
    return path === 'AGENT.json' || path === 'PROMPT.md'
  }).map(issue => issue.path) : []
  const detailRef = useScrollReset(JSON.stringify([selection?.kind,
    selection?.kind === 'agent' ? selected?.key : selection && 'id' in selection ? selection.id : undefined,
    selection?.kind === 'file' ? selection.file.relativePath : selection?.kind === 'unavailable' ? selection.path : undefined]))
  const external = roots.filter(root => root.kind === 'external')
  const rootIndex = external.findIndex(item => item.id === root?.id)
  const selectedRoot = roots.find(item => selected?.id && item.agentIds.includes(selected.id))
  const actionSource = root ?? roots.find(root => selection?.kind === 'file' ? root.agentIds.includes(selection.id) : selected?.id && root.agentIds.includes(selected.id))
  const actionRoot = actionSource?.available && actionSource.kind !== 'system' ? actionSource : undefined
  const selectedRootId = selectedRoot?.id
  const siblings = agents.filter(agent => agent.id && selectedRoot?.agentIds.includes(agent.id))
  const siblingIndex = siblings.findIndex(agent => agent.id === selected?.id)
  const sortedAgents = [...agents].sort((a, b) => roots.findIndex(root => root.agentIds.includes(a.id!)) - roots.findIndex(root => root.agentIds.includes(b.id!)) || a.index - b.index)
  const groupAgents = selection?.kind === 'all' ? sortedAgents : root ? agents.filter(agent => agent.id && root.agentIds.includes(agent.id)) : undefined
  const label = (root: SubagentRootSummary) => root.kind === 'external' ? root.name : t(`settings.skill_group_${root.kind}`)
  const report = (reason: unknown) => notice.error(`${t('settings.subagent_operation_failed')}: ${String(reason)}`, { id: 'settings-subagent-tree' })
  const reportCatalogError = useEffectEvent(report)
  const toggle = (key: string) => setExpanded(current => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next })
  function select(next?: Selection) { requestRef.current++; setPreview(undefined); setSelection(next) }

  useEffect(() => {
    const request = ++catalogRequest.current
    if (savingDirectory) return
    let active = true
    void window.gale.config.listSubagentRoots().then(items => {
      if (active && request === catalogRequest.current) setRoots(items)
    }).catch(reason => { if (active && request === catalogRequest.current) reportCatalogError(reason) })
    return () => { active = false }
  }, [config?.subagents, revision, savingDirectory])

  useEffect(() => () => { requestRef.current++; catalogRequest.current++ }, [])
  useEffect(() => {
    treeRequest.current++
    setChildren({})
  }, [packageDirectories])
  useEffect(() => {
    if (selection?.kind !== 'file' || fileDirectory === selection.directory) return
    requestRef.current++
    setPreview(undefined)
    // Only an acknowledged reload may discard the old file's editing session.
    if (draft.originalId === selection.id && draft.directory !== selection.directory) setSelection({ kind: 'agent' })
  }, [selection, fileDirectory, draft.originalId, draft.directory])

  // Match Skills: selecting an item from the overview reveals its source in the tree.
  useEffect(() => {
    if (selection?.kind !== 'agent' || !selectedRootId) return
    setExpanded(current => current.has('all') ? current : new Set([...current, `root:${selectedRootId}`]))
  }, [selection, selected?.id, selectedRootId])

  async function refreshRoots() {
    const request = ++catalogRequest.current
    try {
      const items = await window.gale.config.listSubagentRoots()
      if (request === catalogRequest.current) setRoots(items)
    } catch (reason) { if (request === catalogRequest.current) throw reason }
  }
  // Mutations wait for any pending Agent autosave, and refresh both definition and source metadata.
  async function mutate(action: () => Promise<unknown>, after?: () => void, waitForIdentity = false) {
    if (busyRef.current || identityPending && !waitForIdentity || sourceRefreshPending) return
    requestRef.current++
    busyRef.current = true; setBusy(true)
    try {
      await onRefresh()
      await action()
      await onRefresh()
      await refreshRoots()
      setChildren({}); setExpanded(current => new Set([...current].filter(key => !key.startsWith('files:')))); setRevision(value => value + 1)
      if (selection?.kind === 'file') select({ kind: 'all' })
      after?.()
    } catch (reason) { report(reason) }
    finally { busyRef.current = false; setBusy(false) }
  }
  async function updateRoot(id: string, update: SubagentDirectoryUpdate) {
    if (!('id' in update)) return mutate(() => window.gale.config.updateSubagentDirectory(id, update), () => {
      if ('remove' in update) select()
    })
    if (busyRef.current || identityPending || sourceRefreshPending) return
    busyRef.current = true; setSavingDirectory(true); catalogRequest.current++
    try {
      await onRefresh()
      await window.gale.config.updateSubagentDirectory(id, update)
      setRoots(current => current.map(root => root.id === id ? { ...root, ...update } : root))
      try {
        await onRefresh()
        await refreshRoots()
      } catch (reason) { report(reason) }
    } finally { busyRef.current = false; setSavingDirectory(false) }
  }
  async function selectAgent(agent: SubagentConfig) {
    const request = ++requestRef.current
    try {
      await onEdit(agent.index)
      if (requestRef.current === request) {
        setPreview(undefined); setSelection({ kind: 'agent' })
      }
    } catch (reason) { report(reason) }
  }
  async function expandFiles(id: string, path = '') {
    const key = packageNodeKey(id, path)
    const request = requestRef.current
    const tree = treeRequest.current
    try {
      if (!children[key]) {
        const files = await window.gale.config.listSubagentFiles(id, path)
        if (request !== requestRef.current || tree !== treeRequest.current) return
        setChildren(current => ({ ...current, [key]: files }))
      }
      toggle(`files:${key}`)
    } catch (reason) { if (request === requestRef.current && tree === treeRequest.current) report(reason) }
  }
  async function selectFile(id: string, file: PackageFileNode) {
    const owner = agents.find(agent => agent.id === id)
    if (!owner) return
    const request = ++requestRef.current
    try {
      if (file.kind !== 'directory' && !file.linkDirectory) await onEdit(owner.index)
      if (request !== requestRef.current) return
      setPreview(undefined); setSelection({ kind: 'file', id, directory: owner.directory, file })
      if (file.kind === 'directory' || file.linkDirectory) { await expandFiles(id, file.relativePath); return }
      const next = await window.gale.config.readSubagentFile(id, file.relativePath)
      if (requestRef.current === request) setPreview(next)
    } catch (reason) { if (requestRef.current === request) report(reason) }
  }
  async function editErrorFile(path: string) {
    if (!selected?.id) return
    const id = selected.id, relative = packageRelativePath(selected.directory, path), request = requestRef.current
    if (!relative) return
    try {
      await onRefresh()
      const preview = await window.gale.config.readSubagentFile(id, relative)
      if (requestRef.current !== request) return
      if (preview.editable && preview.kind === 'text' && preview.revision) setEditingFile({ id, preview })
      else await window.gale.files.showItemInFolder(path)
    } catch (reason) { report(reason) }
  }
  function renderAgent(agent: SubagentConfig, showSource = false) {
    const id = agent.id!
    const isExpanded = expanded.has(`files:${packageNodeKey(id)}`)
    return <PackageTreeItem key={id} name={agent.name} identifier={agent.id} depth={1} icon={<IconPreview value={agent.iconChoice} fallback={<Bot size={14} />} size={14} />} expanded={isExpanded}
      selected={selected?.id === id} badge={showSource ? (() => { const source = roots.find(root => root.agentIds.includes(id)); return source ? label(source) : undefined })() : undefined}
      status={<SettingsAvailabilityBadge disabled={!agent.enabled} error={agentFailed(id)} />}
      expandLabel={t(isExpanded ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: agent.name })}
      onExpand={() => void expandFiles(id)} onSelect={() => void selectAgent(agent)}>
      <PackageFileTree packageId={id} depth={2} childrenByKey={children} expanded={expanded}
        errorPaths={packageErrors.filter(error => error.packageId === id).map(error => error.path)}
        selectedPath={selection?.kind === 'file' && selection.id === id ? selection.file.relativePath : undefined}
        onSelect={file => void selectFile(id, file)} />
    </PackageTreeItem>
  }
  const showFolder = async (path: string) => { await window.gale.files.showItemInFolder(path) }

  return <section className={sectionClass}>
    <PackageActions resource="subagent" destination={actionRoot ? label(actionRoot) : undefined} target={actionsTarget} disabled={working || identityPending || !config} pending={savingDirectory}
      addDirectory={{ label: t('settings.add_subagent_directory'), onClick: () => void mutate(() => window.gale.config.addSubagentDirectory()) }}
      importLabel={t('settings.subagent_import_package')} onImport={() => { const source = actionRoot; if (source) void mutate(() => onRefresh({ id: source.id, path: source.path }), () => select({ kind: 'agent' })) }} />
    <div className="ui-list-pane">
      <SettingsSelectionActions refreshLabel={t('common.refresh')}
        create={{ label: t('settings.subagent_new'), disabled: !config || !actionRoot,
          tooltip: actionRoot ? t('settings.package_new_hint', { resource: t('settings.package_kind_subagent'), destination: label(actionRoot) }) : t('settings.package_select_directory'),
          onClick: () => { const source = actionRoot; if (source) void mutate(async () => onAdd({ id: source.id, path: source.path }), () => select({ kind: 'agent' })) } }}
        moveUpLabel={t('common.move_up')} moveDownLabel={t('common.move_down')} disabled={working || identityPending} pending={savingDirectory}
        deleteLabel={t(root?.kind === 'external' ? 'settings.remove_subagent_directory' : 'settings.subagent_delete')}
        targetName={root ? label(root) : selected?.name}
        refreshDisabled={working} onRefresh={() => void mutate(async () => {}, undefined, true)}
        onMoveUp={root && rootIndex > 0 ? () => void updateRoot(root.id, { direction: -1 })
          : selected && !selected.builtIn && siblingIndex > 0 ? () => void mutate(async () => onMove(-1)) : undefined}
        onMoveDown={root && rootIndex >= 0 && rootIndex < external.length - 1 ? () => void updateRoot(root.id, { direction: 1 })
          : selected && !selected.builtIn && siblingIndex >= 0 && siblingIndex < siblings.length - 1 ? () => void mutate(async () => onMove(1)) : undefined}
        onDelete={root?.kind === 'external' ? () => setRemovingRoot(root)
          : selected && !selected.builtIn ? () => void onDelete() : undefined} />
      <div className="ui-scroll-list settings-skill-tree" ref={listRef} inert={busy}>
        <PackageTreeRoot name={t('settings.subagent_group_all')} count={agents.length} icon={<ListTree size={15} />}
          error={roots.some(rootFailed) || agents.some(agent => agentFailed(agent.id!))}
          expanded={expanded.has('all')} selected={selection?.kind === 'all'}
          expandLabel={t(expanded.has('all') ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: t('settings.subagent_group_all') })}
          onExpand={() => toggle('all')} onSelect={() => select({ kind: 'all' })}>
          {sortedAgents.map(agent => renderAgent(agent, true))}
        </PackageTreeRoot>
        {roots.map(root => <PackageTreeRoot key={root.id} name={label(root)} source={root.kind} count={root.agentIds.length}
          error={rootFailed(root)}
          expanded={expanded.has(`root:${root.id}`)} selected={selection?.kind === 'root' && selection.id === root.id}
          expandLabel={t(expanded.has(`root:${root.id}`) ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: label(root) })}
          onExpand={() => toggle(`root:${root.id}`)} onSelect={() => select({ kind: 'root', id: root.id })}>
          {agents.filter(agent => agent.id && root.agentIds.includes(agent.id)).map(agent => renderAgent(agent))}
          <UnavailablePackageItems errors={root.errors} rootPath={root.path} selectedPath={selection?.kind === 'unavailable' ? selection.path : undefined} onSelect={path => select({ kind: 'unavailable', path })} />
        </PackageTreeRoot>)}
      </div>
    </div>
    <div className="ui-editor settings-skill-viewer" inert={working} ref={detailRef}>
      <PackageLoadErrors errors={selectedErrors} editablePaths={editableErrorPaths} onEdit={path => void editErrorFile(path)} manual={selection?.kind === 'unavailable'} />
      {groupAgents && <>
        <div className="settings-detail-heading ui-toolbar ui-toolbar-between">
          <div>{root ? <><div className="ui-row"><ResourceNameEditor key={root.path} value={root.name} disabled={working || identityPending}
            onCommit={root.kind === 'external' ? name => updateRoot(root.id, { id: root.id, name }) : undefined}>
            <button type="button" className="ui-link-button" disabled={!root.available} onClick={() => void showFolder(root.path)}>{label(root)}</button>
          </ResourceNameEditor></div><small>{root.path}</small></> : <strong>{t('settings.subagent_group_all')}</strong>}</div>
        </div>
        {root?.kind === 'external' && <small className="ui-field-hint">{t('settings.subagent_external_directory_hint')}</small>}
        {root?.issue && <div className="ui-note ui-note-danger">{t(`settings.skill_root_${root.issue}`)}</div>}
        <PackageLoadErrors errors={root?.errors.filter(error => error.path === root.path) ?? []} manual />
        <PackageList label={t('settings.subagents')} emptyLabel={t('settings.subagent_empty')} disabled={working || identityPending} pending={savingDirectory}
          onSelect={id => { const agent = agents.find(agent => agent.id === id); if (agent) void selectAgent(agent) }}
          items={groupAgents.map(agent => ({ id: agent.id!, name: agent.name, description: agent.description,
            icon: <IconPreview value={agent.iconChoice} fallback={<Bot size={16} />} size={16} />,
            detail: selection?.kind === 'all' ? agent.directory : undefined, status: <SettingsAvailabilityBadge disabled={!agent.enabled} error={agentFailed(agent.id!)} /> }))} />
      </>}
      {selection?.kind === 'agent' && selected && <>
        <div className="settings-detail-heading ui-toolbar ui-toolbar-between">
          <button type="button" className="ui-link-button" onClick={() => { if (selected.directory) void showFolder(selected.directory) }}>{selected.name}</button>
          <CheckboxButton checked={draft.enabled} label={t('settings.enabled')} onChange={enabled => onUpdate({ enabled })} />
        </div>
        <SubagentEditor key={draftSession} config={config} customTools={config?.customTools} draft={draft} subagents={agents}
          mcpStatus={mcpStatus} mcpServers={config?.mcpServers} runtimeToolStatus={runtimeToolStatus} skills={skills}
          onAutosizeInput={onAutosizeInput} onUpdate={onUpdate} />
      </>}
      {selection?.kind === 'file' && <>
        <PackageFileViewer key={`${selection.id}:${selection.file.relativePath}`} preview={preview} file={selection.file} t={t} onOpen={showFolder} pending={sourceRefreshPending}
        onSave={preview?.editable ? async update => {
          const id = selection.id, path = selection.file.relativePath
          await onRefresh()
          const saved = await window.gale.config.saveSubagentFile(id, path, update)
          setPreview(saved); setRevision(value => value + 1)
          try { await onRefresh() }
          catch (reason) { report(reason) }
        } : undefined} />
      </>}
      {!selection && <div className="ui-empty-state">{t('settings.select_subagent_tree_item')}</div>}
    </div>
    {editingFile && <PackageFileEditDialog preview={editingFile.preview} onClose={() => setEditingFile(undefined)}
      onSave={async update => {
        await onRefresh()
        await window.gale.config.saveSubagentFile(editingFile.id, editingFile.preview.relativePath, update)
        setRevision(value => value + 1)
        await onRefresh()
      }} />}
    <ConfirmDialog request={removingRoot ? {
      title: t('settings.remove_subagent_directory_title', { name: removingRoot.name }),
      description: t('settings.remove_subagent_directory_description'),
      confirmText: t('common.remove'),
      variant: 'danger',
      onConfirm: () => updateRoot(removingRoot.id, { remove: true })
    } : undefined} onClose={() => setRemovingRoot(undefined)} />
  </section>
}
