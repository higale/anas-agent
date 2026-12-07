import { ResourceIdentityFields } from '../ResourceIdentityFields'
import { removeResourceSources } from '@shared/resourceSelection'
import { acceptDirectoryDiscovery, mergeResourceDirectories, updateResourceDirectory, type ResourceDirectoryUpdate } from '@shared/resourceIdentity'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ListTree } from 'lucide-react'
import { ExpertIcon } from '../ExpertIcon'
import { IconField } from '../icons/IconField'
import { IconPreview } from '../icons/IconPreview'
import { isExpertSaveConflict, type ExpertRootSummary } from '@shared/expertPackages'
import type { PackageFileNode, PackageFilePreview } from '@shared/packageFiles'
import { PackageActions } from './PackageActions'
import { PackageList, PackageTreeRoot, PackageTreeItem, PackageFileTree, PackageFileViewer, packageNodeKey } from './PackageTree'
import { useTranslation } from 'react-i18next'
import type { AppConfigSnapshot, McpToolStatus, RuntimeToolStatus, SkillSnapshot } from '@shared/types'
import { emptyExpertCapabilities, type Expert } from '@shared/expert'
import { CapabilityEditor } from '../CapabilityEditor'
import { CheckboxButton } from '../CheckboxButton'
import { CommitTextarea } from '../CommitTextField'
import { ConfirmDialog } from '../dialogs/ConfirmDialog'
import { notice } from '../notice'
import { expertDefinitionKey as definitionKey, expertCatalogKey as catalogKey, type ExpertSettingsState } from './useExpertSettingsState'
import { UI_TEXTAREA_ROWS_COMPACT } from '../uiConstants'
import { SettingsSelectionActions } from './SettingsListActions'
import { SettingsAvailabilityBadge } from './SettingsAvailabilityBadge'
import { unwrapProjectResult } from '@shared/projectOperation'
import type { ToolSnapshot } from '@shared/toolPackages'
import { useResourceCatalog } from '../useResourceCatalog'
import { useScrollReset } from '../useScrollReset'

type Selection = { kind: 'all' } | { kind: 'expert' | 'root'; id: string } | { kind: 'file'; id: string; file: PackageFileNode }

