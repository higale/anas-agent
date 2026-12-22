import type { IconFields } from './iconAppearance'
import type { PlatformConnectionFields } from './platformValue'
import type { PackageFilePreview } from './packageFiles'
import type { HelpDocumentId } from './helpDocuments'
import type { ProjectOperationResult } from './projectOperation'
import type { AgentAccessMode, AgentApi, AgentThreadCleanupResult } from './agentTypes'
import type { AgentCapabilities } from './agentCapabilities'
import type { ExpertSelection, ExpertSkillSource } from './expert'
import type { IconColor, IconName } from './iconAppearance'

export type { IconColor, IconName } from './iconAppearance'

export interface ProjectModelSelection {
  modelConfigId?: string
  modelParameterPresetId?: string | null
}

export interface Project extends ProjectModelSelection, IconFields {
  expert?: import('./expert').ExpertSelection
  id: string
  name: string
  icon?: IconName
  iconData?: string
  iconEmoji?: string
  iconColor?: IconColor
  pinned: boolean
  collapsed: boolean
  /** Undefined keeps automatic ordering until the group is reordered. */
  sortOrder?: number
  threadOrder?: string[]
  createdAt: string
  updatedAt: string
  accessMode?: AgentAccessMode
  codingMode: boolean
  compressionPrompt?: string
  prompt: string
  sourceFolders: string[]
  /** Explicit project resource roots. Missing means no project-scoped resources. */
  skillDirectories?: import('@shared/resourceIdentity').ResourceDirectory[]
  toolDirectories?: import('@shared/resourceIdentity').ResourceDirectory[]
  capabilities: AgentCapabilities
}

export const DEFAULT_WORKSPACE_PROJECT_ID = 'default-workspace'

export function isDefaultWorkspaceProject(project: Project): boolean {
  return project.id === DEFAULT_WORKSPACE_PROJECT_ID
}

export function compareProjects(left: Project, right: Project): number {
  const leftDefault = isDefaultWorkspaceProject(left)
  const rightDefault = isDefaultWorkspaceProject(right)
  if (leftDefault !== rightDefault) return leftDefault ? 1 : -1
  return Number(right.pinned) - Number(left.pinned)
    || (left.sortOrder === undefined ? (right.sortOrder === undefined ? 0 : -1)
      : right.sortOrder === undefined ? 1 : left.sortOrder - right.sortOrder)
    || Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
}

export interface ProjectCreateRequest extends ProjectModelSelection, IconFields {
  expert?: import('./expert').ExpertSelection
  accessMode?: AgentAccessMode
  codingMode: boolean
  compressionPrompt?: string
  prompt: string
  name: string
  icon?: IconName
  iconData?: string
  iconEmoji?: string
  iconColor?: IconColor
  sourceFolders: string[]
  skillDirectories?: import('@shared/resourceIdentity').ResourceDirectory[]
  toolDirectories?: import('@shared/resourceIdentity').ResourceDirectory[]
  capabilities: AgentCapabilities
}

export type ProjectUpdateRequest = ProjectCreateRequest & { expected?: Project }

export interface ProjectStateUpdate {
  pinned?: boolean
  collapsed?: boolean
}

export interface ProjectDeleteResult {
  projectId: string
  deletedThreadIds: string[]
}

export type ModelProtocol =
  | 'openai_responses'
  | 'openai_chat_completions'
  | 'anthropic_messages'

export interface ModelCapabilities {
  vision: boolean
  toolUse: boolean
}

export interface ModelParameterPreset {
  id: string
  name: string
  parameters: Record<string, unknown>
}

export type ModelParameterPresetMode = 'protocol_default' | 'custom' | 'none'

export interface ModelDefaults {
  parameters: Record<string, unknown>
  parameterPresetMode: ModelParameterPresetMode
  imageLimits?: import('./modelImageLimits').ModelImageLimits
  capabilities: ModelCapabilities
  stream: boolean
  maxContextTokens: number
  maxOutputTokens: number
  contextCompressionThreshold: number
  contextCompressionEnabled: boolean
}

export interface ModelProviderDefaults {
  anthropicUseBearer: boolean
  parameters: Record<string, unknown>
}

export interface ProviderModelConfig {
  id: string
  displayName: string
  model: string
  parameters: Record<string, unknown>
  parameterPresets?: ModelParameterPreset[]
  parameterPresetMode: ModelParameterPresetMode
  defaultParameterPresetId?: string
  imageLimits?: import('./modelImageLimits').ModelImageLimits
  capabilities: ModelCapabilities
  stream: boolean
  maxContextTokens: number
  maxOutputTokens: number
  contextCompressionThreshold: number
  contextCompressionEnabled: boolean
}

