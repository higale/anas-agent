import { usePlugins } from './plugins/usePlugins'
import { isPluginSkillId } from '@shared/pluginTools'
import { PluginCapabilitySelection } from './plugins/PluginCapabilitySelection'
import { setAllCustomTools, type ToolRoot } from '@shared/toolPackages'
import { SubagentSelectionEditor, type SubagentSelectionProps } from './SubagentSelectionEditor'
import { PackageCapabilityPanel } from './PackageCapabilityPanel'
import { useContext, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, Trash2 } from 'lucide-react'
import { builtinToolCatalog, runtimeToolSelectionId } from '@shared/toolRegistry'
import { normalizeCapabilityChoices, mcpServerSelection, removeEmptyMissingMcpSelections, setMcpServerEnabled, skillSelected, editableSkillSelection, setSkillEnabled, setToolSelection, toolAllowed, toolSelected, type AgentCapabilities } from '@shared/agentCapabilities'
import type { McpServerConfigDetail, McpToolStatus, RuntimeToolStatus, SkillSnapshot, SkillSummary } from '@shared/types'
import { CheckboxField } from './CheckboxField'
import { CapabilitySection } from './CapabilitySection'
import { SkillDescriptionWarning } from './SkillDescriptionWarning'
import { skillSourceGroups } from './skillSourceGroups'
import { UI_ICON_SIZE_SMALL } from './uiConstants'
import type { ProjectDirectoryControls } from './projects/ProjectResourceGroup'
import { ProjectDirectoryAddButton } from './projects/ProjectResourceGroup'
import { ProjectSkillGroup } from './projects/ProjectSkillGroup'
import { CapabilityResourceGroup } from './CapabilityResourceGroup'
import { MissingResourceGroups } from './MissingResourceGroups'
import { CustomToolSelectionEditor } from './CustomToolSelectionEditor'
import { isSearchTool } from '@shared/searchTools'
import { SearchSettingsNavigation } from './SearchToolSettings'
import { networkToolList, useSearchToolSnapshot } from './searchToolSnapshot'
import { useResourceCatalog } from './useResourceCatalog'
import { resourceInSources, resourceSourceMode, resourceSourcesMode, setResourceSourceMode, type ResourceSelectionMode } from '@shared/resourceSelection'

const capabilityGroupOrder = [
  'profile', 'environment', 'workspace', 'applicationEnvironment',
  'backgroundTools', 'planning', 'commandExecution',
  'configuration', 'request_user_input', 'sleep', 'memory', 'networkAccess', 'fileRead', 'fileWrite'
]

interface Props {
  customTools?: readonly import('@shared/toolPackages').ToolPackage[]
  customToolRoots?: readonly ToolRoot[]
  value: AgentCapabilities
  skills?: SkillSnapshot
  mcpStatus?: McpToolStatus
  mcpServers?: readonly Pick<McpServerConfigDetail, 'id' | 'key' | 'name' | 'enabled'>[]
  runtimeToolStatus?: RuntimeToolStatus
  subagents?: SubagentSelectionProps['definitions']
  builtinOnly?: boolean
  subagent?: boolean
  subagentId?: string
  expertId?: string
  packageDirectory?: string
  packageRevision?: string
  packageSkillSourceId?: string
  packageToolSourceId?: string
  disabled?: boolean
  pending?: boolean
  additionalSections?: ReactNode
  searchSettingsRef?: RefObject<HTMLButtonElement | null>
  projectSkills?: ProjectDirectoryControls
  expertSkills?: ProjectDirectoryControls
  projectTools?: ProjectDirectoryControls
  expertTools?: ProjectDirectoryControls
  onChange(value: AgentCapabilities): void
  onSetAll?(capabilities: AgentCapabilities, checked: boolean): void
}

