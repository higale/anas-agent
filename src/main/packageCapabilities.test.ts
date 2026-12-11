import { expect, it } from 'vitest'
import { parseCapabilities, serializeCapabilities } from '@shared/agentCapabilities'
import { emptyExpertCapabilities } from '@shared/expert'
import { readPackageCapabilities } from './packageCapabilities'

it('uses the normal defaults for omitted optional selections without reporting errors', () => {
  const { plugin_tools: _tools, plugin_prompts: _prompts, plugins: _plugins, ...raw } = serializeCapabilities(emptyExpertCapabilities())
  const value = { ...raw, subagents: { mode: 'off' } }, issues: string[] = []
  expect(readPackageCapabilities(value, path => issues.push(path), true)).toEqual(parseCapabilities(value))
  expect(issues).toEqual([])
})

it('keeps valid references and independent capabilities while reporting each invalid selection', () => {
  const raw = serializeCapabilities({ ...emptyExpertCapabilities(), memory: true, planning: true,
    skills: { mode: 'custom', project: false, entries: [{ id: 'guide', model: true, shortcut: false },
      { id: 'system:config', model: true, shortcut: false }, { id: 'second', model: true, shortcut: false }] },
    customTools: { mode: 'custom', project: false, entries: ['probe', '../outside', 'another'] } })
  const original = JSON.stringify(raw), issues: string[] = []
  const result = readPackageCapabilities({ ...raw, environment: 'invalid' }, (path, error) => issues.push(`${path}: ${String(error)}`), true)
  expect(result.skills.entries.map(item => item.id)).toEqual(['guide', 'second'])
  expect(result.customTools.entries).toEqual(['probe', 'another'])
  expect(result.memory).toBe(true); expect(result.planning).toBe(true); expect(result.environment).toBe(false)
  expect(issues).toHaveLength(3)
  expect(issues.join('\n')).toContain('system:config')
  expect(JSON.stringify(raw)).toBe(original)
})

it('reports malformed entries without discarding a valid entry or restoring invalid flags to enabled defaults', () => {
  const raw = serializeCapabilities(emptyExpertCapabilities()), issues: string[] = []
  const result = readPackageCapabilities({ ...raw, skills: { ...raw.skills, entries: [null, { id: 'guide', model: true, shortcut: false },
    { id: 'guide', model: true, shortcut: false }, { id: 'bad-flag', model: 'yes', shortcut: false }] },
  custom_tools: { mode: 'invalid', project: false, entries: [] } }, (path, error) => issues.push(`${path}: ${String(error)}`), true)
  expect(result.skills.entries).toEqual([{ id: 'guide', model: true, shortcut: false }])
  expect(result.customTools.mode).toBe('off')
  expect(issues).toHaveLength(4)
})

it('isolates bad built-in, plugin and Agent selections within their own groups', () => {
  const raw = serializeCapabilities(emptyExpertCapabilities()), issues: string[] = []
  const result = readPackageCapabilities({ ...raw, tools: ['read_file', null, 'list_directory'],
    subagents: { mode: 'custom', ids: ['reader', null, 'writer'] }, plugin_group_mode: 'custom', plugin_mode: 'custom',
    plugins: [{ id: 'aaaaaaaaaaaa', mode: 'all' }, { id: 'invalid', mode: 'all' }, { id: 'bbbbbbbbbbbb', mode: 'off' }] },
  (path, error) => issues.push(`${path}: ${String(error)}`))
  expect(result.tools).toEqual(['read_file', 'list_directory'])
  expect(result.subagents.ids).toEqual(['reader', 'writer'])
  expect(result.plugins?.map(item => item.id)).toEqual(['aaaaaaaaaaaa', 'bbbbbbbbbbbb'])
  expect(issues).toHaveLength(3)
})
