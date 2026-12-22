import { mcpDefinitionKey, mcpSaveConflict } from '@shared/mcpConfigIdentity'
import { mcpServerWriter } from './mcpServerStore'
import { newResourceKey } from '../resourceRegistration'
import type { AppConfigChange, McpServerConfigDetail, McpToolStatus } from '@shared/types'
import { parseMcpToolCatalog, type McpToolCatalog } from '@shared/mcpCatalog'
import { mcpConfigKey } from './mcpServerConfigMapper'
// Skill settings keep their domain store and serialized mutation queue.
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { subagentSaveConflict } from '@shared/subagentPackages'
import { dirname } from 'node:path'
import type { CustomToolSave } from '@shared/customTools'
import { listToolSnapshot, saveToolPackage, deleteToolPackage, moveToolPackage } from '../toolsStore'
import { clampSpeechReplySpeed, defaultSpeechReplyVoice } from '@shared/speechText'
import { parseSearchTools, searchToolIssues, validateSearchConfig } from './searchTools'
import type { SearchToolId, SearchToolConfig, SearchToolSnapshot } from '@shared/searchTools'
import type { AppConfigSnapshot, AppProfile, AppProfileUpdate, AppSettings, AppSettingsUpdate, AttachmentTextOverflowMode, ChatContentWidth, McpServerConfigSave, McpServerUpdate, ModelProviderConfig, ModelProviderConfigSave, ProviderModelConfigSave, ResolvedModelConfig, RuntimeLogLevel, SidebarCollapsedSections, SpeechReplyConfig, SubagentConfigSave } from '@shared/types'
import { normalizeSidebarWidth, normalizeUiFontSize, normalizeWorkspacePanelWidth } from '@shared/uiPreferences'
import { mcpServerConfigDetail, normalizeMcpDefinition, normalizeMcpServer, resolveMcpDefinition, rawMcpServerFromSave, type McpServerConfig } from './mcpServerConfigMapper'
import { usageFromRaw, usageToRaw } from './modelConfigMapper'
import { modelProviderConfigDetail, normalizeModelProvider, normalizeProviderModel, rawModelProviderFromSave, rawProviderModelFromSave, resolveModelConfig } from './modelConfigMapper'
import {
  asRecord,
  readBundledRawConfig,
  readRawConfig,
  readSettingsDocument,
  userSettingsConfigExists,
  writeRawMcpServersConfig,
  writeRawModelsConfig,
  writeRawSettingsConfig,
  writeRawSubagentsConfig,
  type RawAppConfig,
  type RawAppSettings,
  type RawMcpServer
} from './rawAppConfig'
import { normalizeSubagent, rawSubagentFromSave } from './subagentConfigMapper'
import { validateAvatarChoice } from '../avatarImage'
import type { IconChoice } from '@shared/iconAppearance'
import { normalizeAppProfile, rawAppProfile } from './profileConfig'
import { runtimeLog } from '../runtimeLogger'
import { resolveDefaultProfile } from '../languageStore'
import { armCurrentAgentToolEffect } from '../agent/toolEffectScope'

export type { McpServerConfig } from './mcpServerConfigMapper'

export interface McpRuntimeConfigSnapshot {
  enabled: boolean
  servers: McpServerConfig[]
  errors?: McpToolStatus['servers']
  unavailableCatalogs?: McpToolStatus['loaded']
}

let configMutationTail: Promise<void> = Promise.resolve()
const appConfigChangeListeners = new Set<(change: AppConfigChange) => void>()

export interface ConfigValueUpdateResult {
  changed: boolean
  config: 'settings'
  key: string
  snapshot: AppConfigSnapshot
  value: unknown
}

export const assistantNewAvatarKey = 'profile.assistant.new_avatar'

export function onAppConfigChanged(listener: (change: AppConfigChange) => void): () => void {
  appConfigChangeListeners.add(listener)
  return () => appConfigChangeListeners.delete(listener)
}

function emitAppConfigChanged(change: AppConfigChange): void {
  for (const listener of appConfigChangeListeners) {
    try {
      listener(change)
    } catch (reason) {
      try {
        runtimeLog('warn', 'config', 'A config change listener failed after the config was saved.', { error: reason })
      } catch {
        // Config persistence has already committed; observer failures must not change its result.
      }
    }
  }
}

async function savedModelsSnapshot(): Promise<AppConfigSnapshot> {
  const snapshot = await getAppConfigSnapshot()
  emitAppConfigChanged({ config: 'models', key: 'providers', snapshot })
  return snapshot
}

function serializeConfigMutation<T>(mutation: () => Promise<T>): Promise<T> {
  const result = configMutationTail.then(mutation, mutation)
  configMutationTail = result.then(() => undefined, () => undefined)
  return result
}

export async function initializeAppProfile(): Promise<void> {
  return serializeConfigMutation(async () => {
    if (await userSettingsConfigExists()) return
    const bundled = await readBundledRawConfig()
    const settings = normalizeSettings(bundled)
    bundled.settings = {
      ...bundled.settings,
      profile: rawAppProfile(await resolveDefaultProfile(settings.language))
    }
    await writeRawSettingsConfig(bundled)
  })
}

function assertUniqueMcpServerIds(servers: unknown[]): void {
  const seen = new Map<string, number>()
  servers.forEach((server, index) => {
    const id = normalizeMcpDefinition(server, index).id
    const existingIndex = seen.get(id)
    if (existingIndex !== undefined) {
      throw new Error(`MCP server ID "${id}" is already used by server ${existingIndex + 1}.`)
    }
    seen.set(id, index)
  })
}

function assertUniqueModelConfigIds(providers: NonNullable<RawAppConfig['providers']>): void {
  const providerIds = new Map<string, number>()
  const modelIds = new Map<string, string>()
  providers.forEach((rawProvider, providerIndex) => {
    const provider = normalizeModelProvider(rawProvider, providerIndex)
    const existingProviderIndex = providerIds.get(provider.id)
    if (existingProviderIndex !== undefined) {
      throw new Error(`Provider ID "${provider.id}" is already used by provider ${existingProviderIndex + 1}.`)
    }
    providerIds.set(provider.id, providerIndex)
    for (const model of provider.models) {
      const existingProviderName = modelIds.get(model.id)
      if (existingProviderName) {
        throw new Error(`Model configuration ID "${model.id}" is already used by providers "${existingProviderName}" and "${provider.name}".`)
      }
      modelIds.set(model.id, provider.name)
    }
  })
}

function assertUniqueSubagentIds(subagents: NonNullable<RawAppConfig['subagents']>): void {
  const seen = new Map<string, number>()
  subagents.forEach((subagent, index) => {
    const name = normalizeSubagent(subagent, index).id.toLowerCase()
    const existingIndex = seen.get(name)
    if (existingIndex !== undefined) {
      throw new Error(`Subagent ID "${name}" is already used by subagent ${existingIndex + 1}.`)
    }
    seen.set(name, index)
  })
}

function requireString(value: unknown, key: string): string {
  if (typeof value === 'string') return value
  throw new Error(`Config value ${key} must be a string.`)
}

function requireBoolean(value: unknown, key: string): boolean {
  if (typeof value === 'boolean') return value
  throw new Error(`Config value ${key} must be a boolean.`)
}

