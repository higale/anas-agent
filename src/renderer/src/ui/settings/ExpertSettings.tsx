import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { UserRound } from 'lucide-react'
import { isExpertSaveConflict, type ExpertRootSummary } from '@shared/expertPackages'
import type { PackageFileNode, PackageFilePreview } from '@shared/packageFiles'
import { PackageActions } from './PackageActions'
import { PackageTreeRoot, PackageTreeItem, PackageFileTree, PackageFileViewer, packageNodeKey } from './PackageTree'
import { useTranslation } from 'react-i18next'
import type { AppConfigSnapshot, McpToolStatus, RuntimeToolStatus, SkillSnapshot } from '@shared/types'
import { emptyExpertCapabilities, expertLoadId, expertLoadIdPattern, type Expert } from '@shared/expert'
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

export function ExpertSettings({ actionsTarget, sectionClass, config, skills, mcpStatus, runtimeToolStatus, onConfigChange }: {
  actionsTarget: HTMLDivElement | null
  sectionClass: string
  config: AppConfigSnapshot; skills?: SkillSnapshot; mcpStatus?: McpToolStatus; runtimeToolStatus?: RuntimeToolStatus
  onConfigChange(config: AppConfigSnapshot): void
}) {
  const { t } = useTranslation()
  const [selectedId, setSelectedId] = useState(config.experts?.[0]?.id)
  const [roots, setRoots] = useState<ExpertRootSummary[]>([])
  const [rootId, setRootId] = useState<string>()
  const [fileSelection, setFileSelection] = useState<{ id: string; file: PackageFileNode }>()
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
  const entries = [...saved.map(item => edits.draft?.[item.id] ?? item), ...Object.values(edits.draft ?? {}).filter(item => !saved.some(entry => entry.id === item.id))]
  entriesRef.current = entries
  const selected = entries.find(item => item.id === selectedId) ?? entries[0]
  const currentRoot = roots.find(root => root.id === rootId)
  const selectedRoot = roots.find(root => selected && root.expertIds.includes(selected.id))
  const siblings = entries.filter(item => selectedRoot?.expertIds.includes(item.id))
  const selectedIndex = siblings.findIndex(item => item.id === selected?.id)
  const externalRoots = roots.filter(root => root.kind === 'external')
  const rootIndex = externalRoots.findIndex(root => root.id === rootId)
  useEffect(() => {
    let active = true
    void window.gale.experts.roots().then(items => { if (active) setRoots(items) }).catch(reason => {
      if (active) reportCatalogError(reason)
    })
    return () => { active = false }
  }, [config.experts])
  useEffect(() => () => { fileRequest.current++ }, [])
  const toggle = (key: string) => setExpanded(current => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next })
  function selectExpert(id: string) { fileRequest.current++; setSelectedId(id); setRootId(undefined); setFileSelection(undefined); setPreview(undefined) }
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
    setRootId(undefined); setFileSelection({ id, file }); setPreview(undefined)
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
      setRoots(await window.gale.experts.roots()); setChildren({}); setExpanded(new Set(['root:user']))
      setSkillCatalogRevision(value => value + 1); setToolCatalogRevision(value => value + 1)
    } catch (reason) { report(reason) }
    finally { busyRef.current = false; setBusy(false) }
  }
  const skillCatalogKey = selected ? JSON.stringify([selected.id, selected.skillDirectories ?? []]) : ''
  const selectedSkills = skillCatalog?.key === skillCatalogKey ? skillCatalog.value : undefined
  const toolCatalogKey = selected ? JSON.stringify([selected.id, selected.toolDirectories ?? []]) : ''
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
    const error = next.loadId !== undefined && !expertLoadIdPattern.test(next.loadId) ? t('expert.id_invalid')
      : entriesRef.current.some(item => item.id !== id && expertLoadId(item) === expertLoadId(next)) ? t('expert.duplicate_id')
      : !next.name.trim() ? t('expert.name_required') : !next.description.trim() ? t('expert.description_required')
      : entriesRef.current.some(item => item.id !== id && item.name.toLowerCase() === next.name.toLowerCase()) ? t('expert.duplicate_name') : undefined
    if (error) { notice.error(error, { id: noticeId }); return }
    save(next)
  }
  function add() {
    const current = entriesRef.current
    if (current.length >= 100) return
    let index = 1
    while (current.some(item => item.name.toLowerCase() === t('expert.new_name', { index }).toLowerCase())) index++
    let idIndex = 1
    while (current.some(item => expertLoadId(item) === `expert_${idIndex}`)) idIndex++
    const item: Expert = { id: crypto.randomUUID(), loadId: `expert_${idIndex}`, name: t('expert.new_name', { index }), description: t('expert.new_description'),
      enabled: false, skillDirectories: [], toolDirectories: [], capabilities: emptyExpertCapabilities() }
    save(item); selectExpert(item.id)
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

  return <section className={sectionClass} aria-label={t('expert.title')}>
    <PackageActions resource="expert" destination={t('settings.skill_group_user')} target={actionsTarget} disabled={busy}
      create={{ label: t('expert.new'), onClick: add }} importLabel={t('expert.import')} onImport={() => void mutate(() => window.gale.experts.import())}
      addDirectory={{ label: t('settings.add_skill_directory'), onClick: () => void mutate(() => window.gale.experts.addDirectory()) }} />
    <div className="ui-list-pane">
      <SettingsSelectionActions disabled={busy} refreshLabel={t('common.refresh')} onRefresh={() => void refresh()}
        moveUpLabel={t('common.move_up')} moveDownLabel={t('common.move_down')} deleteLabel={rootId ? t('settings.remove_skill_directory') : t('expert.delete')} targetName={currentRoot?.name ?? selected?.name}
        onMoveUp={(rootId ? rootIndex > 0 : !fileSelection && selectedIndex > 0) ? () => move(-1) : undefined}
        onMoveDown={(rootId ? rootIndex >= 0 && rootIndex < externalRoots.length - 1 : !fileSelection && selectedIndex >= 0 && selectedIndex < siblings.length - 1) ? () => move(1) : undefined}
        onDelete={currentRoot?.kind === 'external' ? () => setRemovingRoot(currentRoot) : !rootId && !fileSelection && selected ? () => setRemoving(selected) : undefined} />
      <div className="ui-scroll-list ui-list">
        {!entries.length && <div className="ui-empty-state ui-empty-state-compact">{t('expert.empty')}</div>}
        {roots.map(root => <PackageTreeRoot key={root.id} source={root.kind} name={root.kind === 'user' ? t('settings.skill_group_user') : root.name}
          count={root.expertIds.length} expanded={expanded.has(`root:${root.id}`)} selected={rootId === root.id}
          expandLabel={t(expanded.has(`root:${root.id}`) ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: root.name })}
          onExpand={() => toggle(`root:${root.id}`)} onSelect={() => { fileRequest.current++; setRootId(root.id); setFileSelection(undefined) }}>
          {entries.filter(item => root.expertIds.includes(item.id)).map(item => <PackageTreeItem key={item.id} name={item.name} depth={1}
            icon={<UserRound size={14} />} selected={!rootId && !fileSelection && selected?.id === item.id}
            status={<SettingsAvailabilityBadge disabled={!item.enabled} />} tooltip={item.description}
            expanded={expanded.has(`files:${packageNodeKey(item.id)}`)}
            expandLabel={t(expanded.has(`files:${packageNodeKey(item.id)}`) ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: item.name })}
            onSelect={() => selectExpert(item.id)} onExpand={() => void expandFiles(item.id)}>
            <PackageFileTree packageId={item.id} childrenByKey={children} expanded={expanded} depth={2}
              selectedPath={fileSelection?.id === item.id ? fileSelection.file.relativePath : undefined} onSelect={file => void selectFile(item.id, file)} />
          </PackageTreeItem>)}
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
      }} /> : currentRoot ? <div className="ui-form-section">
        <strong>{currentRoot.kind === 'user' ? t('settings.skill_group_user') : currentRoot.name}</strong><button type="button" className="ui-link-button" onClick={() => void window.gale.files.showItemInFolder(currentRoot.path)}>{currentRoot.path}</button>
        {currentRoot.kind === 'external' && <label className="ui-field-stack"><span>{t('expert.directory_name')}</span><CommitTextInput value={currentRoot.name}
          onCommit={name => void mutate(() => window.gale.experts.updateDirectory(currentRoot.id, { name }))} /></label>}
        {currentRoot.errors.map((error, index) => <p key={index} role="alert">{error.path}: {error.message}</p>)}
        {entries.filter(item => currentRoot.expertIds.includes(item.id)).map(item => <button key={item.id} className="ui-list-item" type="button" onClick={() => selectExpert(item.id)}>{item.name}</button>)}
      </div> : !selected ? <div className="ui-empty-state">{t('expert.empty')}</div> : <div key={selected.id} className="ui-form-section">
        <div className="settings-detail-heading ui-toolbar ui-toolbar-between">
          <strong className="ui-truncate" title={selected.name}>{selected.name}</strong>
          <CheckboxButton label={t('settings.enabled')} checked={selected.enabled} onChange={enabled => update(selected.id, { enabled })} />
        </div>
        <div className="ui-grid-2">
          <label className="ui-field-stack"><span className="ui-field-label">{t('expert.name')}</span>
            <CommitTextInput value={selected.name} maxLength={100} onCommit={name => update(selected.id, { name: name.trim() })} /></label>
          <label className="ui-field-stack"><span className="ui-field-label">{t('expert.id')}</span>
            <CommitTextInput value={expertLoadId(selected)} maxLength={64} onCommit={loadId => update(selected.id, { loadId: loadId.trim() })} />
          </label>
        </div>
        <small className="ui-field-hint">{t('expert.id_hint')}</small>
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
      confirmText: t('common.remove'), onConfirm: () => mutate(async () => { await window.gale.experts.updateDirectory(removingRoot.id, { remove: true }); setRootId(undefined) }) } : undefined} onClose={() => setRemovingRoot(undefined)} />
    <ConfirmDialog request={removing ? { title: t('expert.delete'), description: t('expert.delete_hint', { name: removing.name }), variant: 'danger',
      confirmText: t('common.delete'), onConfirm: () => mutate(async () => { await window.gale.experts.delete(removing.id); selectExpert('') }) } : undefined} onClose={() => setRemoving(undefined)} />
    <ConfirmDialog request={discardingEdits ? { title: t('common.refresh'), description: t('expert.discard_edits'),
      confirmText: t('common.refresh'), onConfirm: () => refresh(true) } : undefined} onClose={() => setDiscardingEdits(false)} />
  </section>
}
