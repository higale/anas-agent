import { copyPackageContents } from './copyPackageContents'
import { selectWritablePackageRoot, assertPackageDirectoryAvailable, nextAvailableAgentPackageName, renamePackageDirectory } from './packageDirectory'
import { randomUUID } from 'node:crypto'
import { cp, lstat, mkdir, readFile, readdir, realpath, rename, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { expertSaveConflict, normalizeExpertDirectoryName, normalizeExpertPackageSettings, requireExpertPackageId, type ExpertPackageSettings, type ExpertRootSummary, type ExpertDirectoryUpdate } from '@shared/expertPackages'
import { validateExpert, serializeExpert, type Expert, type ExpertSave } from '@shared/expert'
import { isAgentPackageName } from '@shared/agentPackageNames'
import { parseResourceDirectories } from './resourceDirectories'
import { getBundledDataDir, getDataDir } from './config/dataDir'
import { writeJsonFileAtomic } from './atomicJson'
import { assertToolDirectoryTreeIdle } from './toolsStore'
import { assertUserResourceDirectory } from './bundledDirectories'
import { samePath } from './pathContainment'
import { errorDetail, type RecoveryRepairResult } from '@shared/recovery'
import { isDeepStrictEqual } from 'node:util'

const configPath = (root: string) => join(root, 'config', 'experts.json')
const maxSourceEntries = 2048
let tail: Promise<unknown> = Promise.resolve()
export function serializeExpertPackages<T>(operation: () => Promise<T>): Promise<T> {
  const next = tail.then(operation); tail = next.catch(() => undefined); return next
}
export async function packageExists(path: string): Promise<boolean> {
  try { await lstat(path); return true } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error }
}

export async function readExpertPackage(directory: string, followSourceLinks = false): Promise<Expert> {
  const path = followSourceLinks ? await realpath(join(directory, 'EXPERT.json')) : join(directory, 'EXPERT.json')
  return { ...await readExpertManifest(path), directory }
}

async function readExpertManifest(path: string): Promise<Expert> {
  const info = await lstat(path)
  if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024) throw new Error(`Invalid Expert package file: ${path}`)
  return parseExpertManifest(await readFile(path, 'utf8'), path)
}

function parseExpertManifest(content: string, path: string): Expert {
  const raw = JSON.parse(content)
  if (!raw || raw.version !== 0) throw new Error(`Unsupported Expert manifest: ${path}`)
  requireExpertPackageId(raw.id)
  return normalizeExpertDefinition({ ...raw, enabled: true }, true)
}

export function normalizeExpertDefinition(value: unknown, stored = false): Expert {
  const [expert] = validateExpert([value], stored)
  return { ...expert, skillDirectories: parseResourceDirectories(expert.skillDirectories ?? []),
    toolDirectories: parseResourceDirectories(expert.toolDirectories ?? []) }
}

function expertDocument(expert: Expert) {
  const { enabled: _enabled, directory: _directory, ...definition } = serializeExpert([normalizeExpertDefinition(expert)])[0]
  requireExpertPackageId(expert.id)
  return { ...definition, version: 0 }
}

export async function writeExpertDefinition(directory: string, expert: Expert): Promise<void> {
  await mkdir(directory, { recursive: true })
  await writeJsonFileAtomic(join(directory, 'EXPERT.json'), expertDocument(expert))
}

export function initializeExpertPackages(): Promise<void> { return serializeExpertPackages(initializeExclusive) }
export function readExpertPackages(root: string): Promise<Expert[]> { return serializeExpertPackages(() => readPackagesExclusive(root)) }

export function nextExpertPackageName(rootId: string): Promise<string> {
  return serializeExpertPackages(async () => {
    await initializeExclusive()
    const catalog = await readCatalogExclusive(getDataDir())
    const targetRoot = await selectWritablePackageRoot(rootId, catalog.roots)
    return nextAvailableAgentPackageName(targetRoot.path, catalog.experts, 'custom-expert')
  })
}

export function listExpertRoots(): Promise<ExpertRootSummary[]> {
  return serializeExpertPackages(async () => { await initializeExclusive(); return (await readCatalogExclusive(getDataDir())).roots })
}

