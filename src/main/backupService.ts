import { executionResetEntries, projectResetEntries, rename, writeRestoreJournal, rollbackRestore, swapRestoredData, recoverInterruptedDataRestoreExcept, enqueueDataReplacement, type RestoreJournal } from './dataReplacement'
export { replaceProjectData } from './dataReplacement'
import { constants, createReadStream, createWriteStream, type ReadStream } from 'node:fs'
import type { Readable } from 'node:stream'
import { finished, pipeline } from 'node:stream/promises'
import { extractZipArchive, inspectZipForExport, type ZipEntryKind } from './zipArchive'
import { app } from 'electron'
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat } from 'node:fs/promises'
import { assertStorageDirectory, isProjectDirectoryId, isProjectStorageEntry } from './projectStorageEntries'
import { guardCleanupChild, guardCleanupDirectory } from './cleanupDirectoryGuard'
import { hostname } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { ZipFile } from 'yazl'
import type { CompletedDataBackup, DataRestoreResult } from '@shared/types'
import { configDirName, configFileNames, getDataDir, getTempDir, getProgramName, getProjectStoreFile, getProjectsDir, getProjectDir } from './config/dataDir'
import { readSettingsDocument } from './config/rawAppConfig'
import { normalizeAppProfile } from './config/profileConfig'
import {
  backupArchiveLimits, backupManifest, backupManifestFileName, extractBackupArchive,
  shouldSkipBackupRelativePath
} from './backupArchive'
import { BackupMetadataError, requireBackupFiles, validateBackupPreview, validateRestoredDataDirectory } from './dataRestoreValidation'
import { runtimeLog } from './runtimeLogger'
import { withApplicationDataSnapshot } from './applicationDataSnapshot'
import { createPreservationDirectory } from './recoveryData'
import { readProjectStoreFile } from './projectStore'
import type { RecoveryResetTarget } from '@shared/recovery'
import { withInactiveApplicationData, type DataOperationLifecycle } from './dataOperationLifecycle'

const windowsReservedNames = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
const maxBackupNameBytes = 96

function pad(value: number): string {
  return value.toString().padStart(2, '0')
}

function timestamp(date = new Date()): string {
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '_',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds())
  ].join('')
}

function safeHostName(): string {
  return hostname().replace(/[^\w.-]+/g, '_') || 'host'
}

function canUseFileNameSegment(value: string): boolean {
  if (!value || value === '.' || value === '..') return false
  if (/[<>:"/\\|?*]/.test(value)) return false
  if (Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0) ?? 0
    return codePoint <= 31 || codePoint === 127
  })) return false
  if (/[. ]$/.test(value)) return false
  if (windowsReservedNames.test(value)) return false
  return Buffer.byteLength(value, 'utf8') <= maxBackupNameBytes
}

async function backupProfileName(): Promise<string> {
  const settings = await readSettingsDocument(join(getDataDir(), configDirName))
  const profile = normalizeAppProfile(settings.profile)
  const assistantName = profile.assistant.name.trim()
  return canUseFileNameSegment(assistantName) ? assistantName : getProgramName()
}

function backupFileName(name: string, date: Date): string {
  return `${safeHostName()}_Anas_${name}_Backup_${timestamp(date)}.zip`
}

export async function defaultBackupFileName(date = new Date()): Promise<string> {
  return backupFileName(await backupProfileName(), date)
}

async function preRestoreBackupFileName(date = new Date()): Promise<string> {
  // Even an unreadable profile must be preserved byte for byte.
  const name = await backupProfileName().catch(() => {
    runtimeLog('warn', 'backup', 'Cannot read the assistant name. Using the program name for the pre-restore copy.')
    return getProgramName()
  })
  return `_${backupFileName(name, date)}`
}

function ensureZipExtension(path: string): string {
  return path.toLowerCase().endsWith('.zip') ? path : `${path}.zip`
}

function isInsideDirectory(parent: string, child: string): boolean {
  const parentPath = resolve(parent)
  const childPath = resolve(child)
  return childPath === parentPath || childPath.startsWith(`${parentPath}${sep}`)
}

type BackupSourceEntry = { absPath: string; relPath: string; size: number; mode?: number; mtime?: Date; kind?: 'directory'; linkTarget?: string }

