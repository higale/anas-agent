import { existsSync, lstatSync, readdirSync, type Dirent } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'

/** The selected data root may itself be an alias. Every existing directory
 * below it must be real before opening, creating or removing managed data. */
export function assertStorageDirectory(root: string, directory: string): void {
  const path = relative(root, directory)
  if (!path) return
  if (isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`)) throw new Error('Storage path is outside the data directory.')
  let current = root
  for (const part of path.split(sep)) {
    current = join(current, part)
    const entry = lstatSync(current, { throwIfNoEntry: false })
    if (!entry) return
    if (!entry.isDirectory()) throw new Error(`Storage path must be a real directory: ${current}`)
  }
}

export const sqliteSidecars = ['-wal', '-shm', '-journal'] as const

export function assertStorageDatabase(root: string, file: string): void {
  assertStorageDirectory(root, dirname(file))
  const database = lstatSync(file, { throwIfNoEntry: false })
  if (database && !database.isFile()) throw new Error(`Database storage must be a regular file: ${file}`)
  for (const suffix of sqliteSidecars) {
    const entry = lstatSync(file + suffix, { throwIfNoEntry: false })
    if (entry && !entry.isFile()) throw new Error(`Database storage must be a regular file: ${file + suffix}`)
    if (entry && !database) throw new Error(`Database is missing but its recovery files remain: ${file}`)
  }
}

export function isProjectDirectoryId(value: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(value)
}

/** Collection directories may also contain arbitrary user or OS entries. */
export function isConversationStorageEntry(directory: string, entry: Dirent, registered = false): boolean {
  return registered || entry.isDirectory() && existsSync(join(directory, entry.name, 'conversation.sqlite'))
}

export function isProjectStorageEntry(directory: string, entry: Dirent, registered = false): boolean {
  if (!isProjectDirectoryId(entry.name)) return false
  if (registered) return true
  if (!entry.isDirectory()) return false
  const project = join(directory, entry.name)
  if (existsSync(join(project, 'project.json'))) return true
  const conversations = join(project, 'conversations')
  return existsSync(conversations) && lstatSync(conversations).isDirectory()
    && readdirSync(conversations, { withFileTypes: true }).some(child => isConversationStorageEntry(conversations, child))
}