function requireNumber(value: unknown, key: string): number {
  if (typeof value === 'number') return value
  throw new Error(`Config value ${key} must be a number.`)
}

function normalizeRuntimeLogLevel(value: unknown): RuntimeLogLevel {
  return value === 'trace' || value === 'debug' || value === 'info' || value === 'warn' || value === 'error' || value === 'off'
    ? value
    : 'info'
}

function normalizeTheme(value: unknown): string {
  return value === 'light' || value === 'dark' ? value : 'system'
}

function normalizeMaxModelCallsPerRun(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(9999, Math.max(0, Math.floor(value)))
    : 0
}

function normalizeLogRetentionDays(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(3650, Math.max(0, Math.floor(value)))
    : 14
}

function normalizeAttachmentTextMaxChars(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(2_000_000, Math.max(1_000, Math.floor(value)))
    : 200_000
}

function normalizeAttachmentTextOverflow(value: unknown): AttachmentTextOverflowMode {
  return value === 'truncate' || value === 'error' ? value : 'truncate'
}

function normalizeChatContentWidth(value: unknown): ChatContentWidth {
  return value === 'wide' || value === 'adaptive' ? value : 'narrow'
}

function normalizeSidebarCollapsedSections(raw: RawAppConfig): SidebarCollapsedSections {
  const sections = raw.settings?.sidebar_collapsed_sections
  if (!sections) throw new Error('Config setting settings.sidebar_collapsed_sections is missing.')
  return {
    pinnedProjects: requireBoolean(sections.pinned_projects === undefined ? false : sections.pinned_projects, 'settings.sidebar_collapsed_sections.pinned_projects'),
    projects: requireBoolean(sections.projects, 'settings.sidebar_collapsed_sections.projects'),
  }
}

function normalizeEnvironmentContext(raw: RawAppConfig): AppSettings['environmentContext'] {
  const context = raw.settings?.environment_context
  if (!context) throw new Error('Config setting settings.environment_context is missing.')
  return {
    operatingSystem: requireBoolean(context.operating_system, 'settings.environment_context.operating_system'),
    bundledRg: context.bundled_rg === undefined || requireBoolean(context.bundled_rg, 'settings.environment_context.bundled_rg'),
    currentDate: requireBoolean(context.current_date, 'settings.environment_context.current_date'),
    applicationDataDirectory: requireBoolean(
      context.application_data_directory,
      'settings.environment_context.application_data_directory'
    ),
    userHomeDirectory: requireBoolean(context.user_home_directory, 'settings.environment_context.user_home_directory'),
    customInformationEnabled: requireBoolean(
      context.custom_information_enabled,
      'settings.environment_context.custom_information_enabled'
    ),
    customInformation: requireString(context.custom_information, 'settings.environment_context.custom_information')
  }
}

function normalizeMemoryMode(value: unknown): 'background' | 'foreground' {
  if (value === undefined || value === 'background') return 'background'
  if (value === 'foreground') return value
  throw new Error('Invalid settings.memory_mode.')
}

function normalizeMemoryModelId(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || !value.trim()) throw new Error('settings.memory_model_id must be a model ID or null.')
  return value
}

function normalizeRunningProcessDisplay(value: unknown): AppSettings['runningProcessDisplay'] {
  if (value === undefined) return 'expanded'
  if (value !== 'expanded' && value !== 'collapsed') throw new Error('settings.running_process_display must be expanded or collapsed.')
  return value
}

function normalizeSettings(raw: RawAppConfig): AppSettings {
  const settings = raw.settings
  if (!settings) throw new Error('Config settings are missing.')
  return {
    projectDefaultDirectory: settings.project_default_directory === undefined ? '' : requireString(settings.project_default_directory, 'settings.project_default_directory').trim(),
    profile: normalizeAppProfile(settings.profile),
    speechReply: normalizeSpeechReply(raw),
    language: requireString(settings.language, 'settings.language'),
    theme: normalizeTheme(settings.theme),
    showThemeInTitlebar: settings.show_theme_in_titlebar === undefined || requireBoolean(settings.show_theme_in_titlebar, 'settings.show_theme_in_titlebar'),
    fontSize: normalizeUiFontSize(settings.font_size),
    chatContentWidth: normalizeChatContentWidth(settings.chat_content_width),
    attachmentTextMaxChars: normalizeAttachmentTextMaxChars(settings.attachment_text_max_chars),
    attachmentTextOverflow: normalizeAttachmentTextOverflow(settings.attachment_text_overflow),
    logLevel: normalizeRuntimeLogLevel(settings.log_level),
    logRetentionDays: normalizeLogRetentionDays(settings.log_retention_days),
    maxModelCallsPerRun: normalizeMaxModelCallsPerRun(settings.max_model_calls_per_run),
    runningProcessDisplay: normalizeRunningProcessDisplay(settings.running_process_display),
    showModelRounds: settings.show_model_rounds === undefined || requireBoolean(settings.show_model_rounds, 'settings.show_model_rounds'),
    memoryMode: normalizeMemoryMode(settings.memory_mode),
    memoryModelId: normalizeMemoryModelId(settings.memory_model_id),
    showMemoryActivityInTitlebar: settings.show_memory_activity_in_titlebar === undefined || requireBoolean(settings.show_memory_activity_in_titlebar, 'settings.show_memory_activity_in_titlebar'),
    environmentContext: normalizeEnvironmentContext(raw),
    sidebarVisible: requireBoolean(settings.sidebar_visible, 'settings.sidebar_visible'),
    sidebarWidth: normalizeSidebarWidth(settings.sidebar_width),
    workspacePanelWidth: normalizeWorkspacePanelWidth(settings.workspace_panel_width),
    diffViewMode: settings.diff_view_mode === 'side_by_side' ? 'side_by_side' : 'inline',
    diffFoldUnchanged: requireBoolean(settings.diff_fold_unchanged, 'settings.diff_fold_unchanged'),
    diffWordWrap: requireBoolean(settings.diff_word_wrap, 'settings.diff_word_wrap'),
    sidebarCollapsedSections: normalizeSidebarCollapsedSections(raw),
    backupDir: requireString(settings.backup_dir, 'settings.backup_dir')
  }
}

function normalizeSpeechReply(raw: RawAppConfig): SpeechReplyConfig {
  const speechReply = raw.settings?.speech_reply
  if (!speechReply) throw new Error('Config setting settings.speech_reply is missing.')
  return {
    enabled: requireBoolean(speechReply.enabled, 'settings.speech_reply.enabled'),
    voice: defaultSpeechReplyVoice(requireString(speechReply.voice, 'settings.speech_reply.voice')),
    speed: clampSpeechReplySpeed(requireNumber(speechReply.speed, 'settings.speech_reply.speed'))
  }
}

export async function getAppConfigSnapshot(): Promise<AppConfigSnapshot> {
  const [raw, catalog] = await Promise.all([readRawConfig(), listToolSnapshot()])
  return { ...normalizeAppConfigSnapshot(raw), customTools: catalog.tools }
}

/** Read display settings without waiting for tool-directory discovery. */
export async function getAppSettings(): Promise<AppSettings> {
  return normalizeSettings(await readRawConfig())
}

