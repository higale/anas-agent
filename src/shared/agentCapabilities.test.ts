import { fixtureKey } from '../test/resourceFixtures'
import { selectedTools, toolPackageFixture } from '../test/toolPackageFixture'
import { describe, expect, it } from 'vitest'
import { pluginSelectionMode, capabilityFeatures, defaultCapabilities, mcpToolAllowed, mcpServerSelection, removeEmptyMissingMcpSelections, normalizeCapabilityChoices, setMcpServerEnabled, setPluginEnabled, setSkillEnabled, parseCapabilities, parseRunConfiguration, projectSkillSnapshot, resolveSkillSelection, resolvePluginCapabilities, serializeCapabilities, serializeRunConfiguration, setToolSelection, toolAllowed, validateCapabilities, validateRunConfiguration, type AgentCapabilities } from './agentCapabilities'
import { parsePluginManifest, type PluginSummary } from './plugins'
import type { SkillSummary } from './types'
import { customToolDefaults } from './customTools'
import { resolveToolSelection } from './toolPackages'

const skill = (id: string, modelAvailable = false, userAvailable = false): SkillSummary => ({
  id, rootId: 'user', name: id, description: '', modelAvailable, userAvailable, dirPath: `/skills/${id}`, linked: false, relativePath: id, source: 'user', rootName: 'User',
})

