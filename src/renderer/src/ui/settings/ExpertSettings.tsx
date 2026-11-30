import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ListTree } from 'lucide-react'
import { ExpertIcon } from '../ExpertIcon'
import { isExpertSaveConflict, type ExpertRootSummary } from '@shared/expertPackages'
import type { PackageFileNode, PackageFilePreview } from '@shared/packageFiles'
import { PackageActions } from './PackageActions'
import { PackageList, PackageTreeRoot, PackageTreeItem, PackageFileTree, PackageFileViewer, packageNodeKey } from './PackageTree'
import { useTranslation } from 'react-i18next'
import type { AppConfigSnapshot, McpToolStatus, RuntimeToolStatus, SkillSnapshot } from '@shared/types'
import { emptyExpertCapabilities, type Expert } from '@shared/expert'
import { isAgentPackageName } from '@shared/agentPackageNames'
import { CapabilityEditor } from '../CapabilityEditor'
import { CheckboxButton } from '../CheckboxButton'
import { CommitTextInput, CommitTextarea } from '../CommitTextField'
import { ConfirmDialog } from '../dialogs/ConfirmDialog'
import { notice } from '../notice'
import { useQueuedDraftSave } from '../useQueuedAutosave'
import { UI_TEXTAREA_ROWS_COMPACT } from '../uiConstants'
import { SettingsSelectionActions } from './SettingsListActions'
import { SettingsAvailabilityBadge } from './SettingsAvailabilityBadge'
import { unwrapProjectResult } from '@shared/projectOperation'
import type { ToolSnapshot } from '@shared/toolPackages'

type Selection = { kind: 'all' } | { kind: 'expert' | 'root'; id: string } | { kind: 'file'; id: string; file: PackageFileNode }