export async function readExpertSettings(root = getDataDir()): Promise<ExpertPackageSettings> {
  return (await readExpertSettingsSnapshot(root)).settings
}

async function readExpertSettingsSnapshot(root: string) {
  const content = await readFile(configPath(root), 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return undefined })
  return { content, settings: normalizeExpertPackageSettings(content === undefined ? { version: 0 } : JSON.parse(content)) }
}

async function assertExpertSettingsUnchanged(root: string, before: string | undefined): Promise<void> {
  const current = await readFile(configPath(root), 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return undefined })
  if (before === undefined || current !== before) throw new Error(expertSaveConflict)
}

async function writeExpertSettings(root: string, settings: ExpertPackageSettings, before: string | undefined): Promise<void> {
  await writeJsonFileAtomic(configPath(root), normalizeExpertPackageSettings(settings), () => assertExpertSettingsUnchanged(root, before))
}

async function readExpertTransaction(root: string) {
  const stage = join(root, 'experts', '.transaction')
  if (!(await lstat(stage)).isDirectory() || (await lstat(stage)).isSymbolicLink()) throw new Error('Invalid Expert transaction directory.')
  const record = JSON.parse(await readFile(join(stage, 'transaction.json'), 'utf8')) as {
    version: number; directory: string; hadPackage: boolean; remove: boolean; manifest_only: boolean; manifest_after: string;
    before: string; after: string; externalRootId?: string; stageId?: string; renamed_directory?: string
  }
  if (record.version !== 0 || !/^[A-Za-z0-9_-]{1,100}$/.test(record.directory)
    || typeof record.hadPackage !== 'boolean' || typeof record.remove !== 'boolean'
    || record.manifest_only !== (record.hadPackage && !record.remove) || typeof record.manifest_after !== 'string'
    || typeof record.before !== 'string' || typeof record.after !== 'string'
    || record.renamed_directory !== undefined && (!record.manifest_only || !isAgentPackageName(record.renamed_directory))) throw new Error('Invalid Expert transaction.')
  let parent = join(root, 'experts'), payload = stage
  if (record.externalRootId !== undefined) {
    if (resolve(root) !== resolve(getDataDir())) throw new Error('Recover external Expert transactions in the original data directory before backup or restore.')
    requireExpertPackageId(record.externalRootId)
    requireExpertPackageId(record.stageId)
    const source = normalizeExpertPackageSettings(JSON.parse(record.before)).external_directories.find(item => item.id === record.externalRootId)
    if (!source || !isAbsolute(source.path)) throw new Error('Invalid external Expert transaction source.')
    parent = source.path
    // Require the original volume/directory before touching retained transaction files.
    if (await realpath(parent) !== parent) throw new Error('External Expert transaction directory changed.')
    payload = join(parent, `.anas-expert-${record.stageId}`)
  }
  const directory = join(parent, record.directory)
  const renamedDirectory = record.renamed_directory === undefined ? undefined : join(parent, record.renamed_directory)
  const target = record.manifest_only ? join(directory, 'EXPERT.json') : directory
  const publishedTarget = renamedDirectory ? join(renamedDirectory, 'EXPERT.json') : target
  const previous = join(payload, 'previous'), incoming = record.manifest_only ? join(payload, 'incoming', 'EXPERT.json') : join(payload, 'incoming')
  return { record, stage, payload, target, publishedTarget, previous, incoming, directory, renamedDirectory }
}

async function restoreExpertDirectory(transaction: Awaited<ReturnType<typeof readExpertTransaction>>): Promise<void> {
  const { record, directory, renamedDirectory, previous } = transaction
  if (!renamedDirectory || await packageExists(directory) || !await packageExists(renamedDirectory)) return
  if (!await packageExists(previous) || (await lstat(renamedDirectory)).isSymbolicLink()
    || await readFile(join(renamedDirectory, 'EXPERT.json'), 'utf8') !== record.manifest_after) {
    throw new Error('Renamed Expert package changed during recovery; retained files need repair.')
  }
  await rename(renamedDirectory, directory)
}

