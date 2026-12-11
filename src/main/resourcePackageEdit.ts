import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { errorDetail, type RecoveryRepairResult } from '@shared/recovery'
import type { PackageFilePreview, PackageFileUpdate } from '@shared/packageFiles'
import { assertUserResourceDirectory } from './bundledDirectories'
import { assertPackageDirectoryAvailable, PackageDirectoryOccupied } from './packageDirectory'
import { readPackageFile, savePackageFile, validatePackageFileUpdate } from './packageFiles'
import type { PreparedResourceConfig } from './resourceConfigWriter'
import { samePath, isSameOrInsideDirectory } from './pathContainment'
import { writeJsonFileAtomic, writeTextFileAtomic } from './atomicJson'
import { shell } from 'electron'
import { renameExclusive } from './renameExclusive'

class ResourceEditConflict extends Error {}

interface PackageMutationWriter<T> {
  assertCurrent(): Promise<void>
  prepare(value: T, revision?: string): PreparedResourceConfig<T>
  publish(prepared: PreparedResourceConfig<T>): Promise<void>
  restore(prepared: PreparedResourceConfig<T>): Promise<void>
}

export interface ResourceOwnerManifest { path: string; before: string; after: string }

interface RemovalRecord {
  ownerManifest?: ResourceOwnerManifest
  version: 0
  operation: 'remove'
  source: string
  target: string
  device: string
  inode: string
  configBefore: string
  configAfter: string
}

interface PublicationRecord {
  ownerManifest?: ResourceOwnerManifest
  version: 0
  operation: 'publish'
  stage: string
  device: string
  inode: string
  entries: { name: string; device: string; inode: string }[]
  configBefore: string
  configAfter: string
}

interface EditRecord {
  ownerManifest?: ResourceOwnerManifest
  version: 0
  source: string
  target: string
  device: string
  inode: string
  file: 'SKILL.md' | 'TOOL.json'
  resolvedBefore: string
  resolvedAfter: string
  contentBefore: string
  contentAfter: string
  configBefore: string
  configAfter: string
}

export const resourceEditJournal = (configPath: string) => `${configPath}.edit`

async function exists(path: string): Promise<boolean> {
  try { await lstat(path); return true }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error }
}

function parseRecord(value: unknown): EditRecord {
  const record = value as EditRecord
  if (!record || record.version !== 0 || !['SKILL.md', 'TOOL.json'].includes(record.file)
    || typeof record.device !== 'string' || typeof record.inode !== 'string'
    || [record.source, record.target, record.resolvedBefore, record.resolvedAfter].some(path => typeof path !== 'string' || !isAbsolute(path))
    || [record.contentBefore, record.contentAfter, record.configBefore, record.configAfter].some(content => typeof content !== 'string')
    || !samePath(dirname(record.source), dirname(record.target)) || record.configBefore === record.configAfter) {
    throw new ResourceEditConflict('Invalid resource edit transaction; recovery files retained.')
  }
  return record
}

async function restoreOwnerManifest(record: { ownerManifest?: ResourceOwnerManifest; source?: string; stage?: string }, committed: boolean): Promise<void> {
  const owner = record.ownerManifest
  if (owner === undefined) return
  const expected = join(dirname(dirname(record.source ?? record.stage!)), 'EXPERT.json')
  if (!owner || owner.path !== expected || typeof owner.before !== 'string' || typeof owner.after !== 'string') throw new ResourceEditConflict('Invalid resource owner manifest.')
  const info = await lstat(owner.path)
  if (!info.isFile() || info.isSymbolicLink()) throw new ResourceEditConflict('Resource owner manifest changed.')
  const current = await readFile(owner.path, 'utf8'), desired = committed ? owner.after : owner.before
  if (current !== owner.before && current !== owner.after) throw new ResourceEditConflict('Resource owner manifest changed; transaction retained.')
  if (current !== desired) await writeTextFileAtomic(owner.path, desired, async () => {
    if (await readFile(owner.path, 'utf8') !== current) throw new ResourceEditConflict('Resource owner manifest changed.')
  })
}

