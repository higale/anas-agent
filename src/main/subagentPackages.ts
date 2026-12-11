import { newResourceKey } from './resourceRegistration'
import { withApplicationDataMutation } from './applicationDataSnapshot'
import { normalizeResourceDirectory, requireResourceName, isResourceId } from '@shared/resourceIdentity'
import { copyPackageContents } from './copyPackageContents'
import { selectWritablePackageRoot, assertPackageDirectoryAvailable, nextAvailableAgentPackageName } from './packageDirectory'
import { randomUUID } from 'node:crypto'
import { cp, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { subagentPresetIds, subagentSaveConflict, normalizeSubagentPackageSettings, serializeSubagentPackageSettings, requireSubagentPackageId, type SubagentPackageSettings, type SubagentRootSummary, type SubagentDirectoryUpdate } from '@shared/subagentPackages'
import type { RawSubagentConfig } from './config/rawAppConfig'
import { normalizeSubagent, rawSubagentFromSave } from './config/subagentConfigMapper'
import { getBundledDataDir, getDataDir } from './config/dataDir'
import { writeJsonFileAtomic } from './atomicJson'
import { assertToolDirectoryTreeIdle } from './toolsStore'
import { assertUserResourceDirectory } from './bundledDirectories'
import { runtimeLog } from './runtimeLogger'
import { errorDetail, type RecoveryRepairResult } from '@shared/recovery'
import { samePath } from './pathContainment'
import { readPackageFile, savePackageFile, packageFileByteLimit, validatePackageJsonSize } from './packageFiles'
import { registerNativePackage, discoverNativePackageSources, portablePackageCapabilities } from './nativeResourceRegistration'
import { defaultCapabilities, parseCapabilities, serializeCapabilities } from '@shared/agentCapabilities'
import { parsePackagePart, type PackageIssueReporter } from '@shared/packageErrors'
import { iconChoiceFromRaw } from '@shared/iconChoice'
import { readPackageCapabilities } from './packageCapabilities'

const configPath = (root: string) => join(root, 'config', 'subagents.json')
const maxSourceEntries = 2048
async function sourceEntries(directory: string) {
  return (await readdir(directory, { withFileTypes: true }))
    .filter(entry => !/^\.recovery-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(entry.name))
}
let tail: Promise<unknown> = Promise.resolve()
export function serializeSubagentPackages<T>(operation: () => Promise<T>): Promise<T> {
  const next = tail.then(() => withApplicationDataMutation(operation)); tail = next.catch(() => undefined); return next
}
export async function packageExists(path: string): Promise<boolean> {
  try { await lstat(path); return true } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error }
}

export async function readSubagentPackage(directory: string, followSourceLinks = false, report?: PackageIssueReporter): Promise<RawSubagentConfig> {
  const text = async (file: string) => {
    const path = followSourceLinks ? await realpath(join(directory, file)) : join(directory, file)
    const info = await lstat(path)
    if (!info.isFile() || info.isSymbolicLink() || info.size > packageFileByteLimit(file)) throw new Error(`Invalid Agent package file: ${path}`)
    return readFile(path, 'utf8')
  }
  const raw = JSON.parse(await text('AGENT.json'))
  if (!raw || raw.version !== 0) throw new Error(`Unsupported Agent manifest: ${directory}`)
  const id = requireSubagentPackageId(raw.id)
  if (report) {
    if (raw.capabilities !== undefined) raw.capabilities = serializeCapabilities(readPackageCapabilities(raw.capabilities, report))
    if (raw.icon_choice !== undefined && !parsePackagePart('icon_choice', () => iconChoiceFromRaw(raw.icon_choice), report)) delete raw.icon_choice
  }
  let prompt = ''
  try { prompt = await text('PROMPT.md') } catch (error) { if (!report) throw error; report('PROMPT.md', error) }
  const result: RawSubagentConfig = { ...raw, id, directory, key: undefined, packageSkillSource: undefined, packageToolSource: undefined,
    expert: undefined, model_config_id: undefined, model_parameter_preset_id: undefined,
    capabilities: raw.capabilities ?? serializeCapabilities(defaultCapabilities), enabled: true, system_prompt: prompt }
  const normalized = rawSubagentFromSave({ ...normalizeSubagent(result, 0), enabled: false }, result)
  return { ...normalized, enabled: true }
}

export async function writeSubagentDefinition(directory: string, agent: RawSubagentConfig): Promise<void> {
  const { directory: _directory, enabled: _enabled, key: _key, packageSkillSource: _skills, packageToolSource: _tools,
    expert: _expert, model_config_id: _model, model_parameter_preset_id: _preset, system_prompt, ...definition } = agent
  requireSubagentPackageId(definition.id)
  normalizeSubagent({ ...agent, enabled: agent.enabled ?? true }, 0)
  if (agent.key !== undefined) definition.capabilities = serializeCapabilities(portablePackageCapabilities(parseCapabilities(agent.capabilities)))
  validatePackageJsonSize('AGENT.json', { ...definition, version: 0 })
  await mkdir(directory, { recursive: true })
  await writeJsonFileAtomic(join(directory, 'AGENT.json'), { ...definition, version: 0 })
  await writeFile(join(directory, 'PROMPT.md'), `${system_prompt?.trim() ?? ''}\n`)
}

export function initializeSubagentPackages(): Promise<void> { return serializeSubagentPackages(initializeExclusive) }
export function readSubagentPackages(root: string): Promise<RawSubagentConfig[]> { return serializeSubagentPackages(() => readPackagesExclusive(root)) }

