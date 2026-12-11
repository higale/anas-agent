import { PluginsSettings } from './PluginsSettings'
import { expertPluginsApi } from '../plugins/PluginApi'
import { pluginResourceRef } from '@shared/pluginTools'
import type { PluginSummary } from '@shared/plugins'
import { ResourceIdentityFields, ResourceNameEditor } from '../ResourceIdentityFields'
import { type ResourceDirectoryUpdate } from '@shared/resourceIdentity'
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { Folder, ListTree, Pencil } from 'lucide-react'
import { ExpertIcon } from '../ExpertIcon'
import { IconField } from '../icons/IconField'
import { IconPreview } from '../icons/IconPreview'
import { isExpertSaveConflict, type ExpertRootSummary } from '@shared/expertPackages'
import type { PackageFileNode, PackageFilePreview } from '@shared/packageFiles'
import { PackageActions } from './PackageActions'
import { PackageList, PackageTreeRoot, PackageTreeItem, PackageFileTree, PackageFileViewer, packageNodeKey } from './PackageTree'
import { useTranslation } from 'react-i18next'
import type { AppConfigSnapshot, McpToolStatus, RuntimeToolStatus, SkillSnapshot } from '@shared/types'
import { emptyExpertCapabilities, maxExpertPromptLength, type Expert } from '@shared/expert'
import { CapabilityEditor } from '../CapabilityEditor'
import { SegmentedControl } from '../SegmentedControl'
import { expertDefaultLoadModes } from '@shared/expert'
import { CheckboxButton } from '../CheckboxButton'
import { CommitTextarea } from '../CommitTextField'
import { ConfirmDialog } from '../dialogs/ConfirmDialog'
import { notice } from '../notice'
import { expertDefinitionKey as definitionKey, expertCatalogKey as catalogKey, type ExpertSettingsState } from './useExpertSettingsState'
import { UI_TEXTAREA_ROWS_COMPACT } from '../uiConstants'
import { SettingsSelectionActions } from './SettingsListActions'
import { SettingsAvailabilityBadge } from './SettingsAvailabilityBadge'
import { usePackageResourceCatalogs } from '../usePackageResourceCatalogs'
import { useResourceCatalogs } from '../useResourceCatalogs'
import { useScrollReset } from '../useScrollReset'
import { ExpertMcpSettings } from './ExpertMcpSettings'
import { validateExpertMcpServers, type ExpertMcpServer } from '@shared/expertMcp'
import { PackageCapabilityPanel } from '../PackageCapabilityPanel'
import { PackageFileEditDialog } from './PackageFileEditDialog'
import { CustomToolEditor } from './CustomToolEditor'
import { ToolParameters } from './ToolParameters'
import { ExpertExternalReferenceEditor } from './ExpertExternalReferenceEditor'
import { serializeToolManifest, type CustomToolDefinition } from '@shared/customTools'
import { buildMcpPayload, emptyMcpDraft, nextMcpServerId } from '../mcp/mcpDraft'
import { PlatformValueDisplay } from '../PlatformValueEditor'
import { errorDetail } from '@shared/recovery'
import { PackageLoadErrors, UnavailablePackageItems, packageRelativePath } from './PackageLoadErrors'

type Selection = { kind: 'unavailable'; path: string } | { kind: 'plugins'; id: string; pluginId?: string } | { kind: 'all' } | { kind: 'expert' | 'root'; id: string } | { kind: 'file'; id: string; file: PackageFileNode } | { kind: 'mcp'; id: string; serverId?: string } | { kind: 'resources'; id: string; resourceKind: 'skill' | 'tool'; entry?: string } | { kind: 'reference'; id: string; index: number } | { kind: 'files'; id: string }

