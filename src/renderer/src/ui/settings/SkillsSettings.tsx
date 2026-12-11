import { ResourceNameEditor } from '../ResourceIdentityFields'
import { SettingsSelectionActions } from './SettingsListActions'
import { PackageList, PackageTreeRoot, PackageTreeItem, PackageFileTree, PackageFileViewer, packageNodeKey as nodeKey } from './PackageTree'
import { SettingsAvailabilityBadge } from './SettingsAvailabilityBadge'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ListTree, Wand2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { SkillAvailabilityUpdate, SkillFileNode, SkillFilePreview, SkillRootSummary, SkillRootUpdate, SkillSnapshot, SkillSummary } from '@shared/types'
import { SegmentedMultiSelect } from '../SegmentedMultiSelect'
import { notice } from '../notice'
import { SkillDescriptionWarning } from '../SkillDescriptionWarning'
import { PackageActions } from './PackageActions'
import { PackageFileEditDialog } from './PackageFileEditDialog'
import type { PackageFilePreview, PackageFileUpdate } from '@shared/packageFiles'
import { errorDetail } from '@shared/recovery'
import { useScrollReset } from '../useScrollReset'

interface Props {
  actionsTarget: HTMLElement | null
  onAddDirectory(): void | Promise<void>
  onImport(rootId: string, expectedDirectory: string): void | Promise<void>
  sectionClass: string
  skills?: SkillSnapshot
  disabled?: boolean
  revealSkillId?: string
  onSkillRevealed?: () => void
  onOpenPluginSettings?: (pluginKey: string) => void
  onMoveDirectory: (rootId: string, direction: -1 | 1) => void | Promise<void>
  onRefresh: () => void | Promise<void>
  onUpdateDirectory: (rootId: string, update: SkillRootUpdate) => void | Promise<void>
  onRemoveDirectory: (root: SkillRootSummary) => void
  onDeleteSkill: (skill: SkillSummary) => void
  onSaveFile: (preview: SkillFilePreview, update: PackageFileUpdate) => Promise<SkillFilePreview>
  onUpdateAvailability: (skillId: string, update: SkillAvailabilityUpdate) => void | Promise<void>
}

type Selection =
  | { kind: 'all' }
  | { kind: 'root'; rootId: string }
  | { kind: 'skill'; skillId: string }
  | { kind: 'file'; skillId: string; relativePath: string }