/** Panel artwork uses resource definitions without waiting for tool discovery. */
export async function getAppResourceAppearance(): Promise<Pick<AppConfigSnapshot, 'settings' | 'subagents' | 'experts'>> {
  const raw = await readRawConfig()
  return { settings: normalizeSettings(raw), subagents: (raw.subagents ?? []).map(normalizeSubagent), experts: raw.experts ?? [] }
}

export function normalizeAppConfigSnapshot(raw: RawAppConfig): AppConfigSnapshot {
  const settings = normalizeSettings(raw)
  const providers = (raw.providers ?? []).map(normalizeModelProvider)
  assertUniqueModelConfigIds(raw.providers ?? [])
  const providerDetails = providers.map(modelProviderConfigDetail)
  const resolvedModels = providers.flatMap((provider) => provider.models.map((model) => resolveModelConfig(provider, model)))
  const subagents = (raw.subagents ?? []).map(normalizeSubagent)
  assertUniqueSubagentIds(raw.subagents ?? [])
  assertUniqueMcpServerIds(raw.mcp_servers ?? [])
  const mcpServers = (raw.mcp_servers ?? []).map(mcpServerConfigDetail)
  const mcpKeys = mcpServers.flatMap(server => server.key === undefined ? [] : [server.key])
  if (new Set(mcpKeys).size !== mcpKeys.length) throw new Error('Duplicate MCP registration key.')
  const defaultModelId = raw.settings?.default_model_id ?? undefined
  const defaultModel = defaultModelId
    ? resolvedModels.find((model) => model.id === defaultModelId)
    : undefined
  if (defaultModelId && !defaultModel) {
    throw new Error(`Default model configuration ID "${defaultModelId}" is not configured.`)
  }
  return { searchTools: parseSearchTools(raw.settings?.search_tools), experts: raw.experts ?? [], customTools: [], providers: providerDetails, subagents, mcpServers, settings, defaultModelId, defaultModel }
}

const maxConfigValueBytes = 256 * 1024
const maxConfigValueDepth = 32
const configKeyPattern = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/

function canonicalConfigValue(value: unknown, seen: Set<object>, depth: number): unknown {
  if (depth > maxConfigValueDepth) throw new Error('Config value nesting is too deep.')
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Config values must contain only finite numbers.')
    return value
  }
  if (!value || typeof value !== 'object') {
    throw new Error('Config values must be valid JSON values.')
  }
  if (seen.has(value)) throw new Error('Config values must not contain cycles.')
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map((item) => canonicalConfigValue(item, seen, depth + 1))
    }
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error('Config object values must be plain JSON objects.')
    }
    const result = Object.create(null) as Record<string, unknown>
    for (const key of Object.keys(value).sort()) {
      result[key] = canonicalConfigValue((value as Record<string, unknown>)[key], seen, depth + 1)
    }
    return result
  } finally {
    seen.delete(value)
  }
}

function configValueJson(value: unknown): string {
  const json = JSON.stringify(canonicalConfigValue(value, new Set(), 0))
  if (Buffer.byteLength(json, 'utf8') > maxConfigValueBytes) {
    throw new Error(`Config value exceeds the ${maxConfigValueBytes}-byte limit.`)
  }
  return json
}

function cloneConfigValue(value: unknown): unknown {
  return JSON.parse(configValueJson(value)) as unknown
}

function settingsKeySegments(key: string): string[] {
  const normalized = key.trim()
  if (!configKeyPattern.test(normalized)) {
    throw new Error('Config key must be a dot-separated snake_case settings path.')
  }
  return normalized.split('.')
}

function readSettingsPath(root: unknown, segments: readonly string[]): { found: boolean; value?: unknown } {
  let current = root
  for (const segment of segments) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return { found: false }
    const record = current as Record<string, unknown>
    if (!Object.hasOwn(record, segment)) return { found: false }
    current = record[segment]
  }
  return { found: true, value: current }
}

function writeSettingsPath(root: Record<string, unknown>, segments: readonly string[], value: unknown): void {
  let current = root
  for (const segment of segments.slice(0, -1)) {
    const next = current[segment]
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      throw new Error(`Config key settings.${segments.join('.')} is not an object path.`)
    }
    current = next as Record<string, unknown>
  }
  current[segments.at(-1)!] = value
}

function serializeEnvironmentContext(context: AppSettings['environmentContext']) {
  return {
    operating_system: context.operatingSystem,
    bundled_rg: context.bundledRg,
    current_date: context.currentDate,
    application_data_directory: context.applicationDataDirectory,
    user_home_directory: context.userHomeDirectory,
    custom_information_enabled: context.customInformationEnabled,
    custom_information: context.customInformation
  }
}

function rawSettingsFromSnapshot(snapshot: AppConfigSnapshot, previous: RawAppSettings): RawAppSettings {
  const settings = snapshot.settings
  return {
    profile: rawAppProfile(settings.profile, previous.profile),
    ...(previous.search_tools === undefined ? {} : { search_tools: previous.search_tools }),
    speech_reply: {
      enabled: settings.speechReply.enabled,
      voice: settings.speechReply.voice,
      speed: settings.speechReply.speed
    },
    default_model_id: snapshot.defaultModelId ?? null,
    project_default_directory: settings.projectDefaultDirectory,
    language: settings.language,
    theme: settings.theme,
    show_theme_in_titlebar: settings.showThemeInTitlebar,
    font_size: settings.fontSize,
    chat_content_width: settings.chatContentWidth,
    attachment_text_max_chars: settings.attachmentTextMaxChars,
    attachment_text_overflow: settings.attachmentTextOverflow,
    log_level: settings.logLevel,
    log_retention_days: settings.logRetentionDays,
    max_model_calls_per_run: settings.maxModelCallsPerRun,
    running_process_display: settings.runningProcessDisplay,
    show_model_rounds: settings.showModelRounds,
    memory_mode: settings.memoryMode,
    memory_model_id: settings.memoryModelId ?? null,
    show_memory_activity_in_titlebar: settings.showMemoryActivityInTitlebar,
    environment_context: serializeEnvironmentContext(settings.environmentContext),
    sidebar_visible: settings.sidebarVisible,
    sidebar_width: settings.sidebarWidth,
    workspace_panel_width: settings.workspacePanelWidth,
    diff_view_mode: settings.diffViewMode,
    diff_fold_unchanged: settings.diffFoldUnchanged,
    diff_word_wrap: settings.diffWordWrap,
    sidebar_collapsed_sections: {
      pinned_projects: settings.sidebarCollapsedSections.pinnedProjects,
      projects: settings.sidebarCollapsedSections.projects,
    },
    backup_dir: settings.backupDir
  }
}

export function findResolvedModelConfig(
  config: Pick<AppConfigSnapshot, 'providers'>,
  modelConfigId: string | undefined
): ResolvedModelConfig | undefined {
  if (!modelConfigId) return undefined
  for (const provider of config.providers) {
    const model = provider.models.find((candidate) => candidate.id === modelConfigId)
    if (model) return resolveModelConfig(provider, model)
  }
  return undefined
}

export async function getResolvedModelConfig(modelConfigId: string): Promise<ResolvedModelConfig | undefined> {
  return findResolvedModelConfig(await getAppConfigSnapshot(), modelConfigId)
}