async function discardExpertTransaction({ stage, payload }: Awaited<ReturnType<typeof readExpertTransaction>>): Promise<void> {
  if (payload !== stage) await rm(payload, { recursive: true, force: true })
  await rm(stage, { recursive: true })
}

/** Renamed files identify publication; only published mutations depend on the config commit marker. */
async function recover(root: string, mode: 'recover' | 'abort' | 'commit' = 'recover'): Promise<void> {
  const stage = join(root, 'experts', '.transaction')
  if (!await packageExists(stage)) return
  if (!(await lstat(stage)).isDirectory() || (await lstat(stage)).isSymbolicLink()) throw new Error('Invalid Expert transaction directory.')
  if (!await packageExists(join(stage, 'transaction.json'))) {
    if (await packageExists(join(stage, 'previous'))) throw new Error('Expert recovery record is missing; retained files need repair.')
    await rm(stage, { recursive: true }); return
  }
  const transaction = await readExpertTransaction(root)
  const { record, previous, incoming } = transaction
  const current = mode === 'commit' ? record.after
    : await readFile(configPath(root), 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return undefined })
  if (transaction.renamedDirectory && !samePath(transaction.directory, transaction.renamedDirectory) && current !== record.after
    && await packageExists(previous) && !await packageExists(incoming)
    && await packageExists(transaction.directory) && await packageExists(transaction.renamedDirectory)) {
    throw new Error('Conflicting Expert rename directories; recovery files retained.')
  }
  if (transaction.renamedDirectory && current !== record.after && !await packageExists(transaction.directory) && await packageExists(transaction.renamedDirectory)) {
    if (mode !== 'abort' && current !== record.before) throw new Error('Expert settings changed during transaction recovery.')
    await restoreExpertDirectory(transaction)
  }
  const target = current === record.after ? transaction.publishedTarget : transaction.target
  const hasPrevious = await packageExists(previous), hasTarget = await packageExists(target), hasIncoming = await packageExists(incoming)
  if (current === record.after && !record.remove && !hasTarget) throw new Error('Committed Expert package is missing; recovery files retained.')
  // No original has been moved (or rollback finished); discard only our unpublished staging files.
  if (!hasPrevious && (record.hadPackage ? hasTarget : hasIncoming || !hasTarget)) {
    await discardExpertTransaction(transaction)
    return
  }
  // A live save knows its commit result. Restart recovery has only the marker.
  if (mode !== 'abort' && current !== record.before && current !== record.after) throw new Error('Expert settings changed during transaction recovery.')
  if (current !== record.after) {
    if (record.hadPackage && !hasPrevious) throw new Error('Original Expert package is missing; recovery files retained.')
    // The old directory is never deleted before the settings commit.
    if (await packageExists(previous)) {
      if (await packageExists(target)) {
        if (record.remove || await packageExists(incoming)) throw new Error('Conflicting Expert recovery directories.')
        if (record.manifest_only && await readFile(target, 'utf8') !== record.manifest_after) throw new Error('Expert manifest changed during recovery; retained files need repair.')
        await rename(target, incoming)
      }
      await rename(previous, target)
    } else if (!record.hadPackage && !await packageExists(incoming) && await packageExists(target)) {
      const entries = await readdir(target)
      if (entries.length !== 1 || entries[0] !== 'EXPERT.json' || (await lstat(target)).isSymbolicLink()
        || (await lstat(join(target, 'EXPERT.json'))).isSymbolicLink()
        || await readFile(join(target, 'EXPERT.json'), 'utf8') !== record.manifest_after) {
        throw new Error('New Expert package changed during recovery; retained files need repair.')
      }
      await rename(target, incoming)
    }
  }
  await discardExpertTransaction(transaction)
}

