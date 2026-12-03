import { isResourceId, normalizeResourceDirectories, requireResourceId, type ResourceDirectoryUpdate } from './resourceIdentity'
import { parseResourcePackages, serializeResourcePackages, type ResourcePackage } from './resourceTree'
export interface ExpertPackageSettings {
  version: 0
  order: string[]
  disabled: string[]
  external_directories: ExpertExternalDirectory[]
  packages: ResourcePackage[]
}

export type ExpertDirectoryUpdate = ResourceDirectoryUpdate | { remove: true } | { direction: -1 | 1 }
export const expertSaveConflict = 'Expert package changed; refresh before saving.'
export function isExpertSaveConflict(error: unknown): boolean {
  return String(error).includes(expertSaveConflict)
}
export interface ExpertExternalDirectory { id: string; name: string; path: string }
export type ExpertPackageSource = Pick<ExpertExternalDirectory, 'id' | 'path'>
export interface ExpertRootSummary extends ExpertExternalDirectory {
  kind: 'user' | 'external'
  available: boolean
  issue?: 'not_found' | 'not_directory' | 'unreadable'
  expertIds: string[]
  errors: { path: string; message: string }[]
}
export function requireExpertPackageId(value: unknown): string { return requireResourceId(value) }

export function normalizeExpertPackageSettings(value: unknown, stored = false): ExpertPackageSettings {
  const raw = value as ExpertPackageSettings | undefined
  if (!raw || raw.version !== 0) throw new Error('Unsupported expert configuration version.')
  const ids = (items: unknown): string[] => {
    if (!Array.isArray(items) || items.length > 10000) throw new Error('Invalid Expert package selection.')
    return [...new Set(stored ? items.filter(isResourceId) : items.map(requireExpertPackageId))]
  }
  const external = normalizeResourceDirectories(raw.external_directories, stored)
  const packages = stored ? parseResourcePackages(raw.packages ?? []) : parseResourcePackages(serializeResourcePackages(raw.packages ?? []))
  return { version: 0, order: ids(raw.order ?? []), disabled: ids(raw.disabled ?? []), external_directories: external, packages }
}

export function serializeExpertPackageSettings(value: ExpertPackageSettings) {
  return { ...normalizeExpertPackageSettings(value), packages: serializeResourcePackages(value.packages) }
}