export interface ProviderModelConfigDetail extends ProviderModelConfig {
  index: number
}

export interface ProviderModelConfigSave {
  id?: string
  providerId: string
  displayName: string
  model: string
  parameters: Record<string, unknown>
  parameterPresets?: ModelParameterPreset[]
  parameterPresetMode: ModelParameterPresetMode
  defaultParameterPresetId?: string
  imageLimits?: import('./modelImageLimits').ModelImageLimits
  capabilities: ModelCapabilities
  stream: boolean
  maxContextTokens: number
  maxOutputTokens: number
  contextCompressionThreshold: number
  contextCompressionEnabled: boolean
}

export interface ModelProviderConfig extends IconFields {
  usage?: import('./usageMeter').UsageSettings
  id: string
  name: string
  iconData?: string
  protocol: ModelProtocol
  baseUrl: string
  modelListUrl: string
  apiKey?: string
  anthropicUseBearer?: boolean
  parameters: Record<string, unknown>
  models: ProviderModelConfigDetail[]
}

export interface ModelProviderConfigDetail extends ModelProviderConfig {
  index: number
}

export interface ModelProviderConfigSave extends IconFields {
  usage?: import('./usageMeter').UsageSettings
  id?: string
  name: string
  iconData?: string
  protocol: ModelProtocol
  baseUrl: string
  modelListUrl?: string
  apiKey: string
  anthropicUseBearer?: boolean
  parameters: Record<string, unknown>
}

export interface ResolvedModelConfig extends ProviderModelConfig {
  providerId: string
  providerName: string
  protocol: ModelProtocol
  baseUrl: string
  apiKey?: string
  anthropicUseBearer?: boolean
}

export interface ModelListRequest {
  volcengineCredentials?: import('./volcengine').VolcengineCredentials
  providerId?: string
  name?: string
  protocol: ModelProtocol
  baseUrl: string
  modelListUrl?: string
  model?: string
  apiKey?: string
}

export interface ModelListResponse {
  models: string[]
}

export type SubagentPreset = 'general-purpose' | 'web-researcher' | 'project-analyst'
export interface SubagentDefaults {
  enabled: boolean
  expert: ExpertSelection
  capabilities: AgentCapabilities
}

export interface SubagentConfig extends ProjectModelSelection {
  iconChoice?: import('./iconAppearance').IconChoice
  key?: string
  packageSkillSource?: import('./resourceIdentity').ResourceDirectory
  packageToolSource?: import('./resourceIdentity').ResourceDirectory
  expert?: ExpertSelection
  /** Public invocation ID; persisted selections use key. */
  id: string
  directory?: string
  index: number
  name: string
  /** Included by default; custom selections may grant access independently. */
  enabled: boolean
  preset?: SubagentPreset
  builtIn: boolean
  description: string
  systemPrompt: string
  capabilities: AgentCapabilities
}

export interface SubagentConfigSave extends ProjectModelSelection {
  iconChoice?: import('./iconAppearance').IconChoice
  key?: string
  expert?: ExpertSelection
  id: string
  originalId?: string
  index?: number
  name: string
  enabled: boolean
  description: string
  systemPrompt: string
  capabilities: AgentCapabilities
}

export interface McpServerConfigDetail extends PlatformConnectionFields {
  key?: string
  index: number
  name: string
  enabled: boolean
  type: McpServerType
  id: string
}

export type McpServerType = 'stdio' | 'http' | 'sse'

export interface McpServerConfigSave {
  name: string
  enabled: boolean
  type: McpServerType
  url?: import('./platformValue').PlatformValue<string>
  httpHeaders?: import('./platformValue').PlatformValue<Record<string, string>>
  id: string
  command?: import('./platformValue').PlatformValue<string>
  args: import('./platformValue').PlatformValue<string[]>
  workingDir?: import('./platformValue').PlatformValue<string>
  env: import('./platformValue').PlatformValue<Record<string, string>>
}

export interface McpServerUpdate {
  enabled?: boolean
}