/** Explicit recovery only: preserve first, then salvage or isolate the blocking transaction. */
export function repairExpertTransaction(root: string, preserve: () => Promise<string>): Promise<RecoveryRepairResult> {
  return serializeExpertPackages(async () => {
    const stage = join(root, 'experts', '.transaction')
    if (!await packageExists(stage)) return { repaired: [], unresolved: [] }
    if (!samePath(await realpath(join(root, 'experts')), join(root, 'experts'))) throw new Error('Cannot repair Expert transactions through a linked directory.')
    const preservationPath = await preserve()
    try {
      await recover(root)
      return { preservationPath, repaired: ['experts/.transaction'], unresolved: [] }
    } catch (error) {
      const unresolved = [errorDetail(error)]
      // Restore beside the retained resources, never into a recreated old directory.
      // A committed rename restores its published definition; newer host settings stay intact.
      let recoverable: { transaction: Awaited<ReturnType<typeof readExpertTransaction>>; target: string; definition?: Expert; keepExisting?: boolean } | undefined
      try {
        const transaction = await readExpertTransaction(root)
        const { record, previous, renamedDirectory, directory } = transaction
        if (record.hadPackage && await packageExists(previous)) {
          const original = record.manifest_only ? await readExpertManifest(previous) : await readExpertPackage(previous)
          if (original.id !== JSON.parse(record.manifest_after).id) throw new Error('Retained Expert identity does not match the transaction.')
          const current = await readFile(configPath(root), 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return undefined })
          const committed = current === record.after
          const moved = renamedDirectory !== undefined && !samePath(directory, renamedDirectory)
          const hasRenamedDirectory = moved && await packageExists(renamedDirectory)
          const target = moved && (committed || hasRenamedDirectory) ? transaction.publishedTarget : transaction.target
          const ambiguous = hasRenamedDirectory && !committed && await packageExists(directory)
          if (!samePath(await realpath(dirname(target)), dirname(target))) throw new Error('Expert recovery destination changed.')
          if (await packageExists(target)) {
            if (moved && target === transaction.publishedTarget && (await readExpertManifest(target)).id === original.id) {
              recoverable = { transaction, target, keepExisting: true }
            }
          } else if (!ambiguous) {
            recoverable = { transaction, target, ...(moved && committed ? { definition: parseExpertManifest(record.manifest_after, join(stage, 'transaction.json')) } : {}) }
          } else throw new Error('Conflicting Expert rename directories; retained files need manual inspection.')
        }
      } catch (salvageError) {
        const detail = errorDetail(salvageError)
        if (!unresolved.includes(detail)) unresolved.push(detail)
      }
      if (recoverable) {
        const { transaction, target, definition, keepExisting } = recoverable
        if (definition) await writeJsonFileAtomic(target, expertDocument(definition), async () => {
          if (!samePath(await realpath(dirname(target)), dirname(target)) || await packageExists(target)) throw new Error('Expert recovery destination changed.')
        })
        else if (!keepExisting) await rename(transaction.previous, target)
        const retained = join(root, 'experts', `.recovery-${randomUUID()}`)
        await rename(stage, retained)
        const repaired = [target, `experts/.transaction → ${retained}`]
        if (transaction.payload !== stage) repaired.push(`External recovery files retained: ${transaction.payload}`)
        return { preservationPath, repaired, unresolved: keepExisting ? unresolved : [], readyToRestart: true }
      }
      // Do not touch an unavailable external volume. Its pending payload stays there.
      const record = (await lstat(stage)).isSymbolicLink() ? undefined
        : await readFile(join(stage, 'transaction.json'), 'utf8').then(text => JSON.parse(text) as { externalRootId?: unknown }).catch(() => undefined)
      if (typeof record?.externalRootId === 'string') {
        const { settings, content: before } = await readExpertSettingsSnapshot(root)
        const source = settings.external_directories.find(item => item.id === record.externalRootId)
        if (source) {
          await writeExpertSettings(root, { ...settings, external_directories: settings.external_directories.filter(item => item.id !== source.id) }, before)
          unresolved.push(`External Expert reference removed; source and recovery files retained for manual recovery: ${source.path}`)
        }
      }
      const retained = join(root, 'experts', `.recovery-${randomUUID()}`)
      await rename(stage, retained)
      return { preservationPath, repaired: [`experts/.transaction → ${retained}`], unresolved, readyToRestart: true }
    }
  })
}

