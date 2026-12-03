import type { ExpertSettingsState } from './useExpertSettingsState'
import { ExpertSettings } from './ExpertSettings'
import { useState, type Dispatch, type SetStateAction, type DragEvent, type FormEvent, type RefObject } from 'react'
import { PanelLeftOpen } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type {
  AppAvatarImage,
  AppConfigSnapshot,
  AppProfileUpdate,
  AppSettings,
  LanguagePackSummary,
  McpToolStatus,
  ModelProviderConfigDetail,
  RuntimeToolStatus,
  SkillAvailabilityUpdate,
  SkillRootSummary,
  SkillRootUpdate,
  SkillSnapshot,
  SkillSummary,
  SpeechReplyConfig,
  StorageUsageValue
} from '@shared/types'
import type { ModelDraft } from '../model/modelDraft'
import { ModelSettings } from '../model/ModelSettings'
import type { McpDraft } from '../mcp/mcpDraft'
import { McpSettings } from '../mcp/McpSettings'
import { ChatModeSettings } from './ChatModeSettings'
import { EnvironmentSettingsSections } from './EnvironmentSettingsSections'
import { DeveloperHttpTraceSettings } from './DeveloperHttpTraceSettings'
import { DeveloperActions } from './DeveloperActions'
import { GeneralSettingsSections } from './GeneralSettingsSections'
import { LogSettings } from './LogSettings'
import { SegmentedControl } from '../SegmentedControl'
import { MemorySettings } from './MemorySettings'
import { ModelPicker } from '../model/ModelPicker'
import { PanelViewState } from '../agent/PanelViewState'
import { SkillsSettings } from './SkillsSettings'
import type { SubagentDraft } from '../subagent/subagentDraft'
import { SubagentSettings } from '../subagent/SubagentSettings'
import { settingsTabs, type SettingsTab } from './settingsTabs'
import { ToolsSettings } from './ToolsSettings'
import { PluginsSettings } from './PluginsSettings'
import type { PluginSummary } from '@shared/plugins'

