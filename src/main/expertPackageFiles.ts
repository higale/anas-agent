import { join, relative } from 'node:path'
import { listPackageFiles, readPackageFile, savePackageFile, validatePackageFileUpdate } from './packageFiles'
import { withExpertPackage, parseExpertManifest } from './expertPackages'
import { validateExpert } from '@shared/expert'
import { parseExpertMcps } from '@shared/expertMcp'
import type { PackageFileUpdate } from '@shared/packageFiles'
import { validateSkillManifestFileEdit } from './skillsStore'
import { assertToolDirectoryTreeIdle, validateToolManifestFileEdit } from './toolsStore'

export const listExpertFiles = (id: string, path?: string) => withExpertPackage(id, expert => listPackageFiles(expert.directory!, path))
export const readExpertFile = (id: string, path: string) => withExpertPackage(id, expert => readPackageFile(expert.directory!, path))
export async function saveExpertFile(id: string, path: string, update: PackageFileUpdate) {
  return withExpertPackage(id, async (expert, catalog) => {
    validatePackageFileUpdate(update)
    assertToolDirectoryTreeIdle(expert.directory!)
    const current = await readPackageFile(expert.directory!, path)
    const canonical = relative(expert.directory!, current.resolvedPath).replaceAll('\\', '/')
    if (canonical === 'EXPERT.json') {
      const raw = JSON.parse(update.content)
      if (raw.version !== 0 || raw.id !== expert.id) throw new Error('Edit the Expert ID in its settings to rename the package directory.')
      const next = { ...parseExpertManifest(update.content, current.path), enabled: expert.enabled, defaultLoadMode: expert.defaultLoadMode }
      validateExpert(catalog.map(item => item.id === id ? next : item))
    }
    if (canonical === 'mcps/mcps.json') parseExpertMcps(update.content)
    await validateSkillManifestFileEdit(join(expert.directory!, 'skills'), current.resolvedPath, update.content)
    await validateToolManifestFileEdit(join(expert.directory!, 'tools'), current.resolvedPath, update.content, 'expert')
    return savePackageFile(expert.directory!, path, update)
  })
}
