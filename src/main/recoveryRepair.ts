import { parsePluginConfiguration, parsePluginHostSettings, serializePluginHostSettings } from './plugins/pluginRegistration'
import pluginDefaults from '../../data/config/plugins.json'
import { normalizeSubagentPackageSettings } from '@shared/subagentPackages'
import { normalizeUsageSettings } from '@shared/usageMeter'
import { createParameterPresetParser, normalizeModelProvider, normalizeProviderModel, usageFromRaw, usageToRaw } from './config/modelConfigMapper'
import { isSearchTool, searchToolConfig, searchToolIds } from '@shared/searchTools'
import { parseSearchTools } from './config/searchTools'
import { normalizeAnthropicUseBearer } from '@shared/modelConfig'
import { mcpTimeoutSeconds, normalizeMcpDefinition } from './config/mcpServerConfigMapper'
import { parseMcpToolCatalog, parseMcpDisabledTools } from '@shared/mcpCatalog'
import { normalizeMcpHttpHeaders } from '@shared/mcpHeaders'
import { parsePlatformValue, isPlatformValue, platformKeys, platformArguments, platformStringRecord, platformText, type PlatformKey } from '@shared/platformValue'
import { compressionPromptError } from '@shared/summaryPrompt'
import { requireDataVersion } from '@shared/dataVersion'
import { UI_FONT_SIZE_MAX, UI_FONT_SIZE_MIN } from '@shared/uiPreferences'
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import settingsDefaults from '../../data/config/settings.json'
import modelDefaults from '../../data/config/models.json'
import subagentDefaults from '../../data/config/subagents.json'
import skillsDefaults from '../../data/config/skills.json'
import mcpDefaults from '../../data/config/mcps.json'
import { normalizeToolSettings } from '@shared/toolPackages'
import toolsDefaults from '../../data/config/tools.json'
import projectDefaultsDocument from '../../data/config/projects.json'
import { defaultCapabilities, parseCapabilities, serializeCapabilities } from '@shared/agentCapabilities'
import { errorDetail, recoverableAuxiliaryFiles, resettableConfigFiles, type ResettableConfigFile, type RecoveryFile, type RecoveryFileStatus, type RecoveryRepairResult } from '@shared/recovery'
import { parseInputHistoryStore } from './inputHistoryStore'
import { validateAvatarChoice } from './avatarImage'
import { PreferenceMemoryStore } from './agent/preferenceMemoryStore'
import { samePath } from './pathContainment'
import { normalizeAppConfigSnapshot } from './config/appConfig'
import { mergeSettings, type RawAppConfig, type RawAppSettings } from './config/rawAppConfig'
import { createPreservationDirectory } from './recoveryData'
import { writeTextFileAtomic } from './atomicJson'
import { parseProjectStore } from './projectStore'
import { iconChoiceFromRaw, repairIconChoice, normalizeAvatarRequest } from '@shared/iconChoice'
import { expertSelection } from '@shared/expert'
import { normalizeSkillsConfig } from './skillsStore'
import { DEFAULT_WORKSPACE_PROJECT_ID } from '@shared/types'
import { inspectProjectStorageRepair, repairProjectsForStartup, readRepairProjectDocument } from './recoveryProjectStorage'
import { getInputHistoryFile, getProjectStoreFile } from './config/dataDir'
import { validateExecutionStorageDirectory } from './executionStorageValidation'
import { normalizeExpertPackageSettings } from '@shared/expertPackages'
import { expertMcpRegistrations } from '@shared/expertMcp'
import expertDefaults from '../../data/config/experts.json'
import { packageExists, repairExpertTransaction } from './expertPackages'
import { repairResourcePackageEdit, resourceEditJournal } from './resourcePackageEdit'
import { parseGlobalResourceSources, parseResourceEntries, parseResourcePackages, parseResourceSources, requireResourceKey } from '@shared/resourceTree'
import { newResourceKey } from './resourceRegistration'
import { repairSubagentTransaction } from './subagentPackages'

const { version: _projectDefaultsVersion, ...projectDefaults } = projectDefaultsDocument
type RecordValue = Record<string, unknown>
const isObject = (value: unknown): value is RecordValue => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const projectCapabilityDefaults = serializeCapabilities(defaultCapabilities)
const templates: Record<string, unknown> = {
  'settings.json': settingsDefaults,
  'experts.json': expertDefaults,
  'plugins.json': pluginDefaults,
  // Provider/model defaults belong to the bundled creation template, not the
  // user document written by writeRawModelsConfig.
  'models.json': { version: modelDefaults.version, providers: modelDefaults.providers },
  'subagents.json': { version: subagentDefaults.version, order: subagentDefaults.order, disabled: [], external_directories: [], packages: [] },
  'mcps.json': mcpDefaults, 'skills.json': skillsDefaults, 'tools.json': toolsDefaults
}

function salvageMcpEntries(raw: unknown, parse: (value: unknown) => Record<string, string>) {
  const kept = new Map<string, string>()
  for (const [name, value] of Object.entries(isObject(raw) ? raw : {})) {
    try {
      const [entry] = Object.entries(parse({ [name]: value }))
      if (!kept.has(entry[0])) kept.set(...entry)
    } catch { /* Invalid entries remain in the preservation copy. */ }
  }
  return Object.fromEntries(kept)
}

