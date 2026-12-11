import { requireResourceName } from './resourceIdentity'
import type { PackageFileUpdate } from './packageFiles'

export type ExpertResourceRemoval = PackageFileUpdate | { unreadable: true }

export interface ExpertExternalReference {
  name: string
  kind: 'skill' | 'tool'
  path: string
}

export interface ExpertExternalSource { name: string; kind: 'skill' | 'tool'; path: string }

export function expertExternalReferences(value: unknown): ExpertExternalReference[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 256) throw new Error('Invalid Expert external references.')
  return value.map(item => {
    if (!item || Array.isArray(item) || !['skill', 'tool'].includes(item.kind)) throw new Error('Invalid Expert external reference.')
    const text = item.path === undefined ? '' : item.path
    if (typeof text !== 'string' || text.includes('\0') || text.length > 32768) throw new Error('Invalid external resource path.')
    const path = text.trim()
    if (path && path !== '~' && !/^~[\\/]/.test(path) && !path.startsWith('/')
      && !/^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/.test(path)) {
      throw new Error('External resources require an absolute path or ~/ path.')
    }
    return { name: requireResourceName(item.name), kind: item.kind, path }
  })
}

export function expertExternalSources(value: unknown): ExpertExternalSource[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 256) throw new Error('Invalid Expert external sources.')
  return value.map(item => {
    if (!item || !['skill', 'tool'].includes(item.kind) || typeof item.path !== 'string' || item.path.includes('\0')) throw new Error('Invalid Expert external source.')
    return { name: requireResourceName(item.name), kind: item.kind, path: item.path }
  })
}

export type ExpertResourceImportResult = { status: 'cancelled' } | { status: 'completed'; names: string[]; failures: { name: string; error: string }[] }