async function regularBackupFile(absPath: string, relPath: string): Promise<BackupSourceEntry> {
  const { size, mode, mtime } = await stat(absPath)
  return { absPath, relPath, size, mode, mtime }
}

async function collectFiles(root: string, excludePath: string, omitted: Set<string>, current = root): Promise<BackupSourceEntry[]> {
  const entries = await readdir(current, { withFileTypes: true })
  const files: BackupSourceEntry[] = []
  for (const entry of entries) {
    const absPath = join(current, entry.name)
    if (resolve(absPath).toLowerCase() === excludePath.toLowerCase()) continue
    const relPath = relative(root, absPath)
    if (!relPath || shouldSkipBackupRelativePath(relPath)) continue
    const normalizedRelPath = relPath.split(sep).join('/')
    if (normalizedRelPath === backupManifestFileName) continue
    if (entry.isDirectory()) {
      files.push({ absPath, relPath: normalizedRelPath, size: 0, kind: 'directory' })
      files.push(...await collectFiles(root, excludePath, omitted, absPath))
    } else if (entry.isSymbolicLink()) {
      // Store self-contained links without traversing them or copying external
      // resources. Resolve chains so restored links do not depend on aliases.
      const target = await realpath(absPath).catch(reason => {
        if (['ENOENT', 'ELOOP'].includes((reason as NodeJS.ErrnoException).code ?? '')) return undefined
        throw reason
      })
      const canonicalRoot = await realpath(root)
      if (target && isInsideDirectory(canonicalRoot, target)) {
        files.push({ absPath, relPath: normalizedRelPath, size: 0, linkTarget: relative(canonicalRoot, target).split(sep).join('/') })
      } else omitted.add(normalizedRelPath)
    } else if (entry.isFile()) {
      files.push(await regularBackupFile(absPath, normalizedRelPath))
    } else omitted.add(normalizedRelPath)
  }
  return files
}

async function writeBackupArchive(path: string, files: BackupSourceEntry[], storeUncompressed: ReadonlySet<string>): Promise<void> {
  const zip = new ZipFile()
  const stream = zip.outputStream as Readable
  zip.on('error', (error: Error) => stream.destroy(error))
  const completed = pipeline(stream, createWriteStream(path, { mode: 0o600 }))
  let reader: ReadStream | undefined
  try {
    zip.addBuffer(Buffer.from(`${JSON.stringify(backupManifest)}\n`), backupManifestFileName)
    for (const file of files) {
      if (file.kind === 'directory') zip.addEmptyDirectory(file.relPath)
      else if (file.linkTarget !== undefined) {
        const target = relative(dirname(file.relPath), file.linkTarget).split(sep).join('/') || '.'
        zip.addBuffer(Buffer.from(target), file.relPath, { mode: 0o120777 })
      } else {
        zip.addReadStreamLazy(file.relPath, {
          size: file.size, mtime: file.mtime, mode: file.mode, compress: !storeUncompressed.has(file.relPath)
        }, callback => {
          reader = createReadStream(file.absPath)
          reader.on('error', error => zip.emit('error', error))
          callback(null, reader)
        })
      }
    }
    zip.end()
    await completed
  } catch (error) {
    zip.emit('error', error)
    reader?.destroy()
    await Promise.allSettled(reader ? [finished(reader), completed] : [completed])
    throw error
  }
}

/** A caller without a lifecycle must already have stopped all data writers. */
export async function createDataBackupZip(targetPath: string, lifecycle?: DataRestoreLifecycle): Promise<CompletedDataBackup> {
  lifecycle?.assertIdle?.()
  return enqueueDataReplacement(() => withInactiveApplicationData(lifecycle,
    () => withApplicationDataSnapshot(() => createDataBackupArchive(targetPath, 'export'))))
}

async function removeBackupTemporaryDirectory(path: string, verify: () => Promise<void>): Promise<void> {
  try {
    await verify()
    await rm(path, { recursive: true, force: true })
  } catch (error) {
    runtimeLog('warn', 'backup', 'Failed to remove temporary backup files.', { path, error })
  }
}