class Repair {
  fields: string[] = []
  constructor(readonly file: string) {}
  record(path: string): void {
    this.fields.push(`${this.file}: ${path}`)
    if (this.fields.length > 10_000) throw new Error('Too many repairable fields; review this file manually.')
  }
  replace(object: RecordValue, key: string, fallback: unknown, path: string): void {
    Object.defineProperty(object, key, { value: structuredClone(fallback), enumerable: true, configurable: true, writable: true })
    this.record(path)
  }
  mcpField(server: RecordValue, path: string, key: string, parse: (raw: unknown) => unknown, fallback: (raw: unknown) => unknown): void {
    const raw = server[key]
    if (raw === undefined) return
    try { parsePlatformValue(raw, parse, key); return } catch { /* Recover each branch independently. */ }
    const branches = isPlatformValue(raw) && isObject(raw.$platform)
      ? Object.entries(raw.$platform).filter(([name]) => platformKeys.includes(name as PlatformKey)) : []
    const next = branches.length ? { $platform: Object.fromEntries(branches.map(([name, value]) => {
      try { parse(value); return [name, value] }
      catch { return [name, fallback(value)] }
    })) } : fallback(isPlatformValue(raw) ? undefined : raw)
    this.replace(server, key, next, `${path}.${key}`)
  }
  // Walk only schema fields; never rewrite arbitrary provider parameters or
  // match user list entries by position. Valid false, zero and empty lists stay.
  fill(object: RecordValue, defaults: RecordValue, path = '', validators: Record<string, (value: unknown) => unknown> = {}): void {
    for (const [key, fallback] of Object.entries(defaults)) {
      const field = path ? `${path}.${key}` : key
      const value = object[key]
      // A default such as null does not describe every accepted current value.
      const validate = validators[field]
      if (validate) {
        try { validate(value) } catch { this.replace(object, key, fallback, field) }
        continue
      }
      const valid = fallback === null ? value === null || typeof value === 'string'
        : Array.isArray(fallback) ? Array.isArray(value)
          : isObject(fallback) ? isObject(value) : typeof value === typeof fallback
      if (!valid) this.replace(object, key, fallback, field)
      else if (isObject(fallback)) this.fill(value as RecordValue, fallback, field, validators)
    }
  }
  choice(object: RecordValue, key: string, values: readonly string[], fallback: string, path: string): void {
    if (!values.includes(object[key] as string)) this.replace(object, key, fallback, `${path}.${key}`)
  }
  number(object: RecordValue, key: string, min: number, max: number, fallback: number, path: string, integer = true): void {
    const value = object[key]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      this.replace(object, key, fallback, `${path}.${key}`)
    }
  }
  list(value: unknown, path: string): RecordValue[] {
    if (!Array.isArray(value) || value.length > 10_000) throw new Error(`${path}: expected a list of at most 10000 items; no safe item identity can be inferred.`)
    return value.map((item, index) => {
      if (!isObject(item)) throw new Error(`${path}[${index}]: invalid item; cannot infer its identity.`)
      return item
    })
  }
  // A broken identity has no default. Keep the original in the preservation
  // copy and let valid registrations in the same file remain available.
  registrations(owner: RecordValue, key: string, path: string, repair: (entry: RecordValue, index: number) => void): void {
    const items = owner[key] as unknown[]
    const kept: RecordValue[] = []
    for (const [index, item] of items.entries()) {
      if (isObject(item)) {
        try { repair(item, index); kept.push(item); continue } catch { /* Isolate this registration only. */ }
      }
      this.record(`${path}[${index}] (isolated unreadable registration)`)
    }
    if (kept.length !== items.length) owner[key] = kept
  }
  resourceTree(owner: RecordValue, field: 'sources' | 'packages' | 'skill_sources' | 'tool_sources' | 'entries', path: string = field, required = false): void {
    if (owner[field] === undefined && !required) return
    const raw = owner[field]
    if (!Array.isArray(raw)) { this.replace(owner, field, [], path); return }
    const kept: RecordValue[] = []
    const validate = field === 'entries' ? parseResourceEntries : field === 'packages' ? parseResourcePackages : field === 'sources' ? parseGlobalResourceSources : parseResourceSources
    for (const [index, entry] of raw.entries()) {
      if (isObject(entry)) {
        if (field === 'packages') {
          this.resourceTree(entry, 'skill_sources', `${path}[${index}].skill_sources`, true)
          this.resourceTree(entry, 'tool_sources', `${path}[${index}].tool_sources`, true)
        } else if (field !== 'entries') this.resourceTree(entry, 'entries', `${path}[${index}].entries`, true)
        try { validate([...kept, entry]); kept.push(entry); continue } catch { /* Keep the damaged registration in the preservation copy. */ }
      }
      this.record(`${path}[${index}] (isolated unreadable registration)`)
    }
    if (kept.length !== raw.length) owner[field] = kept
  }
  capabilities(owner: RecordValue, defaults: RecordValue, path: string): void {
    const field = `${path}.capabilities`
    if (!isObject(owner.capabilities)) this.replace(owner, 'capabilities', defaults, field)
    this.validated(owner.capabilities as RecordValue, defaults, parseCapabilities, field)
  }
  searchTools(settings: RecordValue): void {
    const tools = settings.search_tools
    if (tools === undefined) return
    if (!isObject(tools)) {
      const enabledByDefault = searchToolIds.filter(id => searchToolConfig(undefined, id).enabled)
      this.replace(settings, 'search_tools', Object.fromEntries(enabledByDefault.map(id => [id, { enabled: false }])), 'search_tools')
      return
    }
    for (const [id, item] of Object.entries(tools)) {
      const path = `search_tools.${id}`
      if (!isSearchTool(id)) {
        delete tools[id]
        this.record(path)
      } else if (!isObject(item)) {
        this.replace(tools, id, { enabled: false }, path)
      } else {
        const hadKey = Object.hasOwn(item, 'api_key')
        this.validated(item, { enabled: false }, entry => parseSearchTools({ [id]: entry }), path)
        // Never turn a damaged credential into an anonymous request.
        if (hadKey && !Object.hasOwn(item, 'api_key') && item.enabled !== false) {
          this.replace(item, 'enabled', false, `${path}.enabled`)
        }
      }
    }
  }
  // Test each setting in an otherwise valid default document using the actual
  // parser. Recovery must not maintain a second set of accepted modes or IDs.
  validated(object: RecordValue, defaults: RecordValue, validate: (value: RecordValue) => unknown, path = ''): void {
    const checkListSizes = (value: RecordValue, template: RecordValue, path: string): void => {
      for (const [key, fallback] of Object.entries(template)) {
        const field = path ? `${path}.${key}` : key
        const entry = value[key]
        if (Array.isArray(entry) && entry.length > 10_000) throw new Error(`${field}: too many selection items; review this file manually.`)
        if (isObject(entry) && isObject(fallback)) checkListSizes(entry, fallback, field)
      }
    }
    checkListSizes(object, defaults, path)
    validate(defaults)
    const accepts = (value: RecordValue): boolean => {
      try { validate(value); return true } catch { return false }
    }
    if (accepts(object)) return
    for (const [key, fallback] of Object.entries(defaults)) {
      const field = path ? `${path}.${key}` : key
      const validateField = (value: unknown) => validate({ ...defaults, [key]: value })
      if (accepts({ ...defaults, [key]: object[key] })) continue
      if (isObject(object[key]) && isObject(fallback)) {
        this.validated(object[key], fallback, validateField, field)
      } else {
        // Lists without item defaults are one setting. Never invent an ID or
        // infer item defaults by matching positions in the bundled list.
        this.replace(object, key, fallback, field)
      }
    }
    for (const key of Object.keys(object)) {
      if (Object.hasOwn(defaults, key) || accepts({ ...defaults, [key]: object[key] })) continue
      // Optional maps (expert modes, provider parameters, image limits) may
      // contain independent entries even when the bundled file omits the map.
      const value = object[key]
      if (isObject(value) && accepts({ ...defaults, [key]: {} })) {
        const validMap = (map: RecordValue) => accepts({ ...defaults, [key]: map })
        const kept = Object.fromEntries(Object.entries(value).filter(([name, entry]) => validMap({ [name]: entry })))
        // Individually valid dimensions can contradict each other. There is
        // no basis for preferring one side, but the other constraints stand.
        if (key === 'image_limits' && !validMap(kept)) {
          delete kept.min_short_side
          delete kept.max_long_side
        }
        if (validMap(kept)) {
          this.replace(object, key, kept, path ? `${path}.${key}` : key)
          continue
        }
      }
      delete object[key]
      this.record(path ? `${path}.${key}` : key)
    }
    validate(object)
  }
}