export async function getModelProviderConfig(providerId: string): Promise<ModelProviderConfig | undefined> {
  const raw = await readRawConfig()
  return (raw.providers ?? []).map(normalizeModelProvider).find((provider) => provider.id === providerId)
}

export async function getMcpRuntimeConfigSnapshot(): Promise<McpRuntimeConfigSnapshot> {
  const raw = await readRawConfig()
  const errors: McpToolStatus['servers'] = []
  const unavailableCatalogs: McpToolStatus['loaded'] = []
  const servers = (raw.mcp_servers ?? []).flatMap((value, index) => {
    const definition = normalizeMcpDefinition(value, index)
    try { return [resolveMcpDefinition(definition)] }
    catch (error) {
      const catalog = definition.toolCatalog?.connection_key === mcpConfigKey(definition) ? definition.toolCatalog : undefined
      const toolNames = catalog?.tools.map(tool => tool.name) ?? []
      if (catalog) unavailableCatalogs.push({ id: definition.id, name: definition.name, index, toolNames, toolCount: toolNames.length })
      errors.push({ id: definition.id, name: definition.name, type: definition.type, index, state: 'failed', toolNames, toolCount: toolNames.length,
        disabledTools: definition.disabledTools, lastError: error instanceof Error ? error.message : String(error) })
      return []
    }
  })
  return { enabled: true, servers, ...(errors.length ? { errors } : {}), ...(unavailableCatalogs.length ? { unavailableCatalogs } : {}) }
}

export async function getBackupDirectory(): Promise<string> {
  return (await readSettingsDocument()).backup_dir?.trim() ?? ''
}

export async function updateBackupDirectory(path: string): Promise<void> {
  return serializeConfigMutation(async () => {
    const settings = await readSettingsDocument()
    await writeRawSettingsConfig({ settings: { ...settings, backup_dir: path } })
  })
}

export async function selectDefaultModel(modelConfigId: string | null): Promise<AppConfigSnapshot> {
  return serializeConfigMutation(async () => {
    const raw = await readRawConfig()
    if (modelConfigId !== null) {
      const providers = (raw.providers ?? []).map(normalizeModelProvider)
      const exists = providers.some((provider) => provider.models.some((model) => model.id === modelConfigId))
      if (!exists) throw new Error(`Model configuration not found: ${modelConfigId}`)
    }
    raw.settings = {
      ...raw.settings,
      default_model_id: modelConfigId
    }
    await writeRawSettingsConfig(raw)
    const snapshot = await getAppConfigSnapshot()
    emitAppConfigChanged({ config: 'settings', key: 'default_model_id', snapshot })
    return snapshot
  })
}

export async function saveModelProvider(provider: ModelProviderConfigSave): Promise<AppConfigSnapshot> {
  return serializeConfigMutation(async () => {
    const raw = await readRawConfig()
    const providers = Array.isArray(raw.providers) ? [...raw.providers] : []
    if (provider.id === undefined) {
      const providerId = randomUUID()
      const created = rawModelProviderFromSave(provider, providerId)
      providers.push(created)
    } else {
      const index = providers.findIndex((entry, entryIndex) => normalizeModelProvider(entry, entryIndex).id === provider.id)
      if (index < 0) throw new Error(`Provider not found: ${provider.id}`)
      providers[index] = rawModelProviderFromSave(provider, provider.id, providers[index])
    }
    assertUniqueModelConfigIds(providers)
    raw.providers = providers
    await writeRawModelsConfig(raw)
    return savedModelsSnapshot()
  })
}

export async function deleteModelProvider(providerId: string): Promise<AppConfigSnapshot> {
  return serializeConfigMutation(async () => {
    const raw = await readRawConfig()
    const providers = Array.isArray(raw.providers) ? [...raw.providers] : []
    const index = providers.findIndex((entry, entryIndex) => normalizeModelProvider(entry, entryIndex).id === providerId)
    if (index < 0) throw new Error(`Provider not found: ${providerId}`)
    const deletedModelIds = new Set(normalizeModelProvider(providers[index], index).models.map((model) => model.id))
    providers.splice(index, 1)
    const defaultDeleted = raw.settings?.default_model_id
      ? deletedModelIds.has(raw.settings.default_model_id)
      : false
    raw.providers = providers
    if (defaultDeleted) {
      raw.settings = {
        ...raw.settings,
        default_model_id: null
      }
    }
    if (defaultDeleted) await writeRawSettingsConfig(raw)
    await writeRawModelsConfig(raw)
    return savedModelsSnapshot()
  })
}

export async function moveModelProvider(providerId: string, direction: -1 | 1): Promise<AppConfigSnapshot> {
  return serializeConfigMutation(async () => {
    const raw = await readRawConfig()
    const providers = Array.isArray(raw.providers) ? [...raw.providers] : []
    const index = providers.findIndex((entry, entryIndex) => normalizeModelProvider(entry, entryIndex).id === providerId)
    if (index < 0) throw new Error(`Provider not found: ${providerId}`)
    const nextIndex = index + direction
    if (nextIndex < 0 || nextIndex >= providers.length) return getAppConfigSnapshot()

    const [provider] = providers.splice(index, 1)
    providers.splice(nextIndex, 0, provider)
    raw.providers = providers
    await writeRawModelsConfig(raw)
    return savedModelsSnapshot()
  })
}

export async function saveProviderModel(model: ProviderModelConfigSave): Promise<AppConfigSnapshot> {
  return serializeConfigMutation(async () => {
    const raw = await readRawConfig()
    const providers = Array.isArray(raw.providers) ? [...raw.providers] : []
    const providerIndex = providers.findIndex((entry, index) => normalizeModelProvider(entry, index).id === model.providerId)
    if (providerIndex < 0) throw new Error(`Provider not found: ${model.providerId}`)
    const provider = { ...providers[providerIndex] }
    const protocol = normalizeModelProvider(provider, providerIndex).protocol
    const models = Array.isArray(provider.models) ? [...provider.models] : []
    if (model.id === undefined) {
      models.push(rawProviderModelFromSave(model, randomUUID(), protocol))
    } else {
      const modelIndex = models.findIndex((entry, index) => (
        normalizeProviderModel(entry, providerIndex, index, protocol).id === model.id
      ))
      if (modelIndex < 0) throw new Error(`Model configuration not found: ${model.id}`)
      models[modelIndex] = rawProviderModelFromSave(model, model.id, protocol, models[modelIndex])
    }
    provider.models = models
    providers[providerIndex] = provider
    assertUniqueModelConfigIds(providers)
    raw.providers = providers
    await writeRawModelsConfig(raw)
    return savedModelsSnapshot()
  })
}

