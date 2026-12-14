import Database from 'better-sqlite3'
import { validateToolsConfigFile } from './toolsStore'
import { access, lstat, readdir } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import type { ZipEntryKind } from './zipArchive'
import { validateNativeConversationSchema } from './agent/nativeDatabaseSchema'
import { validateCatalogSchema } from './agent/catalogSchema'
import { normalizeAppConfigSnapshot } from './config/appConfig'
import {
  configDirName, configFileNames, customToolsConfigFileName, getAgentCatalogFile, getAgentConversationDatabaseFile,
  getAgentConversationsDir, getProjectDir, getProjectsDir, getInputHistoryFile, getProjectStoreFile, skillsConfigFileName
} from './config/dataDir'
import { readConfigDocuments } from './config/rawAppConfig'
import { readExpertPackages, readExpertSettings } from './expertPackages'
import { readSubagentPackages, readSubagentSettings } from './subagentPackages'
import { readInputHistoryStoreFile } from './inputHistoryStore'
import { readProjectStoreFile } from './projectStore'
import { validateRestoredSkillsDirectory, validateSkillsConfigFile } from './skillsStore'
import { DEFAULT_WORKSPACE_PROJECT_ID } from '@shared/types'
import { isConversationStorageEntry, isProjectDirectoryId, sqliteSidecars } from './projectStorageEntries'

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (reason) {
    if ((reason as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw reason
  }
}

export class BackupMetadataError extends Error {
  constructor(readonly relativePath: string, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
  }
}

export function requireBackupFiles(names: ReadonlySet<string>): void {
  for (const file of configFileNames) {
    if (file === 'experts.json' || file === 'plugins.json') continue
    const path = `${configDirName}/${file}`
    if (!names.has(path)) throw new BackupMetadataError(path, new Error(`Backup archive is missing ${path}.`))
  }
}

async function checkDocument<T>(path: string, read: () => Promise<T> | T): Promise<T> {
  try { return await read() }
  catch (error) { throw new BackupMetadataError(path, error) }
}

function catalogLocations(catalog: string | undefined, restoring: boolean): Map<string, string> {
  const locations = new Map<string, string>()
  if (!catalog) return locations
  const database = new Database(catalog, { readonly: true, fileMustExist: true })
  try {
    if (restoring) validateCatalogSchema(database, false)
    for (const row of database.prepare('SELECT id, project_id FROM agent_conversations').iterate() as Iterable<{ id: string; project_id: string }>) {
      locations.set(row.id, row.project_id)
    }
  } finally { database.close() }
  return locations
}

interface BackupPreview {
  omitted: ReadonlySet<string>
  entries: ReadonlyMap<string, ZipEntryKind>
}

async function validateBackupMetadata(root: string, preview?: BackupPreview) {
  // A missing entry may be initialized. An existing entry discarded during
  // collection (e.g. a link outside the backup) must not look uninitialized.
  function checkedPath(path: string): string {
    if (preview?.omitted.size) {
      const name = relative(root, path).split(sep).join('/')
      if (preview.omitted.has(name.toLowerCase())) throw new BackupMetadataError(name, new Error(`Cannot include ${name} in the backup.`))
    }
    return path
  }

  async function storageEntry(path: string, kind: 'directory' | 'file', reason: string, required = false) {
    const name = relative(root, checkedPath(path)).split(sep).join('/')
    if (preview) {
      const entry = preview.entries.get(process.platform === 'win32' ? name.toLowerCase() : name)
      if (!entry && !required) return undefined
      if (entry !== kind) throw new BackupMetadataError(name, new Error(reason))
    } else {
      const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (required || error.code !== 'ENOENT') throw error
      })
      if (!info) return undefined
      if (kind === 'directory' ? !info.isDirectory() : !info.isFile()) throw new BackupMetadataError(name, new Error(reason))
    }
    return path
  }

  async function databaseFile(path: string, reason: string, required = false) {
    const file = await storageEntry(path, 'file', reason, required)
    for (const suffix of sqliteSidecars) {
      const sidecar = await storageEntry(path + suffix, 'file', 'Database recovery files must be regular files.')
      if (sidecar && !file) throw new BackupMetadataError(relative(root, path).split(sep).join('/'), new Error(reason))
    }
    return file
  }

  const configRoot = join(root, configDirName)
  for (const file of configFileNames) checkedPath(join(configRoot, file))
  for (const file of ['skills.json.edit', 'tools.json.edit']) {
    if (await exists(join(configRoot, file))) throw new Error('Backup contains an unfinished resource edit. Repair the source data before creating a backup.')
  }
  const raw = await readConfigDocuments(configRoot)
  if (!preview) {
    raw.experts = await readExpertPackages(root)
    raw.subagents = await readSubagentPackages(root)
  } else {
    // The export preview has the registration files only. Do not discover or
    // update packages in the user's external directories while making a backup.
    await checkDocument('config/experts.json', () => readExpertSettings(root))
    await checkDocument('config/subagents.json', () => readSubagentSettings(root))
  }
  await checkDocument(configDirName, () => normalizeAppConfigSnapshot(raw))
  await checkDocument(`${configDirName}/${skillsConfigFileName}`, () => validateSkillsConfigFile(join(configRoot, skillsConfigFileName)))
  await storageEntry(join(root, 'db'), 'directory', 'Execution storage must be in a real database directory.')
  await storageEntry(getProjectsDir(root), 'directory', 'Project storage must be a real directory.')
  const projects = checkedPath(getProjectStoreFile(root))
  const projectIds = new Set([DEFAULT_WORKSPACE_PROJECT_ID])
  const definitions = await readdir(getProjectsDir(root), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const hasDefinitions = (await Promise.all(definitions.filter(entry => entry.isDirectory() && isProjectDirectoryId(entry.name))
    .map(entry => exists(checkedPath(join(getProjectsDir(root), entry.name, 'project.json')))))).some(Boolean)
  if (await exists(projects) || hasDefinitions) {
    const store = await checkDocument('db/projects', () => readProjectStoreFile(projects, preview?.omitted.size ? checkedPath : undefined))
    for (const project of store.projects) projectIds.add(project.id)
  }
  const inputHistory = checkedPath(getInputHistoryFile(root))
  if (await exists(inputHistory)) await checkDocument('db/input_history.json', () => readInputHistoryStoreFile(inputHistory))
  await validateRestoredSkillsDirectory(checkedPath(join(root, 'skills')))
  await checkDocument(`${configDirName}/${customToolsConfigFileName}`, () => validateToolsConfigFile(join(configRoot, customToolsConfigFileName)))
  // Broken individual tool packages remain visible as unavailable after restore.
  await storageEntry(join(root, 'tools'), 'directory', 'Restored tools must be a directory.')
  const memory = await databaseFile(join(root, 'db', 'memory.sqlite'), 'Memory database is not a regular file.')
  const catalog = await databaseFile(getAgentCatalogFile(root), 'Agent catalog is not a regular file.')
  const locations = await checkDocument('db/catalog.sqlite', () => catalogLocations(catalog, !preview))
  for (const projectId of locations.values()) projectIds.add(projectId)
  const conversationDirectories = new Map<string, string>()
  for (const projectId of projectIds) {
    await storageEntry(getProjectDir(projectId, root), 'directory', 'Project storage must be a real directory.')
    const directory = await storageEntry(getAgentConversationsDir(root, projectId), 'directory', 'Conversation storage is not a directory.')
    if (directory) conversationDirectories.set(projectId, directory)
  }
  for (const [id, projectId] of locations) {
    const file = getAgentConversationDatabaseFile(id, root, projectId)
    await storageEntry(dirname(file), 'directory', `Conversation storage is not a directory: ${id}`, true)
    await databaseFile(file, `Conversation database is not a regular file: ${id}`, true)
  }
  return { memory, locations, conversationDirectories }
}