async function initializeExclusive(): Promise<void> {
  const root = getDataDir()
  await mkdir(join(root, 'config'), { recursive: true })
  await mkdir(join(root, 'experts'), { recursive: true })
  if (!await packageExists(configPath(root))) {
    await cp(configPath(getBundledDataDir()), configPath(root), { errorOnExist: true, force: false })
  }
  await recover(root)
}

async function readPackagesExclusive(root: string): Promise<Expert[]> {
  return (await readCatalogExclusive(root)).experts
}

async function readCatalogExclusive(root: string) {
  await recover(root)
  const { settings, content } = await readExpertSettingsSnapshot(root), directory = join(root, 'experts')
  const result: Expert[] = []
  const ids = new Set<string>(), names = new Set<string>()
  const roots: ExpertRootSummary[] = [
    { id: 'user', name: 'User', path: directory, kind: 'user', available: true, expertIds: [], errors: [] },
    ...settings.external_directories.map(item => ({ ...item, kind: 'external' as const, available: true, expertIds: [], errors: [] }))
  ]
  const paths: string[] = []
  for (const source of roots) {
    try {
      if (!isAbsolute(source.path)) throw new Error('Expert directory path must be absolute.')
      if (source.kind === 'external') await assertUserResourceDirectory(source.path)
      const info = await lstat(source.path).catch(error => {
        if (source.kind === 'user' && error.code === 'ENOENT') return undefined
        throw error
      })
      if (!info) continue
      if (!info.isDirectory() || info.isSymbolicLink()) { source.issue = 'not_directory'; throw new Error('Expert root must be a regular directory.') }
      const canonical = await realpath(source.path)
      if (source.kind === 'external' && canonical !== source.path) throw new Error('Expert directory changed; remove and add this source again.')
      if (source.kind === 'external' && paths.some(path => pathsOverlap(path, canonical))) throw new Error('Expert directory overlaps another source.')
      paths.push(canonical)
      const entries = await readdir(source.path, { withFileTypes: true })
      if (entries.length > maxSourceEntries) throw new Error('Too many Expert packages.')
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith('.') || !entry.isDirectory() || !await packageExists(join(source.path, entry.name, 'EXPERT.json'))) continue
        try {
          requireExpertPackageId(entry.name)
          if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error(`Invalid Expert directory: ${entry.name}`)
          const expert = await readExpertPackage(join(canonical, entry.name)), id = expert.id!
          if (ids.has(id) || names.has(expert.name!)) throw new Error(`Duplicate Expert ID or name: ${id} / ${expert.name}`)
          const configured = { ...expert, enabled: !settings.disabled.includes(id) }
          validateExpert([...result, configured])
          ids.add(id); names.add(expert.name!); source.expertIds.push(id)
          result.push(configured)
        } catch (error) {
          source.errors.push({ path: join(source.path, entry.name), message: String(error) })
        }
      }
    } catch (error) {
      if (source.kind !== 'external') throw error
      source.available = false
      source.issue ??= (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'not_found' : 'unreadable'
      source.errors.push({ path: source.path, message: String(error) })
    }
  }
  const rank = (id: string) => { const i = settings.order.indexOf(id); return i < 0 ? settings.order.length : i }
  return { experts: result.sort((a, b) => rank(a.id!) - rank(b.id!)), roots, settings, content }
}

function pathsOverlap(a: string, b: string): boolean {
  const contains = (parent: string, child: string) => { const path = relative(parent, child); return !path || path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path) }
  return contains(a, b) || contains(b, a)
}

