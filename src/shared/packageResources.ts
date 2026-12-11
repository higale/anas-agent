import type { SkillSnapshot } from './types'
import type { ToolPackage, ToolSnapshot } from './toolPackages'
import type { PackageLoadIssue } from './packageErrors'

export interface PackageResourceCatalog {
  skills: SkillSnapshot
  tools: ToolPackage[]
  loadErrors?: PackageLoadIssue[]
}

/** Missing optional package directories are empty; present but damaged resources are not. */
export function packageResourceErrors(skills: SkillSnapshot, tools: ToolSnapshot): PackageLoadIssue[] {
  return [
    ...skills.roots.filter(root => !root.available && root.issue !== 'not_found').map(root => ({
      path: root.path, message: `Skill directory: ${root.issue === 'not_directory' ? 'Not a directory.' : 'Cannot read directory.'}`
    })),
    ...skills.skills.flatMap(skill => skill.loadError ? [{ path: `${skill.dirPath}/SKILL.md`,
      message: [skill.loadError.code.replaceAll('_', ' '), skill.loadError.detail,
        skill.loadError.expected ? `Expected: ${skill.loadError.expected}; found: ${skill.loadError.name ?? ''}` : undefined].filter(Boolean).join('. ') }] : []),
    ...tools.roots.flatMap(root => root.error && root.error.code !== 'path_not_found' ? [{ path: root.path,
      message: [root.error.code.replaceAll('_', ' '), root.error.detail].filter(Boolean).join(': ') }] : []),
    ...tools.tools.flatMap(tool => tool.error ? [{ path: tool.error.path,
      message: [tool.error.code.replaceAll('_', ' '), tool.error.detail].filter(Boolean).join(': ') }] : [])
  ]
}
