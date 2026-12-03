import Database from 'better-sqlite3'
import { validateRestoredTools } from './toolsStore'
import { access, lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { validateNativeConversationSchema } from './agent/nativeDatabaseSchema'
import { validateCatalogSchema } from './agent/catalogSchema'
import { avatarTransformPath, readAvatarTransform } from './avatarAssets'
import { normalizeAppConfigSnapshot } from './config/appConfig'
import {
  configDirName, getAgentCatalogFile, getAgentConversationDatabaseFile,
  getAgentConversationsDir, getProjectsDir, getInputHistoryFile, getProjectStoreFile, skillsConfigFileName
} from './config/dataDir'
import { readRawConfigFromDirectory } from './config/rawAppConfig'
import { readInputHistoryStoreFile } from './inputHistoryStore'
import { readProjectStoreFile } from './projectStore'
import { validateRestoredSkillsDirectory, validateSkillsConfigFile } from './skillsStore'
import { DEFAULT_WORKSPACE_PROJECT_ID } from '@shared/types'
import { isConversationStorageEntry, isProjectDirectoryId } from './projectStorageEntries'

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (reason) {
    if ((reason as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw reason
  }
}

export async function validateRestoredDataDirectory(root: string): Promise<void> {
  const configRoot = join(root, configDirName)
  for (const file of ['skills.json.edit', 'tools.json.edit']) {
    if (await exists(join(configRoot, file))) throw new Error('Backup contains an unfinished resource edit. Repair the source data before creating a backup.')
  }
  normalizeAppConfigSnapshot(await readRawConfigFromDirectory(configRoot))
  await validateSkillsConfigFile(join(configRoot, skillsConfigFileName))
  const projects = getProjectStoreFile(root)
  const projectIds = new Set([DEFAULT_WORKSPACE_PROJECT_ID])
  const definitions = await readdir(getProjectsDir(root), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const hasDefinitions = (await Promise.all(definitions.filter(entry => entry.isDirectory() && isProjectDirectoryId(entry.name))
    .map(entry => exists(join(getProjectsDir(root), entry.name, 'project.json'))))).some(Boolean)
  if (await exists(projects) || hasDefinitions) {
    const store = await readProjectStoreFile(projects)
    for (const project of store.projects) projectIds.add(project.id)
  }
  const inputHistory = getInputHistoryFile(root)
  if (await exists(inputHistory)) await readInputHistoryStoreFile(inputHistory)
  if (await exists(avatarTransformPath(root))) await readAvatarTransform(root)
  await validateRestoredSkillsDirectory(join(root, 'skills'), true)
  await validateRestoredTools(root)
  const memory = join(root, 'db', 'memory.sqlite')
  if (await exists(memory)) {
    if (!(await lstat(memory)).isFile()) throw new Error('Memory database is not a regular file.')
    const database = new Database(memory, { readonly: true, fileMustExist: true })
    try {
      const version = database.pragma('user_version', { simple: true })
      if (version !== 1 && !(version === 0 && !database.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").get())) {
        throw new Error('Unsupported preference memory database version.')
      }
    } finally { database.close() }
  }
  const catalog = getAgentCatalogFile(root)
  const locations = new Map<string, string>()
  if (await exists(catalog)) {
    if (!(await lstat(catalog)).isFile()) throw new Error('Agent catalog is not a regular file.')
    const database = new Database(catalog, { readonly: true, fileMustExist: true })
    try {
      validateCatalogSchema(database, false)
      for (const row of database.prepare('SELECT id, project_id FROM agent_conversations').all() as Array<{ id: string; project_id: string }>) locations.set(row.id, row.project_id)
    } finally { database.close() }
  }
  if (await exists(getProjectsDir(root))) for (const projectId of projectIds) {
    const conversationsDir = getAgentConversationsDir(root, projectId)
    if (!await exists(conversationsDir)) continue
    if (!(await lstat(conversationsDir)).isDirectory()) throw new Error('Conversation storage is not a directory.')
    for (const entry of await readdir(conversationsDir, { withFileTypes: true })) {
      if (!isConversationStorageEntry(conversationsDir, entry, locations.has(entry.name))) continue
      if (!entry.isDirectory() || locations.get(entry.name) !== projectId) throw new Error(`Unexpected conversation storage entry: ${entry.name}`)
    }
  }
  // Restore checks supported database formats, not the contents or external
  // resources of individual saved records. Runtime reads handle availability.
  for (const [id, projectId] of locations) {
    const file = getAgentConversationDatabaseFile(id, root, projectId)
    if (!(await lstat(file)).isFile()) throw new Error(`Conversation database is not a regular file: ${id}`)
    const database = new Database(file, { readonly: true, fileMustExist: true })
    try { validateNativeConversationSchema(database) } finally { database.close() }
  }
}