export function addExternalExpertDirectory(path: string): Promise<void> {
  return serializeExpertPackages(async () => {
    await initializeExclusive()
    const canonical = await realpath(path)
    await assertUserResourceDirectory(path)
    if (!(await lstat(canonical)).isDirectory()) throw new Error('Selected Expert root is not a directory.')
    if (await packageExists(join(canonical, 'EXPERT.json'))) throw new Error('Select the parent directory containing Expert packages, or import this package.')
    const root = getDataDir(), { settings, content: before } = await readExpertSettingsSnapshot(root)
    const paths = [join(root, 'experts'), ...settings.external_directories.map(item => item.path)]
    for (const existing of paths) {
      if (pathsOverlap(await realpath(existing).catch(() => resolve(existing)), canonical)) throw new Error('Expert directory is already managed or overlaps another source.')
    }
    settings.external_directories.push({ id: randomUUID(), name: normalizeExpertDirectoryName(basename(canonical)), path: canonical })
    await writeExpertSettings(root, settings, before)
  })
}

export function updateExternalExpertDirectory(id: string, update: ExpertDirectoryUpdate): Promise<void> {
  return serializeExpertPackages(async () => {
    await initializeExclusive()
    const root = getDataDir(), { settings, content: before } = await readExpertSettingsSnapshot(root), items = settings.external_directories
    const index = items.findIndex(item => item.id === id)
    if (index < 0) throw new Error('External Expert directory was not found.')
    if ('name' in update) items[index].name = normalizeExpertDirectoryName(update.name)
    else if ('remove' in update && update.remove === true) items.splice(index, 1)
    else if ('direction' in update && (update.direction === -1 || update.direction === 1)) {
      const next = index + update.direction
      if (next >= 0 && next < items.length) items.splice(next, 0, ...items.splice(index, 1))
    } else throw new Error('Invalid Expert directory update.')
    await writeExpertSettings(root, settings, before)
  })
}

/** A single manifest mutation commits with its host settings and preserves package contents. */
async function writePackagesExclusive(experts: Expert[], expected: readonly Expert[], createRootId?: string): Promise<void> {
  await initializeExclusive()
  const root = getDataDir()
  // Catalog choices, the next document and the commit baseline must share one read.
  const { experts: existing, roots, settings, content: before } = await readCatalogExclusive(root)
  if (before === undefined || JSON.stringify(existing) !== JSON.stringify(expected)) throw new Error(expertSaveConflict)
  const next = experts
  const shape = (expert: Expert) => {
    const { directory: _path, enabled: _enabled, ...value } = expert
    return JSON.stringify(value)
  }
  const removed = existing.filter(a => !next.some(b => b.id === a.id))
  const changed = next.filter(a => { const old = existing.find(b => b.id === a.id); return !old || shape(old) !== shape(a) })
  if (removed.length + changed.length > 1) throw new Error('Change one Expert package at a time.')
  validateExpert(next)
  // Offline external packages retain their order and enabled state through unrelated edits.
  const unseen = (id: string) => !existing.some(a => a.id === id)
  const updated = { ...settings, order: [...next.map(a => a.id!), ...settings.order.filter(unseen)],
    disabled: [...next.filter(a => !a.enabled).map(a => a.id!), ...settings.disabled.filter(unseen)] }
  normalizeExpertPackageSettings(updated)
  const expert = removed[0] ?? changed[0]
  if (!expert) {
    await writeExpertSettings(root, updated, before)
    return
  }
  const old = existing.find(a => a.id === expert.id)
  const folder = old ? basename(old.directory!) : requireExpertPackageId(expert.name)
  const targetRoot = await selectWritablePackageRoot(old ? roots.find(source => source.expertIds.includes(old.id))?.id : createRootId, roots)
  const target = old?.directory ?? join(targetRoot.path, folder)
  const renamedDirectory = old && !removed.length && old.name !== expert.name ? join(dirname(target), expert.name) : undefined
  const external = targetRoot.kind === 'external' ? targetRoot : undefined
  if (!old && await packageExists(target)) throw new Error('Expert directory already exists.')
  if (!old && (await readdir(targetRoot.path)).length >= maxSourceEntries) throw new Error(`Expert directory cannot exceed ${maxSourceEntries} entries.`)
  if (renamedDirectory) await assertPackageDirectoryAvailable(target, renamedDirectory)
  const stage = join(root, 'experts', '.transaction')
  assertToolDirectoryTreeIdle(target)
  await mkdir(stage)
  const stageId = external ? randomUUID() : undefined
  const payload = external ? join(external.path, `.anas-expert-${stageId}`) : stage
  const manifestOnly = !!old && !removed.length
  const subject = manifestOnly ? join(target, 'EXPERT.json') : target
  const incoming = manifestOnly ? join(payload, 'incoming', 'EXPERT.json') : join(payload, 'incoming')
  // A unique commit ID distinguishes a definition-only edit from an uncommitted transaction.
  const document = { ...updated, revision: randomUUID() }
  const after = `${JSON.stringify(document, null, 2)}\n`
  let committed = false
  try {
    // Write recovery metadata before creating a staging directory on the external volume.
    await writeJsonFileAtomic(join(stage, 'transaction.json'), { version: 0, directory: folder, hadPackage: !!old, remove: !!removed.length,
      manifest_only: manifestOnly, manifest_after: `${JSON.stringify(expertDocument(expert), null, 2)}\n`, before, after,
      ...(renamedDirectory ? { renamed_directory: basename(renamedDirectory) } : {}),
      ...(external ? { externalRootId: external.id, stageId } : {}) })
    if (external) await mkdir(payload)
    if (!removed.length) {
      await writeExpertDefinition(join(payload, 'incoming'), expert)
    }
    await assertExpertSettingsUnchanged(root, before)
    if (old && shape(await readExpertPackage(target)) !== shape(old)) throw new Error('Expert files changed during save; refresh before saving.')
    assertToolDirectoryTreeIdle(target)
    if (old) await rename(subject, join(payload, 'previous'))
    if (!removed.length) await rename(incoming, subject)
    const commit = () => writeJsonFileAtomic(configPath(root), document, () => assertExpertSettingsUnchanged(root, before))
    if (renamedDirectory) await renamePackageDirectory(target, renamedDirectory, commit)
    else await commit()
    committed = true
    await recover(root, 'commit')
  } catch (error) {
    if (await packageExists(join(stage, 'transaction.json'))) await recover(root, committed ? 'commit' : 'abort')
    else await rm(stage, { recursive: true })
    throw error
  }
}