export function nextSubagentPackageName(rootId: string): Promise<string> {
  return serializeSubagentPackages(async () => {
    await initializeExclusive()
    const catalog = await readCatalogExclusive(getDataDir())
    const targetRoot = await selectWritablePackageRoot(rootId, catalog.roots)
    return nextAvailableAgentPackageName(targetRoot.path, catalog.agents.map(agent => ({ name: agent.id!, directory: agent.directory })), 'custom-agent')
  })
}

export function listSubagentRoots(): Promise<SubagentRootSummary[]> {
  return serializeSubagentPackages(async () => { await initializeExclusive(); return (await readCatalogExclusive(getDataDir())).roots })
}

export async function readSubagentSettings(root = getDataDir()): Promise<SubagentPackageSettings> {
  return (await readSubagentSettingsSnapshot(root)).settings
}

async function readSubagentSettingsSnapshot(root: string) {
  const content = await readFile(configPath(root), 'utf8')
  return { content, settings: normalizeSubagentPackageSettings(JSON.parse(content), true) }
}

async function writeSubagentSettings(root: string, settings: SubagentPackageSettings, before: string): Promise<string> {
  const document = { ...JSON.parse(before), ...serializeSubagentPackageSettings(settings) }
  await writeJsonFileAtomic(configPath(root), document, async () => {
    if (await readFile(configPath(root), 'utf8') !== before) throw new Error(subagentSaveConflict)
  })
  return `${JSON.stringify(document, null, 2)}\n`
}

interface SubagentTransactionRecord {
  version: number; directory: string; hadPackage: boolean; remove: boolean; before: string; after: string
  externalRootId?: string; stageId?: string; previous_directory?: string
  definition_only?: boolean; prepared?: boolean
  prompt_missing?: boolean
}

function externalTransactionSource(record: Partial<SubagentTransactionRecord> | undefined) {
  if (!record || typeof record.before !== 'string' || typeof record.externalRootId !== 'string') return undefined
  try { return normalizeSubagentPackageSettings(JSON.parse(record.before), true).external_directories.find(item => item.id === record.externalRootId) }
  catch { return undefined }
}

async function readSubagentTransaction(root: string, repairing = false) {
  const stage = join(root, 'subagents', '.transaction')
  if (!(await lstat(stage)).isDirectory() || (await lstat(stage)).isSymbolicLink()) throw new Error('Invalid Agent transaction directory.')
  const record = await readFile(join(stage, 'transaction.json'), 'utf8').then(text => {
    const value = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value) ? value as SubagentTransactionRecord : {} as SubagentTransactionRecord
  }).catch(error => {
    if (!repairing) throw error
    return {} as SubagentTransactionRecord
  })
  if (!repairing && (record.version !== 0 || !isResourceId(record.directory)
    || typeof record.hadPackage !== 'boolean' || typeof record.remove !== 'boolean'
    || typeof record.before !== 'string' || typeof record.after !== 'string'
    || record.definition_only !== undefined && (record.definition_only !== true || !record.hadPackage || record.remove || typeof record.prepared !== 'boolean')
    || record.prompt_missing !== undefined && (record.prompt_missing !== true || !record.definition_only)
    || record.previous_directory !== undefined && (!record.hadPackage || record.remove || !isResourceId(record.previous_directory)))) throw new Error('Invalid Agent transaction.')
  let parent = join(root, 'subagents'), payload = stage
  if (record.externalRootId !== undefined) {
    if (resolve(root) !== resolve(getDataDir())) throw new Error('Recover external Agent transactions in the original data directory before backup or restore.')
    requireSubagentPackageId(record.externalRootId)
    requireSubagentPackageId(record.stageId)
    const source = externalTransactionSource(record)
    if (!source || !isAbsolute(source.path)) throw new Error('Invalid external Agent transaction source.')
    parent = source.path
    // Require the original volume/directory before touching retained transaction files.
    if (await realpath(parent) !== parent) throw new Error('External Agent transaction directory changed.')
    payload = join(parent, `.anas-subagent-${record.stageId}`)
  }
  if (!repairing && await packageExists(payload)) {
    const info = await lstat(payload)
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Invalid Agent recovery payload directory.')
  }
  const target = isResourceId(record.directory) ? join(parent, record.directory) : undefined
  const originalName = isResourceId(record.previous_directory) ? record.previous_directory : record.directory
  const original = isResourceId(originalName) ? join(parent, originalName) : undefined
  return { stage, record, parent, payload, target, original, previous: join(payload, 'previous'), incoming: join(payload, 'incoming') }
}

