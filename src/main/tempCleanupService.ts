import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { getTempDir } from './config/dataDir'
import { runtimeLog } from './runtimeLogger'
import { guardCleanupChild, guardCleanupDirectory } from './cleanupDirectoryGuard'

const externalRegistryName = 'external-files'
const externalTemporaryFileIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

interface ExternalTemporaryFileRecord {
  id: string
  kind: 'http-download'
  path: string
  version: 0
}

function tempDirPath(): string {
  return getTempDir()
}

function isValidExternalRecord(value: unknown, expectedId?: string): value is ExternalTemporaryFileRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Partial<ExternalTemporaryFileRecord>
  return record.version === 0
    && record.kind === 'http-download'
    && typeof record.id === 'string'
    && externalTemporaryFileIdPattern.test(record.id)
    && (!expectedId || record.id === expectedId)
    && typeof record.path === 'string'
    && isAbsolute(record.path)
    && basename(record.path).endsWith(`.anas-download-${record.id}.tmp`)
}

async function readExternalRecord(path: string, expectedId?: string): Promise<ExternalTemporaryFileRecord> {
  if (!(await lstat(path)).isFile()) throw new Error(`Invalid external temporary file record: ${path}`)
  const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
  if (!isValidExternalRecord(parsed, expectedId)) {
    throw new Error(`Invalid external temporary file record: ${path}`)
  }
  return parsed
}

export async function registerExternalTemporaryFile(
  path: string,
  id: string
): Promise<(removePartial: boolean) => Promise<void>> {
  const record: ExternalTemporaryFileRecord = { id, kind: 'http-download', path, version: 0 }
  if (!isValidExternalRecord(record, id)) throw new Error('Invalid external temporary file identity.')
  const tempDir = tempDirPath()
  await mkdir(tempDir, { recursive: true })
  const verifyRoot = await guardCleanupDirectory(tempDir)
  const registry = join(tempDir, externalRegistryName)
  const recordPath = join(registry, `${id}.json`)
  await mkdir(registry).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error })
  const verifyRegistry = await guardCleanupChild(registry, verifyRoot)
  try {
    const previous = await readExternalRecord(recordPath, id)
    if (previous.path !== path) throw new Error(`External temporary file identity changed: ${id}`)
    await verifyRegistry()
    await rm(previous.path, { force: true })
    await verifyRegistry()
    await rm(recordPath, { force: true })
  } catch (reason) {
    const code = reason && typeof reason === 'object' && 'code' in reason ? reason.code : undefined
    if (code !== 'ENOENT') throw reason
  }
  // An existing file without a matching record does not belong to this download.
  const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (existing) throw new Error(`Download temporary file already exists: ${path}`)
  const stagingPath = join(registry, `.${id}-${randomUUID()}.tmp`)
  try {
    await verifyRegistry()
    await writeFile(stagingPath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', flag: 'wx' })
    await verifyRegistry()
    await rename(stagingPath, recordPath)
  } catch (error) {
    await verifyRegistry().then(() => rm(stagingPath, { force: true })).catch(() => undefined)
    throw error
  }
  return async removePartial => {
    const removed = !removePartial || await rm(path, { force: true }).then(() => true, () => false)
    if (removed) await verifyRegistry().then(() => rm(recordPath, { force: true })).catch(error => {
      runtimeLog('warn', 'tmp', 'Failed to release external temporary file record.', { recordPath, error })
    })
  }
}

async function cleanupExternalTemporaryFiles(tempDir: string, verifyRoot: () => Promise<void>): Promise<{ scanned: number; deleted: number; failed: number }> {
  const registry = join(tempDir, externalRegistryName)
  let entries: Array<{ name: string; isFile(): boolean }>
  let verifyRegistry: () => Promise<void>
  try {
    verifyRegistry = await guardCleanupChild(registry, verifyRoot)
    entries = await readdir(registry, { withFileTypes: true })
  } catch (reason) {
    const code = reason && typeof reason === 'object' && 'code' in reason ? reason.code : undefined
    if (code !== 'ENOENT') throw reason
    return { scanned: 0, deleted: 0, failed: 0 }
  }
  let scanned = 0
  let deleted = 0
  let failed = 0
  for (const entry of entries) {
    scanned += 1
    const recordPath = join(registry, entry.name)
    try {
      await verifyRegistry()
      if (!entry.isFile() || !entry.name.endsWith('.json')) throw new Error('Unexpected external temporary file record.')
      const expectedId = entry.name.slice(0, -'.json'.length)
      const record = await readExternalRecord(recordPath, expectedId)
      await verifyRegistry()
      await rm(record.path, { force: true })
      await verifyRegistry()
      await rm(recordPath, { force: true })
      deleted += 1
    } catch (reason) {
      failed += 1
      runtimeLog('warn', 'tmp', 'Failed to clean registered external temporary file.', {
        recordPath,
        error: reason
      })
    }
  }
  await verifyRegistry()
  await rmdir(registry).catch(() => undefined)
  return { scanned, deleted, failed }
}

export async function cleanupTempFiles(): Promise<void> {
  const tempDir = tempDirPath()
  let verifyRoot: () => Promise<void>
  try { verifyRoot = await guardCleanupDirectory(tempDir) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') runtimeLog('warn', 'tmp', 'Temp cleanup skipped.', { dir: tempDir, error })
    return
  }
  let { scanned, deleted, failed } = await cleanupExternalTemporaryFiles(tempDir, verifyRoot).catch((reason) => {
    runtimeLog('warn', 'tmp', 'External temporary file cleanup failed.', { error: reason })
    return { scanned: 0, deleted: 0, failed: 1 }
  })

  let entries: Array<{ name: string }>
  try {
    await verifyRoot()
    entries = await readdir(tempDir, { withFileTypes: true })
  } catch (reason) {
    const code = reason && typeof reason === 'object' ? (reason as { code?: unknown }).code : undefined
    if (code !== 'ENOENT') {
      runtimeLog('warn', 'tmp', 'Temp cleanup skipped.', { dir: tempDir, error: reason })
    }
    return
  }

  for (const entry of entries) {
    if (entry.name === externalRegistryName) continue
    scanned += 1
    const filePath = join(tempDir, entry.name)
    try {
      await verifyRoot()
      await rm(filePath, { force: true, recursive: true })
      deleted += 1
    } catch (reason) {
      failed += 1
      runtimeLog('debug', 'tmp', 'Failed to delete temp entry.', { path: filePath, error: reason })
    }
  }

  runtimeLog(deleted > 0 || failed > 0 ? 'info' : 'debug', 'tmp', 'Temp cleanup finished.', {
    dir: tempDir,
    scanned,
    deleted,
    failed
  })
}