export async function addProviderModels(modelsToAdd: ProviderModelConfigSave[]): Promise<AppConfigSnapshot> {
  return serializeConfigMutation(async () => {
    if (!Array.isArray(modelsToAdd)) throw new Error('Model configurations must be an array.')
    if (modelsToAdd.length === 0) throw new Error('At least one model configuration is required.')
    if (modelsToAdd.some((model) => !model || typeof model !== 'object')) {
      throw new Error('Each model configuration must be an object.')
    }
    if (modelsToAdd.some((model) => model.id !== undefined)) {
      throw new Error('Bulk model creation cannot update existing model configurations.')
    }
    const providerId = modelsToAdd[0].providerId
    if (modelsToAdd.some((model) => model.providerId !== providerId)) {
      throw new Error('Bulk model creation must target one provider.')
    }

    const raw = await readRawConfig()
    const providers = Array.isArray(raw.providers) ? [...raw.providers] : []
    const providerIndex = providers.findIndex((entry, index) => normalizeModelProvider(entry, index).id === providerId)
    if (providerIndex < 0) throw new Error(`Provider not found: ${providerId}`)
    const provider = { ...providers[providerIndex] }
    const protocol = normalizeModelProvider(provider, providerIndex).protocol
    const models = Array.isArray(provider.models) ? [...provider.models] : []
    models.push(...modelsToAdd.map((model) => rawProviderModelFromSave(model, randomUUID(), protocol)))
    provider.models = models
    providers[providerIndex] = provider
    assertUniqueModelConfigIds(providers)
    raw.providers = providers
    await writeRawModelsConfig(raw)
    return savedModelsSnapshot()
  })
}

export async function deleteProviderModel(providerId: string, modelConfigId: string): Promise<AppConfigSnapshot> {
  return serializeConfigMutation(async () => {
    const raw = await readRawConfig()
    const providers = Array.isArray(raw.providers) ? [...raw.providers] : []
    const providerIndex = providers.findIndex((entry, index) => normalizeModelProvider(entry, index).id === providerId)
    if (providerIndex < 0) throw new Error(`Provider not found: ${providerId}`)
    const provider = { ...providers[providerIndex] }
    const protocol = normalizeModelProvider(provider, providerIndex).protocol
    const models = Array.isArray(provider.models) ? [...provider.models] : []
    const modelIndex = models.findIndex((entry, index) => (
      normalizeProviderModel(entry, providerIndex, index, protocol).id === modelConfigId
    ))
    if (modelIndex < 0) throw new Error(`Model configuration not found: ${modelConfigId}`)
    models.splice(modelIndex, 1)
    provider.models = models
    providers[providerIndex] = provider
    raw.providers = providers
    const defaultDeleted = raw.settings?.default_model_id === modelConfigId
    if (defaultDeleted) {
      raw.settings = { ...raw.settings, default_model_id: null }
      await writeRawSettingsConfig(raw)
    }
    await writeRawModelsConfig(raw)
    return savedModelsSnapshot()
  })
}

export async function moveProviderModel(
  providerId: string,
  modelConfigId: string,
  direction: -1 | 1
): Promise<AppConfigSnapshot> {
  return serializeConfigMutation(async () => {
    const raw = await readRawConfig()
    const providers = Array.isArray(raw.providers) ? [...raw.providers] : []
    const providerIndex = providers.findIndex((entry, index) => normalizeModelProvider(entry, index).id === providerId)
    if (providerIndex < 0) throw new Error(`Provider not found: ${providerId}`)
    const provider = { ...providers[providerIndex] }
    const protocol = normalizeModelProvider(provider, providerIndex).protocol
    const models = Array.isArray(provider.models) ? [...provider.models] : []
    const modelIndex = models.findIndex((entry, index) => (
      normalizeProviderModel(entry, providerIndex, index, protocol).id === modelConfigId
    ))
    if (modelIndex < 0) throw new Error(`Model configuration not found: ${modelConfigId}`)
    const nextIndex = modelIndex + direction
    if (nextIndex < 0 || nextIndex >= models.length) return getAppConfigSnapshot()
    const [moved] = models.splice(modelIndex, 1)
    models.splice(nextIndex, 0, moved)
    provider.models = models
    providers[providerIndex] = provider
    raw.providers = providers
    await writeRawModelsConfig(raw)
    return savedModelsSnapshot()
  })
}

function expectedSubagentIndex(subagents: readonly import('./rawAppConfig').RawSubagentConfig[], id: string, expected: import('@shared/types').SubagentConfig): number {
  if (!expected || typeof expected !== 'object' || id !== expected.id) throw new Error(subagentSaveConflict)
  const index = subagents.findIndex(item => item.id === id)
  if (index < 0) throw new Error(subagentSaveConflict)
  // Index is a catalog position; the baseline owns the source and definition.
  const { index: _expectedIndex, packageSkillSource: _expectedSkills, packageToolSource: _expectedTools, ...baseline } = expected
  const { index: _currentIndex, packageSkillSource: _currentSkills, packageToolSource: _currentTools, ...current } = normalizeSubagent(subagents[index], index)
  if (!isDeepStrictEqual(current, baseline)) throw new Error(subagentSaveConflict)
  return index
}

export async function saveSubagent(subagent: SubagentConfigSave, expected: import('@shared/types').SubagentConfig | null, createSource?: { id: string; path: string }): Promise<import('@shared/types').SubagentConfig> {
  return serializeConfigMutation(async () => {
    const raw = await readRawConfig()
    const subagents = Array.isArray(raw.subagents) ? [...raw.subagents] : []
    if (expected === null) {
      if (subagent.originalId !== undefined || subagent.index !== undefined) throw new Error(subagentSaveConflict)
      subagents.push(rawSubagentFromSave(subagent))
    } else {
      const index = expectedSubagentIndex(subagents, subagent.originalId!, expected)
      subagents[index] = rawSubagentFromSave(subagent, subagents[index])
    }
    assertUniqueSubagentIds(subagents)
    const committed = await writeRawSubagentsConfig({ ...raw, subagents }, raw.subagents ?? [], createSource)
    const index = committed.findIndex(agent => agent.id === subagent.id)
    return normalizeSubagent(committed[index], index)
  })
}

export async function saveCustomTool(input: CustomToolSave): Promise<string> {
  return saveToolPackage(input)
}
export async function deleteCustomTool(id: string, expected: Pick<import('@shared/toolPackages').ToolPackage, 'directory' | 'definition'> & { rootPath: string }): Promise<void> {
  await deleteToolPackage(id, expected)
}
export async function moveCustomTool(id: string, direction: -1 | 1): Promise<void> {
  await moveToolPackage(id, direction)
}

export async function deleteSubagent(id: string, expected: import('@shared/types').SubagentConfig): Promise<void> {
  return serializeConfigMutation(async () => {
    const raw = await readRawConfig()
    const subagents = Array.isArray(raw.subagents) ? [...raw.subagents] : []
    const index = expectedSubagentIndex(subagents, id, expected)
    if (normalizeSubagent(subagents[index], index).builtIn) {
      throw new Error('Built-in subagents cannot be deleted.')
    }
    subagents.splice(index, 1)
    await writeRawSubagentsConfig({ ...raw, subagents }, raw.subagents ?? [])
  })
}

