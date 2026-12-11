import { isResourceId, normalizeResourceDirectories, requireResourceId, type ResourceDirectoryUpdate } from './resourceIdentity'
import { parseResourcePackages, serializeResourcePackages, type ResourcePackage } from './resourceTree'
// Persisted identities also cover former presets in conversation snapshots.
// The bundled data/subagents directory determines which Agents are currently built in.
export const subagentPresetIds = ['general-purpose', 'web-researcher', 'project-analyst'] as const
export const subagentSaveConflict = 'Agent package changed; refresh before saving.'
export function isSubagentSaveConflict(error: unknown): boolean {
  return String(error).includes(subagentSaveConflict)
}
export interface SubagentPackageSettings {
  version: 1
  order: string[]
  disabled: string[]
  external_directories: SubagentExternalDirectory[]
  packages: ResourcePackage[]
}

export type SubagentDirectoryUpdate = ResourceDirectoryUpdate | { remove: true } | { direction: -1 | 1 }
export interface SubagentExternalDirectory { id: string; name: string; path: string }
export interface SubagentRootSummary extends SubagentExternalDirectory {
  kind: 'system' | 'user' | 'external'
  available: boolean
  issue?: 'not_found' | 'not_directory' | 'unreadable'
  agentIds: string[]
  errors: { path: string; message: string; packageId?: string }[]
}
export function requireSubagentPackageId(value: unknown): string { return requireResourceId(value) }

export function normalizeSubagentPackageSettings(value: unknown, stored = false): SubagentPackageSettings {
  const raw = value as SubagentPackageSettings | undefined
  if (!raw || raw.version !== 1 || 'subagents' in raw) throw new Error('Unsupported subagent configuration version.')
  const ids = (items: unknown): string[] => {
    if (!Array.isArray(items) || items.length > 10000) throw new Error('Invalid Agent package selection.')
    return [...new Set(stored ? items.filter(isResourceId) : items.map(requireSubagentPackageId))]
  }
  const external = normalizeResourceDirectories(raw.external_directories, stored)
  const packages = stored ? parseResourcePackages(raw.packages ?? []) : parseResourcePackages(serializeResourcePackages(raw.packages ?? []))
  return { version: 1, order: ids(raw.order ?? []), disabled: ids(raw.disabled ?? []), external_directories: external, packages }
}

export function serializeSubagentPackageSettings(value: SubagentPackageSettings) {
  return { ...normalizeSubagentPackageSettings(value), packages: serializeResourcePackages(value.packages) }
}
