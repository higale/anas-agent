export interface PackageLoadIssue { path: string; message: string }
export type PackageIssueReporter = (resource: string, error: unknown) => void

export function packageLoadIssues(value: unknown): PackageLoadIssue[] {
  if (!Array.isArray(value) || value.some(item => !item || typeof item.path !== 'string' || typeof item.message !== 'string')) throw new Error('Invalid package load errors.')
  return value.map(item => ({ path: item.path, message: item.message }))
}

/** Strict writes and tolerant discovery share the same validation rules. */
export function parsePackagePart<T>(resource: string, read: () => T, report?: PackageIssueReporter): T | undefined {
  try { return read() } catch (error) {
    if (!report) throw error
    report(resource, error)
    return undefined
  }
}

export function parsePackageEntries<T>(value: unknown, parse: (value: unknown) => T[], resource: string, report?: PackageIssueReporter, maximum = 10000): T[] {
  if (!report) return parse(value)
  if (Array.isArray(value) && value.length > maximum) { report(resource, new Error(`Too many resource entries (maximum ${maximum}).`)); return [] }
  try { return parse(value) } catch { /* Isolate invalid members using the same parser below. */ }
  // Malformed collections are unavailable; malformed members do not hide their siblings.
  if (value === undefined || !Array.isArray(value)) return parsePackagePart(resource, () => parse(value), report) ?? []
  const accepted: unknown[] = []
  let result: T[] = []
  for (const [index, item] of value.entries()) {
    const label = item && typeof item === 'object' && typeof item.id === 'string' ? ` (${item.id})` : ''
    const next = parsePackagePart(`${resource}[${index}]${label}`, () => parse([...accepted, item]), report)
    if (next) { accepted.push(item); result = next }
  }
  return result
}