interface SettingsScreenProps {
  plugins: PluginSummary[]
  pluginError?: string
  onRefreshPlugins(): Promise<void>
  onConfigChange: Dispatch<SetStateAction<AppConfigSnapshot | undefined>>
  expertState: ExpertSettingsState
  activeTab: SettingsTab
  onSelectTab(tab: SettingsTab): void
  avatar: AppAvatarImage | null
  avatarDragActive: boolean
  backupDir?: string
  config: AppConfigSnapshot | undefined
  dataDirectoryUsage?: StorageUsageValue
  developerHttpTraceEnabled: boolean
  developerHttpTraceUsage?: StorageUsageValue
  developerHttpTraceUsageLoading: boolean
  editingMcpIndex?: number
  editingModelIndex?: number
  editingProvider?: ModelProviderConfigDetail
  editingProviderModelIndex?: number
  envDraft: string
  envPath?: string
  error?: string
  languageOptions: LanguagePackSummary[]
  mcpDraft: McpDraft
  mcpDraftSession?: number
  mcpPending?: boolean
  onRefreshMcp?(): Promise<void>
  mcpListRef: RefObject<HTMLDivElement | null>
  mcpRuntimeEnabled: boolean
  mcpStatus: McpToolStatus | undefined
  runtimeToolStatus: RuntimeToolStatus | undefined
  subagentDraft: SubagentDraft
  subagentDraftSession: number
  subagentListRef: RefObject<HTMLDivElement | null>
  editingSubagentIndex?: number
  subagentIdentityPending: boolean
  subagentSourceRefreshPending: boolean
  modelCandidates: string[]
  modelDraft: ModelDraft
  modelListLoading: boolean
  modelListRef: RefObject<HTMLDivElement | null>
  settingsContentRef: RefObject<HTMLDivElement | null>
  memorySettingsView: Map<string, unknown>
  sidebarVisible: boolean
  skills: SkillSnapshot | undefined
  systemLanguage: string
  storageUsageLoading: boolean
  onAddMcpServer: () => void | Promise<void>
  onRefreshSubagents: (importSource?: { id: string; path: string }) => Promise<void>
  onAddSubagent: (source: { id: string; path: string }) => void | Promise<void>
  onAutosizeInput: (event: FormEvent<HTMLTextAreaElement>) => void
  onAvatarDragEnter: (event: DragEvent<HTMLButtonElement>) => void
  onAvatarDragLeave: (event: DragEvent<HTMLButtonElement>) => void
  onAvatarDragOver: (event: DragEvent<HTMLButtonElement>) => void
  onAvatarDrop: (event: DragEvent<HTMLButtonElement>) => void | Promise<void>
  onBackupDataDirectory: () => void | Promise<void>
  onEditAvatar: () => void | Promise<void>
  onClearAvatar: () => void | Promise<void>
  onCreateModel: (templateId?: string) => void | Promise<void>
  onAddProviderModels: (models: string[]) => boolean | void | Promise<boolean | void>
  onDeleteMcpServer: () => void | Promise<void>
  onDeleteSubagent: () => void | Promise<void>
  onDeleteModel: () => void | Promise<void>
  onDeleteProviderModel: () => boolean | void | Promise<boolean | void>
  onAddSkillDirectory: () => void | Promise<void>
  onImportSkills: (rootId: string, expectedDirectory: string) => Promise<string | undefined>
  onEditMcpServer: (index: number) => void | Promise<void>
  onEditSubagent: (index: number) => void
  onEditModel: (index: number) => void | Promise<void>
  onMoveMcpServer: (direction: -1 | 1) => void | Promise<void>
  onMoveSubagent: (direction: -1 | 1) => void | Promise<void>
  onMoveModel: (direction: -1 | 1) => void | Promise<void>
  onMoveProviderModel: (direction: -1 | 1) => void | Promise<void>
  onSelectProviderModel: (index: number) => boolean | void | Promise<boolean | void>
  onOpenEnvFile: () => void | Promise<void>
  onOpenDataCleanup: () => void
  onOpenDataDirectory: () => void | Promise<void>
  onOpenDeveloperHttpTraceDirectory: () => void | Promise<void>
  onOpenLogDirectory: () => void | Promise<void>
  onOpenRuntimeLogViewer: () => void | Promise<void>
  onRefreshModelCandidates: () => void | Promise<void>
  onRefreshModels: () => Promise<void>
  onRestoreDataDirectory: () => void | Promise<void>
  onSaveLanguage: (language: string) => void | Promise<void>
  onSaveProfile: (profile: AppProfileUpdate) => void | Promise<void>
  onSaveSettings: (settings: Partial<AppSettings>) => void | Promise<void>
  onDeveloperHttpTraceEnabledChange: (enabled: boolean) => void | Promise<void>
  onSaveSpeechReply: (settings: Partial<SpeechReplyConfig>) => void | Promise<void>
  onMoveSkillDirectory: (rootId: string, direction: -1 | 1) => void | Promise<void>
  onRefreshSkills: () => void | Promise<void>
  onUpdateSkillDirectory: (rootId: string, update: SkillRootUpdate) => void | Promise<void>
  onRemoveSkillDirectory: (root: SkillRootSummary) => void
  onDeleteSkill: (skill: SkillSummary) => void
  onSaveSkillFile: (preview: import('@shared/types').SkillFilePreview, update: import('@shared/packageFiles').PackageFileUpdate) => Promise<import('@shared/types').SkillFilePreview>
  deletingSkill: boolean
  onToggleSidebar: () => void | Promise<void>
  onUpdateEnvDraft: (value: string) => void
  onFlushMcpDraft(): Promise<string>
  onUpdateMcpDraft: (update: Partial<McpDraft>) => void
  onUpdateSubagentDraft: (update: Partial<SubagentDraft>) => void
  onUpdateModelDraft: (update: Partial<ModelDraft>) => void
  onSaveModelDetails: (draft: ModelDraft) => Promise<void>
  onUpdateSkillAvailability: (skillIds: string | string[], update: SkillAvailabilityUpdate) => void | Promise<void>
}

function settingsSectionClass(activeTab: SettingsTab, tab: SettingsTab, extra = ''): string {
  return ['settings-section', 'ui-page-section', 'ui-surface', extra, activeTab === tab ? '' : 'settings-section-hidden'].filter(Boolean).join(' ')
}