/** The config file is the commit marker. A retained transaction rolls back before any catalog read. */
async function recover(root: string): Promise<void> {
  const stage = join(root, 'subagents', '.transaction')
  if (!await packageExists(stage)) return
  if (!(await lstat(stage)).isDirectory() || (await lstat(stage)).isSymbolicLink()) throw new Error('Invalid Agent transaction directory.')
  if (!await packageExists(join(stage, 'transaction.json'))) {
    if (await packageExists(join(stage, 'previous'))) throw new Error('Agent recovery record is missing; retained files need repair.')
    await rm(stage, { recursive: true }); return
  }
  const transaction = await readSubagentTransaction(root)
  const { record, parent, payload, previous, incoming } = transaction
  const target = transaction.target!, original = transaction.original!
  // No active files are touched until both definition snapshots are complete.
  if (record.definition_only && !record.prepared) {
    if (payload !== stage) await rm(payload, { recursive: true, force: true })
    await rm(stage, { recursive: true }); return
  }
  const current = await readFile(configPath(root), 'utf8')
  if (current !== record.before && current !== record.after) throw new Error('Agent settings changed during transaction recovery.')
  const retainPublished = async () => {
    // Published packages can acquire edits from external editors or directory sync.
    // Move the complete package outside disposable staging before rolling back.
    const retained = join(parent, `.recovery-${randomUUID()}`)
    await rename(target, retained)
    runtimeLog('warn', 'recovery', 'Rolled back an uncommitted Agent package; published files retained.', { path: target, retained })
  }
  const verifyActivePackage = async (directory: string, label: string, excluded = [directory]) => {
    if (!await packageExists(directory)) throw new Error(`${label} Agent package is missing; recovery files retained.`)
    const agent = await recoverableSubagentPackage(directory)
    if (!agent) throw new Error(`${label} Agent package is invalid; recovery files retained.`)
    const occupiedIds = await otherSubagentIds(root, parent, excluded)
    if (occupiedIds.has(agent.id!.toLowerCase())) throw new Error(`${label} Agent ID is duplicated; recovery files retained.`)
  }
  if (current === record.after && !record.remove) {
    await verifyActivePackage(target, 'Committed')
  } else if (current === record.after && await packageExists(target)) {
    await verifyActivePackage(target, 'Recreated')
  }
  if (current !== record.after) {
    if (record.definition_only) {
      await restoreSubagentDefinitions(root, transaction, false)
    } else {
      // The old directory is never deleted before the settings commit.
      if (await packageExists(previous)) {
        await verifyActivePackage(previous, 'Retained', [target])
        // Case-only renames can address the same directory through both spellings.
        if (original !== target) await assertPackageDirectoryAvailable(target, original)
        if (await packageExists(target)) {
          if (await packageExists(incoming)) throw new Error('Conflicting Agent recovery directories.')
          await retainPublished()
        }
        await rename(previous, original)
      } else if (record.hadPackage) {
        await verifyActivePackage(original, 'Original')
      } else if (!record.hadPackage && !await packageExists(incoming) && await packageExists(target)) {
        await retainPublished()
      }
    }
  }
  if (payload !== stage) await rm(payload, { recursive: true, force: true })
  await rm(stage, { recursive: true })
}

const subagentDefinitionFiles = ['AGENT.json', 'PROMPT.md'] as const
class SubagentDefinitionRecoveryConflict extends Error {}

/** Replace definitions only; package resources always stay in their original directory. */
async function restoreSubagentDefinitions(root: string, transaction: Awaited<ReturnType<typeof readSubagentTransaction>>, committed: boolean, repairing = false): Promise<void> {
  const { previous, incoming, original, target, parent } = transaction
  const conflict = (message: string): never => { throw new SubagentDefinitionRecoveryConflict(message) }
  if (!original || !target) conflict('Invalid Agent definition recovery paths.')
  const prior = await recoverableSubagentPackage(previous), published = await recoverableSubagentPackage(incoming)
  if (!prior || !published) conflict('Retained Agent definitions are incomplete; recovery files retained.')
  const originalExists = await packageExists(original!), targetExists = await packageExists(target!)
  if (!samePath(original!, target!) && originalExists && targetExists) conflict('Conflicting Agent recovery directories.')
  const active = committed ? target! : targetExists ? target! : original!
  if (!await packageExists(active)) conflict('Original Agent resources are missing; recovery files retained.')
  const info = await lstat(active)
  if (!info.isDirectory() || info.isSymbolicLink()) conflict('Invalid Agent recovery directory.')
  const desired = committed ? incoming : previous, desiredAgent = committed ? published! : prior!
  const occupied = await otherSubagentIds(root, parent, [original!, target!])
  if (occupied.has(desiredAgent.id!.toLowerCase())) conflict('Restored Agent ID is duplicated; recovery files retained.')
  const repairDamaged = repairing && !await recoverableSubagentPackage(active, false)
  // Check both files before replacing either. An external valid edit remains authoritative.
  const files = await Promise.all(subagentDefinitionFiles.map(async file => {
    const missing = file === 'PROMPT.md' && transaction.record.prompt_missing === true
    if (missing && await packageExists(join(previous, file))) conflict('Unexpected retained Agent prompt; recovery files retained.')
    const before = missing ? undefined : await readFile(join(previous, file), 'utf8'), after = await readFile(join(incoming, file), 'utf8')
    const exists = await packageExists(join(active, file))
    if (!exists) {
      if (!missing && !repairDamaged) conflict('Agent definition is missing; recovery files retained.')
      return { file, content: committed ? after : before, current: undefined }
    }
    const info = await lstat(join(active, file))
    if (!info.isFile() || info.isSymbolicLink()) conflict('Invalid Agent recovery definition file.')
    const current = await readPackageFile(active, file)
    if (current.kind !== 'text' || !samePath(current.resolvedPath, join(active, file))) conflict('Invalid Agent recovery definition file.')
    if (!repairDamaged && current.content !== before && current.content !== after) conflict('Agent definition changed during recovery; files retained.')
    return { file, content: committed ? after : before, current }
  }))
  for (const { file, content, current } of files) {
    if (content === undefined) {
      if (current) {
        const latest = await readPackageFile(active, file)
        if (latest.revision !== current.revision || latest.resolvedPath !== current.resolvedPath) conflict('Agent definition changed during recovery; files retained.')
        await rm(join(active, file))
      }
    } else if (!current) await cp(join(desired, file), join(active, file), { errorOnExist: true, force: false })
    else if (current.content !== content) await savePackageFile(active, file, { content, revision: current.revision!, resolvedPath: current.resolvedPath })
  }
  if (!committed && active !== original) {
    await assertPackageDirectoryAvailable(active, original!)
    await rename(active, original!)
  }
}

