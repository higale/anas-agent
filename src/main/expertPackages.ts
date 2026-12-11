import { recoverResourcePackageEdit } from './resourcePackageEdit'
import { expertPackageCapabilities } from './expertCapabilities'
import { newResourceKey } from './resourceRegistration'
import { withApplicationDataMutation } from './applicationDataSnapshot'
import { normalizeResourceDirectory, requireResourceName } from '@shared/resourceIdentity'
import { copyPackageContents } from './copyPackageContents'
import { selectWritablePackageRoot, assertPackageDirectoryAvailable, nextAvailableAgentPackageName, renamePackageDirectory } from './packageDirectory'
import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { cp, lstat, mkdir, readFile, readdir, realpath, rename, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { expertSaveConflict, normalizeExpertPackageSettings, serializeExpertPackageSettings, requireExpertPackageId, type ExpertPackageSettings, type ExpertRootSummary, type ExpertDirectoryUpdate, type ExpertPackageSource } from '@shared/expertPackages'
import { validateExpert, serializeExpert, emptyExpertCapabilities, expertEditDefinition, expertAdditionalPrompt, type Expert, type ExpertSave } from '@shared/expert'
import { isResourceId } from '@shared/resourceIdentity'
import { parseResourceDirectories } from './resourceDirectories'
import { getBundledDataDir, getDataDir } from './config/dataDir'
import { writeJsonFileAtomic, writeTextFileAtomic } from './atomicJson'
import { assertToolDirectoryTreeIdle } from './toolsStore'
import { assertUserResourceDirectory } from './bundledDirectories'
import { samePath } from './pathContainment'
import { errorDetail, type RecoveryRepairResult } from '@shared/recovery'
import { registerNativePackage, discoverNativePackageSources } from './nativeResourceRegistration'
import { serializeCapabilities } from '@shared/agentCapabilities'
import { packageFileByteLimit, validatePackageJsonSize } from './packageFiles'
import { registerExpertMcp, expertMcpRuntimeServer, expertMcpsPath, readExpertMcpsFile } from './expertMcpConfiguration'
import { parseExpertMcps, parseExpertMcpDocument, expertMcpsDocument } from '@shared/expertMcp'
import { mcpConfigKey, mcpConnectionUnchanged } from './config/mcpServerConfigMapper'
import { parseMcpToolCatalog, type McpToolCatalog } from '@shared/mcpCatalog'
import { parsePackageEntries, parsePackagePart, type PackageIssueReporter } from '@shared/packageErrors'
import { expertExternalReferences } from '@shared/expertResources'
import { iconChoiceFromRaw } from '@shared/iconChoice'
import { readPackageCapabilities } from './packageCapabilities'

const configPath = (root: string) => join(root, 'config', 'experts.json')
const maxSourceEntries = 2048
async function sourceEntries(directory: string) {
  return (await readdir(directory, { withFileTypes: true }))
    .filter(entry => !/^\.recovery-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(entry.name))
}
let tail: Promise<unknown> = Promise.resolve()
export function serializeExpertPackages<T>(operation: () => Promise<T>): Promise<T> {
  const next = tail.then(() => withApplicationDataMutation(operation)); tail = next.catch(() => undefined); return next
}
export async function packageExists(path: string): Promise<boolean> {
  try { await lstat(path); return true } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error }
}

export async function readExpertPackage(directory: string, followSourceLinks = false, report?: PackageIssueReporter): Promise<Expert> {
  const path = followSourceLinks ? await realpath(join(directory, 'EXPERT.json')) : join(directory, 'EXPERT.json')
  const expert = await readExpertManifest(path, report)
  let mcpServers: Expert['mcpServers'] = []
  try {
    const mcps = await readExpertMcpsFile(directory, followSourceLinks)
    mcpServers = mcps === null ? [] : parseExpertMcps(mcps, report)
  } catch (error) { if (!report) throw error; report('mcps/mcps.json', error) }
  return { ...expert, mcpServers, directory }
}

async function readExpertManifest(path: string, report?: PackageIssueReporter): Promise<Expert> {
  const info = await lstat(path)
  // Retained transaction files and resolved import links can have another filename.
  if (!info.isFile() || info.isSymbolicLink() || info.size > packageFileByteLimit('EXPERT.json')) throw new Error(`Invalid Expert package file: ${path}`)
  return parseExpertManifest(await readFile(path, 'utf8'), path, report)
}

export function parseExpertManifest(content: string, path: string, report?: PackageIssueReporter): Expert {
  const raw = JSON.parse(content)
  if (!raw || raw.version !== 0) throw new Error(`Unsupported Expert manifest: ${path}`)
  requireExpertPackageId(raw.id)
  if (report) {
    if (raw.capabilities !== undefined) raw.capabilities = serializeCapabilities(readPackageCapabilities(raw.capabilities, report, true))
    if (raw.external_references !== undefined) raw.external_references = parsePackageEntries(raw.external_references, expertExternalReferences, 'external_references', report, 256)
    if (raw.icon_choice !== undefined && !parsePackagePart('icon_choice', () => iconChoiceFromRaw(raw.icon_choice), report)) delete raw.icon_choice
    if (raw.additional_prompt !== undefined) raw.additional_prompt = parsePackagePart('additional_prompt', () => expertAdditionalPrompt(raw.additional_prompt), report)
  }
  return normalizeExpertDefinition({ ...raw, key: undefined, packageSkillSource: undefined, packageToolSource: undefined,
    mcp_servers: undefined,
    skill_directories: undefined, tool_directories: undefined, capabilities: raw.capabilities ?? serializeCapabilities(emptyExpertCapabilities()), defaultLoadMode: undefined, enabled: true }, true)
}

export function normalizeExpertDefinition(value: unknown, stored = false): Expert {
  const [expert] = validateExpert([value], stored)
  return { ...expert, skillDirectories: parseResourceDirectories(expert.skillDirectories ?? []),
    toolDirectories: parseResourceDirectories(expert.toolDirectories ?? []) }
}

