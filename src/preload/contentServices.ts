import { ipcRenderer } from 'electron'
import type { ContentServices } from '@shared/panels'
import { subscribeAgentRuntimeEvents } from './agentEventSubscription'

/** The same content bridge is used by main and built-in content renderers. */
export const contentServices: ContentServices = {
  mcp: {
    status: () => ipcRenderer.invoke('mcp:status'),
    onStatus: listener => {
      const handler = (_event: Electron.IpcRendererEvent, status: import('@shared/types').McpToolStatus) => listener(status)
      ipcRenderer.on('mcp:status', handler)
      return () => ipcRenderer.removeListener('mcp:status', handler)
    }
  },
  preferences: {
    save: (scope, hash, content) => ipcRenderer.invoke('memory:document:save', scope, hash, content),
    read: scope => ipcRenderer.invoke('memory:document:read', scope),
    activity: () => ipcRenderer.invoke('memory:activity'),
    onChanged: listener => {
      ipcRenderer.on('memory:changed', listener)
      return () => ipcRenderer.removeListener('memory:changed', listener)
    }
  },
  app: {
    readHelp: id => ipcRenderer.invoke('app:readHelp', id),
    openExternalUrl: url => ipcRenderer.invoke('app:openExternalUrl', url)
  },
  files: {
    saveImage: dataUri => ipcRenderer.invoke('files:saveImage', dataUri),
    readAttachmentPreview: (path, options) => ipcRenderer.invoke('files:readAttachmentPreview', path, options),
    showItemInFolder: path => ipcRenderer.invoke('files:showItemInFolder', path),
    readFileIcon: (path, size) => ipcRenderer.invoke('files:readFileIcon', path, size)
  },
  agent: {
    experts: {
      list: input => ipcRenderer.invoke('agent:experts:list', input),
      clear: input => ipcRenderer.invoke('agent:experts:clear', input)
    },
    processes: {
      list: input => ipcRenderer.invoke('agent:processes:list', input),
      terminate: input => ipcRenderer.invoke('agent:processes:terminate', input)
    },
    changes: {
      availability: input => ipcRenderer.invoke('agent:changes:availability', input),
      gitContents: (input, requestId) => ipcRenderer.invoke('agent:changes:gitContents', input, requestId),
      gitReferences: (input, requestId) => ipcRenderer.invoke('agent:changes:gitReferences', input, requestId),
      rounds: (input, requestId) => ipcRenderer.invoke('agent:changes:rounds', input, requestId),
      roundFiles: (input, requestId) => ipcRenderer.invoke('agent:changes:roundFiles', input, requestId),
      roundContents: (input, requestId) => ipcRenderer.invoke('agent:changes:roundContents', input, requestId),
      cancelRead: requestId => ipcRenderer.invoke('agent:changes:cancelRead', requestId),
      git: (input, requestId) => ipcRenderer.invoke('agent:changes:git', input, requestId)
    },
    threads: { get: threadId => ipcRenderer.invoke('agent:threads:get', threadId) },
    activities: {
      directory: input => ipcRenderer.invoke('agent:activities:directory', input),
      cancel: requestId => ipcRenderer.invoke('agent:activities:cancel', requestId),
      detail: input => ipcRenderer.invoke('agent:activities:detail', input),
      get: input => ipcRenderer.invoke('agent:activities:get', input),
      subagent: input => ipcRenderer.invoke('agent:activities:subagent', input)
    },
    onEvent: (listener, synchronize, onError, replay) => subscribeAgentRuntimeEvents(ipcRenderer, listener, { synchronize, onError, replay })
  }
}
