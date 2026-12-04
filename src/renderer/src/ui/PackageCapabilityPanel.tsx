import { customToolCapabilityIssue } from '@shared/customTools'
import type { AgentCapabilities } from '@shared/agentCapabilities'
import { resourceInSources, resourceSourceMode, resourceSourcesMode, setResourceSourceMode } from '@shared/resourceSelection'
import { useTranslation } from 'react-i18next'
import { SkillDescriptionWarning } from './SkillDescriptionWarning'
import { ChevronRight } from 'lucide-react'
import { UI_ICON_SIZE_SMALL } from './uiConstants'
import { CheckboxField } from './CheckboxField'
import { CapabilityGroupActions } from './CapabilityGroupActions'
import { CapabilityModeControl } from './CapabilityModeControl'

type Resources = Awaited<ReturnType<typeof window.gale.config.subagentResources>>
export function PackageCapabilityPanel({ resources, value, onChange,
  skillSources = resources.skills.roots.map(root => root.id), toolSources = [...new Set(resources.tools.map(tool => tool.rootId))]
}: { resources: Resources; value: AgentCapabilities; onChange(value: AgentCapabilities): void; skillSources?: string[]; toolSources?: string[] }) {
  const { t } = useTranslation()
  const skillMode = (id: string) => resourceSourceMode(value.skills, id, true)
  const toolMode = (id: string) => resourceSourceMode(value.customTools, id, true)
  const skillSelected = (id: string, rootId: string) => skillMode(rootId) === 'all' || skillMode(rootId) === 'custom' && value.skills.entries.some(entry => entry.id === id && entry.model)
  const toolSelected = (id: string, rootId: string) => toolMode(rootId) === 'all' || toolMode(rootId) === 'custom' && value.customTools.entries.includes(id)
  const setSkills = (ids: string[], checked: boolean) => onChange({ ...value, skills: { ...value.skills,
    entries: [...value.skills.entries.filter(entry => !ids.includes(entry.id)), ...ids.map(id => ({ id, model: checked, shortcut: false }))] } })
  const setTools = (ids: string[], checked: boolean) => onChange({ ...value, customTools: { ...value.customTools,
    entries: [...value.customTools.entries.filter(id => !ids.includes(id)), ...(checked ? ids : [])] } })
  return <>
    {resources.skills.roots.filter(root => root.issue && root.issue !== 'not_found').map(root => <span key={root.id} className="ui-resource-unavailable"
      data-tooltip={t(`settings.skill_root_${root.issue}`)}>{root.path}</span>)}
    {Boolean(skillSources.length || resources.skills.skills.length) && <details className="ui-form-section ui-form-section-divided" aria-label={t('settings.subagent_package_skills')}>
      <summary className="ui-disclosure-trigger ui-row ui-capability-source-heading"><span>{t('settings.subagent_package_skills')}</span>
        <small className="ui-disclosure-count"><span>{resources.skills.skills.length}</span><ChevronRight className="ui-disclosure-chevron" size={UI_ICON_SIZE_SMALL} aria-hidden="true" /></small>
        <CapabilityGroupActions allSelected={resources.skills.skills.every(skill => skill.loadError || skillSelected(skill.id, skill.rootId))}
          disabled={!resources.skills.skills.some(skill => skillMode(skill.rootId) === 'custom')}
          onChange={checked => setSkills([...new Set([...resources.skills.skills.filter(skill => skillMode(skill.rootId) === 'custom' && (!checked || !skill.loadError)).map(skill => skill.id),
            ...value.skills.entries.filter(entry => resourceInSources(entry.id, skillSources.filter(id => skillMode(id) === 'custom'))).map(entry => entry.id)])], checked)} />
        <CapabilityModeControl ariaLabel={t('settings.subagent_package_skills')} value={resourceSourcesMode(value.skills, skillSources, true)} embedded
          onChange={mode => onChange({ ...value, skills: setResourceSourceMode(value.skills, skillSources, mode) })} />
      </summary>
      <div className="ui-grid-auto">
        {resources.skills.skills.map(skill => {
          const issue = skill.loadError && [t(`settings.skill_issue_${skill.loadError.code}`, { name: skill.loadError.name, expected: skill.loadError.expected }), skill.loadError.detail].filter(Boolean).join('\n')
          return <div className="ui-row" key={skill.id}>
            <CheckboxField className="ui-checkbox-field-inline" label={skill.name} checked={skillSelected(skill.id, skill.rootId)}
              disabled={skillMode(skill.rootId) !== 'custom' || Boolean(skill.loadError && !skillSelected(skill.id, skill.rootId))}
              inactiveReason={issue || undefined} tooltip={[skill.description, skill.dirPath].filter(Boolean).join('\n')}
              onChange={checked => setSkills([skill.id], checked)} />
            <SkillDescriptionWarning description={skill.description} />
          </div>
        })}
      </div>
    </details>}
    {Boolean(toolSources.length || resources.tools.length) && <details className="ui-form-section ui-form-section-divided" aria-label={t('settings.subagent_package_tools')}>
      <summary className="ui-disclosure-trigger ui-row ui-capability-source-heading"><span>{t('settings.subagent_package_tools')}</span>
        <small className="ui-disclosure-count"><span>{resources.tools.length}</span><ChevronRight className="ui-disclosure-chevron" size={UI_ICON_SIZE_SMALL} aria-hidden="true" /></small>
        <CapabilityGroupActions allSelected={resources.tools.every(tool => tool.error || toolSelected(tool.id, tool.rootId))}
          disabled={!resources.tools.some(tool => toolMode(tool.rootId) === 'custom')}
          onChange={checked => setTools([...new Set([...resources.tools.filter(tool => toolMode(tool.rootId) === 'custom' && (!checked || !tool.error)).map(tool => tool.id),
            ...value.customTools.entries.filter(id => resourceInSources(id, toolSources.filter(source => toolMode(source) === 'custom')))])], checked)} />
        <CapabilityModeControl ariaLabel={t('settings.subagent_package_tools')} value={resourceSourcesMode(value.customTools, toolSources, true)} embedded
          onChange={mode => onChange({ ...value, customTools: setResourceSourceMode(value.customTools, toolSources, mode) })} />
      </summary>
      <div className="ui-grid-auto">
        {resources.tools.map(tool => {
          const capabilityIssue = customToolCapabilityIssue(tool.definition, value.backgroundTools)
          const issue = [tool.error && [t(`custom_tools.load_error_${tool.error.code}`), tool.error.detail].filter(Boolean).join('\n'), capabilityIssue && t(capabilityIssue)].filter(Boolean).join('\n')
          return <CheckboxField className="ui-checkbox-field-inline" key={tool.id} label={tool.name}
            checked={toolSelected(tool.id, tool.rootId)} disabled={toolMode(tool.rootId) !== 'custom' || Boolean(tool.error && !toolSelected(tool.id, tool.rootId))}
            inactiveReason={issue || undefined} tooltip={[tool.description, tool.directory].filter(Boolean).join('\n')}
            onChange={checked => setTools([tool.id], checked)} />
        })}
      </div>
    </details>}
  </>
}