/** Read the archived catalog, never the live database. Check every registered
 * path against the ZIP directory without extracting conversation payloads. */
async function validateArchivedMetadata(archive: string, staging: string, files: BackupSourceEntry[], omitted: ReadonlySet<string>): Promise<void> {
  const documents = new Set(['db/projects/state.json', 'db/input_history.json', ...configFileNames.map(name => `${configDirName}/${name}`)])
  const paths = new Set<string>([backupManifestFileName])
  const presenceOnly = new Set<string>()
  const projectsWithConversations = new Set<string>()
  const conversationDatabase = /^db\/projects\/([^/]+)\/conversations\/[^/]+\/conversation\.sqlite$/i
  for (const path of omitted) {
    const database = conversationDatabase.exec(path)
    if (database && isProjectDirectoryId(database[1])) throw new BackupMetadataError(path, new Error(`Cannot include ${path} in the backup.`))
  }
  for (const file of files) {
    const path = file.relPath.normalize('NFC')
    const name = path.toLowerCase()
    const definition = /^(skills\/[^/]+\/skill\.md|db\/projects\/[^/]+\/project\.json)$/.test(name)
    if (documents.has(name) || definition) {
      paths.add(path)
      if (file.linkTarget) paths.add(file.linkTarget.normalize('NFC'))
      continue
    }
    if (/^db\/catalog\.sqlite(?:-wal|-journal)?$/.test(name)) {
      if (file.kind !== 'directory' && file.linkTarget === undefined) paths.add(path)
      continue
    }
    // Project and Skill discovery need directory entries in the preview.
    const skillDirectory = (file.kind === 'directory' || file.linkTarget !== undefined) && /^skills\/[^/]+$/.test(name)
    const project = /^db\/projects\/([^/]+)(?:\/conversations)?$/i.exec(path)
    if (name === 'skills' || skillDirectory || (project && isProjectDirectoryId(project[1]))) {
      if (file.linkTarget !== undefined) {
        paths.add(path)
        presenceOnly.add(file.linkTarget.normalize('NFC'))
      } else presenceOnly.add(path)
      continue
    }
    // A single conversation is enough to identify a project missing its definition.
    const database = conversationDatabase.exec(path)
    if (database && isProjectDirectoryId(database[1]) && !projectsWithConversations.has(database[1])) {
      projectsWithConversations.add(database[1])
      presenceOnly.add(path)
    }
  }
  // An internal link used by a document may refer to one of these files.
  for (const path of paths) presenceOnly.delete(path)
  const preview = join(staging, 'verify')
  const entries = new Map<string, ZipEntryKind>()
  const extracted = await extractZipArchive(archive, preview, backupArchiveLimits, {
    validatePath: (name, kind) => { entries.set(process.platform === 'win32' ? name.toLowerCase() : name, kind) },
    skipPath: name => !paths.has(name) && !presenceOnly.has(name), presenceOnly
  })
  await validateBackupPreview(preview, extracted.entryNames, omitted, entries)
}