export function ExpertSettings({ actionsTarget, sectionClass, config, skills, mcpStatus, runtimeToolStatus, onConfigChange }: {
  actionsTarget: HTMLDivElement | null
  sectionClass: string
  config: AppConfigSnapshot; skills?: SkillSnapshot; mcpStatus?: McpToolStatus; runtimeToolStatus?: RuntimeToolStatus
  onConfigChange(config: AppConfigSnapshot): void
}) {
  const { t } = useTranslation()
  const [selection, setSelection] = useState<Selection>(() => config.experts?.[0] ? { kind: 'expert', id: config.experts[0].id } : { kind: 'all' })
  const [roots, setRoots] = useState<ExpertRootSummary[]>([])
  const [preview, setPreview] = useState<PackageFilePreview>()
  const [children, setChildren] = useState<Record<string, PackageFileNode[]>>({})
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['root:user']))
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const fileRequest = useRef(0)
  const [removingRoot, setRemovingRoot] = useState<ExpertRootSummary>()
  const [removing, setRemoving] = useState<Expert>()
  const [discardingEdits, setDiscardingEdits] = useState(false)
  const [choosingDirectories, setChoosingDirectories] = useState(false)
  const [skillCatalog, setSkillCatalog] = useState<{ key: string; value?: SkillSnapshot; error?: boolean }>()
  const [skillCatalogRevision, setSkillCatalogRevision] = useState(0)
  const [toolCatalog, setToolCatalog] = useState<{ key: string; value?: ToolSnapshot; error?: boolean }>()
  const [toolCatalogRevision, setToolCatalogRevision] = useState(0)
  const entriesRef = useRef(config.experts ?? [])
  const savedRef = useRef(config.experts ?? [])
  savedRef.current = config.experts ?? []
  const revision = useRef(0)
  const failed = useRef(false)
  const conflict = useRef(false)
  const expected = useRef(new Map<string, Expert | null>())
  const noticeId = 'settings-expert'
  const report = (reason: unknown) => notice.error(`${t('expert.operation_failed')}: ${String(reason)}`, { id: 'settings-expert-operation' })
  const reportCatalogError = useEffectEvent(report)
  const edits = useQueuedDraftSave<Record<string, Expert>, AppConfigSnapshot>({
    merge: (previous, next) => ({ ...previous, ...next }),
    persist: async updates => {
      let result: AppConfigSnapshot | undefined
      try {
        for (const expert of Object.values(updates)) {
          result = await window.gale.experts.save(expert, expected.current.get(expert.id) ?? null)
          // Advance only to our acknowledged edit, never to unrelated changes in a refreshed catalog.
          expected.current.set(expert.id, { ...expert, directory: result.experts?.find(item => item.id === expert.id)?.directory ?? expert.directory })
        }
      } catch (error) { conflict.current = isExpertSaveConflict(error); throw error }
      return result ?? await window.gale.config.get()
    },
    onSaved: result => { failed.current = false; conflict.current = false; expected.current.clear(); notice.dismiss(noticeId); onConfigChange(result) },
    onError: retry => {
      failed.current = true
      notice.error(t(conflict.current ? 'expert.save_conflict' : 'expert.save_failed'), { id: noticeId, duration: Infinity, action: { label: t('common.retry'), onClick: retry } })
    }
  })
  const saved = config.experts ?? []
  const packageDirectories = JSON.stringify(saved.map(item => [item.id, item.directory]))
  const entries = [...saved.map(item => edits.draft?.[item.id] ?? item), ...Object.values(edits.draft ?? {}).filter(item => !saved.some(entry => entry.id === item.id))]
  entriesRef.current = entries
  const selected = selection.kind === 'expert' ? entries.find(item => item.id === selection.id) ?? entries[0] : undefined
  const rootId = selection.kind === 'root' ? selection.id : undefined
  const fileSelection = selection.kind === 'file' ? selection : undefined
  const currentRoot = roots.find(root => root.id === rootId)
  const selectedRoot = roots.find(root => selected && root.expertIds.includes(selected.id))
  const actionSource = currentRoot ?? roots.find(root => (selection.kind === 'expert' || selection.kind === 'file') && root.expertIds.includes(selection.id))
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
    let active = true
    void window.gale.experts.roots().then(items => { if (active) setRoots(items) }).catch(reason => {
      if (active) reportCatalogError(reason)
    })
    return () => { active = false }
  }, [config.experts])
  useEffect(() => () => { fileRequest.current++ }, [])
  useEffect(() => {
    fileRequest.current++
    setChildren({}); setPreview(undefined)
    setSelection(current => current.kind === 'file' ? { kind: 'expert', id: current.id } : current)
  }, [packageDirectories])
  useEffect(() => {
    if (!selectedRootId) return
    setExpanded(current => current.has('all') ? current : new Set([...current, `root:${selectedRootId}`]))
  }, [selected?.id, selectedRootId])
  const toggle = (key: string) => setExpanded(current => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next })
  function select(next: Selection) { fileRequest.current++; setSelection(next); setPreview(undefined) }
  function selectExpert(id: string) { select({ kind: 'expert', id }) }
  async function expandFiles(id: string, path = '') {
    try {
      const key = packageNodeKey(id, path)
      if (!children[key]) setChildren(current => ({ ...current, [key]: [] }))
      const files = await window.gale.experts.listFiles(id, path)
      setChildren(current => ({ ...current, [key]: files })); toggle(`files:${key}`)
    } catch (reason) { report(reason) }
  }
  async function selectFile(id: string, file: PackageFileNode) {
    if (file.kind === 'directory' || file.linkDirectory) { await expandFiles(id, file.relativePath); return }
    const request = ++fileRequest.current
    setSelection({ kind: 'file', id, file }); setPreview(undefined)
    try {
      const result = await window.gale.experts.readFile(id, file.relativePath)
      if (request === fileRequest.current) setPreview(result)
    } catch (reason) { if (request === fileRequest.current) report(reason) }
  }
  async function mutate(action: () => Promise<unknown>) {
    if (busyRef.current) return
    busyRef.current = true; setBusy(true)
    try {
      await edits.waitForIdle()
      if (failed.current) return
      await action()
      onConfigChange(await window.gale.config.get())
      setRoots(await window.gale.experts.roots()); setChildren({}); setExpanded(current => new Set([...current].filter(key => !key.startsWith('files:'))))
      setSkillCatalogRevision(value => value + 1); setToolCatalogRevision(value => value + 1)
    } catch (reason) { report(reason) }
    finally { busyRef.current = false; setBusy(false) }
  }
  const skillCatalogKey = selected ? JSON.stringify([selected.id, selected.skillDirectories ?? [], selected.directory]) : ''
  const selectedSkills = skillCatalog?.key === skillCatalogKey ? skillCatalog.value : undefined
  const toolCatalogKey = selected ? JSON.stringify([selected.id, selected.toolDirectories ?? [], selected.directory]) : ''
  const globalToolsKey = JSON.stringify(config.customTools)
  const selectedTools = toolCatalog?.key === toolCatalogKey ? toolCatalog.value : undefined
  useEffect(() => {
    if (!skillCatalogKey) return
    let disposed = false
    setSkillCatalog({ key: skillCatalogKey })
    const [id, directories] = JSON.parse(skillCatalogKey) as [string, string[]]
    void window.gale.skills.get({ expertSources: [{ id, directories }] }).then(value => {
      if (!disposed) setSkillCatalog({ key: skillCatalogKey, value })
    }).catch(() => { if (!disposed) setSkillCatalog({ key: skillCatalogKey, error: true }) })
    return () => { disposed = true }
  }, [skillCatalogKey, skillCatalogRevision, skills])
  useEffect(() => {
    if (!toolCatalogKey) return
    let disposed = false
    setToolCatalog({ key: toolCatalogKey })
    const [id, directories] = JSON.parse(toolCatalogKey) as [string, string[]]
    void window.gale.tools.get({ expertSources: [{ id, directories }] }).then(value => {
      if (!disposed) setToolCatalog({ key: toolCatalogKey, value })
    }).catch(() => { if (!disposed) setToolCatalog({ key: toolCatalogKey, error: true }) })
    return () => { disposed = true }
  }, [toolCatalogKey, toolCatalogRevision, globalToolsKey])

  function save(item: Expert) {
    if (!expected.current.has(item.id)) expected.current.set(item.id, savedRef.current.find(entry => entry.id === item.id) ?? null)
    revision.current++
    const current = entriesRef.current
    entriesRef.current = current.some(entry => entry.id === item.id) ? current.map(entry => entry.id === item.id ? item : entry) : [...current, item]
    void edits.save({ [item.id]: item })
  }
  function update(id: string, values: Partial<Expert>) {
    const current = entriesRef.current.find(item => item.id === id)
    if (!current) return
    const next = { ...current, ...values }
    const error = !isAgentPackageName(next.name) ? t('expert.name_invalid')
      : !next.description.trim() ? t('expert.description_required')
      : entriesRef.current.some(item => item.id !== id && item.name === next.name) ? t('expert.duplicate_name') : undefined
    if (error) { notice.error(error, { id: noticeId }); return }
    save(next)
  }
  function add() {
    const rootId = actionRoot?.id
    if (!rootId) return
    void mutate(async () => {
      const current = entriesRef.current
      if (current.length >= 100) return
      const name = await window.gale.experts.nextName(rootId)
      const result = await window.gale.experts.save({ name, description: t('expert.new_description'),
        enabled: false, skillDirectories: [], toolDirectories: [], capabilities: emptyExpertCapabilities() }, null, rootId)
      const created = result.experts?.find(item => item.name === name)
      if (created) selectExpert(created.id)
    })
  }
  function move(direction: -1 | 1) {
    if (currentRoot?.kind === 'external') void mutate(() => window.gale.experts.updateDirectory(currentRoot.id, { direction }))
    else if (!rootId && !fileSelection && selected) void mutate(() => window.gale.experts.move(selected.id, direction))
  }
  async function chooseDirectories(kind: 'skill' | 'tool') {
    const id = selected?.id
    if (!id || choosingDirectories) return
    setChoosingDirectories(true)
    try {
      const paths = unwrapProjectResult(await (kind === 'skill' ? window.gale.projects.chooseSkillDirectories() : window.gale.projects.chooseToolDirectories()))
      const current = entriesRef.current.find(item => item.id === id)
      if (!current || !paths.length) return
      const key = kind === 'skill' ? 'skillDirectories' : 'toolDirectories'
      const directories = [...new Set([...(current[key] ?? []), ...paths])]
      if (directories.length !== (current[key] ?? []).length) update(id, { [key]: directories })
    } catch { notice.error(t(`project.failed_choose_${kind}_directories`), { id: noticeId }) }
    finally { setChoosingDirectories(false) }
  }
  function removeSkillDirectory(path: string) {
    const current = entriesRef.current.find(item => item.id === selected?.id)
    if (!current) return
    const roots = selectedSkills?.roots.filter(root => root.kind === 'expert' && root.path === path) ?? []
    update(current.id, { skillDirectories: (current.skillDirectories ?? []).filter(directory => directory !== path),
      capabilities: { ...current.capabilities, skills: { ...current.capabilities.skills,
        entries: current.capabilities.skills.entries.filter(entry => !roots.some(root => entry.id.startsWith(`${root.id}:`))) } } })
  }
  function removeToolDirectory(path: string) {
    const current = entriesRef.current.find(item => item.id === selected?.id)
    if (!current) return
    const roots = selectedTools?.roots.filter(root => root.source === 'expert' && root.path === path) ?? []
    update(current.id, { toolDirectories: (current.toolDirectories ?? []).filter(directory => directory !== path),
      capabilities: { ...current.capabilities, customTools: { ...current.capabilities.customTools,
        entries: current.capabilities.customTools.entries.filter(id => !roots.some(root => id.startsWith(`${root.id}:`))) } } })
  }
  async function refresh(discard = false) {
    const request = revision.current
    await edits.waitForIdle()
    if (request !== revision.current) return
    if (failed.current && !discard) { setDiscardingEdits(true); return }
    try {
      const result = await window.gale.config.get()
      if (request === revision.current) {
        if (discard) { edits.discardPending(() => undefined); expected.current.clear(); failed.current = false; conflict.current = false; notice.dismiss(noticeId) }
        onConfigChange(result); setSkillCatalogRevision(value => value + 1); setToolCatalogRevision(value => value + 1)
      }
    } catch { notice.error(t('expert.refresh_failed'), { id: noticeId }) }
  }

  function renderExpert(item: Expert, showSource = false) {
    const source = roots.find(root => root.expertIds.includes(item.id))
    const isExpanded = expanded.has(`files:${packageNodeKey(item.id)}`)
    return <PackageTreeItem key={item.id} name={item.name} depth={1} icon={<ExpertIcon size={14} />} selected={selected?.id === item.id}
      status={<SettingsAvailabilityBadge disabled={!item.enabled} />} tooltip={item.description} badge={showSource && source ? rootLabel(source) : undefined}
      expanded={isExpanded} expandLabel={t(isExpanded ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: item.name })}
      onSelect={() => selectExpert(item.id)} onExpand={() => void expandFiles(item.id)}>
      <PackageFileTree packageId={item.id} childrenByKey={children} expanded={expanded} depth={2}
        selectedPath={fileSelection?.id === item.id ? fileSelection.file.relativePath : undefined} onSelect={file => void selectFile(item.id, file)} />
    </PackageTreeItem>
  }

  return <section className={sectionClass} aria-label={t('expert.title')}>
    <PackageActions resource="expert" destination={actionRoot ? rootLabel(actionRoot) : undefined} target={actionsTarget} disabled={busy}
      importLabel={t('expert.import')} onImport={() => { const rootId = actionRoot?.id; if (rootId) void mutate(() => window.gale.experts.import(rootId)) }}
      addDirectory={{ label: t('settings.add_skill_directory'), onClick: () => void mutate(() => window.gale.experts.addDirectory()) }} />
    <div className="ui-list-pane">
      <SettingsSelectionActions disabled={busy} refreshLabel={t('common.refresh')} onRefresh={() => void refresh()}
        create={{ label: t('expert.new'), onClick: add, disabled: !actionRoot,
          tooltip: actionRoot ? t('settings.package_new_hint', { resource: t('settings.package_kind_expert'), destination: rootLabel(actionRoot) }) : t('settings.package_select_directory') }}
        moveUpLabel={t('common.move_up')} moveDownLabel={t('common.move_down')} deleteLabel={rootId ? t('settings.remove_skill_directory') : t('expert.delete')} targetName={currentRoot?.name ?? selected?.name}
        onMoveUp={(rootId ? rootIndex > 0 : !fileSelection && selectedIndex > 0) ? () => move(-1) : undefined}
        onMoveDown={(rootId ? rootIndex >= 0 && rootIndex < externalRoots.length - 1 : !fileSelection && selectedIndex >= 0 && selectedIndex < siblings.length - 1) ? () => move(1) : undefined}
        onDelete={currentRoot?.kind === 'external' ? () => setRemovingRoot(currentRoot) : !rootId && !fileSelection && selected ? () => setRemoving(selected) : undefined} />
      <div className="ui-scroll-list settings-skill-tree">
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
    <div className="ui-editor settings-skill-viewer">
      {fileSelection ? <PackageFileViewer onOpen={async path => { await window.gale.files.showItemInFolder(path) }} preview={preview} file={fileSelection.file} t={t} onSave={async update => {
        const request = fileRequest.current, target = fileSelection
        await edits.waitForIdle()
        if (failed.current) throw new Error(t('expert.save_failed'))
        const result = await window.gale.experts.saveFile(target.id, target.file.relativePath, update)
        if (request === fileRequest.current) setPreview(result)
        onConfigChange(await window.gale.config.get()); setSkillCatalogRevision(value => value + 1); setToolCatalogRevision(value => value + 1)
      }} /> : groupEntries ? <>
        <div className="settings-detail-heading ui-toolbar ui-toolbar-between">
          <div>{currentRoot ? <><button type="button" className="ui-link-button" disabled={!currentRoot.available} data-tooltip={t('chat.show_in_folder')}
            onClick={() => void window.gale.files.showItemInFolder(currentRoot.path)}>{rootLabel(currentRoot)}</button><small>{currentRoot.path}</small></> : <strong>{t('expert.group_all')}</strong>}</div>
        </div>
        {currentRoot?.kind === 'external' && <div className="settings-skill-root-editor">
          <label className="ui-form-row ui-form-row-wide"><span>{t('expert.directory_name')}</span>
            <CommitTextInput key={currentRoot.id} preserveDirtyDraft className="ui-input" maxLength={100} value={currentRoot.name} disabled={busy}
              onCommit={name => void mutate(() => window.gale.experts.updateDirectory(currentRoot.id, { name }))} /></label>
        </div>}
        {currentRoot?.issue && <div role="alert" className="ui-note ui-note-danger">{t(`settings.skill_root_${currentRoot.issue}`)}</div>}
        {currentRoot?.errors.map((error, index) => <div key={index} role="alert" className="ui-note ui-note-danger">{error.path}: {error.message}</div>)}
        <PackageList label={t('expert.title')} emptyLabel={t('expert.group_empty')} onSelect={selectExpert}
          items={groupEntries.map(item => ({ id: item.id, name: item.name, description: item.description,
            detail: selection.kind === 'all' ? item.directory : undefined, status: <SettingsAvailabilityBadge disabled={!item.enabled} /> }))} />
      </> : !selected ? <div className="ui-empty-state">{t('expert.empty')}</div> : <div key={selected.id} className="ui-form-section">
        <div className="settings-detail-heading ui-toolbar ui-toolbar-between">
          <strong className="ui-truncate" title={selected.name}>{selected.name}</strong>
          <CheckboxButton label={t('settings.enabled')} checked={selected.enabled} onChange={enabled => update(selected.id, { enabled })} />
        </div>
        <label className="ui-field-stack"><span className="ui-field-label">{t('expert.name')}</span>
          <CommitTextInput value={selected.name} maxLength={64} onCommit={name => update(selected.id, { name: name.trim() })} />
        </label>
        <small className="ui-field-hint">{t('expert.name_hint')}</small>
        <label className="ui-field-stack"><span className="ui-field-label">{t('expert.description')}</span>
          <CommitTextarea className="ui-autosize-textarea" data-max-height="none" rows={UI_TEXTAREA_ROWS_COMPACT} maxLength={2000}
            value={selected.description} onCommit={description => update(selected.id, { description: description.trim() })} /></label>
        <small className="ui-field-hint">{t('expert.lifetime')}</small>
        {skillCatalog?.key === skillCatalogKey && skillCatalog.error && <div role="alert" className="ui-row">
          <span>{t('expert.skills_load_failed')}</span><button type="button" className="ui-button" onClick={() => setSkillCatalogRevision(value => value + 1)}>{t('common.retry')}</button>
        </div>}
        {toolCatalog?.key === toolCatalogKey && toolCatalog.error && <div role="alert" className="ui-row">
          <span>{t('expert.tools_load_failed')}</span><button type="button" className="ui-button" onClick={() => setToolCatalogRevision(value => value + 1)}>{t('common.retry')}</button>
        </div>}
        <CapabilityEditor key={`${selected.id}:${skillCatalogRevision}:${toolCatalogRevision}`} expertId={selected.directory ? selected.id : undefined} value={selected.capabilities} onChange={capabilities => update(selected.id, { capabilities })}
          expertSkills={{ disabled: choosingDirectories, onAddDirectories: () => void chooseDirectories('skill'), onRemoveDirectory: removeSkillDirectory }}
          expertTools={{ disabled: choosingDirectories, onAddDirectories: () => void chooseDirectories('tool'), onRemoveDirectory: removeToolDirectory }}
          skills={selectedSkills} customTools={selectedTools?.tools} customToolRoots={selectedTools?.roots} mcpServers={config.mcpServers} mcpStatus={mcpStatus} runtimeToolStatus={runtimeToolStatus} subagents={config.subagents} />
      </div>}
    </div>
    <ConfirmDialog request={removingRoot ? { title: t('settings.remove_skill_directory'), description: t('expert.remove_directory_hint'), variant: 'danger',
      confirmText: t('common.remove'), onConfirm: () => mutate(async () => { await window.gale.experts.updateDirectory(removingRoot.id, { remove: true }); selectExpert('') }) } : undefined} onClose={() => setRemovingRoot(undefined)} />
    <ConfirmDialog request={removing ? { title: t('expert.delete'), description: t('expert.delete_hint', { name: removing.name }), variant: 'danger',
      confirmText: t('common.delete'), onConfirm: () => mutate(async () => { await window.gale.experts.delete(removing.id); selectExpert('') }) } : undefined} onClose={() => setRemoving(undefined)} />
    <ConfirmDialog request={discardingEdits ? { title: t('common.refresh'), description: t('expert.discard_edits'),
      confirmText: t('common.refresh'), onConfirm: () => refresh(true) } : undefined} onClose={() => setDiscardingEdits(false)} />
  </section>
}
