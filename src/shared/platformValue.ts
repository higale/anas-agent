/** Portable values are selected as a whole; no interpolation or implicit merging. */
export const platformKeys = ['win32', 'win32-x64', 'win32-arm64', 'darwin', 'darwin-x64', 'darwin-arm64', 'default'] as const
export type PlatformKey = typeof platformKeys[number]
export interface ResourcePlatform { platform: string; arch: string }
export interface PlatformChoices<T> { $platform: Partial<Record<PlatformKey, T>> }
export type PlatformValue<T> = T | PlatformChoices<T>

export function isPlatformValue<T>(value: PlatformValue<T>): value is PlatformChoices<T> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, '$platform'))
}

export function parsePlatformValue<T>(value: unknown, parse: (value: unknown) => T, field: string): PlatformValue<T> {
  if (!isPlatformValue(value)) return parse(value)
  if (Object.keys(value).length !== 1 || !value.$platform || typeof value.$platform !== 'object' || Array.isArray(value.$platform)) {
    throw new Error(`Invalid platform values: ${field}.`)
  }
  const entries = Object.entries(value.$platform)
  if (!entries.length || entries.some(([key]) => !platformKeys.includes(key as PlatformKey))) throw new Error(`Invalid platform keys: ${field}.`)
  return { $platform: Object.fromEntries(entries.map(([key, item]) => {
    try { return [key, parse(item)] }
    catch (error) { throw new Error(`${field}.$platform.${key}: ${error instanceof Error ? error.message : String(error)}`) }
  })) }
}

export function mapPlatformValue<T, U>(value: PlatformValue<T>, map: (value: T) => U): PlatformValue<U> {
  return isPlatformValue(value) ? { $platform: Object.fromEntries(Object.entries(value.$platform).map(([key, item]) => [key, map(item as T)])) } : map(value)
}

export function matchPlatformKey<T>(value: PlatformChoices<T>, target: ResourcePlatform): PlatformKey | undefined {
  return [`${target.platform}-${target.arch}`, target.platform, 'default'].find(key => Object.hasOwn(value.$platform, key)) as PlatformKey | undefined
}

export function resolvePlatformValue<T>(value: PlatformValue<T>, target: ResourcePlatform, field: string): T {
  if (!isPlatformValue(value)) return value
  const key = matchPlatformKey(value, target)
  if (key === undefined) throw new Error(`No value configured for ${target.platform}-${target.arch}: ${field}.`)
  return value.$platform[key] as T
}

export function platformText(value: unknown): string {
  if (typeof value !== 'string' || value.includes('\0')) throw new Error('Expected text without null characters.')
  return value
}

export function platformArguments(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('Expected an argument array.')
  return value.map(platformText)
}

export function platformStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a string object.')
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    if (!key || key.includes('\0')) throw new Error('Invalid entry name.')
    return [key, platformText(item)]
  }))
}

export interface PlatformConnectionFields {
  command: PlatformValue<string>
  args: PlatformValue<string[]>
  workingDir: PlatformValue<string>
  env: PlatformValue<Record<string, string>>
  url: PlatformValue<string>
  httpHeaders: PlatformValue<Record<string, string>>
}

export function resolvePlatformConnection<T extends PlatformConnectionFields & { type: 'stdio' | 'http' | 'sse' }>(server: T, target: ResourcePlatform) {
  const stdio = server.type === 'stdio'
  const read = <V>(value: PlatformValue<V>, field: string, active: boolean, empty: V): V =>
    !active && isPlatformValue(value) && matchPlatformKey(value, target) === undefined ? empty : resolvePlatformValue(value, target, field)
  return { ...server,
    command: read(server.command, 'command', stdio, ''),
    args: read(server.args, 'args', stdio, []),
    workingDir: read(server.workingDir, 'working_dir', stdio, ''),
    env: read(server.env, 'env', stdio, {}),
    url: read(server.url, 'url', !stdio, ''),
    httpHeaders: read(server.httpHeaders, 'http_headers', !stdio, {}) }
}
