import type { BuiltinPanel } from '@shared/panels'

/** Bind data reads to the page's own context, independently of main-window selection. */
export function builtinPanelCanInvoke(panel: BuiltinPanel, channel: string, args: unknown[]): boolean {
  const input = args[0] as Record<string, unknown> | undefined
  if (panel.kind === 'modelInput') {
    if (channel === 'files:saveImage' || channel === 'agent:events:subscribe') return true
    return channel === 'agent:activities:detail' && input?.kind === 'tool' && input.field === 'modelInput'
      && input.threadId === panel.threadId && input.runId === panel.runId && input.subagentId === panel.subagentId && input.id === panel.callId
  }
  if (panel.kind === 'memory') return ['memory:document:read', 'memory:activity'].includes(channel)
  if (['app:readHelp', 'app:openExternalUrl', 'files:readFileIcon', 'files:saveImage'].includes(channel)) return true
  if (channel === 'files:readAttachmentPreview' || channel === 'files:showItemInFolder') {
    const projectId = channel === 'files:readAttachmentPreview'
      ? (args[1] as { projectId?: string } | undefined)?.projectId : args[1]
    return !projectId || (panel.kind !== 'document' && projectId === panel.projectId)
  }
  if (panel.kind === 'projectMemory') {
    const scope = args[0] as { kind?: string; projectId?: string } | undefined
    return (channel === 'memory:document:read' || channel === 'memory:document:save') && scope?.kind === 'project' && scope.projectId === panel.projectId
  }
  if (panel.kind === 'document') return false
  if (panel.kind === 'experts') return ['agent:experts:list', 'agent:experts:clear'].includes(channel) && input?.threadId === panel.threadId
  if (panel.kind === 'processes') return ['agent:processes:list', 'agent:processes:terminate'].includes(channel) && input?.threadId === panel.threadId
  if (channel === 'agent:events:subscribe' || channel === 'agent:changes:cancelRead') return true
  // The activity handler resolves request IDs within the sending WebContents.
  if (channel === 'mcp:status') return panel.kind === 'subagent'
  if (channel === 'agent:activities:cancel') return panel.kind === 'subagent'
  if (channel === 'agent:threads:get') return !!panel.threadId && args[0] === panel.threadId
  if (['agent:activities:get', 'agent:activities:subagent', 'agent:activities:directory', 'agent:activities:detail'].includes(channel)) {
    return panel.kind === 'subagent' && input?.threadId === panel.threadId && input.runId === panel.runId
  }
  if (panel.kind !== 'files') return false
  if (channel === 'agent:panels:review') return true // The handler derives submission identity from the registered page.
  if (['agent:changes:git', 'agent:changes:gitContents', 'agent:changes:gitReferences'].includes(channel)) return input?.projectId === panel.projectId
  if (['agent:changes:rounds', 'agent:changes:roundFiles', 'agent:changes:roundContents'].includes(channel)) return !!panel.threadId && input?.threadId === panel.threadId
  return false
}