export async function findExpertPackage(id: string): Promise<Expert> {
  requireExpertPackageId(id)
  const expert = (await readExpertPackages(getDataDir())).find(a => a.id === id)
  if (!expert) throw new Error(`Expert package is unavailable: ${id}`)
  if (resolve(await realpath(expert.directory!)) !== resolve(expert.directory!)) throw new Error('Expert package directory is linked.')
  return expert
}

export async function importExpertPackages(sourcePaths: readonly string[], rootId: string): Promise<void> {
  return serializeExpertPackages(async () => {
    if (!Array.isArray(sourcePaths) || !sourcePaths.length || sourcePaths.some(path => typeof path !== 'string' || !path.trim())) throw new Error('Select at least one Expert package directory.')
    await initializeExclusive()
    const { experts: current, roots } = await readCatalogExclusive(getDataDir())
    const destination = (await selectWritablePackageRoot(rootId, roots)).path
    if ((await readdir(destination)).length + sourcePaths.length > maxSourceEntries) throw new Error(`Import would exceed the limit of ${maxSourceEntries} Expert directory entries.`)
    const ids = new Set(current.map(expert => expert.id)), names = new Set(current.map(expert => expert.name))
    const definitions = [...current]
    const sources: { path: string; id: string; name: string; target: string }[] = []
    for (const path of sourcePaths) {
      try {
        const canonical = await realpath(path)
        const overlap = relative(canonical, destination)
        if (!overlap || overlap !== '..' && !overlap.startsWith(`..${sep}`) && !isAbsolute(overlap)) throw new Error('Import an Expert package, not its destination or an ancestor.')
        const expert = await readExpertPackage(canonical, true)
        validateExpert([...definitions, expert]); definitions.push(expert)
        const name = expert.name
        if (ids.has(expert.id) || names.has(name)) throw new Error(`Expert ID or name already exists: ${name}`)
        const target = join(destination, requireExpertPackageId(name))
        if (await packageExists(target)) throw new Error(`Expert directory already exists: ${target}`)
        ids.add(expert.id); names.add(name)
        sources.push({ path: canonical, id: expert.id!, name, target })
      } catch (error) { throw new Error(`${path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }) }
    }
    const stage = join(destination, `.import-${randomUUID()}`)
    const installed: string[] = []
    const stagedDefinitions: Expert[] = []
    await mkdir(stage)
    try {
      // Prepare the complete Expert batch before publishing.
      for (const source of sources) {
        let bytes = 0, count = 0
        const incoming = join(stage, source.name)
        try {
          await mkdir(incoming)
          await copyPackageContents(source.path, incoming, ({ info, depth }) => {
            if (depth > 24) throw new Error('Expert package is too deep.')
            bytes += info.size
            if (++count > 10000 || bytes > 128 * 1024 * 1024) throw new Error('Expert package exceeds import limits.')
          })
          const staged = await readExpertPackage(incoming)
          if (staged.id !== source.id || staged.name !== source.name) throw new Error('Expert identity changed during import.')
          stagedDefinitions.push(staged)
        } catch (error) { throw new Error(`${source.path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }) }
      }
      validateExpert([...current, ...stagedDefinitions])
      for (const source of sources) {
        if (await packageExists(source.target)) throw new Error(`Expert directory already exists: ${source.target}`)
        await rename(join(stage, source.name), source.target)
        installed.push(source.target)
      }
    } catch (error) {
      await Promise.all(installed.map(path => rm(path, { recursive: true, force: true })))
      throw error
    } finally { await rm(stage, { recursive: true, force: true }) }
  })
}

