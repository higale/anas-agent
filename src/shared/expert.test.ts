import { directoryReference, fixtureKey } from '../test/resourceFixtures'
import { describe, expect, it } from 'vitest'
import { emptyExpertCapabilities, expertSelection, expertSelected, expertLoadMode, validateExpert, serializeExpert, unionCapabilities, effectiveExpertConfiguration } from './expert'
import { serializeResourceSources } from './resourceTree'
import { sourceFromDirectory } from './resourceIdentity'
import { parseRunConfiguration, serializeRunConfiguration } from './agentCapabilities'

describe('expert configuration', () => {
  it('validates project loading modes and defaults missing modes to per-turn release', () => {
    const key = fixtureKey('lifecycle'), selection = { mode: 'custom' as const, ids: [key], lifecycles: { [key]: 'retain' as const } }
    expect(expertSelection(selection)).toEqual(selection)
    expect(expertLoadMode(selection, key)).toBe('retain')
    expect(expertLoadMode({ ...selection, mode: 'off' }, key)).toBe('off')
    expect(expertLoadMode({ mode: 'all', ids: [] }, key)).toBe('release')
    expect(expertLoadMode({ ...selection, mode: 'all' }, key, 'always')).toBe('always')
    expect(expertLoadMode({ ...selection, mode: 'all' }, key, 'release')).toBe('release')
    expect(expertLoadMode(selection, key, 'release')).toBe('retain')
    expect(expertLoadMode(undefined, key, 'always')).toBe('always')
    for (const lifecycles of [null, [], { [key]: 'off' }, { [key]: 'bad' }, { invalid: 'always' }]) expect(() => expertSelection({ ...selection, lifecycles })).toThrow()
    const base = { capabilities: emptyExpertCapabilities(), customTools: [], codingMode: false }
    const config = { ...base, expert: [{ key, id: 'lifecycle', name: 'Lifecycle', description: 'Lifecycle', loadMode: 'retain' as const, configuration: base }] }
    const stored = serializeRunConfiguration(config)
    expect(stored.expert![0].load_mode).toBe('retain')
    expect(stored.expert![0]).not.toHaveProperty('loadMode')
    expect(parseRunConfiguration(stored)).toEqual(config)
  })
  it('round trips instruction text in expert definitions and frozen snapshots and rejects malformed text', () => {
    const base = { capabilities: emptyExpertCapabilities(), customTools: [], codingMode: false }
    const item = { id: 'review', key: fixtureKey('review'), name: '审核', description: 'Review changes', configuration: base }
    const additionalPrompt = '# Rules\n\n  Keep Markdown formatting.\n'
    const config = { ...base, expert: [{ ...item, additionalPrompt }] }
    const stored = serializeRunConfiguration(config)
    expect(stored.expert![0].additional_prompt).toBe(additionalPrompt)
    expect(stored.expert![0]).not.toHaveProperty('additionalPrompt')
    expect(parseRunConfiguration(stored)).toEqual(config)
    const definition = { id: item.id, key: item.key, name: item.name, description: item.description, capabilities: base.capabilities, additionalPrompt, enabled: true, defaultLoadMode: 'release' as const }
    const manifest = serializeExpert([definition])[0]
    expect(manifest).not.toHaveProperty('additionalPrompt')
    expect(manifest.additional_prompt).toBe(additionalPrompt)
    expect(validateExpert([manifest], true)).toEqual([definition])
    for (const empty of [undefined, '', ' \n\t']) {
      expect(parseRunConfiguration({ ...stored, expert: [{ ...stored.expert![0], additional_prompt: empty }] }).expert![0]).toEqual(item)
    }
    for (const invalid of [null, 42, {}, 'bad\0text', 'x'.repeat(1024 * 1024 + 1)]) {
      expect(() => parseRunConfiguration({ ...stored, expert: [{ ...stored.expert![0], additional_prompt: invalid }] })).toThrow()
      expect(() => serializeRunConfiguration({ ...base, expert: [{ ...item, additionalPrompt: invalid }] } as never)).toThrow()
      expect(() => validateExpert([{ ...definition, additionalPrompt: invalid }])).toThrow()
      expect(() => validateExpert([{ ...manifest, additional_prompt: invalid }], true)).toThrow()
    }
  })
  it('defaults to an empty catalog and all project entries without replacing an explicit empty selection', () => {
    expect(validateExpert(undefined)).toEqual([])
    expect(expertSelected(undefined, 'research')).toBe(true)
    expect(expertSelected({ mode: 'custom', ids: [] }, 'research')).toBe(false)
    expect(expertSelection({ mode: 'off', ids: ['research'] })).toEqual({ mode: 'off', ids: ['research'] })
  })
  it('round trips user definitions and frozen snapshots without enabling an empty package', () => {
    const capabilities = emptyExpertCapabilities()
    const item = { id: 'research', key: fixtureKey('research'), name: 'research', description: 'Read sources', enabled: false, capabilities }
    expect(validateExpert(serializeExpert([item]), true)).toEqual([item])
    const base = { capabilities, customTools: [], codingMode: false }
    const configuration = { ...base, expert: [{ id: item.id, key: fixtureKey(item.id), name: item.name, description: item.description, configuration: base }] }
    expect(parseRunConfiguration(serializeRunConfiguration(configuration))).toEqual(configuration)
    expect(capabilities.tools).toEqual([])
    expect(capabilities.toolMode).toBe('selected')
    expect(() => validateExpert([item, item])).toThrow()
    expect(() => validateExpert([{ ...item, description: '' }])).toThrow()
  })
  it('stores a single external directory without persisting resolved host directories', () => {
    const entry = { id: 'reader', name: 'reader', description: 'Read sources', enabled: true, defaultLoadMode: 'release' as const, capabilities: emptyExpertCapabilities() }
    const externalReferences = [
      { name: 'Guides', kind: 'skill' as const, path: '~/.bailian/skills' },
      { name: 'Tools', kind: 'tool' as const, path: '~/tools' }
    ]
    const stored = serializeExpert([{ ...entry, externalReferences, skillDirectories: [directoryReference('/local/skills')] }])[0]
    expect(stored.external_references).toEqual(externalReferences)
    expect(stored).not.toHaveProperty('skill_directories')
    expect(validateExpert([stored], true)).toEqual([{ ...entry, externalReferences }])
    expect(validateExpert([{ ...stored, skill_directories: 'obsolete', tool_directories: [] }], true)).toEqual([{ ...entry, externalReferences }])
    expect(validateExpert([{ ...entry, externalReferences: [{ name: 'Missing', kind: 'skill' }] }])[0].externalReferences).toEqual([{ name: 'Missing', kind: 'skill', path: '' }])
    for (const path of [null, [], false, {}, 'C:relative', '~someone/skills', 'relative/path', 'bad\0path']) {
      expect(() => validateExpert([{ ...entry, externalReferences: [{ name: 'Invalid', kind: 'skill', path }] }])).toThrow()
    }
    for (const path of ['~\\.bailian\\skills', '~/.bailian/skills', '~\\.bailian/skills', '~/.bailian\\skills',
      'C:\\skills', 'C:/skills', '\\\\server\\share\\skills', '//server/share/skills', '/Users/shared/skills', '~/folder\\name/skills', '/Users/shared/folder\\name/skills', '~', '']) {
      const configured = { ...entry, externalReferences: [{ name: 'Guides', kind: 'skill', path }] }
      expect(validateExpert(serializeExpert([configured]), true)[0].externalReferences?.[0].path).toBe(path)
    }
  })
  it('keeps readable names separate from references and frozen across serialization', () => {
    const item = { id: 'internal-reader', key: fixtureKey('internal-reader'), name: 'research', description: 'Read sources', enabled: true, defaultLoadMode: 'release' as const, capabilities: emptyExpertCapabilities() }
    const [stored] = serializeExpert([item])
    expect(stored).toMatchObject({ id: item.id, key: fixtureKey(item.id), name: 'research' })
    expect(validateExpert([stored], true)).toEqual([item])
    const base = { capabilities: item.capabilities, customTools: [], codingMode: false }
    const extra = { ...base, capabilities: { ...item.capabilities, tools: ['read_file'] } }
    const configuration = { ...base, expert: [{ id: item.id, key: fixtureKey(item.id), name: item.name, description: item.description, configuration: extra }] }
    const frozen = serializeRunConfiguration(configuration)
    item.name = 'changed'
    expect(parseRunConfiguration(frozen)).toEqual(configuration)
    expect(effectiveExpertConfiguration(parseRunConfiguration(frozen), [item.id]).capabilities.tools).toEqual(['read_file'])
    expect(() => effectiveExpertConfiguration(configuration, ['research'])).toThrow()
  })
  it('round trips frozen expert skill sources with optional defaults and rejects malformed scopes', () => {
    const base = { capabilities: emptyExpertCapabilities(), customTools: [], codingMode: false }
    expect(parseRunConfiguration(serializeRunConfiguration(base))).toEqual(base)
    const configuration = { ...base, expertSkillSources: [{ id: fixtureKey('reader'), directories: [{ ...directoryReference('/frozen/skills'), entries: [] }] }] }
    const stored = serializeRunConfiguration(configuration)
    expect(stored.expert_skill_sources).toEqual(configuration.expertSkillSources.map(source => ({ key: source.id, sources: serializeResourceSources(source.directories.map(sourceFromDirectory)) })))
    expect(stored).not.toHaveProperty('expertSkillSources')
    expect(parseRunConfiguration(stored)).toEqual(configuration)
    expect(parseRunConfiguration(serializeRunConfiguration({ ...base, expertSkillSources: [] }))).toMatchObject({ expertSkillSources: [] })
    for (const expertSkillSources of [null, {}, [{ id: '', directories: [] }], [{ id: fixtureKey('reader'), directories: 'skills' }],
      [{ id: fixtureKey('reader'), directories: [42] }], [{ id: fixtureKey('reader'), directories: [] }, { id: fixtureKey('reader'), directories: [] }]]) {
      expect(() => serializeRunConfiguration({ ...base, expertSkillSources } as never)).toThrow()
      expect(() => parseRunConfiguration({ ...serializeRunConfiguration(base), expert_skill_sources: expertSkillSources })).toThrow()
    }
  })
  it('activates only loaded skill sources in frozen catalog order and leaves source configurations unchanged', () => {
    const configuration = { capabilities: emptyExpertCapabilities(), customTools: [], codingMode: false }
    const base = { ...configuration, expert: [
      { id: 'reader', key: fixtureKey('reader'), name: 'reader', description: 'Read files', configuration: { ...configuration,
        expertSkillSources: [{ id: fixtureKey('shared'), directories: [directoryReference('/first/skills'), directoryReference('/shared/skills')] }] } },
      { id: 'planner', key: fixtureKey('planner'), name: 'planner', description: 'Plan work', configuration: { ...configuration,
        expertSkillSources: [{ id: fixtureKey('shared'), directories: [directoryReference('/shared/skills'), directoryReference('/second/skills')] }, { id: fixtureKey('planner'), directories: [directoryReference('/planner/skills')] }] } }
    ] }
    const original = structuredClone(base)
    expect(effectiveExpertConfiguration(base, [])).not.toHaveProperty('expertSkillSources')
    const loaded = effectiveExpertConfiguration(base, ['planner', 'reader', 'planner'])
    expect(loaded.expertSkillSources).toEqual([
      { id: fixtureKey('shared'), directories: [directoryReference('/first/skills'), directoryReference('/shared/skills'), directoryReference('/second/skills')] }, { id: fixtureKey('planner'), directories: [directoryReference('/planner/skills')] }
    ])
    expect(effectiveExpertConfiguration(base, ['reader', 'planner'])).toEqual(loaded)
    expect(base).toEqual(original)
  })
  it('uses public IDs for references and allows duplicate display names', () => {
    const item = { id: 'research', key: fixtureKey('research'), name: '资料研究', description: 'Read sources', enabled: true, defaultLoadMode: 'release' as const, capabilities: emptyExpertCapabilities() }
    expect(validateExpert([item, { ...item, id: 'another' }])).toHaveLength(2)
    expect(() => validateExpert([item, { ...item, id: 'RESEARCH' }])).toThrow(/unique/)
    for (const name of ['', 'a'.repeat(101), null, 42]) expect(() => validateExpert([{ ...item, name }])).toThrow()
    for (const id of ['space id', '../research', 'con', 'a'.repeat(65)]) expect(() => validateExpert([{ ...item, id }])).toThrow()
    const base = { capabilities: item.capabilities, customTools: [], codingMode: false }
    expect(serializeRunConfiguration({ ...base, expert: [{ ...item, configuration: base }, { ...item, id: 'another', key: fixtureKey('another'), configuration: base }] }).expert).toHaveLength(2)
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
      { id: 'web', key: fixtureKey('web'), name: 'web', description: 'Read web', configuration: { capabilities: extra, customTools: [], codingMode: false } }] }
    expect(effectiveExpertConfiguration(configuration, ['web', 'web']).capabilities.tools).toEqual(merged.tools)
    expect(effectiveExpertConfiguration(configuration, []).capabilities).toEqual(base)
    expect(() => effectiveExpertConfiguration(configuration, ['unknown'])).toThrow()
  })
  it('keeps baseline tool identity and resolves duplicate additions independently of parallel completion order', () => {
    const tool = (id: string, name: string) => ({ id, name, description: 'Tool', inputSchema: { type: 'object' }, command: 'node tool.js', timeoutSeconds: 15, interactive: false })
    const configuration = (customTools: ReturnType<typeof tool>[]) => ({ capabilities: { ...emptyExpertCapabilities(), customTools: { entries: customTools.map(item => item.id), project: false } }, customTools, codingMode: false })
    const baseline = tool('user:existing', 'existing'), first = tool('expert:first:tool:package:extra', 'extra')
    const base = { ...configuration([baseline]), expert: [
      { id: 'first', key: fixtureKey('first'), name: 'first', description: 'First', configuration: configuration([first, tool('expert:first:tool:package:existing', 'existing')]) },
      { id: 'second', key: fixtureKey('second'), name: 'second', description: 'Second', configuration: configuration([tool('expert:second:tool:package:extra', 'extra')]) }
    ] }
    const forward = effectiveExpertConfiguration(base, ['first', 'second'])
    expect(forward.customTools).toEqual([baseline, first])
    expect(forward.capabilities.customTools.entries).toEqual([baseline.id, first.id])
    expect(effectiveExpertConfiguration(base, ['second', 'first'])).toEqual(forward)
    expect(base.customTools).toEqual([baseline])
  })
})