export interface McpToolStatus {
  servers: Array<{
    id: string
    index: number
    name: string
    type: McpServerType
    state: 'idle' | 'starting' | 'ready' | 'degraded' | 'failed' | 'stopped'
    toolCount: number
    toolNames: string[]
    disabledTools?: string[]
    lastError?: string
    lastStartedAt?: string
  }>
  /** Saved discovery catalogs, including stopped servers; use servers[].state for connection status. */
  loaded: Array<{ id: string; index: number; name: string; toolCount: number; toolNames: string[] }>
  errors: Array<{ id: string; index: number; name: string; error: string }>
  tools: RuntimeToolDefinition[]
  toolNames: string[]
}

export interface RuntimeToolDefinition {
  name: string
  capabilityId?: string
  description: string
  parameters: Array<{ name: string; description: string; schema?: unknown }>
  inputSchema?: unknown
  definitionVariants?: Array<{ format: 'json' | 'freeform'; definition: Record<string, unknown> }>
  smartApprovalDefinition?: Record<string, unknown>
}

export interface RuntimeToolStatus {
  checkedAt: string
  tools: RuntimeToolDefinition[]
  toolNames: string[]
}

export type SelectedAttachmentKind = 'text' | 'image' | 'binary'

export interface SelectedAttachment {
  path: string
  name: string
  sourcePath?: string
  size: number
  kind: SelectedAttachmentKind
  mimeType: string
  contextPolicy: 'one_turn' | 'conversation'
  temporary?: boolean
  text?: string
  dataUri?: string
  url?: string
  truncated?: boolean
  skippedReason?: string
}

export interface InputHistoryItem {
  text: string
  pinned: boolean
  createdAt: string
  updatedAt: string
}

export interface InputHistorySnapshot {
  maxHistory: number
  items: InputHistoryItem[]
}

export type DataBackupResult = CompletedDataBackup
  | { error: 'invalid_skill'; skillPath: string }
  | { error: 'invalid_metadata'; relativePath: string }

export interface CompletedDataBackup {
  warnings?: string[]
  path: string
  backupDir: string
  fileCount: number
  size: number
}

export interface DataRestoreResult {
  path: string
  preRestoreBackupPath: string
  fileCount: number
  size: number
}

export interface StorageUsageValue {
  totalBytes: number
  approximate: boolean
  /** Whether the cleanup action has data to remove; absent means not determined. */
  hasData?: boolean
}

export type DataCleanupTarget =
  | 'input_history'
  | 'cache_folder'
  | 'temp_folder'
  | 'log_folder'
  | 'developer_http_trace'
  | 'unknown_files'

export type DataCleanupRequest = Partial<Record<DataCleanupTarget | 'agent_unpinned_threads' | 'memories', boolean>> & { unknown_file_paths?: string[] }

export interface DataCleanupResultItem {
  target: DataCleanupTarget | 'agent_unpinned_threads' | 'memories'
  path?: string
  ok: boolean
  skipped?: boolean
  error?: string
}

export interface DataCleanupResult {
  items: DataCleanupResultItem[]
  threads?: AgentThreadCleanupResult
  warnings?: string[]
}

export interface AppDataStorageUsageSnapshot {
  dataDirectory: StorageUsageValue
  developerHttpTrace: StorageUsageValue
  cleanup: Record<DataCleanupTarget, StorageUsageValue>
  unknownFiles: string[]
}

export interface AppAvatar {
  icon: import('./iconAppearance').IconChoice
  source: 'custom' | 'default'
}

export interface AttachmentPreview {
  path: string
  mimeType: string
  src: string
}

export interface AttachmentPreviewOptions {
  mode?: 'thumbnail' | 'original'
  size?: number
  projectId?: string
}

export type FileIconSize = 'small' | 'normal' | 'large'

export interface FileIconImage {
  path: string
  dataUri: string
}

export interface EnvFileSnapshot {
  path: string
  content: string
}

export interface ModelApiKeyEnvironmentVariable {
  name: string
  source: 'envFile' | 'system'
  hasValue: boolean
}

export interface LanguagePackSummary {
  code: string
  name: string
  author?: string
  builtIn: boolean
  userPath?: string
}

export interface LanguageResourcesSnapshot {
  langDir: string
  languages: LanguagePackSummary[]
  resources: Record<string, unknown>
}

export interface SpeechReplyConfig {
  enabled: boolean
  voice: string
  speed: number
}

export interface SpeechVoiceInfo {
  shortName: string
  gender: string
  detail: string
}

export interface SpeechGenerateRequest {
  requestId: string
  /** Plain text already cleaned before segmentation; synthesis must not reparse Markdown. */
  text: string
  voice: string
  speed: number
}