/** Run before discovery. An interrupted edit must never be mistaken for a newly copied package. */
export async function recoverResourcePackageEdit(configPath: string): Promise<void> {
  const journal = resourceEditJournal(configPath)
  if (!await exists(journal)) return
  const raw = JSON.parse(await readFile(journal, 'utf8'))
  if (raw?.operation === 'remove') return recoverRemoval(configPath, journal, raw)
  if (raw?.operation === 'publish') return recoverPublication(configPath, journal, raw)
  const record = parseRecord(raw)
  await assertUserResourceDirectory(record.source)
  await assertUserResourceDirectory(record.target)
  const config = await readFile(configPath, 'utf8')
  if (config !== record.configBefore && config !== record.configAfter) throw new ResourceEditConflict('Resource configuration changed during recovery; edit transaction retained.')
  const committed = config === record.configAfter
  const hasTarget = await exists(record.target)
  const directory = hasTarget ? record.target : record.source
  if (!await exists(directory)) throw new ResourceEditConflict('Resource package is missing; edit transaction retained.')
  const info = await lstat(directory, { bigint: true })
  if (String(info.dev) !== record.device || String(info.ino) !== record.inode) throw new ResourceEditConflict('Resource package changed during edit recovery.')
  if (hasTarget && !samePath(record.source, record.target)) await assertPackageDirectoryAvailable(record.target, record.source)
  const current = await readPackageFile(directory, record.file)
  const expectedPath = hasTarget ? record.resolvedAfter : record.resolvedBefore
  if (!samePath(current.resolvedPath, expectedPath)) {
    throw new ResourceEditConflict('Resource file changed during recovery; edit transaction retained.')
  }
  if (committed) {
    if (!hasTarget) throw new ResourceEditConflict('Committed resource edit is incomplete; transaction retained.')
  } else {
    // Revert our write only. A concurrent file edit belongs to the user, but the
    // confirmed original package can still be returned to its registered path.
    if (current.content === record.contentAfter && current.content !== record.contentBefore) {
      await savePackageFile(directory, record.file, { content: record.contentBefore, revision: current.revision!, resolvedPath: current.resolvedPath })
    }
    if (directory !== record.source) {
      await assertPackageDirectoryAvailable(directory, record.source)
      await rename(directory, record.source)
    }
  }
  await restoreOwnerManifest(record, committed)
  await rm(journal)
}

async function sameIdentity(path: string, identity: { device: string; inode: string }): Promise<boolean> {
  const info = await lstat(path, { bigint: true })
  return String(info.dev) === identity.device && String(info.ino) === identity.inode
}

async function recoverPublication(configPath: string, journal: string, record: PublicationRecord): Promise<void> {
  if (record.version !== 0 || typeof record.stage !== 'string' || !isAbsolute(record.stage)
    || !/^\.anas-publish-[a-f0-9-]{36}$/.test(basename(record.stage))
    || typeof record.device !== 'string' || typeof record.inode !== 'string'
    || typeof record.configBefore !== 'string' || typeof record.configAfter !== 'string' || record.configBefore === record.configAfter
    || !Array.isArray(record.entries) || !record.entries.length || record.entries.some(entry => !entry || typeof entry.name !== 'string'
      || !entry.name || entry.name.startsWith('.') || /[\\/:\0]/.test(entry.name) || typeof entry.device !== 'string' || typeof entry.inode !== 'string')
    || new Set(record.entries.map(entry => entry.name.toLowerCase())).size !== record.entries.length) {
    throw new ResourceEditConflict('Invalid resource publication transaction; recovery files retained.')
  }
  await assertUserResourceDirectory(record.stage)
  const config = await readFile(configPath, 'utf8')
  if (config !== record.configBefore && config !== record.configAfter) throw new ResourceEditConflict('Resource configuration changed during publication recovery.')
  const committed = config === record.configAfter, staged = await exists(record.stage)
  if (staged && !await sameIdentity(record.stage, record)) throw new ResourceEditConflict('Resource staging directory changed during publication recovery.')
  for (const entry of record.entries) {
    const source = join(record.stage, entry.name), target = join(dirname(record.stage), entry.name)
    const hasSource = await exists(source), hasTarget = await exists(target)
    if (committed) {
      if (!hasTarget || !await sameIdentity(target, entry) || hasSource) throw new ResourceEditConflict('Published resource changed during recovery.')
    } else if (hasSource) {
      if (!await sameIdentity(source, entry)) throw new ResourceEditConflict('Staged resource changed during recovery.')
    } else if (hasTarget) {
      if (!staged || !await sameIdentity(target, entry)) throw new ResourceEditConflict('Resource destination changed during publication recovery.')
      renameExclusive(target, source)
    } else if (staged) throw new ResourceEditConflict('Staged resource is missing during publication recovery.')
  }
  if (staged) {
    if (committed) await rmdir(record.stage)
    else await shell.trashItem(record.stage)
  }
  await restoreOwnerManifest(record, committed)
  await rm(journal)
}