function validateConfig(file: string, value: RecordValue): void {
  requireDataVersion(value, ['subagents.json', 'skills.json', 'tools.json'].includes(file) ? 1 : 0, file)
  if (file === 'subagents.json') { normalizeSubagentPackageSettings(value, true); return }
  if (file === 'plugins.json') { parsePluginConfiguration(value); return }
  if (file === 'experts.json') { normalizeExpertPackageSettings(value, true); return }
  if (file === 'skills.json') { normalizeSkillsConfig(value, true); return }
  if (file === 'tools.json') { normalizeToolSettings(value, true); return }
  const raw: RawAppConfig = {
    settings: structuredClone(settingsDefaults) as RawAppConfig['settings'], providers: [], subagents: [], mcp_servers: []
  }
  if (file === 'settings.json') raw.settings = value
  else if (file === 'models.json') {
    if (!Array.isArray(value.providers)) throw new Error('Invalid provider list.')
    raw.providers = value.providers
  } else {
    if (!Array.isArray(value.mcp_servers) || value.mcp_servers.length > 1000) throw new Error('Invalid MCP server list.')
    raw.mcp_servers = value.mcp_servers
  }
  normalizeAppConfigSnapshot(raw)
}

export function repairDocument(file: string, input: unknown): { value: RecordValue; fields: string[]; unresolved?: string[] } {
  if (!isObject(input)) throw new Error('Document is not a JSON object; use reset.')
  const value = structuredClone(input)
  const repair = new Repair(file)
  const unresolved: string[] = []
  const version = ['subagents.json', 'skills.json', 'tools.json'].includes(file) ? 1 : 0
  if (value.version !== version) {
    repair.replace(value, 'version', version, 'version')
  }
  if (file === 'input_history.json') {
    repair.number(value, 'maxHistory', 1, Number.MAX_SAFE_INTEGER, 100, 'inputHistory')
    if (Array.isArray(value.items)) {
      const readable = value.items.filter((item, index) => {
        if (isObject(item) && typeof item.text === 'string') return true
        unresolved.push(`${file}: items[${index}] could not be recovered; the original entry is retained in the preservation copy.`)
        return false
      })
      if (unresolved.length) {
        // An entirely unreadable history must not be replaced by an empty one.
        // Mixed files can expose the usable entries after preserving all bytes.
        if (!readable.length) throw new Error(unresolved.join('\n'))
        repair.replace(value, 'items', readable, 'items (recovered readable entries)')
      }
    }
    // Validate with the normal reader, but do not write its pruning/deduplication
    // result during rescue: retain every original entry and its metadata.
    parseInputHistoryStore(value)
  } else if (file === 'projects.json') {
    // Project IDs, names and timestamps have no recoverable defaults.
    // Never replace a project list or generate IDs behind existing DB records.
    for (const [index, project] of repair.list(value.projects, 'projects').entries()) {
      const path = `projects[${index}]`
      repair.fill(project, { pinned: false, collapsed: false, prompt: projectDefaults.prompt }, path)
      if (project.id === DEFAULT_WORKSPACE_PROJECT_ID && project.pinned !== false) repair.replace(project, 'pinned', false, `${path}.pinned`)
      repair.fill(project, { ...projectDefaults, sourceFolders: [] }, path)
      if (compressionPromptError(project.compression_prompt)) repair.replace(project, 'compression_prompt', '', `${path}.compression_prompt`)
      if (project.access_mode !== undefined) repair.choice(project, 'access_mode', ['strict_approval', 'smart_approval', 'full_access'], 'smart_approval', path)
      repair.capabilities(project, projectCapabilityDefaults, path)
      try { iconChoiceFromRaw(project.icon_choice) } catch { repair.replace(project, 'icon_choice', repairIconChoice(project.icon_choice), `${path}.icon_choice`) }
      try { expertSelection(project.expert) } catch { repair.replace(project, 'expert', expertSelection(undefined), `${path}.expert`) }
    }
    parseProjectStore(value)
  } else {
    if (!templates[file]) throw new Error('Unsupported repair file.')
    if (file === 'settings.json' || file === 'models.json' || file === 'mcps.json' || file === 'tools.json') repair.fill(value, templates[file] as RecordValue, '',
      file === 'settings.json' ? { 'profile.assistant.new_avatar': normalizeAvatarRequest } : {})
    if (file === 'settings.json') {
      repair.searchTools(value)
      const assistant = (value.profile as RecordValue).assistant as RecordValue
      try {
        const choice = iconChoiceFromRaw(assistant.icon_choice)
        if (choice) validateAvatarChoice(choice)
      } catch {
        let restored = repairIconChoice(assistant.icon_choice)
        try { if (restored) validateAvatarChoice(iconChoiceFromRaw(restored)) } catch { restored = undefined }
        repair.replace(assistant, 'icon_choice', restored, 'profile.assistant.icon_choice')
      }
      for (const [key, choices] of Object.entries({ theme: ['system', 'light', 'dark'], chat_content_width: ['narrow', 'wide', 'adaptive'],
        diff_view_mode: ['inline', 'side_by_side'], attachment_text_overflow: ['truncate', 'error'], log_level: ['trace', 'debug', 'info', 'warn', 'error', 'off'] })) {
        repair.choice(value, key, choices, (settingsDefaults as RecordValue)[key] as string, 'settings')
      }
      for (const [key, min, max] of [['font_size', UI_FONT_SIZE_MIN, UI_FONT_SIZE_MAX], ['sidebar_width', 220, 420], ['workspace_panel_width', 320, Number.MAX_SAFE_INTEGER], ['log_retention_days', 0, 3650],
        ['max_model_calls_per_run', 0, 9999], ['attachment_text_max_chars', 1000, 2_000_000]] as const) {
        repair.number(value, key, min, max, settingsDefaults[key], 'settings')
      }
      repair.number(value.speech_reply as RecordValue, 'speed', 0.25, 4, settingsDefaults.speech_reply.speed, 'speech_reply', false)
      repair.validated(value, settingsDefaults, settings => validateConfig(file, settings))
    } else if (file === 'subagents.json') {
      if ('subagents' in value) throw new Error('Subagent array configuration is no longer supported. Create or import Agent packages; the original configuration is retained.')
      repair.resourceTree(value, 'packages')
      repair.validated(value, templates[file] as RecordValue, value => normalizeSubagentPackageSettings(value, true))
    } else if (file === 'experts.json') {
      repair.resourceTree(value, 'packages')
      for (const [index, entry] of ((value.packages ?? []) as RecordValue[]).entries()) {
        if (!isObject(entry.settings) || entry.settings.mcp_servers === undefined) continue
        const settings = entry.settings, path = `packages[${index}].settings.mcp_servers`, raw = settings.mcp_servers
        if (!Array.isArray(raw)) { repair.replace(settings, 'mcp_servers', [], path); continue }
        const kept: RecordValue[] = []
        for (const [position, server] of raw.entries()) {
          try { expertMcpRegistrations([...kept, server]); kept.push(server); continue } catch { /* Unreadable identities remain in the preservation copy. */ }
          repair.record(`${path}[${position}] (isolated unreadable registration)`)
        }
        settings.mcp_servers = kept
      }
      repair.validated(value, expertDefaults, value => normalizeExpertPackageSettings(value, true))
    } else if (file === 'plugins.json') {
      if (value.expert_scopes !== undefined) {
        if (!isObject(value.expert_scopes)) repair.replace(value, 'expert_scopes', {}, 'expert_scopes')
        for (const [key, scope] of Object.entries(value.expert_scopes as RecordValue)) {
          try {
            requireResourceKey(key)
            if (!isObject(scope)) throw new Error('Invalid expert plugin scope.')
            if ('expert_scopes' in scope) { delete scope.expert_scopes; repair.record(`expert_scopes.${key}.expert_scopes`) }
            const fixed = repairDocument('plugins.json', scope)
            ;(value.expert_scopes as RecordValue)[key] = fixed.value
            for (const field of fixed.fields) repair.record(`expert_scopes.${key}.${field}`)
          } catch {
            delete (value.expert_scopes as RecordValue)[key]
            repair.record(`expert_scopes.${key} (isolated unreadable registration)`)
          }
        }
      }
      for (const field of ['plugins', 'order']) if (value[field] !== undefined && !Array.isArray(value[field])) repair.replace(value, field, [], field)
      const kept: RecordValue[] = []
      for (const [index, entry] of ((value.plugins ?? []) as unknown[]).entries()) {
        try {
          if (!isObject(entry)) throw new Error('Invalid entry')
          const defaults = serializePluginHostSettings(parsePluginHostSettings({ id: entry.id }))
          if (isObject(entry.resources)) for (const kind of ['skill', 'tool', 'prompt']) {
            if (entry.resources[kind] === undefined) continue
            const tree = { entries: entry.resources[kind] }
            repair.resourceTree(tree, 'entries', `plugins[${index}].resources.${kind}`)
            entry.resources[kind] = tree.entries
          }
          repair.validated(entry, { ...defaults }, parsePluginHostSettings, `plugins[${index}]`)
          parsePluginConfiguration({ version: 0, plugins: [...kept, entry] })
          kept.push(entry)
        } catch { repair.record(`plugins[${index}] (isolated unreadable registration)`) }
      }
      if (kept.length !== ((value.plugins ?? []) as unknown[]).length) value.plugins = kept
      const order = ((value.order ?? []) as unknown[]).filter((key, index, list) => {
        try { requireResourceKey(key); return list.indexOf(key) === index } catch { return false }
      })
      if (order.length !== ((value.order ?? []) as unknown[]).length) repair.replace(value, 'order', order, 'order')
    } else if (file === 'models.json') {
      const providerIds = new Set<string>()
      const modelIds = new Set<string>()
      repair.registrations(value, 'providers', 'providers', (provider, index) => {
        const path = `providers[${index}]`
        const identity = { id: provider.id, name: provider.id, protocol: provider.protocol, base_url: provider.base_url }
        const connection = (input: RecordValue) => normalizeModelProvider({ ...input, models: [] }, index)
        const { id, protocol } = connection(identity)
        if (providerIds.has(id)) throw new Error('Duplicate provider ID.')
        const bearerPath = `${path}.anthropic_use_bearer`
        repair.fill(provider, { models: [], anthropic_use_bearer: false }, path, {
          [bearerPath]: value => normalizeAnthropicUseBearer(value, bearerPath)
        })
        try { iconChoiceFromRaw(provider.icon_choice) } catch { repair.replace(provider, 'icon_choice', repairIconChoice(provider.icon_choice), `${path}.icon_choice`) }
        if (provider.usage !== undefined) {
          const defaults = usageToRaw(normalizeUsageSettings(undefined, provider.base_url as string))!
          if (!isObject(provider.usage)) repair.replace(provider, 'usage', defaults, `${path}.usage`)
          else for (const [key, fallback] of Object.entries(defaults)) {
            // Keep valid optional values and credentials; repair only the damaged field.
            try { usageFromRaw({ [key]: provider.usage[key] }, provider.base_url as string) }
            catch { repair.replace(provider.usage, key, fallback, `${path}.usage.${key}`) }
          }
        }
        repair.validated(provider, identity, connection, path)
        providerIds.add(id)
        repair.registrations(provider, 'models', `${path}.models`, (model, modelIndex) => {
          const modelPath = `${path}.models[${modelIndex}]`
          repair.fill(model, modelDefaults.model_defaults, modelPath)
          repair.choice(model, 'parameter_preset_mode', ['protocol_default', 'custom', 'none'], modelDefaults.model_defaults.parameter_preset_mode, modelPath)
          repair.number(model, 'max_context_tokens', 2000, Number.MAX_SAFE_INTEGER, modelDefaults.model_defaults.max_context_tokens, modelPath)
          repair.number(model, 'max_output_tokens', 0, Number.MAX_SAFE_INTEGER, modelDefaults.model_defaults.max_output_tokens, modelPath)
          repair.number(model, 'context_compression_threshold', 0.1, 0.95, modelDefaults.model_defaults.context_compression_threshold, modelPath, false)
          if (Number(model.max_output_tokens) >= Number(model.max_context_tokens)) {
            repair.replace(model, 'max_output_tokens', modelDefaults.model_defaults.max_output_tokens < Number(model.max_context_tokens)
              ? modelDefaults.model_defaults.max_output_tokens : 0, `${modelPath}.max_output_tokens`)
          }
          const parse = (input: RecordValue) => normalizeProviderModel(input, index, modelIndex, protocol)
          if (Array.isArray(model.parameter_presets)) {
            const presetsPath = `${modelPath}.parameter_presets`
            repair.registrations(model, 'parameter_presets', presetsPath, createParameterPresetParser(presetsPath))
          }
          // A custom preset reference must be checked against this model's
          // recovered presets, never against the protocol's default list.
          repair.validated(model, { ...modelDefaults.model_defaults, id: model.id, model: model.model,
            max_context_tokens: model.max_context_tokens, max_output_tokens: model.max_output_tokens },
            input => parse({ ...input, default_parameter_preset_id: undefined }), modelPath)
          try { parse(model) } catch {
            delete model.default_parameter_preset_id
            repair.record(`${modelPath}.default_parameter_preset_id`)
          }
          const modelId = parse(model).id
          if (modelIds.has(modelId)) throw new Error('Duplicate model ID.')
          modelIds.add(modelId)
        })
      })
    } else if (file === 'skills.json') {
      repair.resourceTree(value, 'sources', 'sources', true)
      if (value.disabled_skills !== undefined) {
        if (!Array.isArray(value.disabled_skills)) repair.replace(value, 'disabled_skills', [], 'disabled_skills')
        else {
          const valid = [...new Set(value.disabled_skills.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())))]
          if (valid.length !== value.disabled_skills.length) repair.replace(value, 'disabled_skills', valid, 'disabled_skills')
        }
      }
      // Directory IDs and paths have no safe replacement; validate rather than
      // inventing new roots or dropping existing directories.
    } else if (file === 'tools.json') {
      repair.resourceTree(value, 'sources')
      for (const field of ['order', 'disabled_tools']) {
        const list = value[field]
        if (!Array.isArray(list)) continue
        const valid = list.filter(item => typeof item === 'string' && item)
        if (list.length !== valid.length) repair.replace(value, field, valid, field)
      }
    } else if (file === 'mcps.json') {
      const servers = (value.mcp_servers as unknown[]).filter(isObject)
      const occupied = servers.flatMap(server => { try { return [{ key: requireResourceKey(server.key) }] } catch { return [] } })
      const keys = new Set<string>()
      const ids = new Set<string>()
      repair.registrations(value, 'mcp_servers', 'mcp_servers', (server, index) => {
        const path = `mcp_servers[${index}]`
        if (server.key !== undefined) {
          try {
            const key = requireResourceKey(server.key)
            if (keys.has(key)) throw new Error('Duplicate MCP key.')
          } catch {
            const key = newResourceKey(occupied)
            repair.replace(server, 'key', key, `${path}.key`)
            occupied.push({ key })
          }
        }
        if (server.enabled !== undefined && typeof server.enabled !== 'boolean') repair.replace(server, 'enabled', false, `${path}.enabled`)
        if (server.name !== undefined && typeof server.name !== 'string') repair.replace(server, 'name', server.id, `${path}.name`)
        for (const field of ['startup_timeout_sec', 'tool_timeout_sec'] as const) {
          try { mcpTimeoutSeconds(server[field], field) }
          catch { repair.replace(server, field, mcpTimeoutSeconds(undefined, field), `${path}.${field}`) }
        }
        repair.mcpField(server, path, 'http_headers', normalizeMcpHttpHeaders, value => salvageMcpEntries(value, normalizeMcpHttpHeaders))
        // Only reset unused endpoints. Never infer a connection from a damaged address or command.
        if (server.type === 'http' || server.type === 'sse') repair.mcpField(server, path, 'command', platformText, () => '')
        if (server.type === 'stdio') repair.mcpField(server, path, 'url', platformText, () => '')
        // A positional argument list is a unit. Removing one item can change the meaning of the rest.
        let launchChanged = false
        const resetLaunchValue = (value: unknown) => { launchChanged = true; return value }
        repair.mcpField(server, path, 'args', platformArguments, () => resetLaunchValue([]))
        repair.mcpField(server, path, 'working_dir', platformText, () => resetLaunchValue(''))
        repair.mcpField(server, path, 'env', platformStringRecord, value => resetLaunchValue(salvageMcpEntries(value, platformStringRecord)))
        try { parseMcpToolCatalog(server.tool_catalog) } catch {
          const raw = isObject(server.tool_catalog) ? server.tool_catalog : {}
          let catalog: ReturnType<typeof parseMcpToolCatalog>
          try { catalog = parseMcpToolCatalog({ ...raw, tools: [] }) } catch { /* The connection identity cannot be recovered. */ }
          if (catalog && Array.isArray(raw.tools)) {
            const seen = new Set<string>()
            const tools = raw.tools.flatMap(tool => {
              try {
                const parsed = parseMcpToolCatalog({ ...catalog, tools: [tool] })!.tools[0]
                if (seen.has(parsed.name)) return []
                seen.add(parsed.name)
                return [parsed]
              } catch { return [] }
            })
            repair.replace(server, 'tool_catalog', { ...catalog, tools }, `${path}.tool_catalog`)
          } else {
            delete server.tool_catalog
            repair.record(`${path}.tool_catalog`)
          }
        }
        try { parseMcpDisabledTools(server.disabled_tools) } catch {
          const names = Array.isArray(server.disabled_tools) ? server.disabled_tools : []
          repair.replace(server, 'disabled_tools', [...new Set(names.filter(name => typeof name === 'string' && name))], `${path}.disabled_tools`)
        }
        // Use the regular parser, including its platform-specific argument and environment rules.
        const { id, key, type, enabled } = normalizeMcpDefinition(server, index)
        if (type === 'stdio' && enabled && launchChanged) repair.replace(server, 'enabled', false, `${path}.enabled`)
        if (ids.has(id)) throw new Error('Duplicate MCP server ID.')
        ids.add(id)
        if (key !== undefined) keys.add(key)
      })
    }
    validateConfig(file, value)
  }
  return { value, fields: [...new Set(repair.fields)], ...(unresolved.length ? { unresolved } : {}) }
}

