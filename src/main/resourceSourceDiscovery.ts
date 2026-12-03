import { access, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { ResourceDirectory } from '@shared/resourceIdentity'
import { registerResourceEntries } from './resourceRegistration'
import { samePath } from './pathContainment'

/** Resolve a draft against the current owner once, before committing its choices. */
export function mergeResourceRegistrations(current: readonly ResourceDirectory[], draft: readonly ResourceDirectory[], prefix: (sourceId: string) => string) {
  const references = new Map<string, string>()
  const directories = draft.map(directory => {
    const saved = current.find(item => item.id === directory.id)
    if (saved && !samePath(saved.path, directory.path)) throw new Error('Resource source location changed; refresh before saving.')
    const entries = [...saved?.entries ?? []]
    for (const entry of directory.entries ?? []) {
      const existing = entries.find(item => samePath(item.relativePath, entry.relativePath))
      if (existing) references.set(`${prefix(directory.id)}:${entry.key}`, `${prefix(directory.id)}:${existing.key}`)
      else {
        if (entries.some(item => item.key === entry.key)) throw new Error('Conflicting resource registration key.')
        entries.push(entry)
      }
    }
    return { ...directory, entries }
  })
  return { directories, reference: (id: string) => references.get(id) ?? id }
}

/** Pure preview: the owner decides whether to commit the returned registrations or keep them in a draft. */
export async function discoverResourceDirectories(directories: readonly ResourceDirectory[], kind: 'skill' | 'tool'): Promise<ResourceDirectory[]> {
  return Promise.all(directories.map(async directory => {
    let entries
    try { entries = await readdir(directory.path, { withFileTypes: true }) }
    catch (error) {
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return { ...directory, entries: [...directory.entries ?? []] }
      throw error
    }
    if (entries.length > 10000) throw new Error('Too many entries in resource directory.')
    const discovered = await Promise.all(entries.filter(entry => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
      .map(async entry => {
        try { await access(join(directory.path, entry.name, kind === 'skill' ? 'SKILL.md' : 'TOOL.json')); return entry.name }
        catch (error) { if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return undefined; throw error }
      }))
    return { ...directory, entries: registerResourceEntries(directory.entries ?? [], discovered.filter((entry): entry is string => entry !== undefined)).entries }
  }))
}