export function ExpertSettings({ actionsTarget, sectionClass, config, skills, mcpStatus, runtimeToolStatus, state }: {
  actionsTarget: HTMLDivElement | null
  sectionClass: string
  config: AppConfigSnapshot; skills?: SkillSnapshot; mcpStatus?: McpToolStatus; runtimeToolStatus?: RuntimeToolStatus
  state: ExpertSettingsState
}) {
  const { t } = useTranslation()
  const { configRef, savedRef, entriesRef, revision, failed, conflict, expected, editorBaseline, editorRevision, setEditorRevision,
    working, setBusy, savingDirectory, setSavingDirectory, busyRef, edits, entries, selectedUnavailable, setEditingId,
    publishCatalog, mergeRefreshedCatalog, verifyAcknowledgement, acknowledge, update } = state
  const [selection, setSelection] = useState<Selection>(() => state.selected ? { kind: 'expert', id: state.selected.id } : { kind: 'all' })
  const [roots, setRoots] = useState<ExpertRootSummary[]>([])
  const [preview, setPreview] = useState<PackageFilePreview>()
  const [children, setChildren] = useState<Record<string, PackageFileNode[]>>({})
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['root:user']))
  const busy = working || savingDirectory
  const rootsRequest = useRef(0)
  const fileRequest = useRef(0)
  const viewRequest = useRef(0)
  const [removingRoot, setRemovingRoot] = useState<ExpertRootSummary>()
  const [removing, setRemoving] = useState<Expert>()
  const [discardingEdits, setDiscardingEdits] = useState(false)
  const [choosingDirectories, setChoosingDirectories] = useState(false)
  const [skillCatalogRevision, setSkillCatalogRevision] = useState(0)
  const [toolCatalogRevision, setToolCatalogRevision] = useState(0)
  const noticeId = 'settings-expert'
  const report = (reason: unknown) => notice.error(`${t('expert.operation_failed')}: ${String(reason)}`, { id: 'settings-expert-operation' })
  const reportCatalogError = useEffectEvent(report)
  const saved = config.experts ?? []
  const packageDirectories = JSON.stringify(saved.map(item => [item.id, item.directory]))
  const selected = selection.kind === 'expert' ? state.selected : undefined
  const rootId = selection.kind === 'root' ? selection.id : undefined
  const fileSelection = selection.kind === 'file' ? selection : undefined
  const detailRef = useScrollReset(JSON.stringify([selection.kind,
    selection.kind === 'expert' ? selected?.key : 'id' in selection ? selection.id : undefined, fileSelection?.file.relativePath]))
  const currentRoot = roots.find(root => root.id === rootId)
  const selectedRoot = roots.find(root => selected && root.expertIds.includes(selected.id))
  const actionSource = currentRoot ?? roots.find(root => (selection.kind === 'expert' ? selected && root.expertIds.includes(selected.id) : selection.kind === 'file' && root.expertIds.includes(selection.id)))
  const actionRoot = actionSource?.available ? actionSource : undefined
  const selectedRootId = selectedRoot?.id
  const siblings = entries.filter(item => selectedRoot?.expertIds.includes(item.id))
  const selectedIndex = siblings.findIndex(item => item.id === selected?.id)
  const externalRoots = roots.filter(root => root.kind === 'external')
  const rootIndex = externalRoots.findIndex(root => root.id === rootId)
  const rootLabel = (root: ExpertRootSummary) => root.kind === 'user' ? t('settings.skill_group_user') : root.name
  const sortedEntries = [...entries].sort((a, b) => roots.findIndex(root => root.expertIds.includes(a.id)) - roots.findIndex(root => root.expertIds.includes(b.id)))
  const groupEntries = selection.kind === 'all' ? sortedEntries : currentRoot ? entries.filter(item => currentRoot.expertIds.includes(item.id)) : undefined
  useEffect(() => {
    const request = ++rootsRequest.current
    if (savingDirectory) return
    let active = true
    const before = catalogKey(configRef.current.experts)
    const current = () => active && request === rootsRequest.current && before === catalogKey(configRef.current.experts)
    void window.gale.experts.roots().then(items => { if (current()) setRoots(items) }).catch(reason => {
      if (current()) reportCatalogError(reason)
    })
    return () => { active = false }
  }, [config.experts, savingDirectory, configRef])
  useEffect(() => () => { fileRequest.current++; viewRequest.current++ }, [])
  useEffect(() => {
    fileRequest.current++
    setChildren({}); setPreview(undefined)
  }, [packageDirectories])
  useEffect(() => {
    if (!selectedRootId) return
    setExpanded(current => current.has('all') ? current : new Set([...current, `root:${selectedRootId}`]))
  }, [selected?.id, selectedRootId])
  const toggle = (key: string) => setExpanded(current => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next })
  function select(next: Selection) {
    fileRequest.current++; viewRequest.current++; setChoosingDirectories(false)
    setSelection(next); setPreview(undefined)
    if (next.kind === 'expert') setEditingId(next.id)
  }
  function selectExpert(id: string) { select({ kind: 'expert', id }) }
  async function expandFiles(id: string, path = '') {
    const request = fileRequest.current
    try {
      const key = packageNodeKey(id, path)
      if (!children[key]) setChildren(current => ({ ...current, [key]: [] }))
      const files = await window.gale.experts.listFiles(id, path)
      if (request !== fileRequest.current) return
      setChildren(current => ({ ...current, [key]: files })); toggle(`files:${key}`)
    } catch (reason) { if (request === fileRequest.current) report(reason) }
  }
  async function selectFile(id: string, file: PackageFileNode) {
    if (file.kind === 'directory' || file.linkDirectory) { await expandFiles(id, file.relativePath); return }
    const request = ++fileRequest.current
    viewRequest.current++; setChoosingDirectories(false)
    setSelection({ kind: 'file', id, file }); setPreview(undefined)
    try {
      const result = await window.gale.experts.readFile(id, file.relativePath)
      if (request === fileRequest.current) setPreview(result)
    } catch (reason) { if (request === fileRequest.current) report(reason) }
  }
  async function mutate(action: () => Promise<unknown>) {
    if (busyRef.current) return
    fileRequest.current++; viewRequest.current++; setChoosingDirectories(false)
    busyRef.current = true; setBusy(true)
    try {
      await edits.waitForIdle()
      if (failed.current) return
      await action()
      try {
        const before = catalogKey(configRef.current.experts), request = ++rootsRequest.current
        const [result, directories] = await Promise.all([window.gale.config.get(), window.gale.experts.roots()])
        publishCatalog(mergeRefreshedCatalog(result, before))
        if (request === rootsRequest.current) setRoots(directories)
        setChildren({}); setExpanded(current => new Set([...current].filter(key => !key.startsWith('files:'))))
        setSkillCatalogRevision(value => value + 1); setToolCatalogRevision(value => value + 1)
      } catch { notice.error(t('expert.refresh_failed'), { id: noticeId }) }
    } catch (reason) { report(reason) }
    finally { busyRef.current = false; setBusy(false) }
  }
  async function updateDirectory(root: ExpertRootSummary, value: ResourceDirectoryUpdate) {
    if (busyRef.current) return
    viewRequest.current++; setChoosingDirectories(false)
    busyRef.current = true; setSavingDirectory(true); rootsRequest.current++
    try {
      await edits.waitForIdle()
      if (failed.current) throw new Error(t('expert.save_failed'))
      await window.gale.experts.updateDirectory(root.id, value)
      setRoots(current => current.map(item => item.id === root.id ? { ...item, ...value } : item))
      try {
        const before = catalogKey(configRef.current.experts), request = ++rootsRequest.current
        const [result, directories] = await Promise.all([window.gale.config.get(), window.gale.experts.roots()])
        publishCatalog(mergeRefreshedCatalog(result, before))
        if (request === rootsRequest.current) setRoots(directories)
      } catch { notice.error(t('expert.refresh_failed'), { id: noticeId }) }
    } finally { busyRef.current = false; setSavingDirectory(false) }
  }
  const catalogScope = selected ? JSON.stringify([selected.id, selected.directory]) : ''
  const skillCatalog = useResourceCatalog<SkillSnapshot>(catalogScope, JSON.stringify([selected?.skillDirectories, skillCatalogRevision, skills]),
    () => window.gale.skills.get({ expertSources: [{ id: selected!.key!, directories: selected!.skillDirectories ?? [] }] }))
  const toolCatalog = useResourceCatalog<ToolSnapshot>(catalogScope, JSON.stringify([selected?.toolDirectories, toolCatalogRevision, config.customTools]),
    () => window.gale.tools.get({ expertSources: [{ id: selected!.key!, directories: selected!.toolDirectories ?? [] }] }))
  const selectedSkills = skillCatalog.value, selectedTools = toolCatalog.value
  const catalogPending = Boolean((selectedSkills && skillCatalog.stale) || (selectedTools && toolCatalog.stale))
  useEffect(() => {
    if (!selected) return
    const skillDirectories = selected.skillDirectories && !skillCatalog.stale && selectedSkills
      ? acceptDirectoryDiscovery(selected.skillDirectories, selectedSkills.roots) : selected.skillDirectories
    const toolDirectories = selected.toolDirectories && !toolCatalog.stale && selectedTools
      ? acceptDirectoryDiscovery(selected.toolDirectories, selectedTools.roots) : selected.toolDirectories
    if (skillDirectories !== selected.skillDirectories || toolDirectories !== selected.toolDirectories) update(selected.id, { skillDirectories, toolDirectories })
  }, [selected, selectedSkills, selectedTools, skillCatalog.stale, toolCatalog.stale, update])

  async function updateIdentity(id: string, value: ResourceDirectoryUpdate) {
    if (id === value.id) { update(id, value); return }
    await mutate(async () => {
      const current = editorBaseline.current?.id === id ? editorBaseline.current.definition : savedRef.current.find(item => item.id === id)
      if (!current) throw new Error(t('expert.save_conflict'))
      const before = definitionKey(configRef.current.experts?.find(item => item.id === id))
      let result: Expert
      try {
        result = await window.gale.experts.save({ ...current, ...value }, current)
        verifyAcknowledgement({ expert: result, previousId: id, before })
      }
      catch (reason) { conflict.current = isExpertSaveConflict(reason); throw reason }
      conflict.current = false
      acknowledge(result, id)
      selectExpert(value.id)
    })
  }
  function add() {
    const source = actionRoot && { id: actionRoot.id, path: actionRoot.path }
    if (!source) return
    void mutate(async () => {
      const current = entriesRef.current
      if (current.length >= 100) return
      const name = await window.gale.experts.nextName(source.id)
      const before = definitionKey(configRef.current.experts?.find(item => item.id === name))
      const result = await window.gale.experts.save({ id: name, name, description: t('expert.new_description'),
        enabled: false, skillDirectories: [], toolDirectories: [], capabilities: emptyExpertCapabilities() }, null, source)
      verifyAcknowledgement({ expert: result, previousId: name, before })
      acknowledge(result)
      selectExpert(result.id)
    })
  }
  function move(direction: -1 | 1) {
    if (currentRoot?.kind === 'external') void mutate(() => window.gale.experts.updateDirectory(currentRoot.id, { direction }))
    else if (!rootId && !fileSelection && selected) void mutate(() => window.gale.experts.move(selected.id, direction))
  }
  async function chooseDirectories(kind: 'skill' | 'tool') {
    const id = selected?.id
    if (!id || choosingDirectories) return
    const request = viewRequest.current
    setChoosingDirectories(true)
    try {
      const paths = unwrapProjectResult(await (kind === 'skill' ? window.gale.projects.chooseSkillDirectories() : window.gale.projects.chooseToolDirectories()))
      if (request !== viewRequest.current) return
      const current = entriesRef.current.find(item => item.id === id)
      if (!current || !paths.length) return
      const key = kind === 'skill' ? 'skillDirectories' : 'toolDirectories'
      const directories = mergeResourceDirectories(current[key] ?? [], paths)
      if (directories.length !== (current[key] ?? []).length) update(id, { [key]: directories })
    } catch { if (request === viewRequest.current) notice.error(t(`project.failed_choose_${kind}_directories`), { id: noticeId }) }
    finally { if (request === viewRequest.current) setChoosingDirectories(false) }
  }
  function editDirectory(kind: 'skill' | 'tool', path: string, value: ResourceDirectoryUpdate) {
    const current = entriesRef.current.find(item => item.id === selected?.id)
    if (!current) return
    const key = kind === 'skill' ? 'skillDirectories' : 'toolDirectories'
    const directories = current[key] ?? []
    const before = directories.find(directory => directory.path === path)
    if (!before) return
    const next = updateResourceDirectory(directories, path, value)
    update(current.id, { [key]: next })
  }
  function removeSkillDirectory(path: string) {
    const current = entriesRef.current.find(item => item.id === selected?.id)
    if (!current) return
    const roots = selectedSkills?.roots.filter(root => root.kind === 'expert' && root.path === path) ?? []
    update(current.id, { skillDirectories: (current.skillDirectories ?? []).filter(directory => directory.path !== path),
      capabilities: { ...current.capabilities, skills: removeResourceSources(current.capabilities.skills, roots.map(root => root.id)) } })
  }
  function removeToolDirectory(path: string) {
    const current = entriesRef.current.find(item => item.id === selected?.id)
    if (!current) return
    const roots = selectedTools?.roots.filter(root => root.source === 'expert' && root.path === path) ?? []
    update(current.id, { toolDirectories: (current.toolDirectories ?? []).filter(directory => directory.path !== path),
      capabilities: { ...current.capabilities, customTools: removeResourceSources(current.capabilities.customTools, roots.map(root => root.id)) } })
  }
  async function refresh(discard = false) {
    if (busyRef.current) return
    viewRequest.current++; setChoosingDirectories(false)
    busyRef.current = true; setBusy(true)
    const request = revision.current
    try {
      await edits.waitForIdle()
      if (request !== revision.current) return
      if ((failed.current || conflict.current || selectedUnavailable) && !discard) { setDiscardingEdits(true); return }
      fileRequest.current++
      const before = catalogKey(configRef.current.experts)
      const result = await window.gale.config.get()
      if (request === revision.current) {
        const refreshed = mergeRefreshedCatalog(result, before)
        fileRequest.current++
        if (discard) { edits.discardPending(() => undefined); expected.current.clear(); failed.current = false; conflict.current = false; notice.dismiss(noticeId) }
        editorBaseline.current = undefined
        if (discard) setEditorRevision(value => value + 1)
        setChildren({}); setPreview(undefined)
        setExpanded(current => new Set([...current].filter(key => !key.startsWith('files:'))))
        setSelection(current => current.kind === 'file' ? { kind: 'expert', id: current.id } : current)
        publishCatalog(refreshed); setSkillCatalogRevision(value => value + 1); setToolCatalogRevision(value => value + 1)
      }
    } catch { notice.error(t('expert.refresh_failed'), { id: noticeId }) }
    finally { busyRef.current = false; setBusy(false) }
  }

  function renderExpert(item: Expert, showSource = false) {
    const source = roots.find(root => root.expertIds.includes(item.id))
    const isExpanded = expanded.has(`files:${packageNodeKey(item.id)}`)
    return <PackageTreeItem key={item.id} name={item.name} identifier={item.id} depth={1} icon={<IconPreview value={item.iconChoice} fallback={<ExpertIcon size={14} />} size={14} />} selected={selected?.id === item.id}
      status={<SettingsAvailabilityBadge disabled={!item.enabled} />} tooltip={item.description} badge={showSource && source ? rootLabel(source) : undefined}
      expanded={isExpanded} expandLabel={t(isExpanded ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: item.name })}
      onSelect={() => selectExpert(item.id)} onExpand={() => void expandFiles(item.id)}>
      <PackageFileTree packageId={item.id} childrenByKey={children} expanded={expanded} depth={2}
        selectedPath={fileSelection?.id === item.id ? fileSelection.file.relativePath : undefined} onSelect={file => void selectFile(item.id, file)} />
    </PackageTreeItem>
  }

  return <section className={sectionClass} aria-label={t('expert.title')}>
    <PackageActions resource="expert" destination={actionRoot ? rootLabel(actionRoot) : undefined} target={actionsTarget} disabled={working} pending={savingDirectory}
      importLabel={t('expert.import')} onImport={() => { const source = actionRoot && { id: actionRoot.id, path: actionRoot.path }; if (source) void mutate(() => window.gale.experts.import(source)) }}
      addDirectory={{ label: t('settings.add_skill_directory'), onClick: () => void mutate(() => window.gale.experts.addDirectory()) }} />
    <div className="ui-list-pane">
      <SettingsSelectionActions disabled={working} pending={savingDirectory} refreshLabel={t('common.refresh')} onRefresh={() => void refresh()}
        create={{ label: t('expert.new'), onClick: add, disabled: !actionRoot,
          tooltip: actionRoot ? t('settings.package_new_hint', { resource: t('settings.package_kind_expert'), destination: rootLabel(actionRoot) }) : t('settings.package_select_directory') }}
        moveUpLabel={t('common.move_up')} moveDownLabel={t('common.move_down')} deleteLabel={rootId ? t('settings.remove_skill_directory') : t('expert.delete')} targetName={currentRoot?.name ?? selected?.name}
        onMoveUp={(rootId ? rootIndex > 0 : !fileSelection && selectedIndex > 0) ? () => move(-1) : undefined}
        onMoveDown={(rootId ? rootIndex >= 0 && rootIndex < externalRoots.length - 1 : !fileSelection && selectedIndex >= 0 && selectedIndex < siblings.length - 1) ? () => move(1) : undefined}
        onDelete={currentRoot?.kind === 'external' ? () => setRemovingRoot(currentRoot) : !rootId && !fileSelection && selected ? () => setRemoving(selected) : undefined} />
      <div className="ui-scroll-list settings-skill-tree" inert={busy}>
        <PackageTreeRoot name={t('expert.group_all')} count={entries.length} icon={<ListTree size={15} />}
          expanded={expanded.has('all')} selected={selection.kind === 'all'}
          expandLabel={t(expanded.has('all') ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: t('expert.group_all') })}
          onExpand={() => toggle('all')} onSelect={() => select({ kind: 'all' })}>
          {sortedEntries.map(item => renderExpert(item, true))}
        </PackageTreeRoot>
        {roots.map(root => <PackageTreeRoot key={root.id} source={root.kind} name={rootLabel(root)}
          icon={!root.available || root.errors.length ? <SettingsAvailabilityBadge disabled={false} error /> : undefined}
          count={root.expertIds.length} expanded={expanded.has(`root:${root.id}`)} selected={rootId === root.id}
          expandLabel={t(expanded.has(`root:${root.id}`) ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: rootLabel(root) })}
          onExpand={() => toggle(`root:${root.id}`)} onSelect={() => select({ kind: 'root', id: root.id })}>
          {entries.filter(item => root.expertIds.includes(item.id)).map(item => renderExpert(item))}
        </PackageTreeRoot>)}
      </div>
    </div>
    <div className="ui-editor settings-skill-viewer" inert={working} ref={detailRef}>
      {fileSelection ? <PackageFileViewer onOpen={async path => { await window.gale.files.showItemInFolder(path) }} preview={preview} file={fileSelection.file} t={t} onSave={async update => {
        const request = fileRequest.current, target = fileSelection
        await edits.waitForIdle()
        if (failed.current) throw new Error(t('expert.save_failed'))
        const result = await window.gale.experts.saveFile(target.id, target.file.relativePath, update)
        if (request === fileRequest.current) setPreview(result)
        setSkillCatalogRevision(value => value + 1); setToolCatalogRevision(value => value + 1)
        try {
          const before = catalogKey(configRef.current.experts)
          publishCatalog(mergeRefreshedCatalog(await window.gale.config.get(), before))
        }
        catch { notice.error(t('expert.refresh_failed'), { id: noticeId }) }
      }} /> : groupEntries ? <>
        <div className="settings-detail-heading ui-toolbar ui-toolbar-between">
          <div>{currentRoot ? <><button type="button" className="ui-link-button" disabled={!currentRoot.available} data-tooltip={t('chat.show_in_folder')}
            onClick={() => void window.gale.files.showItemInFolder(currentRoot.path)}>{rootLabel(currentRoot)}</button><small>{currentRoot.path}</small></> : <strong>{t('expert.group_all')}</strong>}</div>
        </div>
        {currentRoot?.kind === 'external' && <div className="settings-skill-root-editor">
          <ResourceIdentityFields key={currentRoot.path} value={currentRoot} showId={false} disabled={working}
            onCommit={value => updateDirectory(currentRoot, value)} />
        </div>}
        {currentRoot?.issue && <div role="alert" className="ui-note ui-note-danger">{t(`settings.skill_root_${currentRoot.issue}`)}</div>}
        {currentRoot?.errors.map((error, index) => <div key={index} role="alert" className="ui-note ui-note-danger">{error.path}: {error.message}</div>)}
        <PackageList label={t('expert.title')} emptyLabel={t('expert.group_empty')} onSelect={selectExpert} disabled={working} pending={savingDirectory}
          items={groupEntries.map(item => ({ id: item.id, name: item.name, description: item.description,
            icon: <IconPreview value={item.iconChoice} fallback={<ExpertIcon size={16} />} size={16} />,
            detail: selection.kind === 'all' ? item.directory : undefined, status: <SettingsAvailabilityBadge disabled={!item.enabled} /> }))} />
      </> : !selected ? <div className="ui-empty-state">{t('expert.empty')}</div> : <fieldset key={`${selected.id}:${editorRevision}`} className="ui-form-section" disabled={busy}>
        <div className="settings-detail-heading ui-toolbar ui-toolbar-between">
          <strong className="ui-truncate" title={selected.name}>{selected.name}</strong>
          <CheckboxButton label={t('settings.enabled')} checked={selected.enabled} onChange={enabled => update(selected.id, { enabled })} />
        </div>
        <ResourceIdentityFields key={selected.id} value={selected} disabled={busy} onCommit={value => updateIdentity(selected.id, value)}
          icon={<IconField value={selected.iconChoice} fallback={<ExpertIcon size={32} />} disabled={busy} onChange={iconChoice => update(selected.id, { iconChoice })} />} />
        <label className="ui-field-stack"><span className="ui-field-label">{t('expert.description')}</span>
          <CommitTextarea className="ui-autosize-textarea" data-max-height="none" rows={UI_TEXTAREA_ROWS_COMPACT} maxLength={2000} preserveDirtyDraft
            value={selected.description} onCommit={description => update(selected.id, { description: description.trim() })} /></label>
        <small className="ui-field-hint">{t('expert.lifetime')}</small>
        {skillCatalog.failed && <div role="alert" className="ui-row">
          <span>{t('expert.skills_load_failed')}</span><button type="button" className="ui-button" onClick={skillCatalog.retry}>{t('common.retry')}</button>
        </div>}
        {toolCatalog.failed && <div role="alert" className="ui-row">
          <span>{t('expert.tools_load_failed')}</span><button type="button" className="ui-button" onClick={toolCatalog.retry}>{t('common.retry')}</button>
        </div>}
        <CapabilityEditor key={selected.id} pending={catalogPending} packageDirectory={selected.directory} packageRevision={`${skillCatalogRevision}:${toolCatalogRevision}`} expertId={selected.directory ? selected.id : undefined} value={selected.capabilities} onChange={capabilities => update(selected.id, { capabilities })}
          packageSkillSourceId={selected.key && selected.packageSkillSource ? `expert:${selected.key}:skill:${selected.packageSkillSource.id}` : undefined}
          packageToolSourceId={selected.key && selected.packageToolSource ? `expert:${selected.key}:tool:${selected.packageToolSource.id}` : undefined}
          expertSkills={{ disabled: choosingDirectories, onAddDirectories: () => void chooseDirectories('skill'), onUpdateDirectory: (path, value) => editDirectory('skill', path, value), onRemoveDirectory: removeSkillDirectory }}
          expertTools={{ disabled: choosingDirectories, onAddDirectories: () => void chooseDirectories('tool'), onUpdateDirectory: (path, value) => editDirectory('tool', path, value), onRemoveDirectory: removeToolDirectory }}
          skills={selectedSkills} customTools={selectedTools?.tools} customToolRoots={selectedTools?.roots} mcpServers={config.mcpServers} mcpStatus={mcpStatus} runtimeToolStatus={runtimeToolStatus} subagents={config.subagents} />
      </fieldset>}
    </div>
    <ConfirmDialog request={removingRoot ? { title: t('settings.remove_skill_directory'), description: t('expert.remove_directory_hint'), variant: 'danger',
      confirmText: t('common.remove'), onConfirm: () => mutate(async () => { await window.gale.experts.updateDirectory(removingRoot.id, { remove: true }); selectExpert('') }) } : undefined} onClose={() => setRemovingRoot(undefined)} />
    <ConfirmDialog request={removing ? { title: t('expert.delete'), description: t('expert.delete_hint', { name: removing.name }), variant: 'danger',
      confirmText: t('common.delete'), onConfirm: () => mutate(async () => {
        await window.gale.experts.delete(removing.id, removing)
        const next = { ...configRef.current, experts: configRef.current.experts?.filter(item => item.id !== removing.id || definitionKey(item) !== definitionKey(removing)) }
        publishCatalog(next)
        editorBaseline.current = undefined; setEditorRevision(value => value + 1)
        selectExpert('')
      }) } : undefined} onClose={() => setRemoving(undefined)} />
    <ConfirmDialog request={discardingEdits ? { title: t('common.refresh'), description: t('expert.discard_edits'),
      confirmText: t('common.refresh'), onConfirm: () => refresh(true) } : undefined} onClose={() => setDiscardingEdits(false)} />
  </section>
}