interface RepairCandidate { file: RecoveryFile; path: string; before: string | undefined; after: string; fields: string[]; unresolved?: string[] }
export interface RecoveryRepairPlan { candidates: RepairCandidate[]; issues: string[]; files: RecoveryFileStatus[] }

export function requireRecoveryFile(file: unknown): RecoveryFile {
  if (file !== 'projects.json' && !resettableConfigFiles.includes(file as typeof resettableConfigFiles[number])
    && !recoverableAuxiliaryFiles.includes(file as typeof recoverableAuxiliaryFiles[number])) {
    throw new Error('Select exactly one supported file to repair.')
  }
  return file as RecoveryFile
}

async function readRepairFile(path: string): Promise<string | undefined> {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > 16 * 1024 ** 2) throw new Error('Expected a regular file no larger than 16 MiB.')
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function inspectMemoryWithoutProjects(root: string): Promise<void> {
  // A read-only SQLite open can still create WAL bookkeeping. Inspect only copies.
  const staged = await mkdtemp(join(tmpdir(), 'anas-memory-repair-check-'))
  try {
    await mkdir(join(staged, 'db'))
    for (const name of ['memory.sqlite', 'memory.sqlite-wal', 'memory.sqlite-shm', 'memory.sqlite-journal', 'MEMORY.md']) {
      const source = join(root, 'db', name)
      const info = await lstat(source).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (!info) continue
      if (!info.isFile()) throw new Error(`Expected a regular preference memory file: ${source}`)
      await copyFile(source, join(staged, 'db', name))
    }
    PreferenceMemoryStore.validateDirectory(staged)
  } finally { await rm(staged, { recursive: true, force: true }) }
}

