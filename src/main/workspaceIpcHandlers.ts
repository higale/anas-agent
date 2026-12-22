import { packageResourceErrors } from '@shared/packageResources'
import { listSubagentToolSnapshot } from './toolsStore'
import { createResourceDirectories } from './resourceDirectories'
import { saveImage } from './imageExport'
import { registerExpertIpc } from './expertIpc'
import { resolveProjectSourceFolders } from './projectWorkspace'
import { addExternalSubagentDirectory, listSubagentRoots, updateExternalSubagentDirectory, importSubagentPackages, nextSubagentPackageName, findSubagentPackage } from './subagentPackages'
import { listSubagentFiles, readSubagentFile, saveSubagentFile } from './subagentPackageFiles'
import { listSubagentSkills } from './skillsStore'
import { setToolEnabled, addExternalToolDirectory, updateExternalToolDirectory, removeExternalToolDirectory, moveExternalToolDirectory, listToolFiles, readToolFile, saveToolFile, createToolFile, toolFileExists, importToolDirectories, initializeToolsStore, listToolSnapshot, toToolImportError } from './toolsStore'
import type { ToolImportResult } from '@shared/types'
import { projectOperation } from './projectOperation'
import { ProjectOperationFailure } from '@shared/projectOperation'
import { BrowserWindow, shell } from 'electron'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { AppAvatar, AppConfigSnapshot, AppProfileUpdate, AppSettingsUpdate, AttachmentPreview, AttachmentPreviewOptions, FileIconImage, FileIconSize, InputHistorySnapshot, McpServerConfigSave, McpServerUpdate, McpToolStatus, ModelListRequest, ModelListResponse, ModelProviderConfigSave, Project, ProjectCreateRequest, ProjectStateUpdate, ProjectUpdateRequest, ProviderModelConfigSave, SelectedAttachment, SkillAvailabilityUpdate, SkillDirectoryAddResult, SkillFileNode, SkillFilePreview, SkillImportResult, SkillInvocationResult, SkillRootUpdate, SkillSnapshot, SpeechReplyConfig, SubagentConfigSave } from '@shared/types'
import type { SearchToolId, SearchToolConfig } from '@shared/searchTools'
import { testSearchTool } from './llm/searchTools'
import { getSearchTools, saveSearchTool, setMcpToolEnabled, saveCustomTool, deleteCustomTool, moveCustomTool, addProviderModels, deleteMcpServer, deleteModelProvider, deleteProviderModel, deleteSubagent, getAppConfigSnapshot, moveMcpServer, moveModelProvider, moveProviderModel, moveSubagent, onAppConfigChanged, saveMcpServer, saveModelProvider, saveProviderModel, saveSubagent, selectDefaultModel, updateMcpServer, updateProfile, updateSettings, updateSpeechReply } from './config/appConfig'
import { validateCustomToolSchema } from '@shared/customTools'
import { createSkillPackage, deleteSkillPackage, newSkillDraft, addExternalSkillDirectory, buildUserSkillInvocation, importSkillDirectories, listSkillFiles, listSkillSnapshot, listProjectSkillShortcuts, moveExternalSkillDirectory, readSkillFile, saveSkillFile, removeExternalSkillDirectory, toSkillImportError, updateExternalSkillDirectory, updateSkillAvailability } from './skillsStore'
import { getSkillExamplesDir, getSubagentExamplesDir, getToolExamplesDir } from './config/dataDir'
import { addInputHistory, getInputHistory, removeInputHistory, setInputHistoryPinned } from './inputHistoryStore'
import { setMcpServerRunning, getCachedMcpStatus, loadMcpRuntimeForCurrentConfig } from './mcpRuntimeService'
import { fetchAvailableModels, getCachedAvailableModels } from './modelListService'
import { attachmentExtensions, clearAvatarImage, onAvatarChanged, readAttachmentPreview, readAvatarImage, readIconImageSource, readFileIcon, readSelectedAttachments, releaseTemporaryAttachments, retainTemporaryAttachment, setAvatarSelection } from './attachments'
import { configureRuntimeLogger } from './runtimeLogger'
import { applyNativeTheme, configureApplicationMenu } from './appShell'
import { dialogParentFromEvent, showModalOpenDialog } from './modalDialog'
import { createProject, getProject, listProjects, updateProject, updateProjectState, validateProjectSourceFolders } from './projectStore'
import { runtimeLog } from './runtimeLogger'
import { deleteProjectLifecycle, deleteProjectThreadsLifecycle, recoverPendingProjectDeletion } from './agent/agentIpcHandlers'
import { handleMainIpc } from './ipcSecurity'
import { resolveWorkspaceContentPath } from './workspaceContentPath'
import { consumePendingAvatarUpdate } from './avatarConfigService'
import { runApplicationDataOperation } from './applicationDataLifecycle'
import { refreshPanelAppearance, updatePanelProject } from './panels/panelHost'
import { reconcileExpertSessions } from './agent/agentIpcHandlers'
import { panelPages } from './panels/panelRegistry'
import { resourceIconCatalog } from '@shared/iconChoice'

