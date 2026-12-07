import { handleMainIpc } from './ipcSecurity'
import { showModalOpenDialog, dialogParentFromEvent } from './modalDialog'
import { addExternalExpertDirectory, updateExternalExpertDirectory, importExpertPackages, listExpertRoots, findExpertPackage, saveExpertPackage, deleteExpertPackage, moveExpertPackage, nextExpertPackageName } from './expertPackages'
import { listExpertFiles, readExpertFile, saveExpertFile } from './expertPackageFiles'
import { listSkillSnapshot } from './skillsStore'
import { listToolSnapshot } from './toolsStore'
import type { Expert, ExpertSave } from '@shared/expert'
import type { ExpertDirectoryUpdate, ExpertPackageSource } from '@shared/expertPackages'
import type { PackageFileUpdate } from '@shared/packageFiles'
import { panelPages } from './panels/panelRegistry'

export function registerExpertIpc() {
  handleMainIpc('experts:roots', () => listExpertRoots())
  handleMainIpc('experts:nextName', (_event, rootId: string) => nextExpertPackageName(rootId))
  handleMainIpc('experts:save', async (_event, expert: ExpertSave, expected: Expert | null, createSource?: ExpertPackageSource) => {
    const saved = await saveExpertPackage(expert, expected, createSource)
    panelPages.setResourceIcon('experts', saved)
    return saved
  })
  handleMainIpc('experts:delete', async (_event, id: string, expected: Expert) => {
    await deleteExpertPackage(id, expected)
    panelPages.setResourceIcon('experts', { key: expected.key })
  })
  handleMainIpc('experts:move', (_event, id: string, direction: -1 | 1) => moveExpertPackage(id, direction))
  handleMainIpc('experts:addDirectory', async event => {
    const result = await showModalOpenDialog(dialogParentFromEvent(event), { properties: ['openDirectory'] })
    if (result.canceled || !result.filePaths[0]) return false
    await addExternalExpertDirectory(result.filePaths[0]); return true
  })
  handleMainIpc('experts:updateDirectory', (_event, id: string, update: ExpertDirectoryUpdate) => updateExternalExpertDirectory(id, update))
  handleMainIpc('experts:import', async (event, source: ExpertPackageSource) => {
    const result = await showModalOpenDialog(dialogParentFromEvent(event), { properties: ['openDirectory', 'multiSelections'] })
    if (result.canceled || !result.filePaths.length) return false
    await importExpertPackages(result.filePaths, source); return true
  })
  handleMainIpc('experts:resources', async (_event, id: string) => {
    const expert = await findExpertPackage(id)
    const skills = await listSkillSnapshot({ expertSources: [{ id: expert.key!, directories: [], packageSource: expert.packageSkillSource }] })
    const tools = await listToolSnapshot({ expertSources: [{ id: expert.key!, directories: [], packageSource: expert.packageToolSource }] })
    return { skills: { roots: skills.roots.filter(root => root.packageOwned), skills: skills.skills.filter(skill => skill.packageOwned) },
      tools: tools.tools.filter(tool => tool.packageOwned) }
  })
  handleMainIpc('experts:listFiles', (_event, id: string, path?: string) => listExpertFiles(id, path))
  handleMainIpc('experts:readFile', (_event, id: string, path: string) => readExpertFile(id, path))
  handleMainIpc('experts:saveFile', (_event, id: string, path: string, update: PackageFileUpdate) => saveExpertFile(id, path, update))
}