const withoutBom = (text: string) => text.replace(/^\uFEFF/, '')
const documentText = (value: RecordValue) => `${JSON.stringify(value, null, 2)}\n`

// Only application-owned configuration is eligible for unattended recovery.
// Never use the full recovery inspection here: it also examines user data.
function startupReplacement(file: ResettableConfigFile, original: string): string | undefined {
  const text = withoutBom(original)
  // The normal readers expect plain UTF-8. Keep all other bytes for a BOM-only repair.
  const encodingChange = text !== original ? text : undefined
  let input: unknown
  try { input = JSON.parse(text) }
  catch (error) { if (!(error instanceof SyntaxError)) throw error }
  const defaults = templates[file] as RecordValue
  if (!isObject(input)) {
    validateConfig(file, defaults)
    return documentText(defaults)
  }
  // Other declared formats belong to explicit recovery, not an implicit migration.
  if (typeof input.version === 'number' && input.version !== defaults.version) return
  if (file === 'settings.json') {
    // Optional fields are normally supplied by the reader, not written to disk.
    const merged = mergeSettings(settingsDefaults as RawAppSettings, input)
    const repaired = repairDocument(file, { ...merged, version: input.version })
    return repaired.fields.length ? documentText(repaired.value) : encodingChange
  }
  try {
    validateConfig(file, input)
    return encodingChange
  } catch {
    return documentText(repairDocument(file, input).value)
  }
}

