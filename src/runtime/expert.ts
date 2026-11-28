import { z } from 'zod/v3'
import { expertLoadId, type ExpertSnapshot } from '../shared/expert'

export const loadExpertSpec = {
  name: 'load_expert',
  description: 'Load one or more experts from the available expert catalog when needed. Their capabilities are added to your baseline from the next model request until your current task finishes (the user turn for the main agent, or the delegated task for a subagent). Repeated loads are harmless. There is no unload operation; cleanup is automatic. Do not call newly loaded tools in the same batch as this request.',
  inputSchema: z.object({ ids: z.array(z.string().min(1)).min(1).max(100).describe('Exact human-readable expert IDs from the available catalog (for example, research).') })
}
export function expertPrompt(catalog: readonly ExpertSnapshot[], loaded: readonly string[]): string {
  if (!catalog.length) return ''
  return ['<expert>', 'Use load_expert only when a listed expert helps the current task.',
    'Expert capabilities are valid for your current task only: the user turn for the main agent, or the delegated task for a subagent, including approval waits and recovery. The host automatically releases them when your task ends. Your baseline capabilities remain available. Each subagent loads its own experts independently.',
    ...catalog.map(item => JSON.stringify({ id: expertLoadId(item), name: item.name, description: item.description, loaded: loaded.includes(item.id) })), '</expert>'].join('\n')
}
