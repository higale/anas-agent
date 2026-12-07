import { ResourceIdentityFields } from '../ResourceIdentityFields'
import { Bot } from 'lucide-react'
import { IconField } from '../icons/IconField'
import { IconPreview } from '../icons/IconPreview'
import { type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  AppConfigSnapshot,
  McpServerConfigDetail,
  McpToolStatus,
  RuntimeToolStatus,
  SkillSnapshot,
  SubagentConfig
} from '@shared/types'
import { findProviderModelConfig } from '@shared/modelConfig'
import { ModelPicker } from '../model/ModelPicker'
import { ModelParameterPresetPicker } from '../model/ModelParameterPresetPicker'
import { CommitTextarea } from '../CommitTextField'
import { UI_TEXTAREA_ROWS_COMPACT } from '../uiConstants'
import { CapabilityEditor } from '../CapabilityEditor'
import { ExpertSelectionEditor } from '../ExpertSelectionEditor'
import { subagentExpertSelection } from '@shared/subagentConfig'
import type { SubagentDraft } from './subagentDraft'

interface SubagentEditorProps {
  config?: AppConfigSnapshot
  customTools?: import('@shared/toolPackages').ToolPackage[]
  draft: SubagentDraft
  subagents?: readonly SubagentConfig[]
  mcpStatus: McpToolStatus | undefined
  mcpServers?: McpServerConfigDetail[]
  runtimeToolStatus: RuntimeToolStatus | undefined
  skills: SkillSnapshot | undefined
  onAutosizeInput: (event: FormEvent<HTMLTextAreaElement>) => void
  onUpdate: (update: Partial<SubagentDraft>) => void | Promise<void>
}

export function SubagentEditor({
  config,
  customTools,
  draft,
  subagents = [],
  mcpStatus,
  mcpServers,
  runtimeToolStatus,
  skills,
  onAutosizeInput,
  onUpdate
}: SubagentEditorProps) {
  const { t } = useTranslation()
  const packageId = draft.originalId ?? draft.id
  const packageDirectory = subagents.find(agent => agent.id === packageId)?.directory ?? draft.directory
  const selectedModel = findProviderModelConfig(config?.providers ?? [], draft.modelConfigId)
  const selectedPreset = draft.modelParameterPresetId === undefined
    ? selectedModel?.defaultParameterPresetId : draft.modelParameterPresetId
  if (draft.builtIn) return <div className="ui-form-section settings-subagent-editor">
    <div className="ui-field-stack">
      <span className="ui-field-label">{t('settings.subagent_identifier')}</span>
      <div className="ui-row"><IconPreview value={draft.iconChoice} fallback={<Bot size={32} />} size={32} />{draft.name} <small>{draft.id}</small></div>
      <small>{t('settings.subagent_inherit_model')}</small>
    </div>
    <div className="ui-field-stack">
      <span className="ui-field-label">{t('settings.subagent_selection_description')}</span>
      <div>{draft.description}</div>
    </div>
    <div className="ui-note">{t('settings.subagent_builtin_readonly_hint')}</div>
  </div>
  return (
    <div className="ui-form-section settings-subagent-editor">
      <div className="ui-form-section">
        <div className="ui-field-stack">
          <div className="ui-toolbar ui-toolbar-between">
            <span className="ui-field-label">{t('settings.subagents')}</span>
            <div className="composer-model-selection-group">
              <ModelPicker providers={config?.providers} selectedId={draft.modelConfigId}
                defaultModelId={config?.defaultModelId} disabled={!config}
                emptyLabel={t('settings.subagent_inherit_model')} clearLabel={t('settings.subagent_inherit_model')}
                onClear={() => onUpdate({ modelConfigId: undefined, modelParameterPresetId: undefined })}
                onSelect={(modelConfigId) => onUpdate({ modelConfigId,
                  modelParameterPresetId: findProviderModelConfig(config?.providers ?? [], modelConfigId)?.defaultParameterPresetId ?? null })} />
              {draft.modelConfigId && <ModelParameterPresetPicker disabled={!config} model={selectedModel}
                selectedId={selectedPreset ?? undefined} onSelect={(modelParameterPresetId) => onUpdate({ modelParameterPresetId })} />}
            </div>
          </div>
          <ResourceIdentityFields value={draft} onCommit={onUpdate}
            icon={<IconField value={draft.iconChoice} fallback={<Bot size={32} />} onChange={iconChoice => onUpdate({ iconChoice })} />} />
        </div>
        <label className="ui-field-stack">
          <span>{t('settings.subagent_selection_description')}</span>
          <CommitTextarea
            className="ui-autosize-textarea ui-code-textarea"
            data-max-height="none"
            rows={UI_TEXTAREA_ROWS_COMPACT}
            value={draft.description}
            onInput={onAutosizeInput}
            onCommit={(description) => onUpdate({ description })}
          />
          <small>{t('settings.subagent_selection_description_hint')}</small>
        </label>

      </div>

      <CapabilityEditor customTools={customTools} value={draft.capabilities} subagent skills={skills} mcpStatus={mcpStatus} mcpServers={mcpServers} runtimeToolStatus={runtimeToolStatus}
        subagents={subagents} subagentId={packageId} packageDirectory={packageDirectory}
        packageSkillSourceId={draft.key && draft.packageSkillSource ? `subagent:${draft.key}:skill:${draft.packageSkillSource.id}` : undefined}
        packageToolSourceId={draft.key && draft.packageToolSource ? `subagent:${draft.key}:tool:${draft.packageToolSource.id}` : undefined}
        additionalSections={<div className="ui-form-section ui-form-section-divided"><ExpertSelectionEditor
          entries={config?.experts ?? []} value={subagentExpertSelection(draft.expert)} subagent
          onChange={expert => onUpdate({ expert })} /></div>}
        onSetAll={(capabilities, checked) => onUpdate({ capabilities, expert: { ...subagentExpertSelection(draft.expert), mode: checked ? 'all' : 'off' } })}
        onChange={(capabilities) => onUpdate({ capabilities })} />
    </div>
  )
}
