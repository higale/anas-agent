import { directoryFromSource, sourceFromDirectory } from '@shared/resourceIdentity'
import { parseResourceSources, serializeResourceSources } from '@shared/resourceTree'
import { discoverResourceDirectories, mergeResourceRegistrations } from './resourceSourceDiscovery'
import { expertSelection } from '@shared/expert'
import { normalizeIconData } from '@shared/iconImage'
import { requireIconImageEdit, requireIconSvgTransform } from '@shared/iconImageEdit'
import { iconChoiceFromRaw, iconChoiceToRaw } from '@shared/iconChoice'
import { iconChoiceFromFields, iconFieldsFromChoice, type IconChoice, type IconFields } from '@shared/iconAppearance'
import { normalizeIconEmoji } from '@shared/iconEmoji'
import { normalizeCompressionPrompt } from '@shared/summaryPrompt'
import type { AgentAccessMode, AgentThread } from '@shared/agentTypes'
import { orderProjectThreads, projectSidebarGroup, reorderSidebarItems, type SidebarReorderRequest } from '@shared/sidebarOrder'
import { ProjectOperationFailure } from '@shared/projectOperation'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { app } from 'electron'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { getProjectStoreFile } from './config/dataDir'
import { getAppSettings } from './config/appConfig'
import { getConfiguredTranslator } from './languageStore'
import { getAvailableProjectName, getProjectFolderName, hasDuplicateProjectName } from '@shared/projectName'
import { isProjectDirectoryId, isProjectStorageEntry } from './projectStorageEntries'
import { parseResourceDirectories } from './resourceDirectories'
import { DEFAULT_WORKSPACE_ICON, ICON_COLORS, ICON_NAMES } from '@shared/iconAppearance'
import { normalizeCapabilityChoices, defaultCapabilities, defaultProjectSettings, parseCapabilities, serializeCapabilities, validateCapabilities } from '@shared/agentCapabilities'
import {
  compareProjects,
  DEFAULT_WORKSPACE_PROJECT_ID,
  type Project,
  type ProjectCreateRequest,
  type ProjectModelSelection,
  type ProjectStateUpdate,
  type ProjectUpdateRequest
} from '@shared/types'

interface StoredProjects {
  version: 0
  projects: Project[]
}

interface ProjectDeletionJournal {
  version: 0
  projectId: string
  threadIds: string[]
  previous: ReturnType<typeof serializeProjectStore>
  next: ReturnType<typeof serializeProjectStore>
}

let projectMutationTail: Promise<void> = Promise.resolve()
const projectReadImages = new WeakMap<StoredProjects, Map<string, string | undefined>>()
const projectInitializations = new Map<string, Promise<void>>()
const projectIconNames = new Set<string>(ICON_NAMES)
const projectIconColors = new Set<string>(ICON_COLORS)

function serializeProjectMutation<T>(mutation: () => Promise<T>): Promise<T> {
  const result = projectMutationTail.then(mutation, mutation)
  projectMutationTail = result.then(() => undefined, () => undefined)
  return result
}

function now(): string {
  return new Date().toISOString()
}

function initialDefaultWorkspaceName(): string {
  const locale = typeof app?.getLocale === 'function' ? app.getLocale() : 'en'
  return locale.toLowerCase().startsWith('zh') ? '默认项目' : 'Default Project'
}

function applyDefaultWorkspaceName(store: StoredProjects): StoredProjects {
  const name = initialDefaultWorkspaceName()
  const result = { ...store, projects: store.projects.map(project => project.id === DEFAULT_WORKSPACE_PROJECT_ID
    ? { ...project, name }
    : project) }
  const image = projectReadImages.get(store)
  if (image) projectReadImages.set(result, image)
  return result
}

function projectAppearance(choice: IconChoice | undefined): IconFields {
  return Object.fromEntries(Object.entries(iconFieldsFromChoice(choice))
    .filter(([, value]) => value !== undefined && value !== '')) as IconFields
}

