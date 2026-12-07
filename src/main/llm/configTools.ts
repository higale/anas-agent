import { normalizeAvatarRequest } from '@shared/iconChoice'
import { defineTool, jsonToolResult, type ToolDefinition, type ToolResult } from '../../runtime/toolDefinition'
import { resolve } from 'node:path'
import { z } from 'zod/v3'
import { assistantNewAvatarKey, updateConfigValue } from '../config/appConfig'
import { consumePendingAvatarUpdate } from '../avatarConfigService'
import { toolSummarySchema } from './toolSummary'

const jsonValueSchema = z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.null(),
  z.array(z.unknown()),
  z.record(z.unknown())
])

function configToolError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function decodeJsonText(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    return value
  }
}

function isConfigValueRejection(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('Config value ')
}

async function applyConfigValue(input: {
  config: 'settings'
  key: string
  value: unknown
}, primaryFolder: string): Promise<ToolResult> {
  let value = input.value
  if (input.key === assistantNewAvatarKey) {
    try {
      const request = normalizeAvatarRequest(value)
      value = request?.type === 'image' ? { ...request, path: resolve(primaryFolder, request.path) } : request
    } catch (error) { return jsonToolResult({ ok: false, error: configToolError(error) }) }
  }
  let result
  try {
    result = await updateConfigValue(input.config, input.key, value)
  } catch (error) {
    const decodedValue = decodeJsonText(value)
    if (decodedValue === value || !isConfigValueRejection(error)) {
      return jsonToolResult({ ok: false, error: configToolError(error) })
    }
    try {
      result = await updateConfigValue(input.config, input.key, decodedValue)
    } catch (decodedError) {
      return jsonToolResult({ ok: false, error: configToolError(decodedError) })
    }
  }
  let avatarUpdated: boolean | undefined
  if (result.key === assistantNewAvatarKey && result.value !== null) {
    try {
      avatarUpdated = (await consumePendingAvatarUpdate(normalizeAvatarRequest(result.value) ?? undefined)).applied
    } catch (error) {
      return jsonToolResult({ ok: false, error: configToolError(error) })
    }
  }
  return jsonToolResult({
    ok: true,
    changed: result.changed,
    config: result.config,
    key: result.key,
    value: result.key === assistantNewAvatarKey ? null : result.value,
    ...(avatarUpdated === undefined ? {} : { avatar_updated: avatarUpdated })
  })
}

export function configToolDefinitions(primaryFolder: string): ToolDefinition[] {
  return [
    defineTool({
      name: 'update_config',
      description: 'Update one supported application setting when the user explicitly asks. Never use this tool to remember something. Assistant name, role, and avatar are writable. Consult the config Skill for supported keys and avatar values. Pass the actual JSON value; arrays and objects replace the whole value atomically.',
      inputSchema: z.object({
        summary: toolSummarySchema,
        config: z.enum(['settings']).describe('Configuration document to update. Currently only settings is supported.'),
        key: z.string().trim().min(1).describe('Supported dot-separated snake_case key from the config Skill, such as theme or profile.assistant.name.'),
        value: jsonValueSchema.describe(
          'New value as an actual JSON-typed tool argument, not serialized JSON text. '
          + 'Correct examples: a string uses value: "text"; a switch uses value: true; '
          + 'a number uses value: 14; a list uses value: ["first", "second"]; '
          + 'an object uses value: {"enabled": true}. '
          + 'Do not add quote characters around a string, and do not pass an array or object as a string.'
        )
      }),
      execute: (input) => applyConfigValue(input, primaryFolder)
    })
  ]
}