describe('whole resource capability choices', () => {
  it.each(['shared-guides', 'a1b2c3d4e5f6', 'package'])('keeps expert skills from the %s source model-only through editable save/read', sourceId => {
    const rootId = `expert:Reader_one:skill:${sourceId}`
    const privateSkill = { ...skill(`${rootId}:guide`), rootId, name: 'guide', source: 'expert' as const }
    const ordinary = skill('user:ordinary', false, true)
    const catalog = [privateSkill, ordinary]
    expect(resolveSkillSelection(defaultCapabilities.skills, catalog).entries).toEqual([
      { id: privateSkill.id, model: true, shortcut: false }, { id: ordinary.id, model: false, shortcut: true }
    ])
    const chosen = { mode: 'custom' as const, project: false, entries: [{ id: privateSkill.id, model: true, shortcut: true }] }
    expect(setSkillEnabled(defaultCapabilities.skills, catalog, ordinary.id, false).entries[0]).toEqual({ id: privateSkill.id, model: true, shortcut: false })
    expect(setSkillEnabled({ ...chosen, mode: 'off' }, catalog, privateSkill.id, true).entries.find(entry => entry.id === privateSkill.id))
      .toEqual({ id: privateSkill.id, model: true, shortcut: false })
    const normalized = normalizeCapabilityChoices({ ...defaultCapabilities, skills: chosen })
    const expected = [{ id: privateSkill.id, model: true, shortcut: false }]
    expect(normalized.skills.entries).toEqual(expected)
    const restored = parseCapabilities(serializeCapabilities(normalized))
    expect(restored.skills.entries).toEqual(expected)
    expect(normalizeCapabilityChoices(restored)).toEqual(normalized)
    expect(resolveSkillSelection(chosen, catalog, false, true).entries[0]).toEqual({ id: privateSkill.id, model: true, shortcut: false })
    expect(resolveSkillSelection({ ...chosen, mode: 'off' }, catalog).entries.every(entry => !entry.model && !entry.shortcut)).toBe(true)
  })
  it.each(['all', 'off', 'custom'] as const)('retains custom policies beneath the %s outer mode across editable save/read', mode => {
    const original: AgentCapabilities = { ...structuredClone(defaultCapabilities), pluginGroupMode: mode, pluginMode: 'custom',
      plugins: [{ id: fixtureKey('selected'), mode: 'all' }, { id: fixtureKey('excluded'), mode: 'off' }],
      mcp: { mode, defaultMode: 'selected', servers: [{ id: 'selected', mode: 'all', tools: [] }, { id: 'excluded', mode: 'off', tools: [] }] } }
    const saved = normalizeCapabilityChoices(parseCapabilities(serializeCapabilities(normalizeCapabilityChoices(original))))
    expect(saved).toEqual(original)
    expect(pluginSelectionMode(saved, fixtureKey('selected'))).toBe(mode === 'off' ? 'off' : 'all')
    expect(mcpToolAllowed(saved, 'selected', 'future')).toBe(mode !== 'off')
    const restored = { ...saved, pluginGroupMode: 'custom' as const, mcp: { ...saved.mcp, mode: 'custom' as const } }
    expect(pluginSelectionMode(restored, fixtureKey('selected'))).toBe('all')
    expect(pluginSelectionMode(restored, fixtureKey('excluded'))).toBe('off')
    expect(mcpToolAllowed(restored, 'selected', 'future')).toBe(true)
    expect(mcpToolAllowed(restored, 'excluded', 'future')).toBe(false)
    expect(mcpToolAllowed(restored, 'new', 'future')).toBe(false)
  })
  it('coarsens previous partial definitions without changing frozen run selections', () => {
    const original: AgentCapabilities = { ...defaultCapabilities, pluginMode: 'custom', pluginTools: [`plugin:${fixtureKey('sample')}:tool:${fixtureKey('read')}`],
      mcp: { defaultMode: 'selected', servers: [{ id: 'alpha', mode: 'selected', tools: ['search'] }] },
      skills: { mode: 'custom', project: false, entries: [{ id: 'user:guide', model: false, shortcut: true }] } }
    const normalized = normalizeCapabilityChoices(parseCapabilities(serializeCapabilities(original)))
    expect(mcpToolAllowed(normalized, 'alpha', 'future')).toBe(true)
    expect(pluginSelectionMode(normalized, fixtureKey('sample'))).toBe('all')
    expect(normalized.skills.entries).toEqual([{ id: 'user:guide', model: true, shortcut: true }])
    expect(normalizeCapabilityChoices(normalized)).toEqual(normalized)
    const run = { codingMode: false, customTools: [], capabilities: original }
    expect(parseRunConfiguration(serializeRunConfiguration(run)).capabilities).toEqual(original)
  })
  it('keeps the other skill choices when disabling one default skill', () => {
    const skills = [skill('user:guide', true, true), skill('user:extra', false, true)]
    const selected = setSkillEnabled(defaultCapabilities.skills, skills, skills[0].id, false)
    expect(resolveSkillSelection(selected, skills).entries).toEqual([
      { id: skills[0].id, shortcut: false, model: false }, { id: skills[1].id, shortcut: true, model: false }
    ])
    expect(resolveSkillSelection(selected, skills.map(item => ({ ...item, modelAvailable: true }))).entries[1].model).toBe(true)
  })
  it('enables only the chosen skill, MCP or plugin after an old overall off setting', () => {
    const skills = [skill('user:guide', true, true), skill('user:extra', true, true)]
    const selection = setSkillEnabled({ mode: 'off', project: true, entries: [{ id: skills[1].id, model: true, shortcut: true }] }, skills, skills[0].id, true)
    expect(selection.project).toBe(false)
    expect(resolveSkillSelection(selection, skills).entries).toEqual([
      { id: skills[0].id, shortcut: true, model: true }, { id: skills[1].id, shortcut: false, model: false }
    ])
    const original: AgentCapabilities = { ...defaultCapabilities, pluginGroupMode: 'off', plugins: [{ id: 'other', mode: 'all' }],
      mcp: { mode: 'off', defaultMode: 'all', servers: [{ id: 'other', mode: 'all', tools: [] }] } }
    const selected = setPluginEnabled(setMcpServerEnabled(original, 'alpha', true), fixtureKey('sample'), true)
    expect(mcpToolAllowed(selected, 'alpha', 'read')).toBe(true)
    expect(mcpToolAllowed(selected, 'other', 'read')).toBe(false)
    expect(mcpToolAllowed(selected, 'new', 'read')).toBe(false)
    expect(pluginSelectionMode(selected, fixtureKey('sample'))).toBe('all')
    expect(pluginSelectionMode(selected, 'other')).toBe('off')
    expect(pluginSelectionMode(selected, 'new')).toBe('off')
  })
})

describe('compression configuration compatibility', () => {
  it('preserves expert resource diagnostics across a frozen task round trip', () => {
    const configuration = { customTools: [], codingMode: false, capabilities: structuredClone(defaultCapabilities) }
    const loadErrors = [{ path: 'EXPERT.json:skills[0]', message: 'Invalid relative resource location.' }]
    const value = { ...configuration, expert: [{ key: fixtureKey('partial-expert'), id: 'partial', name: 'Partial', description: 'Valid resources', loadErrors, configuration }] }
    const stored = serializeRunConfiguration(value)
    expect(stored.expert?.[0].load_errors).toEqual(loadErrors)
    expect(stored.expert?.[0]).not.toHaveProperty('loadErrors')
    expect(parseRunConfiguration(stored).expert?.[0].loadErrors).toEqual(loadErrors)
  })

  it('accepts absent fields and round trips a frozen custom template', () => {
    const config = { customTools: [], codingMode: false, capabilities: structuredClone(defaultCapabilities) }
    expect(parseRunConfiguration(serializeRunConfiguration(config))).not.toHaveProperty('compressionPrompt')
    const raw = serializeRunConfiguration({ ...config, compressionPrompt: 'Remember sources: {conversation}' })
    expect(raw.compression_prompt).toBe('Remember sources: {conversation}')
    expect(parseRunConfiguration(raw).compressionPrompt).toBe(raw.compression_prompt)
    expect(parseRunConfiguration({ ...raw, compression_prompt: '' })).not.toHaveProperty('compressionPrompt')
  })
})