export async function moveSubagent(target: number | string, direction: -1 | 1): Promise<import('@shared/types').SubagentConfig[]> {
  return serializeConfigMutation(async () => {
    const raw = await readRawConfig()
    const subagents = Array.isArray(raw.subagents) ? [...raw.subagents] : []
    const index = typeof target === 'string' ? subagents.findIndex(a => a.id === target) : target
    if (index < 0 || index >= subagents.length) throw new Error(`Subagent index ${index} is out of range.`)
    if (direction !== -1 && direction !== 1) throw new Error('Invalid Agent move direction.')
    const parent = subagents[index].directory ? dirname(subagents[index].directory!) : undefined
    const siblings = subagents.map((agent, position) => ({ agent, position })).filter(({ agent }) =>
      (agent.directory ? dirname(agent.directory) : undefined) === parent)
    const siblingIndex = siblings.findIndex(item => item.position === index)
    const nextIndex = siblings[siblingIndex + direction]?.position
    if (nextIndex === undefined) return subagents.map(normalizeSubagent)
    ;[subagents[index], subagents[nextIndex]] = [subagents[nextIndex], subagents[index]]
    const committed = await writeRawSubagentsConfig({ ...raw, subagents }, raw.subagents ?? [])
    return committed.map(normalizeSubagent)
  })
}

export async function updateConfigValue(
  config: string,
  key: string,
  value: unknown
): Promise<ConfigValueUpdateResult> {
  if (config !== 'settings') throw new Error(`Config document "${config}" is not supported.`)
  const segments = settingsKeySegments(key)
  const normalizedKey = segments.join('.')
  if (segments[0] === 'profile' && !['profile.assistant.name', 'profile.assistant.role', assistantNewAvatarKey].includes(normalizedKey)) {
    throw new Error('Only assistant name, role and avatar can be changed with update_config.')
  }
  const desiredValue = cloneConfigValue(value)
  return serializeConfigMutation(async () => {
    const [raw, bundled] = await Promise.all([readRawConfig(), readBundledRawConfig()])
    if (!raw.settings || !bundled.settings) throw new Error('Config settings are missing.')
    if (!readSettingsPath(bundled.settings, segments).found) {
      throw new Error(`Config key settings.${normalizedKey} does not exist.`)
    }
    const currentSettings = cloneConfigValue(raw.settings) as Record<string, unknown>
    if (normalizedKey === assistantNewAvatarKey && !readSettingsPath(currentSettings, segments).found) {
      writeSettingsPath(currentSettings, segments, null)
    }
    const currentValue = readSettingsPath(currentSettings, segments)
    if (!currentValue.found) throw new Error(`Config key settings.${normalizedKey} is unavailable.`)
    writeSettingsPath(currentSettings, segments, desiredValue)
    const candidateSnapshot = normalizeAppConfigSnapshot({
      ...raw,
      settings: currentSettings as RawAppSettings
    })
    const canonicalSettings = rawSettingsFromSnapshot(candidateSnapshot, raw.settings)
    const acceptedValue = readSettingsPath(canonicalSettings, segments)
    if (!acceptedValue.found) {
      throw new Error(`Config key settings.${normalizedKey} is not mapped by the application.`)
    }
    if (configValueJson(acceptedValue.value) !== configValueJson(desiredValue)) {
      throw new Error(`Config value for settings.${normalizedKey} is invalid or non-canonical.`)
    }
    const changed = configValueJson(currentValue.value) !== configValueJson(acceptedValue.value)
    if (changed) {
      armCurrentAgentToolEffect({
        kind: 'config_update',
        target: {
          config,
          key: normalizedKey,
          beforeFingerprint: createHash('sha256').update(configValueJson(currentValue.value)).digest('hex'),
          desiredFingerprint: createHash('sha256').update(configValueJson(acceptedValue.value)).digest('hex')
        },
        recoveryMode: 'idempotent'
      })
      raw.settings = canonicalSettings
      await writeRawSettingsConfig(raw)
    }
    const snapshot = await getAppConfigSnapshot()
    if (changed) emitAppConfigChanged({ config, key: normalizedKey, snapshot })
    return {
      changed,
      config,
      key: normalizedKey,
      snapshot,
      value: acceptedValue.value
    }
  })
}

export async function writeAvatarChoice(choice: IconChoice | undefined): Promise<void> {
  const normalized = choice === undefined ? undefined : validateAvatarChoice(choice)
  return serializeConfigMutation(async () => {
    const raw = await readRawConfig()
    const profile = normalizeAppProfile(raw.settings?.profile)
    profile.assistant.iconChoice = normalized
    raw.settings = { ...raw.settings, profile: rawAppProfile(profile, raw.settings?.profile) }
    const snapshot = { ...normalizeAppConfigSnapshot(raw), customTools: (await listToolSnapshot()).tools }
    await writeRawSettingsConfig(raw)
    emitAppConfigChanged({ config: 'settings', key: 'profile.assistant.icon_choice', snapshot })
  })
}

export async function clearNewAvatarRequest(expected: import('@shared/iconChoice').AvatarRequest): Promise<boolean> {
  return serializeConfigMutation(async () => {
    const raw = await readRawConfig()
    const profile = normalizeAppProfile(raw.settings?.profile)
    if (JSON.stringify(profile.assistant.newAvatar) !== JSON.stringify(expected)) return false
    profile.assistant.newAvatar = null
    raw.settings = {
      ...raw.settings,
      profile: rawAppProfile(profile, raw.settings?.profile)
    }
    await writeRawSettingsConfig(raw)
    const snapshot = await getAppConfigSnapshot()
    emitAppConfigChanged({ config: 'settings', key: assistantNewAvatarKey, snapshot })
    return true
  })
}

export async function fillEmptyCustomEnvironmentInformation(content: string): Promise<boolean> {
  if (!content.trim()) return false
  return serializeConfigMutation(async () => {
    const raw = await readRawConfig()
    const context = normalizeEnvironmentContext(raw)
    if (!context.customInformationEnabled || context.customInformation.trim()) return false
    raw.settings = {
      ...raw.settings,
      environment_context: { ...raw.settings?.environment_context, custom_information: content }
    }
    await writeRawSettingsConfig(raw)
    const snapshot = await getAppConfigSnapshot()
    emitAppConfigChanged({ config: 'settings', key: 'environment_context.custom_information', snapshot })
    return true
  })
}

export async function getSearchTools(): Promise<SearchToolSnapshot> {
  const tools = parseSearchTools((await readSettingsDocument()).search_tools)
  return { tools, issues: searchToolIssues(tools) }
}

export async function saveSearchTool(id: SearchToolId, input: SearchToolConfig): Promise<SearchToolSnapshot> {
  const { enabled, apiKey, baseUrl } = validateSearchConfig(id, input)
  return serializeConfigMutation(async () => {
    const settings = await readSettingsDocument()
    const search_tools = { ...settings.search_tools, [id]: { enabled, api_key: apiKey, base_url: baseUrl } }
    const tools = parseSearchTools(search_tools)
    await writeRawSettingsConfig({ settings: { ...settings, search_tools } })
    return { tools, issues: searchToolIssues(tools) }
  })
}