function expertDocument(expert: Expert) {
  const { enabled: _enabled, defaultLoadMode: _defaultLoadMode, directory: _directory, key: _key, packageSkillSource: _skills, packageToolSource: _tools,
    capabilities: _capabilities, mcp_servers: _mcps, ...definition } = serializeExpert([normalizeExpertDefinition(expert)])[0]
  requireExpertPackageId(expert.id)
  const document = { ...definition, version: 0, capabilities: _capabilities }
  validatePackageJsonSize('EXPERT.json', document)
  return document
}

export function initializeExpertPackages(): Promise<void> { return serializeExpertPackages(initializeExclusive) }
export function readExpertPackages(root: string): Promise<Expert[]> { return serializeExpertPackages(() => readPackagesExclusive(root)) }

export function nextExpertPackageName(rootId: string): Promise<string> {
  return serializeExpertPackages(async () => {
    await initializeExclusive()
    const catalog = await readCatalogExclusive(getDataDir())
    const targetRoot = await selectWritablePackageRoot(rootId, catalog.roots)
    return nextAvailableAgentPackageName(targetRoot.path, catalog.experts.map(item => ({ name: item.id, directory: item.directory })), 'custom-expert')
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
  return { content, settings: normalizeExpertPackageSettings(content === undefined ? { version: 0 } : JSON.parse(content), true) }
}

async function assertExpertSettingsUnchanged(root: string, before: string | undefined): Promise<void> {
  const current = await readFile(configPath(root), 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return undefined })
  if (before === undefined || current !== before) throw new Error(expertSaveConflict)
}

async function writeExpertSettings(root: string, settings: ExpertPackageSettings, before: string | undefined): Promise<string> {
  const document = { ...(before === undefined ? {} : JSON.parse(before)), ...serializeExpertPackageSettings(settings) }
  await writeJsonFileAtomic(configPath(root), document, () => assertExpertSettingsUnchanged(root, before))
  return `${JSON.stringify(document, null, 2)}\n`
}

async function replaceExpertMcps(directory: string, content: string | null, before: string | null): Promise<void> {
  const unchanged = async () => { if (await readExpertMcpsFile(directory) !== before) throw new Error(expertSaveConflict) }
  await unchanged()
  if (content === null) { if (before !== null) await rm(expertMcpsPath(directory)); return }
  await writeTextFileAtomic(expertMcpsPath(directory), content, unchanged)
}

/** Update the visible services while retaining invalid rows and untouched cached tool entries. */
function updatedExpertMcps(before: string | null, previous: NonNullable<Expert['mcpServers']>, next: NonNullable<Expert['mcpServers']>): string | null {
  const desired = expertMcpsDocument(next)
  if (before === null) return desired.mcp_servers.length ? `${JSON.stringify(desired, null, 2)}\n` : null
  const { document, entries } = parseExpertMcpDocument(before, () => {})
  if (JSON.stringify(expertMcpsDocument(entries.map(item => item.server))) !== JSON.stringify(expertMcpsDocument(previous))) throw new Error(expertSaveConflict)
  if (document.mcp_servers !== undefined && !Array.isArray(document.mcp_servers)) throw new Error('Repair the mcp_servers list in mcps/mcps.json before editing services.')
  const replacements = next.map((server, index) => {
    const prior = previous.find(item => server.key ? item.key === server.key : item.id === server.id)
    const source = prior && entries.find(item => item.server.id === prior.id)
    const raw = source ? document.mcp_servers[source.index] : undefined
    const result = { ...raw, ...desired.mcp_servers[index] }
    if (source && JSON.stringify(source.server.tools) === JSON.stringify(server.tools)) {
      if (Object.hasOwn(raw, 'tools')) result.tools = raw.tools
      else delete result.tools
    } else if (server.tools === undefined) delete result.tools
    return result
  })
  const positions = new Set(entries.map(item => item.index))
  document.mcp_servers = (document.mcp_servers ?? []).flatMap((item: unknown, index: number) =>
    positions.has(index) ? replacements.length ? [replacements.shift()!] : [] : [item])
  document.mcp_servers.push(...replacements)
  validatePackageJsonSize('mcps.json', document)
  const content = `${JSON.stringify(document, null, 2)}\n`
  // A retained duplicate must not replace or shadow the service the user just edited.
  if (JSON.stringify(expertMcpsDocument(parseExpertMcps(content, () => {}))) !== JSON.stringify(desired)) {
    throw new Error('Conflicting MCP entries remain in mcps/mcps.json; edit the file before changing these services.')
  }
  return content
}

async function recoverExpertMcps(transaction: Awaited<ReturnType<typeof readExpertTransaction>>, committed: boolean): Promise<void> {
  const { record, directory, renamedDirectory } = transaction
  if (!record.manifest_only || !record.mcps) return
  const target = committed ? renamedDirectory ?? directory : directory
  const current = await readExpertMcpsFile(target)
  const expected = committed ? record.mcps.after : record.mcps.before
  if (current === expected) return
  if (committed || current !== record.mcps.after) throw new Error('Expert MCP configuration changed during recovery; retained files need repair.')
  await replaceExpertMcps(target, expected, current)
}

async function readExpertTransaction(root: string) {
  const stage = join(root, 'experts', '.transaction')
  if (!(await lstat(stage)).isDirectory() || (await lstat(stage)).isSymbolicLink()) throw new Error('Invalid Expert transaction directory.')
  const record = JSON.parse(await readFile(join(stage, 'transaction.json'), 'utf8')) as {
    version: number; directory: string; original_id: string; hadPackage: boolean; remove: boolean; manifest_only: boolean; manifest_after: string;
    before: string; after: string; externalRootId?: string; stageId?: string; renamed_directory?: string; mcps?: { before: string | null; after: string | null }
  }
  if (record.version !== 0 || !isResourceId(record.original_id) || !isResourceId(record.directory)
    || typeof record.hadPackage !== 'boolean' || typeof record.remove !== 'boolean'
    || record.manifest_only !== (record.hadPackage && !record.remove) || typeof record.manifest_after !== 'string'
    || typeof record.before !== 'string' || typeof record.after !== 'string'
    || record.renamed_directory !== undefined && (!record.manifest_only || !isResourceId(record.renamed_directory))) throw new Error('Invalid Expert transaction.')
  if (record.mcps !== undefined) {
    if (!record.mcps || record.remove || [record.mcps.before, record.mcps.after].some(value => value !== null && typeof value !== 'string')) throw new Error('Invalid Expert MCP transaction.')
    for (const value of [record.mcps.before, record.mcps.after]) if (value !== null) parseExpertMcps(value, () => {})
  }
  let parent = join(root, 'experts'), payload = stage
  if (record.externalRootId !== undefined) {
    if (resolve(root) !== resolve(getDataDir())) throw new Error('Recover external Expert transactions in the original data directory before backup or restore.')
    requireExpertPackageId(record.externalRootId)
    requireExpertPackageId(record.stageId)
    const source = normalizeExpertPackageSettings(JSON.parse(record.before), true).external_directories.find(item => item.id === record.externalRootId)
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
  if (!renamedDirectory || !await packageExists(renamedDirectory)) return
  if (!await packageExists(previous) || (await lstat(renamedDirectory)).isSymbolicLink()
    || await readFile(join(renamedDirectory, 'EXPERT.json'), 'utf8') !== record.manifest_after) {
    throw new Error('Renamed Expert package changed during recovery; retained files need repair.')
  }
  await assertPackageDirectoryAvailable(renamedDirectory, directory)
  await rename(renamedDirectory, directory)
}

async function conflictingExpertDirectories(original: string, renamed: string): Promise<boolean> {
  return await packageExists(original) && await packageExists(renamed)
    && await realpath(original) !== await realpath(renamed)
}

/** A rescued original at the published path keeps its host identity and choices. */
async function registerRecoveredExpertLocation(root: string, transaction: Awaited<ReturnType<typeof readExpertTransaction>>, target: string, keepExisting: boolean): Promise<void> {
  const { record, renamedDirectory } = transaction
  if (!renamedDirectory || record.remove) return
  const previous = normalizeExpertPackageSettings(JSON.parse(record.before), true).packages
    .find(item => item.sourceId === (record.externalRootId ?? 'user') && samePath(item.relativePath, record.directory))
  if (!previous) return
  const { settings, content } = await readExpertSettingsSnapshot(root)
  const current = settings.packages.find(item => item.key === previous.key)
  if (!current || samePath(current.relativePath, basename(renamedDirectory))) return
  if (current.sourceId !== previous.sourceId || !samePath(current.relativePath, previous.relativePath)) throw new Error('Expert registration changed during repair.')
  if (keepExisting && await readFile(target, 'utf8') !== record.manifest_after) return
  if (settings.packages.some(item => item !== current && item.sourceId === current.sourceId && samePath(item.relativePath, basename(renamedDirectory)))) {
    throw new Error('Expert recovery location already has an independent registration.')
  }
  current.relativePath = basename(renamedDirectory)
  await writeExpertSettings(root, settings, content)
}

async function discardExpertTransaction({ stage, payload }: Awaited<ReturnType<typeof readExpertTransaction>>): Promise<void> {
  if (await packageExists(payload) && (await readdir(payload)).some(name => name.startsWith('retained-manifest-') || name.startsWith('retained-mcps-'))) {
    throw new Error('Preserved Expert manifests or MCP files need manual transaction isolation.')
  }
  if (payload !== stage) await rm(payload, { recursive: true, force: true })
  await rm(stage, { recursive: true })
}

async function readableExpertManifest(path: string): Promise<Expert | undefined> {
  try { return await readExpertManifest(path) }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code && code !== 'ENOENT') throw error
    return undefined
  }
}