export function SkillsSettings({
  actionsTarget,
  onAddDirectory,
  onImport,
  sectionClass,
  skills,
  disabled = false,
  revealSkillId,
  onSkillRevealed,
  onOpenPluginSettings,
  onMoveDirectory,
  onRefresh,
  onUpdateDirectory,
  onRemoveDirectory,
  onDeleteSkill,
  onSaveFile,
  onUpdateAvailability
}: Props) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [children, setChildren] = useState<Record<string, SkillFileNode[]>>({})
  const pendingRootUpdates = useRef(new Map<string, SkillRootUpdate>())
  const [selection, setSelection] = useState<Selection>()
  const detailRef = useScrollReset(JSON.stringify(selection))
  const [preview, setPreview] = useState<SkillFilePreview>()
  const [working, setBusy] = useState(false)
  const [savingDirectory, setSavingDirectory] = useState(false)
  const busy = working || savingDirectory || disabled
  const busyRef = useRef(false)
  const [creating, setCreating] = useState<{ rootId: string; preview: PackageFilePreview }>()
  const previewRequestRef = useRef(0)
  const treeRequestRef = useRef(0)
  const selectedSkillButtonRef = useRef<HTMLButtonElement>(null)
  const catalogIdentityRef = useRef('')
  const roots = useMemo(() => skills?.roots ?? [], [skills?.roots])
  const allSkills = useMemo(() => skills?.skills ?? [], [skills?.skills])
  const sortedSkills = useMemo(() => {
    const rootOrder = new Map(roots.map((root, index) => [root.id, index]))
    return [...allSkills].sort((left, right) => (
      (rootOrder.get(left.rootId) ?? Number.MAX_SAFE_INTEGER) - (rootOrder.get(right.rootId) ?? Number.MAX_SAFE_INTEGER)
      || left.name.localeCompare(right.name)
    ))
  }, [allSkills, roots])
  const rootById = useMemo(() => new Map(roots.map((root) => [root.id, root])), [roots])
  const skillById = useMemo(() => new Map(allSkills.map((skill) => [skill.id, skill])), [allSkills])
  // The parent publishes the saved catalog before this component's save continuation.
  // Keep the same editor during that acknowledgement; no stored references are changed.
  const selectedRoot = selection?.kind === 'root'
    ? rootById.get(selection.rootId) ?? rootById.get(pendingRootUpdates.current.get(selection.rootId)?.id ?? '')
    : undefined
  const groupSkills = selection?.kind === 'all' ? sortedSkills
    : selectedRoot ? sortedSkills.filter(skill => skill.rootId === selectedRoot.id) : undefined
  const selectedSkill = selection?.kind === 'skill' || selection?.kind === 'file' ? skillById.get(selection.skillId) : undefined
  const actionSource = selectedRoot ?? (selectedSkill ? rootById.get(selectedSkill.rootId) : undefined)
  const actionRoot = actionSource?.available && (actionSource.kind === 'user' || actionSource.kind === 'external') ? actionSource : undefined
  const selectedAvailability = selectedSkill?.configuredAvailability ?? selectedSkill
  const selectedSkillIssue = selectedSkill?.loadError
  const selectedSkillIssueText = selectedSkillIssue
    ? t(`settings.skill_issue_${selectedSkillIssue.code}`, {
        name: selectedSkillIssue.name ?? '',
        expected: selectedSkillIssue.expected ?? ''
      })
    : undefined
  const selectedFile = selection?.kind === 'file'
    ? Object.entries(children)
        .filter(([key]) => key.startsWith(`${selection.skillId}\0`))
        .flatMap(([, files]) => files)
        .find((file) => file.relativePath === selection.relativePath)
    : undefined
  const externalRoots = roots.filter((root) => root.kind === 'external')

  useEffect(() => {
    const identity = JSON.stringify([
      [...rootById.values()].map(root => [root.id, root.path]),
      [...skillById.values()].map(skill => [skill.id, skill.dirPath])
    ])
    if (identity === catalogIdentityRef.current) return
    catalogIdentityRef.current = identity
    treeRequestRef.current += 1
    previewRequestRef.current += 1
    setChildren({})
    setExpanded(current => new Set([...current].filter(key => !key.startsWith('files:'))))
    setPreview(undefined)
    setSelection((current) => {
      if (!current) return undefined
      if (current.kind === 'all') return current
      if (current.kind === 'root') {
        if (rootById.has(current.rootId)) return current
        const savedId = pendingRootUpdates.current.get(current.rootId)?.id
        return savedId && rootById.has(savedId) ? { kind: 'root', rootId: savedId } : undefined
      }
      return skillById.has(current.skillId) ? current : undefined
    })
  }, [skills, rootById, skillById])

  useEffect(() => () => { treeRequestRef.current += 1; previewRequestRef.current += 1 }, [])

  useEffect(() => {
    const skill = revealSkillId ? skillById.get(revealSkillId) : undefined
    if (!skill) return
    previewRequestRef.current += 1
    setPreview(undefined)
    setSelection({ kind: 'skill', skillId: skill.id })
    setExpanded(current => new Set([...current, `root:${skill.rootId}`]))
  }, [revealSkillId, skillById])

  useEffect(() => {
    if (!revealSkillId || selection?.kind !== 'skill' || selection.skillId !== revealSkillId || !selectedSkillButtonRef.current) return
    selectedSkillButtonRef.current.scrollIntoView({ block: 'nearest' })
    onSkillRevealed?.()
  }, [revealSkillId, selection, expanded, onSkillRevealed])

  function toggle(key: string): void {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function clearPreview(): void {
    previewRequestRef.current += 1
    setPreview(undefined)
  }

  async function refresh(): Promise<void> {
    if (busyRef.current || disabled) return
    busyRef.current = true; setBusy(true)
    treeRequestRef.current += 1
    clearPreview(); setChildren({}); setExpanded(current => new Set([...current].filter(key => !key.startsWith('files:'))))
    try { await onRefresh() }
    catch (reason) { notice.error(t('chat.failed_load_skill'), { description: errorDetail(reason) }) }
    finally { busyRef.current = false; setBusy(false) }
  }

  function selectSkill(skillId: string): void {
    const skill = skillById.get(skillId)
    if (!skill) return
    setSelection({ kind: 'skill', skillId })
    clearPreview()
    setExpanded(current => current.has('group:all') ? current : new Set([...current, `root:${skill.rootId}`]))
  }

  async function updateRoot(root: SkillRootSummary, patch: Partial<SkillRootUpdate>): Promise<void> {
    if (!root.removable || busyRef.current) return
    const previous = pendingRootUpdates.current.get(root.id) ?? root
    const update = { ...previous, ...patch }
    const normalized = { name: update.name.trim(), id: update.id.trim() }
    if (normalized.name === previous.name && normalized.id === previous.id) return
    pendingRootUpdates.current.set(root.id, normalized)
    busyRef.current = true; setSavingDirectory(true)
    try {
      await onUpdateDirectory(root.id, normalized)
    }
    finally {
      if (pendingRootUpdates.current.get(root.id) === normalized) pendingRootUpdates.current.delete(root.id)
      busyRef.current = false; setSavingDirectory(false)
    }
  }

  async function showItemInFolder(path: string): Promise<void> {
    try {
      await window.gale.files.showItemInFolder(path)
    } catch {
      notice.error(t('settings.failed_open_skill_path'), { id: 'settings-skill-file-status' })
    }
  }

  async function expandFiles(skillId: string, relativePath?: string): Promise<void> {
    const request = treeRequestRef.current
    try {
      const key = nodeKey(skillId, relativePath)
      if (!children[key]) {
        const items = await window.gale.skills.listFiles(undefined, skillId, relativePath)
        if (request !== treeRequestRef.current) return
        setChildren((current) => ({ ...current, [key]: items }))
      }
      toggle(`files:${key}`)
    } catch {
      if (request === treeRequestRef.current) notice.error(t('settings.failed_read_skill_file'), { id: 'settings-skill-file-status' })
    }
  }

  async function selectFile(skillId: string, file: SkillFileNode): Promise<void> {
    const previewRequest = ++previewRequestRef.current
    setPreview(undefined)
    if (file.kind === 'directory' || file.linkDirectory) {
      setSelection({ kind: 'file', skillId, relativePath: file.relativePath })
      await expandFiles(skillId, file.relativePath)
      return
    }
    setSelection({ kind: 'file', skillId, relativePath: file.relativePath })
    try {
      const nextPreview = await window.gale.skills.readFile(undefined, skillId, file.relativePath)
      if (previewRequestRef.current === previewRequest) setPreview(nextPreview)
    } catch {
      if (previewRequestRef.current === previewRequest) {
        setPreview(undefined)
        notice.error(t('settings.failed_read_skill_file'), { id: 'settings-skill-file-status' })
      }
    }
  }

  function renderSkill(skill: SkillSummary, depth: number, showSource = false): ReactNode {
    const isExpanded = expanded.has(`files:${nodeKey(skill.id)}`)
    return <PackageTreeItem key={skill.id} name={skill.name} icon={<Wand2 size={14} aria-hidden="true" />} depth={depth}
      buttonRef={!showSource && selection?.kind === 'skill' && selection.skillId === skill.id ? selectedSkillButtonRef : undefined}
      expanded={isExpanded} selected={selection?.kind === 'skill' && selection.skillId === skill.id}
      linked={skill.linked}
      status={<><SettingsAvailabilityBadge disabled={!skill.modelAvailable && !skill.userAvailable} error={Boolean(skill.loadError)} /><SkillDescriptionWarning description={skill.description} /></>}
      expandLabel={t(isExpanded ? 'settings.skill_collapse' : 'settings.skill_expand', { name: skill.name })}
      onExpand={() => void expandFiles(skill.id)} onSelect={() => selectSkill(skill.id)}>
      <PackageFileTree packageId={skill.id} depth={depth + 1} childrenByKey={children} expanded={expanded}
        errorPaths={skill.loadError ? [`${skill.dirPath}/SKILL.md`] : []}
        selectedPath={selection?.kind === 'file' && selection.skillId === skill.id ? selection.relativePath : undefined}
        onSelect={file => void selectFile(skill.id, file)} />
    </PackageTreeItem>
  }

  function rootLabel(root: SkillRootSummary): string {
    return root.kind === 'system' || root.kind === 'user'
      ? t(`settings.skill_group_${root.kind}`)
      : root.name
  }

  function renderRoot(root: SkillRootSummary): ReactNode {
    const key = `root:${root.id}`
    const previousId = [...pendingRootUpdates.current].find(([, update]) => update.id === root.id)?.[0]
    const isExpanded = expanded.has(key) || Boolean(previousId && expanded.has(`root:${previousId}`))
    const rootSkills = allSkills.filter(skill => skill.rootId === root.id)
    return <PackageTreeRoot key={root.id} name={rootLabel(root)} source={root.kind} count={rootSkills.length} expanded={isExpanded}
      error={!root.available || rootSkills.some(skill => Boolean(skill.loadError))}
      selected={selectedRoot?.id === root.id}
      expandLabel={t(isExpanded ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: rootLabel(root) })}
      onExpand={() => toggle(key)} onSelect={() => { setSelection({ kind: 'root', rootId: root.id }); clearPreview() }}>
      {rootSkills.map(skill => renderSkill(skill, 1))}
    </PackageTreeRoot>
  }

  const selectedExternalIndex = selectedRoot ? externalRoots.findIndex((root) => root.id === selectedRoot.id) : -1
  const rootIssue = selectedRoot?.issue === 'not_found'
    ? t('settings.skill_root_not_found')
    : selectedRoot?.issue === 'not_directory'
      ? t('settings.skill_root_not_directory')
      : t('settings.skill_root_unreadable')

  return (
    <section className={sectionClass} inert={disabled}>
      <PackageActions resource="skill" destination={actionRoot ? rootLabel(actionRoot) : undefined} target={actionsTarget} disabled={working || disabled || !skills} pending={savingDirectory}
        addDirectory={{ label: t('settings.add_skill_directory'), onClick: () => void onAddDirectory() }}
        importLabel={t('settings.import_skill')} onImport={() => {
          const rootId = actionRoot?.id
          if (!rootId || !actionRoot || busyRef.current) return
          busyRef.current = true; setBusy(true)
          const expectedDirectory = actionRoot.resolvedPath ?? actionRoot.path
          void Promise.resolve().then(() => onImport(rootId, expectedDirectory)).catch(reason => notice.error(`${t('settings.failed_import_skill')}: ${String(reason)}`))
            .finally(() => { busyRef.current = false; setBusy(false) })
        }} />
      <div className="ui-list-pane">
        <SettingsSelectionActions refreshLabel={t('common.refresh')} disabled={working || disabled} pending={savingDirectory}
          create={{ label: t('settings.new_skill'), disabled: !actionRoot,
            tooltip: actionRoot ? t('settings.package_new_hint', { resource: t('settings.package_kind_skill'), destination: rootLabel(actionRoot) }) : t('settings.package_select_directory'),
            onClick: () => {
              const rootId = actionRoot?.id
              if (!rootId || busyRef.current) return
              busyRef.current = true; setBusy(true)
              void window.gale.skills.newDraft(rootId).then(preview => setCreating({ rootId, preview }))
                .catch(reason => notice.error(`${t('settings.failed_create_skill')}: ${String(reason)}`))
                .finally(() => { busyRef.current = false; setBusy(false) })
            } }}
          moveUpLabel={t('common.move_up')} moveDownLabel={t('common.move_down')}
          deleteLabel={t(selectedRoot?.removable ? 'settings.remove_skill_directory' : 'common.delete')}
          targetName={selectedRoot ? rootLabel(selectedRoot) : selection?.kind === 'skill' ? selectedSkill?.name : undefined}
          onDelete={selectedRoot?.removable ? () => onRemoveDirectory(selectedRoot)
            : selection?.kind === 'skill' && selectedSkill && (selectedSkill.source === 'user' || selectedSkill.source === 'external')
              ? () => onDeleteSkill(selectedSkill) : undefined}
          onMoveUp={selectedRoot && selectedExternalIndex > 0 ? () => void onMoveDirectory(selectedRoot.id, -1) : undefined}
          onMoveDown={selectedRoot && selectedExternalIndex >= 0 && selectedExternalIndex < externalRoots.length - 1 ? () => void onMoveDirectory(selectedRoot.id, 1) : undefined}
          onRefresh={() => void refresh()} />
        <div className="ui-scroll-list settings-skill-tree" inert={busy}>
          <PackageTreeRoot name={t('settings.skill_group_all')} count={allSkills.length} expanded={expanded.has('group:all')}
            error={roots.some(root => !root.available) || allSkills.some(skill => Boolean(skill.loadError))}
            selected={selection?.kind === 'all'} icon={<ListTree size={15} />}
            expandLabel={t(expanded.has('group:all') ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: t('settings.skill_group_all') })}
            onExpand={() => toggle('group:all')} onSelect={() => { setSelection({ kind: 'all' }); clearPreview() }}>
            {sortedSkills.map(skill => renderSkill(skill, 1, true))}
          </PackageTreeRoot>
          {roots.map((root) => renderRoot(root))}
        </div>
      </div>

      <div className="ui-editor settings-skill-viewer" inert={working} ref={detailRef}>
        {selection?.kind === 'all' && (
          <div className="settings-detail-heading ui-toolbar ui-toolbar-between">
            <div><strong>{t('settings.skill_group_all')}</strong><small>{t('settings.skill_total', { count: allSkills.length })}</small></div>
          </div>
        )}

        {selectedRoot && <>
          <div className="settings-detail-heading ui-toolbar ui-toolbar-between">
            <div><div className="ui-row"><ResourceNameEditor key={selectedRoot.path} value={selectedRoot.name} disabled={working || disabled}
              onCommit={selectedRoot.removable ? name => updateRoot(selectedRoot, { id: selectedRoot.id, name }) : undefined}>
              <button className="ui-link-button" type="button" disabled={!selectedRoot.available} data-tooltip={t('chat.show_in_folder')} onClick={() => void showItemInFolder(selectedRoot.path)}>{rootLabel(selectedRoot)}</button>
            </ResourceNameEditor></div><small>{selectedRoot.path}</small></div>
          </div>
          {!selectedRoot.available && <div className="ui-note ui-note-danger">{rootIssue}</div>}
        </>}

        {groupSkills && <PackageList label={t('settings.skills')} emptyLabel={t('settings.skill_group_empty')} onSelect={selectSkill} disabled={working || disabled} pending={savingDirectory}
          items={groupSkills.map(skill => ({
            id: skill.id, name: skill.name, description: skill.description,
            detail: selection?.kind === 'all' ? `${rootLabel(rootById.get(skill.rootId)!)} · ${skill.dirPath}` : undefined,
            status: <><SettingsAvailabilityBadge disabled={!skill.modelAvailable && !skill.userAvailable} error={Boolean(skill.loadError)} /><SkillDescriptionWarning description={skill.description} /></>
          }))} />}

        {selectedSkill && !preview && selection?.kind === 'skill' && <>
          <div className="settings-detail-heading ui-toolbar ui-toolbar-between">
            <div><span className="ui-row"><button className="ui-link-button" type="button" disabled={selectedSkill.linked && !selectedSkill.resolvedDirPath}
              data-tooltip={t('chat.show_in_folder')} onClick={() => void showItemInFolder(selectedSkill.dirPath)}>{selectedSkill.name}</button><SkillDescriptionWarning description={selectedSkill.description} /></span></div>
            {selectedSkill.source === 'plugin' ? <div className="ui-row">
              {selectedAvailability?.userAvailable && <span className="ui-field-hint">{t('settings.skill_user_available')}</span>}
              {selectedAvailability?.modelAvailable && <span className="ui-field-hint">{t('settings.skill_model_available')}</span>}
              {onOpenPluginSettings && <button type="button" className="ui-button"
                onClick={() => onOpenPluginSettings(selectedSkill.rootId.slice('plugin:'.length))}>{t('plugins.manage')}</button>}
            </div> : <SegmentedMultiSelect<'modelAvailable' | 'userAvailable'> ariaLabel={selectedSkill.name}
              options={[
                { value: 'userAvailable', label: t('settings.skill_user_available'), checked: selectedAvailability!.userAvailable },
                { value: 'modelAvailable', label: t('settings.skill_model_available'), checked: selectedAvailability!.modelAvailable },
              ]}
              onChange={(value, checked) => {
                void onUpdateAvailability(selectedSkill.id, { [value]: checked })
              }} />}
          </div>
          {selectedSkillIssue && <div className="ui-note ui-note-danger">{selectedSkillIssueText}{selectedSkillIssue.detail ? ` ${selectedSkillIssue.detail}` : ''}</div>}
          <p>{selectedSkill.description}</p>
          {selectedSkill.compatibility && <p><strong>{t('settings.skill_compatibility')}：</strong>{selectedSkill.compatibility}</p>}
          <dl className="settings-skill-metadata">
            <dt>{t('settings.skill_path')}</dt><dd><button className="ui-link-button" type="button"
              disabled={selectedSkill.linked && !selectedSkill.resolvedDirPath}
              onClick={() => void showItemInFolder(selectedSkill.dirPath)}>{selectedSkill.dirPath}</button></dd>
            <dt>{t('settings.skill_shortcut')}</dt><dd>{selectedSkill.shortcut ?? t('settings.skill_shortcut_unavailable')}</dd>
            {selectedSkill.linked && <><dt>{t('settings.skill_link_target')}</dt><dd>{selectedSkill.linkTarget}</dd><dt>{t('settings.skill_resolved_path')}</dt><dd>{selectedSkill.resolvedDirPath ?? t('settings.skill_link_unavailable')}</dd></>}
            {selectedSkill.modelShadowedBy && <><dt>{t('settings.skill_model_shadowed')}</dt><dd>{selectedSkill.modelShadowedBy}</dd></>}
            {selectedSkill.userShadowedBy && <><dt>{t('settings.skill_user_shadowed')}</dt><dd>{selectedSkill.userShadowedBy}</dd></>}
          </dl>
        </>}

        <PackageFileViewer onSave={preview ? async update => {
          const saved = await onSaveFile(preview, update)
          if (saved.skillId !== preview.skillId) {
            clearPreview()
            setSelection({ kind: 'skill', skillId: saved.skillId })
          } else setPreview(saved)
        } : undefined} preview={preview} file={selection?.kind === 'file' ? selectedFile : undefined} onOpen={showItemInFolder} t={t} />

        {!selection && <div className="ui-empty-state">{t('settings.select_skill_tree_item')}</div>}
      </div>
      {creating && <PackageFileEditDialog preview={creating.preview} savedContent="" onClose={() => setCreating(undefined)} onSave={async update => {
        const id = await window.gale.skills.create(creating.rootId, update.content, creating.preview.resolvedPath!)
        void Promise.resolve().then(onRefresh).catch(reason => notice.error(`${t('chat.failed_load_skill')}: ${String(reason)}`))
        setSelection({ kind: 'skill', skillId: id })
        setExpanded(current => new Set([...current, `root:${creating.rootId}`]))
        clearPreview()
      }} />}
    </section>
  )
}
