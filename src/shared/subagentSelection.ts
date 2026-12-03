import defaults from '../../data/config/capabilities.json'
import type { SubagentConfig } from './types'
import { isResourceId } from './resourceIdentity'

export interface SubagentSelection {
  mode: 'default' | 'custom' | 'off'
  /** Host registration keys; retained when switching back to defaults. */
  ids: string[]
}

export function validateSubagentSelection(value: unknown): SubagentSelection {
  const input = value as Partial<SubagentSelection> | null
  const selection = input && { ...input, ids: input.ids ?? [] }
  if (!selection || (selection.mode !== 'default' && selection.mode !== 'custom' && selection.mode !== 'off')
    || !Array.isArray(selection.ids) || selection.ids.some((name) => !isResourceId(name))) {
    throw new Error('Invalid subagent selection.')
  }
  return { mode: selection.mode, ids: [...new Set(selection.ids)] }
}

export const defaultSubagentSelection = validateSubagentSelection(defaults.subagents)

export function isSubagentConfigured(definition: Pick<SubagentConfig, 'description' | 'systemPrompt'>): boolean {
  return Boolean(definition.description.trim() && definition.systemPrompt.trim())
}

/** Both all and custom selections respect the definition enable switch. */
export function selectedSubagents<T extends Pick<SubagentConfig, 'id' | 'key' | 'enabled' | 'description' | 'systemPrompt'>>(
  definitions: readonly T[], selection = defaultSubagentSelection
): T[] {
  if (selection.mode === 'off') return []
  return definitions.filter((definition) => definition.enabled && isSubagentConfigured(definition)
    && (selection.mode === 'default' || selection.ids.includes(definition.key!)))
}
