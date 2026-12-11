import { isResourceId } from './resourceIdentity'
import { literalCommandTokens } from './commandArguments'
import { parsePlatformValue, platformText, resolvePlatformValue, type PlatformValue, type ResourcePlatform } from './platformValue'
import { requireDataVersion } from './dataVersion'
import Ajv, { type AnySchema } from 'ajv/dist/2019'
import { isCommandShellToolName, maxCommandTimeoutSeconds } from './commandShell'
import defaults from '../../data/config/tools.json'
import { orderedToolCatalog } from './toolRegistry'

export interface CustomToolDefinition {
  /** Catalog locator derived from the public source ID and tool name. */
  id: string
  name: string
  description: string
  inputSchema: Record<string, unknown>
  /** A fixed executable and arguments; {{args}} is replaced after tokenization. */
  command: PlatformValue<string>
  timeoutSeconds: number
  interactive: boolean
  /** Frozen scoped package directory; global packages are located by ID at invocation. */
  directory?: string
}

export type CustomToolSave = Omit<CustomToolDefinition, 'id' | 'directory'> & {
  originalId?: string
  rootId?: string
  /** The source and definition shown when the editor was opened; never persisted. */
  expected: { rootPath: string; definition?: CustomToolDefinition }
}
export const maxCustomToolInputBytes = 1024 * 1024
export const maxCustomToolOutputChars = 512 * 1024
export const customToolDefaults = {
  command: defaults.defaults.command,
  timeoutSeconds: defaults.defaults.timeout_seconds,
  interactive: defaults.defaults.interactive
}

const reservedNames = new Set<string>([...orderedToolCatalog.map((tool) => tool.id),
  'load_expert', 'pwsh', 'powershell', 'bash', 'zsh', 'sh', 'cmd', 'task', 'ls', 'edit_file', 'execute'])
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true })

function customToolCommandTokens(command: string): { value: string; start: number; end: number }[] {
  if (!command.trim() || command.length > 16384 || Array.from(command).some((character) => character < ' ' && !'\t\r\n'.includes(character))) {
    throw new Error('Command must contain an executable and arguments, at most 16384 characters.')
  }
  const tokens = literalCommandTokens(command)
  const words = tokens.map(token => token.value)
  const [executable, ...args] = words
  if (!executable || executable.includes('{{args}}') || words.length > 129) throw new Error('Command must contain an executable and at most 128 arguments.')
  if (args.filter((arg) => arg === '{{args}}').length !== 1 || args.some((arg) => arg.includes('{{args}}') && arg !== '{{args}}')) {
    throw new Error('Command must contain exactly one standalone {{args}} argument for the model JSON.')
  }
  return tokens
}


export function customToolCapabilityIssue(tool: CustomToolDefinition | undefined, backgroundTools: boolean) {
  if (tool?.interactive && !backgroundTools) return 'custom_tools.requires_background'
}

export function parseCustomToolCommand(command: string): { executable: string; args: string[] } {
  const [executable, ...args] = customToolCommandTokens(command).map(token => token.value)
  return { executable, args }
}

/** A literal package-local entry file; options and inline programs are not file references. */
export function getCustomToolCommandFile(command: string): { start: number; end: number; relativePath: string } | undefined {
  const tokens = customToolCommandTokens(command)
  const executable = tokens[0].value.replace(/\\/g, '/').split('/').at(-1)!
  const interpreter = /^(?:python(?:\d+(?:\.\d+)*)?|node|ruby|perl|php|lua|bash|zsh|sh)(?:\.exe)?$/i.test(executable)
  const token = tokens[interpreter ? 1 : 0]
  if (!token || token.value.startsWith('-')) return
  let path = token.value.replace(/\\/g, '/').replace(/^\{\{tool_dir\}\}\//, '')
  if (!path.includes('/') && !/\.(?:py|pyw|js|cjs|mjs|ts|rb|pl|php|lua|sh|bash|zsh|ps1|bat|cmd)$/i.test(path)) return
  if (/^(?:\/|~|[A-Za-z]:)/.test(path) || path.includes('{{') || path.includes('\n') || path.includes('\r')) return
  path = path.split('/').filter(part => part !== '.').join('/')
  if (path.split('/').some(part => !part || part === '..')) return
  return { start: token.start, end: token.end, relativePath: path }
}

export function validateCustomToolSchema(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || (value as Record<string, unknown>).type !== 'object') {
    throw new Error('Parameters must be a JSON Schema with type "object" (draft 2019-09).')
  }
  const schema = value as Record<string, unknown>
  if (JSON.stringify(schema).length > 64 * 1024) throw new Error('Parameter schema exceeds 64 KB.')
  if (schema.$schema !== undefined && schema.$schema !== 'https://json-schema.org/draft/2019-09/schema' && schema.$schema !== 'https://json-schema.org/draft/2019-09/schema#') {
    throw new Error('Parameter schema must use draft 2019-09, matching the tool runtime.')
  }
  // Compilation checks references and keyword shapes without invoking user code or fetching remote schemas.
  try { ajv.compile(schema as AnySchema) } finally { ajv.removeSchema(schema as AnySchema) }
  return structuredClone(schema)
}

