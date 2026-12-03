import { lstat, rename } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { nextAgentPackageName } from '@shared/agentPackageNames'
import { assertUserResourceDirectory } from './bundledDirectories'

/** Keep catalog identity and validated availability with the selected destination. */
export async function selectWritablePackageRoot<T extends { id: string; path: string; kind: string; available: boolean }>(rootId: string | undefined, roots: readonly T[]): Promise<T> {
  const root = roots.find(item => item.id === rootId)
  if (!root || (root.kind !== 'user' && root.kind !== 'external')) throw new Error('Select an editable package directory.')
  if (!root.available) throw new Error('Package directory is unavailable; refresh before saving.')
  await assertUserResourceDirectory(root.path)
  return root
}

async function exists(path: string): Promise<boolean> {
  try { await lstat(path); return true }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error }
}

export class PackageDirectoryOccupied extends Error {}

export async function assertPackageDirectoryAvailable(source: string, target: string): Promise<void> {
  if (!await exists(target)) return
  const [sourceInfo, targetInfo] = await Promise.all([lstat(source), lstat(target)])
  const sameEntry = source.toLowerCase() === target.toLowerCase()
    && sourceInfo.dev === targetInfo.dev && sourceInfo.ino === targetInfo.ino
  if (!sameEntry) throw new PackageDirectoryOccupied(`Package directory already exists: ${basename(target)}`)
}

/** Keep files at a visible path and restore that path if the associated save fails. */
export async function renamePackageDirectory(source: string, target: string, save: () => Promise<void>): Promise<void> {
  await assertPackageDirectoryAvailable(source, target)
  await rename(source, target)
  try { await save() }
  catch (reason) {
    try { await assertPackageDirectoryAvailable(target, source); await rename(target, source) }
    catch (rollback) { throw new Error(`Could not save the package or restore its directory. Files remain at ${target}. ${String(reason)}; ${String(rollback)}`) }
    throw reason
  }
}

export async function nextAvailableAgentPackageName(directory: string, packages: readonly { name: string; directory?: string }[], prefix: string): Promise<string> {
  const occupied = [...packages]
  for (;;) {
    const name = nextAgentPackageName(occupied, prefix)
    if (!await exists(join(directory, name))) return name
    occupied.push({ name })
  }
}