// Pending resource edits use the exact configuration bytes to decide which
// side of a transaction committed. Leave those files to their owning store.
async function hasPendingEdit(root: string, file: ResettableConfigFile): Promise<boolean> {
  if (file === 'subagents.json') return packageExists(join(root, 'subagents/.transaction'))
  if (file === 'experts.json' && await packageExists(join(root, 'experts/.transaction'))) return true
  if (file === 'skills.json' || file === 'tools.json' || file === 'experts.json') {
    return packageExists(resourceEditJournal(join(root, 'config', file)))
  }
  if (file === 'plugins.json' && await packageExists(join(root, 'plugins'))) {
    return (await readdir(join(root, 'plugins'))).some(name => /^\.transaction-(?:remove|replace)-/.test(name))
  }
  return false
}

export async function recoverStartupConfiguration(dataDir: string, destination: string): Promise<string | undefined> {
  const root = await realpath(dataDir)
  const config = join(root, 'config')
  const pending = await Promise.all(resettableConfigFiles.map(async file => {
    const path = join(config, file)
    const before = await readFile(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!before) return
    const after = startupReplacement(file, before.toString('utf8'))
    if (!after || await hasPendingEdit(root, file)) return
    const verify = async () => {
      if (!samePath(await realpath(config), config) || !(await lstat(path)).isFile()) {
        throw new Error(`Cannot repair a linked configuration: ${path}`)
      }
      if (!(await readFile(path)).equals(before)) throw new Error(`Configuration changed during repair: ${path}`)
    }
    await verify()
    return { file, path, before, after, verify }
  }))
  const changes = pending.filter(item => item !== undefined)
  if (!changes.length) return
  const saved = await createPreservationDirectory(root, destination)
  const originals = join(saved, 'config')
  await mkdir(originals, { mode: 0o700 })
  for (const { file, before } of changes) {
    await writeFile(join(originals, file), before, { flag: 'wx', mode: 0o600, flush: true })
  }
  for (const { path, after, verify } of changes) await writeTextFileAtomic(path, after, verify)
  return saved
}

