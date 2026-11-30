import { join } from 'node:path'
import { handleMainIpc } from './ipcSecurity'
import { showModalOpenDialog, dialogParentFromEvent } from './modalDialog'
import { getAppConfigSnapshot } from './config/appConfig'
import { addExternalExpertDirectory, updateExternalExpertDirectory, importExpertPackages, listExpertRoots, findExpertPackage, saveExpertPackage, deleteExpertPackage, moveExpertPackage, nextExpertPackageName } from './expertPackages'
import { listExpertFiles, readExpertFile, saveExpertFile } from './expertPackageFiles'
import { listSkillSnapshot } from './skillsStore'
import { listToolSnapshot } from './toolsStore'
import type { Expert, ExpertSave } from '@shared/expert'
import type { ExpertDirectoryUpdate } from '@shared/expertPackages'
import type { PackageFileUpdate } from '@shared/packageFiles'

export function registerExpertIpc() {
  handleMainIpc('experts:roots', () => listExpertRoots())
  handleMainIpc('experts:nextName', (_event, rootId: string) => nextExpertPackageName(rootId))
  handleMainIpc('experts:save', async (_event, expert: ExpertSave, expected: Expert | null, createRootId?: string) => { await saveExpertPackage(expert, expected, createRootId); return getAppConfigSnapshot() })
  handleMainIpc('experts:delete', async (_event, id: string) => { await deleteExpertPackage(id); return getAppConfigSnapshot() })
  handleMainIpc('experts:move', async (_event, id: string, direction: -1 | 1) => { await moveExpertPackage(id, direction); return getAppConfigSnapshot() })
  handleMainIpc('experts:addDirectory', async event => {
    const result = await showModalOpenDialog(dialogParentFromEvent(event), { properties: ['openDirectory'] })
    if (result.canceled || !result.filePaths[0]) return false
    await addExternalExpertDirectory(result.filePaths[0]); return true
  })
  handleMainIpc('experts:updateDirectory', (_event, id: string, update: ExpertDirectoryUpdate) => updateExternalExpertDirectory(id, update))
  handleMainIpc('experts:import', async (event, rootId: string) => {
    const result = await showModalOpenDialog(dialogParentFromEvent(event), { properties: ['openDirectory', 'multiSelections'] })
    if (result.canceled || !result.filePaths.length) return null
    await importExpertPackages(result.filePaths, rootId); return getAppConfigSnapshot()
  })
  handleMainIpc('experts:resources', async (_event, id: string) => {
    const expert = await findExpertPackage(id)
    const skills = await listSkillSnapshot({ expertSources: [{ id, directories: [], packageDirectory: join(expert.directory!, 'skills') }] })
    const tools = await listToolSnapshot({ expertSources: [{ id, directories: [], packageDirectory: join(expert.directory!, 'tools') }] })
    return { skills: { roots: skills.roots.filter(root => root.id === `expert:${id}:skill:package`), skills: skills.skills.filter(skill => skill.rootId === `expert:${id}:skill:package`) },
      tools: tools.tools.filter(tool => tool.rootId === `expert:${id}:tool:package`) }
  })
  handleMainIpc('experts:listFiles', (_event, id: string, path?: string) => listExpertFiles(id, path))
  handleMainIpc('experts:readFile', (_event, id: string, path: string) => readExpertFile(id, path))
  handleMainIpc('experts:saveFile', (_event, id: string, path: string, update: PackageFileUpdate) => saveExpertFile(id, path, update))
}
