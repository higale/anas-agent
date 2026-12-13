import { app } from 'electron'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import path, { join, resolve } from 'node:path'
import { applicationName } from '@shared/appMetadata'
import { DEFAULT_WORKSPACE_PROJECT_ID } from '@shared/types'
import { samePath } from '../pathContainment'

export const configDirName = 'config'
export const settingsConfigFileName = 'settings.json'
export const modelsConfigFileName = 'models.json'
export const expertsConfigFileName = 'experts.json'
export const subagentsConfigFileName = 'subagents.json'
export const mcpServersConfigFileName = 'mcps.json'
export const customToolsConfigFileName = 'tools.json'
export const pluginsConfigFileName = 'plugins.json'
export const skillsConfigFileName = 'skills.json'
export const inputHistoryFileName = 'input_history.json'
export const configFileNames = [
  settingsConfigFileName,
  modelsConfigFileName,
  subagentsConfigFileName,
  expertsConfigFileName,
  mcpServersConfigFileName,
  customToolsConfigFileName,
  skillsConfigFileName,
  pluginsConfigFileName
] as const

function withoutExtension(fileName: string, extension: string): string {
  return fileName.toLowerCase().endsWith(extension.toLowerCase())
    ? fileName.slice(0, -extension.length)
    : fileName
}

function macBundleName(executablePath: string): string | undefined {
  const marker = '.app/Contents/MacOS/'
  const index = executablePath.toLowerCase().lastIndexOf(marker.toLowerCase())
  if (index < 0) return undefined
  const bundlePath = executablePath.slice(0, index + '.app'.length)
  return withoutExtension(path.posix.basename(bundlePath), '.app')
}

function normalizedProgramName(value: string | undefined): string {
  const normalized = value?.normalize('NFC').trim().replaceAll('\0', '')
  return normalized && normalized !== '.' && normalized !== '..' ? normalized : applicationName
}

export function resolveProgramName(
  platform: NodeJS.Platform,
  executablePath: string,
  portableExecutablePath?: string,
  appImagePath?: string
): string {
  if (platform === 'darwin') {
    return normalizedProgramName(macBundleName(executablePath) ?? withoutExtension(path.posix.basename(executablePath), path.posix.extname(executablePath)))
  }
  if (platform === 'win32') {
    const physicalExecutable = portableExecutablePath?.trim() || executablePath
    return normalizedProgramName(withoutExtension(path.win32.basename(physicalExecutable), '.exe'))
  }
  if (platform === 'linux') {
    const physicalExecutable = appImagePath?.trim() || executablePath
    return normalizedProgramName(withoutExtension(path.posix.basename(physicalExecutable), '.AppImage'))
  }
  return normalizedProgramName(withoutExtension(path.basename(executablePath), path.extname(executablePath)))
}

let cachedProgramName: string | undefined
let configuredDataDir: string | undefined
let explicitDataDir: string | undefined

const dataDirArgument = '--data-dir'

export function getProgramName(): string {
  if (cachedProgramName) return cachedProgramName
  const electronApp = app as typeof app | undefined
  cachedProgramName = electronApp?.isPackaged
    ? resolveProgramName(
        process.platform,
        process.execPath,
        process.env.PORTABLE_EXECUTABLE_FILE,
        process.env.APPIMAGE
      )
    : applicationName
  return cachedProgramName
}

export function getBundledDataDir(): string {
  const electronApp = app as typeof app | undefined
  return electronApp?.isPackaged
    ? join(process.resourcesPath, 'data')
    : join(electronApp?.getAppPath() ?? process.cwd(), 'data')
}

export function getBundledExamplesDir(): string {
  return app?.isPackaged
    ? join(getBundledDataDir(), 'examples')
    : join(app?.getAppPath() ?? process.cwd(), 'out', 'examples')
}

function getDefaultDataDir(): string {
  return join(homedir(), '.anas')
}