async function expertRecoveryDirectory(directory: string): Promise<boolean> {
  const info = await lstat(directory).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return undefined })
  if (!info) return false
  if (!info.isDirectory() || info.isSymbolicLink() || !samePath(await realpath(directory), directory)) throw new Error('Expert recovery destination changed.')
  return true
}

async function ensureExpertRecoveryPayload(transaction: Awaited<ReturnType<typeof readExpertTransaction>>): Promise<void> {
  if (await expertRecoveryDirectory(transaction.payload)) return
  // External payload cleanup can finish before journal cleanup. Recreate only
  // this validated staging path, never a replaced directory or link.
  if (transaction.payload === transaction.stage || !await expertRecoveryDirectory(dirname(transaction.payload))) throw new Error('Expert recovery directory is missing.')
  await mkdir(transaction.payload)
  if (!await expertRecoveryDirectory(transaction.payload)) throw new Error('Expert recovery destination changed.')
}

async function expertMcpRepairSnapshot(directory: string): Promise<{ content: string | null; damaged?: { path: string; info: Stats } }> {
  const inspect = (path: string) => lstat(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return undefined })
  const parent = join(directory, 'mcps'), parentInfo = await inspect(parent)
  if (!parentInfo) return { content: null }
  if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink()) return { content: null, damaged: { path: parent, info: parentInfo } }
  const path = expertMcpsPath(directory), info = await inspect(path)
  if (!info) return { content: null }
  if (!info.isFile() || info.isSymbolicLink() || info.size > packageFileByteLimit(path)) return { content: null, damaged: { path, info } }
  const content = await readExpertMcpsFile(directory)
  if (content === null) throw new Error('Expert MCP file changed during repair.')
  try { parseExpertMcps(content, () => {}); return { content } }
  catch { return { content, damaged: { path, info } } }
}

