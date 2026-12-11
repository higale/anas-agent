import { expect, it } from 'vitest'
import { mapPlatformValue, parsePlatformValue, platformArguments, platformStringRecord, platformText, resolvePlatformValue } from './platformValue'
import { parseCustomToolCommand, parseToolManifest, resolveCustomTool, serializeToolManifest } from './customTools'

const targets = [
  { platform: 'darwin', arch: 'arm64' }, { platform: 'darwin', arch: 'x64' },
  { platform: 'win32', arch: 'x64' }, { platform: 'win32', arch: 'arm64' }
]

it.each(targets)('selects $platform-$arch before the system and explicit default without changing the definition', target => {
  const value = parsePlatformValue({ $platform: {
    'darwin-arm64': 'mac-arm', 'darwin-x64': 'mac-intel', 'win32-x64': 'win-x64', 'win32-arm64': 'win-arm',
    darwin: 'mac', win32: 'win', default: 'generic'
  } }, platformText, 'command')
  const before = JSON.stringify(value)
  const expected = { 'darwin-arm64': 'mac-arm', 'darwin-x64': 'mac-intel', 'win32-x64': 'win-x64', 'win32-arm64': 'win-arm' }
  expect(resolvePlatformValue(value, target, 'command')).toBe(expected[`${target.platform}-${target.arch}` as keyof typeof expected])
  expect(JSON.stringify(value)).toBe(before)
  expect(resolvePlatformValue({ $platform: { darwin: 'mac', win32: 'win', default: 'generic' } }, target, 'path')).toBe(target.platform === 'win32' ? 'win' : 'mac')
  expect(resolvePlatformValue({ $platform: { default: 'generic' } }, target, 'path')).toBe('generic')
})

it('keeps literal strings, backslashes, empty values and whole arrays/objects intact', () => {
  const target = targets[0]
  const text = '~/.local/a\\b/{IF MACOS}{{args}}'
  expect(resolvePlatformValue(parsePlatformValue(text, platformText, 'path'), target, 'path')).toBe(text)
  expect(resolvePlatformValue({ $platform: { darwin: '', default: 'fallback' } }, target, 'path')).toBe('')
  const args = parsePlatformValue({ $platform: { darwin: [], default: ['--mode', 'a b', ''] } }, platformArguments, 'args')
  expect(resolvePlatformValue(args, target, 'args')).toEqual([])
  expect(resolvePlatformValue(args, targets[2], 'args')).toEqual(['--mode', 'a b', ''])
  const env = parsePlatformValue({ $platform: { darwin: { A: 'a=b' }, default: { B: 'b' } } }, platformStringRecord, 'env')
  expect(resolvePlatformValue(env, target, 'env')).toEqual({ A: 'a=b' })
  expect(mapPlatformValue(args, value => JSON.stringify(value))).toEqual({ $platform: { darwin: '[]', default: '["--mode","a b",""]' } })
})

it('reports absent targets and invalid branches without choosing another architecture', () => {
  expect(() => resolvePlatformValue({ $platform: { 'win32-x64': 'x64' } }, targets[3], 'command')).toThrow('win32-arm64: command')
  for (const value of [{ $platform: {} }, { $platform: [] }, { $platform: { WINDOWS: 'x' } }, { $platform: { default: 'x' }, extra: 'x' }]) {
    expect(() => parsePlatformValue(value, platformText, 'path')).toThrow('path')
  }
  expect(() => parsePlatformValue({ $platform: { darwin: 'ok', win32: null } }, platformText, 'path')).toThrow('path.$platform.win32')
  expect(() => parsePlatformValue({ $platform: { darwin: { $platform: { default: 'nested' } } } }, platformText, 'path')).toThrow('path.$platform.darwin')
})

it('validates each tool command separately and freezes only the selected command while preserving the package', () => {
  const manifest = { version: 0, name: 'portable', description: 'Portable tool', timeout_seconds: 30,
    command: { $platform: { darwin: '"{{tool_dir}}/native/mac/tool" {{args}}', win32: '"{{tool_dir}}/native/win/tool.exe" --windows {{args}}' } },
    input_schema: { type: 'object' } }
  const definition = parseToolManifest(manifest)
  const frozen = resolveCustomTool(definition, targets[2])
  expect(parseCustomToolCommand(frozen.command)).toEqual({ executable: '{{tool_dir}}/native/win/tool.exe', args: ['--windows', '{{args}}'] })
  expect(serializeToolManifest(definition)).toMatchObject(manifest)
  manifest.command.$platform.win32 = 'changed {{args}}'
  expect(frozen.command).toBe('"{{tool_dir}}/native/win/tool.exe" --windows {{args}}')
  expect(() => parseToolManifest({ ...manifest, command: { $platform: { darwin: 'tool {{args}}', win32: 'tool' } } })).toThrow('command.$platform.win32')
})