export async function updateSettings(settings: AppSettingsUpdate): Promise<AppConfigSnapshot> {
  return serializeConfigMutation(async () => {
    const raw = await readRawConfig()
    raw.settings = {
      ...raw.settings,
      project_default_directory: settings.projectDefaultDirectory === undefined ? raw.settings?.project_default_directory : requireString(settings.projectDefaultDirectory, 'settings.project_default_directory').trim(),
      language: settings.language ?? raw.settings?.language,
      theme: settings.theme === undefined ? raw.settings?.theme : normalizeTheme(settings.theme),
      show_theme_in_titlebar: settings.showThemeInTitlebar === undefined
        ? raw.settings?.show_theme_in_titlebar : requireBoolean(settings.showThemeInTitlebar, 'settings.show_theme_in_titlebar'),
      font_size: settings.fontSize === undefined
        ? raw.settings?.font_size
        : normalizeUiFontSize(settings.fontSize),
      chat_content_width: settings.chatContentWidth ?? raw.settings?.chat_content_width,
      attachment_text_max_chars: settings.attachmentTextMaxChars ?? raw.settings?.attachment_text_max_chars,
      attachment_text_overflow: settings.attachmentTextOverflow ?? raw.settings?.attachment_text_overflow,
      log_level: settings.logLevel ?? raw.settings?.log_level,
      log_retention_days: settings.logRetentionDays ?? raw.settings?.log_retention_days,
      max_model_calls_per_run: settings.maxModelCallsPerRun === undefined
        ? raw.settings?.max_model_calls_per_run
        : normalizeMaxModelCallsPerRun(settings.maxModelCallsPerRun),
      running_process_display: settings.runningProcessDisplay === undefined
        ? raw.settings?.running_process_display : normalizeRunningProcessDisplay(settings.runningProcessDisplay),
      show_model_rounds: settings.showModelRounds === undefined
        ? raw.settings?.show_model_rounds : requireBoolean(settings.showModelRounds, 'settings.show_model_rounds'),
      memory_mode: settings.memoryMode === undefined ? raw.settings?.memory_mode : normalizeMemoryMode(settings.memoryMode),
      memory_model_id: settings.memoryModelId === undefined
        ? raw.settings?.memory_model_id
        : normalizeMemoryModelId(settings.memoryModelId),
      show_memory_activity_in_titlebar: settings.showMemoryActivityInTitlebar ?? raw.settings?.show_memory_activity_in_titlebar,
      environment_context: settings.environmentContext ? serializeEnvironmentContext(settings.environmentContext) : raw.settings?.environment_context,
      diff_view_mode: settings.diffViewMode === undefined ? raw.settings?.diff_view_mode : settings.diffViewMode === 'side_by_side' ? 'side_by_side' : 'inline',
      diff_fold_unchanged: settings.diffFoldUnchanged ?? raw.settings?.diff_fold_unchanged,
      diff_word_wrap: settings.diffWordWrap ?? raw.settings?.diff_word_wrap,
      sidebar_visible: settings.sidebarVisible ?? raw.settings?.sidebar_visible,
      workspace_panel_width: settings.workspacePanelWidth === undefined
        ? raw.settings?.workspace_panel_width
        : normalizeWorkspacePanelWidth(settings.workspacePanelWidth),
      sidebar_width: settings.sidebarWidth === undefined
        ? raw.settings?.sidebar_width
        : normalizeSidebarWidth(settings.sidebarWidth),
      sidebar_collapsed_sections: settings.sidebarCollapsedSections
          ? {
            pinned_projects: settings.sidebarCollapsedSections.pinnedProjects,
            projects: settings.sidebarCollapsedSections.projects,
          }
        : raw.settings?.sidebar_collapsed_sections,
      backup_dir: settings.backupDir ?? raw.settings?.backup_dir
    }
    await writeRawSettingsConfig(raw)
    const snapshot = await getAppConfigSnapshot()
    emitAppConfigChanged({ config: 'settings', key: 'settings', snapshot })
    return snapshot
  })
}

function hasProfileUpdate(update: AppProfileUpdate): boolean {
  return [
    update.assistant?.name,
    update.assistant?.role
  ].some((value) => value !== undefined)
}

function assertProfileUpdate(update: AppProfileUpdate): void {
  if (update && typeof update === 'object' && 'user' in update) throw new Error('User profile editing is unavailable.')
  if (!update || typeof update !== 'object' || !hasProfileUpdate(update)) {
    throw new Error('At least one profile field is required.')
  }
  const fields: Array<[unknown, string]> = [
    [update.assistant?.name, 'assistant.name'],
    [update.assistant?.role, 'assistant.role']
  ]
  for (const [value, path] of fields) {
    if (value !== undefined && typeof value !== 'string') {
      throw new Error(`Profile value ${path} must be a string.`)
    }
  }
  if (update.assistant?.name !== undefined && !update.assistant.name.trim()) {
    throw new Error('Profile value assistant.name must not be empty.')
  }
}

type ProfileUpdateField = readonly [path: string, before: string, desired: string]

function profileUpdateFields(
  current: AppProfile,
  desired: AppProfile,
  update: AppProfileUpdate
): ProfileUpdateField[] {
  const fields: ProfileUpdateField[] = []
  if (update.assistant?.name !== undefined) {
    fields.push(['assistant.name', current.assistant.name, desired.assistant.name])
  }
  if (update.assistant?.role !== undefined) {
    fields.push(['assistant.role', current.assistant.role, desired.assistant.role])
  }
  return fields
}

function profileFieldFingerprint(fields: ProfileUpdateField[], valueIndex: 1 | 2): string {
  return createHash('sha256')
    .update(JSON.stringify(fields.map(([path, before, desired]) => [
      path,
      valueIndex === 1 ? before : desired
    ])))
    .digest('hex')
}

export async function updateProfile(update: AppProfileUpdate): Promise<AppConfigSnapshot> {
  assertProfileUpdate(update)
  return serializeConfigMutation(async () => {
    const raw = await readRawConfig()
    const current = normalizeAppProfile(raw.settings?.profile)
    const desired: AppProfile = {
      assistant: {
        ...current.assistant,
        ...update.assistant,
        ...(update.assistant?.name !== undefined
          ? { name: update.assistant.name.trim() }
          : {})
      },
      user: current.user
    }
    const fields = profileUpdateFields(current, desired, update)
    const alreadyApplied = fields.every(([, before, after]) => before === after)
    if (!alreadyApplied) {
      armCurrentAgentToolEffect({
        kind: 'profile_update',
        target: {
          fields: fields.map(([path]) => path),
          beforeFingerprint: profileFieldFingerprint(fields, 1),
          desiredFingerprint: profileFieldFingerprint(fields, 2)
        },
        recoveryMode: 'idempotent'
      })
      raw.settings = {
        ...raw.settings,
        profile: rawAppProfile(desired, raw.settings?.profile)
      }
      await writeRawSettingsConfig(raw)
    }
    const snapshot = await getAppConfigSnapshot()
    emitAppConfigChanged({ config: 'settings', key: 'profile', snapshot })
    return snapshot
  })
}

export async function updateSpeechReply(settings: Partial<SpeechReplyConfig>): Promise<AppConfigSnapshot> {
  return serializeConfigMutation(async () => {
    const raw = await readRawConfig()
    const current = normalizeSpeechReply(raw)
    raw.settings = {
      ...raw.settings,
      speech_reply: {
        enabled: settings.enabled ?? current.enabled,
        voice: defaultSpeechReplyVoice(settings.voice ?? current.voice),
        speed: clampSpeechReplySpeed(settings.speed ?? current.speed)
      }
    }
    await writeRawSettingsConfig(raw)
    return getAppConfigSnapshot()
  })
}