export function withExpertPackage<T>(id: string, operation: (expert: Expert, catalog: Expert[]) => Promise<T>): Promise<T> {
  return serializeExpertPackages(async () => {
    requireExpertPackageId(id)
    const catalog = await readPackagesExclusive(getDataDir())
    const expert = catalog.find(a => a.id === id)
    if (!expert) throw new Error(`Expert package is unavailable: ${id}`)
    return operation(expert, catalog)
  })
}

export function saveExpertPackage(value: ExpertSave, expected: Expert | null, createRootId?: string): Promise<void> {
  return serializeExpertPackages(async () => {
    await initializeExclusive()
    const entries = await readPackagesExclusive(getDataDir())
    const next = normalizeExpertDefinition({ ...value, id: value?.id ?? randomUUID() }), index = entries.findIndex(item => item.id === next.id)
    if (expected !== null && (!expected || expected.id !== next.id)) throw new Error('Invalid expected Expert definition.')
    if (!isDeepStrictEqual(index < 0 ? null : normalizeExpertDefinition(entries[index]), expected === null ? null : normalizeExpertDefinition(expected))) throw new Error(expertSaveConflict)
    const before = [...entries]
    if (index < 0) entries.push(next)
    else entries[index] = { ...next, directory: entries[index].directory }
    await writePackagesExclusive(entries, before, createRootId)
  })
}

export function deleteExpertPackage(id: string): Promise<void> {
  return serializeExpertPackages(async () => {
    await initializeExclusive()
    const entries = await readPackagesExclusive(getDataDir())
    if (!entries.some(item => item.id === id)) throw new Error('Expert package was not found.')
    await writePackagesExclusive(entries.filter(item => item.id !== id), entries)
  })
}

export function moveExpertPackage(id: string, direction: -1 | 1): Promise<void> {
  return serializeExpertPackages(async () => {
    if (direction !== -1 && direction !== 1) throw new Error('Invalid Expert move.')
    await initializeExclusive()
    const entries = await readPackagesExclusive(getDataDir()), index = entries.findIndex(item => item.id === id)
    if (index < 0) throw new Error('Expert package was not found.')
    const siblings = entries.map((item, position) => ({ item, position })).filter(({ item }) => dirname(item.directory!) === dirname(entries[index].directory!))
    const next = siblings[siblings.findIndex(item => item.position === index) + direction]?.position
    if (next === undefined) return
    const before = [...entries]
    ;[entries[index], entries[next]] = [entries[next], entries[index]]
    await writePackagesExclusive(entries, before)
  })
}