/** Stage complete new packages, publish their paths, then commit their host identities once. */
export async function publishResourcePackages<T>(options: {
  root: string
  packages: { name: string; write(directory: string): Promise<void> }[]
  value: T
  writer: PackageMutationWriter<T>
  ownerManifest?: ResourceOwnerManifest
  verify(): Promise<void>
}): Promise<void> {
  const { root, writer, packages } = options
  await assertUserResourceDirectory(root)
  await options.verify()
  await writer.assertCurrent()
  if (!packages.length || packages.some(item => !item.name || item.name.startsWith('.') || /[\\/:\0]/.test(item.name))
    || new Set(packages.map(item => item.name.toLowerCase())).size !== packages.length) throw new Error('Invalid new resource packages.')
  const prepared = writer.prepare(options.value, randomUUID())
  const stage = join(root, `.anas-publish-${randomUUID()}`), journal = resourceEditJournal(prepared.path)
  if (await exists(journal)) throw new Error('An unfinished resource change requires recovery before creating.')
  await mkdir(stage)
  const info = await lstat(stage, { bigint: true })
  const record: PublicationRecord = { version: 0, operation: 'publish', stage, device: String(info.dev), inode: String(info.ino),
    entries: [], configBefore: prepared.before, configAfter: prepared.after, ...(options.ownerManifest ? { ownerManifest: options.ownerManifest } : {}) }
  let journaled = false
  try {
    for (const item of packages) {
      const directory = join(stage, item.name)
      await mkdir(directory)
      await item.write(directory)
      const identity = await lstat(directory, { bigint: true })
      record.entries.push({ name: item.name, device: String(identity.dev), inode: String(identity.ino) })
    }
    await options.verify()
    await writer.assertCurrent()
    await writeJsonFileAtomic(journal, record, async () => {
      if (await exists(journal)) throw new Error('An unfinished resource change requires recovery before creating.')
    })
    journaled = true
    for (const entry of record.entries) {
      await options.verify()
      await writer.assertCurrent()
      if (!await sameIdentity(stage, record) || !await sameIdentity(join(stage, entry.name), entry)) throw new ResourceEditConflict('Staged resource changed before publication.')
      renameExclusive(join(stage, entry.name), join(root, entry.name))
    }
    await options.verify()
    await restoreOwnerManifest(record, true)
    await writer.publish(prepared)
  } catch (error) {
    try {
      if (journaled) await recoverResourcePackageEdit(prepared.path)
      else if (await sameIdentity(stage, record)) await shell.trashItem(stage)
      else throw new ResourceEditConflict('Resource staging directory changed; incomplete files retained.')
    } catch (recovery) { throw new Error(`${String(error)}; ${String(recovery)}`, { cause: error }) }
    throw error
  }
  await recoverResourcePackageEdit(prepared.path)
}