export type SpeechRendererWarningKind =
  | 'playback_media_error'
  | 'playback_start_failed'
  | 'generation_request_failed'

export interface SpeechRendererDiagnostics {
  token: number
  sequence: number
  textLength: number
  code?: number
}

export type RuntimeLogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'off'
export type AttachmentTextOverflowMode = 'truncate' | 'error'
export interface SidebarCollapsedSections {
  pinnedProjects: boolean
  projects: boolean
}

export type SidebarSectionId = keyof SidebarCollapsedSections

export type AppBuildInfo = {
  version: string
  environment: 'production'
  builtAt: string
} | {
  version: string
  environment: 'development'
  developmentVersion?: string
  builtAt?: string
}

export type ChatContentWidth = 'narrow' | 'wide' | 'adaptive'

export interface AgentFeatures {
  configuration: boolean
  profile: boolean
  environment: boolean
  applicationEnvironment: boolean
  subagents: boolean
  workspaceContext: boolean
  memory: boolean
  skills: boolean
  mcp: boolean
  planning: boolean
  commandExecution: boolean
  networkAccess: boolean
  backgroundTools: boolean
  fileRead: boolean
  fileWrite: boolean
}

export interface EnvironmentContextSettings {
  operatingSystem: boolean
  bundledRg: boolean
  currentDate: boolean
  applicationDataDirectory: boolean
  userHomeDirectory: boolean
  customInformationEnabled: boolean
  customInformation: string
}

export interface DetectedSystemEnvironmentTool {
  command: string
  version: string
}

export interface SystemEnvironmentDetection {
  content: string
  tools: DetectedSystemEnvironmentTool[]
}

export interface AppSettings {
  /** Empty uses the system Documents directory. */
  projectDefaultDirectory: string
  profile: AppProfile
  speechReply: SpeechReplyConfig
  language: string
  theme: string
  showThemeInTitlebar: boolean
  fontSize: number
  chatContentWidth: ChatContentWidth
  attachmentTextMaxChars: number
  attachmentTextOverflow: AttachmentTextOverflowMode
  logLevel: RuntimeLogLevel
  logRetentionDays: number
  maxModelCallsPerRun: number
  runningProcessDisplay: 'expanded' | 'collapsed'
  showModelRounds: boolean
  /** No selection pauses background memory generation; never inherits the chat model. */
  memoryMode: 'background' | 'foreground'
  memoryModelId?: string | null
  showMemoryActivityInTitlebar: boolean
  environmentContext: EnvironmentContextSettings
  sidebarVisible: boolean
  sidebarWidth: number
  workspacePanelWidth: number
  diffViewMode: 'inline' | 'side_by_side'
  diffFoldUnchanged: boolean
  diffWordWrap: boolean
  sidebarCollapsedSections: SidebarCollapsedSections
  backupDir: string
}

export type AppSettingsUpdate = Partial<Omit<AppSettings, 'profile' | 'speechReply'>>

export interface AssistantProfile {
  name: string
  role: string
  newAvatar: import('./iconChoice').AvatarRequest | null
  iconChoice?: import('./iconAppearance').IconChoice
}

export interface UserProfile {
  preferredName: string
  personalInfo: string
}

export interface AppProfile {
  assistant: AssistantProfile
  user: UserProfile
}

export interface AppProfileUpdate {
  assistant?: Partial<Omit<AssistantProfile, 'newAvatar' | 'iconChoice'>>
}

export interface AppConfigSnapshot {
  searchTools?: import('./searchTools').SearchTools
  experts?: import('./expert').Expert[]
  customTools: import('./toolPackages').ToolPackage[]
  providers: ModelProviderConfigDetail[]
  subagents: SubagentConfig[]
  mcpServers: McpServerConfigDetail[]
  settings: AppSettings
  defaultModelId?: string
  defaultModel?: ResolvedModelConfig
}

export interface AppConfigChange {
  config: 'settings' | 'models'
  key: string
  snapshot: AppConfigSnapshot
}

export type SkillRootKind = 'system' | 'user' | 'project' | 'external' | 'plugin' | 'subagent' | 'expert'

export interface SkillRootSummary {
  id: string
  entries?: import('./resourceTree').ResourceEntry[]
  packageOwned?: boolean
  kind: SkillRootKind
  name: string
  path: string
  /** Current physical source directory; not part of the saved reference. */
  resolvedPath?: string
  removable: boolean
  available: boolean
  issue?: 'not_found' | 'not_directory' | 'unreadable'
}