async function repairExpertMcps(transaction: Awaited<ReturnType<typeof readExpertTransaction>>, directory: string, keepExisting: boolean, published: boolean): Promise<boolean> {
  const { record } = transaction
  if (!record.mcps || record.remove) return false
  if (!await expertRecoveryDirectory(directory)) throw new Error('Expert recovery destination changed.')
  const snapshot = await expertMcpRepairSnapshot(directory)
  let current = snapshot.content
  const desired = published ? record.mcps.after : record.mcps.before
  if (!snapshot.damaged && current !== null && (keepExisting || current !== record.mcps.before && current !== record.mcps.after)) return false
  if (snapshot.damaged) {
    await ensureExpertRecoveryPayload(transaction)
    const latest = await expertMcpRepairSnapshot(directory), previous = snapshot.damaged, next = latest.damaged
    if (!next || next.path !== previous.path || latest.content !== snapshot.content
      || next.info.dev !== previous.info.dev || next.info.ino !== previous.info.ino
      || next.info.size !== previous.info.size || next.info.mtimeMs !== previous.info.mtimeMs) throw new Error('Expert MCP file changed during repair.')
    await rename(previous.path, join(transaction.payload, `retained-mcps-${randomUUID()}`))
    current = null
  }
  if (current !== desired) await replaceExpertMcps(directory, desired, current)
  return Boolean(snapshot.damaged) || current !== desired
}

async function occupiedExpertIds(root: string, directory: string, transaction: { stage: string; payload: string }): Promise<Set<string>> {
  // Use the ordinary catalog's source and invalid-package rules without reentering recovery.
  const catalog = await readCatalogExclusive(root, transaction)
  return new Set([...catalog.duplicateIds, ...catalog.experts.filter(expert => !samePath(expert.directory!, directory)).map(expert => expert.id.toLowerCase())])
}

