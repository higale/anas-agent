import type { AgentRunActivity } from '@shared/agentTypes'
import type { ActivityPosition } from '@shared/activityView'
import { usePanelState } from './PanelViewState'
import type { DirectoryScope } from './activityDirectoryStore'

const scopeKey = (scope: DirectoryScope) => JSON.stringify([scope.runId, scope.subagentId])
export function scopeIsRunning(run: AgentRunActivity, scope: DirectoryScope): boolean {
  if (run.status !== 'running' && run.status !== 'interrupted') return false
  const child = scope.subagentId && run.subagents.find(item => item.id === scope.subagentId)
  return !scope.subagentId || Boolean(child && (child.status === 'running' || child.status === 'interrupted'))
}
export interface SingleDetailRange {
  startKey: string
  end: ActivityPosition
  kind: 'model' | 'tool'
  activeKey?: string
}
interface Choice {
  active: boolean
  open?: boolean
  revealSingle?: SingleDetailRange
  details?: Record<string, 'open' | 'stream'>
}
interface Choices { running: boolean; values: Record<string, Choice> }
export interface ProcessDisclosurePhase {
  scope: DirectoryScope; key: string; active: boolean
  resolveSingle?(range: SingleDetailRange): string | undefined
}
export interface MemberDisclosure { open: boolean; onExpanded(open: boolean): void }
export interface ActivityDisclosures {
  open(scope: DirectoryScope, key: string, defaultOpen: boolean): boolean
  set(scope: DirectoryScope, key: string, open: boolean, revealSingle?: SingleDetailRange): void
  member(scope: DirectoryScope, group: string, key: string, single: boolean, streaming: boolean): MemberDisclosure
}

/** A process ends at its following reply; a run ends at its terminal status.
 * Reset each choice once at its own boundary, independently of mounted rows. */
export function useActivityDisclosures(owner: string, runs: AgentRunActivity[], groups: ProcessDisclosurePhase[]): ActivityDisclosures {
  const [saved, save] = usePanelState<{ owner: string; scopes: Record<string, Choices> }>(`activity-disclosures:${owner}`, { owner, scopes: {} })
  let scopes = saved.owner === owner ? saved.scopes : {}
  for (const run of runs) for (const subagentId of [undefined, ...run.subagents.map(child => child.id)]) {
    const scope = { runId: run.runId, subagentId }, key = scopeKey(scope), running = scopeIsRunning(run, scope)
    const previous = scopes[key]
    if (previous?.running !== running) scopes = { ...scopes, [key]: { running,
      values: !running && previous ? Object.fromEntries(Object.entries(previous.values)
        .map(([id, choice]) => [id, choice.active ? { active: false } : choice])) : {} } }
  }
  const changedScopes = new Set<string>()
  for (const { scope, key, active, resolveSingle } of groups) {
    const id = scopeKey(scope), current = scopes[id]
    const choice = current?.values[key]
    if (!current || (choice?.active === active && !(choice.revealSingle && resolveSingle))) continue
    if (!changedScopes.has(id)) {
      scopes = { ...scopes, [id]: { ...current, values: { ...current.values } } }
      changedScopes.add(id)
    }
    if (choice?.active !== active) {
      scopes[id].values[key] = { active }
      continue
    }
    const singleKey = choice.revealSingle && resolveSingle?.(choice.revealSingle)
    scopes[id].values[key] = {
      ...choice, revealSingle: undefined,
      details: singleKey ? { ...choice.details, [singleKey]: 'open' } : choice.details
    }
  }
  if (saved.owner !== owner || scopes !== saved.scopes) save({ owner, scopes })
  const update = (scope: DirectoryScope, key: string, change: (choice: Choice) => Choice) =>
    save(previous => {
      const id = scopeKey(scope), current = previous.scopes[id] ?? scopes[id]
      return { owner, scopes: { ...previous.scopes, [id]: { ...current, values: { ...current?.values,
        [key]: change(current.values[key] ?? { active: current.running }) } } } }
    })
  return {
    open: (scope, key, defaultOpen) => scopes[scopeKey(scope)]?.values[key]?.open ?? defaultOpen,
    set: (scope, key, open, revealSingle) => update(scope, key, choice => ({ ...choice, open, revealSingle })),
    member(scope, group, key, single, streaming) {
      const choice = scopes[scopeKey(scope)]?.values[group]
      // Retain inspected members for a later manual reopen, but respect a
      // closed group even while only its first member is present.
      const detail = choice?.open === false ? undefined : choice?.details?.[key]
      return {
        open: detail === 'open' || (detail === 'stream' && streaming),
        onExpanded: open => update(scope, group, choice => {
          const details = { ...choice.details }
          if (open) details[key] = !single && streaming ? 'stream' : 'open'
          else delete details[key]
          return { ...choice, open: !single || open, details, revealSingle: undefined }
        })
      }
    }
  }
}