async function recoverRemoval(configPath: string, journal: string, record: RemovalRecord): Promise<void> {
  if (record.version !== 0 || typeof record.source !== 'string' || typeof record.target !== 'string'
    || !isAbsolute(record.source) || !isAbsolute(record.target) || !samePath(dirname(record.source), dirname(dirname(record.target)))
    || basename(record.source) !== basename(record.target) || !/^\.anas-removed-[a-f0-9-]{36}$/.test(basename(dirname(record.target)))
    || typeof record.device !== 'string' || typeof record.inode !== 'string'
    || typeof record.configBefore !== 'string' || typeof record.configAfter !== 'string' || record.configBefore === record.configAfter) {
    throw new ResourceEditConflict('Invalid resource removal transaction; recovery files retained.')
  }
  await assertUserResourceDirectory(record.source)
  await assertUserResourceDirectory(record.target)
  const config = await readFile(configPath, 'utf8')
  if (config !== record.configBefore && config !== record.configAfter) throw new ResourceEditConflict('Resource configuration changed during removal recovery.')
  const committed = config === record.configAfter, staged = await exists(record.target)
  const clearStage = async () => {
    await restoreOwnerManifest(record, committed)
    await rmdir(dirname(record.target)).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error })
    await rm(journal)
  }
  if (!staged && committed) { await clearStage(); return }
  const path = staged ? record.target : record.source
  if (!await exists(path)) throw new ResourceEditConflict('Removed resource is missing; recovery files retained.')
  const info = await lstat(path, { bigint: true })
  if (String(info.dev) !== record.device || String(info.ino) !== record.inode) throw new ResourceEditConflict('Resource package changed during removal recovery.')
  if (committed) await shell.trashItem(record.target)
  else if (staged) {
    if (await exists(record.source)) throw new ResourceEditConflict('Resource destination is occupied during removal recovery.')
    await rename(record.target, record.source)
  }
  await clearStage()
}

/** Hide the package, commit removal of its registration, then recycle the original entry. */
export async function removeResourcePackage<T>(options: { source: string; value: T; writer: PackageMutationWriter<T>; ownerManifest?: ResourceOwnerManifest; verify(): Promise<void> }): Promise<void> {
  const { source, writer } = options
  await assertUserResourceDirectory(source)
  await options.verify()
  await writer.assertCurrent()
  const info = await lstat(source, { bigint: true })
  const prepared = writer.prepare(options.value, randomUUID())
  const record: RemovalRecord = { version: 0, operation: 'remove', source, target: join(dirname(source), `.anas-removed-${randomUUID()}`, basename(source)),
    device: String(info.dev), inode: String(info.ino), configBefore: prepared.before, configAfter: prepared.after, ...(options.ownerManifest ? { ownerManifest: options.ownerManifest } : {}) }
  const journal = resourceEditJournal(prepared.path)
  await writeJsonFileAtomic(journal, record, async () => {
    if (await exists(journal)) throw new Error('An unfinished resource change requires recovery before deleting.')
  })
  try {
    await options.verify()
    await writer.assertCurrent()
    const current = await lstat(source, { bigint: true })
    if (current.dev !== info.dev || current.ino !== info.ino) throw new Error('Resource package changed before deletion.')
    await mkdir(dirname(record.target))
    await rename(source, record.target)
    await options.verify()
    await restoreOwnerManifest(record, true)
    await writer.publish(prepared)
  } catch (error) {
    try { await recoverResourcePackageEdit(prepared.path) }
    catch (recovery) { throw new Error(`${String(error)}; ${String(recovery)}`, { cause: error }) }
    throw error
  }
  try { await recoverResourcePackageEdit(prepared.path) }
  catch (error) {
    // A failed recycle must leave the editor's item available for retry. If the
    // recycle actually completed, retain the committed removal instead.
    if (await exists(record.target)) {
      try {
        await writer.restore(prepared)
        await recoverResourcePackageEdit(prepared.path)
      } catch (recovery) { throw new Error(`${String(error)}; ${String(recovery)}`, { cause: error }) }
    }
    throw error
  }
}

