import type {
  AgentModelActivity,
  AgentRunActivity,
  AgentSubagentActivity,
  AgentToolActivity,
  AgentToolCall
} from './agentTypes'

/** Display records can carry visibility after the text itself has been released. */
export function hasVisibleModelText(value: { text: string; hasText?: boolean }): boolean {
  return value.hasText === true || /\S/.test(value.text)
}

/** A child can keep streaming while the parent is waiting for approval. */
export function isModelStreamActive(
  runStatus: AgentRunActivity['status'],
  model: Pick<AgentModelActivity, 'status' | 'subagentId'>,
  childStatus?: AgentSubagentActivity['status'] | null
): boolean {
  if (model.status !== 'running') return false
  if (!model.subagentId) return runStatus === 'running'
  return childStatus === 'running' && (runStatus === 'running' || runStatus === 'interrupted')
}

export function delegationToolForSubagent(
  activity: AgentRunActivity,
  subagent: AgentSubagentActivity
): AgentToolActivity | undefined {
  return subagent.delegation ?? activity.tools.find((tool) =>
    tool.call.name.toLowerCase() === 'start_subagent'
    && subagentIdFromStartOutput(tool.output) === subagent.id
    && tool.subagentId === subagent.parentSubagentId
  )
}

function subagentIdFromStartOutput(output: unknown): string | undefined {
  let value = output
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown
    } catch {
      return undefined
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const subagentId = (value as Record<string, unknown>).subagent_id
  return typeof subagentId === 'string' ? subagentId : undefined
}

export function visibleToolsForAgent(
  activity: AgentRunActivity,
  agentId?: string
): AgentToolActivity[] {
  return activity.tools.filter((tool) =>
    tool.subagentId === agentId
    && !(
      tool.call.name.toLowerCase() === 'start_subagent'
      && activity.subagents.some((subagent) => (
        subagent.parentSubagentId === agentId
        && subagentIdFromStartOutput(tool.output) === subagent.id
      ))
    )
  )
}

export function upsertSubagentActivity(
  activities: AgentSubagentActivity[],
  update: AgentSubagentActivity
): AgentSubagentActivity[] {
  const existingIndex = activities.findIndex((activity) => activity.id === update.id)
  return existingIndex < 0
    ? [...activities, update]
    : activities.map((activity, index) => index === existingIndex ? { ...update,
        delegation: update.delegation ?? activity.delegation, activityCounts: update.activityCounts ?? activity.activityCounts } : activity)
}

export function applySubagentActivityUpdate<T extends AgentRunActivity>(
  activity: T,
  update: AgentSubagentActivity
): T {
  const subagents = upsertSubagentActivity(activity.subagents, update)
  const terminal = update.status === 'completed'
    || update.status === 'failed'
    || update.status === 'cancelled'
  if (!terminal) return { ...activity, subagents }

  return {
    ...activity,
    models: activity.models.map((model) => (
      model.subagentId === update.id && model.status === 'running'
        ? {
            ...model,
            toolCallProgress: undefined,
            status: 'completed',
            completedAt: model.completedAt ?? update.completedAt
          }
        : model
    )),
    tools: activity.tools.map((tool) => {
      if (tool.subagentId !== update.id || tool.status !== 'running') return tool
      const { approval: _approval, ...settled } = tool
      return {
        ...settled,
        status: 'completed',
        completedAt: tool.completedAt ?? update.completedAt
      }
    }),
    subagents
  }
}

function compactToolArgument(
  args: unknown,
  keys: readonly string[],
  maxLength?: number
): string | undefined {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return undefined
  const record = args as Record<string, unknown>
  for (const key of keys) {
    const value = record[key]
    if (typeof value !== 'string') continue
    const text = value.trimStart()
    if (!text) continue
    // Copy bounded headers so a stored preview cannot retain the entire argument.
    const preview = maxLength === undefined ? text : [...text.slice(0, maxLength)].join('')
    return preview.replace(/\s+/g, ' ').trimEnd()
  }
  return undefined
}

export function toolProvidedSummary(args: unknown): string | undefined {
  return compactToolArgument(args, ['summary'])
}

export function toolArgumentSummary(args: unknown, maxLength?: number): string {
  return compactToolArgument(
    args,
    ['summary', 'description', 'path', 'input_path', 'url', 'query', 'command'],
    maxLength
  ) ?? ''
}

export function toolCallSummary(call: Pick<AgentToolCall, 'name' | 'args'>, maxLength?: number, expertNames?: ReadonlyMap<string, string>): string {
  if (call.name === 'load_expert' && call.args && typeof call.args === 'object' && !Array.isArray(call.args)) {
    const ids = (call.args as Record<string, unknown>).ids
    if (Array.isArray(ids) && ids.length > 0 && ids.every(id => typeof id === 'string' && id.trim())) {
      return compactToolArgument({ summary: [...new Set(ids)].map(id => expertNames?.get(id) ?? id).join(', ') }, ['summary'], maxLength) ?? ''
    }
  }
  return toolArgumentSummary(call.args, maxLength)
}

export function subagentDescription(
  activity: AgentRunActivity,
  subagent: AgentSubagentActivity
): string | undefined {
  const args = delegationToolForSubagent(activity, subagent)?.call.args
  if (!args || typeof args !== 'object' || Array.isArray(args)) return undefined
  const description = (args as Record<string, unknown>).description
  return typeof description === 'string'
    ? description.replace(/\s+/g, ' ').trim() || undefined
    : undefined
}
