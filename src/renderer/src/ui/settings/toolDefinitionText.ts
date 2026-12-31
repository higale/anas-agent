import type { RuntimeToolDefinition } from '@shared/types'
import type { AgentAccessMode } from '@shared/agentTypes'

export function toolDefinitionText(tool: RuntimeToolDefinition, mode?: AgentAccessMode, format: 'json' | 'freeform' = 'json'): string {
  if (format === 'freeform' && tool.freeformDefinition) return JSON.stringify(tool.freeformDefinition, null, 2)
  const smartSchema = mode === 'smart_approval' ? tool.smartApprovalInputSchema : undefined
  return JSON.stringify({
    name: tool.name,
    description: tool.description,
    parameters: smartSchema ?? tool.inputSchema ?? {
      type: 'object',
      properties: Object.fromEntries(tool.parameters.map((parameter) => [
        parameter.name,
        {
          description: parameter.description,
          ...(parameter.schema && typeof parameter.schema === 'object'
            ? parameter.schema as Record<string, unknown>
            : {})
        }
      ]))
    }
  }, null, 2)
}