describe('owning package resources', () => {
  const skills = ['guide', 'extra'].map(name => ({ ...skill(`subagent:owner:skill:${name}`, true, false), name, source: 'subagent' as const, rootId: 'subagent:owner:skill' }))
  const tools = ['query', 'extra'].map(name => ({ ...toolPackageFixture({ ...customToolDefaults, id: `subagent:owner:tool:${name}`, name,
    description: name, inputSchema: { type: 'object' } }), source: 'subagent' as const, rootId: 'subagent:owner:tool' }))

  it('always enables package resources and drops obsolete package choices when saving', () => {
    const original = parseCapabilities(serializeCapabilities(defaultCapabilities))
    expect(resolveSkillSelection(original.skills, skills, true, true).entries.every(entry => entry.model)).toBe(true)
    expect(resolveToolSelection(original.customTools, tools, true).entries).toEqual(tools.map(tool => tool.id))
    const value = { ...original, skills: { ...original.skills, package: { guide: false, extra: true } },
      customTools: { ...original.customTools, package: { query: false, extra: true } } }
    expect(parseCapabilities(serializeCapabilities(value))).toEqual(original)
    const frozen = parseRunConfiguration(serializeRunConfiguration({ capabilities: value, customTools: [], codingMode: false }))
    expect(frozen.capabilities).toEqual(original)
  })

  it.each(['all', 'custom', 'off'] as const)('keeps package resources enabled independently of the %s external group mode', mode => {
    const value = { ...defaultCapabilities, skills: { ...defaultCapabilities.skills, mode: mode === 'all' ? 'default' as const : mode, package: { guide: false } },
      customTools: { ...defaultCapabilities.customTools, mode, package: { query: false } } }
    const resolved = { ...value, skills: resolveSkillSelection(value.skills, skills, true, true), customTools: resolveToolSelection(value.customTools, tools, true) }
    expect(resolved.skills.mode).toBe('custom')
    expect(resolved.skills.entries.filter(entry => entry.model).map(entry => entry.id)).toEqual(skills.map(skill => skill.id))
    expect(resolved.customTools.entries).toEqual(tools.map(tool => tool.id))
    expect(resolved.skills).not.toHaveProperty('package')
    expect(resolved.customTools).not.toHaveProperty('package')
  })

  it.each([null, [], false, { guide: 0 }, { guide: 'false' }])('does not read removed package switches: %j', invalid => {
    expect(validateCapabilities({ ...defaultCapabilities, skills: { ...defaultCapabilities.skills, package: invalid } })).toEqual(defaultCapabilities)
    expect(validateCapabilities({ ...defaultCapabilities, customTools: { ...defaultCapabilities.customTools, package: invalid } })).toEqual(defaultCapabilities)
  })
})