function assertMcpEnablingHasTools(previous: unknown, next: RawMcpServer, index: number): void {
  if (next.enabled !== true || asRecord(previous).enabled === true) return
  const server = normalizeMcpServer(next, index)
  if (!server.toolCatalog?.tools.length || server.toolCatalog.connection_key !== mcpConfigKey(server)) {
    throw new Error('Start the MCP server and discover tools before enabling it.')
  }
}

function mcpServerIndex(servers: unknown[], id: string): number {
  const index = servers.findIndex((server, index) => normalizeMcpDefinition(server, index).id === id)
  if (index < 0) throw new Error(mcpSaveConflict)
  return index
}

function verifyMcpDefinition(servers: unknown[], expected: McpServerConfigDetail): number {
  if (!expected || typeof expected.id !== 'string') throw new Error(mcpSaveConflict)
  const index = mcpServerIndex(servers, expected.id)
  if (mcpDefinitionKey(mcpServerConfigDetail(servers[index], index)) !== mcpDefinitionKey(expected)) throw new Error(mcpSaveConflict)
  return index
}

function serializeMcpMutation<T>(mutation: () => Promise<T>): Promise<T> {
  return serializeConfigMutation(() => mcpServerWriter.run(mutation))
}

export async function updateMcpServer(id: string, update: McpServerUpdate): Promise<McpServerConfigDetail> {
  return serializeMcpMutation(async () => {
    const raw = await readRawConfig()
    const servers = Array.isArray(raw.mcp_servers) ? [...raw.mcp_servers] : []
    const index = mcpServerIndex(servers, id)
    const server = asRecord(servers[index])
    servers[index] = { ...server, enabled: update.enabled ?? server.enabled }
    assertMcpEnablingHasTools(server, servers[index] as RawMcpServer, index)
    assertUniqueMcpServerIds(servers)
    raw.mcp_servers = servers
    await writeRawMcpServersConfig(raw)
    return mcpServerConfigDetail(servers[index], index)
  })
}

export async function saveMcpServer(server: McpServerConfigSave, expected: McpServerConfigDetail | null): Promise<McpServerConfigDetail> {
  return serializeMcpMutation(async () => {
    const raw = await readRawConfig()
    const servers = Array.isArray(raw.mcp_servers) ? [...raw.mcp_servers] : []
    const index = expected === null ? servers.length : verifyMcpDefinition(servers, expected)
    const previous = servers[index]
    const next = rawMcpServerFromSave(server, previous === undefined ? undefined : asRecord(previous) as RawMcpServer)
    if (next.key === undefined) next.key = newResourceKey(servers.flatMap(item => typeof asRecord(item).key === 'string' ? [{ key: asRecord(item).key as string }] : []))
    assertMcpEnablingHasTools(previous, next, index)
    servers[index] = next
    assertUniqueMcpServerIds(servers)
    raw.mcp_servers = servers
    await writeRawMcpServersConfig(raw)
    return mcpServerConfigDetail(next, index)
  })
}

export async function deleteMcpServer(id: string, expected: McpServerConfigDetail): Promise<void> {
  return serializeMcpMutation(async () => {
    const raw = await readRawConfig()
    const servers = Array.isArray(raw.mcp_servers) ? [...raw.mcp_servers] : []
    if (expected?.id !== id) throw new Error(mcpSaveConflict)
    const index = verifyMcpDefinition(servers, expected)
    servers.splice(index, 1)
    raw.mcp_servers = servers
    await writeRawMcpServersConfig(raw)
  })
}

export async function moveMcpServer(id: string, direction: -1 | 1): Promise<string[]> {
  return serializeMcpMutation(async () => {
    if (direction !== -1 && direction !== 1) throw new Error('Invalid MCP move direction.')
    const raw = await readRawConfig()
    const servers = Array.isArray(raw.mcp_servers) ? [...raw.mcp_servers] : []
    const index = mcpServerIndex(servers, id)
    const nextIndex = index + direction
    if (nextIndex >= 0 && nextIndex < servers.length) {
      const [server] = servers.splice(index, 1)
      servers.splice(nextIndex, 0, server)
      raw.mcp_servers = servers
      await writeRawMcpServersConfig(raw)
    }
    return servers.map((server, index) => normalizeMcpDefinition(server, index).id)
  })
}

export async function saveMcpToolCatalog(id: string, catalog: McpToolCatalog): Promise<boolean> {
  return serializeMcpMutation(async () => {
    const raw = await readRawConfig()
    const servers = raw.mcp_servers ?? []
    const index = servers.findIndex((server, index) => normalizeMcpDefinition(server, index).id === id)
    if (index < 0) return false
    try { if (mcpConfigKey(normalizeMcpServer(servers[index], index)) !== catalog.connection_key) return false }
    catch { return false }
    servers[index] = { ...asRecord(servers[index]), tool_catalog: { ...parseMcpToolCatalog(catalog)!, connection_key: mcpConfigKey(normalizeMcpDefinition(servers[index], index)) } }
    await writeRawMcpServersConfig(raw)
    return true
  })
}

export async function setMcpToolEnabled(id: string, names: string[], enabled: boolean): Promise<void> {
  await serializeMcpMutation(async () => {
    if (typeof enabled !== 'boolean' || !Array.isArray(names) || !names.length || names.some(name => typeof name !== 'string')) throw new Error('Invalid MCP tool selection.')
    const raw = await readRawConfig()
    const servers = raw.mcp_servers ?? []
    const index = servers.findIndex((server, index) => normalizeMcpDefinition(server, index).id === id)
    if (index < 0) throw new Error('MCP server no longer exists.')
    const server = normalizeMcpDefinition(servers[index], index)
    const prefix = `mcp__${server.id}__`
    const catalogNames = new Set(server.toolCatalog?.connection_key === mcpConfigKey(server) ? server.toolCatalog.tools.map(tool => tool.name) : [])
    if (names.some(name => !name.startsWith(prefix) || name.length === prefix.length
      || !catalogNames.has(name) && !(enabled && server.disabledTools?.includes(name)))) throw new Error('MCP tool no longer exists.')
    const disabledTools = new Set(server.disabledTools?.map(name => name.slice(prefix.length)))
    for (const name of names) {
      const localName = name.slice(prefix.length)
      if (enabled) disabledTools.delete(localName)
      else disabledTools.add(localName)
    }
    servers[index] = { ...asRecord(servers[index]), disabled_tools: [...disabledTools] }
    await writeRawMcpServersConfig(raw)
  })
}

export async function updateUsageDisplayMode(providerId: string, mode: 'compact' | 'detailed'): Promise<AppConfigSnapshot> {
  if (typeof providerId !== 'string' || !['compact', 'detailed'].includes(mode)) throw new Error('Invalid usage display preference.')
  return serializeConfigMutation(async () => {
    const raw = await readRawConfig()
    const provider = raw.providers?.find(item => item.id === providerId)
    if (!provider) throw new Error('Provider not found.')
    provider.usage = usageToRaw({ ...usageFromRaw(provider.usage, provider.base_url ?? ''), displayMode: mode })
    await writeRawModelsConfig(raw)
    return savedModelsSnapshot()
  })
}
