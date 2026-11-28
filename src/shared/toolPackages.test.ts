import { describe, expect, it } from 'vitest'
import { resolveToolSelection, withToolShadows, type ToolPackage } from './toolPackages'
import { customToolDefaults } from './customTools'

function tool(id: string, source: ToolPackage['source']): ToolPackage {
  const name = 'shared_tool'
  return { id, name, description: 'Shared', rootId: id, rootName: id, source, directory: '/tools/' + id,
    definition: { ...customToolDefaults, id, name, description: 'Shared', inputSchema: { type: 'object' } } }
}

describe('expert tool selections', () => {
  it('keeps the first eligible baseline or expert definition and preserves explicit choices', () => {
    const baseline = tool('user:read', 'user'), first = tool('expert:first:tool:aaaaaaaaaaaaaaaa:read', 'expert')
    const second = tool('expert:second:tool:bbbbbbbbbbbbbbbb:read', 'expert'), tools = [baseline, first, second]
    expect(resolveToolSelection({ mode: 'all', project: false, entries: [] }, tools).entries).toEqual([baseline.id])
    const selection = { mode: 'custom' as const, project: false, entries: [first.id, second.id] }
    expect(resolveToolSelection(selection, tools).entries).toEqual([first.id])
    expect(resolveToolSelection(selection, tools, true).entries).toEqual([first.id])
    expect(resolveToolSelection({ ...selection, mode: 'off' }, tools).entries).toEqual([])
    expect(withToolShadows(tools, tools.map(item => item.id)).map(item => item.shadowedBy)).toEqual([undefined, baseline.rootName, baseline.rootName])
  })
})
