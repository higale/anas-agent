import { describe, expect, it } from 'vitest'
import type { AgentRunActivity } from './agentTypes'
import {
  applySubagentActivityUpdate,
  delegationToolForSubagent,
  subagentDescription,
  toolArgumentSummary,
  toolCallSummary,
  toolProvidedSummary,
  upsertSubagentActivity,
  visibleToolsForAgent
} from './agentActivity'

function activity(status: AgentRunActivity['status']): AgentRunActivity {
  return {
    runId: 'run-1',
    operation: 'agent',
    status,
    createdAt: '',
    updatedAt: '',
    models: [{
      id: 'model-1',
      messageId: 'message-1',
      sequence: 0,
      status: 'completed',
      text: 'Working',
      reasoning: '',
      toolCallIds: []
    }],
    tools: [],
    subagents: []
  }
}

describe('agent activity presentation', () => {
  it('normalizes model-provided tool summaries without treating raw arguments as summaries', () => {
    const args = {
      summary: '  Read the project\nconfiguration. ',
      path: '/workspace/settings.json'
    }

    expect(toolProvidedSummary(args)).toBe('Read the project configuration.')
    expect(toolProvidedSummary({ path: '/workspace/settings.json' })).toBeUndefined()
    expect(toolArgumentSummary({ path: '/workspace/settings.json' }))
      .toBe('/workspace/settings.json')
  })

  it('summarizes expert IDs in request order without duplicates and bounds stored previews', () => {
    const call = { name: 'load_expert', args: { ids: ['research', 'code-review', 'research'], summary: 'Other summary' } }
    expect(toolCallSummary(call)).toBe('research, code-review')
    const ids = Array.from({ length: 20 }, (_, index) => `expert-${index}-${'x'.repeat(40)}`)
    const caption = toolCallSummary({ name: 'load_expert', args: { ids } }, 240)
    expect(caption).toHaveLength(240)
    expect(caption).toBe(ids.join(', ').slice(0, 240))
    expect(toolCallSummary({ name: 'load_expert', args: { summary: caption } }, 240)).toBe(caption)
  })

  it.each([undefined, null, [], {}, { ids: [] }, { ids: [''] }, { ids: ['research', 42] }, { ids: 'research' }])(
    'does not invent an expert caption for malformed arguments %j', args => {
      expect(toolCallSummary({ name: 'load_expert', args })).toBe('')
    }
  )

  it('resolves expert captions by ID before truncating and preserves distinct experts with the same name', () => {
    const names = new Map([['research', '资料检索'], ['review', '资料检索'], ['long', '名'.repeat(300)]])
    const call = { name: 'load_expert', args: { ids: ['research', 'missing', 'review', 'research'] } }
    expect(toolCallSummary(call, 240, names)).toBe('资料检索, missing, 资料检索')
    expect(call.args.ids).toEqual(['research', 'missing', 'review', 'research'])
    expect(toolCallSummary({ name: 'load_expert', args: { ids: ['long'] } }, 240, names)).toBe('名'.repeat(240))
  })

  it('keeps ordinary tool captions and already projected expert captions', () => {
    expect(toolCallSummary({ name: 'lookup', args: { ids: ['research'], query: 'Search sources' } })).toBe('Search sources')
    expect(toolCallSummary({ name: 'load_expert', args: { summary: 'research, code-review' } })).toBe('research, code-review')
  })

  it('separates successful delegations from ordinary tools without hiding failed tasks', () => {
    const run = activity('running')
    run.tools.push({
      call: {
        id: 'start-child-1',
        name: 'start_subagent',
        args: { description: '  Inspect the repository\ncarefully.  ' }
      },
      sequence: 1,
      status: 'completed',
      output: JSON.stringify({ subagent_id: 'child-1' })
    }, {
      call: { id: 'failed-task', name: 'start_subagent', args: { description: 'Never started.' } },
      sequence: 2,
      status: 'completed'
    }, {
      call: { id: 'search-1', name: 'search', args: {} },
      sequence: 3,
      status: 'completed'
    })
    run.subagents.push({
      id: 'child-1',
      name: 'researcher',
      sequence: 2,
      status: 'completed'
    })

    expect(visibleToolsForAgent(run).map((tool) => tool.call.id)).toEqual([
      'failed-task',
      'search-1'
    ])
    expect(subagentDescription(run, run.subagents[0])).toBe(
      'Inspect the repository carefully.'
    )
    expect(delegationToolForSubagent(run, run.subagents[0])?.call.id).toBe('start-child-1')
  })

  it('replaces a live subagent with the complete terminal activity payload', () => {
    const running = {
      id: 'child-1',
      name: 'researcher',
      sequence: 2,
      status: 'running' as const,
      startedAt: '2026-09-04T00:00:00.000Z'
    }
    const failed = {
      ...running,
      status: 'failed' as const,
      error: 'Subagent process failed.',
      completedAt: '2026-09-04T00:00:01.000Z'
    }

    expect(upsertSubagentActivity([running], failed)).toEqual([failed])
    expect(upsertSubagentActivity([], failed)).toEqual([failed])
  })

  it('settles only the terminal subagent live model and tool projections', () => {
    const run = activity('running')
    run.models = [{
      id: 'child-model',
      sequence: 1,
      status: 'running',
      subagentId: 'child-1',
      text: 'Partial child answer',
      reasoning: 'Partial child reasoning',
      toolCallIds: ['child-tool'],
      startedAt: '2026-09-04T00:00:00.000Z'
    }, {
      id: 'sibling-model',
      sequence: 2,
      status: 'running',
      subagentId: 'sibling-1',
      text: '',
      reasoning: '',
      toolCallIds: []
    }]
    run.tools = [{
      call: { id: 'child-tool', name: 'apply_patch', args: {} },
      sequence: 3,
      status: 'running',
      subagentId: 'child-1',
      approval: {
        status: 'pending_approval',
        interruptId: 'approval-1',
        actionIndex: 0
      },
      startedAt: '2026-09-04T00:00:01.000Z'
    }, {
      call: { id: 'sibling-tool', name: 'pwsh', args: {} },
      sequence: 4,
      status: 'running',
      subagentId: 'sibling-1',
      approval: {
        status: 'pending_approval',
        interruptId: 'approval-2',
        actionIndex: 0
      }
    }]
    run.subagents = [{
      id: 'child-1',
      name: 'researcher',
      sequence: 5,
      status: 'running'
    }, {
      id: 'sibling-1',
      name: 'reviewer',
      sequence: 6,
      status: 'running'
    }]
    const completedAt = '2026-09-04T00:00:05.000Z'

    const settled = applySubagentActivityUpdate(run, {
      id: 'child-1',
      name: 'researcher',
      sequence: 5,
      status: 'cancelled',
      completedAt
    })

    expect(settled.models).toEqual([
      expect.objectContaining({
        id: 'child-model',
        status: 'completed',
        text: 'Partial child answer',
        completedAt
      }),
      run.models[1]
    ])
    expect(settled.tools).toEqual([
      expect.objectContaining({
        call: expect.objectContaining({ id: 'child-tool' }),
        status: 'completed',
        completedAt
      }),
      run.tools[1]
    ])
    expect(settled.tools[0]).not.toHaveProperty('approval')
    expect(settled.tools[1]).toHaveProperty('approval')
    expect(settled.subagents).toEqual([
      expect.objectContaining({ id: 'child-1', status: 'cancelled', completedAt }),
      run.subagents[1]
    ])
  })
})