async function validateRetainedExpert(root: string, transaction: Awaited<ReturnType<typeof readExpertTransaction>>): Promise<void> {
  const { record, payload, previous, renamedDirectory, directory } = transaction
  if (!await expertRecoveryDirectory(payload) || !record.manifest_only && !await expertRecoveryDirectory(previous)) {
    throw new Error('Retained Expert package is missing; recovery files retained.')
  }
  const original = record.manifest_only ? await readExpertManifest(previous, () => {}) : await readExpertPackage(previous, false, () => {})
  if (original.id !== record.original_id) throw new Error('Retained Expert identity does not match the transaction.')
  if ((await occupiedExpertIds(root, renamedDirectory ?? directory, transaction)).has(original.id.toLowerCase())) {
    throw new Error('Retained Expert ID is duplicated; recovery files retained.')
  }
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
  if (current !== record.after && await packageExists(previous)) await validateRetainedExpert(root, transaction)
  if (transaction.renamedDirectory && current !== record.after
    && await packageExists(previous) && !await packageExists(incoming)
    && await conflictingExpertDirectories(transaction.directory, transaction.renamedDirectory)) {
    throw new Error('Conflicting Expert rename directories; recovery files retained.')
  }
  if (transaction.renamedDirectory && current !== record.after && await packageExists(previous)
    && !await packageExists(incoming) && await packageExists(transaction.renamedDirectory)) {
    if (mode !== 'abort' && current !== record.before) throw new Error('Expert settings changed during transaction recovery.')
    await restoreExpertDirectory(transaction)
  }
  const target = current === record.after ? transaction.publishedTarget : transaction.target
  const hasPrevious = await packageExists(previous), hasTarget = await packageExists(target), hasIncoming = await packageExists(incoming)
  if (current === record.after && !record.remove && !hasTarget) throw new Error('Committed Expert package is missing; recovery files retained.')
  if (current === record.after && !record.remove) {
    const directory = transaction.renamedDirectory ?? transaction.directory
    if (!await expertRecoveryDirectory(directory)) throw new Error('Committed Expert package is missing; recovery files retained.')
    const expert = await readableExpertManifest(join(directory, 'EXPERT.json'))
    if (!expert) throw new Error('Committed Expert package is invalid; recovery files retained.')
    if ((await occupiedExpertIds(root, directory, transaction)).has(expert.id.toLowerCase())) throw new Error('Committed Expert ID is duplicated; recovery files retained.')
  }
  // No original has been moved (or rollback finished); discard only our unpublished staging files.
  if (current !== record.after && !hasPrevious && (record.hadPackage ? hasTarget : hasIncoming || !hasTarget)) {
    await discardExpertTransaction(transaction)
    return
  }
  // A live save knows its commit result. Restart recovery has only the marker.
  if (mode !== 'abort' && current !== record.before && current !== record.after) throw new Error('Expert settings changed during transaction recovery.')
  await recoverExpertMcps(transaction, current === record.after)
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
      const mcps = entries.includes('mcps') ? await readdir(join(target, 'mcps')) : []
      if (!entries.includes('EXPERT.json') || entries.some(name => !['EXPERT.json', 'mcps'].includes(name))
        || mcps.some(name => name !== 'mcps.json') || await readExpertMcpsFile(target) !== (record.mcps?.after ?? null)
        || (await lstat(target)).isSymbolicLink()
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
      let recoverable: { transaction: Awaited<ReturnType<typeof readExpertTransaction>>; target: string; definition?: Expert; keepExisting?: boolean; retainManifest?: boolean; committed?: boolean } | undefined
      try {
        const transaction = await readExpertTransaction(root)
        const { record, previous, renamedDirectory, directory } = transaction
        const current = await readFile(configPath(root), 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return undefined })
        const committed = current === record.after
        if (committed && !record.remove) {
          const publishedDirectory = renamedDirectory ?? directory
          if (!await expertRecoveryDirectory(publishedDirectory)) throw new Error('Published Expert directory is missing; retained files need manual inspection.')
          const target = join(publishedDirectory, 'EXPERT.json')
          const existing = await readableExpertManifest(target)
          if (existing) {
            // A valid independent package is never overwritten or unreferenced.
            recoverable = { transaction, target, keepExisting: true, committed: true }
          } else {
            const definition = parseExpertManifest(record.manifest_after, join(stage, 'transaction.json'))
            recoverable = (await occupiedExpertIds(root, publishedDirectory, transaction)).has(definition.id.toLowerCase())
              ? { transaction, target, keepExisting: true, committed: true }
              : { transaction, target, definition, retainManifest: await packageExists(target), committed: true }
          }
        } else if (!committed && record.hadPackage) {
          const moved = renamedDirectory !== undefined && directory !== renamedDirectory
          const hasRenamedDirectory = moved && await packageExists(renamedDirectory)
          const target = hasRenamedDirectory ? transaction.publishedTarget : transaction.target
          const ambiguous = hasRenamedDirectory && await conflictingExpertDirectories(directory, renamedDirectory)
          if (!await expertRecoveryDirectory(record.manifest_only ? dirname(target) : dirname(directory))) throw new Error('Expert recovery destination is missing.')
          const existing = record.manifest_only ? await readableExpertManifest(target)
            : await packageExists(target) && await expertRecoveryDirectory(target) ? await readableExpertManifest(join(target, 'EXPERT.json')) : undefined
          if (existing) recoverable = { transaction, target, keepExisting: true }
          else if (await packageExists(previous)) {
            await validateRetainedExpert(root, transaction)
            if (ambiguous) throw new Error('Conflicting Expert rename directories; retained files need manual inspection.')
            const occupied = await packageExists(target)
            if (!occupied || record.manifest_only) recoverable = { transaction, target, retainManifest: occupied }
          }
        }
      } catch (salvageError) {
        const detail = errorDetail(salvageError)
        if (!unresolved.includes(detail)) unresolved.push(detail)
      }
      if (recoverable) {
        const { transaction, target, definition, keepExisting, retainManifest, committed } = recoverable
        let retainedManifest: string | undefined
        if (retainManifest) {
          if (committed) await assertExpertSettingsUnchanged(root, transaction.record.after)
          await ensureExpertRecoveryPayload(transaction)
          if (await readableExpertManifest(target)) throw new Error('Expert recovery destination changed.')
          retainedManifest = join(transaction.payload, `retained-manifest-${randomUUID()}`)
          await rename(target, retainedManifest)
        }
        if (definition) await writeJsonFileAtomic(target, JSON.parse(transaction.record.manifest_after), async () => {
          if (!samePath(await realpath(dirname(target)), dirname(target)) || await packageExists(target)) throw new Error('Expert recovery destination changed.')
          if (committed) {
            await assertExpertSettingsUnchanged(root, transaction.record.after)
            if ((await occupiedExpertIds(root, dirname(target), transaction)).has(definition.id.toLowerCase())) throw new Error('Expert recovery ID is occupied.')
          }
        })
        else if (!keepExisting) {
          await validateRetainedExpert(root, transaction)
          if (await packageExists(target)) throw new Error('Expert recovery destination changed.')
          await rename(transaction.previous, target)
        }
        await registerRecoveredExpertLocation(root, transaction, target, !!keepExisting)
        const directory = basename(target) === 'EXPERT.json' ? dirname(target) : target
        const mcpsRepaired = await repairExpertMcps(transaction, directory, !!keepExisting,
          !!committed || !!keepExisting && transaction.renamedDirectory !== undefined && samePath(directory, transaction.renamedDirectory))
        const retainedMcps = await readdir(transaction.payload).then(names => names.filter(name => name.startsWith('retained-mcps-')))
          .catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return [] })
        let retainedPayload = transaction.payload
        if (transaction.payload !== stage && await packageExists(transaction.payload)) {
          retainedPayload = join(dirname(transaction.payload), `.recovery-${randomUUID()}`)
          await rename(transaction.payload, retainedPayload)
        }
        const retained = join(root, 'experts', `.recovery-${randomUUID()}`)
        try { await rename(stage, retained) }
        catch (error) {
          if (retainedPayload !== transaction.payload) throw new Error(`${errorDetail(error)}; External Expert recovery files retained: ${retainedPayload}`, { cause: error })
          throw error
        }
        const repaired = [target, `experts/.transaction → ${retained}`]
        if (mcpsRepaired) repaired.push(expertMcpsPath(directory))
        for (const name of retainedMcps) repaired.push(`Expert MCP files retained: ${join(transaction.payload === stage ? retained : retainedPayload, name)}`)
        if (retainedManifest) repaired.push(`Expert manifest retained: ${join(transaction.payload === stage ? retained : retainedPayload, basename(retainedManifest))}`)
        if (transaction.payload !== stage) repaired.push(`External recovery files retained: ${retainedPayload}`)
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
  await recoverResourcePackageEdit(configPath(root))
  await recover(root)
}

async function readPackagesExclusive(root: string): Promise<Expert[]> {
  return (await readCatalogExclusive(root)).experts
}