function requireProject(value: unknown, index: number): Project {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Project ${index + 1} has an invalid format.`)
  }
  const project = value as Record<string, unknown>
  if (
    typeof project.id !== 'string' || !project.id.trim()
    || typeof project.name !== 'string' || !project.name.trim()
    || 'iconData' in project || 'iconEmoji' in project || 'iconImageEdit' in project || 'iconSvgTransform' in project
    || typeof project.pinned !== 'boolean'
    || typeof project.collapsed !== 'boolean'
    || typeof project.createdAt !== 'string' || !Number.isFinite(Date.parse(project.createdAt))
    || typeof project.updatedAt !== 'string' || !Number.isFinite(Date.parse(project.updatedAt))
  ) {
    throw new Error(`Project ${index + 1} has an invalid format.`)
  }
  const sourceFolders = project.sourceFolders === undefined ? [] : project.sourceFolders
  const choice = iconChoiceFromRaw(project.icon_choice)
  const appearance = projectAppearance(choice)
  const icon = appearance.icon ?? (project.id === DEFAULT_WORKSPACE_PROJECT_ID && !choice ? DEFAULT_WORKSPACE_ICON : undefined)
  if (!Array.isArray(sourceFolders) || sourceFolders.some(folder => typeof folder !== 'string' || !folder.trim())) {
    throw new Error(`Project ${index + 1} has an invalid format.`)
  }
  const { model_config_id, model_parameter_preset_id, capabilities,
    coding_mode = defaultProjectSettings.codingMode, compression_prompt, access_mode, sort_order, thread_order,
    skill_sources, tool_sources } = project
  if (sort_order !== undefined && (typeof sort_order !== 'number' || !Number.isSafeInteger(sort_order))) {
    throw new Error(`Project ${index + 1} has an invalid sort order.`)
  }
  if (thread_order !== undefined && (!Array.isArray(thread_order)
    || thread_order.some((id) => typeof id !== 'string' || !id.trim())
    || new Set(thread_order).size !== thread_order.length)) {
    throw new Error(`Project ${index + 1} has an invalid thread order.`)
  }
  const selection = validateProjectModelSelection({
    modelConfigId: model_config_id,
    modelParameterPresetId: model_parameter_preset_id
  })
  if (typeof coding_mode !== 'boolean') throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Invalid project coding mode.')
  return {
    id: project.id,
    name: project.name,
    pinned: project.pinned,
    ...(project.expert === undefined ? {} : { expert: expertSelection(project.expert) }),
    collapsed: project.collapsed,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    ...(icon !== undefined ? { icon: icon as Project['icon'] } : {}),
    ...appearance,
    ...selection,
    ...(sort_order !== undefined ? { sortOrder: sort_order } : {}),
    ...(thread_order !== undefined ? { threadOrder: thread_order as string[] } : {}),
    sourceFolders,
    skillDirectories: parseResourceDirectories(parseResourceSources(skill_sources ?? []).map(directoryFromSource)),
    toolDirectories: parseResourceDirectories(parseResourceSources(tool_sources ?? []).map(directoryFromSource)),
    accessMode: validateProjectAccessMode(access_mode),
    capabilities: capabilities === undefined ? structuredClone(defaultCapabilities) : normalizeCapabilityChoices(parseCapabilities(capabilities)),
    codingMode: coding_mode,
    compressionPrompt: normalizeCompressionPrompt(compression_prompt),
    prompt: validateProjectPrompt(project.prompt === undefined ? defaultProjectSettings.prompt : project.prompt)
  }
}

export function parseProjectStore(value: unknown): StoredProjects {
  const parsed = value as { version?: unknown; projects?: unknown } | null
  if (!parsed || parsed.version !== 0 || !Array.isArray(parsed.projects)) {
    throw new Error('Project store has an invalid format.')
  }
  const projects = parsed.projects.map(requireProject)
  if (new Set(projects.map((project) => project.id)).size !== projects.length) {
    throw new Error('Project store contains duplicate project IDs.')
  }
  const defaultWorkspace = projects.find((project) => project.id === DEFAULT_WORKSPACE_PROJECT_ID)
  if (!defaultWorkspace || defaultWorkspace.pinned) {
    throw new Error('Project store must contain one unpinned default workspace project.')
  }
  return { version: 0, projects }
}

export async function readProjectStoreFile(path: string, checkRegisteredDirectory?: (directory: string) => void): Promise<StoredProjects> {
  try {
    const image = new Map<string, string | undefined>()
    const read = (file: string) => { const content = readFileSync(file, 'utf8'); image.set(file, content); return content }
    const root = dirname(path)
    if (existsSync(root) && !lstatSync(root).isDirectory()) throw new Error('Project storage must be a real directory.')
    if (existsSync(path) && !lstatSync(path).isFile()) throw new Error('Project state must be a regular file.')
    if (!existsSync(path)) image.set(path, undefined)
    const state = existsSync(path) ? JSON.parse(read(path)) : { version: 0, storage_layout: 'project-directories', projects: [] }
    if (state.version !== 0 || state.storage_layout !== 'project-directories' || !Array.isArray(state.projects)) throw new Error('Invalid project directory state.')
    const states = new Map<string, Record<string, unknown>>()
    for (const entry of state.projects) {
      if (!entry || typeof entry.id !== 'string' || states.has(entry.id)
        || Object.keys(entry).some(key => !['id', 'pinned', 'collapsed', 'sort_order', 'thread_order'].includes(key))) throw new Error('Invalid project UI state.')
      // A filtered snapshot can omit an entire project before readdir sees it.
      if (checkRegisteredDirectory && isProjectDirectoryId(entry.id)) checkRegisteredDirectory(join(root, entry.id))
      states.set(entry.id, entry)
    }
    const projects: unknown[] = []
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!isProjectStorageEntry(root, entry, states.has(entry.name))) continue
      if (!entry.isDirectory()) throw new Error(`Invalid project directory: ${entry.name}`)
      validateProjectDirectoryId(entry.name)
      const file = join(root, entry.name, 'project.json')
      if (!existsSync(file)) throw new Error(`Project definition is missing: ${entry.name}`)
      if (!lstatSync(file).isFile()) throw new Error(`Invalid project definition: ${entry.name}`)
      const document = JSON.parse(read(file))
      if (document.version !== 0 || document.project?.id !== entry.name) throw new Error(`Project directory identity mismatch: ${entry.name}`)
      projects.push({ ...document.project, pinned: false, collapsed: false, ...states.get(entry.name) })
    }
    if (!projects.length && !existsSync(path)) throw Object.assign(new Error('Project store is not initialized.'), { code: 'ENOENT' })
    const store = parseProjectStore({ version: 0, projects })
    projectReadImages.set(store, image)
    return store
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') throw cause
    throw new Error(`Could not read project file: ${path}\n${cause instanceof Error ? cause.message : String(cause)}`, { cause })
  }
}

function validateProjectDirectoryId(id: string): void {
  if (!isProjectDirectoryId(id)) throw new Error('Invalid project directory ID.')
}

function writeAtomicSync(path: string, value: unknown): void {
  const content = `${JSON.stringify(value, null, 2)}\n`
  if (existsSync(path) && readFileSync(path, 'utf8') === content) return
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  writeFileSync(temporary, content, 'utf8')
  renameSync(temporary, path)
}

function directoryJournal(path: string): string { return join(dirname(dirname(path)), 'project-write.json') }

function applyDirectoryWrite(path: string, value: ReturnType<typeof serializeProjectStore>, removed: string[]): void {
  for (const project of value.projects) validateProjectDirectoryId(String(project.id))
  for (const id of removed) {
    validateProjectDirectoryId(id)
    if (value.projects.some(project => project.id === id)) throw new Error('Invalid project write removal.')
  }
  for (const directory of [dirname(dirname(path)), dirname(path), ...value.projects.map(project => join(dirname(path), String(project.id))), ...removed.map(id => join(dirname(path), id))]) {
    if (existsSync(directory) && !lstatSync(directory).isDirectory()) throw new Error(`Project storage must be a real directory: ${directory}`)
  }
  const states: Record<string, unknown>[] = []
  for (const project of value.projects) {
    const { pinned, collapsed, sort_order, thread_order, ...definition } = project
    validateProjectDirectoryId(String(definition.id))
    writeAtomicSync(join(dirname(path), String(definition.id), 'project.json'), { version: 0, project: definition })
    states.push({ id: definition.id, pinned, collapsed, ...(sort_order !== undefined ? { sort_order } : {}), ...(thread_order !== undefined ? { thread_order } : {}) })
  }
  writeAtomicSync(path, { version: 0, storage_layout: 'project-directories', projects: states })
  for (const id of removed) {
    validateProjectDirectoryId(id)
    if (value.projects.some(project => project.id === id)) throw new Error('Invalid project write removal.')
    rmSync(join(dirname(path), id), { recursive: true, force: true })
  }
}

function recoverDirectoryWrite(path: string): void {
  const journal = directoryJournal(path)
  if (!existsSync(journal)) return
  const value = JSON.parse(readFileSync(journal, 'utf8'))
  if (value.version !== 0 || !Array.isArray(value.removed) || value.removed.some((id: unknown) => typeof id !== 'string')) throw new Error('Invalid project write journal.')
  parseProjectStore(value.next)
  const store = value.next as ReturnType<typeof serializeProjectStore>
  value.removed.forEach(validateProjectDirectoryId)
  applyDirectoryWrite(path, store, value.removed)
  rmSync(journal)
}

export function writeDirectoryStore(path: string, store: StoredProjects, removed: string[] = []): void {
  writeProjectStoreDocument(path, serializeProjectStore(store), removed)
}

export function writeProjectStoreDocument(path: string, next: ReturnType<typeof serializeProjectStore>, removed: string[] = []): void {
  recoverDirectoryWrite(path)
  parseProjectStore(next)
  writeAtomicSync(directoryJournal(path), { version: 0, next, removed })
  recoverDirectoryWrite(path)
}

export function serializeProjectStore(store: StoredProjects): { version: 0; projects: Record<string, unknown>[] } {
  return {
    version: store.version,
    projects: store.projects.map((project) => {
      const { icon, iconColor, iconData, iconSvgTransform, iconImageEdit, iconEmoji, expert, modelConfigId, modelParameterPresetId, sortOrder, threadOrder, ...metadata } = project
      const stored = { ...metadata } as Record<string, unknown>
      delete stored.capabilities
      delete stored.compressionPrompt
      delete stored.accessMode
      delete stored.codingMode
      delete stored.skillDirectories
      delete stored.toolDirectories
      return {
        ...stored,
        ...(expert === undefined ? {} : { expert: expertSelection(expert) }),
        skill_sources: serializeResourceSources((project.skillDirectories ?? []).map(sourceFromDirectory)),
        tool_sources: serializeResourceSources((project.toolDirectories ?? []).map(sourceFromDirectory)),
        icon_choice: iconChoiceToRaw(iconChoiceFromFields({ icon, iconColor, iconData, iconSvgTransform, iconImageEdit, iconEmoji })),
        ...(sortOrder !== undefined ? { sort_order: sortOrder } : {}),
        ...(threadOrder !== undefined ? { thread_order: threadOrder } : {}),
        ...(project.accessMode && project.accessMode !== 'smart_approval'
          ? { access_mode: project.accessMode } : {}),
        capabilities: serializeCapabilities(project.capabilities), coding_mode: project.codingMode, ...(project.compressionPrompt ? { compression_prompt: project.compressionPrompt } : {}),
        ...(modelConfigId ? { model_config_id: modelConfigId } : {}),
        ...(modelConfigId && modelParameterPresetId !== undefined
          ? { model_parameter_preset_id: modelParameterPresetId }
          : {})
      }
    })
  }
}

async function readStore(): Promise<StoredProjects> {
  const path = getProjectStoreFile()
  recoverDirectoryWrite(path)
  try {
    return applyDefaultWorkspaceName(await readProjectStoreFile(path))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      let pending = projectInitializations.get(path)
      if (!pending) {
        pending = initializeMissingStore(path)
        projectInitializations.set(path, pending)
        void pending.finally(() => { projectInitializations.delete(path) }).catch(() => undefined)
      }
      await pending
      return applyDefaultWorkspaceName(await readProjectStoreFile(path))
    }
    throw error
  }
}

async function initializeMissingStore(path: string): Promise<void> {
  try {
    await readProjectStoreFile(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      const timestamp = now()
      const store: StoredProjects = {
        version: 0,
        projects: [{
          id: DEFAULT_WORKSPACE_PROJECT_ID,
          name: initialDefaultWorkspaceName(),
          icon: DEFAULT_WORKSPACE_ICON,
          pinned: false,
          collapsed: false,
          sourceFolders: [],
          skillDirectories: [],
          toolDirectories: [],
          ...defaultProjectSettings,
          capabilities: structuredClone(defaultCapabilities),
          createdAt: timestamp,
          updatedAt: timestamp
        }]
      }
      writeDirectoryStore(path, store)
      return
    }
    throw error
  }
}

async function writeJsonFileAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tempPath = `${path}.${randomUUID()}.tmp`
  await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(tempPath, path)
}

async function writeStore(store: StoredProjects): Promise<void> {
  const image = projectReadImages.get(store)
  if (image) {
    for (const [path, content] of image) {
      if ((existsSync(path) ? readFileSync(path, 'utf8') : undefined) !== content) throw new ProjectOperationFailure({ code: 'save_conflict' })
    }
    const root = dirname(getProjectStoreFile())
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory() && isProjectStorageEntry(root, entry, false) && !image.has(join(root, entry.name, 'project.json'))) {
        throw new ProjectOperationFailure({ code: 'save_conflict' })
      }
    }
  }
  writeDirectoryStore(getProjectStoreFile(), store)
}

function editableProjectDefinition(project: Project) {
  const directories = (items: Project['skillDirectories']) => (items ?? []).map(({ id, name, path }) => ({ id, name, path }))
  return [project.id, project.name, project.icon, project.iconData, project.iconSvgTransform, project.iconImageEdit, project.iconEmoji, project.iconColor,
    project.modelConfigId, project.modelParameterPresetId, project.sourceFolders, project.accessMode, project.codingMode,
    project.compressionPrompt, project.prompt, project.capabilities, project.expert,
    directories(project.skillDirectories), directories(project.toolDirectories)]
}

function sortProjects(projects: Project[]): Project[] {
  return [...projects].sort(compareProjects)
}

function placeAtGroupStart(project: Project, projects: Project[]): void {
  const group = sortProjects(projects.filter((item) => item.id !== project.id
    && item.id !== DEFAULT_WORKSPACE_PROJECT_ID && projectSidebarGroup(item) === projectSidebarGroup(project)))
  delete project.sortOrder
  const positions = group.flatMap((item) => item.sortOrder === undefined ? [] : [item.sortOrder])
  if (positions.length && positions.length < group.length) {
    // Merged pin groups may contain both automatic and manually ordered items.
    group.forEach((item, index) => { item.sortOrder = index })
    project.sortOrder = -1
  } else if (positions.length) {
    project.sortOrder = Math.min(...positions) - 1
    if (!Number.isSafeInteger(project.sortOrder)) throw new Error('Project sort order exceeds the supported range.')
  }
}

export async function reorderSidebar(
  request: SidebarReorderRequest,
  getThreads: () => AgentThread[]
): Promise<Project[]> {
  return serializeProjectMutation(async () => {
    if (!request || !['project', 'thread'].includes(request.kind)
      || typeof request.groupId !== 'string' || !request.groupId
      || typeof request.pinned !== 'boolean' || typeof request.id !== 'string' || !request.id
      || (request.beforeId !== null && (typeof request.beforeId !== 'string' || !request.beforeId))) {
      throw new Error('Sidebar reorder request is invalid.')
    }
    const store = await readStore()
    if (request.kind === 'project') {
      const group = sortProjects(store.projects.filter((project) => project.id !== DEFAULT_WORKSPACE_PROJECT_ID
        && projectSidebarGroup(project) === request.groupId && project.pinned === request.pinned))
      reorderSidebarItems(group, request).forEach((project, index) => { project.sortOrder = index })
    } else {
      const project = store.projects.find((item) => item.id === request.groupId)
      if (!project) throw new Error('Sidebar project no longer exists.')
      const threads = orderProjectThreads(getThreads().filter((thread) => thread.projectId === project.id), project.threadOrder)
      const group = reorderSidebarItems(threads.filter((thread) => thread.pinned === request.pinned), request)
      const others = threads.filter((thread) => thread.pinned !== request.pinned)
      project.threadOrder = [...group, ...others].map((thread) => thread.id)
    }
    await writeStore(store)
    return sortProjects(store.projects)
  })
}

export async function validateProjectSourceFolders(sourceFolders: string[]): Promise<string[]> {
  if (!Array.isArray(sourceFolders)) throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Source folders must be a list.')
  const folders = Array.from(new Set(
    sourceFolders
      .filter((folder): folder is string => typeof folder === 'string')
      .map((folder) => folder.trim())
      .filter(Boolean)
      .map((folder) => resolve(folder))
  ))
  for (const folder of folders) {
    const info = await stat(folder)
    if (!info.isDirectory()) throw new ProjectOperationFailure({ code: 'not_directory', path: folder }, `Source folder is not a directory: ${folder}`)
  }
  return folders
}

function validateProjectName(name: unknown): string {
  if (typeof name !== 'string') throw new ProjectOperationFailure({ code: 'name_required' }, 'Project name is required.')
  const normalized = name.replace(/\s+/g, ' ').trim()
  if (normalized.length > 80) throw new ProjectOperationFailure({ code: 'name_too_long' }, 'Project name must be 80 characters or fewer.')
  return normalized
}

function validateProjectPrompt(prompt: unknown): string {
  if (typeof prompt !== 'string') throw new ProjectOperationFailure({ code: 'prompt_invalid' }, 'Project prompt is required.')
  const normalized = prompt.trim()
  if (normalized.length > 50_000) throw new ProjectOperationFailure({ code: 'prompt_too_long' }, 'Project prompt must be 50,000 characters or fewer.')
  return normalized
}

function validateProjectModelSelection(request: {
  modelConfigId?: unknown
  modelParameterPresetId?: unknown
}): ProjectModelSelection {
  const { modelConfigId, modelParameterPresetId } = request
  if (modelConfigId !== undefined && (typeof modelConfigId !== 'string' || !modelConfigId.trim())) {
    throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Project model configuration ID is invalid.')
  }
  if (modelParameterPresetId !== undefined && modelParameterPresetId !== null
    && (typeof modelParameterPresetId !== 'string' || !modelParameterPresetId.trim())) {
    throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Project model parameter preset ID is invalid.')
  }
  if (modelParameterPresetId !== undefined && !modelConfigId) {
    throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Project model parameter preset requires a model.')
  }
  return {
    ...(modelConfigId ? { modelConfigId } : {}),
    ...(modelParameterPresetId !== undefined ? { modelParameterPresetId } : {})
  }
}

function validateProjectAppearance(request: ProjectCreateRequest): Pick<Project, 'icon' | 'iconColor' | 'iconData' | 'iconSvgTransform' | 'iconImageEdit' | 'iconEmoji'> {
  const appearance: Pick<Project, 'icon' | 'iconColor' | 'iconData' | 'iconSvgTransform' | 'iconImageEdit' | 'iconEmoji'> = {}
  try {
    const emoji = normalizeIconEmoji(request.iconEmoji)
    if (emoji) appearance.iconEmoji = emoji
  } catch {
    throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Project icon emoji is invalid.')
  }
  if (request.iconData !== undefined || request.iconSvgTransform !== undefined) {
    try {
      const data = normalizeIconData(request.iconData)
      const svgTransform = requireIconSvgTransform(request.iconSvgTransform, data)
      if (data) {
        appearance.iconData = data
        appearance.iconSvgTransform = svgTransform
        appearance.iconImageEdit = requireIconImageEdit(request.iconImageEdit)
      }
    } catch {
      throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Project icon image is invalid.')
    }
  }
  if (request.icon !== undefined) {
    if (typeof request.icon !== 'string' || !projectIconNames.has(request.icon)) {
      throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Project icon is invalid.')
    }
    appearance.icon = request.icon
  }
  if (request.iconColor !== undefined) {
    if (typeof request.iconColor !== 'string' || !projectIconColors.has(request.iconColor)) {
      throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Project icon color is invalid.')
    }
    appearance.iconColor = request.iconColor
  }
  return projectAppearance(iconChoiceFromFields(appearance))
}

function validateProjectAccessMode(value: unknown): AgentAccessMode {
  if (value === undefined) return 'smart_approval'
  if (value === 'strict_approval' || value === 'smart_approval' || value === 'full_access') return value
  throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Invalid project tool access mode.')
}

function projectCapabilities(request: ProjectCreateRequest) {
  if (typeof request.codingMode !== 'boolean') throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Invalid project coding mode.')
  let capabilities
  let expert
  try {
    capabilities = normalizeCapabilityChoices(validateCapabilities(request.capabilities))
    expert = expertSelection(request.expert)
  } catch {
    throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Invalid capability settings.')
  }
  return { expert, skillDirectories: parseResourceDirectories(request.skillDirectories), toolDirectories: parseResourceDirectories(request.toolDirectories), accessMode: validateProjectAccessMode(request.accessMode), compressionPrompt: normalizeCompressionPrompt(request.compressionPrompt), capabilities, codingMode: request.codingMode, prompt: validateProjectPrompt(request.prompt) }
}

async function resolveProjectName(name: unknown, projects: Project[], excludedProjectId?: string, sourceFolder?: string): Promise<string> {
  const normalized = validateProjectName(name) || validateProjectName(getProjectFolderName(sourceFolder, process.platform === 'win32'))
  if (normalized) return normalized
  const t = await getConfiguredTranslator((await getAppSettings()).language)
  return getAvailableProjectName(projects, t('project.untitled_name_prefix'), excludedProjectId)
}

export async function listProjects(): Promise<Project[]> {
  await projectMutationTail
  return sortProjects((await readStore()).projects)
}

export async function getProject(projectId: string): Promise<Project> {
  if (typeof projectId !== 'string' || !projectId.trim()) throw new Error('Project id is required.')
  await projectMutationTail
  const project = (await readStore()).projects.find((item) => item.id === projectId)
  if (!project) throw new Error(`Project ${projectId} was not found.`)
  return project
}

/** Discovery commits only saved sources; dialogs retain new source registrations in their draft. */
export function registerProjectResourceSnapshot(projectId: string, kind: 'skill' | 'tool') {
  return serializeProjectMutation(async () => {
    const store = await readStore(), project = store.projects.find(item => item.id === projectId)
    if (!project) throw new Error('Project was not found.')
    const field = kind === 'skill' ? 'skillDirectories' : 'toolDirectories'
    const directories = await discoverResourceDirectories(project[field] ?? [], kind)
    if (!isDeepStrictEqual(project[field] ?? [], directories)) { project[field] = directories; await writeStore(store) }
    return { directories, capabilities: project.capabilities }
  })
}

export async function registerProjectResources(projectId: string, kind: 'skill' | 'tool') {
  return (await registerProjectResourceSnapshot(projectId, kind)).directories
}

export async function prepareProjectPreview(request: ProjectCreateRequest, projectId?: string): Promise<Project> {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Project request is invalid.')
  }
  const sourceFolders = await validateProjectSourceFolders(request.sourceFolders)
  const timestamp = now()
  const common = {
    id: projectId ?? 'project-preview',
    name: projectId === DEFAULT_WORKSPACE_PROJECT_ID ? initialDefaultWorkspaceName()
      : await resolveProjectName(request.name, (await readStore()).projects, projectId, projectId ? undefined : sourceFolders[0]),
    ...validateProjectModelSelection(request),
    pinned: false,
    collapsed: false,
    createdAt: timestamp,
    updatedAt: timestamp
  }
  return { ...common, sourceFolders, ...projectCapabilities(request) }
}

export async function createProject(request: ProjectCreateRequest): Promise<Project> {
  return serializeProjectMutation(async () => {
    if (!request || typeof request.name !== 'string') {
      throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Project request is invalid.')
    }
    const store = await readStore()
    const sourceFolders = await validateProjectSourceFolders(request.sourceFolders)
    const name = await resolveProjectName(request.name, store.projects, undefined, sourceFolders[0])
    if (hasDuplicateProjectName(store.projects, name)) {
      throw new ProjectOperationFailure({ code: 'duplicate_name', name }, `A project named "${name}" already exists.`)
    }
    const timestamp = now()
    const appearance = validateProjectAppearance(request)
    const common = {
      id: randomUUID(),
      name,
      ...appearance,
      ...validateProjectModelSelection(request),
      pinned: false,
      collapsed: false,
      createdAt: timestamp,
      updatedAt: timestamp
    }
    const project: Project = { ...common, sourceFolders, ...projectCapabilities(request) }
    project.skillDirectories = await discoverResourceDirectories(project.skillDirectories ?? [], 'skill')
    project.toolDirectories = await discoverResourceDirectories(project.toolDirectories ?? [], 'tool')
    placeAtGroupStart(project, store.projects)
    store.projects = sortProjects([project, ...store.projects])
    await writeStore(store)
    return project
  })
}

export async function updateProject(projectId: string, request: ProjectUpdateRequest): Promise<Project> {
  return serializeProjectMutation(async () => {
    if (
      typeof projectId !== 'string' || !projectId.trim() || !request
    ) {
      throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Project update request is invalid.')
    }
    const store = await readStore()
    const current = store.projects.find((project) => project.id === projectId)
    if (!current) throw new ProjectOperationFailure({ code: 'not_found' }, 'Project was not found.')
    if (request.expected && !isDeepStrictEqual(editableProjectDefinition(request.expected), editableProjectDefinition(current))) {
      throw new ProjectOperationFailure({ code: 'save_conflict' })
    }
    const name = await resolveProjectName(request.name, store.projects, projectId)
    if (projectId === DEFAULT_WORKSPACE_PROJECT_ID && name !== current.name) {
      throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'The default project name cannot be changed.')
    }
    if (name !== current.name && hasDuplicateProjectName(store.projects, name, projectId)) {
      throw new ProjectOperationFailure({ code: 'duplicate_name', name }, `A project named "${name}" already exists.`)
    }
    const appearance = validateProjectAppearance(request)
    const currentMetadata = { ...current }
    if (projectId === DEFAULT_WORKSPACE_PROJECT_ID && !iconChoiceFromFields(appearance)) appearance.icon = DEFAULT_WORKSPACE_ICON
    delete currentMetadata.icon
    delete currentMetadata.iconData
    delete currentMetadata.iconSvgTransform
    delete currentMetadata.iconImageEdit
    delete currentMetadata.iconEmoji
    delete currentMetadata.iconColor
    delete currentMetadata.modelConfigId
    delete currentMetadata.modelParameterPresetId
    const modelSelection = validateProjectModelSelection(request)
    const updatedAt = now()
    const project: Project = {
      ...currentMetadata,
      ...appearance,
      ...modelSelection,
      name,
      sourceFolders: await validateProjectSourceFolders(request.sourceFolders),
      ...projectCapabilities(request),
      updatedAt
    }
    const skills = mergeResourceRegistrations(current.skillDirectories ?? [], project.skillDirectories ?? [], id => `project:${id}`)
    const tools = mergeResourceRegistrations(current.toolDirectories ?? [], project.toolDirectories ?? [], id => `project:${id}`)
    project.skillDirectories = skills.directories
    project.toolDirectories = tools.directories
    project.capabilities.skills.entries = project.capabilities.skills.entries.map(entry => ({ ...entry, id: skills.reference(entry.id) }))
    project.capabilities.customTools.entries = project.capabilities.customTools.entries.map(tools.reference)
    project.skillDirectories = await discoverResourceDirectories(project.skillDirectories ?? [], 'skill')
    project.toolDirectories = await discoverResourceDirectories(project.toolDirectories ?? [], 'tool')
    store.projects = sortProjects(store.projects.map((item) => item.id === projectId ? project : item))
    await writeStore(store)
    return project
  })
}

export async function updateProjectState(projectId: string, update: ProjectStateUpdate): Promise<Project> {
  return serializeProjectMutation(async () => {
    if (!update || typeof update !== 'object' || Array.isArray(update)) {
      throw new Error('Project state update is invalid.')
    }
    const hasPinned = Object.prototype.hasOwnProperty.call(update, 'pinned')
    const hasCollapsed = Object.prototype.hasOwnProperty.call(update, 'collapsed')
    if (
      typeof projectId !== 'string' || !projectId.trim()
      || (!hasPinned && !hasCollapsed)
      || (hasPinned && typeof update.pinned !== 'boolean')
      || (hasCollapsed && typeof update.collapsed !== 'boolean')
    ) {
      throw new Error('Project state update is invalid.')
    }
    if (projectId === DEFAULT_WORKSPACE_PROJECT_ID && hasPinned) {
      throw new Error('The default workspace project has a fixed position and cannot be pinned.')
    }
    const store = await readStore()
    const current = store.projects.find((project) => project.id === projectId)
    if (!current) throw new ProjectOperationFailure({ code: 'not_found' }, 'Project was not found.')
    const project: Project = {
      ...current,
      pinned: update.pinned ?? current.pinned,
      collapsed: update.collapsed ?? current.collapsed
    }
    if (project.pinned === current.pinned && project.collapsed === current.collapsed) return current
    if (project.pinned !== current.pinned) placeAtGroupStart(project, store.projects)
    store.projects = sortProjects(store.projects.map((item) => item.id === projectId ? project : item))
    await writeStore(store)
    return project
  })
}

function projectDeletionJournalPath(): string {
  return join(dirname(dirname(getProjectStoreFile())), 'project-deletion.json')
}

function projectDeletionStagePath(): string {
  return join(dirname(dirname(getProjectStoreFile())), 'project-deletion.stage.json')
}

export async function recoverProjectDeletion(
  threadExists: (threadId: string) => boolean,
  completeDatabaseCommit: (projectId: string) => void
): Promise<boolean> {
  return serializeProjectMutation(async () => {
    const storePath = getProjectStoreFile()
    const journalPath = projectDeletionJournalPath(), stagePath = projectDeletionStagePath()
    let journal: ProjectDeletionJournal
    try {
      journal = JSON.parse(await readFile(journalPath, 'utf8')) as ProjectDeletionJournal
    } catch (reason) {
      if ((reason as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw reason
    }
    if (
      journal.version !== 0
      || typeof journal.projectId !== 'string' || !journal.projectId.trim() || journal.projectId === DEFAULT_WORKSPACE_PROJECT_ID
      || !Array.isArray(journal.threadIds)
      || journal.threadIds.some((id) => typeof id !== 'string' || !id.trim())
      || new Set(journal.threadIds).size !== journal.threadIds.length
    ) throw new Error('Project deletion journal has an invalid format.')
    // Validate both outcomes before any database cleanup.
    const previous = parseProjectStore(journal.previous), next = parseProjectStore(journal.next)
    if (!previous.projects.some(project => project.id === journal.projectId)
      || !isDeepStrictEqual(serializeProjectStore(next), serializeProjectStore({ ...previous,
        projects: previous.projects.filter(project => project.id !== journal.projectId) }))) throw new Error('Project deletion journal changes unrelated project settings.')
    const current = await readStore()
    const databaseCommitted = journal.threadIds.length > 0
      ? journal.threadIds.every((threadId) => !threadExists(threadId))
      : !current.projects.some((project) => project.id === journal.projectId)
    if (databaseCommitted) completeDatabaseCommit(journal.projectId)
    writeDirectoryStore(storePath, databaseCommitted ? next : previous, databaseCommitted ? [journal.projectId] : [])
    await Promise.all([
      rm(journalPath, { force: true }),
      rm(stagePath, { force: true })
    ])
    return true
  })
}

export async function deleteProjectWithThreads<T>(
  projectId: string,
  threadIds: string[],
  commitDatabase: (commitProjectStore: () => void) => T
): Promise<T> {
  return serializeProjectMutation(async () => {
    if (typeof projectId !== 'string' || !projectId.trim()) throw new Error('Project id is required.')
    if (projectId === DEFAULT_WORKSPACE_PROJECT_ID) {
      throw new Error('The default workspace project cannot be deleted.')
    }
    const store = await readStore()
    if (!store.projects.some((project) => project.id === projectId)) {
      throw new ProjectOperationFailure({ code: 'not_found' }, 'Project was not found.')
    }

    const next: StoredProjects = {
      version: 0,
      projects: store.projects.filter((project) => project.id !== projectId)
    }
    const journal: ProjectDeletionJournal = {
      version: 0,
      projectId,
      threadIds: [...threadIds],
      previous: serializeProjectStore(store),
      next: serializeProjectStore(next)
    }
    const storePath = getProjectStoreFile()
    await mkdir(dirname(projectDeletionStagePath()), { recursive: true })
    await writeFile(projectDeletionStagePath(), `${JSON.stringify(journal.next, null, 2)}\n`, 'utf8')
    await writeJsonFileAtomic(projectDeletionJournalPath(), journal)
    let storeCommitted = false
    let result: T
    try {
      result = commitDatabase(() => {
        writeDirectoryStore(storePath, next, [projectId])
        rmSync(projectDeletionStagePath(), { force: true })
        storeCommitted = true
      })
    } catch (reason) {
      // A partially published directory write retains both journals for recovery.
      if (existsSync(directoryJournal(storePath))) throw reason
      if (storeCommitted) {
        const committed = await readStore()
        if (!isDeepStrictEqual(serializeProjectStore(committed), journal.next)) throw new ProjectOperationFailure({ code: 'save_conflict' })
        committed.projects = store.projects
        await writeStore(committed)
      }
      await Promise.all([
        rm(projectDeletionJournalPath(), { force: true }),
        rm(projectDeletionStagePath(), { force: true })
      ])
      throw reason
    }
    await rm(projectDeletionJournalPath(), { force: true }).catch(() => undefined)
    return result
  })
}
