import { requireResourceName } from './resourceIdentity'
import type { PackageFileUpdate } from './packageFiles'
import { parsePlatformValue, type PlatformValue } from './platformValue'

export type ExpertResourceRemoval = PackageFileUpdate | { unreadable: true }

export interface ExpertExternalReference {
  name: string
  kind: 'skill' | 'tool'
  path: PlatformValue<string>
}

export interface ExpertExternalSource { name: string; kind: 'skill' | 'tool'; path: string; error?: string }

export function expertExternalReferences(value: unknown): ExpertExternalReference[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 256) throw new Error('Invalid Expert external references.')
  return value.map(item => {
    if (!item || Array.isArray(item) || !['skill', 'tool'].includes(item.kind)) throw new Error('Invalid Expert external reference.')
    const path = parsePlatformValue(item.path === undefined ? '' : item.path, externalReferencePath, 'path')
    return { name: requireResourceName(item.name), kind: item.kind, path }
  })
}

export function externalReferencePath(text: unknown): string {
  if (typeof text !== 'string' || text.includes('\0') || text.length > 32768) throw new Error('Invalid external resource path.')
  const path = text.trim()
  if (path && path !== '~' && !/^~[\\/]/.test(path) && !path.startsWith('/')
    && !/^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/.test(path)) {
    throw new Error('External resources require an absolute path or ~/ path.')
  }
  return path
}

export function expertExternalSources(value: unknown): ExpertExternalSource[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 256) throw new Error('Invalid Expert external sources.')
  return value.map(item => {
    if (!item || !['skill', 'tool'].includes(item.kind) || typeof item.path !== 'string' || item.path.includes('\0')) throw new Error('Invalid Expert external source.')
    if (item.error !== undefined && typeof item.error !== 'string') throw new Error('Invalid external resource resolution error.')
    return { name: requireResourceName(item.name), kind: item.kind, path: item.path, ...(item.error === undefined ? {} : { error: item.error }) }
  })
}

export type ExpertResourceImportResult = { status: 'cancelled' } | { status: 'completed'; names: string[]; failures: { name: string; error: string }[] }
