import { relative } from 'node:path'
import { listPackageFiles, readPackageFile, savePackageFile, validatePackageFileUpdate } from './packageFiles'
import { withExpertPackage, normalizeExpertDefinition } from './expertPackages'
import { validateExpert } from '@shared/expert'
import type { PackageFileUpdate } from '@shared/packageFiles'
import { inspectSkillText } from './skillDefinition'
import { parseCustomTools } from '@shared/customTools'
import { assertToolDirectoryTreeIdle } from './toolsStore'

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
      if (raw.version !== 0 || raw.id !== expert.id || raw.name !== expert.name) throw new Error('Edit the Expert name in its settings; package identity cannot be changed.')
      const next = normalizeExpertDefinition({ ...raw, enabled: expert.enabled }, true)
      validateExpert(catalog.map(item => item.id === id ? next : item))
    } else if (/^skills\/[^/]+\/SKILL\.md$/.test(canonical)) {
      const result = inspectSkillText(update.content, canonical.split('/')[1])
      if ('code' in result) throw new Error(`Invalid Skill: ${result.code}`)
    } else if (/^tools\/[^/]+\/TOOL\.json$/.test(canonical)) parseCustomTools([JSON.parse(update.content)])
    return savePackageFile(expert.directory!, path, update)
  })
}