export function resolveDataDirArgument(
  argv: readonly string[],
  cwd = process.cwd(),
  positionalArgumentIndex = 1
): string | undefined {
  let value: string | undefined

  const useValue = (candidate: string): void => {
    if (value !== undefined) {
      throw new Error('The data directory may only be specified once.')
    }
    if (!candidate.trim()) {
      throw new Error('The data directory requires a non-empty directory path.')
    }
    if (candidate.includes('\0')) {
      throw new Error('The data directory contains an invalid null character.')
    }
    value = candidate
  }

  const positionalArgument = argv[positionalArgumentIndex]
  if (positionalArgument !== undefined && !positionalArgument.startsWith('-')) {
    useValue(positionalArgument)
  }

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    let candidate: string | undefined

    if (argument === dataDirArgument) {
      candidate = argv[index + 1]
      if (candidate === undefined || candidate.startsWith('--')) {
        throw new Error(`${dataDirArgument} requires a directory path.`)
      }
      index += 1
    } else if (argument.startsWith(`${dataDirArgument}=`)) {
      candidate = argument.slice(dataDirArgument.length + 1)
    } else {
      continue
    }
    useValue(candidate)
  }

  if (value === undefined) return undefined
  // Launchers may pass the default directory without expanding the tilde.
  const argument = process.platform === 'win32' ? value.replaceAll('\\', '/') : value
  if (argument === '~/.anas' || argument === '~/.anas/') return undefined
  const resolved = resolve(cwd, value)
  if (resolved === path.parse(resolved).root) {
    throw new Error(`${dataDirArgument} cannot target a filesystem root.`)
  }
  return resolved
}

export function getDataDir(): string {
  return configuredDataDir ?? getDefaultDataDir()
}

export function getDefaultWorkspaceDir(): string {
  const electronApp = app as typeof app | undefined
  if (!electronApp) throw new Error('Electron app runtime is unavailable.')
  return electronApp.getPath('documents')
}

export function getExplicitDataDir(): string | undefined {
  return explicitDataDir
}

export function getElectronUserDataDir(): string {
  const electronApp = app as typeof app | undefined
  if (!electronApp) throw new Error('Electron app runtime is unavailable.')
  return electronApp.getPath('userData')
}

function isDefaultDataDirectory(canonicalSelectedDir: string): boolean {
  const defaultDataDir = getDefaultDataDir()
  if (!existsSync(defaultDataDir)) return false
  try {
    return samePath(canonicalSelectedDir, realpathSync.native(defaultDataDir))
  } catch {
    return false
  }
}

export function configureDataRuntime(argv: readonly string[] = process.argv, cwd = process.cwd()): void {
  const electronApp = app as typeof app | undefined
  if (!electronApp) throw new Error('Electron app runtime is unavailable.')
  const requestedDataDir = resolveDataDirArgument(argv, cwd, electronApp.isPackaged ? 1 : 2)
  const selectedDataDir = requestedDataDir ?? getDefaultDataDir()
  mkdirSync(selectedDataDir, { recursive: true })
  configuredDataDir = realpathSync.native(selectedDataDir)
  explicitDataDir = requestedDataDir && !isDefaultDataDirectory(configuredDataDir)
    ? configuredDataDir
    : undefined
  if (explicitDataDir) {
    const userDataDir = join(explicitDataDir, 'electron')
    mkdirSync(userDataDir, { recursive: true })
    electronApp.setPath('userData', userDataDir)
  }
}

export function acquireRuntimeLock(): boolean {
  const electronApp = app as typeof app | undefined
  if (!electronApp) throw new Error('Electron app runtime is unavailable.')
  if (explicitDataDir) return electronApp.requestSingleInstanceLock()

  const profile = getElectronUserDataDir()
  const lockDir = join(electronApp.getPath('appData'), applicationName)
  if (profile === lockDir) return electronApp.requestSingleInstanceLock()

  // Electron captures userData synchronously when creating the singleton.
  // Keep the shared lock location even when --user-data-dir changes the profile.
  mkdirSync(lockDir, { recursive: true })
  mkdirSync(profile, { recursive: true })
  electronApp.setPath('userData', lockDir)
  try {
    return electronApp.requestSingleInstanceLock()
  } finally {
    electronApp.setPath('userData', profile)
  }
}

export function releaseRuntimeLock(): void {
  const electronApp = app as typeof app | undefined
  if (!electronApp) return
  electronApp.releaseSingleInstanceLock()
}

export function getBundledConfigDir(): string {
  return join(getBundledDataDir(), configDirName)
}

export function getBundledConfigFile(fileName: typeof configFileNames[number] = settingsConfigFileName): string {
  return join(getBundledConfigDir(), fileName)
}