export async function inspectRecoveryRepair(dataDir: string): Promise<RecoveryRepairPlan> {
  const root = await realpath(dataDir)
  const plan: RecoveryRepairPlan = { candidates: [], issues: [], files: [] }
  for (const file of [...resettableConfigFiles, 'projects.json', ...recoverableAuxiliaryFiles] as const) {
    const auxiliary = recoverableAuxiliaryFiles.includes(file as typeof recoverableAuxiliaryFiles[number])
    const path = file === 'experts/.transaction' || file === 'subagents/.transaction' ? join(root, file)
      : file === 'projects.json' ? getProjectStoreFile(root)
        : file === 'input_history.json' ? getInputHistoryFile(root) : join(root, 'config', file)
    const status: RecoveryFileStatus = { name: file, path, repairableFields: [] }
    plan.files.push(status)
    try {
      if (file === 'experts/.transaction' || file === 'subagents/.transaction' || file === 'skills.json.edit' || file === 'tools.json.edit' || file === 'experts.json.edit') {
        if (await packageExists(path)) status.repairableFields = [file]
        continue
      }
      // Do not repair through source directory links.
      const parent = await realpath(dirname(path)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return dirname(path)
        throw error
      })
      if (!samePath(parent, dirname(path))) throw new Error('Linked configuration directories must be handled manually.')
      const before = file === 'projects.json' ? await readRepairProjectDocument(root) : await readRepairFile(path)
      // These optional stores are created by their owners when first needed.
      if (before === undefined && (auxiliary || file === 'experts.json' || file === 'plugins.json')) continue
      if (before === undefined && file === 'projects.json') {
        await validateExecutionStorageDirectory(root, { requireEmptyConversations: true })
        await inspectMemoryWithoutProjects(root)
        continue
      }
      const text = before === undefined || auxiliary || file === 'projects.json' ? before : withoutBom(before)
      const repaired = repairDocument(file, text === undefined ? {} : JSON.parse(text))
      if (repaired.unresolved?.length) status.error = repaired.unresolved.join('\n')
      if (file === 'projects.json') {
        const storage = await inspectProjectStorageRepair(root, before!, JSON.stringify(repaired.value))
        repaired.fields.push(...storage.fields)
        if (storage.issues.length) status.error = storage.issues.join('\n')
      }
      const needsRepair = repaired.fields.length > 0 || text === undefined
      if (text !== before) repaired.fields.push(`${file}: UTF-8 BOM`)
      status.repairableFields = repaired.fields
      if (needsRepair || text !== before) plan.candidates.push({ file, path, before, after: needsRepair ? documentText(repaired.value) : text, fields: repaired.fields, unresolved: repaired.unresolved })
    } catch (error) { status.error = errorDetail(error) }
  }
  plan.issues = plan.files.flatMap((file) => file.error ? [`${file.name}: ${file.error}`] : [])
  return plan
}