export function SettingsScreen({
  plugins, pluginError, onRefreshPlugins,
  onConfigChange,
  expertState,
  activeTab,
  avatar,
  avatarDragActive,
  backupDir,
  config,
  dataDirectoryUsage,
  developerHttpTraceEnabled,
  developerHttpTraceUsage,
  developerHttpTraceUsageLoading,
  editingMcpIndex,
  editingModelIndex,
  editingProvider,
  editingProviderModelIndex,
  envDraft,
  envPath,
  error,
  languageOptions,
  mcpDraft,
  mcpDraftSession,
  mcpPending,
  onRefreshMcp,
  mcpListRef,
  mcpRuntimeEnabled,
  mcpStatus,
  runtimeToolStatus,
  subagentDraft,
  subagentDraftSession,
  subagentListRef,
  editingSubagentIndex,
  subagentIdentityPending,
  subagentSourceRefreshPending,
  modelCandidates,
  modelDraft,
  modelListLoading,
  modelListRef,
  settingsContentRef,
  memorySettingsView,
  sidebarVisible,
  skills,
  systemLanguage,
  storageUsageLoading,
  onAddMcpServer,
  onAddSubagent,
  onRefreshSubagents,
  onAutosizeInput,
  onAvatarDragEnter,
  onAvatarDragLeave,
  onAvatarDragOver,
  onAvatarDrop,
  onBackupDataDirectory,
  onEditAvatar,
  onClearAvatar,
  onCreateModel,
  onAddProviderModels,
  onDeleteMcpServer,
  onDeleteSubagent,
  onDeleteModel,
  onDeleteProviderModel,
  onAddSkillDirectory,
  onImportSkills,
  onEditMcpServer,
  onEditSubagent,
  onEditModel,
  onMoveMcpServer,
  onMoveSubagent,
  onMoveModel,
  onMoveProviderModel,
  onSelectProviderModel,
  onOpenEnvFile,
  onOpenDataCleanup,
  onOpenDataDirectory,
  onOpenDeveloperHttpTraceDirectory,
  onOpenLogDirectory,
  onOpenRuntimeLogViewer,
  onRefreshModelCandidates,
  onRefreshModels,
  onRestoreDataDirectory,
  onSaveLanguage,
  onSaveProfile,
  onSaveSettings,
  onDeveloperHttpTraceEnabledChange,
  onSaveSpeechReply,
  onMoveSkillDirectory,
  onRefreshSkills,
  onUpdateSkillDirectory,
  onRemoveSkillDirectory,
  onDeleteSkill,
  onSaveSkillFile,
  deletingSkill,
  onToggleSidebar,
  onUpdateEnvDraft,
  onFlushMcpDraft,
  onUpdateMcpDraft,
  onUpdateSubagentDraft,
  onUpdateModelDraft,
  onSaveModelDetails,
  onUpdateSkillAvailability,
  onSelectTab
}: SettingsScreenProps) {
  const { t } = useTranslation()
  const [skillToReveal, setSkillToReveal] = useState<string>()
  const [pluginKeyToReveal, setPluginKeyToReveal] = useState<string>()
  const [packageActionsTarget, setPackageActionsTarget] = useState<HTMLDivElement | null>(null)
  const sectionClass = (tab: SettingsTab, extra = ''): string => settingsSectionClass(activeTab, tab, extra)
  const sidebarLabel = t('chat.show_sidebar')
  const activeTabDefinition = settingsTabs.find((tab) => tab.id === activeTab)

  return (
    <main className="workspace workspace-workbench settings-workspace ui-main" aria-label={t('settings.title')}>
      <header className="topbar settings-topbar ui-main">
        {!sidebarVisible && (
          <button
            className="topbar-sidebar-toggle ui-tool-button ui-tool-button-square"
            type="button"
            aria-label={sidebarLabel}
            data-tooltip={sidebarLabel}
            onClick={() => void onToggleSidebar()}
          >
            <PanelLeftOpen size={18} />
          </button>
        )}
      </header>
      <div className="settings-content workspace-content-scroll ui-content ui-content-scroll ui-layer-content" ref={settingsContentRef}>
          <header className="settings-page-header">
            <h1 className="settings-page-title">{activeTabDefinition ? t(activeTabDefinition.labelKey) : ''}</h1>
            {activeTab === 'memory' && <div className="ui-toolbar">
              <SegmentedControl<'foreground' | 'background'> ariaLabel={t('settings.memory_mode')} disabled={!config}
                value={config?.settings.memoryMode ?? 'background'} onChange={memoryMode => void onSaveSettings({ memoryMode })}
                options={[{ value: 'foreground', label: t('settings.memory_foreground') }, { value: 'background', label: t('settings.memory_background') }]} />
              <ModelPicker
                standalone={{ label: t('settings.memory_model'), description: t('settings.memory_model_hint') }}
                providers={config?.providers} selectedId={config?.settings.memoryModelId ?? undefined} disabled={!config}
                emptyLabel={t(config ? 'settings.memory_no_model_status' : 'common.loading')}
                onClear={() => void onSaveSettings({ memoryModelId: null })}
                onSelect={memoryModelId => onSaveSettings({ memoryModelId })} />
            </div>}
            {(activeTab === 'subagents' || activeTab === 'tools' || activeTab === 'expert' || activeTab === 'skills') && <div className="ui-toolbar" ref={setPackageActionsTarget} />}
          </header>
          {error && <div className="settings-error" role="alert">{error}</div>}
          {activeTab === 'general' && (
            <GeneralSettingsSections
              className={sectionClass('general')}
              profile={{
                avatarDataUri: avatar?.dataUri,
                avatarDragActive,
                customAvatar: avatar?.source === 'custom',
                profile: config?.settings.profile,
                onAvatarDragEnter, onAvatarDragLeave, onAvatarDragOver, onAvatarDrop,
                onEditAvatar, onClearAvatar, onProfileChange: onSaveProfile
              }}
              appearance={{
                languageOptions,
                languageValue: config?.settings.language ?? systemLanguage,
                systemLanguage,
                themeValue: config?.settings.theme,
                showThemeInTitlebar: config?.settings.showThemeInTitlebar ?? true,
                fontSizeValue: config?.settings.fontSize,
                onSaveLanguage,
                onSaveTheme: (theme) => onSaveSettings({ theme }),
                onSaveShowThemeInTitlebar: (showThemeInTitlebar) => onSaveSettings({ showThemeInTitlebar }),
                onSaveFontSize: (fontSize) => onSaveSettings({ fontSize })
              }}
              data={{
                backupDir, dataDirectoryUsage, storageUsageLoading,
                onBackupDataDirectory, onOpenDataCleanup, onOpenDataDirectory, onRestoreDataDirectory
              }}
            />
          )}
          {activeTab === 'chatMode' && (
            <section className={sectionClass('chatMode')}>
              <ChatModeSettings
                settings={config?.settings}
                speechReply={config?.settings.speechReply}
                onChange={onSaveSettings}
                onSpeechReplyChange={onSaveSpeechReply}
              />
            </section>
          )}
          {activeTab === 'environment' && (
            <EnvironmentSettingsSections
              envDraft={envDraft}
              envPath={envPath}
              settings={config?.settings}
              sectionClass={sectionClass}
              onAutosizeInput={onAutosizeInput}
              onOpenEnvFile={onOpenEnvFile}
              onSaveSettings={onSaveSettings}
              onUpdateEnvDraft={onUpdateEnvDraft}
            />
          )}
          {config && <ExpertSettings actionsTarget={activeTab === 'expert' ? packageActionsTarget : null} sectionClass={sectionClass('expert', 'settings-workbench ui-workbench ui-grid-sidebar')} config={config} skills={skills} mcpStatus={mcpStatus} runtimeToolStatus={runtimeToolStatus} state={expertState} />}
          {activeTab === 'subagents' && (
            <SubagentSettings
              actionsTarget={packageActionsTarget}
              config={config}
              draft={subagentDraft}
              draftSession={subagentDraftSession}
              editingIndex={editingSubagentIndex}
              identityPending={subagentIdentityPending}
              sourceRefreshPending={subagentSourceRefreshPending}
              listRef={subagentListRef}
              mcpStatus={mcpStatus}
              runtimeToolStatus={runtimeToolStatus}
              sectionClass={sectionClass('subagents', 'settings-workbench ui-workbench ui-grid-sidebar')}
              skills={skills}
              onAdd={onAddSubagent}
              onRefresh={onRefreshSubagents}
              onAutosizeInput={onAutosizeInput}
              onDelete={onDeleteSubagent}
              onEdit={onEditSubagent}
              onMove={onMoveSubagent}
              onUpdate={onUpdateSubagentDraft}
            />
          )}
          {activeTab === 'memory' && (
            <PanelViewState state={memorySettingsView}>
              <MemorySettings sectionClass={sectionClass('memory')} />
            </PanelViewState>
          )}

          {activeTab === 'dev' && (
            <>
              <section className={sectionClass('dev')}>
                <DeveloperActions />
              </section>
              <section className={sectionClass('dev')}>
                <DeveloperHttpTraceSettings
                  enabled={developerHttpTraceEnabled}
                  storageUsageLoading={developerHttpTraceUsageLoading}
                  usage={developerHttpTraceUsage}
                  onChange={onDeveloperHttpTraceEnabledChange}
                  onOpenDirectory={onOpenDeveloperHttpTraceDirectory}
                />
              </section>
              <section className={sectionClass('dev')}>
                <LogSettings
                  settings={config?.settings}
                  onChange={onSaveSettings}
                  onOpenLogDirectory={onOpenLogDirectory}
                  onOpenRuntimeLogViewer={onOpenRuntimeLogViewer}
                />
              </section>
            </>
          )}

          {activeTab === 'model' && (
            <ModelSettings
              candidates={modelCandidates}
              config={config}
              editingModelIndex={editingModelIndex}
              editingProvider={editingProvider}
              editingProviderModelIndex={editingProviderModelIndex}
              listLoading={modelListLoading}
              listRef={modelListRef}
              modelDraft={modelDraft}
              sectionClass={sectionClass('model', 'settings-workbench ui-workbench ui-grid-sidebar')}
              onAddProviderModels={onAddProviderModels}
              onCreateModel={onCreateModel}
              onDeleteModel={onDeleteModel}
              onDeleteProviderModel={onDeleteProviderModel}
              onEditModel={onEditModel}
              onMoveModel={onMoveModel}
              onMoveProviderModel={onMoveProviderModel}
              onSelectProviderModel={onSelectProviderModel}
              onRefreshCandidates={onRefreshModelCandidates}
              onRefresh={onRefreshModels}
              onUpdateDraft={onUpdateModelDraft}
              onSaveDetails={onSaveModelDetails}
            />
          )}

          {activeTab === 'mcp' && (
            <McpSettings
              config={config}
              editingIndex={editingMcpIndex}
              listRef={mcpListRef}
              mcpDraft={mcpDraft}
              draftSession={mcpDraftSession}
              pending={mcpPending}
              onRefresh={onRefreshMcp}
              onAddServer={onAddMcpServer}
              runtimeEnabled={mcpRuntimeEnabled}
              sectionClass={sectionClass('mcp', 'settings-workbench ui-workbench ui-grid-sidebar')}
              status={mcpStatus}
              onAutosizeInput={onAutosizeInput}
              onDeleteServer={onDeleteMcpServer}
              onEditServer={onEditMcpServer}
              onMoveServer={onMoveMcpServer}
              onFlushDraft={onFlushMcpDraft}
              onUpdateDraft={onUpdateMcpDraft}
            />
          )}

          {activeTab === 'plugins' && <PluginsSettings className={sectionClass('plugins', 'settings-workbench ui-workbench ui-grid-sidebar')}
            plugins={plugins} error={pluginError} onRefresh={async () => { await Promise.all([onRefreshPlugins(), onRefreshSkills()]) }}
            skills={skills} onUpdateSkillAvailability={onUpdateSkillAvailability}
            revealPluginKey={pluginKeyToReveal} onPluginRevealed={() => setPluginKeyToReveal(undefined)} />}
          {activeTab === 'tools' && (
            <section className={sectionClass('tools', 'settings-workbench ui-workbench ui-grid-sidebar')}>
              <ToolsSettings
                actionsTarget={packageActionsTarget}
                plugins={plugins}
                pluginError={pluginError}
                customTools={config?.customTools ?? []}
                onConfigChange={onConfigChange}
                mcpServers={config?.mcpServers ?? []}
                mcpStatus={mcpStatus}
                runtimeToolStatus={runtimeToolStatus}
              />
            </section>
          )}

          {activeTab === 'skills' && (
            <SkillsSettings
              actionsTarget={packageActionsTarget}
              onAddDirectory={onAddSkillDirectory}
              onImport={async (rootId, expectedDirectory) => { const id = await onImportSkills(rootId, expectedDirectory); if (id) setSkillToReveal(id) }}
              sectionClass={sectionClass('skills', 'settings-workbench ui-workbench ui-grid-sidebar')}
              skills={skills}
              disabled={deletingSkill}
              revealSkillId={skillToReveal}
              onSkillRevealed={() => setSkillToReveal(undefined)}
              onOpenPluginSettings={key => { setPluginKeyToReveal(key); onSelectTab('plugins') }}
              onMoveDirectory={onMoveSkillDirectory}
              onRefresh={onRefreshSkills}
              onUpdateDirectory={onUpdateSkillDirectory}
              onRemoveDirectory={onRemoveSkillDirectory}
              onDeleteSkill={onDeleteSkill}
              onSaveFile={onSaveSkillFile}
              onUpdateAvailability={onUpdateSkillAvailability}
            />
          )}
      </div>
    </main>
  )
}
