/** Readable package names shared by subagents and experts. */
export function isAgentPackageName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
}

export function nextAgentPackageName(packages: readonly { name: string; directory?: string }[], prefix: string): string {
  const existing = new Set(packages.flatMap(item => [item.name, item.directory?.split(/[\\/]/).filter(Boolean).at(-1)]))
  let index = 1
  while (existing.has(`${prefix}-${index}`)) index++
  return `${prefix}-${index}`
}
