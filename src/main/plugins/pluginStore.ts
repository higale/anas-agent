import { copyPackageContents } from '../copyPackageContents'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { pluginCapabilityEnabled, type PluginCapabilityChoices, type PluginCapabilityKind } from '@shared/pluginCapabilities'
import { pluginResourceRef, pluginToolName, type PluginToolDefinition, type ResolvedPluginTool } from '@shared/pluginTools'
import { basename, dirname, extname, join } from 'node:path'
import fs from 'stubborn-fs'
import { parsePluginManifest, pluginHomePolicy, requirePluginHomeLocation, requirePluginIconPath, requirePluginId, requirePluginJson, requirePluginPath, type PluginManifest, type PluginSummary, type PluginInstallPreview } from '@shared/plugins'
import { writeJsonFileAtomic } from '../atomicJson'
import { canonicalizeAbsolutePath } from '../workspacePath'
import { isSameOrInsideDirectory, samePath } from '../pathContainment'
import { extractZipArchive, type ZipArchiveLimits } from '../zipArchive'
import { loadPluginLanguages } from './pluginLanguages'
import { inspectSkillText } from '../skillDefinition'
import type { PluginPromptPreview, PluginSkillSummary } from '@shared/plugins'
import { pluginSettingValues, type PluginSettingsSnapshot } from '@shared/pluginSettings'
import { newPluginTransaction, PluginTransactionError, PluginTransactions, writePluginTransaction } from './pluginTransactions'
import { createResourceConfigWriter } from '../resourceConfigWriter'
import { newResourceKey } from '../resourceRegistration'
import { parsePluginHostSettings, parsePluginConfiguration, serializePluginConfiguration, applyPluginConfigChange, registerPluginContributions, pluginChoicesForDeclarations, type PluginConfiguration, type PluginHostSettings } from './pluginRegistration'

const MAX_FILE_BYTES = 128 * 1024 * 1024
const MAX_PLUGIN_MANIFEST_BYTES = 512 * 1024
const MAX_PACKAGE_BYTES = 512 * 1024 * 1024
const MAX_PACKAGE_ENTRIES = 10_000
const MAX_PLUGIN_PROMPT_BYTES = 16 * 1024
const pluginZipOptions = { validatePath: requirePluginPath, stagePackageLinks: true }
const pluginArchiveLimits: ZipArchiveLimits = {
  maxArchiveBytes: MAX_PACKAGE_BYTES,
  maxEntries: MAX_PACKAGE_ENTRIES,
  maxEntryBytes: MAX_FILE_BYTES,
  maxTotalBytes: MAX_PACKAGE_BYTES,
  maxCompressionRatio: 1_000,
  compressionRatioThresholdBytes: 1024 * 1024,
  maxPathBytes: 1_024
}

async function optionalJson(path: string, maxBytes = 1024 * 1024): Promise<unknown> {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > maxBytes) throw new Error('Invalid or oversized plugin JSON file.')
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function validateBundledPlugin(directory: string): Promise<void> {
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Bundled plugin must be a regular directory.')
  parsePluginManifest(await optionalJson(join(directory, 'PLUGIN.json'), MAX_PLUGIN_MANIFEST_BYTES))
}