async function recoverableSubagentPackage(directory: string, partial = true): Promise<RawSubagentConfig | undefined> {
  try {
    const info = await lstat(directory)
    if (!info.isDirectory() || info.isSymbolicLink()) return undefined
    const agent = await readSubagentPackage(directory, false, partial ? () => {} : undefined)
    return agent.preset ? undefined : agent
  } catch { return undefined }
}

async function otherSubagentIds(root: string, parent: string, excluded: readonly string[]): Promise<Set<string>> {
  const ids = new Set<string>()
  const system = join(getBundledDataDir(), 'subagents')
  for (const entry of await readdir(system, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || !entry.isDirectory()) continue
    const agent = await readSubagentPackage(join(system, entry.name))
    ids.add(agent.id!.toLowerCase())
  }
  for (const entry of await sourceEntries(parent)) {
    const path = join(parent, entry.name)
    if (!isResourceId(entry.name) || samePath(parent, join(root, 'subagents')) && entry.name === '_system'
      || excluded.some(candidate => samePath(candidate, path))) continue
    const agent = await recoverableSubagentPackage(path)
    if (agent) ids.add(agent.id!.toLowerCase())
  }
  return ids
}

/** Manual recovery preserves first, salvages whole packages, then isolates the blocking journal. */
export function repairSubagentTransaction(root: string, preserve: () => Promise<string>): Promise<RecoveryRepairResult> {
  return serializeSubagentPackages(async () => {
    const parent = join(root, 'subagents'), stage = join(parent, '.transaction')
    if (!await packageExists(stage)) return { repaired: [], unresolved: [] }
    if (!samePath(await realpath(parent), parent)) throw new Error('Cannot repair Agent transactions through a linked directory.')
    const preservationPath = await preserve()
    const repaired: string[] = [], unresolved: string[] = []
    let transaction: Awaited<ReturnType<typeof readSubagentTransaction>> | undefined
    try { transaction = await readSubagentTransaction(root, true) }
    catch (error) { unresolved.push(errorDetail(error)) }
    try {
      if (transaction && await packageExists(transaction.payload)) {
        const info = await lstat(transaction.payload)
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Invalid Agent recovery payload directory.')
      }
      if (transaction && !transaction.record.definition_only && await packageExists(transaction.previous) && !await recoverableSubagentPackage(transaction.previous)) {
        throw new Error('Retained Agent package is incomplete; preserved files need manual inspection.')
      }
      await recover(root)
      repaired.push('subagents/.transaction')
    } catch (error) {
      const detail = errorDetail(error)
      if (!unresolved.includes(detail)) unresolved.push(detail)
      const retain = async (path: string, directory: string) => {
        const retained = join(directory, `.recovery-${randomUUID()}`)
        await rename(path, retained)
        repaired.push(`${path} → ${retained}`)
        runtimeLog('warn', 'recovery', 'Agent recovery files retained for manual inspection.', { path, retained })
      }
      if (transaction) {
        const { record, payload, previous, target } = transaction
        const payloadInfo = await lstat(payload).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return undefined })
        const previousPackage = payloadInfo?.isDirectory() && !payloadInfo.isSymbolicLink() ? await recoverableSubagentPackage(previous) : undefined
        const original = transaction.original ?? (previousPackage ? join(transaction.parent, previousPackage.id!) : undefined)
        const before = await readFile(configPath(root), 'utf8')
        const current = normalizeSubagentPackageSettings(JSON.parse(before), true)
        const committed = typeof record.after === 'string' && before === record.after
        if (record.definition_only && record.prepared) {
          try {
            await restoreSubagentDefinitions(root, transaction, committed, true)
            repaired.push(committed ? target! : original!)
          } catch (reason) {
            // Failed writes remain retryable. Unverifiable content is retained and
            // isolated by the existing recovery path instead of overwriting it.
            if (!(reason instanceof SubagentDefinitionRecoveryConflict)) throw reason
            unresolved.push(errorDetail(reason))
          }
        }
        const involved = (committed ? [target, original] : [original, target]).filter((path): path is string => !!path)
          .filter((path, index, paths) => !paths.slice(0, index).some(previous => samePath(previous, path)))
        const seen = await otherSubagentIds(root, transaction.parent, involved)
        let keptCommittedTarget = false
        for (const path of involved) {
          if (!await packageExists(path)) continue
          const agent = await recoverableSubagentPackage(path)
          if (!agent || seen.has(agent.id!.toLowerCase())) await retain(path, transaction.parent)
          else {
            seen.add(agent.id!.toLowerCase())
            if (committed && target && samePath(path, target)) keptCommittedTarget = true
          }
        }
        if (!record.definition_only && !(committed && record.remove === true) && !keptCommittedTarget && previousPackage && original
          && !await packageExists(original) && !seen.has(previousPackage.id!.toLowerCase())) {
          const prior = (() => { try { return normalizeSubagentPackageSettings(JSON.parse(record.before), true) } catch { return undefined } })()
          const registration = prior?.packages.find(item => item.sourceId === (record.externalRootId ?? 'user') && item.relativePath === basename(original))
          if (registration && !current.packages.some(item => item.key === registration.key)) {
            current.packages.push(registration)
            if (prior!.disabled.includes(registration.key)) current.disabled.push(registration.key)
            await writeJsonFileAtomic(configPath(root), serializeSubagentPackageSettings(current), async () => {
              if (await readFile(configPath(root), 'utf8') !== before) throw new Error('Agent settings changed during repair.')
            })
          }
          await rename(previous, original)
          repaired.push(original)
        }
        // Keep external recovery material on its own volume, outside the source entry limit.
        if (payload !== stage && await packageExists(payload)) await retain(payload, transaction.parent)
      } else {
        // A damaged record never authorizes touching an external payload. Remove only
        // an unavailable source that still matches the safely identifiable old reference.
        const info = await lstat(stage)
        const raw = info.isSymbolicLink() ? undefined : await readFile(join(stage, 'transaction.json'), 'utf8')
          .then(text => JSON.parse(text) as Partial<SubagentTransactionRecord>).catch(() => undefined)
        const source = externalTransactionSource(raw)
        if (source) {
          const available = await Promise.all([realpath(source.path), lstat(source.path)])
            .then(([path, info]) => path === source.path && info.isDirectory() && !info.isSymbolicLink()).catch(() => false)
          if (!available) {
            const before = await readFile(configPath(root), 'utf8'), current = normalizeSubagentPackageSettings(JSON.parse(before), true)
            if (current.external_directories.some(item => item.id === source.id && item.path === source.path)) {
              await writeJsonFileAtomic(configPath(root), serializeSubagentPackageSettings({ ...current, external_directories: current.external_directories.filter(item => item.id !== source.id || item.path !== source.path) }), async () => {
                if (await readFile(configPath(root), 'utf8') !== before) throw new Error('Agent settings changed during repair.')
              })
              unresolved.push(`External Agent reference removed; source and recovery files retained: ${source.path}`)
            }
          }
        }
      }
      if (await packageExists(stage)) await retain(stage, parent)
    }
    try {
      await readCatalogExclusive(root)
      return { preservationPath, repaired, unresolved, readyToRestart: true }
    } catch (error) {
      unresolved.push(errorDetail(error))
      return { preservationPath, repaired, unresolved, readyToRestart: false }
    }
  })
}