export interface SkillSummary {
  id: string
  packageOwned?: boolean
  rootId: string
  name: string
  description: string
  compatibility?: string
  enabled: boolean
  /** Saved enabled choice before plugin-level disabled restrictions. */
  configuredEnabled?: boolean
  dirPath: string
  linked: boolean
  linkTarget?: string
  resolvedDirPath?: string
  relativePath: string
  source: SkillRootKind
  rootName: string
  shortcut?: string
  manualShortcut?: string
  shadowedBy?: string
  loadError?: SkillLoadIssue
}

export type SkillLoadIssueCode =
  | 'yaml_parse_failed'
  | 'missing_frontmatter'
  | 'missing_name'
  | 'invalid_name'
  | 'name_mismatch'
  | 'missing_description'
  | 'empty_instructions'
  | 'invalid_frontmatter_field'
  | 'missing_skill_file'
  | 'unreadable_skill_file'

export interface SkillLoadIssue {
  code: SkillLoadIssueCode
  detail?: string
  name?: string
  expected?: string
}

export interface SkillSnapshot {
  projectId?: string
  roots: SkillRootSummary[]
  skills: SkillSummary[]
}

export interface SkillCatalogInput {
  projectId?: string
  skillDirectories?: import('@shared/resourceIdentity').ResourceDirectory[]
  expertSources?: ExpertSkillSource[]
}

export type SkillFileNode = import('./packageFiles').PackageFileNode
export interface SkillFilePreview extends PackageFilePreview { skillId: string; rootPath: string }

export interface SkillAvailabilityUpdate {
  enabled: boolean
}

export interface SkillRootUpdate {
  id: string
  name: string
}

export type SkillDirectoryAddResult =
  | { status: 'cancelled' }
  | { status: 'added'; directory: import('./resourceIdentity').ResourceDirectory }

export type SkillImportError =
  | { code: 'already_exists'; name: string }
  | { code: 'invalid_directory' }
  | { code: 'invalid_skill'; issue: SkillLoadIssue }
  | { code: 'failed'; detail?: string }

export interface SkillImportBatch {
  names: string[]
  failures: { name: string; error: SkillImportError; stagingPath?: string }[]
}

export type SkillImportResult =
  | { status: 'cancelled' }
  | ({ status: 'completed' } & SkillImportBatch)
  | { status: 'error'; error: SkillImportError }

export type ToolImportResult =
  | { status: 'cancelled' }
  | { status: 'imported'; ids: string[]; names: string[] }
  | { status: 'error'; error: import('./toolPackages').ToolImportError }

export type SkillInvocationErrorCode = 'user_unavailable' | 'manual_unavailable' | 'source_not_found' | 'source_skill_not_found' | 'source_changed' | 'skill_not_found' | 'skill_invalid'

export interface SkillInvocationResult {
  handled: boolean
  promptText: string
  displayText: string
  errorCode?: SkillInvocationErrorCode
}