export function getBundledEnvFile(): string {
  return join(getBundledDataDir(), '.env')
}

export function getBundledMemoryDir(): string {
  return join(getBundledDataDir(), 'memory')
}

export function getBundledLangDir(): string {
  return join(getBundledDataDir(), 'lang')
}

export function getConfigDir(): string {
  return join(getDataDir(), configDirName)
}

export function getConfigFile(fileName: typeof configFileNames[number] = settingsConfigFileName): string {
  return join(getConfigDir(), fileName)
}

export function getEnvFile(): string {
  return join(getDataDir(), '.env')
}

export function getAgentCatalogFile(dataDir = getDataDir()): string {
  return join(dataDir, 'db', 'catalog.sqlite')
}

export function getProjectsDir(dataDir = getDataDir()): string {
  return join(dataDir, 'db', 'projects')
}

export function getProjectDir(projectId: string, dataDir = getDataDir()): string {
  validateStorageId(projectId)
  return join(getProjectsDir(dataDir), projectId)
}

export function getAgentConversationsDir(dataDir = getDataDir(), projectId = DEFAULT_WORKSPACE_PROJECT_ID): string {
  return join(getProjectDir(projectId, dataDir), 'conversations')
}

function validateStorageId(ownerThreadId: string): void {
  if (
    typeof ownerThreadId !== 'string'
    || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(ownerThreadId)
    || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(ownerThreadId)
  ) throw new Error('Agent conversation ID is not a valid storage directory name.')
}

export function getAgentConversationDir(ownerThreadId: string, dataDir = getDataDir(), projectId = DEFAULT_WORKSPACE_PROJECT_ID): string {
  validateStorageId(ownerThreadId)
  return join(getAgentConversationsDir(dataDir, projectId), ownerThreadId)
}

export function getAgentConversationDatabaseFile(ownerThreadId: string, dataDir = getDataDir(), projectId = DEFAULT_WORKSPACE_PROJECT_ID): string {
  return join(getAgentConversationDir(ownerThreadId, dataDir, projectId), 'conversation.sqlite')
}

export function getAgentAttachmentsDir(ownerThreadId: string, dataDir = getDataDir(), projectId = DEFAULT_WORKSPACE_PROJECT_ID): string {
  return join(getAgentConversationDir(ownerThreadId, dataDir, projectId), 'attachments')
}

export function getFileEditRecordsDir(ownerThreadId: string, dataDir = getDataDir(), projectId = DEFAULT_WORKSPACE_PROJECT_ID): string {
  return join(getAgentConversationDir(ownerThreadId, dataDir, projectId), 'file_edits')
}

export function getAgentConversationTempDir(ownerThreadId: string, dataDir = getDataDir()): string {
  getAgentConversationDir(ownerThreadId, dataDir) // Validate before constructing a managed path.
  return join(dataDir, 'tmp', 'conversations', ownerThreadId)
}

export function getCacheDir(): string {
  return join(getDataDir(), 'cache')
}

export function getTempDir(): string {
  return join(getDataDir(), 'tmp')
}

export function getProjectStoreFile(dataDir = getDataDir()): string {
  return join(getProjectsDir(dataDir), 'state.json')
}

export function getInputHistoryFile(dataDir = getDataDir()): string {
  return join(dataDir, 'db', inputHistoryFileName)
}

export function getLangDir(): string {
  return join(getDataDir(), 'lang')
}

export function getSkillsDir(): string {
  return join(getDataDir(), 'skills')
}

export function getSystemSkillsDir(): string {
  return join(getBundledDataDir(), 'skills')
}

export function getSkillExamplesDir(): string {
  return join(getBundledExamplesDir(), 'skills')
}

export function getToolExamplesDir(): string {
  return join(getBundledExamplesDir(), 'tools')
}

export function getSubagentExamplesDir(): string {
  return join(getBundledExamplesDir(), 'subagents')
}

export function getPluginExamplesDir(): string {
  return join(getBundledExamplesDir(), 'plugins')
}

export function getLogDir(): string {
  return join(getDataDir(), 'log')
}

export function getDeveloperHttpTraceDir(): string {
  return join(getDataDir(), 'dev', 'model-http')
}
