import { packageResourceErrors } from '@shared/packageResources'
import { handleMainIpc } from './ipcSecurity'
import { registerExpertPluginIpc } from './plugins/expertPluginIpc'
import { showModalOpenDialog, dialogParentFromEvent } from './modalDialog'
import { addExternalExpertDirectory, updateExternalExpertDirectory, importExpertPackages, listExpertRoots, findExpertPackage, saveExpertPackage, deleteExpertPackage, moveExpertPackage, nextExpertPackageName, readExpertSettings } from './expertPackages'
import { listExpertFiles, readExpertFile, saveExpertFile } from './expertPackageFiles'
import { listExpertSkillSource } from './skillsStore'
import { listExpertToolSource } from './toolsStore'
import { emptyExpertCapabilities, type Expert, type ExpertSave } from '@shared/expert'
import type { ExpertDirectoryUpdate, ExpertPackageSource } from '@shared/expertPackages'
import type { PackageFileUpdate } from '@shared/packageFiles'
import { newExpertSkillDraft, saveExpertResource, deleteExpertResource, importExpertResources } from './expertPackageResources'
import { discoverExpertExternalResources, resolveExpertExternalSources } from './expertExternalResources'
import type { ExpertExternalReference, ExpertResourceRemoval } from '@shared/expertResources'
import { panelPages } from './panels/panelRegistry'
import { getExpertMcpStatus, stopExpertMcp } from './mcpRuntimeService'
import { expertMcpRuntimeServer } from './expertMcpConfiguration'
import { reconcileExpertSessions } from './agent/agentIpcHandlers'

async function mcpSource(id: string) {
  const expert = await findExpertPackage(id)
  return { key: expert.key!, servers: (expert.mcpServers ?? []).map((server, index) => ({ ...server,
    workingDir: expertMcpRuntimeServer(server, index, expert.directory).workingDir ?? '' })) }
}

export function registerExpertIpc() {
  registerExpertPluginIpc()
  handleMainIpc('experts:mcpStatus', async (_event, id: string) => getExpertMcpStatus(await mcpSource(id)))
  handleMainIpc('experts:setMcpRunning', async (_event, id: string, serverId: string, running: boolean) => {
    if (typeof serverId !== 'string' || typeof running !== 'boolean') throw new Error('Invalid Expert MCP start/stop request.')
    return getExpertMcpStatus(await mcpSource(id), { id: serverId, value: running })
  })
  handleMainIpc('experts:roots', () => listExpertRoots())
  handleMainIpc('experts:nextName', (_event, rootId: string) => nextExpertPackageName(rootId))
  handleMainIpc('experts:save', async (_event, expert: ExpertSave, expected: Expert | null, createSource?: ExpertPackageSource) => {
    const saved = await saveExpertPackage(expert, expected, createSource)
    await reconcileExpertSessions()
    panelPages.setResourceIcon('experts', saved)
    return saved
  })
  handleMainIpc('experts:delete', async (_event, id: string, expected: Expert) => {
    await deleteExpertPackage(id, expected)
    try { if (expected.key) await stopExpertMcp(expected.key) }
    finally { await reconcileExpertSessions() }
    panelPages.setResourceIcon('experts', { key: expected.key })
  })
  handleMainIpc('experts:move', (_event, id: string, direction: -1 | 1) => moveExpertPackage(id, direction))
  handleMainIpc('experts:addDirectory', async event => {
    const result = await showModalOpenDialog(dialogParentFromEvent(event), { properties: ['openDirectory'] })
    if (result.canceled || !result.filePaths[0]) return false
    await addExternalExpertDirectory(result.filePaths[0]); return true
  })
  handleMainIpc('experts:updateDirectory', async (_event, id: string, update: ExpertDirectoryUpdate) => {
    const removed = 'remove' in update && update.remove
      ? (await readExpertSettings()).packages.filter(item => item.sourceId === id).map(item => item.key) : []
    await updateExternalExpertDirectory(id, update)
    const results = await Promise.allSettled(removed.map(key => stopExpertMcp(key)))
    await reconcileExpertSessions()
    const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length) throw new AggregateError(failures, 'Failed to stop removed Expert MCP services.')
  })
  handleMainIpc('experts:import', async (event, source: ExpertPackageSource) => {
    const result = await showModalOpenDialog(dialogParentFromEvent(event), { properties: ['openDirectory', 'multiSelections'] })
    if (result.canceled || !result.filePaths.length) return false
    await importExpertPackages(result.filePaths, source); return true
  })
  handleMainIpc('experts:newSkillDraft', (_event, id: string) => newExpertSkillDraft(id))
  handleMainIpc('experts:saveResource', (_event, id: string, kind: 'skill' | 'tool', entry: string | undefined, content: string, expected?: PackageFileUpdate) => saveExpertResource(id, kind, entry, content, expected))
  handleMainIpc('experts:deleteResource', (_event, id: string, kind: 'skill' | 'tool', entry: string, expected: ExpertResourceRemoval) => deleteExpertResource(id, kind, entry, expected))
  handleMainIpc('experts:importResources', async (event, id: string, kind: 'skill' | 'tool') => {
    const expert = await findExpertPackage(id)
    const result = await showModalOpenDialog(dialogParentFromEvent(event), { properties: ['openDirectory', 'multiSelections'] })
    if (result.canceled || !result.filePaths.length) return { status: 'cancelled' }
    return importExpertResources(id, kind, result.filePaths, expert.directory!)
  })
  handleMainIpc('experts:previewReference', async (_event, reference: ExpertExternalReference) => {
    const result = await discoverExpertExternalResources({ key: '000000000000', id: 'preview', name: 'Preview', description: '',
      configuration: { capabilities: { ...emptyExpertCapabilities(), backgroundTools: true }, customTools: [], codingMode: false }, externalSources: resolveExpertExternalSources([reference]) })
    const names = reference.kind === 'tool' ? result.configuration.customTools.map(tool => tool.name) : result.configuration.expertSkillSources?.flatMap(source => source.directories.flatMap(directory => directory.entries?.map(entry => entry.relativePath) ?? [])) ?? []
    return { names, errors: result.errors }
  })
  handleMainIpc('experts:resources', async (_event, id: string) => {
    const expert = await findExpertPackage(id)
    const skills = await listExpertSkillSource(expert.key!, expert.packageSkillSource!, true)
    const tools = await listExpertToolSource(expert.key!, expert.packageToolSource!, true)
    return { skills, tools: tools.tools, loadErrors: packageResourceErrors(skills, tools) }
  })
  handleMainIpc('experts:listFiles', (_event, id: string, path?: string) => listExpertFiles(id, path))
  handleMainIpc('experts:readFile', (_event, id: string, path: string) => readExpertFile(id, path))
  handleMainIpc('experts:saveFile', (_event, id: string, path: string, update: PackageFileUpdate) => saveExpertFile(id, path, update))
}
