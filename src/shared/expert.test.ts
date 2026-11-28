import { describe, expect, it } from 'vitest'
import { emptyExpertCapabilities, expertLoadId, expertSelection, expertSelected, validateExpert, serializeExpert, unionCapabilities, effectiveExpertConfiguration } from './expert'
import { parseRunConfiguration, serializeRunConfiguration } from './agentCapabilities'

describe('expert configuration', () => {
  it('defaults to an empty catalog and all project entries without replacing an explicit empty selection', () => {
    expect(validateExpert(undefined)).toEqual([])
    expect(expertSelected(undefined, 'research')).toBe(true)
    expect(expertSelected({ mode: 'custom', ids: [] }, 'research')).toBe(false)
    expect(expertSelection({ mode: 'off', ids: ['research'] })).toEqual({ mode: 'off', ids: ['research'] })
  })
  it('round trips user definitions and frozen snapshots without enabling an empty package', () => {
    const capabilities = emptyExpertCapabilities()
    const item = { id: 'research', name: 'Research', description: 'Read sources', enabled: false, capabilities }
    expect(validateExpert(serializeExpert([item]), true)).toEqual([item])
    const base = { capabilities, customTools: [], codingMode: false }
    const configuration = { ...base, expert: [{ id: item.id, name: item.name, description: item.description, configuration: base }] }
    expect(parseRunConfiguration(serializeRunConfiguration(configuration))).toEqual(configuration)
    expect(capabilities.tools).toEqual([])
    expect(capabilities.toolMode).toBe('selected')
    expect(() => validateExpert([item, item])).toThrow()
    expect(() => validateExpert([{ ...item, description: '' }])).toThrow()
  })
  it.each([['skillDirectories', 'skill_directories'], ['toolDirectories', 'tool_directories']] as const)(
    'round trips optional %s references without changing missing or explicitly empty lists', (field, storedField) => {
    const entry = { id: 'reader', name: 'Reader', description: 'Read sources', enabled: false, capabilities: emptyExpertCapabilities() }
    expect(validateExpert([entry])[0][field] ?? []).toEqual([])
    expect(serializeExpert([entry])[0]).not.toHaveProperty(storedField)
    for (const directories of [[], ['/shared/resources', '/team/resources']]) {
      const item = { ...entry, [field]: directories }
      const [stored] = serializeExpert([item])
      expect(stored).toMatchObject({ [storedField]: directories })
      expect(stored).not.toHaveProperty(field)
      expect(validateExpert([stored], true)).toEqual([item])
    }
    for (const directories of [null, 'resources', [''], [42]]) {
      expect(() => validateExpert([{ ...entry, [field]: directories }])).toThrow()
      expect(() => validateExpert([{ ...serializeExpert([entry])[0], [storedField]: directories }], true)).toThrow()
    }
  })
  it('preserves independent skill and tool references when serializing the same expert', () => {
    const entry = { id: 'reader', name: 'Reader', description: 'Read sources', enabled: true, capabilities: emptyExpertCapabilities(),
      skillDirectories: ['/team/skills'], toolDirectories: ['/team/tools'] }
    expect(validateExpert(serializeExpert([entry]), true)).toEqual([entry])
    expect(validateExpert(serializeExpert([{ ...entry, toolDirectories: [] }]), true)[0]).toMatchObject({ skillDirectories: entry.skillDirectories, toolDirectories: [] })
  })
  it('keeps readable loading IDs separate from references and frozen across serialization', () => {
    const item = { id: 'internal-reader', loadId: 'research', name: 'Research', description: 'Read sources', enabled: true, capabilities: emptyExpertCapabilities() }
    const [stored] = serializeExpert([item])
    expect(stored).toMatchObject({ id: item.id, load_id: 'research' })
    expect(stored).not.toHaveProperty('loadId')
    expect(validateExpert([stored], true)).toEqual([item])
    expect(expertLoadId(item)).toBe('research')
    const { loadId: _loadId, ...withoutLoadId } = item
    expect(expertLoadId(validateExpert([withoutLoadId])[0])).toBe(item.id)
    expect(serializeExpert([withoutLoadId])[0]).not.toHaveProperty('load_id')
    const base = { capabilities: item.capabilities, customTools: [], codingMode: false }
    const extra = { ...base, capabilities: { ...item.capabilities, tools: ['read_file'] } }
    const configuration = { ...base, expert: [{ id: item.id, loadId: item.loadId, name: item.name, description: item.description, configuration: extra }] }
    const frozen = serializeRunConfiguration(configuration)
    expect(frozen.expert?.[0]).toMatchObject({ id: item.id, load_id: 'research' })
    expect(frozen.expert?.[0]).not.toHaveProperty('loadId')
    item.loadId = 'changed'
    expect(parseRunConfiguration(frozen)).toEqual(configuration)
    expect(effectiveExpertConfiguration(parseRunConfiguration(frozen), [item.id]).capabilities.tools).toEqual(['read_file'])
    expect(() => effectiveExpertConfiguration(configuration, ['research'])).toThrow()
  })
  it('round trips frozen expert skill sources with optional defaults and rejects malformed scopes', () => {
    const base = { capabilities: emptyExpertCapabilities(), customTools: [], codingMode: false }
    expect(parseRunConfiguration(serializeRunConfiguration(base))).toEqual(base)
    const configuration = { ...base, expertSkillSources: [{ id: 'reader', directories: ['/frozen/skills'] }] }
    const stored = serializeRunConfiguration(configuration)
    expect(stored.expert_skill_sources).toEqual(configuration.expertSkillSources)
    expect(stored).not.toHaveProperty('expertSkillSources')
    expect(parseRunConfiguration(stored)).toEqual(configuration)
    expect(parseRunConfiguration(serializeRunConfiguration({ ...base, expertSkillSources: [] }))).toMatchObject({ expertSkillSources: [] })
    for (const expertSkillSources of [null, {}, [{ id: '', directories: [] }], [{ id: 'reader', directories: 'skills' }],
      [{ id: 'reader', directories: [''] }], [{ id: 'reader', directories: [42] }], [{ id: 'reader', directories: [] }, { id: 'reader', directories: [] }]]) {
      expect(() => serializeRunConfiguration({ ...base, expertSkillSources } as never)).toThrow(/expert skill sources/)
      expect(() => parseRunConfiguration({ ...serializeRunConfiguration(base), expert_skill_sources: expertSkillSources })).toThrow(/expert skill sources/)
    }
  })
  it('activates only loaded skill sources in frozen catalog order and leaves source configurations unchanged', () => {
    const configuration = { capabilities: emptyExpertCapabilities(), customTools: [], codingMode: false }
    const base = { ...configuration, expert: [
      { id: 'reader', name: 'Reader', description: 'Read files', configuration: { ...configuration,
        expertSkillSources: [{ id: 'shared', directories: ['/first/skills', '/shared/skills'] }] } },
      { id: 'planner', name: 'Planner', description: 'Plan work', configuration: { ...configuration,
        expertSkillSources: [{ id: 'shared', directories: ['/shared/skills', '/second/skills'] }, { id: 'planner', directories: ['/planner/skills'] }] } }
    ] }
    const original = structuredClone(base)
    expect(effectiveExpertConfiguration(base, [])).not.toHaveProperty('expertSkillSources')
    const loaded = effectiveExpertConfiguration(base, ['planner', 'reader', 'planner'])
    expect(loaded.expertSkillSources).toEqual([
      { id: 'shared', directories: ['/first/skills', '/shared/skills', '/second/skills'] }, { id: 'planner', directories: ['/planner/skills'] }
    ])
    expect(effectiveExpertConfiguration(base, ['reader', 'planner'])).toEqual(loaded)
    expect(base).toEqual(original)
  })
  it('rejects invalid or duplicate loading IDs, including collisions with default IDs', () => {
    const item = { id: 'internal-reader', loadId: 'research', name: 'Research', description: 'Read sources', enabled: true, capabilities: emptyExpertCapabilities() }
    for (const loadId of ['', ' space', 'space name', '_leading', '-leading', '中文', 'a'.repeat(65), null, 42]) {
      expect(() => validateExpert([{ ...item, loadId }])).toThrow()
    }
    for (const loadId of ['0', 'research-v2_A', 'a'.repeat(64)]) {
      expect(expertLoadId(validateExpert([{ ...item, loadId }])[0])).toBe(loadId)
    }
    const second = { ...item, id: 'research', name: 'Other', loadId: undefined }
    expect(() => validateExpert([item, second])).toThrow(/loading IDs/)
    const base = { capabilities: item.capabilities, customTools: [], codingMode: false }
    const configuration = { ...base, expert: [item, second].map(({ capabilities: _capabilities, enabled: _enabled, ...entry }) => ({ ...entry, configuration: base })) }
    expect(() => serializeRunConfiguration(configuration)).toThrow(/expert catalog/)
    expect(() => serializeRunConfiguration({ ...base, expert: [{ ...configuration.expert[0], loadId: 'invalid id' }] })).toThrow(/expert catalog/)
  })
  it('unions overlapping tools and MCP selections while preserving the baseline', () => {
    const base = emptyExpertCapabilities(), extra = emptyExpertCapabilities()
    base.tools = ['read_file']; extra.tools = ['read_file', 'http_request']
    base.mcp = { defaultMode: 'selected', servers: [{ id: 'docs', mode: 'all', tools: [] }] }
    extra.mcp = { defaultMode: 'selected', servers: [{ id: 'docs', mode: 'off', tools: [] }, { id: 'git', mode: 'all', tools: [] }] }
    const merged = unionCapabilities(base, extra)
    expect(new Set(merged.tools)).toEqual(new Set(['http_request', 'read_file']))
    expect(merged.mcp.servers).toMatchObject([{ id: 'docs', mode: 'all' }, { id: 'git', mode: 'all' }])
    expect(base.tools).toEqual(['read_file'])
    const configuration = { capabilities: base, customTools: [], codingMode: false, expert: [
      { id: 'web', name: 'Web', description: 'Read web', configuration: { capabilities: extra, customTools: [], codingMode: false } }] }
    expect(effectiveExpertConfiguration(configuration, ['web', 'web']).capabilities.tools).toEqual(merged.tools)
    expect(effectiveExpertConfiguration(configuration, []).capabilities).toEqual(base)
    expect(() => effectiveExpertConfiguration(configuration, ['unknown'])).toThrow()
  })
  it('keeps baseline tool identity and resolves duplicate additions independently of parallel completion order', () => {
    const tool = (id: string, name: string) => ({ id, name, description: 'Tool', inputSchema: { type: 'object' }, command: 'node tool.js', timeoutSeconds: 15, interactive: false })
    const configuration = (customTools: ReturnType<typeof tool>[]) => ({ capabilities: { ...emptyExpertCapabilities(), customTools: { entries: customTools.map(item => item.id), project: false } }, customTools, codingMode: false })
    const baseline = tool('baseline', 'existing'), first = tool('first', 'extra')
    const base = { ...configuration([baseline]), expert: [
      { id: 'first', name: 'First', description: 'First', configuration: configuration([first, tool('override', 'existing')]) },
      { id: 'second', name: 'Second', description: 'Second', configuration: configuration([tool('second', 'extra')]) }
    ] }
    const forward = effectiveExpertConfiguration(base, ['first', 'second'])
    expect(forward.customTools).toEqual([baseline, first])
    expect(forward.capabilities.customTools.entries).toEqual(['baseline', 'first'])
    expect(effectiveExpertConfiguration(base, ['second', 'first'])).toEqual(forward)
    expect(base.customTools).toEqual([baseline])
  })
})
