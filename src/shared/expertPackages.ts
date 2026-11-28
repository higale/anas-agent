export interface ExpertPackageSettings {
  version: 0
  order: string[]
  disabled: string[]
  external_directories: ExpertExternalDirectory[]
}

export type ExpertDirectoryUpdate = { name: string } | { remove: true } | { direction: -1 | 1 }
export const expertSaveConflict = 'Expert package changed; refresh before saving.'
export function isExpertSaveConflict(error: unknown): boolean {
  return String(error).includes(expertSaveConflict)
}
export interface ExpertExternalDirectory { id: string; name: string; path: string }
export interface ExpertRootSummary extends ExpertExternalDirectory {
  kind: 'user' | 'external'
  available: boolean
  issue?: 'not_found' | 'not_directory' | 'unreadable'
  expertIds: string[]
  errors: { path: string; message: string }[]
}
export function normalizeExpertDirectoryName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 100) throw new Error('Invalid Expert directory display name.')
  return value.trim()
}

export function requireExpertPackageId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new Error('Invalid Expert package ID.')
  return value
}

export function normalizeExpertPackageSettings(value: unknown): ExpertPackageSettings {
  const raw = value as ExpertPackageSettings | undefined
  if (!raw || raw.version !== 0) throw new Error('Unsupported expert configuration version.')
  const ids = (items: unknown): string[] => {
    if (!Array.isArray(items) || items.length > 10000) throw new Error('Invalid Expert package selection.')
    return [...new Set(items.map(requireExpertPackageId))]
  }
  const directories = raw.external_directories ?? []
  if (!Array.isArray(directories) || directories.length > 256) throw new Error('Invalid external Expert directories.')
  const external = directories.map(item => {
    if (!item || typeof item.path !== 'string' || !item.path.trim() || item.path.includes('\0')) throw new Error('Invalid Expert directory path.')
    const id = requireExpertPackageId(item.id)
    if (id === 'system' || id === 'user') throw new Error('Reserved Expert directory ID.')
    return { id, name: normalizeExpertDirectoryName(item.name), path: item.path }
  })
  if (new Set(external.map(item => item.id)).size !== external.length) throw new Error('Duplicate Expert directory ID.')
  return { version: 0, order: ids(raw.order ?? []), disabled: ids(raw.disabled ?? []), external_directories: external }
}