async function readCatalogExclusive(root: string, recovery?: { stage: string; payload: string }) {
  if (!recovery) { await recoverResourcePackageEdit(configPath(root)); await recover(root) }
  const { settings, content } = await readExpertSettingsSnapshot(root), directory = join(root, 'experts')
  const previousRegistrations = JSON.stringify(settings.packages)
  const result: Expert[] = []
  const ids = new Set<string>()
  const duplicateIds = new Set<string>()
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
      const entries = (await sourceEntries(source.path))
        .filter(entry => !recovery || ![recovery.stage, recovery.payload].some(path => samePath(path, join(source.path, entry.name))))
      if (entries.length > maxSourceEntries) throw new Error('Too many Expert packages.')
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith('.')) continue
        const registered = settings.packages.some(item => item.sourceId === source.id && samePath(item.relativePath, entry.name))
        if (!registered && (!entry.isDirectory() || !await packageExists(join(source.path, entry.name, 'EXPERT.json')))) continue
        try {
          requireExpertPackageId(entry.name)
          if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error(`Invalid Expert directory: ${entry.name}`)
          const issues: { path: string; message: string }[] = []
          const report: PackageIssueReporter = (resource, error) => {
            const file = resource.startsWith('mcps/mcps.json') ? 'mcps/mcps.json' : resource === 'skills' || resource === 'tools' ? resource : 'EXPERT.json'
            issues.push({ path: join(source.path, entry.name, file), message: `${resource}: ${String(error)}` })
          }
          const expert = await readExpertPackage(join(canonical, entry.name), false, report), id = expert.id!
          if (ids.has(id.toLowerCase())) { duplicateIds.add(id.toLowerCase()); throw new Error(`Duplicate Expert ID: ${id}`) }
          const registration = registerNativePackage(settings.packages, source.id, entry.name)
          const sources = await discoverNativePackageSources(registration, expert.directory!, true, report)
          const capabilities = expertPackageCapabilities(expert, registration, true)
          const configured = { ...expert, ...sources, ...(issues.length ? { loadErrors: issues } : {}), key: registration.key, capabilities,
            ...(expert.mcpServers === undefined ? {} : { mcpServers: registerExpertMcp(expert, registration) }), enabled: !settings.disabled.includes(registration.key), ...(settings.default_modes?.[registration.key] === undefined ? {} : { defaultLoadMode: settings.default_modes[registration.key] }) }
          validateExpert([...result, configured])
          ids.add(id.toLowerCase()); source.expertIds.push(id)
          result.push(configured)
          source.errors.push(...issues.map(issue => ({ ...issue, packageId: id })))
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
  let committedContent = content
  if (!recovery && JSON.stringify(settings.packages) !== previousRegistrations) {
    committedContent = await writeExpertSettings(root, settings, content)
  }
  return { experts: result.sort((a, b) => rank(a.key!) - rank(b.key!)), roots, settings, content: committedContent, duplicateIds }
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
    settings.external_directories.push({ id: newResourceKey(settings.external_directories.map(item => ({ key: item.id }))), name: requireResourceName(basename(canonical)), path: canonical })
    await writeExpertSettings(root, settings, before)
  })
}

export function updateExternalExpertDirectory(id: string, update: ExpertDirectoryUpdate): Promise<void> {
  return serializeExpertPackages(async () => {
    await initializeExclusive()
    const root = getDataDir(), { settings, content: before } = await readExpertSettingsSnapshot(root), items = settings.external_directories
    const index = items.findIndex(item => item.id === id)
    if (index < 0) throw new Error('External Expert directory was not found.')
    if ('name' in update) {
      if (update.id !== id) throw new Error('Resource registration keys cannot be changed.')
      items[index] = normalizeResourceDirectory({ ...items[index], ...update })
    }
    else if ('remove' in update && update.remove === true) {
      const { stopExpertPlugins } = await import('./plugins/expertPlugins')
      for (const registration of settings.packages.filter(item => item.sourceId === id)) await stopExpertPlugins(registration.key)
      items.splice(index, 1)
    }
    else if ('direction' in update && (update.direction === -1 || update.direction === 1)) {
      const next = index + update.direction
      if (next >= 0 && next < items.length) items.splice(next, 0, ...items.splice(index, 1))
    } else throw new Error('Invalid Expert directory update.')
    await writeExpertSettings(root, settings, before)
  })
}

/** A single manifest mutation commits with its host settings and preserves package contents. */
async function selectExpectedExpertRoot(source: ExpertPackageSource | undefined, roots: readonly ExpertRootSummary[]) {
  const current = await selectWritablePackageRoot(source?.id, roots)
  if (typeof source?.path !== 'string' || !samePath(current.path, source.path)) throw new Error(expertSaveConflict)
  return current
}