async function initializeExclusive(): Promise<void> {
  const root = getDataDir()
  await mkdir(join(root, 'config'), { recursive: true })
  await mkdir(join(root, 'subagents'), { recursive: true })
  if (!await packageExists(configPath(root))) {
    await cp(configPath(getBundledDataDir()), configPath(root), { errorOnExist: true, force: false })
  }
  await recover(root)
}

function validateSystemAgent(agent: RawSubagentConfig, name: string): void {
  if (!subagentPresetIds.some(id => id === name) || agent.id !== name || agent.preset !== name) {
    throw new Error(`Invalid built-in Agent identity: ${name}`)
  }
}

async function readPackagesExclusive(root: string): Promise<RawSubagentConfig[]> {
  return (await readCatalogExclusive(root)).agents
}

async function readCatalogExclusive(root: string): Promise<{ agents: RawSubagentConfig[]; roots: SubagentRootSummary[]; settings: SubagentPackageSettings; content: string }> {
  await recover(root)
  const { settings, content } = await readSubagentSettingsSnapshot(root), directory = join(root, 'subagents')
  const before = JSON.stringify(settings.packages)
  const result: RawSubagentConfig[] = []
  const ids = new Set<string>()
  const roots: SubagentRootSummary[] = [
    { id: 'system', name: 'System', path: join(getBundledDataDir(), 'subagents'), kind: 'system', available: true, agentIds: [], errors: [] },
    ...(resolve(root) === resolve(getBundledDataDir()) ? [] : [
      { id: 'user', name: 'User', path: directory, kind: 'user' as const, available: true, agentIds: [], errors: [] }
    ]),
    ...settings.external_directories.map(item => ({ ...item, kind: 'external' as const, available: true, agentIds: [], errors: [] }))
  ]
  const paths: string[] = []
  for (const source of roots) {
    try {
      if (!isAbsolute(source.path)) throw new Error('Agent directory path must be absolute.')
      if (source.kind === 'external') await assertUserResourceDirectory(source.path)
      const info = await lstat(source.path).catch(error => {
        if (source.kind === 'user' && error.code === 'ENOENT') return undefined
        throw error
      })
      if (!info) continue
      if (!info.isDirectory() || info.isSymbolicLink()) { source.issue = 'not_directory'; throw new Error('Agent root must be a regular directory.') }
      const canonical = await realpath(source.path)
      if (source.kind === 'external' && canonical !== source.path) throw new Error('Agent directory changed; remove and add this source again.')
      if (source.kind === 'external' && paths.some(path => pathsOverlap(path, canonical))) throw new Error('Agent directory overlaps another source.')
      paths.push(canonical)
      const entries = await sourceEntries(source.path)
      if (entries.length > maxSourceEntries) throw new Error('Too many Agent packages.')
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith('.') || source.kind === 'user' && entry.name === '_system') continue
        // External roots may also contain documentation or other unrelated files.
        if (source.kind === 'external' && (!entry.isDirectory() || !await packageExists(join(source.path, entry.name, 'AGENT.json')))) continue
        try {
          requireSubagentPackageId(entry.name)
          if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error(`Invalid Agent directory: ${entry.name}`)
          const issues: { path: string; message: string }[] = []
          const report: PackageIssueReporter | undefined = source.kind === 'system' ? undefined : (resource, error) => {
            const file = ['PROMPT.md', 'skills', 'tools'].includes(resource) ? resource : 'AGENT.json'
            issues.push({ path: join(source.path, entry.name, file), message: `${resource}: ${String(error)}` })
          }
          const agent = await readSubagentPackage(join(canonical, entry.name), false, report), id = agent.id!
          if (source.kind === 'system') validateSystemAgent(agent, entry.name)
          else if (agent.preset) throw new Error('User packages cannot declare a built-in Agent preset.')
          if (ids.has(id.toLowerCase())) throw new Error(`Duplicate Agent ID: ${id}`)
          const registration = registerNativePackage(settings.packages, source.id, entry.name)
          const sources = await discoverNativePackageSources(registration, agent.directory!, false, report)
          const defaults = parseCapabilities(agent.capabilities)
          const binding = source.kind === 'system' ? undefined : registration.settings
          const capabilities = binding?.capabilities === undefined ? serializeCapabilities(defaults)
            : report ? serializeCapabilities(readPackageCapabilities(binding.capabilities, (resource, error) => {
              issues.push({ path: configPath(root), message: `${resource}: ${String(error)}` })
            })) : binding.capabilities
          const configured: RawSubagentConfig = { ...agent, key: registration.key, packageSkillSource: sources.packageSkillSource, packageToolSource: sources.packageToolSource,
            ...(binding?.model_config_id === undefined ? {} : { model_config_id: binding.model_config_id as string }),
            ...(binding?.model_parameter_preset_id === undefined ? {} : { model_parameter_preset_id: binding.model_parameter_preset_id as string | null }),
            ...(binding?.expert === undefined ? {} : { expert: binding.expert }), capabilities, enabled: !settings.disabled.includes(registration.key) }
          normalizeSubagent(configured, result.length)
          ids.add(id.toLowerCase()); source.agentIds.push(id)
          result.push(configured)
          source.errors.push(...issues.map(issue => ({ ...issue, packageId: id })))
        } catch (error) {
          // User package failures remain visible without hiding independent packages;
          // bundled definitions stay strict.
          if (source.kind === 'system') throw error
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
  let committedContent = content
  if (resolve(root) !== resolve(getBundledDataDir()) && JSON.stringify(settings.packages) !== before) {
    committedContent = await writeSubagentSettings(root, settings, content)
  }
  return { agents: result.sort((a, b) => rank(a.key!) - rank(b.key!)), roots, settings, content: committedContent }
}

function pathsOverlap(a: string, b: string): boolean {
  const contains = (parent: string, child: string) => { const path = relative(parent, child); return !path || path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path) }
  return contains(a, b) || contains(b, a)
}

export function addExternalSubagentDirectory(path: string): Promise<void> {
  return serializeSubagentPackages(async () => {
    await initializeExclusive()
    const canonical = await realpath(path)
    await assertUserResourceDirectory(path)
    if (!(await lstat(canonical)).isDirectory()) throw new Error('Selected Agent root is not a directory.')
    if (await packageExists(join(canonical, 'AGENT.json'))) throw new Error('Select the parent directory containing Agent packages, or import this package.')
    const { settings, content } = await readSubagentSettingsSnapshot(getDataDir())
    const paths = [join(getDataDir(), 'subagents'), ...settings.external_directories.map(item => item.path)]
    for (const existing of paths) {
      if (pathsOverlap(await realpath(existing).catch(() => resolve(existing)), canonical)) throw new Error('Agent directory is already managed or overlaps another source.')
    }
    settings.external_directories.push({ id: newResourceKey(settings.external_directories.map(item => ({ key: item.id }))), name: requireResourceName(basename(canonical)), path: canonical })
    await writeSubagentSettings(getDataDir(), settings, content)
  })
}

export function updateExternalSubagentDirectory(id: string, update: SubagentDirectoryUpdate): Promise<void> {
  return serializeSubagentPackages(async () => {
    await initializeExclusive()
    const { settings, content } = await readSubagentSettingsSnapshot(getDataDir()), items = settings.external_directories
    const index = items.findIndex(item => item.id === id)
    if (index < 0) throw new Error('External Agent directory was not found.')
    if ('name' in update) {
      if (update.id !== id) throw new Error('Resource registration keys cannot be changed.')
      items[index] = normalizeResourceDirectory({ ...items[index], ...update })
    }
    else if ('remove' in update && update.remove === true) items.splice(index, 1)
    else if ('direction' in update && (update.direction === -1 || update.direction === 1)) {
      const next = index + update.direction
      if (next >= 0 && next < items.length) items.splice(next, 0, ...items.splice(index, 1))
    } else throw new Error('Invalid Agent directory update.')
    await writeSubagentSettings(getDataDir(), settings, content)
  })
}

/** Used by the existing config mutation queue; at most one package changes per operation. */
export async function writeSubagentPackages(agents: RawSubagentConfig[], expected?: readonly RawSubagentConfig[], createSource?: { id: string; path: string }): Promise<RawSubagentConfig[]> {
  return serializeSubagentPackages(async () => {
    await initializeExclusive()
    const root = getDataDir()
    const { agents: existing, roots, settings, content: before } = await readCatalogExclusive(root)
    const editDefinition = (agent: RawSubagentConfig) => {
      const { packageSkillSource: _skills, packageToolSource: _tools, ...value } = agent
      return value
    }
    if (expected && JSON.stringify(existing.map(editDefinition)) !== JSON.stringify(expected.map(editDefinition))) throw new Error(subagentSaveConflict)
    const next = agents.map(agent => ({ ...agent, id: requireSubagentPackageId(agent.id) }))
    if (new Set(next.map(a => a.id.toLowerCase())).size !== next.length) throw new Error('Duplicate Agent package.')
    const shape = (agent: RawSubagentConfig) => {
      const { directory: _path, enabled: _enabled, ...value } = editDefinition(agent)
      return JSON.stringify(value)
    }
    const samePackage = (a: RawSubagentConfig, b: RawSubagentConfig) => a.id === b.id || Boolean(a.directory && a.directory === b.directory)
    const removed = existing.filter(a => !next.some(b => samePackage(a, b)))
    const changed = next.filter(a => { const old = existing.find(b => samePackage(a, b)); return !old || shape(old) !== shape(a) })
    if (removed.length + changed.length > 1) throw new Error('Change one Agent package at a time.')
    if (removed.some(a => a.preset)) throw new Error('Built-in subagents cannot be deleted.')
    for (const agent of next) {
      const old = existing.find(a => samePackage(a, agent))
      if (old?.preset) {
        if (shape(old) !== shape(agent)) throw new Error('Built-in Agent definitions are read-only.')
        normalizeSubagent(agent, 0)
      } else if (agent.preset) throw new Error('User packages cannot declare a built-in Agent preset.')
    }
    // Offline external packages retain their order and enabled state through unrelated edits.
    const updatedSettings = () => {
      const unseen = (key: string) => !existing.some(item => item.key === key)
      return { ...settings, order: [...next.map(item => item.key!), ...settings.order.filter(unseen)],
        disabled: [...next.filter(item => !item.enabled).map(item => item.key!), ...settings.disabled.filter(unseen)] }
    }
    const agent = removed[0] ?? changed[0]
    if (!agent || agent.preset) {
      await writeSubagentSettings(root, updatedSettings(), before)
      return next
    }
    const old = existing.find(a => samePackage(a, agent))
    const original = old?.directory
    const folder = old && (removed.length || old.id === agent.id) ? basename(original!) : requireSubagentPackageId(agent.id)
    const targetRoot = await selectWritablePackageRoot(old ? roots.find(source => source.agentIds.includes(old.id!))?.id : createSource?.id, roots)
    if (!old && (!createSource || typeof createSource.path !== 'string' || !samePath(createSource.path, targetRoot.path))) throw new Error(subagentSaveConflict)
    const target = join(targetRoot.path, folder)
    if (original && original !== target) await assertPackageDirectoryAvailable(original, target)
    const external = targetRoot.kind === 'external' ? targetRoot : undefined
    const registration = old ? settings.packages.find(item => item.key === old.key)! : registerNativePackage(settings.packages, targetRoot.id, folder)
    if (agent.key !== undefined && agent.key !== registration.key) throw new Error('Resource registration keys cannot be changed.')
    agent.key = registration.key
    if (removed.length) settings.packages = settings.packages.filter(item => item !== registration)
    else {
      registration.relativePath = folder
      registration.settings = { capabilities: agent.capabilities, ...(agent.expert === undefined ? {} : { expert: agent.expert }),
        ...(agent.model_config_id === undefined ? {} : { model_config_id: agent.model_config_id }),
        ...(agent.model_parameter_preset_id === undefined ? {} : { model_parameter_preset_id: agent.model_parameter_preset_id }) }
    }
    const updated = updatedSettings()
    normalizeSubagentPackageSettings(updated)
    const originalDefinition = old ? await readSubagentPackage(original!, false, () => {}) : undefined
    const portable = { ...agent, key: undefined, capabilities: originalDefinition?.capabilities ?? serializeCapabilities(defaultCapabilities) }
    if (!old && await packageExists(target)) throw new Error('Agent directory already exists.')
    if (!old && (await sourceEntries(targetRoot.path)).length >= maxSourceEntries) throw new Error(`Agent directory cannot exceed ${maxSourceEntries} entries.`)
    if (original && original !== target) await assertPackageDirectoryAvailable(original, target)
    const stage = join(root, 'subagents', '.transaction')
    assertToolDirectoryTreeIdle(original ?? target)
    await mkdir(stage)
    const stageId = external ? randomUUID() : undefined
    const payload = external ? join(external.path, `.anas-subagent-${stageId}`) : stage
    // A unique commit ID distinguishes a definition-only edit from an uncommitted transaction.
    const document = { ...serializeSubagentPackageSettings(updated), revision: randomUUID() }
    const after = `${JSON.stringify(document, null, 2)}\n`
    const definitionOnly = !!old && !removed.length
    const record: SubagentTransactionRecord = { version: 0, directory: folder, hadPackage: !!old, remove: !!removed.length, before, after,
      ...(original && original !== target ? { previous_directory: basename(original) } : {}),
      ...(external ? { externalRootId: external.id, stageId } : {}),
      ...(definitionOnly ? { definition_only: true, prepared: false } : {}) }
    try {
      // Write recovery metadata before creating a staging directory on the external volume.
      await writeJsonFileAtomic(join(stage, 'transaction.json'), record)
      if (external) await mkdir(payload)
      const originals = definitionOnly ? await Promise.all(subagentDefinitionFiles.map(async name => ({ name,
        preview: await readPackageFile(original!, name).catch(error => {
          if (name !== 'PROMPT.md' || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
          return undefined
        }) }))) : []
      if (originals.some(({ name, preview }) => preview && (preview.kind !== 'text' || !samePath(preview.resolvedPath, join(original!, name))))) throw new Error(subagentSaveConflict)
      if (originals.some(file => file.name === 'PROMPT.md' && !file.preview)) record.prompt_missing = true
      if (!removed.length) {
        await writeSubagentDefinition(join(payload, 'incoming'), portable)
        if (definitionOnly) {
          await mkdir(join(payload, 'previous'))
          for (const file of originals) if (file.preview) await writeFile(join(payload, 'previous', file.name), file.preview.content!)
        }
      }
      if (await readFile(configPath(root), 'utf8') !== before) throw new Error(subagentSaveConflict)
      if (old && JSON.stringify(await readSubagentPackage(original!, false, () => {})) !== JSON.stringify(originalDefinition)) throw new Error(subagentSaveConflict)
      assertToolDirectoryTreeIdle(original ?? target)
      if (definitionOnly) {
        await writeJsonFileAtomic(join(stage, 'transaction.json'), { ...record, prepared: true })
        for (const { name, preview } of originals) {
          if (!preview) await cp(join(payload, 'incoming', name), join(original!, name), { errorOnExist: true, force: false })
          else await savePackageFile(original!, name, {
            content: await readFile(join(payload, 'incoming', name), 'utf8'), revision: preview.revision!, resolvedPath: preview.resolvedPath
          })
        }
        if (original !== target) {
          await assertPackageDirectoryAvailable(original!, target)
          await rename(original!, target)
        }
      } else {
        if (old) await rename(original!, join(payload, 'previous'))
        if (!removed.length) {
          await assertPackageDirectoryAvailable(join(payload, 'incoming'), target)
          await rename(join(payload, 'incoming'), target)
        }
      }
      await writeJsonFileAtomic(configPath(root), document, async () => {
        if (await readFile(configPath(root), 'utf8') !== before) throw new Error(subagentSaveConflict)
      })
      await recover(root)
      return readPackagesExclusive(root)
    } catch (error) {
      if (await packageExists(join(stage, 'transaction.json'))) await recover(root)
      else await rm(stage, { recursive: true })
      throw error
    }
  })
}

export async function findSubagentPackage(id: string): Promise<RawSubagentConfig> {
  requireSubagentPackageId(id)
  const agent = (await readSubagentPackages(getDataDir())).find(a => a.id === id)
  if (!agent) throw new Error(`Agent package is unavailable: ${id}`)
  if (resolve(await realpath(agent.directory!)) !== resolve(agent.directory!)) throw new Error('Agent package directory is linked.')
  return agent
}

export async function findSubagentRegistration(key: string): Promise<RawSubagentConfig> {
  const agent = (await readSubagentPackages(getDataDir())).find(item => item.key === key)
  if (!agent) throw new Error('Agent package registration is unavailable.')
  return agent
}

export function withSubagentRegistration<T>(key: string, operation: (agent: RawSubagentConfig) => Promise<T>): Promise<T> {
  return serializeSubagentPackages(async () => {
    const agent = (await readPackagesExclusive(getDataDir())).find(item => item.key === key)
    if (!agent) throw new Error('Agent package registration is unavailable.')
    return operation(agent)
  })
}

export async function importSubagentPackages(sourcePaths: readonly string[], source: { id: string; path: string }): Promise<string[]> {
  return serializeSubagentPackages(async () => {
    if (!Array.isArray(sourcePaths) || !sourcePaths.length || sourcePaths.some(path => typeof path !== 'string' || !path.trim())) throw new Error('Select at least one Agent package directory.')
    await initializeExclusive()
    const { agents: current, roots } = await readCatalogExclusive(getDataDir())
    const destination = (await selectWritablePackageRoot(source?.id, roots)).path
    if (typeof source?.path !== 'string' || !samePath(source.path, destination)) throw new Error(subagentSaveConflict)
    if ((await sourceEntries(destination)).length + sourcePaths.length > maxSourceEntries) throw new Error(`Import would exceed the limit of ${maxSourceEntries} Agent directory entries.`)
    const ids = new Set(current.map(agent => agent.id!.toLowerCase()))
    const sources: { path: string; id: string; name: string; target: string }[] = []
    for (const path of sourcePaths) {
      try {
        const canonical = await realpath(path)
        const overlap = relative(canonical, destination)
        if (!overlap || overlap !== '..' && !overlap.startsWith(`..${sep}`) && !isAbsolute(overlap)) throw new Error('Import an Agent package, not its destination or an ancestor.')
        const agent = await readSubagentPackage(canonical, true)
        if (agent.preset) throw new Error('Imported Agent packages cannot replace a built-in Agent.')
        const name = agent.name!
        const id = agent.id!
        if (ids.has(id.toLowerCase())) throw new Error(`Agent ID already exists: ${id}`)
        const target = join(destination, id)
        if (await packageExists(target)) throw new Error(`Agent directory already exists: ${target}`)
        ids.add(id.toLowerCase())
        sources.push({ path: canonical, id: agent.id!, name, target })
      } catch (error) { throw new Error(`${path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }) }
    }
    const stage = join(destination, `.import-${randomUUID()}`)
    const installed: string[] = []
    await mkdir(stage)
    try {
      // Prepare the complete Agent batch before publishing.
      for (const source of sources) {
        let bytes = 0, count = 0
        const incoming = join(stage, source.id)
        try {
          await mkdir(incoming)
          await copyPackageContents(source.path, incoming, ({ info, depth }) => {
            if (depth > 24) throw new Error('Agent package is too deep.')
            bytes += info.size
            if (++count > 10000 || bytes > 128 * 1024 * 1024) throw new Error('Agent package exceeds import limits.')
          })
          const staged = await readSubagentPackage(incoming)
          if (staged.id !== source.id || staged.name !== source.name) throw new Error('Agent identity changed during import.')
        } catch (error) { throw new Error(`${source.path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }) }
      }
      for (const source of sources) {
        if (await packageExists(source.target)) throw new Error(`Agent directory already exists: ${source.target}`)
        await rename(join(stage, source.id), source.target)
        installed.push(source.target)
      }
    } catch (error) {
      await Promise.all(installed.map(path => rm(path, { recursive: true, force: true })))
      throw error
    } finally { await rm(stage, { recursive: true, force: true }) }
    return sources.map(source => source.id)
  })
}

export function withSubagentPackage<T>(id: string, operation: (agent: RawSubagentConfig) => Promise<T>): Promise<T> {
  return serializeSubagentPackages(async () => {
    requireSubagentPackageId(id)
    const agent = (await readPackagesExclusive(getDataDir())).find(a => a.id === id)
    if (!agent) throw new Error(`Agent package is unavailable: ${id}`)
    return operation(agent)
  })
}
