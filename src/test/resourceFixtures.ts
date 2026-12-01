import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import type { ResourceDirectory } from '../shared/resourceIdentity'
import { resourceDirectoryName } from '../main/resourceDirectories'

/** Explicit source objects for isolated fixtures, independent of production ID allocation. */
export function directoryReference(path: string): ResourceDirectory {
  return { id: createHash('sha256').update(resolve(path)).digest('hex').slice(0, 16), name: resourceDirectoryName(path, path.endsWith('tools') ? 'tools' : 'skills'), path }
}
