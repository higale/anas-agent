export function nextAgentPackageName(packages: readonly { name: string; directory?: string }[], prefix: string): string {
  const existing = new Set(packages.flatMap(item => [item.name, item.directory?.split(/[\\/]/).filter(Boolean).at(-1)]).map(value => value?.toLowerCase()))
  let index = 1
  while (existing.has(`${prefix}-${index}`.toLowerCase())) index++
  return `${prefix}-${index}`
}