export async function validateBackupPreview(root: string, names: ReadonlySet<string>, omitted: ReadonlySet<string>, entries: ReadonlyMap<string, ZipEntryKind>): Promise<void> {
  requireBackupFiles(names)
  await validateBackupMetadata(root, { omitted: new Set(Array.from(omitted, path => path.normalize('NFC').toLowerCase())), entries })
}

export async function validateRestoredDataDirectory(root: string): Promise<void> {
  const { memory, locations, conversationDirectories } = await validateBackupMetadata(root)
  if (memory) {
    const database = new Database(memory, { readonly: true, fileMustExist: true })
    try {
      const version = database.pragma('user_version', { simple: true })
      if (version !== 1 && !(version === 0 && !database.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").get())) {
        throw new Error('Unsupported preference memory database version.')
      }
    } finally { database.close() }
  }
  for (const [projectId, conversationsDir] of conversationDirectories) {
    for (const entry of await readdir(conversationsDir, { withFileTypes: true })) {
      if (!isConversationStorageEntry(conversationsDir, entry, locations.has(entry.name))) continue
      if (!entry.isDirectory() || locations.get(entry.name) !== projectId) throw new Error(`Unexpected conversation storage entry: ${entry.name}`)
    }
  }
  // Restore checks supported database formats, not the contents or external
  // resources of individual saved records. Runtime reads handle availability.
  for (const [id, projectId] of locations) {
    const file = getAgentConversationDatabaseFile(id, root, projectId)
    const database = new Database(file, { readonly: true, fileMustExist: true })
    try { validateNativeConversationSchema(database) } finally { database.close() }
  }
}