export function validateCustomTool(value: unknown): CustomToolDefinition {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid custom tool.')
  const raw = value as Record<string, unknown>
  const text = (key: string, max: number) => {
    const v = raw[key]
    if (typeof v !== 'string' || !v.trim() || v.length > max || v.includes('\0')) throw new Error(`Invalid custom tool ${key}.`)
    return v.trim()
  }
  const name = text('name', 64)
  const id = text('id', 256)
  if (!isResourceId(name) || !/^[A-Za-z_]/.test(name) || reservedNames.has(name.toLowerCase()) || isCommandShellToolName(name) || /^(mcp_|__|anas_|code_review)/i.test(name)) {
    throw new Error('Tool name must start with a letter or underscore, use letters, digits, underscores or hyphens, and not use a reserved name.')
  }
  const command = parsePlatformValue(raw.command, value => {
    const command = platformText(value).trim()
    parseCustomToolCommand(command)
    return command
  }, 'command')
  if (!Number.isInteger(raw.timeoutSeconds) || Number(raw.timeoutSeconds) < 0 || Number(raw.timeoutSeconds) > maxCommandTimeoutSeconds) throw new Error(`Timeout must be an integer from 0 to ${maxCommandTimeoutSeconds} seconds; 0 means no time limit.`)
  if (raw.interactive !== undefined && typeof raw.interactive !== 'boolean') throw new Error('Interactive terminal must be a boolean.')
  if (raw.directory !== undefined && (typeof raw.directory !== 'string' || !raw.directory || raw.directory.includes('\0'))) throw new Error('Invalid tool directory.')
  return { ...(raw.directory === undefined ? {} : { directory: raw.directory as string }), id, name, description: text('description', 8192),
    inputSchema: validateCustomToolSchema(raw.inputSchema), command, timeoutSeconds: Number(raw.timeoutSeconds),
    interactive: raw.interactive ?? customToolDefaults.interactive }
}

export function resolveCustomTool(tool: CustomToolDefinition, target: ResourcePlatform): CustomToolDefinition & { command: string } {
  return { ...tool, command: resolvePlatformValue(tool.command, target, 'command') }
}

export function validateCustomTools(value: unknown): CustomToolDefinition[] {
  if (!Array.isArray(value)) throw new Error('Custom tools must be an array.')
  const tools = value.map(validateCustomTool)
  if (new Set(tools.map((tool) => tool.id)).size !== tools.length || new Set(tools.map((tool) => tool.name.toLowerCase())).size !== tools.length) throw new Error('Custom tool names and catalog locators must be unique.')
  return tools
}

export function serializeCustomTool(tool: CustomToolDefinition) {
  const { inputSchema, timeoutSeconds, ...rest } = tool
  return { ...rest, version: 0, input_schema: inputSchema, timeout_seconds: timeoutSeconds }
}

export function parseCustomTools(value: unknown): CustomToolDefinition[] {
  if (!Array.isArray(value)) throw new Error('Invalid custom tool configuration.')
  return validateCustomTools(value.map((raw) => {
    requireDataVersion(raw, 0, 'tool manifest')
    return { ...raw, inputSchema: raw.input_schema, timeoutSeconds: raw.timeout_seconds }
  }))
}

/** Package manifests have one public name; frozen runs additionally retain their source locator. */
export function parseToolManifest(value: unknown): CustomToolDefinition {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid tool manifest.')
  const raw = value as Record<string, unknown>
  return parseCustomTools([{ ...raw, id: raw.name, directory: undefined }])[0]
}

export function serializeToolManifest(tool: CustomToolDefinition) {
  const { id: _id, directory: _directory, ...manifest } = serializeCustomTool(tool)
  return manifest
}

export function isCustomToolMetadata(value: unknown): boolean {
  return Boolean(value && typeof value === 'object' && 'anasCustomToolId' in value && typeof value.anasCustomToolId === 'string')
}