export async function repairRecoveryData(dataDir: string, file: RecoveryFile, preserve: () => Promise<string>): Promise<RecoveryRepairResult> {
  requireRecoveryFile(file)
  if (file === 'experts/.transaction') return repairExpertTransaction(await realpath(dataDir), preserve)
  if (file === 'subagents/.transaction') return repairSubagentTransaction(await realpath(dataDir), preserve)
  if (file === 'skills.json.edit' || file === 'tools.json.edit' || file === 'experts.json.edit') return repairResourcePackageEdit(join(await realpath(dataDir), 'config', file.slice(0, -5)), preserve)
  const plan = await inspectRecoveryRepair(dataDir)
  const candidates = plan.candidates.filter((candidate) => candidate.file === file)
  const result: RecoveryRepairResult = { repaired: [], unresolved: [] }
  if (file === 'projects.json' && (candidates.length || plan.files.some(status => status.name === file && status.error))) {
    return repairProjectsForStartup(dataDir, value => repairDocument('projects.json', value), preserve)
  }
  if (!candidates.length) {
    result.unresolved = plan.files.filter((status) => status.name === file && status.error).map((status) => `${file}: ${status.error}`)
    if (result.unresolved.length) result.preservationPath = await preserve()
    return result
  }
  result.preservationPath = await preserve()
  for (const candidate of candidates) {
    const temporary = join(dirname(candidate.path), `.${basename(candidate.path)}.${randomUUID()}.tmp`)
    try {
      await mkdir(dirname(candidate.path), { recursive: true })
      if (!samePath(await realpath(dirname(candidate.path)), dirname(candidate.path))) throw new Error('Configuration directory changed while repairing.')
      if (await readRepairFile(candidate.path) !== candidate.before) throw new Error('File changed since inspection; inspect again before repairing.')
      await writeFile(temporary, candidate.after, { flag: 'wx', mode: 0o600 })
      await rename(temporary, candidate.path)
      result.repaired.push(...candidate.fields)
      result.unresolved.push(...(candidate.unresolved ?? []))
    } catch (error) { result.unresolved.push(`${candidate.path}: ${errorDetail(error)}`) }
    finally { await rm(temporary, { force: true }) }
  }
  const verification = await inspectRecoveryRepair(dataDir)
  result.unresolved = [...new Set([...result.unresolved, ...verification.files.flatMap((status) => status.name === file && status.error ? [`${file}: ${status.error}`] : [])])]
  return result
}