export async function validateBundledPluginZip(path: string, temporaryRoot: string): Promise<void> {
  await mkdir(temporaryRoot, { recursive: true })
  const stage = await mkdtemp(join(temporaryRoot, 'plugin-example-'))
  try {
    await extractZipArchive(path, stage, pluginArchiveLimits, pluginZipOptions)
    await validateBundledPlugin(stage)
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

export class PluginStore {
  private resourceUses = new Map<string, number>()
  private tail: Promise<unknown> = Promise.resolve()
  private pending?: { stage: string; preview: PluginInstallPreview; identity?: string }
  private transactionErrors = new Map<string, Error>()
  private configuration = createResourceConfigWriter<PluginConfiguration>({
    file: async () => {
      const path = join(await this.directory('config', undefined, true), 'plugins.json')
      if (await optionalJson(path, 16 * 1024 * 1024) === undefined) await writeJsonFileAtomic(path, { version: 0, plugins: [], order: [] }, async () => {
        if (await optionalJson(path, 16 * 1024 * 1024) !== undefined) throw new Error('Plugin configuration changed; refresh before saving.')
      })
      return path
    }, parse: parsePluginConfiguration, serialize: serializePluginConfiguration, conflict: 'Plugin configuration changed; refresh before saving.'
  })
  constructor(readonly dataDirectory: string, private bundled: Readonly<Record<string, string>> = {}) {}

  isBuiltin(id: string): boolean { return Object.hasOwn(this.bundled, id) }

  exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation, operation)
    this.tail = result.then(() => undefined, () => undefined)
    return result
  }

  /** Pin actual path operations, not a model run or a serialized installation snapshot.
   * null is a process whose dynamically loaded paths cannot be enumerated. */
  async withPackageResources<T>(paths: readonly string[] | null, operation: () => Promise<T>): Promise<T> {
    const held = await this.exclusive(async () => {
      const root = join(await realpath(this.dataDirectory), 'plugins')
      const resolved = paths === null ? [root] : await Promise.all(paths.map(async path =>
        (await canonicalizeAbsolutePath(path, 'follow')).canonicalPath))
      const held = [...new Set(resolved.filter(path => isSameOrInsideDirectory(root, path) || isSameOrInsideDirectory(path, root)))]
      for (const path of held) this.resourceUses.set(path, (this.resourceUses.get(path) ?? 0) + 1)
      return held
    })
    try { return await operation() }
    finally {
      for (const path of held) {
        const count = this.resourceUses.get(path)! - 1
        if (count) this.resourceUses.set(path, count)
        else this.resourceUses.delete(path)
      }
    }
  }

  async assertPackageIdle(id: string): Promise<void> {
    const root = await this.directory('plugins', id)
    if ([...this.resourceUses].some(([path, count]) => count > 0
      && (isSameOrInsideDirectory(root, path) || isSameOrInsideDirectory(path, root)))) {
      throw new Error('Plugin package is in use by a file or process tool. Wait for the running call to finish before replacing or uninstalling it.')
    }
  }

  // Managed directories must retain their physical identity across reads and writes.
  async directory(group: 'plugins' | 'db/plugins' | 'tmp' | 'config', id?: string, create = false): Promise<string> {
    if (id) requirePluginId(id)
    let target = await realpath(this.dataDirectory)
    for (const part of [...group.split('/'), ...(id ? [group === 'tmp' ? `anas-plugin-${id}` : id] : [])]) {
      target = join(target, part)
      if (create) await mkdir(target).catch(error => { if (error.code !== 'EEXIST') throw error })
      const info = await lstat(target)
      if (!info.isDirectory() || info.isSymbolicLink() || !samePath(await realpath(target), target)) throw new Error('Plugin directory is not a managed directory.')
    }
    return target
  }

  async packageDirectory(id: string): Promise<string> {
    requirePluginId(id)
    if (this.transactionErrors.has(id)) throw this.transactionErrors.get(id)
    if (this.isBuiltin(id)) return realpath(this.bundled[id])
    return this.directory('plugins', id)
  }

  async packageFile(id: string, name: string): Promise<string> {
    requirePluginPath(name)
    const root = await this.packageDirectory(id)
    const path = await realpath(join(root, name))
    if (!isSameOrInsideDirectory(root, path) || samePath(root, path)) throw new Error('Plugin resource leaves its package.')
    const info = await stat(path)
    if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new Error('Plugin resource is not a regular file or exceeds its size limit.')
    return path
  }

  async read(id: string, includeLanguages = true): Promise<PluginSummary> {
    requirePluginId(id)
    try {
      if (this.transactionErrors.has(id)) throw this.transactionErrors.get(id)
      const builtin = this.isBuiltin(id)
      if (builtin) {
        const collision = await lstat(join(this.dataDirectory, 'plugins', id)).catch(error => {
          if (error.code === 'ENOENT') return undefined
          throw error
        })
        if (collision) throw new Error(`A user-installed plugin already uses the built-in ID "${id}". Its files are preserved in plugins/${id}; move that installation out before using the built-in plugin.`)
      }
      const manifest = await this.readManifest(id)
      for (const entry of [manifest.ui, manifest.backend]) if (entry) await this.packageFile(id, entry)
      const skillSummaries = await this.validateContributions(manifest, entry => this.packageFile(id, entry))
      const { state, resourceKeys } = await this.registerContributions(manifest)
      const error = manifest.platforms && !manifest.platforms.includes(process.platform) ? 'Plugin does not support this platform.' : undefined
      const language = includeLanguages ? await loadPluginLanguages(await this.packageDirectory(id), manifest) : undefined
      return { id, key: state.key, resourceKeys, ...(builtin ? { builtin: true } : {}), manifest, skillSummaries,
        capabilityChoices: pluginChoicesForDeclarations(state, resourceKeys), enabled: state.enabled, showInTitlebar: state.showInTitlebar ?? false, error, backendStatus: 'stopped', languages: language?.languages, languageErrors: language?.errors }
    } catch (error) {
      return { id, ...(this.isBuiltin(id) ? { builtin: true } : {}), enabled: false, error: error instanceof Error ? error.message : String(error), backendStatus: 'stopped' }
    }
  }

  private hostSettings(config: PluginConfiguration, id: string): PluginHostSettings {
    let state = config.plugins.find(item => item.id === id)
    if (!state) { state = parsePluginHostSettings({ id }); config.plugins.push(state) }
    return state
  }

  private registerContributions(manifest: PluginManifest) {
    return this.configuration.run(async config => {
      const before = JSON.stringify(config)
      const state = this.hostSettings(config, manifest.id)
      state.key ??= newResourceKey(config.plugins.flatMap(item => item.key ? [{ key: item.key }] : []))
      const resourceKeys = registerPluginContributions(state, manifest)
      if (!config.order.includes(state.key)) config.order.push(state.key)
      if (JSON.stringify(config) !== before) await this.configuration.commit(config)
      return { state, resourceKeys }
    })
  }

  private async readManifest(id: string): Promise<PluginManifest> {
    const manifest = parsePluginManifest(await optionalJson(await this.packageFile(id, 'PLUGIN.json'), MAX_PLUGIN_MANIFEST_BYTES))
    if (manifest.id !== id) throw new Error('Plugin ID does not match its installation directory.')
    return manifest
  }

  private async validateContributions(manifest: PluginManifest, file: (path: string) => Promise<string>): Promise<PluginSkillSummary[]> {
    const names = new Set<string>()
    const summaries: PluginSkillSummary[] = []
    for (const skill of manifest.skills ?? []) {
      const path = await file(skill.path)
      if ((await stat(path)).size > 1024 * 1024) throw new Error('Plugin skill exceeds 1 MiB.')
      const parsed = inspectSkillText(await readFile(path, 'utf8'), basename(dirname(path)))
      if ('code' in parsed) throw new Error(`Invalid plugin skill ${skill.id}: ${parsed.code}`)
      if (names.has(parsed.name)) throw new Error(`Duplicate plugin skill name: ${parsed.name}`)
      names.add(parsed.name)
      summaries.push({ id: skill.id, name: parsed.name, description: parsed.description })
    }
    for (const prompt of manifest.prompts ?? []) {
      const path = await file(prompt.path)
      if ((await stat(path)).size > MAX_PLUGIN_PROMPT_BYTES || !(await readFile(path, 'utf8')).trim()) throw new Error('Plugin prompt is empty or exceeds 16 KiB.')
    }
    return summaries
  }

  /** Inspect a declared prompt without enabling or starting the plugin. */
  async readPrompt(id: string, promptId: string): Promise<PluginPromptPreview> {
    const manifest = await this.readManifest(id)
    const item = manifest.prompts?.find(item => item.id === promptId)
    if (!item) throw new Error('Plugin prompt is not declared.')
    const resolvedPath = await this.packageFile(id, item.path)
    if ((await stat(resolvedPath)).size > MAX_PLUGIN_PROMPT_BYTES) throw new Error('Plugin prompt exceeds its size limit.')
    const content = await readFile(resolvedPath, 'utf8')
    if (Buffer.byteLength(content) > MAX_PLUGIN_PROMPT_BYTES) throw new Error('Plugin prompt exceeds its size limit.')
    return { content, resolvedPath }
  }

  async promptText(id: string, path: string): Promise<string> {
    const manifest = await this.requireEnabled(id)
    if (!manifest.prompts?.some(prompt => prompt.path === path)) throw new Error('Plugin prompt is not declared.')
    const contents = await readFile(await this.packageFile(id, path), 'utf8')
    if (Buffer.byteLength(contents) > MAX_PLUGIN_PROMPT_BYTES || !contents.trim()) throw new Error('Plugin prompt is empty or exceeds 16 KiB.')
    return contents
  }

  /** Cosmetic package assets remain available in settings while a plugin is disabled. */
  async iconResource(id: string, name: string): Promise<{ bytes: Buffer; mime: string }> {
    requirePluginIconPath(name)
    const path = await this.packageFile(id, name)
    const maxBytes = 256 * 1024
    if ((await stat(path)).size > maxBytes) throw new Error('Plugin icon exceeds 256 KiB.')
    const bytes = await readFile(path)
    if (bytes.length > maxBytes) throw new Error('Plugin icon exceeds 256 KiB.')
    const mime = { '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' }[extname(name).toLowerCase()]!
    return { bytes, mime }
  }

  async resolveTools(selection: readonly string[]): Promise<ResolvedPluginTool[]> {
    const tools: ResolvedPluginTool[] = []
    const declarations = (await this.list()).filter(plugin => !plugin.error && plugin.enabled && plugin.manifest)
      .flatMap(plugin => plugin.manifest!.tools.map(tool => ({ ref: pluginResourceRef(plugin, 'tool', tool.id), pluginId: plugin.id, id: tool.id })))
    for (const id of selection) {
      const declaration = declarations.find(item => item.ref === id)
      if (!declaration) throw new Error('Selected plugin tool is unavailable.')
      const { pluginId, id: localId } = declaration
      const definition = await this.requireTool({ pluginId, id: localId })
      const name = pluginToolName(pluginId, localId)
      tools.push({ ...definition, pluginId, name })
    }
    if (new Set(tools.map(tool => tool.name)).size !== tools.length) throw new Error('Plugin model tool names collide.')
    return tools
  }

  async requireTool(tool: Pick<ResolvedPluginTool, 'pluginId' | 'id'>): Promise<PluginToolDefinition> {
    const plugin = await this.read(tool.pluginId, false)
    if (plugin.error || !plugin.enabled || !plugin.manifest) throw new Error(plugin.error ?? 'Plugin is disabled.')
    const definition = plugin.manifest.tools.find(item => item.id === tool.id)
    if (!definition || !pluginCapabilityEnabled(plugin.capabilityChoices, 'tool', tool.id)) {
      throw new Error(`Plugin tool is unavailable: ${pluginToolName(tool.pluginId, tool.id)}`)
    }
    return definition
  }

  async requireEnabled(id: string): Promise<PluginManifest> {
    const item = await this.read(id, false)
    if (item.error || !item.enabled || !item.manifest) throw new Error(item.error ?? 'Plugin is disabled.')
    return item.manifest
  }

  async languageResources(id: string) {
    const manifest = await this.requireEnabled(id)
    const { resources, errors } = await loadPluginLanguages(await this.packageDirectory(id), manifest)
    const snapshot = { resources, errors }
    requirePluginJson(snapshot)
    return snapshot
  }

  async home(id: string) {
    const manifest = await this.readManifest(id)
    if (!manifest.ui) throw new Error('Plugin has no UI entry.')
    const policy = pluginHomePolicy(manifest)
    const saved = await this.data(id, 'home_open_location')
    return { location: saved === null ? policy.defaultLocation : requirePluginHomeLocation(manifest, saved), locations: policy.locations }
  }

  async list(): Promise<PluginSummary[]> {
    let root: string | undefined
    try { root = await this.directory('plugins') } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const names = [...new Set([...Object.keys(this.bundled), ...this.transactionErrors.keys(), ...(root ? await readdir(root) : [])])]
      .filter(name => { try { requirePluginId(name); return true } catch { return false } })
    // Register undiscovered packages in stable ID order, then apply the user's order.
    const items: PluginSummary[] = []
    for (const name of names.sort()) items.push(await this.read(name))
    const { order } = await this.configuration.read()
    return items.sort((a, b) => {
      const left = a.key ? order.indexOf(a.key) : -1, right = b.key ? order.indexOf(b.key) : -1
      return (left < 0 ? order.length : left) - (right < 0 ? order.length : right) || a.id.localeCompare(b.id)
    })
  }

  async move(id: string, direction: -1 | 1): Promise<void> {
    requirePluginId(id)
    if (direction !== -1 && direction !== 1) throw new Error('Invalid plugin move direction.')
    const items = await this.list()
    const index = items.findIndex(item => item.id === id), neighbor = items[index + direction]
    if (index < 0 || !items[index].key || !neighbor?.key) return
    await this.configuration.run(async config => {
      const from = config.order.indexOf(items[index].key!), to = config.order.indexOf(neighbor.key!)
      if (from < 0 || to < 0) throw new Error('Plugin order changed; refresh before moving.')
      ;[config.order[from], config.order[to]] = [config.order[to], config.order[from]]
      await this.configuration.commit(config)
    })
  }

  async install(sourcePath: string): Promise<PluginSummary> {
    const prepared = await this.prepareInstall(sourcePath)
    return this.finishInstall(prepared.token)
  }

  async prepareInstall(sourcePath: string): Promise<PluginInstallPreview> {
    await this.recoverTransactions()
    await this.cancelInstall()
    const source = await realpath(sourcePath)
    const info = await stat(source)
    if (info.isDirectory()) return this.installDirectory(source)
    if (!info.isFile()) throw new Error('Select a plugin ZIP file, directory or PLUGIN.json.')
    if (basename(sourcePath) === 'PLUGIN.json') return this.installDirectory(dirname(sourcePath))
    if (basename(source) === 'PLUGIN.json') return this.installDirectory(dirname(source))
    if (extname(source).toLowerCase() !== '.zip') throw new Error('Select a plugin ZIP file, directory or PLUGIN.json.')

    const tempRoot = await this.directory('tmp', undefined, true)
    const stage = await mkdtemp(join(tempRoot, 'plugin-extract-'))
    try {
      const contents = join(stage, 'contents')
      const extracted = await extractZipArchive(source, contents, pluginArchiveLimits, pluginZipOptions)
      const manifests = [...extracted.entryNames].filter(name => name === 'PLUGIN.json' || /^[^/]+\/PLUGIN\.json$/.test(name))
      if (manifests.length > 1) throw new Error('Plugin ZIP contains multiple plugin roots; select a package with one PLUGIN.json.')
      if (manifests.length === 0) throw new Error('Plugin ZIP must contain PLUGIN.json at its root or inside a single top-level directory.')
      const manifest = manifests[0]
      if (manifest !== 'PLUGIN.json') {
        const entries = await readdir(contents, { withFileTypes: true })
        if (entries.length !== 1 || !entries[0].isDirectory() || entries[0].name !== manifest.split('/')[0]) {
          throw new Error('Plugin ZIP must contain PLUGIN.json at its root or inside a single top-level directory.')
        }
      }
      return await this.installDirectory(dirname(join(contents, manifest)))
    } finally {
      // stage is a freshly generated direct child of the verified temporary root.
      await rm(stage, { recursive: true, force: true })
    }
  }

  private async installDirectory(sourceDirectory: string): Promise<PluginInstallPreview> {
    const source = await realpath(sourceDirectory)
    if (!(await stat(source)).isDirectory()) throw new Error('Select a plugin directory.')
    const manifestPath = join(source, 'PLUGIN.json')
    const actualManifest = await realpath(manifestPath).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      throw new Error('Plugin directory must contain PLUGIN.json at its root.')
    })
    if (!isSameOrInsideDirectory(source, actualManifest)) throw new Error('Plugin package link leaves its directory.')
    const definition = await optionalJson(actualManifest, MAX_PLUGIN_MANIFEST_BYTES)
    const manifest = parsePluginManifest(definition)
    if (this.isBuiltin(manifest.id)) throw new Error('Built-in plugins are updated with the application and cannot be replaced.')
    const root = await this.directory('plugins', undefined, true)
    if (isSameOrInsideDirectory(source, this.dataDirectory) || isSameOrInsideDirectory(root, source)) throw new Error('Plugin source must be outside the managed installation directory.')
    const identity = await this.installationIdentity(manifest.id)
    const installed = identity === undefined ? undefined : await this.read(manifest.id)
    const tempRoot = await this.directory('tmp', undefined, true)
    const stage = await mkdtemp(join(tempRoot, 'plugin-install-'))
    let retained = false
    try {
      const incoming = join(stage, 'incoming')
      let bytes = 0
      let entries = 0
      await mkdir(incoming)
      await copyPackageContents(source, incoming, ({ name, actual, info, depth }) => {
        if (depth) requirePluginPath(name)
        if (++entries > MAX_PACKAGE_ENTRIES) throw new Error('Plugin package contains too many files.')
        if (!isSameOrInsideDirectory(source, actual)) throw new Error('Plugin package link leaves its directory.')
        if (info.isFile() && (info.size > MAX_FILE_BYTES || (bytes += info.size) > MAX_PACKAGE_BYTES)) {
          throw new Error('Plugin package exceeds its file size limit.')
        }
      })
      const staged = parsePluginManifest(await optionalJson(join(incoming, 'PLUGIN.json'), MAX_PLUGIN_MANIFEST_BYTES))
      if (JSON.stringify(staged) !== JSON.stringify(manifest)) throw new Error('Plugin manifest changed while installing.')
      for (const entry of [manifest.ui, manifest.backend]) {
        if (entry && !(await stat(join(incoming, entry))).isFile()) throw new Error('Missing plugin entry.')
      }
      await this.validateContributions(manifest, async path => {
        const file = join(incoming, path)
        if (!(await stat(file)).isFile()) throw new Error('Missing plugin contribution.')
        return file
      })
      const preview = { token: randomUUID(), incoming: manifest, installed }
      this.pending = { stage, preview, identity }
      retained = true
      return preview
    } finally {
      if (!retained) await rm(stage, { recursive: true, force: true })
    }
  }

  private async installationIdentity(id: string): Promise<string | undefined> {
    try {
      const info = await stat(await this.directory('plugins', id))
      return JSON.stringify([info.dev, info.ino, info.birthtimeMs])
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  async cancelInstall(token?: string): Promise<void> {
    if (!this.pending || (token !== undefined && this.pending.preview.token !== token)) return
    const { stage } = this.pending
    await rm(stage, { recursive: true, force: true })
    this.pending = undefined
  }

  private transactions(): PluginTransactions {
    return new PluginTransactions(group => this.directory(group, undefined, group === 'plugins'), (id, change, reverse) =>
      this.configuration.run(async config => {
        const next = structuredClone(config)
        if (applyPluginConfigChange(next, id, change, reverse)) await this.configuration.commit(next)
      }))
  }

  /** Startup/restore runs this before any plugin backend or page is opened. */
  async recoverTransactions(): Promise<void> {
    await this.configuration.run(() => this.transactions().recoverAll())
    this.transactionErrors.clear()
  }

  private async executeTransaction(stage: string, id: string): Promise<void> {
    try { await this.configuration.run(() => this.transactions().execute(stage)) } catch (error) {
      if (error instanceof PluginTransactionError && !error.committed) this.transactionErrors.set(id, error)
      throw error
    }
  }

  async finishInstall(token: string, options: { replace?: boolean; deleteData?: boolean } = {}, beforeReplace?: (id: string) => Promise<void>): Promise<PluginSummary> {
    const { replace = false, deleteData = false } = options
    if (typeof replace !== 'boolean' || typeof deleteData !== 'boolean') throw new Error('Invalid plugin replacement options.')
    if (typeof token !== 'string' || !this.pending || this.pending.preview.token !== token) throw new Error('Plugin installation is no longer pending. Select the package again.')
    const { preview, identity, stage } = this.pending
    this.pending = undefined
    const { incoming: manifest, installed } = preview
    let recoveryStage: string
    try {
      const unchanged = async () => {
        if (this.transactionErrors.has(manifest.id)) throw this.transactionErrors.get(manifest.id)
        if (await this.installationIdentity(manifest.id) !== identity
          || (installed && JSON.stringify((await this.read(manifest.id)).manifest) !== JSON.stringify(installed.manifest))) {
          throw new Error('Installed plugin changed. Select the package again before replacing it.')
        }
      }
      await unchanged()
      if (installed && !replace) throw new Error('Plugin is already installed. Confirm replacement before installing another version.')
      const dataDirectory = () => this.directory('db/plugins', manifest.id).catch(error => {
        if (error.code === 'ENOENT') return undefined
        throw error
      })
      if (installed && deleteData) await dataDirectory()
      if (installed) {
        await this.assertPackageIdle(manifest.id)
        await beforeReplace?.(manifest.id)
      }
      await unchanged()
      // Shutdown can finish writing or create the plugin's data directory.
      const data = installed && deleteData ? await dataDirectory() : undefined
      const config = await this.configuration.read()
      const before = config.plugins.find(item => item.id === manifest.id) ?? null
      const after = installed && before ? structuredClone(before) : parsePluginHostSettings({ id: manifest.id, home_open_location: before?.homeOpenLocation })
      if (deleteData) delete after.homeOpenLocation
      after.key ??= newResourceKey(config.plugins.flatMap(item => item.key ? [{ key: item.key }] : []))
      registerPluginContributions(after, manifest)
      await writePluginTransaction(stage, newPluginTransaction(manifest.id, 'replace', Boolean(installed), Boolean(data), { before, after, order: config.order }))
      recoveryStage = join(await this.directory('plugins', undefined, true), '.transaction-replace-' + token)
      await fs.retry.rename({ timeout: 2_000, interval: 25 })(stage, recoveryStage)
    } catch (error) {
      // No live files move until the complete journal and incoming package are
      // published outside tmp. Failed preparation contains no recovery data.
      await rm(stage, { recursive: true, force: true })
      throw error
    }
    await this.executeTransaction(recoveryStage, manifest.id)
    return this.read(manifest.id)
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    if (typeof enabled !== 'boolean') throw new Error('Invalid plugin enabled state.')
    if (this.transactionErrors.has(id)) throw this.transactionErrors.get(id)
    const item = await this.read(id)
    if (enabled && item.error) throw new Error(item.error)
    await this.configuration.run(async config => { this.hostSettings(config, id).enabled = enabled; await this.configuration.commit(config) })
  }

  async setCapabilityEnabled(id: string, kind: PluginCapabilityKind, ids: string[], enabled: boolean): Promise<PluginCapabilityChoices> {
    if (!['tool', 'prompt'].includes(kind) || typeof enabled !== 'boolean' || !Array.isArray(ids)
      || !ids.length || ids.length > 128 || ids.some(id => typeof id !== 'string')) throw new Error('Invalid plugin capability update.')
    const plugin = await this.read(id, false)
    if (plugin.error || !plugin.manifest) throw new Error(plugin.error ?? 'Plugin manifest is unavailable.')
    const declarations = kind === 'tool' ? plugin.manifest.tools : plugin.manifest.prompts
    if (ids.some(id => !declarations?.some(item => item.id === id))) throw new Error('Plugin capability is unavailable.')
    return this.configuration.run(async config => {
      const state = this.hostSettings(config, id)
      const keys = registerPluginContributions(state, plugin.manifest!), choices = state.capabilityChoices ?? {}
      state.capabilityChoices = { ...choices, [kind]: { ...choices[kind], ...Object.fromEntries(ids.map(id => [keys[kind][id], enabled])) } }
      await this.configuration.commit(config)
      return pluginChoicesForDeclarations(state, keys)
    })
  }

  async setShowInTitlebar(id: string, show: boolean): Promise<void> {
    if (typeof show !== 'boolean') throw new Error('Invalid plugin titlebar preference.')
    const manifest = await this.readManifest(id)
    if (!manifest.ui) throw new Error('Plugin has no home page.')
    await this.configuration.run(async config => { this.hostSettings(config, id).showInTitlebar = show; await this.configuration.commit(config) })
  }

  async uninstall(id: string, deleteData = false): Promise<void> {
    if (this.isBuiltin(id)) throw new Error('Built-in plugins can be disabled, but cannot be uninstalled.')
    if (typeof deleteData !== 'boolean') throw new Error('Invalid plugin data deletion option.')
    await this.recoverTransactions()
    await this.assertPackageIdle(id)
    const data = deleteData ? await this.directory('db/plugins', id).catch(error => {
      if (error.code === 'ENOENT') return undefined
      throw error
    }) : undefined
    const config = await this.configuration.read()
    const before = config.plugins.find(item => item.id === id) ?? null
    const after = !deleteData && before?.homeOpenLocation ? parsePluginHostSettings({ id, home_open_location: before.homeOpenLocation }) : null
    const stage = await mkdtemp(join(await this.directory('tmp', undefined, true), 'plugin-remove-'))
    const recoveryStage = join(await this.directory('plugins'), '.transaction-remove-' + randomUUID())
    try {
      // Publish a complete journal before moving any live files. An interrupted
      // initial write stays disposable and cannot block startup recovery.
      await writePluginTransaction(stage, newPluginTransaction(id, 'remove', true, Boolean(data), { before, after, order: config.order }))
      await fs.retry.rename({ timeout: 2_000, interval: 25 })(stage, recoveryStage)
    } catch (error) {
      await rm(stage, { recursive: true, force: true })
      throw error
    }
    await this.executeTransaction(recoveryStage, id)
  }

  async data(id: string, key: unknown, write = false, value?: unknown): Promise<unknown> {
    // The host-owned home preference remains configurable while the plugin is disabled.
    const manifest = key === 'home_open_location' ? await this.readManifest(id) : await this.requireEnabled(id)
    if (typeof key !== 'string' || !/^[a-zA-Z0-9_.-]{1,80}$/.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('Invalid plugin data key.')
    if (key === 'home_open_location') {
      return this.configuration.run(async config => {
        const state = this.hostSettings(config, id)
        if (!write) return state.homeOpenLocation ?? null
        if (value === null) delete state.homeOpenLocation
        else state.homeOpenLocation = requirePluginHomeLocation(manifest, value)
        await this.configuration.commit(config)
        return null
      })
    }
    const root = await this.directory('db/plugins', id, true)
    const path = join(root, 'state.json')
    const raw = await optionalJson(path) as { version?: unknown; values?: unknown } | undefined
    if (raw !== undefined && (!raw || raw.version !== 0 || !raw.values || typeof raw.values !== 'object' || Array.isArray(raw.values))) throw new Error('Invalid plugin data file; original content was preserved.')
    const values = (raw?.values ?? {}) as Record<string, unknown>
    if (!write) return Object.hasOwn(values, key) ? values[key] : null
    requirePluginJson(value)
    const next = { version: 0, values: { ...values, [key]: value } }
    requirePluginJson(next)
    if (Buffer.byteLength(`${JSON.stringify(next, null, 2)}\n`) > 1024 * 1024) throw new Error('Plugin data exceeds the 1 MiB limit.')
    await writeJsonFileAtomic(path, next)
    return null
  }

  /** Call under exclusive(). The revision covers both saved values and the current form. */
  async settings(id: string, update?: { revision: unknown; values: unknown }): Promise<PluginSettingsSnapshot> {
    const plugin = await this.read(id, false)
    if (plugin.error || !plugin.manifest) throw new Error(plugin.error ?? 'Plugin is unavailable.')
    const fields = plugin.manifest.settings ?? []
    if (!fields.length) throw new Error('Plugin has no settings declaration.')
    const path = join(await this.directory('db/plugins', id, true), 'anas-settings.json')
    const raw = await optionalJson(path) as { version?: unknown; values?: unknown } | undefined
    if (raw !== undefined && (!raw || raw.version !== 0 || !raw.values || typeof raw.values !== 'object' || Array.isArray(raw.values))) throw new Error('Invalid plugin settings file; original content was preserved.')
    const saved = (raw?.values ?? {}) as Record<string, unknown>
    const revision = (values: unknown) => createHash('sha256').update(JSON.stringify([fields, values])).digest('hex')
    const current = { values: pluginSettingValues(fields, saved), revision: revision(saved) }
    if (!update) return current
    if (!plugin.enabled) throw new Error('Plugin is disabled.')
    if (typeof update.revision !== 'string' || update.revision !== current.revision) throw new Error('Plugin settings changed. Reload before saving.')
    const values = pluginSettingValues(fields, update.values, true)
    // Preserve removed keys for a later supported package update; they are not exposed in the current form.
    const next = { ...saved, ...values }
    requirePluginJson(next)
    if (Buffer.byteLength(JSON.stringify({ version: 0, values: next }, null, 2)) + 1 > 1024 * 1024) throw new Error('Plugin settings exceed 1 MiB.')
    await writeJsonFileAtomic(path, { version: 0, values: next })
    return { values, revision: revision(next) }
  }
}
