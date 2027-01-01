import { parsePluginConfiguration } from '../plugins/pluginRegistration'
import { initializeExpertPackages, readExpertPackages } from '../expertPackages'
import { initializeSubagentPackages, readSubagentPackages, writeSubagentPackages } from '../subagentPackages'
import { requireDataVersion } from '@shared/dataVersion'
import { writeJsonFileAtomic } from '../atomicJson'
import { access, copyFile, mkdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { RuntimeLogLevel } from '@shared/types'
import type { UsageSettings } from '@shared/usageMeter'
import { mcpServerWriter, readMcpServerDocument } from './mcpServerStore'
import {
  configDirName,
  configFileNames,
  getBundledConfigFile,
  getBundledDataDir,
  getDataDir,
  getConfigDir,
  getConfigFile,
  mcpServersConfigFileName,
  modelsConfigFileName,
  settingsConfigFileName
} from './dataDir'

export interface RawProviderModelConfig {
  id?: string
  display_name?: string
  model?: string
  parameters?: Record<string, unknown>
  parameter_presets?: Array<{
    id?: string
    name?: string
    parameters?: Record<string, unknown>
  }>
  parameter_preset_mode?: string
  default_parameter_preset_id?: string
  image_limits?: {
    min_short_side?: number
    max_long_side?: number
    max_pixels?: number
    max_aspect_ratio?: number
    max_bytes?: number
    byte_basis?: string
    max_count?: number
  }
  capabilities?: {
    vision?: boolean
    tool_use?: boolean
  }
  stream?: boolean
  max_context_tokens?: number
  max_output_tokens?: number
  context_compression_threshold?: number
  context_compression_enabled?: boolean
}

export interface RawModelProviderConfig {
  usage?: {
    enabled?: boolean; manual_query?: UsageSettings['manualQuery']; glm_query?: 'balance' | 'plan'
    tencent_secret_id?: string; tencent_secret_key?: string; tencent_show_balance?: boolean
    volcengine_access_key_id?: string; volcengine_secret_access_key?: string; volcengine_show_balance?: boolean
    bailian_access_key_id?: string; bailian_access_key_secret?: string; bailian_show_balance?: boolean
  }
  icon_choice?: import('@shared/iconChoice').RawIconChoice
  id?: string
  name?: string
  protocol?: string
  base_url?: string
  model_list_url?: string
  api_key?: string
  anthropic_use_bearer?: boolean
  parameters?: Record<string, unknown>
  models?: RawProviderModelConfig[]
}

export interface RawSubagentConfig {
  icon_choice?: import('@shared/iconChoice').RawIconChoice
  key?: string
  packageSkillSource?: import('@shared/resourceIdentity').ResourceDirectory
  packageToolSource?: import('@shared/resourceIdentity').ResourceDirectory
  expert?: unknown
  id?: string
  directory?: string
  model_config_id?: string
  model_parameter_preset_id?: string | null
  preset?: string
  name?: string
  enabled?: boolean
  description?: string
  system_prompt?: string
  capabilities?: unknown
}

export interface RawAppProfile {
  assistant?: Partial<{
    name: string
    role: string
    instructions?: string // Retained in older settings files for manual recovery.
    new_avatar: import('@shared/iconChoice').AvatarRequest | null
    icon_choice?: import('@shared/iconChoice').RawIconChoice
  }>
  user?: Partial<{
    preferred_name: string
    personal_info: string
  }>
}

export interface RawAppSettings {
  project_default_directory?: string
  profile?: RawAppProfile
  speech_reply?: Partial<{
    enabled: boolean
    voice: string
    speed: number
  }>
  default_model_id?: string | null
  language?: string
  theme?: string
  show_theme_in_titlebar?: boolean
  font_size?: number
  chat_content_width?: string
  attachment_text_max_chars?: number
  attachment_text_overflow?: string
  log_level?: RuntimeLogLevel
  log_retention_days?: number
  max_model_calls_per_run?: number
  running_process_display?: 'expanded' | 'collapsed'
  show_model_rounds?: boolean
  search_tools?: import('./searchTools').RawSearchTools
  memory_mode?: 'background' | 'foreground'
  memory_model_id?: string | null
  show_memory_activity_in_titlebar?: boolean
  environment_context?: Partial<{
    operating_system: boolean
    bundled_rg: boolean
    current_date: boolean
    application_data_directory: boolean
    user_home_directory: boolean
    custom_information_enabled: boolean
    custom_information: string
  }>
  sidebar_visible?: boolean
  sidebar_width?: number
  workspace_panel_width?: number
  diff_view_mode?: 'inline' | 'side_by_side'
  diff_fold_unchanged?: boolean
  diff_word_wrap?: boolean
  sidebar_collapsed_sections?: Partial<{
    pinned_projects: boolean
    projects: boolean
  }>
  backup_dir?: string
}

export interface RawAppConfig {
  experts?: import('@shared/expert').Expert[]
  settings?: RawAppSettings
  providers?: RawModelProviderConfig[]
  subagents?: RawSubagentConfig[]
  mcp_servers?: unknown[]
}

export interface RawMcpServer {
  key?: string
  tool_catalog?: unknown
  disabled_tools?: unknown
  name?: string
  enabled?: boolean
  startup_timeout_sec?: number
  tool_timeout_sec?: number
  type?: string
  url?: import('@shared/platformValue').PlatformValue<string>
  http_headers?: unknown
  id?: string
  command?: import('@shared/platformValue').PlatformValue<string>
  args?: import('@shared/platformValue').PlatformValue<unknown[]>
  working_dir?: import('@shared/platformValue').PlatformValue<string>
  env?: import('@shared/platformValue').PlatformValue<Record<string, unknown>>
}

type RawSettingsConfigFile = RawAppSettings & { version: 0 }

interface RawModelsConfigFile {
  version: 0
  providers?: RawAppConfig['providers']
}

interface RawMcpServersConfigFile {
  version: 0
  mcp_servers?: RawAppConfig['mcp_servers']
}

interface RawConfigFiles {
  settings: RawSettingsConfigFile
  models: RawModelsConfigFile
  mcpServers: RawMcpServersConfigFile
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

export async function userSettingsConfigExists(): Promise<boolean> {
  return fileExists(getConfigFile(settingsConfigFileName))
}

async function ensureConfigFiles(): Promise<void> {
  await initializeSubagentPackages()
  await initializeExpertPackages()
  await mkdir(getConfigDir(), { recursive: true })
  for (const fileName of configFileNames) {
    if (fileName === settingsConfigFileName) continue
    const bundled = getBundledConfigFile(fileName)
    if (!(await fileExists(bundled))) {
      throw new Error(`Bundled config template is missing: ${bundled}`)
    }
    const target = getConfigFile(fileName)
    if (!(await fileExists(target))) await copyFile(bundled, target)
  }
}

export class ConfigDocumentError extends Error {
  readonly relativePath: string
  constructor(path: string, cause: unknown) {
    super(`Could not read configuration file: ${path}\n${cause instanceof Error ? cause.message : String(cause)}`, { cause })
    this.relativePath = `${configDirName}/${basename(path)}`
  }
}

async function readJsonFile<T>(path: string): Promise<T> {
  const content = await readFile(path, 'utf8')
  try {
    const value: unknown = JSON.parse(content)
    requireDataVersion(value, 0, path)
    return value as T
  } catch (cause) {
    throw new ConfigDocumentError(path, cause)
  }
}

async function readConfigFilesFrom(path: (fileName: typeof configFileNames[number]) => string, managed = false): Promise<RawConfigFiles> {
  const plugins = path('plugins.json')
  const document = await readFile(plugins, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error })
  if (document !== undefined) {
    try { parsePluginConfiguration(JSON.parse(document)) }
    catch (cause) { throw new ConfigDocumentError(plugins, cause) }
  }
  const [settings, models, mcpServers] = await Promise.all([
    readJsonFile<RawSettingsConfigFile>(path(settingsConfigFileName)),
    readJsonFile<RawModelsConfigFile>(path(modelsConfigFileName)),
    managed ? readMcpServerDocument() : readJsonFile<RawMcpServersConfigFile>(path(mcpServersConfigFileName))
  ])
  return { settings, models, mcpServers }
}

async function readConfigFiles(bundled: boolean): Promise<RawConfigFiles> {
  return readConfigFilesFrom(bundled ? getBundledConfigFile : getConfigFile, !bundled)
}

export function mergeSettings(bundled: RawAppSettings, parsed: RawAppSettings): RawAppSettings {
  return {
    ...bundled,
    ...parsed,
    profile: {
      assistant: {
        ...asRecord(bundled.profile?.assistant),
        ...asRecord(parsed.profile?.assistant)
      },
      user: {
        ...asRecord(bundled.profile?.user),
        ...asRecord(parsed.profile?.user)
      }
    },
    speech_reply: {
      ...asRecord(bundled.speech_reply),
      ...asRecord(parsed.speech_reply)
    },
    environment_context: {
      ...bundled.environment_context,
      ...parsed.environment_context
    },
    sidebar_collapsed_sections: {
      ...bundled.sidebar_collapsed_sections,
      ...parsed.sidebar_collapsed_sections
    }
  } as RawAppSettings
}

export async function readSettingsDocument(configDir = getConfigDir()): Promise<RawAppSettings> {
  const [bundled, parsed] = await Promise.all([
    readJsonFile<RawSettingsConfigFile>(getBundledConfigFile(settingsConfigFileName)),
    readJsonFile<RawSettingsConfigFile>(join(configDir, settingsConfigFileName))
  ])
  return mergeSettings(bundled, parsed)
}

function mergeRawConfig(bundled: RawConfigFiles, parsed: RawConfigFiles): RawAppConfig {
  return {
    settings: mergeSettings(bundled.settings, parsed.settings),
    providers: Array.isArray(parsed.models.providers) ? parsed.models.providers : bundled.models.providers,
    mcp_servers: Array.isArray(parsed.mcpServers.mcp_servers)
      ? parsed.mcpServers.mcp_servers
      : bundled.mcpServers.mcp_servers
  }
}

export async function readRawConfig(): Promise<RawAppConfig> {
  await ensureConfigFiles()
  const [bundled, parsed] = await Promise.all([
    readConfigFiles(true),
    readConfigFiles(false)
  ])
  return { ...mergeRawConfig(bundled, parsed), experts: await readExpertPackages(getDataDir()), subagents: await readSubagentPackages(getDataDir()) }
}

export async function readConfigDocuments(configDir: string): Promise<RawAppConfig> {
  const [bundled, parsed] = await Promise.all([
    readConfigFiles(true),
    readConfigFilesFrom((fileName) => join(configDir, fileName))
  ])
  return mergeRawConfig(bundled, parsed)
}

export async function readBundledRawConfig(): Promise<RawAppConfig> {
  const bundled = await readConfigFiles(true)
  return { ...mergeRawConfig(bundled, bundled), experts: await readExpertPackages(getBundledDataDir()), subagents: await readSubagentPackages(getBundledDataDir()) }
}

export async function writeRawSettingsConfig(config: RawAppConfig): Promise<void> {
  await writeJsonFileAtomic(
    getConfigFile(settingsConfigFileName),
    { ...config.settings, version: 0 } satisfies RawSettingsConfigFile
  )
}

export async function writeRawModelsConfig(config: RawAppConfig): Promise<void> {
  await writeJsonFileAtomic(getConfigFile(modelsConfigFileName), {
    version: 0,
    providers: (config.providers ?? []).map((provider) => {
      const serialized = { ...provider } as RawModelProviderConfig & { model_list_auth?: unknown }
      delete serialized.model_list_auth
      return serialized
    })
  } satisfies RawModelsConfigFile)
}

export function writeRawSubagentsConfig(config: RawAppConfig, expected: readonly RawSubagentConfig[], createSource?: { id: string; path: string }): Promise<RawSubagentConfig[]> {
  return writeSubagentPackages(config.subagents ?? [], expected, createSource)
}

export async function writeRawMcpServersConfig(config: RawAppConfig): Promise<void> {
  await mcpServerWriter.commit({
    version: 0,
    mcp_servers: (config.mcp_servers ?? []) as RawMcpServer[]
  })
}
