import { describe, expect, it } from 'vitest'
import { builtinPanelCanInvoke } from './builtinPanelAccess'
import type { BuiltinPanel } from '@shared/panels'

const files: BuiltinPanel = { kind: 'files', projectId: 'project-a', threadId: 'thread-a' }
const subagent: BuiltinPanel = { kind: 'subagent', projectId: 'project-a', threadId: 'thread-a', runId: 'run-a', subagentId: 'child', name: 'Child' }
describe('built-in panel context boundaries', () => {
  it('limits the model input window to its own tool and input field', () => {
    const panel = { kind: 'modelInput', projectId: 'project', threadId: 'thread', runId: 'run', subagentId: 'child', callId: 'call' } as const
    const input = { threadId: 'thread', runId: 'run', subagentId: 'child', kind: 'tool', id: 'call', field: 'modelInput' }
    expect(builtinPanelCanInvoke(panel, 'agent:activities:detail', [input])).toBe(true)
    for (const key of Object.keys(input)) {
      expect(builtinPanelCanInvoke(panel, 'agent:activities:detail', [{ ...input, [key]: 'other' }])).toBe(false)
    }
    expect(builtinPanelCanInvoke(panel, 'agent:activities:detail', [{ ...input, field: undefined }])).toBe(false)
    expect(builtinPanelCanInvoke(panel, 'agent:activities:get', [input])).toBe(false)
    expect(builtinPanelCanInvoke(panel, 'agent:threads:get', ['thread'])).toBe(false)
    expect(builtinPanelCanInvoke(panel, 'files:saveImage', [])).toBe(true)
  })
  it('allows image export through the native destination picker in shared content pages', () => {
    for (const panel of [files, subagent, { kind: 'document', documentId: 'USER_GUIDE.en.md' } as const]) {
      expect(builtinPanelCanInvoke(panel, 'files:saveImage', ['data:image/png;base64,AA=='])).toBe(true)
    }
  })
  it('limits project memory reads and saves to the panel project', () => {
    const panel = { kind: 'projectMemory', projectId: 'a' } as const
    for (const channel of ['memory:document:read', 'memory:document:save']) {
      expect(builtinPanelCanInvoke(panel, channel, [{ kind: 'project', projectId: 'a' }])).toBe(true)
      expect(builtinPanelCanInvoke(panel, channel, [{ kind: 'project', projectId: 'b' }])).toBe(false)
      expect(builtinPanelCanInvoke(panel, channel, [{ kind: 'global' }])).toBe(false)
    }
    expect(builtinPanelCanInvoke(panel, 'memory:clear', [])).toBe(false)
    expect(builtinPanelCanInvoke({ kind: 'memory' }, 'memory:document:save', [{ kind: 'global' }])).toBe(false)
  })
  it('binds file and Git reads to the originating conversation and project', () => {
    expect(builtinPanelCanInvoke(files, 'agent:changes:git', [{ projectId: 'project-a' }])).toBe(true)
    expect(builtinPanelCanInvoke(files, 'agent:changes:git', [{ projectId: 'project-b' }])).toBe(false)
    expect(builtinPanelCanInvoke(files, 'agent:changes:roundContents', [{ threadId: 'thread-a' }])).toBe(true)
    expect(builtinPanelCanInvoke(files, 'agent:changes:roundContents', [{ threadId: 'thread-b' }])).toBe(false)
    expect(builtinPanelCanInvoke({ kind: 'files', projectId: 'project-a' }, 'agent:changes:rounds', [{}])).toBe(false)
  })
  it('binds activity directories and deferred details to the selected run', () => {
    for (const channel of ['agent:activities:get', 'agent:activities:subagent', 'agent:activities:directory', 'agent:activities:detail']) {
      expect(builtinPanelCanInvoke(subagent, channel, [{ threadId: 'thread-a', runId: 'run-a' }])).toBe(true)
      expect(builtinPanelCanInvoke(subagent, channel, [{ threadId: 'thread-a', runId: 'run-b' }])).toBe(false)
      expect(builtinPanelCanInvoke(subagent, channel, [{ threadId: 'thread-b', runId: 'run-a' }])).toBe(false)
    }
  })
  it('lets subagent activity read MCP status without administering servers or tools', () => {
    expect(builtinPanelCanInvoke(subagent, 'mcp:status', [])).toBe(true)
    for (const channel of ['mcp:setRunning', 'mcp:setToolsEnabled']) {
      expect(builtinPanelCanInvoke(subagent, channel, [])).toBe(false)
    }
  })
  it('allows subagent pages to cancel their own pending activity reads', () => {
    expect(builtinPanelCanInvoke(subagent, 'agent:activities:cancel', ['request-a'])).toBe(true)
    expect(builtinPanelCanInvoke(files, 'agent:activities:cancel', ['request-a'])).toBe(false)
  })
  it('resolves image previews in the original project only', () => {
    expect(builtinPanelCanInvoke(subagent, 'files:readAttachmentPreview', ['result.png', { projectId: 'project-a' }])).toBe(true)
    expect(builtinPanelCanInvoke(subagent, 'files:readAttachmentPreview', ['result.png', { projectId: 'project-b' }])).toBe(false)
    expect(builtinPanelCanInvoke(subagent, 'files:readAttachmentPreview', ['/absolute/result.png', { mode: 'original' }])).toBe(true)
  })
  it('resolves file links in the panel project and preserves absolute file actions', () => {
    expect(builtinPanelCanInvoke(subagent, 'files:showItemInFolder', ['generated/kitten.png', 'project-a'])).toBe(true)
    expect(builtinPanelCanInvoke(subagent, 'files:showItemInFolder', ['generated/kitten.png', 'project-b'])).toBe(false)
    expect(builtinPanelCanInvoke(subagent, 'files:showItemInFolder', ['/absolute/kitten.png'])).toBe(true)
    expect(builtinPanelCanInvoke({ kind: 'document', documentId: 'USER_GUIDE.en.md' }, 'files:showItemInFolder', ['kitten.png', 'project-a'])).toBe(false)
  })
  it('never gives a presentation page general task, configuration, or plugin administration', () => {
    for (const panel of [files, subagent, { kind: 'document', documentId: 'USER_GUIDE.en.md' } as const]) {
      for (const channel of ['agent:runs:submit', 'agent:runs:cancel', 'config:get', 'config:updateSettings', 'plugins:invoke', 'projects:delete']) {
        expect(builtinPanelCanInvoke(panel, channel, [])).toBe(false)
      }
    }
    expect(builtinPanelCanInvoke(files, 'agent:panels:review', [])).toBe(true)
    expect(builtinPanelCanInvoke(subagent, 'agent:panels:review', [])).toBe(false)
  })
})

it.each(['processes', 'experts'] as const)('binds %s reads and cleanup to the panel conversation', kind => {
  const panel = { kind, projectId: 'project', threadId: 'thread' } as const
  for (const channel of kind === 'processes' ? ['agent:processes:list', 'agent:processes:terminate'] : ['agent:experts:list', 'agent:experts:clear']) {
    expect(builtinPanelCanInvoke(panel, channel, [{ threadId: 'thread' }])).toBe(true)
    expect(builtinPanelCanInvoke(panel, channel, [{ threadId: 'other' }])).toBe(false)
    expect(builtinPanelCanInvoke({ kind: 'files', projectId: 'project', threadId: 'thread' }, channel, [{ threadId: 'thread' }])).toBe(false)
  }
})