async function createDataBackupArchive(targetPath: string, purpose: 'export' | 'preservation'): Promise<CompletedDataBackup> {
  const dataDir = resolve(getDataDir())
  for (const file of ['skills.json.edit', 'tools.json.edit', 'experts.json.edit']) {
    const pending = await lstat(join(dataDir, 'config', file)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (pending) throw new Error('An unfinished resource edit must be recovered before creating a backup.')
  }
  const zipPath = ensureZipExtension(targetPath)
  const resolvedZipPath = resolve(zipPath)
  const temporaryRoot = getTempDir()
  assertStorageDirectory(dataDir, temporaryRoot)
  await mkdir(temporaryRoot, { recursive: true })
  const verifyRoot = await guardCleanupDirectory(temporaryRoot)
  const staging = await mkdtemp(join(temporaryRoot, 'backup-'))
  const verifyStaging = await guardCleanupChild(staging, verifyRoot)
  try {
    const omitted = new Set<string>()
    const entries = await collectFiles(dataDir, resolvedZipPath, omitted)
    const includedTargets = new Set(entries.filter(entry => entry.linkTarget === undefined).map(entry => entry.relPath))
    const files: BackupSourceEntry[] = []
    for (const entry of entries) {
      if (entry.linkTarget !== undefined && !includedTargets.has(entry.linkTarget)) omitted.add(entry.relPath)
      else files.push(entry)
    }

    const staged = join(staging, 'backup.zip')
    const storeUncompressed = new Set<string>()
    await verifyStaging()
    await writeBackupArchive(staged, files, storeUncompressed)
    await inspectZipForExport(staged, backupArchiveLimits, storeUncompressed)
    if (storeUncompressed.size) {
      await verifyStaging()
      await writeBackupArchive(staged, files, storeUncompressed)
      await inspectZipForExport(staged, backupArchiveLimits)
    }
    // Damaged live data must still be preserved before a restore.
    await verifyStaging()
    if (purpose === 'export') await validateArchivedMetadata(staged, staging, files, omitted)
    const { size } = await stat(staged)
    await mkdir(dirname(resolvedZipPath), { recursive: true })
    await verifyStaging()
    try { await rename(staged, resolvedZipPath) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
      // No staging files in the destination (often a synchronized folder).
      // Across volumes we cannot atomically replace an existing backup.
      await verifyStaging()
      try { await copyFile(staged, resolvedZipPath, constants.COPYFILE_EXCL) }
      catch (copyError) {
        if ((copyError as NodeJS.ErrnoException).code === 'EEXIST') {
          throw Object.assign(new Error('A backup with this name already exists on another volume. Choose a new backup filename.', { cause: copyError }), { code: 'EEXIST' })
        }
        throw copyError
      }
    }
    return { path: resolvedZipPath, backupDir: dirname(resolvedZipPath),
      fileCount: files.filter(file => file.kind !== 'directory').length, size }
  } finally {
    await removeBackupTemporaryDirectory(staging, verifyStaging)
  }
}

export interface DataRestoreLifecycle extends DataOperationLifecycle {
  reactivatePrevious?(): Promise<void>
  stateChanged?(state: 'committed' | 'rolled_back', details: { path: string; error?: unknown }): void
}

export function recoverInterruptedDataRestore(): Promise<boolean> {
  return recoverInterruptedDataRestoreExcept(undefined, getDataDir())
}

async function restoreDataBackupZipExclusive(
  sourcePath: string,
  lifecycle?: DataRestoreLifecycle
): Promise<DataRestoreResult> {
  const dataDir = resolve(getDataDir())
  const resolvedSourcePath = resolve(sourcePath)
  const sourceInfo = await stat(resolvedSourcePath)
  await mkdir(dirname(dataDir), { recursive: true })
  const tempRoot = await mkdtemp(join(dirname(dataDir), `.anas-restore-v4-${basename(dataDir)}-`))
  const restoreDir = join(tempRoot, 'staged')
  const journal: RestoreJournal = {
    version: 0,
    dataDir,
    phase: 'staged',
    previousEntries: [],
    installedEntries: []
  }
  let swapped = false
  let cleanupTransaction = true
  let deactivationAttempted = false
  let activationAttempted = false

  try {
    const extracted = await extractBackupArchive(resolvedSourcePath, restoreDir)
    requireBackupFiles(extracted.entryNames)
    if (!extracted.entryNames.has(backupManifestFileName)) throw new Error('Unsupported backup storage layout; a current-format backup is required.')
    const manifest = JSON.parse(await readFile(join(restoreDir, backupManifestFileName), 'utf8'))
    if (!manifest || typeof manifest !== 'object' || manifest.version !== backupManifest.version || manifest.storage_layout !== backupManifest.storage_layout) {
      throw new Error('Unsupported backup storage layout.')
    }
    await rm(join(restoreDir, backupManifestFileName))
    await validateRestoredDataDirectory(restoreDir)
    await writeRestoreJournal(join(tempRoot, 'transaction.json'), journal)

    if (lifecycle) {
      lifecycle.assertIdle?.()
      // Mark before awaiting: a failed deactivation may still have closed one
      // of several runtime resources and therefore requires reactivation.
      deactivationAttempted = true
      await lifecycle.deactivate()
    }
    // Interrupted transactions can rename live data and therefore must only
    // be recovered after the current runtime has reached the same quiescent
    // boundary used for the new swap.
    await recoverInterruptedDataRestoreExcept(tempRoot, dataDir)

    const preRestoreBackupDir = await createPreservationDirectory(dataDir, join(defaultBackupDirectory(), 'before-restore'))
    let preRestoreBackupPath: string
    try {
      preRestoreBackupPath = (await createDataBackupArchive(join(preRestoreBackupDir, await preRestoreBackupFileName()), 'preservation')).path
    } catch (error) {
      await rm(preRestoreBackupDir, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    cleanupTransaction = false
    await swapRestoredData(tempRoot, journal)
    swapped = true
    if (lifecycle) {
      activationAttempted = true
      await lifecycle.activate()
    }
    journal.phase = 'committed'
    await writeRestoreJournal(join(tempRoot, 'transaction.json'), journal)
    cleanupTransaction = true
    try {
      lifecycle?.stateChanged?.('committed', { path: resolvedSourcePath })
    } catch (error) {
      runtimeLog('warn', 'backup', 'A data restore commit observer failed.', { error })
    }
    await lifecycle?.finish?.()
    return {
      path: resolvedSourcePath,
      preRestoreBackupPath,
      fileCount: extracted.fileCount - 1,
      size: sourceInfo.size
    }
  } catch (reason) {
    const recoveryFailures: unknown[] = []
    let safeToRollback = true
    if (activationAttempted && lifecycle) {
      try {
        await lifecycle.deactivate()
      } catch (error) {
        safeToRollback = false
        recoveryFailures.push(error)
      }
    }
    const needsRollback = swapped
      || journal.phase === 'swapping'
      || journal.phase === 'activated'
    let rolledBack = !needsRollback
    if (needsRollback && safeToRollback) {
      try {
        await rollbackRestore(tempRoot, journal)
        cleanupTransaction = true
        rolledBack = true
        try {
          lifecycle?.stateChanged?.('rolled_back', { path: resolvedSourcePath, error: reason })
        } catch (error) {
          runtimeLog('warn', 'backup', 'A data restore rollback observer failed.', { error })
        }
      } catch (error) {
        recoveryFailures.push(error)
      }
    }
    if (deactivationAttempted && rolledBack && lifecycle) {
      try {
        await (lifecycle.reactivatePrevious ?? lifecycle.activate)()
      } catch (error) {
        recoveryFailures.push(error)
      }
    }
    if (recoveryFailures.length > 0) {
      throw new AggregateError(
        [reason, ...recoveryFailures],
        rolledBack
          ? 'Data restore failed and the previous runtime could not be reactivated.'
          : 'Data restore failed and its transaction could not be rolled back safely.'
      )
    }
    if (deactivationAttempted && rolledBack) await lifecycle?.finish?.()
    throw reason
  } finally {
    if (cleanupTransaction) {
      await rm(tempRoot, { recursive: true, force: true }).catch((error) => {
        runtimeLog('warn', 'backup', 'Failed to remove a finished data restore transaction.', {
          path: tempRoot,
          error
        })
      })
    }
  }
}

export async function restoreDataBackupZip(
  sourcePath: string,
  lifecycle?: DataRestoreLifecycle
): Promise<DataRestoreResult> {
  lifecycle?.assertIdle?.()
  return enqueueDataReplacement(() => restoreDataBackupZipExclusive(sourcePath, lifecycle))
}

// Both reset scopes preserve originals and use the crash-safe restore journal.
// Call only with all data writers stopped.
export function resetProjectData(preserveCurrentData: () => Promise<string>, targets?: RecoveryResetTarget[]): Promise<string> {
  return resetData(preserveCurrentData, false, targets)
}

export function resetExecutionData(preserveCurrentData: () => Promise<string>, targets?: RecoveryResetTarget[]): Promise<string> {
  return resetData(preserveCurrentData, true, targets)
}

export async function inspectResetTargets(executionOnly: boolean): Promise<RecoveryResetTarget[]> {
  const targets: RecoveryResetTarget[] = []
  const entries: string[] = [...(executionOnly ? executionResetEntries : projectResetEntries)]
  if (executionOnly) {
    const projects = await readdir(getProjectsDir(getDataDir()), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const project of projects) if (project.isDirectory() && isProjectStorageEntry(getProjectsDir(getDataDir()), project)) {
      getProjectDir(project.name, getDataDir())
      entries.push(`db/projects/${project.name}/conversations`)
    }
  }
  for (const target of entries) {
    const path = join(resolve(getDataDir()), target)
    const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (entry) targets.push({ path, kind: entry.isDirectory() ? 'directory' : 'file' })
  }
  return targets
}

function resetData(preserveCurrentData: () => Promise<string>, executionOnly: boolean, expectedTargets?: RecoveryResetTarget[]): Promise<string> {
  return enqueueDataReplacement(async () => {
    await recoverInterruptedDataRestore()
    const dataDir = resolve(getDataDir())
    const databaseDir = await lstat(join(dataDir, 'db')).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (databaseDir && !databaseDir.isDirectory()) throw new Error('Cannot reset project data through a linked or invalid database directory.')
    const targets = await inspectResetTargets(executionOnly)
    if (expectedTargets && JSON.stringify(targets) !== JSON.stringify(expectedTargets)) {
      throw new Error('Reset file list changed; refresh and confirm the current list before resetting.')
    }
    if (executionOnly) {
      try { await readProjectStoreFile(getProjectStoreFile(dataDir)) } catch (error) {
        // A reset before the first project is initialized has no definitions to retain.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      for (const pending of ['db/project-deletion.json', 'db/project-deletion.stage.json']) {
        const entry = await lstat(join(dataDir, pending)).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return undefined
          throw error
        })
        if (entry) throw new Error('Resolve pending project deletion before resetting only the conversation database.')
      }
    }
    const previousEntries: string[] = []
    for (const target of targets) {
      const info = await lstat(target.path)
      if (target.kind === 'directory' ? !info.isDirectory() : !info.isFile()) {
        throw new Error(`Cannot reset a linked or invalid project data entry: ${target.path}`)
      }
      previousEntries.push(relative(dataDir, target.path).split(sep).join('/'))
    }
    const preservationPath = await preserveCurrentData()
    if (JSON.stringify(await inspectResetTargets(executionOnly)) !== JSON.stringify(targets)) {
      throw new Error('Reset file list changed during preservation; refresh and confirm the current list before resetting.')
    }
    const transactionRoot = await mkdtemp(join(dirname(dataDir), `.anas-restore-v4-${basename(dataDir)}-`))
    const journalPath = join(transactionRoot, 'transaction.json')
    const journal: RestoreJournal = { version: 0, dataDir, phase: 'staged', previousEntries, installedEntries: [] }
    let cleanup = true
    try {
      await mkdir(join(transactionRoot, 'previous', 'db'), { recursive: true })
      await writeRestoreJournal(journalPath, journal)
      journal.phase = 'swapping'
      await writeRestoreJournal(journalPath, journal)
      cleanup = false
      for (const target of previousEntries) {
        await mkdir(dirname(join(transactionRoot, 'previous', target)), { recursive: true })
        await rename(join(dataDir, target), join(transactionRoot, 'previous', target))
      }
      // Normal initialization recreates only the removed storage on restart.
      journal.phase = 'committed'
      await writeRestoreJournal(journalPath, journal)
      cleanup = true
      return preservationPath
    } catch (error) {
      if (!cleanup) {
        try {
          await rollbackRestore(transactionRoot, journal)
          cleanup = true
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], 'Project data reset failed and could not be rolled back safely.')
        }
      }
      throw error
    } finally {
      if (cleanup) await rm(transactionRoot, { recursive: true, force: true }).catch((error) => {
        runtimeLog('warn', 'recovery', 'Could not remove a finished project reset transaction.', { path: transactionRoot, error })
      })
    }
  })
}

export function defaultBackupDirectory(): string {
  return join(app.getPath('documents'), 'Anas', 'backups')
}

export function defaultRecoveryDirectory(): string {
  return join(app.getPath('documents'), 'Anas', 'recovery')
}

export async function backupDialogDefaultPath(backupDirectory?: string): Promise<string> {
  const directory = backupDirectory || defaultBackupDirectory()
  if (!backupDirectory) await mkdir(directory, { recursive: true, mode: 0o700 })
  return join(directory, await defaultBackupFileName())
}