function runMcpUpdateInBackground(operation: Promise<unknown>, action: string): void {
  void operation.catch((reason) => {
    runtimeLog('warn', 'mcp', `Failed to ${action}.`, { error: reason })
  })
}

export function registerWorkspaceIpcHandlers(): void {
  onAppConfigChanged((change) => {
    const { key, snapshot } = change
    if (key === 'language') {
      void runApplicationDataOperation(() => configureApplicationMenu()).catch((reason) => {
        runtimeLog('warn', 'config', 'Failed to apply a saved language config change.', { error: reason })
      })
    }
    if (key === 'theme') applyNativeTheme(snapshot.settings.theme)
    if (key === 'log_level' || key === 'log_retention_days') {
      configureRuntimeLogger(snapshot.settings.logLevel, snapshot.settings.logRetentionDays)
    }
    for (const window of BrowserWindow.getAllWindows()) {
      try {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
          window.webContents.send('config:changed', change)
        }
      } catch (reason) {
        try {
          runtimeLog('warn', 'config', 'Failed to notify a renderer about a saved config change.', { error: reason })
        } catch {
          // Notification is best-effort after the config has already been persisted.
        }
      }
    }
  })
  onAvatarChanged((avatar) => {
    for (const window of BrowserWindow.getAllWindows()) {
      try {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
          window.webContents.send('files:avatarChanged', avatar)
        }
      } catch (reason) {
        try {
          runtimeLog('warn', 'avatar', 'Failed to notify a renderer about a saved avatar change.', { error: reason })
        } catch {
          // Notification is best-effort after the avatar assets have already committed.
        }
      }
    }
  })
  handleMainIpc('projects:list', async (): Promise<Project[]> => {
    await recoverPendingProjectDeletion()
    return listProjects()
  })
  handleMainIpc('projects:getDefaultDirectory', async (): Promise<string> => (await resolveProjectSourceFolders({ sourceFolders: [] }))[0])
  handleMainIpc('projects:create', async (_event, request: ProjectCreateRequest) => projectOperation(async () => {
    await recoverPendingProjectDeletion()
    return createProject(request)
  }))
  handleMainIpc('projects:update', async (_event, projectId: string, request: ProjectUpdateRequest) => projectOperation(async () => {
    await recoverPendingProjectDeletion()
    const project = await updateProject(projectId, request)
    await updatePanelProject(project)
    await reconcileExpertSessions(projectId)
    return project
  }))
  handleMainIpc('projects:updateState', async (_event, projectId: string, update: ProjectStateUpdate): Promise<Project> => {
    await recoverPendingProjectDeletion()
    return updateProjectState(projectId, update)
  })
  handleMainIpc('projects:delete', async (_event, projectId: string) => deleteProjectLifecycle(projectId))
  handleMainIpc('projects:deleteThreads', async (_event, projectId: string) => deleteProjectThreadsLifecycle(projectId))
  handleMainIpc('projects:openSourceFolder', async (_event, projectId: string, sourceFolder?: string): Promise<string> => {
    if (typeof projectId !== 'string' || (sourceFolder !== undefined && typeof sourceFolder !== 'string')) {
      throw new Error('Project source folder is invalid.')
    }
    const project = await getProject(projectId)
    const folders = await resolveProjectSourceFolders(project)
    sourceFolder ??= folders[0]
    if (!folders.includes(sourceFolder)) {
      throw new Error('Source folder does not belong to the project.')
    }
    const info = await stat(sourceFolder)
    if (!info.isDirectory()) throw new Error('Project source folder is not a directory.')
    const error = await shell.openPath(sourceFolder)
    if (error) throw new Error(error)
    return sourceFolder
  })
  handleMainIpc('projects:fromDroppedFiles', async (_event, filePaths: string[]) => projectOperation(async () => {
    if (!Array.isArray(filePaths)) throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Dropped project folders are invalid.')
    return validateProjectSourceFolders(filePaths)
  }))
  handleMainIpc('projects:chooseSourceFolders', async (event, multiple = true) => projectOperation(async () => {
    if (typeof multiple !== 'boolean') throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Invalid folder selection mode.')
    const result = await showModalOpenDialog(dialogParentFromEvent(event), {
      title: 'Choose project source folders',
      properties: ['openDirectory', ...(multiple ? ['multiSelections' as const] : []), 'createDirectory']
    })
    return result.canceled ? [] : result.filePaths
  }))
  for (const channel of ['projects:chooseSkillDirectories', 'projects:chooseToolDirectories']) handleMainIpc(channel, async (event) => projectOperation(async () => {
    const result = await showModalOpenDialog(dialogParentFromEvent(event), {
      properties: ['openDirectory', 'multiSelections']
    })
    if (result.canceled) return []
    const paths = await Promise.all(result.filePaths.map(async path => {
      if (!(await stat(path)).isDirectory()) throw new ProjectOperationFailure({ code: 'not_directory', path }, 'Selected resource root is not a directory.')
      return realpath(path)
    }))
    return createResourceDirectories(paths, channel === 'projects:chooseSkillDirectories' ? 'skills' : 'tools')
  }))
  handleMainIpc('config:get', async (): Promise<AppConfigSnapshot> => {
    try {
      await consumePendingAvatarUpdate()
    } catch (reason) {
      runtimeLog('warn', 'profile', 'Failed to apply a pending avatar update during config refresh.', { error: reason })
    }
    const snapshot = await getAppConfigSnapshot()
    panelPages.setResourceIcons(resourceIconCatalog(snapshot))
    return snapshot
  })
  handleMainIpc('config:selectDefaultModel', async (_event, modelConfigId: string | null): Promise<AppConfigSnapshot> => selectDefaultModel(modelConfigId))
  handleMainIpc('config:saveModelProvider', async (_event, provider: ModelProviderConfigSave): Promise<AppConfigSnapshot> => saveModelProvider(provider))
  handleMainIpc('config:deleteModelProvider', async (_event, providerId: string): Promise<AppConfigSnapshot> => deleteModelProvider(providerId))
  handleMainIpc('config:moveModelProvider', async (_event, providerId: string, direction: -1 | 1): Promise<AppConfigSnapshot> => moveModelProvider(providerId, direction))
  handleMainIpc('config:saveProviderModel', async (_event, model: ProviderModelConfigSave): Promise<AppConfigSnapshot> => saveProviderModel(model))
  handleMainIpc('config:addProviderModels', async (_event, models: ProviderModelConfigSave[]): Promise<AppConfigSnapshot> => addProviderModels(models))
  handleMainIpc('config:deleteProviderModel', async (_event, providerId: string, modelConfigId: string): Promise<AppConfigSnapshot> => deleteProviderModel(providerId, modelConfigId))
  handleMainIpc('config:moveProviderModel', async (_event, providerId: string, modelConfigId: string, direction: -1 | 1): Promise<AppConfigSnapshot> => moveProviderModel(providerId, modelConfigId, direction))
  handleMainIpc('tools:validateSchema', (_event, schema: unknown) => { validateCustomToolSchema(schema) })
  handleMainIpc('tools:get', async (_event, input: import('@shared/toolPackages').ToolCatalogInput = {}) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid tool catalog request.')
    const project = input.toolDirectories === undefined && input.projectId ? await getProject(input.projectId) : undefined
    return listToolSnapshot({ ...input, toolDirectories: input.toolDirectories ?? project?.toolDirectories ?? [] })
  })
  handleMainIpc('tools:setEnabled', async (_event, id: string, enabled: boolean) => setToolEnabled(id, enabled))
  handleMainIpc('tools:refresh', async () => getAppConfigSnapshot())
  handleMainIpc('tools:addDirectory', async event => {
    const result = await showModalOpenDialog(dialogParentFromEvent(event), { properties: ['openDirectory'] })
    if (result.canceled || !result.filePaths.length) return { status: 'cancelled' }
    await addExternalToolDirectory(result.filePaths[0])
    return { status: 'added' }
  })
  handleMainIpc('tools:updateDirectory', async (_event, id: string, update: import('@shared/resourceIdentity').ResourceDirectoryUpdate) => updateExternalToolDirectory(id, update))
  handleMainIpc('tools:removeDirectory', async (_event, id: string) => removeExternalToolDirectory(id))
  handleMainIpc('tools:moveDirectory', async (_event, id: string, direction: -1 | 1) => moveExternalToolDirectory(id, direction))
  handleMainIpc('tools:listFiles', async (_event, id: string, path?: string, folders?: import('@shared/resourceIdentity').ResourceDirectory[]) => listToolFiles(id, path, folders))
  handleMainIpc('tools:createFile', async (_event, id: string, path: string, expectedDirectory: string, folders?: import('@shared/resourceIdentity').ResourceDirectory[]) => createToolFile(id, path, expectedDirectory, folders))
  handleMainIpc('tools:fileExists', async (_event, id: string, path: string, folders?: import('@shared/resourceIdentity').ResourceDirectory[]) => toolFileExists(id, path, folders))
  handleMainIpc('tools:saveFile', async (_event, id: string, path: string, update: import('@shared/packageFiles').PackageFileUpdate, folders?: import('@shared/resourceIdentity').ResourceDirectory[]) => saveToolFile(id, path, update, folders))
  handleMainIpc('tools:readFile', async (_event, id: string, path: string, folders?: import('@shared/resourceIdentity').ResourceDirectory[]) => readToolFile(id, path, folders))
  handleMainIpc('tools:importDirectories', async (event, rootId: string, expectedDirectory: string): Promise<ToolImportResult> => {
    try {
      await initializeToolsStore()
      const result = await showModalOpenDialog(dialogParentFromEvent(event), {
        defaultPath: getToolExamplesDir(), properties: ['openDirectory', 'multiSelections']
      })
      if (result.canceled || !result.filePaths.length) return { status: 'cancelled' }
      return { status: 'imported', ...await importToolDirectories(result.filePaths, rootId, expectedDirectory) }
    } catch (reason) {
      const error = toToolImportError(reason)
      if (error.code === 'failed') runtimeLog('error', 'tools', 'Failed to import tool directories.', { error: reason })
      return { status: 'error', error }
    }
  })
  handleMainIpc('config:saveCustomTool', async (_event, tool: import('@shared/customTools').CustomToolSave) => saveCustomTool(tool))
  handleMainIpc('config:deleteCustomTool', async (_event, id: string, expected: Pick<import('@shared/toolPackages').ToolPackage, 'directory' | 'definition'> & { rootPath: string }) => deleteCustomTool(id, expected))
  handleMainIpc('config:moveCustomTool', async (_event, id: string, direction: -1 | 1) => moveCustomTool(id, direction))
  registerExpertIpc()
  handleMainIpc('subagents:roots', () => listSubagentRoots())
  handleMainIpc('subagents:nextName', (_event, rootId: string) => nextSubagentPackageName(rootId))
  handleMainIpc('subagents:addDirectory', async event => {
    const result = await showModalOpenDialog(dialogParentFromEvent(event), { properties: ['openDirectory'] })
    if (result.canceled || !result.filePaths[0]) return false
    await addExternalSubagentDirectory(result.filePaths[0])
    return true
  })
  handleMainIpc('subagents:updateDirectory', (_event, id: string, update: import('@shared/subagentPackages').SubagentDirectoryUpdate) => updateExternalSubagentDirectory(id, update))
  handleMainIpc('subagents:resources', async (_event, id: string) => {
    const ids = [(await findSubagentPackage(id)).key!]
    const skills = await listSubagentSkills(ids), tools = await listSubagentToolSnapshot(ids[0])
    return { skills, tools: tools.tools, loadErrors: packageResourceErrors(skills, tools) }
  })
  handleMainIpc('subagents:listFiles', (_event, id: string, path?: string) => listSubagentFiles(id, path))
  handleMainIpc('subagents:readFile', (_event, id: string, path: string) => readSubagentFile(id, path))
  handleMainIpc('subagents:saveFile', (_event, id: string, path: string, update: import('@shared/packageFiles').PackageFileUpdate) => saveSubagentFile(id, path, update))
  handleMainIpc('subagents:import', async (event, source: { id: string; path: string }) => {
    const result = await showModalOpenDialog(dialogParentFromEvent(event), { defaultPath: getSubagentExamplesDir(), properties: ['openDirectory', 'multiSelections'] })
    if (result.canceled || !result.filePaths.length) return null
    return importSubagentPackages(result.filePaths, source)
  })
  handleMainIpc('config:saveSubagent', async (_event, subagent: SubagentConfigSave, expected: import('@shared/types').SubagentConfig | null, createSource?: { id: string; path: string }): Promise<import('@shared/types').SubagentConfig> => {
    const saved = await saveSubagent(subagent, expected, createSource)
    panelPages.setResourceIcon('subagents', saved)
    return saved
  })
  handleMainIpc('config:deleteSubagent', async (_event, id: string, expected: import('@shared/types').SubagentConfig): Promise<void> => {
    await deleteSubagent(id, expected)
    panelPages.setResourceIcon('subagents', { key: expected.key })
  })
  handleMainIpc('config:moveSubagent', async (_event, index: number | string, direction: -1 | 1): Promise<import('@shared/types').SubagentConfig[]> => moveSubagent(index, direction))
  handleMainIpc('config:getCachedModels', async (_event, request: ModelListRequest): Promise<ModelListResponse | null> => getCachedAvailableModels(request))
  handleMainIpc('config:fetchModels', async (_event, request: ModelListRequest): Promise<ModelListResponse> => fetchAvailableModels(request))
  handleMainIpc('config:getSearchTools', async () => getSearchTools())
  handleMainIpc('config:saveSearchTool', async (_event, id: SearchToolId, config: SearchToolConfig) => saveSearchTool(id, config))
  handleMainIpc('config:testSearchTool', async (_event, id: SearchToolId, config: SearchToolConfig) => testSearchTool(id, config))
  handleMainIpc('config:updateSettings', async (_event, settings: AppSettingsUpdate): Promise<AppConfigSnapshot> => {
    const snapshot = await updateSettings(settings)
    if (settings.language !== undefined) {
      await configureApplicationMenu()
      await refreshPanelAppearance()
    }
    if (settings.theme !== undefined) applyNativeTheme(snapshot.settings.theme)
    if (settings.logLevel !== undefined || settings.logRetentionDays !== undefined) {
      configureRuntimeLogger(snapshot.settings.logLevel, snapshot.settings.logRetentionDays)
    }
    return snapshot
  })
  handleMainIpc('config:updateProfile', async (_event, profile: AppProfileUpdate): Promise<AppConfigSnapshot> => {
    return updateProfile(profile)
  })
  handleMainIpc('config:updateSpeechReply', async (_event, settings: Partial<SpeechReplyConfig>): Promise<AppConfigSnapshot> => {
    return updateSpeechReply(settings)
  })
  handleMainIpc('config:updateMcpServer', async (_event, id: string, update: McpServerUpdate): Promise<import('@shared/types').McpServerConfigDetail> => {
    const snapshot = await updateMcpServer(id, update)
    runMcpUpdateInBackground(loadMcpRuntimeForCurrentConfig(), 'apply an updated MCP server')
    return snapshot
  })
  handleMainIpc('config:saveMcpServer', async (_event, server: McpServerConfigSave, expected: import('@shared/types').McpServerConfigDetail | null): Promise<import('@shared/types').McpServerConfigDetail> => {
    const snapshot = await saveMcpServer(server, expected)
    runMcpUpdateInBackground(
      loadMcpRuntimeForCurrentConfig(),
      'load a saved MCP server'
    )
    return snapshot
  })
  handleMainIpc('config:deleteMcpServer', async (_event, id: string, expected: import('@shared/types').McpServerConfigDetail): Promise<void> => {
    await deleteMcpServer(id, expected)
    runMcpUpdateInBackground(
      loadMcpRuntimeForCurrentConfig(),
      'remove a deleted MCP server'
    )
  })
  handleMainIpc('config:moveMcpServer', async (_event, id: string, direction: -1 | 1): Promise<string[]> => {
    const snapshot = await moveMcpServer(id, direction)
    runMcpUpdateInBackground(loadMcpRuntimeForCurrentConfig(), 'apply reordered MCP servers')
    return snapshot
  })
  handleMainIpc('skills:getShortcuts', async (_event, projectId: string): Promise<SkillSnapshot> => listProjectSkillShortcuts(projectId))
  handleMainIpc('skills:get', async (_event, input?: import('@shared/types').SkillCatalogInput): Promise<SkillSnapshot> => listSkillSnapshot(input))
  handleMainIpc('skills:listFiles', async (_event, projectId: string | undefined, skillId: string, relativePath?: string): Promise<SkillFileNode[]> => listSkillFiles(projectId, skillId, relativePath))
  handleMainIpc('skills:saveFile', async (_event, projectId: string | undefined, skillId: string, path: string, update: import('@shared/packageFiles').PackageFileUpdate & { rootPath: string }) => saveSkillFile(projectId, skillId, path, update))
  handleMainIpc('skills:readFile', async (_event, projectId: string | undefined, skillId: string, relativePath: string): Promise<SkillFilePreview> => readSkillFile(projectId, skillId, relativePath))
  handleMainIpc('skills:invoke', async (_event, ...args: Parameters<typeof buildUserSkillInvocation>): Promise<SkillInvocationResult> => buildUserSkillInvocation(...args))
  handleMainIpc('skills:updateAvailability', async (_event, projectId: string | undefined, skillId: string, settings: SkillAvailabilityUpdate) => updateSkillAvailability(projectId, skillId, settings))
  handleMainIpc('skills:addDirectory', async (event, projectId?: string): Promise<SkillDirectoryAddResult> => {
    const result = await showModalOpenDialog(dialogParentFromEvent(event), {
      properties: ['openDirectory']
    })
    const path = result.filePaths[0]
    if (result.canceled || !path) return { status: 'cancelled' }
    return { status: 'added', directory: await addExternalSkillDirectory(path, projectId) }
  })
  handleMainIpc('skills:newDraft', (_event, rootId: string) => newSkillDraft(rootId))
  handleMainIpc('skills:create', (_event, rootId: string, content: string, expectedDirectory: string) => createSkillPackage(rootId, content, expectedDirectory))
  handleMainIpc('skills:delete', (_event, skillId: string, expected: Pick<import('@shared/types').SkillSummary, 'dirPath' | 'linked' | 'linkTarget' | 'resolvedDirPath'> & { rootPath: string }) => deleteSkillPackage(skillId, expected))
  handleMainIpc('skills:importDirectories', async (event, rootId: string, expectedDirectory: string): Promise<SkillImportResult> => {
    const result = await showModalOpenDialog(dialogParentFromEvent(event), {
      defaultPath: getSkillExamplesDir(),
      properties: ['openDirectory', 'multiSelections']
    })
    if (result.canceled || result.filePaths.length === 0) return { status: 'cancelled' }
    try {
      return { status: 'completed', ...await importSkillDirectories(result.filePaths, rootId, expectedDirectory) }
    } catch (reason) {
      const error = toSkillImportError(reason)
      if (error.code === 'failed') runtimeLog('error', 'skills', 'Failed to import Skill directories.', { error: reason })
      return { status: 'error', error }
    }
  })
  handleMainIpc('skills:updateDirectory', async (_event, rootId: string, update: SkillRootUpdate) => updateExternalSkillDirectory(rootId, update))
  handleMainIpc('skills:removeDirectory', async (_event, rootId: string) => removeExternalSkillDirectory(rootId))
  handleMainIpc('skills:moveDirectory', async (_event, rootId: string, direction: -1 | 1) => moveExternalSkillDirectory(rootId, direction))
  handleMainIpc('mcp:setRunning', async (_event, id: string, running: boolean): Promise<McpToolStatus> => {
    if (typeof id !== 'string' || !id || typeof running !== 'boolean') throw new Error('Invalid MCP start/stop request.')
    return setMcpServerRunning(id, running)
  })
  handleMainIpc('mcp:setToolsEnabled', async (_event, id: string, names: string[], enabled: boolean): Promise<McpToolStatus> => {
    await setMcpToolEnabled(id, names, enabled)
    return loadMcpRuntimeForCurrentConfig()
  })
  handleMainIpc('mcp:status', async (): Promise<McpToolStatus | null> => {
    return getCachedMcpStatus()
  })
  handleMainIpc('inputHistory:get', async (): Promise<InputHistorySnapshot> => getInputHistory())
  handleMainIpc('inputHistory:add', async (_event, text: string): Promise<InputHistorySnapshot> => addInputHistory(text))
  handleMainIpc('inputHistory:remove', async (_event, text: string): Promise<InputHistorySnapshot> => removeInputHistory(text))
  handleMainIpc('inputHistory:setPinned', async (_event, text: string, pinned: boolean): Promise<InputHistorySnapshot> => setInputHistoryPinned(text, pinned))
  handleMainIpc('files:getAvatar', async (): Promise<AppAvatar> => {
    return readAvatarImage()
  })
  handleMainIpc('files:readIconImageSource', async (_event, path: unknown) => readIconImageSource(path))
  handleMainIpc('files:setAvatar', async (_event, icon: unknown): Promise<AppAvatar> => setAvatarSelection(icon))
  handleMainIpc('files:clearAvatar', async (): Promise<AppAvatar> => {
    return clearAvatarImage()
  })
  handleMainIpc('files:openText', async (event): Promise<SelectedAttachment[]> => {
    const result = await showModalOpenDialog(dialogParentFromEvent(event), {
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Attachments', extensions: attachmentExtensions },
        { name: 'All Files', extensions: ['*'] }
      ]
    })
    if (result.canceled) return []

    return readSelectedAttachments(result.filePaths)
  })
  handleMainIpc('files:readDroppedAttachments', async (_event, filePaths: string[]): Promise<SelectedAttachment[]> => {
    if (!Array.isArray(filePaths)) return []
    return readSelectedAttachments(filePaths.filter((filePath): filePath is string => typeof filePath === 'string'))
  })
  handleMainIpc('files:readAttachments', async (_event, filePaths: string[]): Promise<SelectedAttachment[]> => {
    if (!Array.isArray(filePaths)) return []
    return readSelectedAttachments(filePaths.filter((filePath): filePath is string => typeof filePath === 'string'))
  })
  handleMainIpc('files:releaseTemporaryAttachments', async (_event, filePaths: string[]): Promise<void> => {
    if (!Array.isArray(filePaths)) return
    await releaseTemporaryAttachments(
      filePaths.filter((filePath): filePath is string => typeof filePath === 'string')
    )
  })
  handleMainIpc('files:retainTemporaryAttachment', async (_event, filePath: string, projectId: string): Promise<string> => {
    if (typeof filePath !== 'string' || !isAbsolute(filePath) || typeof projectId !== 'string') {
      throw new Error('Invalid attachment path request.')
    }
    return retainTemporaryAttachment(filePath, projectId)
  })
  handleMainIpc('files:readAttachmentPreview', async (_event, filePath: string, options?: AttachmentPreviewOptions): Promise<AttachmentPreview | null> => {
    if (typeof filePath !== 'string' || filePath.trim().length === 0) return null
    const normalizedOptions = options && typeof options === 'object' && !Array.isArray(options)
      ? options
      : undefined
    const projectId = typeof normalizedOptions?.projectId === 'string'
      ? normalizedOptions.projectId.trim()
      : ''
    const requestedPath = filePath.trim()
    const project = !isAbsolute(requestedPath) && projectId ? await getProject(projectId) : undefined
    const resolvedPath = await resolveWorkspaceContentPath(requestedPath, project)
    if (!resolvedPath) return null
    return readAttachmentPreview(resolvedPath, normalizedOptions && {
      mode: normalizedOptions.mode,
      size: normalizedOptions.size
    })
  })
  handleMainIpc('files:saveImage', (event, dataUri: unknown) => saveImage(dialogParentFromEvent(event), dataUri))
  handleMainIpc('files:readFileIcon', async (_event, filePath: string, size?: FileIconSize): Promise<FileIconImage | null> => {
    if (typeof filePath !== 'string' || filePath.trim().length === 0) return null
    try {
      return await readFileIcon(filePath, size)
    } catch {
      return null
    }
  })
  handleMainIpc('files:openDirectory', async (_event, directoryPath: string): Promise<string> => {
    if (typeof directoryPath !== 'string' || !directoryPath.trim()) throw new Error('Directory path is required.')
    if (!(await stat(directoryPath)).isDirectory()) throw new Error('Path is not a directory.')
    const error = await shell.openPath(directoryPath)
    if (error) throw new Error(error)
    return directoryPath
  })
  handleMainIpc('files:showItemInFolder', async (_event, filePath: string, projectId?: string): Promise<string> => {
    if (typeof filePath !== 'string' || filePath.trim().length === 0) throw new Error('File path is required.')
    const project = !isAbsolute(filePath) && typeof projectId === 'string' && projectId.trim()
      ? await getProject(projectId.trim()) : undefined
    const resolvedPath = await resolveWorkspaceContentPath(filePath, project)
    if (!resolvedPath) throw new Error('Relative file path requires a project.')
    await stat(resolvedPath)
    shell.showItemInFolder(resolvedPath)
    return resolvedPath
  })
}