describe('scoped Agent capabilities', () => {
  it('persists sleep through existing tool selections', () => {
    const capabilities = { ...structuredClone(defaultCapabilities), backgroundTools: false,
      skills: { mode: 'custom' as const, project: false as const, entries: [] }, customTools: selectedTools() }
    expect(toolAllowed(parseCapabilities(serializeCapabilities(capabilities)), 'sleep')).toBe(true)
    const disabled = setToolSelection(capabilities, ['sleep'], false)
    expect(toolAllowed(parseCapabilities(serializeCapabilities(disabled)), 'sleep')).toBe(false)
    const selected = { ...capabilities, toolMode: 'selected' as const, tools: ['sleep'] }
    expect(toolAllowed(parseCapabilities(serializeCapabilities(selected)), 'sleep')).toBe(true)
    expect(toolAllowed({ ...selected, tools: [] }, 'sleep')).toBe(false)
  })

  it('defaults optional prompt selections', () => {
    const raw = serializeCapabilities(defaultCapabilities)
    const { plugin_prompts: _prompts, ...withoutPrompts } = raw
    expect(parseCapabilities(withoutPrompts).pluginPrompts).toEqual([])
    const value = { ...structuredClone(defaultCapabilities), pluginPrompts: [`plugin:${fixtureKey('writer')}:prompt:${fixtureKey('tone')}`, `plugin:${fixtureKey('writer')}:prompt:${fixtureKey('review')}`],
      skills: { mode: 'custom' as const, project: false as const, entries: [] }, customTools: selectedTools() }
    expect(parseCapabilities(serializeCapabilities(value))).toEqual(value)
  })
  it.each(['default', 'custom', 'off'] as const)('round trips %s selections without losing custom choices', (mode) => {
    const value: AgentCapabilities = { ...structuredClone(defaultCapabilities),
      subagents: { mode, ids: ['reviewer'] },
      skills: { mode, project: true, entries: [{ id: 'user:review', model: true, shortcut: true }] } }
    const raw = serializeCapabilities(value)
    expect(parseCapabilities(raw)).toEqual(value)
    expect(raw.skills).not.toHaveProperty('enabled')
    expect(capabilityFeatures(value)).toMatchObject({ skills: mode !== 'off', subagents: mode !== 'off' })
    if (mode === 'off') expect(resolveSkillSelection(value.skills, [skill('user:review')]).entries)
      .toEqual([{ id: 'user:review', model: false, shortcut: false }])
    expect(() => parseCapabilities({ ...raw, subagents: true })).toThrow()
    expect(() => parseCapabilities({ ...raw, skills: { ...raw.skills, enabled: false } })).toThrow()
  })

  it('round trips the project subagent launch policy without a capability ceiling', () => {
    const value = { customTools: [], codingMode: false, capabilities: { ...structuredClone(defaultCapabilities), subagents: { mode: 'custom' as const, ids: ['general-purpose'] } }, subagentSelectionLimit: { mode: 'custom' as const, ids: ['general-purpose', 'reviewer'] } }
    const raw = serializeRunConfiguration(value)
    expect(raw.capabilities.subagents).toEqual(value.capabilities.subagents)
    expect(raw.subagent_selection_limit).toEqual(value.subagentSelectionLimit)
    expect(raw).not.toHaveProperty('subagentSelection')
    expect(parseRunConfiguration(raw)).toEqual(value)
    expect(() => parseRunConfiguration({ ...raw, capabilities: { ...raw.capabilities, subagents: { mode: 'unknown', ids: [] } } })).toThrow()
    expect(() => parseRunConfiguration({ ...raw, subagent_selection_limit: { mode: 'custom', ids: ['bad name'] } })).toThrow()
  })

  it('controls terminal input through the background group independently of Shell selection', () => {
    const enabled = { ...structuredClone(defaultCapabilities), customTools: selectedTools(), backgroundTools: true, toolMode: 'all' as const }
    expect(toolAllowed(enabled, 'write_call')).toBe(true)
    expect(toolAllowed({ ...enabled, backgroundTools: false }, 'write_call')).toBe(false)
    const withoutShell = setToolSelection(enabled, ['run_shell'], false)
    expect(toolAllowed(withoutShell, 'write_call')).toBe(true)
    expect(toolAllowed(setToolSelection(withoutShell, ['run_shell'], true), 'write_call')).toBe(true)
    const withoutInput = setToolSelection(enabled, ['write_call'], false)
    expect(toolAllowed(withoutInput, 'run_shell')).toBe(true)
    expect(toolAllowed(withoutInput, 'write_call')).toBe(true)
    for (const id of ['read_call', 'read_call_output', 'write_call', 'wait_call', 'cancel_call']) {
      expect(toolAllowed(setToolSelection(enabled, [id], false), id)).toBe(true)
      expect(toolAllowed({ ...enabled, backgroundTools: false }, id)).toBe(false)
    }
  })
  it('removes empty missing MCP selections without enabling configured servers', () => {
    const value: AgentCapabilities = { ...structuredClone(defaultCapabilities), customTools: selectedTools(), mcp: { defaultMode: 'all', servers: [
      { id: 'removed', mode: 'selected', tools: [] },
      { id: 'configured', mode: 'selected', tools: [] },
      { id: 'missing-all', mode: 'all', tools: [] },
      { id: 'missing-tools', mode: 'selected', tools: ['read'] }
    ] } }
    const ids = new Set(['configured'])
    const cleaned = removeEmptyMissingMcpSelections(value, ids)
    expect(cleaned.mcp.servers.map((server) => server.id)).toEqual(['configured', 'missing-all', 'missing-tools'])
    expect(mcpToolAllowed(cleaned, 'configured', 'read')).toBe(false)
    expect(mcpToolAllowed(cleaned, 'missing-all', 'future')).toBe(true)
    expect(mcpToolAllowed(cleaned, 'missing-tools', 'read')).toBe(true)
    expect(value.mcp.servers).toHaveLength(4)
    expect(removeEmptyMissingMcpSelections(cleaned, ids)).toBe(cleaned)
  })

  it('toggles complete servers independently and round trips the choice', () => {
    let value = setMcpServerEnabled(defaultCapabilities, 'alpha', false)
    expect(value.toolMode).toBe('all')
    expect(mcpToolAllowed(value, 'alpha', 'search')).toBe(false)
    expect(mcpToolAllowed(value, 'beta', 'future')).toBe(true)
    value = parseCapabilities(serializeCapabilities(setMcpServerEnabled(value, 'alpha', true)))
    expect(mcpToolAllowed(value, 'alpha', 'future')).toBe(true)
    expect(mcpServerSelection(value.mcp, 'alpha').tools).toEqual([])
  })

  it('isolates MCP server identities and rejects invalid or mixed storage', () => {
    const value = setMcpServerEnabled({ ...defaultCapabilities, customTools: selectedTools(), mcp: { defaultMode: 'selected', servers: [] } }, 'alpha', true)
    expect(mcpToolAllowed(value, 'alpha', 'search')).toBe(true)
    expect(mcpToolAllowed(value, 'beta', 'search')).toBe(false)
    for (const mcp of [undefined, {}, { defaultMode: 'except', servers: [] }, { defaultMode: 'all', servers: [{ id: 'a', mode: 'except', tools: [] }] },
      { defaultMode: 'all', servers: [{ id: 'a', mode: 'selected', tools: [5] }] },
      { defaultMode: 'all', servers: [{ id: 'a', mode: 'all', tools: [] }, { id: 'a', mode: 'selected', tools: [] }] }]) {
      expect(() => validateCapabilities({ ...value, mcp })).toThrow()
    }
    expect(() => validateCapabilities({ ...value, tools: ['mcp:["alpha","search"]'] })).toThrow('per-server MCP policy')
  })

  it.each([false, true])('round trips coding mode %s without mixing it into capabilities', (codingMode) => {
    const value = { customTools: [], codingMode, capabilities: structuredClone(defaultCapabilities) }
    const raw = serializeRunConfiguration(value)
    expect(raw).toEqual({ custom_tools: [], coding_mode: codingMode, capabilities: serializeCapabilities(value.capabilities) })
    expect(parseRunConfiguration(raw)).toEqual(value)
    for (const invalid of [undefined, null, 0, 'true']) {
      expect(() => parseRunConfiguration({ ...raw, coding_mode: invalid })).toThrow('coding mode')
      expect(() => validateRunConfiguration({ ...value, codingMode: invalid })).toThrow('coding mode')
    }
  })
  it('resolves the subagent project rule against each current project without binding skill IDs', () => {
    const selection = { mode: 'custom' as const, project: true, entries: [] }
    for (const id of ['project-a:search', 'project-b:search']) {
      const catalog = [{ ...skill(id), source: 'project' as const }, skill('global')]
      const resolved = resolveSkillSelection(selection, catalog, true, true)
      expect(resolved).toMatchObject({ project: false, entries: [
        { id, model: true, shortcut: false }, { id: 'global', model: false, shortcut: false }
      ] })
      expect(resolveSkillSelection({ ...selection, mode: 'off' }, catalog, true, true).entries.every((entry) => !entry.model)).toBe(true)
      expect(resolveSkillSelection({ ...selection, project: false, entries: [{ id, model: true, shortcut: false }] }, catalog, true, true).entries[0].model).toBe(false)
      expect(resolveSkillSelection({ ...selection, project: false, entries: [{ id, model: true, shortcut: false }] }, catalog, true).entries[0].model).toBe(true)
    }
    expect(selection.entries).toEqual([])
  })
  it('keeps project skill defaults, load validation, duplicate resolution effective', () => {
    const catalog = [
      { ...skill('project:search'), name: 'search', source: 'project' as const },
      { ...skill('user:search', true), name: 'search' },
      { ...skill('broken'), source: 'project' as const, loadError: { code: 'missing_skill_file' as const } }
    ]
    const custom = { mode: 'custom' as const, project: true, entries: [{ id: 'user:search', model: true, shortcut: false }] }
    const resolved = resolveSkillSelection(custom, catalog, true, true)
    expect(resolved.entries.map((entry) => entry.model)).toEqual([true, false])
    expect(resolveSkillSelection({ ...custom, mode: 'default' }, catalog, true, true).entries.map((entry) => entry.model)).toEqual([true, false])
    expect(parseCapabilities(serializeCapabilities({ ...defaultCapabilities, customTools: selectedTools(), skills: custom })).skills.project).toBe(true)
  })

  it('preserves unknown MCP tools when excluding an unrelated built-in tool', () => {
    const selection = setToolSelection(defaultCapabilities, ['read_multiple_files'], false)
    expect(selection).toMatchObject({ toolMode: 'except', tools: ['read_multiple_files'] })
    expect(mcpToolAllowed(selection, 'not-loaded-yet', 'search')).toBe(true)
    expect(toolAllowed(selection, 'read_multiple_files')).toBe(false)
    expect(parseCapabilities(serializeCapabilities(selection))).toEqual(selection)
    expect(setToolSelection(selection, ['read_multiple_files'], true).toolMode).toBe('all')
  })
  it('round trips snake-case persistence without sharing editable defaults', () => {
    const value = structuredClone(defaultCapabilities)
    value.memory = false
    value.tools.push('read_file')
    expect(parseCapabilities(serializeCapabilities(value))).toEqual(value)
    expect(defaultCapabilities.memory).toBe(true)
    expect(defaultCapabilities.tools).toEqual([])
  })
  it.each([false, true])('does not enable preference context through obsolete saved tool IDs when memory is %s', (memory) => {
    const value = { ...structuredClone(defaultCapabilities), customTools: selectedTools(), memory, toolMode: 'selected' as const, tools: ['read_file', 'read_memory'] }
    expect(toolAllowed(value, 'read_file')).toBe(true)
    expect(toolAllowed(value, 'read_multiple_files')).toBe(false)
    expect(toolAllowed(value, 'read_memory')).toBe(true)
    expect(toolAllowed(value, 'save_to_memory')).toBe(false)
    expect(toolAllowed(value, 'forget_memory')).toBe(false)
    expect(capabilityFeatures(value)).toMatchObject({ fileRead: true, fileWrite: false, memory, commandExecution: false })
    expect(capabilityFeatures({ ...value, tools: [] }).memory).toBe(memory)
    expect(parseCapabilities(serializeCapabilities(value))).toEqual(value)
  })
  it('enforces global skill availability even for explicit selections', () => {
    const skills = [skill('private'), skill('public', true, true)]
    const resolved = resolveSkillSelection({ mode: 'custom', project: false, entries: [{ id: 'private', model: true, shortcut: false }] }, skills)
    expect(resolved.entries).toEqual([{ id: 'private', model: false, shortcut: false }, { id: 'public', model: false, shortcut: false }])
    expect(resolveSkillSelection(defaultCapabilities.skills, skills).entries[1]).toEqual({ id: 'public', model: true, shortcut: true })
  })
  it('keeps shortcut-only skills out of the model selection', () => {
    const selection = { mode: 'custom' as const, project: false, entries: [{ id: 'private', shortcut: true, model: false }] }
    const snapshot = projectSkillSnapshot({ roots: [], skills: [skill('private', false, true)] }, selection)
    expect(snapshot?.skills[0]).toMatchObject({ userAvailable: true, modelAvailable: false, shortcut: '/private' })
    expect(projectSkillSnapshot(snapshot, { ...selection, mode: 'off' })?.skills[0]).toMatchObject({ userAvailable: false, modelAvailable: false })
  })
  it('resolves duplicate model skill names to the first selected source', () => {
    const skills = [
      { ...skill('project/search', true, true), name: 'search', rootName: 'Project' },
      { ...skill('user/search', true, true), name: 'search', rootName: 'User' }
    ]
    expect(resolveSkillSelection(defaultCapabilities.skills, skills, true).entries.map((entry) => entry.model)).toEqual([true, false])
    const snapshot = projectSkillSnapshot({ roots: [], skills }, defaultCapabilities.skills)
    expect(snapshot?.skills[1]).toMatchObject({ modelShadowedBy: 'Project', shortcut: '/search@2' })
  })
  it.each([undefined, {}, { ...defaultCapabilities, customTools: selectedTools(), toolMode: 'invalid' }, { ...defaultCapabilities, customTools: selectedTools(), applicationEnvironment: 'yes' }, { ...defaultCapabilities, customTools: selectedTools(), skills: { mode: 'inherit', entries: [] } }])('rejects incomplete or invalid settings', (value) => {
    expect(() => validateCapabilities(value)).toThrow()
  })
})


