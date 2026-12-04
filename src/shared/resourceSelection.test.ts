import { describe, expect, it } from 'vitest'
import { defaultCapabilities, parseCapabilities, resolveSkillSelection, serializeCapabilities } from './agentCapabilities'
import { customToolDefaults } from './customTools'
import { resolveToolSelection, type ToolPackage } from './toolPackages'
import type { SkillSummary } from './types'
import { removeResourceSources, setResourceSourceMode } from './resourceSelection'

function skill(rootId: string, name: string, owned = false): SkillSummary {
  return { id: `${rootId}:${name}`, rootId, name, description: name, rootName: rootId, dirPath: `/${rootId}/${name}`, relativePath: name,
    source: owned ? 'subagent' : 'user', packageOwned: owned, linked: false, modelAvailable: true, userAvailable: !owned }
}
function tool(rootId: string, name: string, owned = false): ToolPackage {
  const id = `${rootId}:${name}`
  return { id, rootId, name, rootName: rootId, description: name, directory: `/${rootId}/${name}`, source: owned ? 'subagent' : 'user', packageOwned: owned,
    definition: { ...customToolDefaults, id, name, description: name, inputSchema: { type: 'object' } } }
}

describe('persistent source selection', () => {
  it('includes future entries only in selected sources and freezes the resolved list', () => {
    const sources = { mode: 'custom' as const, project: false, entries: [], sourceModes: { first: 'all' as const } }
    const a = skill('first', 'one'), b = skill('first', 'two'), c = skill('second', 'three')
    const frozen = resolveSkillSelection(sources, [a])
    expect(resolveSkillSelection(sources, [a, b, c]).entries.filter(entry => entry.model).map(entry => entry.id)).toEqual([a.id, b.id])
    expect(resolveSkillSelection(frozen, [a, b, c]).entries.filter(entry => entry.model).map(entry => entry.id)).toEqual([a.id])
    const tools = [tool('first', 'one'), tool('first', 'two'), tool('second', 'three')]
    const frozenTools = resolveToolSelection(sources, tools.slice(0, 1))
    expect(resolveToolSelection(sources, tools).entries).toEqual(tools.slice(0, 2).map(item => item.id))
    expect(resolveToolSelection(frozenTools, tools).entries).toEqual([tools[0].id])
    expect(frozen).not.toHaveProperty('sourceModes')
    expect(frozenTools).not.toHaveProperty('sourceModes')
    expect(resolveSkillSelection({ ...sources, mode: 'off' }, [a]).entries[0].model).toBe(false)
    expect(resolveToolSelection({ ...sources, mode: 'off' }, tools).entries).toEqual([])
  })

  it.each(['subagent', 'expert'] as const)('defaults %s package resources on independently of external groups and honors explicit package choices', source => {
    const own = { ...skill(`${source}:owner:skill:local`, 'guide', true), source }, external = skill('outside', 'external')
    const ownTool = { ...tool(`${source}:owner:tool:local`, 'query', true), source }
    const selectedSkills = (selection: Parameters<typeof resolveSkillSelection>[0], skills: SkillSummary[]) => resolveSkillSelection(selection, skills, true, source === 'subagent', undefined, source === 'expert')
    const selectedTools = (selection: Parameters<typeof resolveToolSelection>[0], tools: ToolPackage[]) => resolveToolSelection(selection, tools, source === 'subagent', true, source === 'expert')
    const off = { mode: 'off' as const, project: false, entries: [] }
    expect(selectedSkills(off, [own, external]).entries.filter(entry => entry.model).map(entry => entry.id)).toEqual([own.id])
    expect(selectedTools(off, [ownTool]).entries).toEqual([ownTool.id])
    const cleared = setResourceSourceMode(off, [own.rootId], 'custom')
    expect(selectedSkills(cleared, [own]).entries[0].model).toBe(false)
    expect(selectedSkills({ ...cleared, entries: [{ id: own.id, shortcut: false, model: true }] }, [own]).entries[0].model).toBe(true)
    const clearedTool = setResourceSourceMode(off, [ownTool.rootId], 'custom')
    expect(selectedTools(clearedTool, [ownTool]).entries).toEqual([])
    expect(selectedTools({ ...clearedTool, entries: [ownTool.id] }, [ownTool]).entries).toEqual([ownTool.id])
    expect(selectedSkills(setResourceSourceMode({ ...cleared, entries: [{ id: own.id, shortcut: false, model: true }] }, [own.rootId], 'off'), [own]).entries[0].model).toBe(false)
    expect(selectedTools(setResourceSourceMode({ ...clearedTool, entries: [ownTool.id] }, [ownTool.rootId], 'off'), [ownTool]).entries).toEqual([])
  })

  it('preserves custom choices across directory modes, round trips stored modes and removes only deleted sources', () => {
    const selection = { mode: 'custom' as const, project: false, entries: ['first:one', 'second:two'] }
    const selected = setResourceSourceMode(selection, ['first'], 'all')
    expect(selected.entries).toEqual(selection.entries)
    const off = setResourceSourceMode(selected, ['first'], 'off')
    const catalog = [tool('first', 'one'), tool('first', 'new'), tool('second', 'two')]
    expect(resolveToolSelection(selected, catalog).entries).toEqual(catalog.map(item => item.id))
    expect(resolveToolSelection(off, catalog).entries).toEqual(['second:two'])
    const custom = setResourceSourceMode(off, ['first'], 'custom')
    expect(resolveToolSelection(custom, catalog).entries).toEqual(selection.entries)
    const value = { ...defaultCapabilities, customTools: selected,
      skills: { ...defaultCapabilities.skills, sourceModes: { first: 'off' as const, second: 'all' as const } } }
    const stored = serializeCapabilities(value)
    expect(stored.skills.source_modes).toEqual({ first: 'off', second: 'all' })
    expect(stored.skills).not.toHaveProperty('sourceModes')
    expect(parseCapabilities(stored)).toEqual(value)
    expect(parseCapabilities(serializeCapabilities(defaultCapabilities)).skills).not.toHaveProperty('sourceModes')
    expect(removeResourceSources(value.skills, ['first']).sourceModes).toEqual({ second: 'all' })
    expect(removeResourceSources(custom, ['first']).entries).toEqual(['second:two'])
  })

  it.each([null, [], true, { first: 1 }, { first: true }, { first: 'unknown' }])('rejects an invalid source policy: %j', source_modes => {
    const stored = serializeCapabilities(defaultCapabilities)
    expect(() => parseCapabilities({ ...stored, skills: { ...stored.skills, source_modes } })).toThrow('Invalid resource source selection')
    expect(() => parseCapabilities({ ...stored, custom_tools: { ...stored.custom_tools, source_modes } })).toThrow('Invalid resource source selection')
  })
})
