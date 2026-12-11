import { requireResourceKey } from './resourceTree'
import { isResourceId } from './resourceIdentity'
import { validatePluginPromptSelection, validatePluginToolSelection, isPluginSkillId } from './pluginTools'

/** Host-local frozen references; only plugin/settings.json is distributed. */
export interface ExpertPluginSource {
  key: string
  id: string
  directory: string
  tools: string[]
  prompts: string[]
  skills: string[]
  errors: { plugin: string; error: string }[]
}
export function expertPluginSources(value: unknown): ExpertPluginSource[] {
  if (!Array.isArray(value) || value.length > 100) throw new Error('Invalid expert plugin sources.')
  const result = value.map((raw): ExpertPluginSource => {
    if (!raw || !isResourceId(raw.id) || typeof raw.directory !== 'string' || !raw.directory || raw.directory.includes('\0')
      || !Array.isArray(raw.skills) || raw.skills.some((id: unknown) => typeof id !== 'string' || !isPluginSkillId(id))
      || !Array.isArray(raw.errors) || raw.errors.some((item: { plugin?: unknown; error?: unknown }) => !item || typeof item.plugin !== 'string' || typeof item.error !== 'string')) throw new Error('Invalid expert plugin source.')
    return { key: requireResourceKey(raw.key), id: raw.id, directory: raw.directory,
      tools: validatePluginToolSelection(raw.tools), prompts: validatePluginPromptSelection(raw.prompts),
      skills: [...new Set<string>(raw.skills)], errors: raw.errors.map((item: { plugin: string; error: string }) => ({ plugin: item.plugin, error: item.error })) }
  })
  if (new Set(result.map(item => item.key)).size !== result.length) throw new Error('Duplicate expert plugin source.')
  return result
}