describe('plugin capability scope', () => {
  const pluginSkill = { ...skill(`plugin:${fixtureKey('writer')}:skill:${fixtureKey('review')}`, true, true), source: 'plugin' as const }
  const selected = { ...defaultCapabilities, pluginMode: 'custom' as const, pluginTools: [`plugin:${fixtureKey('writer')}:tool:${fixtureKey('read')}`], pluginPrompts: [`plugin:${fixtureKey('writer')}:prompt:${fixtureKey('help')}`],
    skills: { mode: 'off' as const, project: false, entries: [{ id: pluginSkill.id, model: true, shortcut: true }] } }
  const plugin: PluginSummary = { id: 'writer', key: fixtureKey('writer'), resourceKeys: { tool: { read: fixtureKey('read'), new_tool: fixtureKey('new_tool') }, skill: { review: fixtureKey('review') }, prompt: { help: fixtureKey('help') } }, enabled: true, backendStatus: 'stopped', manifest: parsePluginManifest({
    version: 0, api_version: 2, id: 'writer', name: 'Writer', plugin_version: '1.0.0', backend: 'backend.cjs',
    tools: ['read', 'new_tool'].map(id => ({ id, handler: id, description: id, effect: 'read', input_schema: { type: 'object' } })),
    skills: [{ id: 'review', path: 'review/SKILL.md' }],
    prompts: [{ id: 'help', path: 'help.md', scope: 'main', description: 'Help' }]
  }) }
  it.each([false, true])('limits plugin selections by global contribution choices for subagent=%s', subagent => {
    const disabled = { ...plugin, capabilityChoices: { tool: { read: false } } }
    const resolved = resolvePluginCapabilities(defaultCapabilities, [disabled], subagent)
    expect(resolved.pluginTools).toEqual([`plugin:${fixtureKey('writer')}:tool:${fixtureKey('new_tool')}`])
    expect(resolved.pluginPrompts).toEqual(subagent ? [] : [`plugin:${fixtureKey('writer')}:prompt:${fixtureKey('help')}`])
    expect(resolveSkillSelection(resolved.skills, [pluginSkill], false, subagent).entries)
      .toEqual([{ id: pluginSkill.id, model: true, shortcut: !subagent }])
    const contentOff = resolvePluginCapabilities(defaultCapabilities, [{ ...plugin, capabilityChoices: { prompt: { help: false } } }], subagent)
    expect(contentOff.pluginTools).toEqual([`plugin:${fixtureKey('writer')}:tool:${fixtureKey('read')}`, `plugin:${fixtureKey('writer')}:tool:${fixtureKey('new_tool')}`])
    expect(contentOff.pluginPrompts).toEqual([])
    expect(contentOff.skills.entries).toEqual([{ id: pluginSkill.id, model: true, shortcut: !subagent }])
    expect(plugin.manifest!.skills).toHaveLength(1)
  })
  it('round trips overall modes without losing source choices or changing configurations without them', () => {
    const original: AgentCapabilities = { ...selected, plugins: [{ id: plugin.key!, mode: 'custom' }],
      mcp: { defaultMode: 'selected', servers: [{ id: 'alpha', mode: 'selected', tools: ['search'] }] } }
    expect(parseCapabilities(serializeCapabilities(original))).toEqual(original)
    for (const mode of ['all', 'custom', 'off'] as const) {
      const value = { ...original, pluginGroupMode: mode, mcp: { ...original.mcp, mode } }
      const saved = serializeCapabilities(value)
      expect(saved.plugin_group_mode).toBe(mode)
      expect(saved.mcp.mode).toBe(mode)
      const restored = parseCapabilities(saved)
      expect(restored).toEqual(value)
      expect(restored.plugins).toEqual(original.plugins)
      expect(restored.mcp.servers).toEqual(original.mcp.servers)
      expect(mcpToolAllowed(restored, 'alpha', 'search')).toBe(mode !== 'off')
      expect(mcpToolAllowed(restored, 'future', 'anything')).toBe(mode === 'all')
      expect(capabilityFeatures(restored).mcp).toBe(mode !== 'off')
      const resolved = resolvePluginCapabilities(restored, [plugin])
      expect(resolved.pluginTools).toEqual(mode === 'all' ? [`plugin:${fixtureKey('writer')}:tool:${fixtureKey('read')}`, `plugin:${fixtureKey('writer')}:tool:${fixtureKey('new_tool')}`] : mode === 'off' ? [] : [`plugin:${fixtureKey('writer')}:tool:${fixtureKey('read')}`])
      expect(resolvePluginCapabilities(restored, [{ ...plugin, enabled: false }]).pluginTools).toEqual([])
      const frozen = { customTools: [], codingMode: false, capabilities: { ...resolved, customTools: selectedTools(), skills: resolveSkillSelection(resolved.skills, [pluginSkill], false, false) } }
      expect(parseRunConfiguration(serializeRunConfiguration(frozen))).toEqual(frozen)
      expect(pluginSelectionMode(resolved, 'future-plugin')).toBe('off')
    }
    for (const invalid of [null, false, '', 'default']) {
      expect(() => validateCapabilities({ ...original, pluginGroupMode: invalid })).toThrow()
      expect(() => validateCapabilities({ ...original, mcp: { ...original.mcp, mode: invalid } })).toThrow()
    }
  })
  it('applies explicit group modes to saved policies while retaining the original off behavior when no group mode is set', () => {
    const original: AgentCapabilities = { ...selected, pluginMode: 'off', plugins: [{ id: plugin.key!, mode: 'custom' }] }
    for (const mode of [undefined, 'all', 'custom', 'off'] as const) {
      const value = { ...original, ...(mode ? { pluginGroupMode: mode } : {}) }
      const restored = parseCapabilities(serializeCapabilities(value))
      expect(restored).toEqual(value)
      expect(resolvePluginCapabilities(restored, [plugin]).pluginTools).toEqual(mode === 'all'
        ? [`plugin:${fixtureKey('writer')}:tool:${fixtureKey('read')}`, `plugin:${fixtureKey('writer')}:tool:${fixtureKey('new_tool')}`] : mode === 'custom' ? [`plugin:${fixtureKey('writer')}:tool:${fixtureKey('read')}`] : [])
      expect(pluginSelectionMode(restored, 'new-plugin')).toBe(mode === 'all' ? 'all' : 'off')
    }
  })
  it('resolves all dynamically and keeps new sources and contributions out of custom selections', () => {
    expect(pluginSelectionMode(defaultCapabilities, plugin.id)).toBe('all')
    expect(resolvePluginCapabilities({ ...defaultCapabilities, pluginMode: 'custom' }, [plugin]).pluginTools).toEqual([])
    const all = resolvePluginCapabilities(defaultCapabilities, [plugin])
    expect(all.pluginTools).toEqual([`plugin:${fixtureKey('writer')}:tool:${fixtureKey('read')}`, `plugin:${fixtureKey('writer')}:tool:${fixtureKey('new_tool')}`])
    expect(all.pluginPrompts).toEqual([`plugin:${fixtureKey('writer')}:prompt:${fixtureKey('help')}`])
    expect(resolvePluginCapabilities(defaultCapabilities, [plugin], true).pluginPrompts).toEqual([])
    expect(resolvePluginCapabilities(selected, [plugin]).pluginTools).toEqual([`plugin:${fixtureKey('writer')}:tool:${fixtureKey('read')}`])
    expect(resolvePluginCapabilities({ ...selected, plugins: [{ id: fixtureKey('writer'), mode: 'off' }] }, [plugin]).pluginTools).toEqual([])
    expect(resolvePluginCapabilities(defaultCapabilities, [{ ...plugin, enabled: false }]).pluginTools).toEqual([])
    expect(parseCapabilities(serializeCapabilities(selected))).toEqual(selected)
  })
  it('selects plugin skills independently of ordinary skills and tool selections', () => {
    expect(capabilityFeatures(selected).skills).toBe(true)
    const resolved = resolveSkillSelection(selected.skills, [pluginSkill, skill('user:plain', true, true)], true, false)
    expect(resolved.mode).toBe('custom')
    expect(resolved.entries).toEqual([{ id: pluginSkill.id, model: true, shortcut: true }, { id: 'user:plain', model: false, shortcut: false }])
    const withoutTools = resolvePluginCapabilities({ ...selected, pluginTools: [] }, [plugin])
    expect(withoutTools.pluginTools).toEqual([])
    expect(withoutTools.pluginPrompts).toEqual(selected.pluginPrompts)
    expect(resolveSkillSelection(withoutTools.skills, [pluginSkill]).entries[0]).toMatchObject({ model: true, shortcut: true })
    expect(resolveSkillSelection(defaultCapabilities.skills, [pluginSkill], true, false).entries[0].model).toBe(false)
    const snapshot = projectSkillSnapshot({ roots: [], skills: [pluginSkill], }, selected.skills)
    expect(snapshot?.skills[0]).toMatchObject({ modelAvailable: true, userAvailable: true })
    const frozen = { customTools: [], codingMode: false, capabilities: { ...selected, skills: resolved } }
    expect(parseRunConfiguration(serializeRunConfiguration(frozen))).toEqual(frozen)
  })
})