export interface GaleApi {
  experts: {
    pluginRequest(id: string, method: keyof import('./plugins').PluginsApi, args: unknown[]): Promise<unknown>
    mcpStatus(id: string): Promise<McpToolStatus>
    setMcpRunning(id: string, serverId: string, running: boolean): Promise<McpToolStatus>
    onMcpStatusChanged(callback: (key: string) => void): () => void
    nextName(rootId: string): Promise<string>
    save(expert: import('./expert').ExpertSave, expected: import('./expert').Expert | null, createSource?: import('./expertPackages').ExpertPackageSource): Promise<import('./expert').Expert>
    delete(id: string, expected: import('./expert').Expert): Promise<void>
    move(id: string, direction: -1 | 1): Promise<void>
    roots(): Promise<import('./expertPackages').ExpertRootSummary[]>
    addDirectory(): Promise<boolean>
    updateDirectory(id: string, update: import('./expertPackages').ExpertDirectoryUpdate): Promise<void>
    import(source: import('./expertPackages').ExpertPackageSource): Promise<boolean>
    newSkillDraft(id: string): Promise<import('./packageFiles').PackageFilePreview>
    saveResource(id: string, kind: 'skill' | 'tool', entry: string | undefined, content: string, expected?: import('./packageFiles').PackageFileUpdate): Promise<string>
    deleteResource(id: string, kind: 'skill' | 'tool', entry: string, expected: import('./expertResources').ExpertResourceRemoval): Promise<void>
    importResources(id: string, kind: 'skill' | 'tool'): Promise<import('./expertResources').ExpertResourceImportResult>
    previewReference(reference: import('./expertResources').ExpertExternalReference): Promise<{ names: string[]; errors: Array<{ name: string; error: string }> }>
    resources(id: string): Promise<import('./packageResources').PackageResourceCatalog>
    listFiles(id: string, path?: string): Promise<import('./packageFiles').PackageFileNode[]>
    readFile(id: string, path: string): Promise<import('./packageFiles').PackageFilePreview>
    saveFile(id: string, path: string, update: import('./packageFiles').PackageFileUpdate): Promise<import('./packageFiles').PackageFilePreview>
  }
  preferences: import('./preferenceMemory').PreferenceMemoryApi
  panels: import('./panels').PanelsApi
  usage: import('./usageMeter').UsageApi
  plugins: import('./plugins').PluginsApi
  recovery: import('./recovery').RecoveryApi
  speechInput: import('./speechInput').SpeechInputApi
  agent: AgentApi
  projects: {
    getDefaultDirectory(): Promise<string>
    list(): Promise<Project[]>
    reorder(request: import('./sidebarOrder').SidebarReorderRequest): Promise<Project[]>
    create(request: ProjectCreateRequest): Promise<ProjectOperationResult<Project>>
    update(projectId: string, request: ProjectUpdateRequest): Promise<ProjectOperationResult<Project>>
    updateState(projectId: string, update: ProjectStateUpdate): Promise<Project>
    delete(projectId: string): Promise<ProjectDeleteResult>
    deleteThreads(projectId: string): Promise<ProjectDeleteResult>
    openSourceFolder(projectId: string, sourceFolder?: string): Promise<string>
    fromDroppedFiles(files: File[]): Promise<ProjectOperationResult<string[]>>
    chooseSourceFolders(multiple?: boolean): Promise<ProjectOperationResult<string[]>>
    chooseSkillDirectories(): Promise<ProjectOperationResult<import('@shared/resourceIdentity').ResourceDirectory[]>>
    chooseToolDirectories(): Promise<ProjectOperationResult<import('@shared/resourceIdentity').ResourceDirectory[]>>
  }
  config: {
    get(): Promise<AppConfigSnapshot>
    selectDefaultModel(modelConfigId: string | null): Promise<AppConfigSnapshot>
    saveModelProvider(provider: ModelProviderConfigSave): Promise<AppConfigSnapshot>
    deleteModelProvider(providerId: string): Promise<AppConfigSnapshot>
    moveModelProvider(providerId: string, direction: -1 | 1): Promise<AppConfigSnapshot>
    saveProviderModel(model: ProviderModelConfigSave): Promise<AppConfigSnapshot>
    addProviderModels(models: ProviderModelConfigSave[]): Promise<AppConfigSnapshot>
    deleteProviderModel(providerId: string, modelConfigId: string): Promise<AppConfigSnapshot>
    moveProviderModel(providerId: string, modelConfigId: string, direction: -1 | 1): Promise<AppConfigSnapshot>
    saveCustomTool(tool: import('./customTools').CustomToolSave): Promise<string>
    deleteCustomTool(id: string, expected: Pick<import('./toolPackages').ToolPackage, 'directory' | 'definition'> & { rootPath: string }): Promise<void>
    moveCustomTool(id: string, direction: -1 | 1): Promise<void>
    listSubagentRoots(): Promise<import('./subagentPackages').SubagentRootSummary[]>
    nextSubagentName(rootId: string): Promise<string>
    addSubagentDirectory(): Promise<boolean>
    updateSubagentDirectory(id: string, update: import('./subagentPackages').SubagentDirectoryUpdate): Promise<void>
    importSubagentPackage(source: { id: string; path: string }): Promise<string[] | null>
    subagentResources(id: string): Promise<import('./packageResources').PackageResourceCatalog>
    listSubagentFiles(id: string, path?: string): Promise<import('./packageFiles').PackageFileNode[]>
    readSubagentFile(id: string, path: string): Promise<import('./packageFiles').PackageFilePreview>
    saveSubagentFile(id: string, path: string, update: import('./packageFiles').PackageFileUpdate): Promise<import('./packageFiles').PackageFilePreview>
    saveSubagent(subagent: SubagentConfigSave, expected: SubagentConfig | null, createSource?: { id: string; path: string }): Promise<SubagentConfig>
    deleteSubagent(id: string, expected: SubagentConfig): Promise<void>
    moveSubagent(index: number | string, direction: -1 | 1): Promise<SubagentConfig[]>
    getCachedModels(request: ModelListRequest): Promise<ModelListResponse | null>
    fetchModels(request: ModelListRequest): Promise<ModelListResponse>
    getSearchTools(): Promise<import('./searchTools').SearchToolSnapshot>
    saveSearchTool(id: import('./searchTools').SearchToolId, config: import('./searchTools').SearchToolConfig): Promise<import('./searchTools').SearchToolSnapshot>
    testSearchTool(id: import('./searchTools').SearchToolId, config: import('./searchTools').SearchToolConfig): Promise<import('./searchTools').SearchTestResult>
    updateSettings(settings: AppSettingsUpdate): Promise<AppConfigSnapshot>
    updateProfile(profile: AppProfileUpdate): Promise<AppConfigSnapshot>
    onChanged(listener: (change: AppConfigChange) => void): () => void
    updateSpeechReply(settings: Partial<SpeechReplyConfig>): Promise<AppConfigSnapshot>
    updateMcpServer(id: string, update: McpServerUpdate): Promise<McpServerConfigDetail>
    saveMcpServer(server: McpServerConfigSave, expected: McpServerConfigDetail | null): Promise<McpServerConfigDetail>
    deleteMcpServer(id: string, expected: McpServerConfigDetail): Promise<void>
    moveMcpServer(id: string, direction: -1 | 1): Promise<string[]>
  }
  tools: {
    setEnabled(id: string, enabled: boolean): Promise<void>
    validateSchema(schema: unknown): Promise<void>
    get(input?: import('./toolPackages').ToolCatalogInput): Promise<import('./toolPackages').ToolSnapshot>
    refresh(): Promise<AppConfigSnapshot>
    importDirectories(rootId: string, expectedDirectory: string): Promise<ToolImportResult>
    addDirectory(): Promise<{ status: 'added' | 'cancelled' }>
    updateDirectory(id: string, update: import('./resourceIdentity').ResourceDirectoryUpdate): Promise<void>
    removeDirectory(id: string): Promise<void>
    moveDirectory(id: string, direction: -1 | 1): Promise<void>
    listFiles(id: string, relativePath?: string, toolDirectories?: import('@shared/resourceIdentity').ResourceDirectory[]): Promise<import('./packageFiles').PackageFileNode[]>
    createFile(id: string, relativePath: string, expectedDirectory: string, toolDirectories?: import('@shared/resourceIdentity').ResourceDirectory[]): Promise<import('./packageFiles').PackageFilePreview>
    fileExists(id: string, relativePath: string, toolDirectories?: import('@shared/resourceIdentity').ResourceDirectory[]): Promise<boolean>
    readFile(id: string, relativePath: string, toolDirectories?: import('@shared/resourceIdentity').ResourceDirectory[]): Promise<import('./packageFiles').PackageFilePreview>
    saveFile(id: string, relativePath: string, update: import('./packageFiles').PackageFileUpdate, toolDirectories?: import('@shared/resourceIdentity').ResourceDirectory[]): Promise<import('./packageFiles').PackageFilePreview>
  }
  skills: {
    newDraft(rootId: string): Promise<import('./packageFiles').PackageFilePreview>
    create(rootId: string, content: string, expectedDirectory: string): Promise<string>
    delete(skillId: string, expected: Pick<SkillSummary, 'dirPath' | 'linked' | 'linkTarget' | 'resolvedDirPath'> & { rootPath: string }): Promise<void>
    get(input?: SkillCatalogInput): Promise<SkillSnapshot>
    getShortcuts(projectId: string): Promise<SkillSnapshot>
    listFiles(projectId: string | undefined, skillId: string, relativePath?: string): Promise<SkillFileNode[]>
    readFile(projectId: string | undefined, skillId: string, relativePath: string): Promise<SkillFilePreview>
    saveFile(projectId: string | undefined, skillId: string, relativePath: string, update: import('./packageFiles').PackageFileUpdate & { rootPath: string }): Promise<SkillFilePreview>
    invoke(projectId: string | undefined, name: string, sourceId: string | undefined, args: string, includeDisabled?: boolean, expectedSource?: import('./skillShortcuts').SkillShortcutSource): Promise<SkillInvocationResult>
    updateAvailability(projectId: string | undefined, skillId: string, settings: SkillAvailabilityUpdate): Promise<SkillAvailabilityUpdate>
    addDirectory(projectId?: string): Promise<SkillDirectoryAddResult>
    importDirectories(rootId: string, expectedDirectory: string): Promise<SkillImportResult>
    updateDirectory(rootId: string, update: SkillRootUpdate): Promise<import('./resourceIdentity').ResourceDirectory>
    removeDirectory(rootId: string): Promise<void>
    moveDirectory(rootId: string, direction: -1 | 1): Promise<import('./resourceIdentity').ResourceDirectory[]>
  }
  mcp: {
    status(): Promise<McpToolStatus | null>
    setRunning(id: string, running: boolean): Promise<McpToolStatus>
    setToolsEnabled(id: string, names: string[], enabled: boolean): Promise<McpToolStatus>
    onStatus(listener: (status: McpToolStatus) => void): () => void
  }
  files: {
    openText(): Promise<SelectedAttachment[]>
    fromDroppedFiles(files: File[]): Promise<SelectedAttachment[]>
    readAttachments(paths: string[]): Promise<SelectedAttachment[]>
    releaseTemporaryAttachments(paths: string[]): Promise<void>
    retainTemporaryAttachment(path: string, projectId: string): Promise<string>
    readAttachmentPreview(path: string, options?: AttachmentPreviewOptions): Promise<AttachmentPreview | null>
    saveImage(dataUri: string): Promise<string | null>
    readFileIcon(path: string, size?: FileIconSize): Promise<FileIconImage | null>
    openDirectory(path: string): Promise<string>
    showItemInFolder(path: string, projectId?: string): Promise<string>
    getPathForFile(file: File): string
    readIconImageSource(path: string): Promise<import('./iconImageEdit').IconImageSourceFile>
    getAvatar(): Promise<AppAvatar>
    setAvatar(icon: import('./iconAppearance').IconChoice): Promise<AppAvatar>
    clearAvatar(): Promise<AppAvatar>
    onAvatarChanged(listener: (avatar: AppAvatar) => void): () => void
  }
  inputHistory: {
    get(): Promise<InputHistorySnapshot>
    add(text: string): Promise<InputHistorySnapshot>
    remove(text: string): Promise<InputHistorySnapshot>
    setPinned(text: string, pinned: boolean): Promise<InputHistorySnapshot>
  }
  speech: {
    generate(request: SpeechGenerateRequest): Promise<Uint8Array>
    cancel(requestId: string): Promise<void>
    listVoices(forceRefresh?: boolean): Promise<SpeechVoiceInfo[]>
    logWarning(kind: SpeechRendererWarningKind, diagnostics: SpeechRendererDiagnostics): Promise<void>
  }
  app: {
    getResourcePlatform(): Promise<import('./platformValue').ResourcePlatform>
    getBuildInfo(): Promise<AppBuildInfo>
    toggleDevTools(): Promise<void>
    restartInConsole(): Promise<void>
    getIcon(): Promise<string | undefined>
    getRuntimeTools(): Promise<RuntimeToolStatus>
    onAboutRequested(listener: () => void): () => void
    onZoomChanged(listener: (zoom: number) => void): () => void
    quit(): Promise<void>
    openExternalUrl(url: string): Promise<string>
    readHelp(documentId: HelpDocumentId): Promise<string>
    onHelpRequested(listener: () => void): () => void
    openDataDir(): Promise<string>
    openElectronUserDataDir(): Promise<string>
    openPath(path: string): Promise<string>
    showItemInFolder(path: string): Promise<string>
    openLogDir(): Promise<string>
    openLogViewer(): Promise<string>
    getDataStorageUsage(): Promise<AppDataStorageUsageSnapshot>
    getDeveloperHttpTraceUsage(): Promise<StorageUsageValue>
    getDeveloperHttpTraceEnabled(): Promise<boolean>
    setDeveloperHttpTraceEnabled(enabled: boolean): Promise<boolean>
    openDeveloperHttpTraceDir(): Promise<string>
    readEnvFile(): Promise<EnvFileSnapshot>
    listApiKeyEnvironmentVariables(): Promise<ModelApiKeyEnvironmentVariable[]>
    saveEnvFile(content: string): Promise<EnvFileSnapshot>
    detectSystemEnvironment(): Promise<SystemEnvironmentDetection>
    getLanguageResources(): Promise<LanguageResourcesSnapshot>
    backupData(): Promise<DataBackupResult | null>
    selectDataRestoreBackup(): Promise<string | null>
    restoreData(sourcePath: string): Promise<DataRestoreResult>
    cleanupData(request: DataCleanupRequest): Promise<DataCleanupResult>
  }
}