/** Preserve first; an ambiguous journal must not keep the application in a recovery loop. */
export async function repairResourcePackageEdit(configPath: string, preserve: () => Promise<string>): Promise<RecoveryRepairResult> {
  const journal = resourceEditJournal(configPath)
  if (!await exists(journal)) return { repaired: [], unresolved: [], readyToRestart: true }
  const preservationPath = await preserve()
  const original = await readFile(journal, 'utf8')
  try {
    await recoverResourcePackageEdit(configPath)
    return { preservationPath, repaired: [journal], unresolved: [], readyToRestart: true }
  } catch (error) {
    if (!(error instanceof ResourceEditConflict) && !(error instanceof PackageDirectoryOccupied) && !(error instanceof SyntaxError)) throw error
    const retained = join(preservationPath, `${basename(journal)}-${randomUUID()}`)
    await writeFile(retained, original, { flag: 'wx', mode: 0o600 })
    if (await readFile(journal, 'utf8') !== original) throw new Error('Resource edit journal changed during repair.')
    await rm(journal)
    return { preservationPath, repaired: [`${journal} → ${retained}`],
      unresolved: [`${errorDetail(error)} Package files and configuration were retained; inspect the preserved edit before retrying.`], readyToRestart: true }
  }
}

/** Owns file validation, optional directory rename, config commit, and recovery as one operation. */
export async function editResourcePackage<T>(options: {
  source: string
  target: string
  file: EditRecord['file']
  update: PackageFileUpdate
  value: T
  writer: PackageMutationWriter<T>
  ownerManifest?: ResourceOwnerManifest
  verify(): Promise<void>
}): Promise<PackageFilePreview> {
  const { source, target, file, update, writer } = options
  validatePackageFileUpdate(update)
  if (!samePath(dirname(source), dirname(target))) throw new Error('Package edits cannot move between sources.')
  await assertUserResourceDirectory(source)
  await assertUserResourceDirectory(target)
  const original = await readPackageFile(source, file)
  if (!original.editable || original.revision !== update.revision || original.resolvedPath !== update.resolvedPath) {
    throw new Error('The file changed outside the editor. Reload it before saving.')
  }
  await assertPackageDirectoryAvailable(source, target)
  const canonical = await realpath(source)
  const identity = await lstat(source, { bigint: true })
  const destination = identity.isSymbolicLink() ? canonical : target
  const resolvedAfter = isSameOrInsideDirectory(canonical, original.resolvedPath)
    ? join(destination, relative(canonical, original.resolvedPath)) : original.resolvedPath
  await options.verify()
  await writer.assertCurrent()
  const prepared = writer.prepare(options.value, randomUUID())
  const record: EditRecord = { version: 0, source, target, file, resolvedBefore: original.resolvedPath, resolvedAfter,
    device: String(identity.dev), inode: String(identity.ino),
    contentBefore: original.content!, contentAfter: update.content, configBefore: prepared.before, configAfter: prepared.after, ...(options.ownerManifest ? { ownerManifest: options.ownerManifest } : {}) }
  const journal = resourceEditJournal(prepared.path)
  await writeJsonFileAtomic(journal, record, async () => {
    if (await exists(journal)) throw new Error('An unfinished resource edit requires recovery before saving.')
  })
  let saved: PackageFilePreview
  try {
    await options.verify()
    await writer.assertCurrent()
    const current = await lstat(source, { bigint: true })
    if (current.dev !== identity.dev || current.ino !== identity.ino) throw new Error('Resource package changed before saving.')
    if (source !== target) await rename(source, target)
    await options.verify()
    saved = await savePackageFile(target, file, { ...update, resolvedPath: resolvedAfter })
    await options.verify()
    await restoreOwnerManifest(record, true)
    await writer.publish(prepared)
  } catch (error) {
    try { await recoverResourcePackageEdit(prepared.path) }
    catch (recovery) { throw new Error(`${String(error)}; ${String(recovery)}`, { cause: error }) }
    throw error
  }
  // Publication is the save result. Failed housekeeping is retried before the next operation.
  await rm(journal).catch(() => undefined)
  return saved
}
