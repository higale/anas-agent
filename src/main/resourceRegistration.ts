import { randomBytes } from 'node:crypto'
import { requireResourceEntryPath, type ResourceEntry } from '@shared/resourceTree'

export function newResourceKey(siblings: readonly { key: string }[]): string {
  const occupied = new Set(siblings.map(item => item.key))
  let key: string
  do { key = randomBytes(6).toString('hex') } while (occupied.has(key))
  return key
}

/** Pure reconciliation; the caller commits the complete result before publishing new references. */
export function registerResourceEntries(current: readonly ResourceEntry[], discovered: readonly string[], caseInsensitive = process.platform === 'win32') {
  const normalize = (path: string) => caseInsensitive ? path.toLowerCase() : path
  const entries = current.map(item => ({ ...item }))
  const locations = new Map(entries.map(item => [normalize(item.relativePath), item]))
  if (locations.size !== entries.length) throw new Error('Duplicate resource location in one scope.')
  const found: ResourceEntry[] = []
  const seen = new Set<string>()
  for (const value of discovered) {
    const path = requireResourceEntryPath(value)
    const location = normalize(path)
    if (seen.has(location)) throw new Error('Duplicate discovered resource location.')
    seen.add(location)
    let entry = locations.get(location)
    if (!entry) {
      entry = { key: newResourceKey(entries), relativePath: path }
      entries.push(entry)
      locations.set(location, entry)
    }
    found.push(entry)
  }
  return { entries, found, changed: entries.length !== current.length }
}

export function relocateResourceEntry(current: readonly ResourceEntry[], key: string, relativePath: string, caseInsensitive = process.platform === 'win32'): ResourceEntry[] {
  const path = requireResourceEntryPath(relativePath)
  if (!current.some(item => item.key === key)) throw new Error('Resource registration no longer exists.')
  const normalize = (value: string) => caseInsensitive ? value.toLowerCase() : value
  if (current.some(item => item.key !== key && normalize(item.relativePath) === normalize(path))) throw new Error('Resource location is already registered.')
  return current.map(item => item.key === key ? { ...item, relativePath: path } : { ...item })
}
