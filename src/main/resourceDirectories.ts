import { basename, dirname, isAbsolute, resolve } from 'node:path'
import { ProjectOperationFailure } from '@shared/projectOperation'
import { samePath } from './pathContainment'
import { newResourceKey } from './resourceRegistration'
import { normalizeResourceDirectories, type ResourceDirectory } from '@shared/resourceIdentity'
import { discoverResourceDirectories } from './resourceSourceDiscovery'

export async function createResourceDirectories(paths: readonly string[], kind: 'skills' | 'tools'): Promise<ResourceDirectory[]> {
  const result: ResourceDirectory[] = []
  for (const path of paths) {
    const normalized = resolve(path)
    if (!result.some(item => samePath(item.path, normalized))) result.push({ id: newResourceKey(result.map(item => ({ key: item.id }))), name: resourceDirectoryName(normalized, kind), path: normalized })
  }
  return discoverResourceDirectories(result, kind === 'skills' ? 'skill' : 'tool')
}

export function resourceDirectoryName(path: string, kind: 'skills' | 'tools'): string {
  const leaf = basename(path)
  if (leaf.toLowerCase() !== kind) return leaf || path
  const parent = dirname(path)
  const parentName = basename(parent)
  if (parentName === '.agents' || parentName === '.codex') return basename(dirname(parent)) || leaf
  return parentName || leaf
}

/** Validate references without requiring offline or removed directories to exist. */
export function parseResourceDirectories(value: unknown): ResourceDirectory[] {
  const directories = normalizeResourceDirectories(value)
  if (directories.some(item => !isAbsolute(item.path))) {
    throw new ProjectOperationFailure({ code: 'invalid_settings' }, 'Resource directories must be absolute directory paths.')
  }
  const result: ResourceDirectory[] = []
  for (const directory of directories) {
    const normalized = resolve(directory.path)
    if (result.some(existing => samePath(existing.path, normalized))) throw new Error('Duplicate resource directory path.')
    result.push({ ...directory, path: normalized })
  }
  return result
}