export function CapabilityEditor({ builtinOnly = false, customTools: incomingTools = [], customToolRoots: incomingToolRoots, value: incomingValue, skills: incomingSkills, mcpStatus, mcpServers = [], runtimeToolStatus, subagents = [], subagent = false, subagentId, expertId, packageDirectory, packageRevision, packageSkillSourceId, packageToolSourceId, disabled = false, pending = false, additionalSections, searchSettingsRef, projectSkills, expertSkills, projectTools, expertTools, onChange: onValueChange, onSetAll }: Props) {
  const { t } = useTranslation()
  const navigation = useContext(SearchSettingsNavigation)
  const searchState = useSearchToolSnapshot()
  const search = searchState === 'failed' ? undefined : searchState
  const packageIds = expertId ? `expert:${expertId}` : subagent && subagentId ? `agent:${subagentId}` : ''
  const packageScope = packageIds ? JSON.stringify([packageIds, packageDirectory]) : ''
  const packageCatalog = useResourceCatalog(packageScope, packageRevision ?? '',
    () => expertId ? window.gale.experts.resources(expertId) : window.gale.config.subagentResources(subagentId!))
  const ownedSkillSources = [...new Set([...(packageSkillSourceId ? [packageSkillSourceId] : []), ...packageCatalog.value?.skills.roots.map(root => root.id) ?? []])]
  const ownedToolSources = [...new Set([...(packageToolSourceId ? [packageToolSourceId] : []), ...packageCatalog.value?.tools.map(tool => tool.rootId) ?? []])]
  const interactionPending = pending || Boolean(packageCatalog.value && packageCatalog.stale)
  const incomingResources = { storedValue: incomingValue, skills: incomingSkills, customTools: incomingTools, customToolRoots: incomingToolRoots }
  const readyResources = useRef(incomingResources)
  useLayoutEffect(() => {
    if (!interactionPending) readyResources.current = incomingResources
  })
  // The saved references and catalog IDs must be displayed together while a renamed directory reloads.
  const { storedValue, skills, customTools, customToolRoots } = interactionPending ? readyResources.current : incomingResources
  const skillDirectories = projectSkills ?? expertSkills
  const skillDirectorySource = expertSkills ? 'expert' : 'project'
  const skillSelectionPending = Boolean(skillDirectories && !skills)
  const { plugins, error: pluginsError } = usePlugins()
  const ordinaryTools = builtinToolCatalog.filter(tool => tool.feature !== 'backgroundTools')
  const servers = new Map(mcpServers.map((server) => [server.key!, { ...server, callId: server.id, id: server.key! }]))
  const runtimeServers = new Map(mcpStatus?.servers.map((server) => [server.id, server]))
  const configuredIds = new Set(servers.keys())
  const value = removeEmptyMissingMcpSelections(normalizeCapabilityChoices(storedValue), configuredIds)
  function commit(next: AgentCapabilities): void {
    if (interactionPending) return
    onValueChange(removeEmptyMissingMcpSelections(normalizeCapabilityChoices(next), configuredIds))
  }
  function onChange(next: AgentCapabilities): void {
    commit({ ...next,
      skills: { ...next.skills, entries: [...next.skills.entries.filter(entry => !resourceInSources(entry.id, ownedSkillSources)),
        ...value.skills.entries.filter(entry => resourceInSources(entry.id, ownedSkillSources))] },
      customTools: { ...next.customTools, entries: [...next.customTools.entries.filter(id => !resourceInSources(id, ownedToolSources)),
        ...value.customTools.entries.filter(id => resourceInSources(id, ownedToolSources))] } })
  }
  for (const server of value.mcp.servers) {
    if (!servers.has(server.id)) servers.set(server.id, { id: server.id, callId: '', name: t('capabilities.deleted'), enabled: false })
  }
  const mcpGroups = [...servers.values()].map((server) => {
    const runtime = runtimeServers.get(server.callId)
    const inactiveReason = !configuredIds.has(server.id) ? t('capabilities.deleted')
      : !server.enabled ? t('capabilities.globally_disabled')
        : runtime?.lastError || (!runtime?.toolNames.some(name => !runtime.disabledTools?.includes(name)) ? t('capabilities.mcp_not_ready') : undefined)
    return {
      id: server.id, name: server.name, enabled: server.enabled, inactiveReason,
      selection: mcpServerSelection(value.mcp, server.id)
    }
  })
  const catalogToolIds = new Set<string>(builtinToolCatalog.map((tool) => tool.id))
  const missingTools = value.tools.filter((id) => !catalogToolIds.has(id))
  type CapabilityFlag = 'profile' | 'environment' | 'workspace' | 'memory' | 'applicationEnvironment' | 'backgroundTools' | 'planning'
  const groups: Array<{ id: string; name: string; flag?: CapabilityFlag; tools: Array<{ id: string; name: string; unavailable?: boolean }> }> = [
    ...(['profile', 'environment', 'workspace', 'applicationEnvironment', 'backgroundTools', 'planning'] as const).map((flag) => ({
      id: flag, name: t(`settings.capability_${flag === 'workspace' ? 'workspaceContext' : flag}`), flag, tools: []
    })),
    ...(['commandExecution', 'networkAccess', 'fileRead', 'fileWrite', 'configuration', 'memory'] as const).map((feature) => ({
      id: feature, name: t(`settings.capability_${feature}`),
      ...(feature === 'memory' ? { flag: 'memory' as const } : {}),
      tools: (feature === 'networkAccess' ? networkToolList(search).tools : ordinaryTools.filter(tool => tool.feature === feature)).map(tool => ({
        id: tool.id,
        name: runtimeToolStatus?.tools.find((entry) => runtimeToolSelectionId(entry) === tool.id)?.name ?? tool.id
      }))
    })),
    ...ordinaryTools.filter((tool) => tool.feature === undefined).map((tool) => ({
      id: tool.id, name: t(`settings.capability_${tool.id}`, { defaultValue: tool.id }),
      tools: [{ id: tool.id, name: tool.id }]
    })),
    ...(missingTools.length ? [{ id: 'missing-tools', name: t('capabilities.other_tools'), tools: missingTools.map((id) => ({ id, name: id, unavailable: true })) }] : [])
  ]
  function renderCapabilityTool(tool: typeof groups[number]['tools'][number]) {
    const issue = isSearchTool(tool.id) ? search?.issues[tool.id] : undefined
    return <CheckboxField key={tool.id} checked={toolSelected(value, tool.id)} aria-label={tool.name}
      inactiveReason={tool.unavailable ? t('capabilities.deleted') : issue ? t(`search.${issue}`) : undefined}
      label={<code className="ui-tool-name">{tool.name}</code>}
      onChange={checked => setTools([tool.id], checked)} />
  }
  const isDirectToggle = (group: typeof groups[number]) => (group.tools.length === 1 && group.id !== 'missing-tools' && group.id !== 'networkAccess') || (!group.tools.length && Boolean(group.flag))
  const groupOrder = new Map<string, number>(capabilityGroupOrder.map((id, index) => [id, index]))
  const orderedGroups = [...groups].sort((a, b) => (groupOrder.get(a.id) ?? groupOrder.size) - (groupOrder.get(b.id) ?? groupOrder.size))
  function setTools(ids: string[], checked: boolean) {
    onChange(setToolSelection(value, ids, checked))
  }
  const visibleSkills = (skills?.skills ?? []).filter((skill) => skill.source !== 'plugin' && (!subagent || skill.source !== 'project'))
  const skillSelectionDisabled = disabled || skillSelectionPending || value.skills.mode !== 'custom'
  const skillRootIds = new Set(skills?.roots.map((root) => root.id))
  const missingSkills = [
    ...visibleSkills.filter((skill) => !skillRootIds.has(skill.rootId)).map((skill) => ({ ...skill, unavailable: true })),
    ...value.skills.entries.filter((entry) => !isPluginSkillId(entry.id) && !resourceInSources(entry.id, ownedSkillSources) && !skills?.skills.some((skill) => skill.id === entry.id)).map((entry) => ({ id: entry.id, description: '', unavailable: true, missing: Boolean(skills) }))
  ]
  const projectSkillsSelected = subagent && (value.skills.mode === 'default' || (value.skills.mode === 'custom' && value.skills.project))
  const skillIds = new Set([...visibleSkills, ...missingSkills].map(skill => skill.id))
  function isSkillSelected(id: string) {
    return skillSelected(value.skills, id, skills?.skills.find(skill => skill.id === id))
  }
  const skillSourceLocked = (id: string) => value.skills.mode === 'custom' && resourceSourceMode(value.skills,
    skills?.skills.find(skill => skill.id === id)?.rootId ?? id.slice(0, id.lastIndexOf(':'))) !== 'custom'
  const setSkillSourceMode = (ids: readonly string[], mode: ResourceSelectionMode) => onChange({ ...value, skills: setResourceSourceMode(value.skills, ids, mode) })
  const skillSourceControl = (ids: string[]) => value.skills.mode === 'custom' ? { value: resourceSourcesMode(value.skills, ids), disabled: skillSelectionDisabled,
    onChange: (mode: ResourceSelectionMode) => setSkillSourceMode(ids, mode) } : undefined
  function setSkill(id: string, enabled: boolean) {
    onChange({ ...value, skills: setSkillEnabled(value.skills, skills?.skills ?? [], id, enabled) })
  }
  const isSkillGroupSelected = (items: readonly { id: string; missing?: boolean; unavailable?: boolean; loadError?: SkillSummary['loadError'] }[]) =>
    items.filter(skill => !skillSourceLocked(skill.id)).every(skill => (!skill.missing && (skill.unavailable || skill.loadError)) || isSkillSelected(skill.id))
  function setSkillsSelected(items: readonly { id: string; source?: string; missing?: boolean; unavailable?: boolean; loadError?: SkillSummary['loadError'] }[], enabled: boolean, includeProject = false) {
    const targets = items.filter(skill => !skillSourceLocked(skill.id) && !(skill.source === skillDirectorySource && skillDirectories?.disabled)
      && (!enabled || skill.missing || !(skill.unavailable || skill.loadError) || isSkillSelected(skill.id)))
    const selection = targets.reduce((selection, skill) => setSkillEnabled(selection, skills?.skills ?? [], skill.id, enabled), value.skills)
    onChange({ ...value, skills: includeProject ? { ...selection, project: enabled } : selection })
  }
  const bulkSkills = [...visibleSkills.filter(skill => skillRootIds.has(skill.rootId)), ...missingSkills]
    .filter(skill => !skillSourceLocked(skill.id) && !('source' in skill && skill.source === skillDirectorySource && skillDirectories?.disabled))
  const hasProjectSkillToggle = subagent && Boolean(skills?.roots.some(root => root.kind === 'project'))
  function renderSkill(skill: { id: string; name: string; description: string; unavailable: boolean; missing?: boolean; enabled?: boolean; source?: string; loadError?: SkillSummary['loadError'] }) {
    const selected = isSkillSelected(skill.id)
    const available = skill.source === 'project' || skill.source === 'expert' || skill.enabled !== false
    const directoryControls = skill.source === skillDirectorySource ? skillDirectories : undefined
    const inactiveReason = [skill.missing && t('capabilities.missing_references'),
      skill.loadError && [t(`settings.skill_issue_${skill.loadError.code}`, { name: skill.loadError.name, expected: skill.loadError.expected }), skill.loadError.detail].filter(Boolean).join('\n'),
      skill.unavailable && !skill.missing && !skill.loadError && t('capabilities.inactive'),
      !available && t('capabilities.globally_disabled')].filter(Boolean).join('\n')
    return <div className="ui-field-stack" key={skill.id}>
      <div className="ui-capability-resource">
        <CheckboxField className="ui-checkbox-field-inline" checked={selected} aria-label={skill.name}
          disabled={skillSelectionDisabled || skillSourceLocked(skill.id) || directoryControls?.disabled || (skill.unavailable && !skill.missing && !selected)}
          onChange={checked => setSkill(skill.id, checked)} inactiveReason={inactiveReason}
          label={<>{skill.name}<SkillDescriptionWarning description={skill.description} /></>} />
        {skill.missing && <button type="button" className="ui-icon-button" disabled={skillSelectionDisabled}
          aria-label={`${t('capabilities.remove_missing_skill')}: ${skill.name}`} data-tooltip={t('capabilities.remove_missing_skill')}
          onClick={() => onChange({ ...value, skills: { ...value.skills, entries: value.skills.entries.filter(entry => entry.id !== skill.id) } })}>
          <Trash2 size={UI_ICON_SIZE_SMALL} />
        </button>}
      </div>
    </div>
  }
  function setAll(checked: boolean) {
    if (interactionPending) return
    const next: AgentCapabilities = { ...value,
      profile: checked, environment: checked, workspace: checked, memory: checked,
      applicationEnvironment: checked, backgroundTools: checked, planning: checked,
      toolMode: checked ? 'all' : 'selected', tools: [],
      pluginGroupMode: builtinOnly ? value.pluginGroupMode : checked ? 'all' : 'off',
      customTools: builtinOnly ? value.customTools : setAllCustomTools(value.customTools, checked),
      mcp: builtinOnly ? value.mcp : { ...value.mcp, mode: checked ? 'all' : 'off' },
      skills: builtinOnly ? value.skills : { ...value.skills, mode: checked ? 'default' : 'off' },
      subagents: builtinOnly ? value.subagents : { ...value.subagents, mode: checked ? 'default' : 'off' }
    }
    if (onSetAll) onSetAll(next, checked)
    else onChange(next)
  }
  return <>
    {packageCatalog.failed && <div role="alert" className="ui-row">
      <span className="ui-status-danger">{String(packageCatalog.error)}</span>
      <button type="button" className="ui-button" onClick={packageCatalog.retry}>{t('common.retry')}</button>
    </div>}
    <fieldset className="ui-page-section ui-surface-flat" aria-label={t('settings.capabilities')} disabled={disabled} inert={interactionPending} aria-busy={interactionPending || undefined}>
      <div className="ui-capability-editor">
        <div className="ui-toolbar ui-toolbar-between">
          {subagent && <strong className="ui-section-title">{t('settings.capabilities')}</strong>}
          <div className="ui-toolbar">
            <button type="button" className="ui-button ui-button-compact" onClick={() => setAll(true)}>{t('settings.capabilities_enable_all')}</button>
            <button type="button" className="ui-button ui-button-compact" onClick={() => setAll(false)}>{t('settings.capabilities_disable_all')}</button>
          </div>
        </div>
        <div className="ui-grid-auto">
          {orderedGroups.map((group) => {
            if (isDirectToggle(group)) return <CheckboxField className="ui-checkbox-field-inline" key={group.id}
              checked={group.flag ? value[group.flag] : group.tools.some((tool) => toolAllowed(value, tool.id))}
              aria-label={group.name} label={group.name} inactiveReason={group.tools[0]?.unavailable ? t('capabilities.deleted') : undefined}
              tooltip={group.flag === 'applicationEnvironment' ? t('capabilities.environment_hint') : undefined}
              onChange={(checked) => group.flag ? onChange({ ...value, [group.flag]: checked }) : setTools(group.tools.map((tool) => tool.id), checked)} />
            const total = group.tools.length + (group.flag ? 1 : 0)
            const count = group.tools.filter(tool => toolAllowed(value, tool.id)).length + (group.flag && value[group.flag] ? 1 : 0)
            const toggle = (checked: boolean) => onChange({ ...setToolSelection(value, group.tools.map(tool => tool.id), checked),
              ...(group.flag ? { [group.flag]: checked } : {}) })
            return <div className="ui-capability-group" key={group.id}>
              <CheckboxField className="ui-checkbox-field-inline" checked={count === total && count > 0} indeterminate={count > 0 && count < total}
                aria-label={group.name} label="" disabled={total === 0} onChange={toggle} />
              <details>
                <summary className="ui-disclosure-trigger">{group.name} <small className="ui-disclosure-count"><span>{count}/{total}</span><ChevronRight className="ui-disclosure-chevron" size={UI_ICON_SIZE_SMALL} aria-hidden="true" /></small></summary>
                <fieldset className="ui-capability-list ui-capability-tools ui-grid-auto">
                  {group.flag && <CheckboxField checked={value[group.flag]}
                    label={t('settings.capability_memory_recall')} onChange={(checked) => onChange({ ...value, [group.flag!]: checked })} />}
                  {group.tools.map(renderCapabilityTool)}
                  {group.id === 'networkAccess' && <>
                    <button ref={searchSettingsRef} type="button" className="ui-link-button ui-text-link" onClick={navigation?.open}>
                      {t('search.manage')}
                    </button>
                    {searchState === 'failed' && <small className="ui-status-warning" role="alert">{t('search.load_failed')}</small>}
                  </>}
                </fieldset>
              </details>
            </div>
          })}
        </div>
        {additionalSections}
        {!builtinOnly && <>
        <CustomToolSelectionEditor value={value.customTools} tools={customTools} roots={customToolRoots} subagent={subagent}
          excludedSources={ownedToolSources}
          backgroundTools={value.backgroundTools} projectTools={projectTools} expertTools={expertTools}
          selectionPending={Boolean((projectTools || expertTools) && !customToolRoots)} disabled={disabled} onChange={customTools => onChange({ ...value, customTools })} />
        {mcpGroups.length > 0 && <div className="ui-form-section ui-form-section-divided">
          <CapabilitySection label={t('settings.capability_mcp')}
            mode={value.mcp.mode ?? (value.mcp.defaultMode === 'all' && !value.mcp.servers.length ? 'all' : 'custom')}
            disabled={disabled} onChange={mode => onChange({ ...value, mcp: { ...value.mcp, mode } })}
            onSelectionChange={checked => onChange(mcpGroups.reduce((next, group) => setMcpServerEnabled(next, group.id, checked), value))}
            selected={mcpGroups.filter(group => group.selection.mode === 'all').length} total={mcpGroups.length}>
            <div className="ui-capability-list ui-grid-auto">
              {mcpGroups.map(group => <CheckboxField className="ui-checkbox-field-inline" key={group.id} aria-label={group.name} checked={group.selection.mode === 'all'}
                label={group.name} inactiveReason={group.inactiveReason}
                disabled={disabled} onChange={enabled => onChange(setMcpServerEnabled(value, group.id, enabled))} />)}
            </div>
          </CapabilitySection>
        </div>}
        <PluginCapabilitySelection plugins={plugins} error={pluginsError} value={value} disabled={disabled} onChange={onChange} />
        <SubagentSelectionEditor value={value.subagents} definitions={subagents} disabled={disabled}
          onChange={(subagents) => onChange({ ...value, subagents })} />
        <div className="ui-form-section ui-form-section-divided">
          <CapabilitySection label={t('settings.capability_skills')} selected={[...skillIds].filter(isSkillSelected).length} total={skillIds.size}
            lockContent={false}
            mode={value.skills.mode === 'default' ? 'all' : value.skills.mode} disabled={disabled}
            allSelected={isSkillGroupSelected(bulkSkills) && (!hasProjectSkillToggle || Boolean(projectSkillsSelected))}
            selectionDisabled={skillSelectionDisabled || (!bulkSkills.length && !hasProjectSkillToggle)}
            onSelectionChange={checked => setSkillsSelected(bulkSkills, checked, hasProjectSkillToggle)}
            onChange={mode => onChange({ ...value, skills: { ...value.skills, mode: mode === 'all' ? 'default' : mode } })}
            actions={skillDirectories && <ProjectDirectoryAddButton kind="skill" onAddDirectories={skillDirectories.onAddDirectories} disabled={disabled || skillDirectories.disabled} />}
            countSuffix={projectSkillsSelected && <> + {t('settings.skill_group_project')}</>}>
            <div className="ui-capability-list">
                {skillSourceGroups((skills?.roots ?? []).filter(root => root.kind !== 'plugin'), t).map((group) => {
                  if (skillDirectories && group.id === skillDirectorySource) return null
                  if (subagent && group.id === 'project') return <CheckboxField key={group.id}
                      checked={Boolean(projectSkillsSelected)}
                      label={<span className="ui-row"><span>{t('capabilities.project_skills')}</span></span>}
                      aria-label={t('capabilities.project_skills')}
                      tooltip={t('capabilities.project_skills_hint')}
                      disabled={skillSelectionDisabled}
                      onChange={project => {
                        const selection = editableSkillSelection(value.skills, skills?.skills ?? [])
                        onChange({ ...value, skills: { ...selection, project } })
                      }}
                    />
                  const rootIds = new Set(group.roots.map((root) => root.id))
                  const items = (skills?.skills ?? []).filter((skill) => rootIds.has(skill.rootId))
                  if (!group.roots.length) return null
                  const roots = group.roots.map(root => ({ root, items: items.filter(skill => skill.rootId === root.id) }))
                  return <CapabilityResourceGroup key={group.id} label={group.label} divider={group.id === 'project'} count={`${items.filter(skill => isSkillSelected(skill.id)).length}/${items.length}`}
                    allSelected={isSkillGroupSelected(items)} onSelectionChange={value.skills.mode === 'custom' ? checked => setSkillsSelected(items, checked) : undefined}
                    selectionDisabled={skillSelectionDisabled || !items.some(skill => !skillSourceLocked(skill.id))}
                    sourceMode={skillSourceControl(group.roots.map(root => root.id))}
                    inactiveReason={group.roots.length === 1 && group.roots[0].issue ? t(`settings.skill_root_${group.roots[0].issue}`) : undefined}>
                    {roots.map(({ root, items: rootItems }) => {
                      const content = <div className="ui-grid-auto">
                        {rootItems.map((skill) => renderSkill({ ...skill, unavailable: Boolean(skill.loadError) }))}
                      </div>
                      return roots.length > 1
                        ? <CapabilityResourceGroup key={root.id} label={root.name} tooltip={root.path} count={rootItems.length}
                          allSelected={isSkillGroupSelected(rootItems)} onSelectionChange={value.skills.mode === 'custom' ? checked => setSkillsSelected(rootItems, checked) : undefined}
                          selectionDisabled={skillSelectionDisabled || !rootItems.some(skill => !skillSourceLocked(skill.id))}
                          sourceMode={skillSourceControl([root.id])} inactiveReason={root.issue ? t(`settings.skill_root_${root.issue}`) : undefined}>{content}</CapabilityResourceGroup>
                        : <div key={root.id}>{content}</div>
                    })}
                  </CapabilityResourceGroup>
                })}
                <MissingResourceGroups items={missingSkills} roots={skills?.roots} fallbackLabel={t('capabilities.other_skills')}
                  sourceModes={Object.fromEntries(Object.entries(value.skills.sourceModes ?? {}).filter(([id]) => !ownedSkillSources.includes(id)))}
                  onSourceModeChange={value.skills.mode === 'custom' ? setSkillSourceMode : undefined}
                  isAllSelected={isSkillGroupSelected} onSelectionChange={value.skills.mode === 'custom' ? setSkillsSelected : undefined}
                  canRemove={skill => 'missing' in skill && skill.missing}
                  onRemove={(items, source) => {
                    const ids = new Set(items.map(item => item.id))
                    onChange({ ...value, skills: { ...value.skills,
                      ...(source && value.skills.sourceModes ? { sourceModes: Object.fromEntries(Object.entries(value.skills.sourceModes).filter(([id]) => id !== source)) } : {}),
                      entries: value.skills.entries.filter(entry => !ids.has(entry.id)) } })
                  }}
                  selectionDisabled={skillSelectionDisabled} renderItem={renderSkill} />
                {!skills && <small>{t('capabilities.loading')}</small>}
                {skillDirectories && <ProjectSkillGroup source={skillDirectorySource} skills={skills} disabled={disabled || skillDirectories.disabled}
                  sourceSelection={value.skills} onSourceModeChange={value.skills.mode === 'custom' ? setSkillSourceMode : undefined}
                  isAllSelected={isSkillGroupSelected} onSelectionChange={value.skills.mode === 'custom' ? setSkillsSelected : undefined} selectionDisabled={skillSelectionDisabled}
                  onUpdateDirectory={skillDirectories.onUpdateDirectory} onRemoveDirectory={skillDirectories.onRemoveDirectory}
                  renderSkill={skill => renderSkill({ ...skill, unavailable: Boolean(skill.loadError) })} />}
            </div>
          </CapabilitySection>
        </div>
        {packageCatalog.pending && <small>{t('capabilities.loading')}</small>}
        {packageCatalog.value && <PackageCapabilityPanel resources={packageCatalog.value} value={value} onChange={commit}
          skillSources={ownedSkillSources} toolSources={ownedToolSources} />}
        </>}
      </div>
    </fieldset>
  </>
}
