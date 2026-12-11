import { z } from 'zod/v3'
import type { ExpertSnapshot } from '../shared/expert'

export const loadExpertSpec = {
  name: 'load_expert',
  description: 'Load one or more experts from the available expert catalog when needed. Their capabilities and instructions join your baseline from the next model request. The catalog loading mode determines their lifetime: release lasts for the current task; retain and always persist in this main conversation until the user clears them. Subagents always release experts at the end of their delegated task. MCP discovery failures are returned in mcp_errors without disabling other capabilities. Repeat the load to retry failed discovery. Do not call newly loaded tools in the same batch as this request.',
  inputSchema: z.object({ ids: z.array(z.string().min(1)).min(1).max(100).describe('Exact expert IDs from the available catalog (for example, research).') })
}
export function expertPrompt(catalog: readonly ExpertSnapshot[], loaded: readonly string[]): string {
  if (!catalog.length) return ''
  return ['<expert>', 'Use load_expert only when a listed expert helps the current task.',
    'Loading modes: always is loaded automatically; retain stays available across user turns in this conversation until cleared; release lasts for the current user turn only. Subagents use experts only for their delegated task, including approval waits and recovery. Your baseline capabilities remain available. Each conversation and subagent has independent expert state.',
    ...catalog.map(item => JSON.stringify({ id: item.id, name: item.name, description: item.description, load_mode: item.loadMode ?? 'release', loaded: loaded.includes(item.id) })), '</expert>'].join('\n')
}

export function expertInstructionPrompt(catalog: readonly ExpertSnapshot[], loaded: readonly string[]): string {
  const selected = new Set(loaded)
  const attribute = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return catalog.filter(item => selected.has(item.id) && item.additionalPrompt?.trim()).map(item => [
    `<expert_instruction id="${attribute(item.id)}" name="${attribute(item.name)}">`,
    item.additionalPrompt,
    '</expert_instruction>'
  ].join('\n')).join('\n\n')
}