async function writePackagesExclusive(experts: Expert[], expected: readonly Expert[], createSource?: ExpertPackageSource): Promise<Expert[]> {
  await initializeExclusive()
  const root = getDataDir()
  // Catalog choices, the next document and the commit baseline must share one read.
  const { experts: existing, roots, settings, content: before } = await readCatalogExclusive(root)
  if (before === undefined || JSON.stringify(existing.map(expertEditDefinition)) !== JSON.stringify(expected.map(expertEditDefinition))) throw new Error(expertSaveConflict)
  const next = experts
  const shape = (expert: Expert) => {
    return expertEditDefinition({ ...expert, enabled: true, defaultLoadMode: 'release', directory: undefined })
  }
  const samePackage = (a: Expert, b: Expert) => a.id === b.id || Boolean(a.directory && a.directory === b.directory)
  const removed = existing.filter(a => !next.some(b => samePackage(a, b)))
  const changed = next.filter(a => { const old = existing.find(b => samePackage(a, b)); return !old || shape(old) !== shape(a) })
  if (removed.length + changed.length > 1) throw new Error('Change one Expert package at a time.')
  validateExpert(next)
  for (const previous of existing) {
    const current = next.find(item => samePackage(previous, item))
    if (!current || current.id !== previous.id || previous.enabled && !current.enabled) {
      const { assertExpertPluginsIdle, stopExpertPlugins } = await import('./plugins/expertPlugins')
      await assertExpertPluginsIdle(previous.key!)
      await stopExpertPlugins(previous.key!)
    }
  }
  // Offline external packages retain their order and default modes through unrelated edits.
  const expert = removed[0] ?? changed[0]
  if (!expert) {
    const unseen = (key: string) => !existing.some(item => item.key === key)
    const updated = { ...settings, order: [...next.map(item => item.key!), ...settings.order.filter(unseen)],
      disabled: [...next.filter(item => !item.enabled).map(item => item.key!), ...settings.disabled.filter(unseen)],
      default_modes: { ...Object.fromEntries(Object.entries(settings.default_modes ?? {}).filter(([key]) => unseen(key))), ...Object.fromEntries(next.filter(item => item.defaultLoadMode !== undefined).map(item => [item.key!, item.defaultLoadMode!])) } }
    await writeExpertSettings(root, updated, before)
    return next
  }
  const old = existing.find(a => samePackage(a, expert))
  const folder = old ? basename(old.directory!) : requireExpertPackageId(expert.id)
  const targetRoot = old ? await selectWritablePackageRoot(roots.find(source => source.expertIds.includes(old.id))?.id, roots)
    : await selectExpectedExpertRoot(createSource, roots)
  const target = old?.directory ?? join(targetRoot.path, folder)
  const renamedDirectory = old && !removed.length && old.id !== expert.id ? join(dirname(target), expert.id) : undefined
  if (renamedDirectory) await assertPackageDirectoryAvailable(target, renamedDirectory)
  const external = targetRoot.kind === 'external' ? targetRoot : undefined
  const registration = old ? settings.packages.find(item => item.key === old.key)! : registerNativePackage(settings.packages, targetRoot.id, folder)
  if (expert.key !== undefined && expert.key !== registration.key) throw new Error('Resource registration keys cannot be changed.')
  expert.key = registration.key
  await discoverNativePackageSources(registration, target, true)
  if (removed.length) settings.packages = settings.packages.filter(item => item !== registration)
  else {
    registration.relativePath = basename(renamedDirectory ?? target)
    expert.skillDirectories = []
    expert.toolDirectories = []
    registration.skillSources = registration.skillSources.filter(source => source.path === 'skills')
    registration.toolSources = registration.toolSources.filter(source => source.path === 'tools')
    if (registration.settings) delete registration.settings.capabilities
    expert.mcpServers = expert.mcpServers?.map(server => {
      const current = old?.mcpServers?.find(item => item.key === server.key)
      if (!current) return server
      const unchanged = mcpConnectionUnchanged({ ...current, index: 0 }, { ...server, index: 0 })
      return { ...server, tools: unchanged ? current.tools : undefined }
    })
    expert.mcpServers = registerExpertMcp({ ...expert, directory: renamedDirectory ?? target }, registration, true)
  }
  const unseen = (key: string) => !existing.some(item => item.key === key)
  const updated = { ...settings, order: [...next.map(item => item.key!), ...settings.order.filter(unseen)],
    disabled: [...next.filter(item => !item.enabled).map(item => item.key!), ...settings.disabled.filter(unseen)],
      default_modes: { ...Object.fromEntries(Object.entries(settings.default_modes ?? {}).filter(([key]) => unseen(key))), ...Object.fromEntries(next.filter(item => item.defaultLoadMode !== undefined).map(item => [item.key!, item.defaultLoadMode!])) } }
  normalizeExpertPackageSettings(updated)
  const manifestBefore = old ? await readFile(join(target, 'EXPERT.json'), 'utf8') : undefined
  const mcpsDocument = expertMcpsDocument(expert.mcpServers ?? [])
  validatePackageJsonSize('mcps.json', mcpsDocument)
  let mcps: { before: string | null; after: string | null } | undefined
  if (!removed.length && JSON.stringify(mcpsDocument) !== JSON.stringify(expertMcpsDocument(old?.mcpServers ?? []))) {
    const before = old ? await readExpertMcpsFile(target) : null
    const after = updatedExpertMcps(before, old?.mcpServers ?? [], expert.mcpServers ?? [])
    if (before !== after) mcps = { before, after }
  }
  const manifest = expertDocument({ ...expert, capabilities: expertPackageCapabilities(expert, registration, false) })
  validatePackageJsonSize('EXPERT.json', manifest)
  if (!old && await packageExists(target)) throw new Error('Expert directory already exists.')
  if (!old && (await sourceEntries(targetRoot.path)).length >= maxSourceEntries) throw new Error(`Expert directory cannot exceed ${maxSourceEntries} entries.`)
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
  const document = { ...serializeExpertPackageSettings(updated), revision: randomUUID() }
  const after = `${JSON.stringify(document, null, 2)}\n`
  let committed = false
  try {
    // Write recovery metadata before creating a staging directory on the external volume.
    await writeJsonFileAtomic(join(stage, 'transaction.json'), { version: 0, directory: folder, original_id: old?.id ?? expert.id, hadPackage: !!old, remove: !!removed.length,
      manifest_only: manifestOnly, manifest_after: `${JSON.stringify(manifest, null, 2)}\n`, before, after,
      ...(mcps ? { mcps } : {}),
      ...(renamedDirectory ? { renamed_directory: basename(renamedDirectory) } : {}),
      ...(external ? { externalRootId: external.id, stageId } : {}) })
    if (external) await mkdir(payload)
    if (!removed.length) {
      await mkdir(join(payload, 'incoming'), { recursive: true })
      await writeJsonFileAtomic(join(payload, 'incoming', 'EXPERT.json'), manifest)
      if (!old && mcps?.after != null) await replaceExpertMcps(join(payload, 'incoming'), mcps.after, null)
    }
    await assertExpertSettingsUnchanged(root, before)
    if (old && await readFile(join(target, 'EXPERT.json'), 'utf8') !== manifestBefore) throw new Error('Expert files changed during save; refresh before saving.')
    assertToolDirectoryTreeIdle(target)
    if (old) await rename(subject, join(payload, 'previous'))
    if (!removed.length) await rename(incoming, subject)
    if (manifestOnly && mcps) await replaceExpertMcps(target, mcps.after, mcps.before)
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
  return readPackagesExclusive(root)
}

export async function findExpertPackage(id: string): Promise<Expert> {
  requireExpertPackageId(id)
  const expert = (await readExpertPackages(getDataDir())).find(a => a.id === id)
  if (!expert) throw new Error(`Expert package is unavailable: ${id}`)
  if (resolve(await realpath(expert.directory!)) !== resolve(expert.directory!)) throw new Error('Expert package directory is linked.')
  return expert
}

export function saveExpertMcpCatalog(expertKey: string, serverKey: string, value: McpToolCatalog): Promise<boolean> {
  return serializeExpertPackages(async () => {
    const catalog = parseMcpToolCatalog(value)!
    const { experts } = await readCatalogExclusive(getDataDir())
    const expert = experts.find(item => item.key === expertKey)
    const server = expert?.mcpServers?.find(item => item.key === serverKey)
    if (!expert || !server) return false
    try { if (mcpConfigKey(expertMcpRuntimeServer(server, 0, expert.directory)) !== catalog.connection_key) return false }
    catch { return false }
    const path = expertMcpsPath(expert.directory!), before = await readExpertMcpsFile(expert.directory!)
    if (before === null) return false
    const { document, entries } = parseExpertMcpDocument(before, () => {})
    const entry = entries.find(item => item.server.id === server.id), current = entry?.server
    if (!current) return false
    try { if (mcpConfigKey(expertMcpRuntimeServer(current, 0, expert.directory)) !== catalog.connection_key) return false }
    catch { return false }
    const prefix = `mcp__${server.id}__`
    const tools = catalog.tools.map(tool => {
      if (!tool.name.startsWith(prefix)) throw new Error('MCP tool does not belong to its service.')
      return { ...tool, name: tool.name.slice(prefix.length) }
    })
    if (JSON.stringify(document.mcp_servers[entry!.index].tools) === JSON.stringify(tools)) return true
    document.mcp_servers[entry!.index].tools = tools
    validatePackageJsonSize(path, document)
    await writeJsonFileAtomic(path, document, async () => {
      if (await readExpertMcpsFile(expert.directory!) !== before) throw new Error(expertSaveConflict)
    })
    return true
  })
}

export async function hasExpertMcpPackage(key: string): Promise<boolean> {
  return (await readExpertPackages(getDataDir())).some(expert => expert.key === key)
}

export async function registeredExpertSources<T extends import('@shared/expert').ExpertSkillSource>(sources: T[], kind: 'skill' | 'tool'): Promise<T[]> {
  if (!sources.length) return sources
  const catalog = await readExpertPackages(getDataDir())
  return sources.map(source => {
    const expert = catalog.find(item => item.key === source.id)
    if (!expert) throw new Error('Expert source is unavailable; refresh before editing.')
    const saved = kind === 'skill' ? expert.skillDirectories : expert.toolDirectories
    return { ...source, directories: source.directories.map(directory => ({ ...directory,
      entries: saved?.find(item => item.id === directory.id && samePath(item.path, directory.path))?.entries ?? directory.entries })),
      ...(source.packageSource ? { packageSource: kind === 'skill' ? expert.packageSkillSource : expert.packageToolSource } : {}) }
  })
}

export async function importExpertPackages(sourcePaths: readonly string[], source: ExpertPackageSource): Promise<void> {
  return serializeExpertPackages(async () => {
    if (!Array.isArray(sourcePaths) || !sourcePaths.length || sourcePaths.some(path => typeof path !== 'string' || !path.trim())) throw new Error('Select at least one Expert package directory.')
    await initializeExclusive()
    const { experts: current, roots } = await readCatalogExclusive(getDataDir())
    const destination = (await selectExpectedExpertRoot(source, roots)).path
    if ((await sourceEntries(destination)).length + sourcePaths.length > maxSourceEntries) throw new Error(`Import would exceed the limit of ${maxSourceEntries} Expert directory entries.`)
    const ids = new Set(current.map(expert => expert.id!.toLowerCase()))
    const definitions = [...current]
    const sources: { path: string; id: string; name: string; target: string }[] = []
    for (const path of sourcePaths) {
      try {
        const canonical = await realpath(path)
        const overlap = relative(canonical, destination)
        if (!overlap || overlap !== '..' && !overlap.startsWith(`..${sep}`) && !isAbsolute(overlap)) throw new Error('Import an Expert package, not its destination or an ancestor.')
        const expert = await readExpertPackage(canonical, true)
        validateExpert([...definitions, expert]); definitions.push(expert)
        const name = expert.name!
        const id = expert.id!
        if (ids.has(id.toLowerCase())) throw new Error(`Expert ID already exists: ${id}`)
        const target = join(destination, requireExpertPackageId(id))
        if (await packageExists(target)) throw new Error(`Expert directory already exists: ${target}`)
        ids.add(id.toLowerCase())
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
        const incoming = join(stage, source.id)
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
        await rename(join(stage, source.id), source.target)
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

export function saveExpertPackage(value: ExpertSave, expected: Expert | null, createSource?: ExpertPackageSource): Promise<Expert> {
  return serializeExpertPackages(async () => {
    await initializeExclusive()
    const entries = await readPackagesExclusive(getDataDir())
    const next = normalizeExpertDefinition(value), index = expected === null ? -1 : entries.findIndex(item => item.key === expected.key)
    if (entries.some((item, position) => position !== index && item.id.toLowerCase() === next.id.toLowerCase())) throw new Error('Expert ID already exists.')
    if (expertEditDefinition(index < 0 ? undefined : entries[index]) !== expertEditDefinition(expected ?? undefined)) throw new Error(expertSaveConflict)
    const before = [...entries]
    if (index < 0) entries.push(next)
    else entries[index] = { ...next, directory: entries[index].directory }
    const committed = await writePackagesExclusive(entries, before, createSource)
    return committed.find(item => item.id === next.id)!
  })
}

export function deleteExpertPackage(id: string, expected: Expert): Promise<void> {
  return serializeExpertPackages(async () => {
    await initializeExclusive()
    const entries = await readPackagesExclusive(getDataDir())
    const current = entries.find(item => item.id === id)
    if (!current || expertEditDefinition(current) !== expertEditDefinition(expected)) throw new Error(expertSaveConflict)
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