export function ExpertSettings({ actionsTarget, sectionClass, config, state }: {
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
  const [privatePlugins, setPrivatePlugins] = useState<Record<string, PluginSummary[]>>({})
  const [pluginErrors, setPluginErrors] = useState<Record<string, string | undefined>>({})
  const pluginRequests = useRef(new Map<string, number>())
  const pluginEpoch = useRef({ version: 0 })
  const [pluginActionsTarget, setPluginActionsTarget] = useState<HTMLDivElement | null>(null)
  const pluginExpertId = selection.kind === 'plugins' ? selection.id : undefined
  const pluginApi = useMemo(() => pluginExpertId ? expertPluginsApi(pluginExpertId) : undefined, [pluginExpertId])
  async function refreshPlugins(id: string) {
    const request = (pluginRequests.current.get(id) ?? 0) + 1, epoch = pluginEpoch.current.version
    pluginRequests.current.set(id, request)
    const current = () => epoch === pluginEpoch.current.version && pluginRequests.current.get(id) === request
    try {
      const plugins = await expertPluginsApi(id).list()
      if (!current()) return
      setPrivatePlugins(current => ({ ...current, [id]: plugins }))
      setPluginErrors(current => ({ ...current, [id]: undefined }))
    } catch (reason) { if (current()) setPluginErrors(current => ({ ...current, [id]: errorDetail(reason) })) }
  }
  const refreshVisiblePlugins = useEffectEvent(() => {
    for (const expert of saved) if (expert.directory) void refreshPlugins(expert.id)
  })
  useEffect(() => window.gale.plugins.onChanged(refreshVisiblePlugins), [])
  const [roots, setRoots] = useState<ExpertRootSummary[]>([])
  const [preview, setPreview] = useState<PackageFilePreview>()
  const [resourceReadError, setResourceReadError] = useState<string>()
  const [children, setChildren] = useState<Record<string, PackageFileNode[]>>({})
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['root:user']))
  const busy = working || savingDirectory
  const rootsRequest = useRef(0)
  const fileRequest = useRef(0)
  const viewRequest = useRef(0)
  const [removingRoot, setRemovingRoot] = useState<ExpertRootSummary>()
  const [removing, setRemoving] = useState<Expert>()
  const [removingMcp, setRemovingMcp] = useState<{ expert: Expert; server: ExpertMcpServer }>()
  const [discardingEdits, setDiscardingEdits] = useState(false)
  const [skillCatalogRevision, setSkillCatalogRevision] = useState(0)
  const [toolCatalogRevision, setToolCatalogRevision] = useState(0)
  const [mcpRevision, setMcpRevision] = useState(0)
  const [editingResource, setEditingResource] = useState<{ id: string; kind: 'skill' | 'tool'; entry?: string; preview?: PackageFilePreview; tool?: CustomToolDefinition }>()
  const [editingPackageFile, setEditingPackageFile] = useState<{ id: string; preview: PackageFilePreview }>()
  const [removingResource, setRemovingResource] = useState<{ id: string; kind: 'skill' | 'tool'; entry: string; preview?: PackageFilePreview }>()
  const noticeId = 'settings-expert'
  const report = (reason: unknown) => notice.error(`${t('expert.operation_failed')}: ${String(reason)}`, { id: 'settings-expert-operation' })
  const reportCatalogError = useEffectEvent(report)
  const saved = config.experts ?? []
  const packageDirectories = JSON.stringify(saved.map(item => [item.id, item.directory]))
  const packageCatalogs = usePackageResourceCatalogs(saved, `${skillCatalogRevision}:${toolCatalogRevision}`, id => window.gale.experts.resources(id))
  const mcpCatalog = useResourceCatalogs(saved.filter(item => item.directory && item.mcpServers?.length).map(item => ({ id: item.id,
    scope: item.directory!, key: JSON.stringify([item.mcpServers, mcpRevision]) })), id => window.gale.experts.mcpStatus(id))
  useEffect(() => window.gale.experts.onMcpStatusChanged(() => setMcpRevision(value => value + 1)), [])
  const mcpFailed = (id: string, serverId?: string) => Boolean(mcpCatalog.get(id).error || mcpCatalog.get(id).value?.errors.some(issue => !serverId || issue.id === serverId)
    || mcpCatalog.get(id).value?.servers.some(server => (!serverId || server.id === serverId) && ['failed', 'degraded'].includes(server.state)))
  useEffect(() => {
    const epoch = pluginEpoch.current
    epoch.version++
    setPrivatePlugins({}); setPluginErrors({})
    refreshVisiblePlugins()
    return () => { epoch.version++ }
  }, [packageDirectories, skillCatalogRevision, toolCatalogRevision])
  const pluginFailed = (id: string) => Boolean(pluginErrors[id] || privatePlugins[id]?.some(plugin => plugin.error || plugin.backendError || plugin.loadErrors?.length))
  const packageErrors = [...roots.flatMap(root => root.errors), ...packageCatalogs.errors, ...saved.flatMap(expert => [
    ...(pluginErrors[expert.id] && expert.directory ? [{ path: `${expert.directory}/plugins`, message: pluginErrors[expert.id]! }] : []),
    ...(privatePlugins[expert.id] ?? []).flatMap(plugin => [...plugin.loadErrors ?? [],
      ...(plugin.error && plugin.directory ? [{ path: plugin.errorPath ?? plugin.directory, message: plugin.error }] : [])])
  ].map(issue => ({ ...issue, packageId: expert.id })))]
  const expertFailed = (id: string) => packageErrors.some(issue => issue.packageId === id) || pluginFailed(id) || mcpFailed(id)
  const rootFailed = (root: ExpertRootSummary) => !root.available || Boolean(root.errors.length) || root.expertIds.some(expertFailed)
  const selected = selection.kind === 'expert' ? state.selected : undefined
  const mcpExpert = selection.kind === 'mcp' && state.selected?.id === selection.id ? state.selected : undefined
  const resourceSelection = selection.kind === 'resources' ? selection : undefined
  const resourceExpert = 'id' in selection && (resourceSelection || selection.kind === 'reference') && state.selected?.id === selection.id ? state.selected : undefined
  const reference = selection.kind === 'reference' ? resourceExpert?.externalReferences?.[selection.index] : undefined
  const resourceKind = resourceSelection?.resourceKind ?? reference?.kind
  const mcpServers = mcpExpert?.mcpServers ?? []
  const mcpIndex = selection.kind === 'mcp' ? mcpServers.findIndex(server => server.id === selection.serverId) : -1
  const selectedMcp = mcpServers[mcpIndex]
  const rootId = selection.kind === 'root' ? selection.id : undefined
  const fileSelection = selection.kind === 'file' ? selection : undefined
  const detailRef = useScrollReset(JSON.stringify([selection.kind,
    selection.kind === 'expert' ? selected?.key : 'id' in selection ? selection.id : undefined, fileSelection?.file.relativePath,
    selection.kind === 'mcp' ? selectedMcp?.key ?? selection.serverId : selection.kind === 'unavailable' ? selection.path : undefined]))
  const currentRoot = roots.find(root => root.id === rootId)
  const selectedErrors = packageErrors.filter(issue => {
    if (selection.kind === 'unavailable') return !issue.packageId && issue.path === selection.path
    if (!('id' in selection) || issue.packageId !== selection.id) return false
    const expert = entries.find(item => item.id === selection.id)
    const path = packageRelativePath(expert?.directory, issue.path)
    if (selection.kind === 'expert') return path === 'EXPERT.json'
    if (selection.kind === 'file') return path === selection.file.relativePath.replaceAll('\\', '/')
    if (selection.kind === 'mcp') return !selection.serverId && path === 'mcps/mcps.json'
    return selection.kind === 'resources' && !selection.entry && (path === `${selection.resourceKind}s` || issue.path === expert?.directory)
  })
  const editableErrorPaths = selectedErrors.filter(issue => /(?:^|[\\/])(?:EXPERT\.json|mcps\.json)$/.test(issue.path)).map(issue => issue.path)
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
    fileRequest.current++; viewRequest.current++
    setSelection(next); setPreview(undefined); setResourceReadError(undefined)
    if ('id' in next && next.kind !== 'root') setEditingId(next.id)
  }
  function selectExpert(id: string) { select({ kind: 'expert', id }) }
  function selectMcp(id: string, serverId?: string) {
    select({ kind: 'mcp', id, serverId })
    setExpanded(current => new Set([...current, `expert:${id}`, `mcps:${id}`]))
  }
  async function flushEdits() { await edits.waitForIdle(); if (failed.current) throw new Error(t('expert.save_failed')) }
  function addMcp() {
    if (!mcpExpert || mcpServers.length >= 100) return
    const draft = { ...emptyMcpDraft(t), id: nextMcpServerId(mcpServers) }
    update(mcpExpert.id, { mcpServers: validateExpertMcpServers([...mcpServers, buildMcpPayload(draft)]) })
    selectMcp(mcpExpert.id, draft.id)
  }
  function moveMcp(direction: -1 | 1) {
    if (!mcpExpert || mcpIndex < 0 || mcpIndex + direction < 0 || mcpIndex + direction >= mcpServers.length) return
    const next = [...mcpServers]
    next.splice(mcpIndex + direction, 0, ...next.splice(mcpIndex, 1))
    update(mcpExpert.id, { mcpServers: next })
  }
  async function deleteMcp() {
    if (!removingMcp || busyRef.current) return
    busyRef.current = true; setBusy(true)
    try {
      await flushEdits()
      await window.gale.experts.setMcpRunning(removingMcp.expert.id, removingMcp.server.id, false)
      const current = entriesRef.current.find(item => item.id === removingMcp.expert.id)
      if (!current) throw new Error(t('expert.save_conflict'))
      update(current.id, { mcpServers: current.mcpServers?.filter(server => server.id !== removingMcp.server.id) })
      await flushEdits()
      selectMcp(current.id)
    } catch (reason) { report(reason) }
    finally { busyRef.current = false; setBusy(false) }
  }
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
    viewRequest.current++
    setSelection({ kind: 'file', id, file }); setPreview(undefined)
    try {
      const result = await window.gale.experts.readFile(id, file.relativePath)
      if (request === fileRequest.current) setPreview(result)
    } catch (reason) { if (request === fileRequest.current) report(reason) }
  }
  async function editErrorFile(path: string) {
    if (!('id' in selection)) return
    const id = selection.id, expert = entries.find(item => item.id === id)
    const relative = packageRelativePath(expert?.directory, path), request = viewRequest.current
    if (!relative) return
    try {
      await flushEdits()
      const preview = await window.gale.experts.readFile(id, relative)
      if (request !== viewRequest.current) return
      if (preview.editable && preview.kind === 'text' && preview.revision) setEditingPackageFile({ id, preview })
      else await window.gale.files.showItemInFolder(path)
    } catch (reason) { report(reason) }
  }
  async function mutate(action: () => Promise<unknown>) {
    if (busyRef.current) return
    fileRequest.current++; viewRequest.current++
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
    viewRequest.current++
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
  const packageCatalog = packageCatalogs.get(resourceExpert?.id ?? '')
  const selectedTool = resourceSelection?.resourceKind === 'tool' ? packageCatalog.value?.tools.find(tool => tool.directory.replaceAll('\\', '/').split('/').at(-1) === resourceSelection.entry) : undefined
  const selectedSkill = resourceSelection?.resourceKind === 'skill' ? packageCatalog.value?.skills.skills.find(skill => skill.relativePath === resourceSelection.entry) : undefined
  const resourceErrorPath = selectedSkill?.dirPath ?? selectedTool?.directory ?? resourceExpert?.directory
  const skillIssue = selectedSkill?.loadError
  const skillIssueText = skillIssue ? t(`settings.skill_issue_${skillIssue.code}`, { name: skillIssue.name ?? '', expected: skillIssue.expected ?? '' }) : undefined
  useEffect(() => {
    if (!resourceSelection?.entry || packageCatalog.stale || !packageCatalog.value) return
    if (resourceSelection.resourceKind === 'skill' ? selectedSkill : selectedTool) return
    fileRequest.current++; viewRequest.current++
    setSelection({ ...resourceSelection, entry: undefined }); setPreview(undefined); setResourceReadError(undefined)
  }, [resourceSelection, packageCatalog.stale, packageCatalog.value, selectedSkill, selectedTool])
  async function selectResource(id: string, resourceKind: 'skill' | 'tool', entry?: string) {
    select({ kind: 'resources', id, resourceKind, entry })
    if (!entry) return
    const request = fileRequest.current
    try {
      const file = await window.gale.experts.readFile(id, `${resourceKind}s/${entry}/${resourceKind === 'skill' ? 'SKILL.md' : 'TOOL.json'}`)
      if (fileRequest.current === request) setPreview(file)
    } catch (reason) {
      if (fileRequest.current === request) {
        setResourceReadError(errorDetail(reason))
        if (resourceKind === 'skill') setSkillCatalogRevision(value => value + 1)
        else setToolCatalogRevision(value => value + 1)
      }
    }
  }
  async function resourceWrite<T>(id: string, action: () => Promise<T>): Promise<T> {
    if (busyRef.current) throw new Error(t('expert.save_failed'))
    busyRef.current = true; setBusy(true)
    try {
      await flushEdits()
      const result = await action()
      try {
        const before = catalogKey(configRef.current.experts), request = ++rootsRequest.current
        const [config, directories] = await Promise.all([window.gale.config.get(), window.gale.experts.roots()])
        const refreshed = mergeRefreshedCatalog(config, before)
        if (editorBaseline.current?.id === id) editorBaseline.current = undefined
        publishCatalog(refreshed)
        if (request === rootsRequest.current) setRoots(directories)
      } catch { notice.error(t('expert.refresh_failed'), { id: noticeId }) }
      setChildren({}); setSkillCatalogRevision(value => value + 1); setToolCatalogRevision(value => value + 1)
      return result
    } finally { busyRef.current = false; setBusy(false) }
  }
  async function createResource() {
    if (!resourceExpert || !resourceKind) return
    const request = viewRequest.current
    try {
      await flushEdits()
      const preview = resourceKind === 'skill' ? await window.gale.experts.newSkillDraft(resourceExpert.id) : undefined
      if (request === viewRequest.current) setEditingResource({ id: resourceExpert.id, kind: resourceKind, preview })
    } catch (reason) { if (request === viewRequest.current) report(reason) }
  }
  async function saveResourceContent(target: { id: string; kind: 'skill' | 'tool'; entry?: string }, content: string, opening?: PackageFilePreview) {
    const path = await resourceWrite(target.id, () => window.gale.experts.saveResource(target.id, target.kind, target.entry, content,
      opening?.revision ? { content, revision: opening.revision, resolvedPath: opening.resolvedPath } : undefined))
    await selectResource(target.id, target.kind, path.split('/')[1])
  }
  function addReference() {
    if (!resourceExpert || !resourceKind) return
    const references = resourceExpert.externalReferences ?? []
    update(resourceExpert.id, { externalReferences: [...references, { name: t('expert.external_reference'), kind: resourceKind, path: '' }] })
    select({ kind: 'reference', id: resourceExpert.id, index: references.length })
    setExpanded(current => new Set([...current, `${resourceKind}s:${resourceExpert.id}`]))
  }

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
        enabled: false, capabilities: emptyExpertCapabilities() }, null, source)
      verifyAcknowledgement({ expert: result, previousId: name, before })
      acknowledge(result)
      selectExpert(result.id)
    })
  }
  function move(direction: -1 | 1) {
    if (currentRoot?.kind === 'external') void mutate(() => window.gale.experts.updateDirectory(currentRoot.id, { direction }))
    else if (!rootId && !fileSelection && selected) void mutate(() => window.gale.experts.move(selected.id, direction))
  }
  async function refresh(discard = false) {
    if (busyRef.current) return
    viewRequest.current++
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
        setMcpRevision(value => value + 1)
        if (resourceSelection?.entry) await selectResource(resourceSelection.id, resourceSelection.resourceKind, resourceSelection.entry)
      }
    } catch { notice.error(t('expert.refresh_failed'), { id: noticeId }) }
    finally { busyRef.current = false; setBusy(false) }
  }

  function renderExpert(item: Expert, showSource = false) {
    const source = roots.find(root => root.expertIds.includes(item.id))
    const isExpanded = expanded.has(`expert:${item.id}`)
    return <PackageTreeItem key={item.id} name={item.name} identifier={item.id} depth={1} icon={<IconPreview value={item.iconChoice} fallback={<ExpertIcon size={14} />} size={14} />} selected={selected?.id === item.id}
      status={<SettingsAvailabilityBadge disabled={!item.enabled} error={expertFailed(item.id)} />} badge={showSource && source ? rootLabel(source) : undefined}
      expanded={isExpanded} expandLabel={t(isExpanded ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: item.name })}
      onSelect={() => selectExpert(item.id)} onExpand={() => toggle(`expert:${item.id}`)}>
      <ExpertResourceTree expert={item} selection={selection} expanded={expanded} catalog={packageCatalogs.get(item.id)}
        onToggle={toggle} onSelect={(kind, entry) => void selectResource(item.id, kind, entry)}
        onReference={index => select({ kind: 'reference', id: item.id, index })} />
      <PackageTreeItem name={t('expert.mcp_services')} depth={2} icon={<Folder size={14} />} badge={String(item.mcpServers?.length ?? 0)}
        status={<SettingsAvailabilityBadge disabled={false} error={mcpFailed(item.id) || source?.errors.some(error => error.packageId === item.id && packageRelativePath(item.directory, error.path) === 'mcps/mcps.json')} />}
        selected={selection.kind === 'mcp' && selection.id === item.id && !selection.serverId} expanded={expanded.has(`mcps:${item.id}`)}
        expandLabel={t(expanded.has(`mcps:${item.id}`) ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: t('expert.mcp_services') })}
        onExpand={() => toggle(`mcps:${item.id}`)} onSelect={() => selectMcp(item.id)}>
        {item.mcpServers?.map(server => <PackageTreeItem key={server.key ?? server.id} name={server.name || server.id} identifier={server.id} depth={3}
          selected={selection.kind === 'mcp' && selection.id === item.id && selection.serverId === server.id}
          status={<SettingsAvailabilityBadge disabled={!server.enabled} error={mcpFailed(item.id, server.id)} />} onSelect={() => selectMcp(item.id, server.id)} />)}
      </PackageTreeItem>
      <PackageTreeItem name={t('expert.package_plugins')} depth={2} icon={<Folder size={14} />}
        status={<SettingsAvailabilityBadge disabled={false} error={pluginFailed(item.id)} />}
        badge={privatePlugins[item.id] ? String(privatePlugins[item.id].length) : undefined}
        selected={selection.kind === 'plugins' && selection.id === item.id && !selection.pluginId} expanded={expanded.has(`plugins:${item.id}`)}
        expandLabel={t(expanded.has(`plugins:${item.id}`) ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: t('expert.package_plugins') })}
        onExpand={() => { toggle(`plugins:${item.id}`); void refreshPlugins(item.id) }}
        onSelect={() => { select({ kind: 'plugins', id: item.id }); void refreshPlugins(item.id) }}>
        {privatePlugins[item.id]?.map(plugin => <PackageTreeItem key={plugin.id} name={plugin.manifest?.name ?? plugin.id} identifier={plugin.id} depth={3}
          selected={selection.kind === 'plugins' && selection.id === item.id && selection.pluginId === plugin.id}
          status={<SettingsAvailabilityBadge disabled={!plugin.enabled} error={Boolean(plugin.error || plugin.backendError || plugin.loadErrors?.length)} />}
          onSelect={() => { select({ kind: 'plugins', id: item.id, pluginId: plugin.id }); void refreshPlugins(item.id) }} />)}
      </PackageTreeItem>
      <PackageTreeItem name={t('expert.package_files')} depth={2} icon={<Folder size={14} />} expanded={expanded.has(`files:${packageNodeKey(item.id)}`)}
        status={<SettingsAvailabilityBadge disabled={false} error={packageErrors.some(issue => issue.packageId === item.id)} />}
        selected={selection.kind === 'files' && selection.id === item.id}
        expandLabel={t(expanded.has(`files:${packageNodeKey(item.id)}`) ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: t('expert.package_files') })}
        onExpand={() => void expandFiles(item.id)} onSelect={() => { select({ kind: 'files', id: item.id }); if (!expanded.has(`files:${packageNodeKey(item.id)}`)) void expandFiles(item.id) }}>
      <PackageFileTree packageId={item.id} childrenByKey={children} expanded={expanded} depth={3}
        errorPaths={packageErrors.filter(error => error.packageId === item.id).map(error => error.path)}
        selectedPath={fileSelection?.id === item.id ? fileSelection.file.relativePath : undefined} onSelect={file => void selectFile(item.id, file)} />
      </PackageTreeItem>
    </PackageTreeItem>
  }

  return <section className={sectionClass} aria-label={t('expert.title')}>
    <PackageActions resource={resourceKind ?? "expert"} destination={resourceExpert ? resourceExpert.name : actionRoot ? rootLabel(actionRoot) : undefined} target={actionsTarget} disabled={working} pending={savingDirectory}
      importLabel={t(resourceKind === 'skill' ? 'settings.import_skill' : resourceKind === 'tool' ? 'custom_tools.import' : 'expert.import')} onImport={() => { if (resourceExpert && resourceKind) { void resourceWrite(resourceExpert.id, () => window.gale.experts.importResources(resourceExpert.id, resourceKind)).then(result => {
        if (result.status === 'completed' && result.failures.length) notice.error(t('expert.import_partial', { names: result.names.join(', ') || '—' }), { description: result.failures.map(item => `${item.name}: ${item.error}`).join('\n') })
      }).catch(report); return } const source = actionRoot && { id: actionRoot.id, path: actionRoot.path }; if (source) void mutate(() => window.gale.experts.import(source)) }}
      addDirectory={selection.kind === 'mcp' || selection.kind === 'plugins' ? undefined : { label: t(resourceExpert ? 'expert.add_external_reference' : 'settings.add_skill_directory'), onClick: resourceExpert ? addReference : () => void mutate(() => window.gale.experts.addDirectory()) }} />
    <div className="ui-list-pane">
      {selection.kind === 'plugins' ? <div ref={setPluginActionsTarget} /> : <SettingsSelectionActions disabled={working} pending={savingDirectory} refreshLabel={t('common.refresh')} onRefresh={() => void refresh()}
        create={resourceExpert ? { label: t(resourceKind === 'skill' ? 'settings.new_skill' : 'custom_tools.add'), onClick: () => void createResource() } : selection.kind === 'mcp' ? { label: t('settings.new_mcp_server'), onClick: addMcp, disabled: !mcpExpert || mcpServers.length >= 100 } : { label: t('expert.new'), onClick: add, disabled: !actionRoot,
          tooltip: actionRoot ? t('settings.package_new_hint', { resource: t('settings.package_kind_expert'), destination: rootLabel(actionRoot) }) : t('settings.package_select_directory') }}
        moveUpLabel={t('common.move_up')} moveDownLabel={t('common.move_down')} deleteLabel={resourceExpert ? t(reference ? 'common.remove' : 'common.delete') : selection.kind === 'mcp' ? t('settings.delete_mcp_server') : rootId ? t('settings.remove_skill_directory') : t('expert.delete')} targetName={reference?.name ?? resourceSelection?.entry ?? selectedMcp?.name ?? currentRoot?.name ?? selected?.name}
        onMoveUp={selection.kind === 'mcp' ? mcpIndex > 0 ? () => moveMcp(-1) : undefined : (rootId ? rootIndex > 0 : !fileSelection && selectedIndex > 0) ? () => move(-1) : undefined}
        onMoveDown={selection.kind === 'mcp' ? mcpIndex >= 0 && mcpIndex < mcpServers.length - 1 ? () => moveMcp(1) : undefined : (rootId ? rootIndex >= 0 && rootIndex < externalRoots.length - 1 : !fileSelection && selectedIndex >= 0 && selectedIndex < siblings.length - 1) ? () => move(1) : undefined}
        onDelete={reference && selection.kind === 'reference' && resourceExpert ? () => { update(resourceExpert.id, { externalReferences: resourceExpert.externalReferences?.filter((_item, index) => index !== selection.index) }); void selectResource(resourceExpert.id, reference.kind) } : resourceSelection?.entry && (preview || resourceReadError) ? () => setRemovingResource({ id: resourceSelection.id, kind: resourceSelection.resourceKind, entry: resourceSelection.entry!, preview }) : mcpExpert && selectedMcp ? () => setRemovingMcp({ expert: mcpExpert, server: selectedMcp }) : currentRoot?.kind === 'external' ? () => setRemovingRoot(currentRoot) : !rootId && !fileSelection && selected ? () => setRemoving(selected) : undefined} />}
      <div className="ui-scroll-list settings-skill-tree" inert={busy}>
        <PackageTreeRoot name={t('expert.group_all')} count={entries.length} icon={<ListTree size={15} />} error={roots.some(rootFailed) || entries.some(item => expertFailed(item.id))}
          expanded={expanded.has('all')} selected={selection.kind === 'all'}
          expandLabel={t(expanded.has('all') ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: t('expert.group_all') })}
          onExpand={() => toggle('all')} onSelect={() => select({ kind: 'all' })}>
          {sortedEntries.map(item => renderExpert(item, true))}
        </PackageTreeRoot>
        {roots.map(root => <PackageTreeRoot key={root.id} source={root.kind} name={rootLabel(root)}
          error={rootFailed(root)}
          count={root.expertIds.length} expanded={expanded.has(`root:${root.id}`)} selected={rootId === root.id}
          expandLabel={t(expanded.has(`root:${root.id}`) ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: rootLabel(root) })}
          onExpand={() => toggle(`root:${root.id}`)} onSelect={() => select({ kind: 'root', id: root.id })}>
          {entries.filter(item => root.expertIds.includes(item.id)).map(item => renderExpert(item))}
          <UnavailablePackageItems errors={root.errors} rootPath={root.path} selectedPath={selection.kind === 'unavailable' ? selection.path : undefined} onSelect={path => select({ kind: 'unavailable', path })} />
        </PackageTreeRoot>)}
      </div>
    </div>
    <div className="ui-editor settings-skill-viewer" inert={working} ref={detailRef}>
      <PackageLoadErrors errors={selectedErrors} editablePaths={selection.kind === 'file' ? [] : editableErrorPaths} onEdit={path => void editErrorFile(path)} manual={selection.kind === 'unavailable'} />
      {selection.kind === 'plugins' && pluginApi ? <PluginsSettings key={selection.id} embedded className="ui-form-section" api={pluginApi}
        plugins={privatePlugins[selection.id] ?? []} error={pluginErrors[selection.id]} selection={selection.pluginId} actionsTarget={pluginActionsTarget}
        onSelect={pluginId => { select({ kind: 'plugins', id: selection.id, pluginId }); setExpanded(current => new Set([...current, `plugins:${selection.id}`])) }}
        onRefresh={() => refreshPlugins(selection.id)}
        onUpdateSkillAvailability={async (ids, update) => {
          await flushEdits()
          for (const id of Array.isArray(ids) ? ids : [ids]) for (const plugin of privatePlugins[selection.id] ?? []) {
            const skill = plugin.manifest?.skills?.find(item => pluginResourceRef(plugin, 'skill', item.id) === id)
            if (skill) await pluginApi.setSkillUse(plugin.id, skill.id, update)
          }
          await refreshPlugins(selection.id)
        }} />
      : reference && resourceExpert && selection.kind === 'reference' ? <ExpertExternalReferenceEditor key={`${resourceExpert.key}:${selection.index}:${editorRevision}`} value={reference} disabled={busy}
        onChange={value => update(resourceExpert.id, { externalReferences: resourceExpert.externalReferences?.map((item, index) => index === selection.index ? value : item) })} />
      : resourceSelection && resourceExpert ? <>
        {packageCatalog.failed && <div role="alert"><span>{t('expert.operation_failed')}</span><button type="button" className="ui-button" disabled={busy} onClick={packageCatalog.retry}>{t('common.retry')}</button></div>}
        <fieldset className="ui-form-section" disabled={busy || packageCatalog.stale}>
        {resourceSelection.entry && (selectedSkill || selectedTool) ? <>
          {resourceReadError && resourceErrorPath ? <PackageLoadErrors errors={[{ path: resourceErrorPath,
            message: skillIssue ? [skillIssueText, skillIssue.detail].filter(Boolean).join(' ') : selectedTool?.error
              ? [t(`custom_tools.load_error_${selectedTool.error.code}`), selectedTool.error.detail].filter(Boolean).join(' ') : resourceReadError }]} /> :
          resourceSelection.resourceKind === 'tool' ? <>
            {selectedTool?.error && !selectedTool.definition ? <>
              {preview && <p role="alert" className="ui-note ui-note-danger">{t(`custom_tools.load_error_${selectedTool.error.code}`)} {selectedTool.error.detail}</p>}
              <PackageFileViewer preview={preview} t={t} onOpen={async path => { await window.gale.files.showItemInFolder(path) }}
                onSave={async change => saveResourceContent({ id: resourceExpert.id, kind: 'tool', entry: resourceSelection.entry }, change.content, preview)} />
              {!preview && <PackageLoadErrors errors={[{ path: selectedTool.directory, message: selectedTool.error.detail ?? t(`custom_tools.load_error_${selectedTool.error.code}`) }]} manual />}
            </> : <><div className="settings-detail-heading ui-toolbar ui-toolbar-between"><strong>{selectedTool?.name ?? resourceSelection.entry}</strong>
              <button type="button" className="ui-icon-button" aria-label={t('custom_tools.edit_information')} disabled={!selectedTool?.definition || !preview}
                onClick={() => setEditingResource({ id: resourceExpert.id, kind: 'tool', entry: resourceSelection.entry, preview, tool: selectedTool?.definition })}><Pencil size={14} /></button></div>
            <p>{selectedTool?.description}</p>
            {selectedTool?.error && <p role="alert" className="ui-note ui-note-danger">{t(`custom_tools.load_error_${selectedTool.error.code}`)} {selectedTool.error.detail}</p>}
            {selectedTool?.definition && <><PlatformValueDisplay value={selectedTool.definition.command} /><ToolParameters value={JSON.stringify(selectedTool.definition.inputSchema, null, 2)}
              onEdit={() => setEditingResource({ id: resourceExpert.id, kind: 'tool', entry: resourceSelection.entry, preview, tool: selectedTool.definition })} /></>}</>}
          </> : <>
            {preview && skillIssue && <p role="alert" className="ui-note ui-note-danger">{skillIssueText} {skillIssue.detail}</p>}
            <PackageFileViewer preview={preview} t={t} onOpen={async path => { await window.gale.files.showItemInFolder(path) }}
              onSave={async change => saveResourceContent({ id: resourceExpert.id, kind: 'skill', entry: resourceSelection.entry }, change.content, preview)} />
            {!preview && selectedSkill?.loadError && <PackageLoadErrors errors={[{ path: selectedSkill.dirPath, message: [skillIssueText, skillIssue?.detail].filter(Boolean).join(' ') }]} manual />}
          </>}
        </> : <>
          {packageCatalog.value && <PackageCapabilityPanel kind={resourceSelection.resourceKind} open resources={packageCatalog.value} value={resourceExpert.capabilities}
            skillSources={resourceExpert.packageSkillSource ? [`expert:${resourceExpert.key}:skill:${resourceExpert.packageSkillSource.id}`] : []}
            toolSources={resourceExpert.packageToolSource ? [`expert:${resourceExpert.key}:tool:${resourceExpert.packageToolSource.id}`] : []}
            onChange={capabilities => update(resourceExpert.id, { capabilities })} />}
          <small className="ui-field-hint">{t('expert.package_resources_hint')}</small>
        </>}
      </fieldset></> : selection.kind === 'files' ? <div className="settings-detail-heading"><strong>{t('expert.package_files')}</strong><small>{t('expert.package_files_hint')}</small></div>
      : mcpExpert ? selectedMcp ? <ExpertMcpSettings key={`${mcpExpert.key}:${editorRevision}`} expert={mcpExpert} serverId={selectedMcp.id} disabled={busy} revision={mcpRevision}
        onChange={mcpServers => update(mcpExpert.id, { mcpServers })} onSelect={id => selectMcp(mcpExpert.id, id)} onFlush={flushEdits} /> : <>
        <div className="settings-detail-heading"><strong>{t('expert.mcp_services')}</strong><small>{t('expert.mcp_services_hint')}</small></div>
        {mcpCatalog.get(mcpExpert.id).error && <PackageLoadErrors errors={[{ path: `${mcpExpert.directory}/mcps/mcps.json`, message: mcpCatalog.get(mcpExpert.id).error! }]} />}
        <PackageList label={t('expert.mcp_services')} emptyLabel={t('settings.no_mcp_servers_configured')} disabled={busy}
          items={mcpServers.map(server => ({ id: server.id, name: server.name || server.id, detail: server.type.toUpperCase(), status: <SettingsAvailabilityBadge disabled={!server.enabled} error={mcpFailed(mcpExpert.id, server.id)} /> }))}
          onSelect={id => selectMcp(mcpExpert.id, id)} />
      </> : fileSelection ? <PackageFileViewer onOpen={async path => { await window.gale.files.showItemInFolder(path) }} preview={preview} file={fileSelection.file} t={t} onSave={async update => {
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
          <div>{currentRoot ? <><div className="ui-row"><ResourceNameEditor key={currentRoot.path} value={currentRoot.name} disabled={working}
            onCommit={currentRoot.kind === 'external' ? name => updateDirectory(currentRoot, { id: currentRoot.id, name }) : undefined}>
            <button type="button" className="ui-link-button" disabled={!currentRoot.available} data-tooltip={t('chat.show_in_folder')}
              onClick={() => void window.gale.files.showItemInFolder(currentRoot.path)}>{rootLabel(currentRoot)}</button>
          </ResourceNameEditor></div><small>{currentRoot.path}</small></> : <strong>{t('expert.group_all')}</strong>}</div>
        </div>
        {currentRoot?.issue && <div role="alert" className="ui-note ui-note-danger">{t(`settings.skill_root_${currentRoot.issue}`)}</div>}
        <PackageLoadErrors errors={currentRoot?.errors.filter(error => error.path === currentRoot.path) ?? []} manual />
        <PackageList label={t('expert.title')} emptyLabel={t('expert.group_empty')} onSelect={selectExpert} disabled={working} pending={savingDirectory}
          items={groupEntries.map(item => ({ id: item.id, name: item.name, description: item.description,
            icon: <IconPreview value={item.iconChoice} fallback={<ExpertIcon size={16} />} size={16} />,
            detail: selection.kind === 'all' ? item.directory : undefined, status: <SettingsAvailabilityBadge disabled={!item.enabled} error={expertFailed(item.id)} /> }))} />
      </> : selection.kind === 'unavailable' ? null : !selected ? <div className="ui-empty-state">{t('expert.empty')}</div> : <fieldset key={`${selected.id}:${editorRevision}`} className="ui-form-section" disabled={busy}>
        <div className="settings-detail-heading ui-toolbar ui-toolbar-between">
          <SegmentedControl itemWidth="content" ariaLabel={t('expert.default_mode')} value={selected.defaultLoadMode ?? 'release'}
            options={expertDefaultLoadModes.map(value => ({ value, label: t(`expert.mode_${value}`) }))}
            onChange={defaultLoadMode => update(selected.id, { defaultLoadMode })} />
          <div className="ui-push-end"><CheckboxButton label={t('settings.enabled')} checked={selected.enabled} onChange={enabled => update(selected.id, { enabled })} /></div>
        </div>
        <small className="ui-field-hint">{t('expert.default_mode_hint')}</small>
        <ResourceIdentityFields key={selected.id} value={selected} disabled={busy} onCommit={value => updateIdentity(selected.id, value)}
          icon={<IconField value={selected.iconChoice} fallback={<ExpertIcon size={32} />} disabled={busy} onChange={iconChoice => update(selected.id, { iconChoice })} />} />
        <label className="ui-field-stack"><span className="ui-field-label">{t('expert.description')}</span>
          <CommitTextarea className="ui-autosize-textarea" data-max-height="none" rows={UI_TEXTAREA_ROWS_COMPACT} maxLength={2000} preserveDirtyDraft
            value={selected.description} onCommit={description => update(selected.id, { description: description.trim() })} /></label>
        <label className="ui-field-stack"><span className="ui-field-label">{t('expert.prompt')}</span>
          <CommitTextarea className="ui-autosize-textarea" data-max-height="none" rows={UI_TEXTAREA_ROWS_COMPACT} maxLength={maxExpertPromptLength} preserveDirtyDraft
            value={selected.additionalPrompt ?? ''} onCommit={additionalPrompt => update(selected.id, { additionalPrompt })} /></label>
        <small className="ui-field-hint">{t('expert.lifetime')}</small>
        <CapabilityEditor key={selected.id} builtinOnly value={selected.capabilities} onChange={capabilities => update(selected.id, { capabilities })} />
      </fieldset>}
    </div>
    {editingPackageFile && <PackageFileEditDialog preview={editingPackageFile.preview} onClose={() => setEditingPackageFile(undefined)}
      onSave={change => resourceWrite(editingPackageFile.id, async () => { await window.gale.experts.saveFile(editingPackageFile.id, editingPackageFile.preview.relativePath, change) })} />}
    {editingResource?.kind === 'skill' && editingResource.preview && <PackageFileEditDialog preview={editingResource.preview} onClose={() => setEditingResource(undefined)}
      onSave={change => saveResourceContent(editingResource, change.content, editingResource.preview)} />}
    {editingResource?.kind === 'tool' && <CustomToolEditor tool={editingResource.tool} onClose={() => setEditingResource(undefined)}
      onSave={tool => saveResourceContent(editingResource, JSON.stringify(serializeToolManifest({ ...tool, id: tool.name }), null, 2) + '\n', editingResource.preview)} />}
    <ConfirmDialog request={removingResource ? { title: t('common.delete'), description: t('expert.delete_resource_hint', { name: removingResource.entry }), variant: 'danger',
      confirmText: t('common.delete'), onConfirm: async () => {
        const target = removingResource
        await resourceWrite(target.id, () => window.gale.experts.deleteResource(target.id, target.kind, target.entry,
          target.preview?.revision ? { content: target.preview.content ?? '', revision: target.preview.revision, resolvedPath: target.preview.resolvedPath } : { unreadable: true }))
        await selectResource(target.id, target.kind)
      } } : undefined} onClose={() => setRemovingResource(undefined)} />
    <ConfirmDialog request={removingMcp ? { title: t('settings.delete_mcp_server'), description: removingMcp.server.name, variant: 'danger',
      confirmText: t('common.delete'), onConfirm: deleteMcp } : undefined} onClose={() => setRemovingMcp(undefined)} />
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

/** Registration keys preserve identity; only the scanned catalog supplies visible resources. */
function ExpertResourceTree({ expert, selection, expanded, catalog, onToggle, onSelect, onReference }: {
  expert: Expert; selection: Selection; expanded: Set<string>; catalog: ReturnType<ReturnType<typeof usePackageResourceCatalogs>['get']>
  onToggle(key: string): void; onSelect(kind: 'skill' | 'tool', entry?: string): void; onReference(index: number): void
}) {
  const { t } = useTranslation()
  return (['skill', 'tool'] as const).map(kind => {
    const group = `${kind}s:${expert.id}`, label = t(`settings.subagent_package_${kind}s`)
    const items = kind === 'skill' ? catalog.value?.skills.skills.map(skill => ({ id: skill.id, entry: skill.relativePath, error: Boolean(skill.loadError) }))
      : catalog.value?.tools.map(tool => ({ id: tool.id, entry: tool.directory.replaceAll('\\', '/').split('/').at(-1)!, error: Boolean(tool.error) }))
    const referenceCount = expert.externalReferences?.filter(reference => reference.kind === kind).length ?? 0
    const badge = referenceCount ? `${items?.length ?? '–'} | ${referenceCount}` : items ? String(items.length) : undefined
    const selected = selection.kind === 'resources' && selection.id === expert.id && selection.resourceKind === kind ? selection : undefined
    return <PackageTreeItem key={kind} name={label} depth={2} icon={<Folder size={14} />} badge={badge}
      status={<SettingsAvailabilityBadge disabled={false} error={catalog.failed || items?.some(item => item.error) || catalog.value?.loadErrors?.some(issue => packageRelativePath(expert.directory, issue.path) === `${kind}s`)} />}
      selected={Boolean(selected && !selected.entry)} expanded={expanded.has(group)}
      expandLabel={t(expanded.has(group) ? 'settings.package_group_collapse' : 'settings.package_group_expand', { name: label })}
      onExpand={() => onToggle(group)} onSelect={() => onSelect(kind)}>
      <div inert={catalog.stale}>{items?.map(item => <PackageTreeItem key={item.id} name={item.entry} depth={3}
        status={<SettingsAvailabilityBadge disabled={false} error={item.error} />} selected={selected?.entry === item.entry}
        onSelect={() => onSelect(kind, item.entry)} />)}</div>
      {expert.externalReferences?.map((reference, index) => reference.kind !== kind ? null : <PackageTreeItem key={`reference:${index}`} name={reference.name} depth={3}
        badge={t('expert.external_reference')} selected={selection.kind === 'reference' && selection.id === expert.id && selection.index === index}
        onSelect={() => onReference(index)} />)}
    </PackageTreeItem>
  })
}
