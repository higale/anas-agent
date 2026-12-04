import { ProjectDirectoryAddButton, ProjectResourceGroup, type ProjectDirectoryControls } from './projects/ProjectResourceGroup'
import { customToolCapabilityIssue } from '@shared/customTools'
import { useTranslation } from 'react-i18next'
import { resolveToolSelection, withToolShadows, type ToolPackage, type ToolRoot, type ToolSelection } from '@shared/toolPackages'
import { CapabilitySection } from './CapabilitySection'
import { CapabilityResourceGroup } from './CapabilityResourceGroup'
import { CapabilityResourceRow } from './CapabilityResource'
import { MissingResourceGroups } from './MissingResourceGroups'
import { resourceInSources, resourceSourceMode, resourceSourcesMode, setResourceSourceMode, type ResourceSelectionMode } from '@shared/resourceSelection'

export function CustomToolSelectionEditor({ value, tools, roots = [], subagent = false, backgroundTools, disabled, selectionPending, projectTools, expertTools, excludedSources = [], onChange }: {
  value: ToolSelection; tools: readonly ToolPackage[]; roots?: readonly ToolRoot[]; subagent?: boolean
  projectTools?: ProjectDirectoryControls
  expertTools?: ProjectDirectoryControls
  selectionPending?: boolean
  backgroundTools: boolean; disabled?: boolean; onChange(value: ToolSelection): void
  excludedSources?: readonly string[]
}) {
  const { t } = useTranslation()
  const mode = value.mode ?? 'custom'
  const groupDisabled = disabled || selectionPending
  const selectionDisabled = groupDisabled || mode !== 'custom'
  const directoryControls = projectTools ?? expertTools
  const directorySource = expertTools ? 'expert' : 'project'
  const visible = tools.filter(tool => !subagent || tool.source !== 'project')
  const effective = resolveToolSelection(value, visible.filter(tool => !customToolCapabilityIssue(tool.definition, backgroundTools)), subagent, false).entries
  const items = withToolShadows(visible, effective)
  const sourceMode = (id: string) => resourceSourceMode(value, tools.find(tool => tool.id === id)?.rootId ?? id.slice(0, id.lastIndexOf(':')))
  const sourceLocked = (id: string) => mode === 'custom' && sourceMode(id) !== 'custom'
  const selected = (id: string) => mode === 'all' || (mode === 'custom' && (sourceMode(id) === 'all' || sourceMode(id) === 'custom' && value.entries.includes(id)))
  const missing = value.entries.filter(id => !resourceInSources(id, excludedSources) && !tools.some(tool => tool.id === id))
  const rootMap = new Map<string, Pick<ToolRoot, 'id' | 'name' | 'source'> & Partial<ToolRoot>>()
  for (const root of roots) if (!subagent || root.source !== 'project') rootMap.set(root.id, root)
  for (const tool of items) if (!rootMap.has(tool.rootId)) rootMap.set(tool.rootId, { id: tool.rootId, name: tool.rootName, source: tool.source })
  const activeRoots = [...rootMap.values()]
  const groups = [
    { id: 'system', label: t('settings.skill_group_system'), roots: activeRoots.filter(root => root.source === 'system') },
    { id: 'user', label: t('settings.skill_group_user'), roots: activeRoots.filter(root => root.source === 'user') },
    ...activeRoots.filter(root => root.source === 'external' || root.source === 'subagent').map(root => ({ id: root.id, label: root.name, roots: [root] })),
    { id: 'project', label: t('settings.skill_group_project'), roots: activeRoots.filter(root => root.source === 'project') },
    { id: 'expert', label: t('settings.skill_group_expert'), roots: activeRoots.filter(root => root.source === 'expert') }
  ].filter(group => group.roots.length)
  function setSelected(id: string, enabled: boolean) {
    setSelections([id], enabled)
  }
  function setSelections(ids: readonly string[], enabled: boolean, project = value.project) {
    const targets = new Set(ids.filter(id => !sourceLocked(id)))
    const retained = [...new Set([...tools.map(tool => tool.id), ...value.entries])].filter(entry => resourceInSources(entry, excludedSources) || sourceLocked(entry)
      ? value.entries.includes(entry) : !targets.has(entry) && selected(entry))
    onChange({ ...value, mode: 'custom', project, entries: enabled ? [...retained, ...targets] : retained })
  }
  const isGroupSelected = (members: readonly ToolPackage[]) => members.filter(tool => !sourceLocked(tool.id)).every(tool => !tool.definition || selected(tool.id))
  function setGroupSelected(members: readonly ToolPackage[], enabled: boolean) {
    setSelections(members.filter(tool => !enabled || tool.definition || selected(tool.id)).map(tool => tool.id), enabled)
  }
  const bulkItems = items.filter(tool => !sourceLocked(tool.id) && !(tool.source === directorySource && directoryControls?.disabled))
  const setSourceMode = (ids: readonly string[], mode: ResourceSelectionMode) => onChange(setResourceSourceMode(value, ids, mode))
  const sourceControl = (ids: string[]) => mode === 'custom' ? { value: resourceSourcesMode(value, ids), disabled: selectionDisabled,
    onChange: (mode: ResourceSelectionMode) => setSourceMode(ids, mode) } : undefined
  function setMainGroupSelected(checked: boolean) {
    const ids = [...bulkItems.filter(tool => !checked || tool.definition || selected(tool.id)).map(tool => tool.id), ...missing]
    setSelections(ids, checked, subagent ? checked : value.project)
  }
  function renderTool(tool: ToolPackage) {
    const capabilityIssue = customToolCapabilityIssue(tool.definition, backgroundTools)
    const inactiveReason = [tool.enabled === false && t('capabilities.globally_disabled'),
      tool.error && [t(`custom_tools.load_error_${tool.error.code}`), tool.error.detail].filter(Boolean).join('\n'),
      tool.shadowedBy && t('custom_tools.shadowed_by', { source: tool.shadowedBy }),
      capabilityIssue && t(capabilityIssue)].filter(Boolean).join('\n')
    return <CapabilityResourceRow key={tool.id} name={tool.name} description={tool.description} directory={tool.directory}
      inactiveReason={inactiveReason}
      label={`${tool.rootName} ${tool.name}`} enabled={selected(tool.id)}
        disabled={selectionDisabled || sourceLocked(tool.id) || (tool.source === directorySource && directoryControls?.disabled) || (!tool.definition && !selected(tool.id))} onChange={enabled => setSelected(tool.id, enabled)} />
  }
  function renderGroup(group: typeof groups[number]) {
    const members = items.filter(tool => group.roots.some(root => root.id === tool.rootId))
    const rootError = (root: typeof group.roots[number]) => root.error
      ? [root.path, t(`custom_tools.load_error_${root.error.code}`), root.error.detail].filter(Boolean).join('\n') : undefined
    return <CapabilityResourceGroup key={group.id} label={group.label} divider={group.id === 'project'}
      allSelected={isGroupSelected(members)} onSelectionChange={mode === 'custom' ? checked => setGroupSelected(members, checked) : undefined}
      selectionDisabled={selectionDisabled || !members.some(tool => !sourceLocked(tool.id))}
      sourceMode={sourceControl(group.roots.map(root => root.id))}
      inactiveReason={group.roots.length === 1 ? rootError(group.roots[0]) : undefined}
      ariaLabel={group.id === 'project' ? t('project.local_tools') : group.label} count={`${members.filter(tool => selected(tool.id)).length}/${members.length}`}>
      {group.roots.map(root => {
        const rootItems = items.filter(tool => tool.rootId === root.id)
        const content = <>
          <div className="ui-grid-auto">{rootItems.map(renderTool)}</div>
        </>
        return group.roots.length > 1
          ? <CapabilityResourceGroup key={root.id} label={root.name} ariaLabel={root.path ?? root.name} tooltip={root.path} inactiveReason={rootError(root)} count={rootItems.length}
            allSelected={isGroupSelected(rootItems)} onSelectionChange={mode === 'custom' ? checked => setGroupSelected(rootItems, checked) : undefined}
            selectionDisabled={selectionDisabled || !rootItems.some(tool => !sourceLocked(tool.id))}
            sourceMode={sourceControl([root.id])}>{content}</CapabilityResourceGroup>
          : <div key={root.id} className="ui-form-section">{content}</div>
      })}
    </CapabilityResourceGroup>
  }
  return <div className="ui-form-section ui-form-section-divided">
    <CapabilitySection label={t('custom_tools.title')} selected={[...items.map(tool => tool.id), ...missing].filter(selected).length}
      selectionDisabled={selectionDisabled || (!bulkItems.length && !missing.some(id => !sourceLocked(id)) && !subagent)}
      allSelected={isGroupSelected(bulkItems) && (!subagent || value.project)} onSelectionChange={setMainGroupSelected}
      mode={mode} disabled={groupDisabled} lockContent={false} onChange={mode => onChange({ ...value, mode })}
      actions={directoryControls && <ProjectDirectoryAddButton kind="tool" onAddDirectories={directoryControls.onAddDirectories} disabled={disabled || directoryControls.disabled} />}
      total={items.length + missing.length}
      countSuffix={subagent && (mode === 'all' || (mode === 'custom' && value.project)) && <> + {t('custom_tools.project_tools_summary')}</>}>
      <div className="ui-capability-list">
        {subagent && <CapabilityResourceRow name={t('custom_tools.project_tools')}
          label={t('custom_tools.project_tools')} enabled={mode === 'all' || (mode === 'custom' && value.project)}
            disabled={selectionDisabled} onChange={project => onChange({ ...value, mode: 'custom', project })} />}
        {groups.filter(group => group.id !== 'project' && group.id !== 'expert').map(renderGroup)}
        <MissingResourceGroups items={missing.map(id => ({ id }))} roots={[...rootMap.values()]} fallbackLabel={t('capabilities.other_tools')}
          sourceModes={Object.fromEntries(Object.entries(value.sourceModes ?? {}).filter(([id]) => !excludedSources.includes(id)))}
          onSourceModeChange={mode === 'custom' ? setSourceMode : undefined}
          isAllSelected={members => members.every(item => selected(item.id))}
          onSelectionChange={mode === 'custom' ? (members, checked) => setSelections(members.map(item => item.id).filter(id => !checked || selected(id)), checked) : undefined}
          onRemove={(members, source) => {
            const ids = new Set(members.map(item => item.id))
            onChange({ ...value, ...(source && value.sourceModes ? { sourceModes: Object.fromEntries(Object.entries(value.sourceModes).filter(([id]) => id !== source)) } : {}),
              entries: value.entries.filter(id => !ids.has(id)) })
          }}
          selectionDisabled={selectionDisabled} renderItem={({ id, name }) => <CapabilityResourceRow key={id} name={name}
            inactiveReason={t('capabilities.missing_references')} enabled={selected(id)} disabled={selectionDisabled || sourceLocked(id)} onChange={enabled => setSelected(id, enabled)} />} />
        {directoryControls && <ProjectResourceGroup kind="tool" source={directorySource} {...directoryControls} disabled={disabled || directoryControls.disabled}
          isAllSelected={isGroupSelected} onSelectionChange={mode === 'custom' ? setGroupSelected : undefined}
          sourceSelection={value} onSourceModeChange={mode === 'custom' ? setSourceMode : undefined}
          selectionDisabled={selectionDisabled}
          roots={roots.filter(root => root.source === directorySource).map(root => ({ ...root, available: !root.error,
            error: root.error ? t(`custom_tools.load_error_${root.error.code}`) : undefined
          }))} items={items.filter(tool => tool.source === directorySource)} renderItem={renderTool} />}
        {groups.filter(group => (group.id === 'project' || group.id === 'expert') && (!directoryControls || group.id !== directorySource)).map(renderGroup)}
        {selectionPending ? <small>{t('capabilities.loading')}</small>
          : !directoryControls && !groups.length && !missing.length && <small>{t('custom_tools.empty')}</small>}
      </div>
    </CapabilitySection>
  </div>
}
