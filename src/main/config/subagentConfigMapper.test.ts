import { defaultCapabilities, serializeCapabilities } from '@shared/agentCapabilities'
import { describe, expect, it } from 'vitest'
import { normalizeSubagent, rawSubagentFromSave } from './subagentConfigMapper'

describe('subagent configuration mapping', () => {
  it('round trips shared image metadata and clears the choice without retaining old fields', () => {
    const iconChoice = { type: 'image' as const, data: 'data:image/png;base64,YQ==', edit: { sourcePath: '/source.png', crop: { x: 0, y: 0, width: 100, height: 100 }, rotation: 0 } }
    const input = { id: 'delegate', name: 'delegate', enabled: true, description: 'Delegate.', systemPrompt: 'Complete work.', capabilities: structuredClone(defaultCapabilities), iconChoice }
    const raw = rawSubagentFromSave(input)
    expect(raw.icon_choice).toMatchObject({ edit: { source_path: '/source.png' } })
    expect(normalizeSubagent(raw, 0).iconChoice).toStrictEqual(iconChoice)
    expect(rawSubagentFromSave({ ...input, iconChoice: undefined }, raw).icon_choice).toBeUndefined()
    expect(() => normalizeSubagent({ ...raw, icon_choice: null as never }, 0)).toThrow()
  })
  it.each([undefined, { mode: 'off' as const, ids: ['reader'] }, { mode: 'all' as const, ids: [] }, { mode: 'custom' as const, ids: ['reader', 'missing'] }])('round trips independent expert choices %j and defaults missing fields to off', expert => {
    const input = { id: 'delegate', name: 'delegate', enabled: true, description: 'Delegate.', systemPrompt: 'Complete work.', capabilities: structuredClone(defaultCapabilities), expert }
    const raw = rawSubagentFromSave(input)
    expect(raw.expert).toEqual(expert ?? { mode: 'off', ids: [] })
    expect(normalizeSubagent(raw, 0).expert).toEqual(raw.expert)
    expect(normalizeSubagent({ ...raw, expert: undefined }, 0).expert).toEqual({ mode: 'off', ids: [] })
    expect(() => normalizeSubagent({ ...raw, expert: { mode: 'custom', ids: [42] } }, 0)).toThrow('expert')
  })
  it.each([undefined, null, 'precise'])('round trips independent model selection and preset %s', (modelParameterPresetId) => {
    const config = { id: 'delegate', name: 'delegate', enabled: true, description: 'Delegate.', systemPrompt: 'Complete work.',
      capabilities: structuredClone(defaultCapabilities), modelConfigId: 'model-b', modelParameterPresetId }
    const raw = rawSubagentFromSave(config)
    expect(raw.model_config_id).toBe('model-b')
    expect(raw.model_parameter_preset_id).toBe(modelParameterPresetId)
    expect(normalizeSubagent(raw, 0)).toMatchObject({ modelConfigId: 'model-b' })
    expect(normalizeSubagent(raw, 0).modelParameterPresetId).toBe(modelParameterPresetId)
    const cleared = rawSubagentFromSave({ ...config, modelConfigId: undefined, modelParameterPresetId: undefined }, raw)
    expect(cleared).not.toHaveProperty('model_config_id')
    expect(cleared).not.toHaveProperty('model_parameter_preset_id')
  })

  it('rejects malformed model references and presets without a model', () => {
    const config = { id: 'delegate', name: 'delegate', enabled: true, description: 'Delegate.', systemPrompt: 'Complete work.', capabilities: structuredClone(defaultCapabilities) }
    expect(() => rawSubagentFromSave({ ...config, modelConfigId: '' })).toThrow('model configuration ID')
    expect(() => rawSubagentFromSave({ ...config, modelParameterPresetId: 'precise' })).toThrow('requires a model')
    expect(() => rawSubagentFromSave({ ...config, modelConfigId: 'model-b', modelParameterPresetId: '' })).toThrow('parameter preset ID')
    expect(normalizeSubagent(rawSubagentFromSave(config), 0)).not.toHaveProperty('modelConfigId')
  })
  it('round trips delegation choices independently of the global default switch', () => {
    const config = { id: 'delegate', name: 'delegate', enabled: false, description: 'Delegate work.', systemPrompt: 'Complete work.',
      capabilities: { ...structuredClone(defaultCapabilities), subagents: { mode: 'custom' as const, ids: ['reviewer', 'missing'] } } }
    const raw = rawSubagentFromSave(config)
    expect(raw.capabilities).toMatchObject({ subagents: config.capabilities.subagents })
    expect(raw).not.toHaveProperty('subagentSelection')
    expect(normalizeSubagent(raw, 0)).toMatchObject(config)
    expect(() => rawSubagentFromSave({ ...config, capabilities: { ...config.capabilities, subagents: { mode: 'custom', ids: ['bad name'] } } })).toThrow()
  })

  it('derives built-in status from a known preset and normalizes scoped capabilities', () => {
    expect(normalizeSubagent({
 capabilities: serializeCapabilities({ ...structuredClone(defaultCapabilities), profile: false, workspace: false,
        memory: false, toolMode: 'selected', tools: ['http_request', 'http_request'], skills: { mode: 'custom' as const, project: false, entries: (['baidu-search'] as string[]).map(id => ({ id, shortcut: false, model: true })) } }),
      preset: 'web-researcher',
      id: 'web-researcher', name: 'web-researcher',
      enabled: true,
      description: 'Research current information.',
      system_prompt: 'Verify sources.',
    }, 2)).toEqual({
 capabilities: { ...structuredClone(defaultCapabilities), profile: false, workspace: false,
        memory: false, toolMode: 'selected', tools: ['http_request'], skills: { mode: 'custom' as const, project: false, entries: (['baidu-search'] as string[]).map(id => ({ id, shortcut: true, model: true })) } },
      index: 2,
      preset: 'web-researcher',
      builtIn: true,
      expert: { mode: 'off', ids: [] },
      id: 'web-researcher', name: 'web-researcher',
      enabled: true,
      description: 'Research current information.',
      systemPrompt: 'Verify sources.',
    })
  })

  it('preserves a built-in preset when editing while rejecting invalid names', () => {
    const existing = {
      preset: 'general-purpose',
      name: 'general-purpose'
    }
    expect(rawSubagentFromSave({
 capabilities: { ...structuredClone(defaultCapabilities), profile: false, workspace: true,
        memory: true, toolMode: 'all', tools: [], skills: { mode: 'default' as const, project: false, entries: [] } },
      index: 0,
      id: 'general-purpose', name: 'general-purpose',
      enabled: true,
      description: 'General work.',
      systemPrompt: 'Complete the task.',
    }, existing)).toMatchObject({
      preset: 'general-purpose',
      name: 'general-purpose'
    })

    expect(() => rawSubagentFromSave({
 capabilities: { ...structuredClone(defaultCapabilities), profile: false, workspace: false,
        memory: false, toolMode: 'selected', tools: [], skills: { mode: 'custom' as const, project: false, entries: [] } },
      id: 'Invalid Agent', name: 'Invalid Agent',
      enabled: false,
      description: '',
      systemPrompt: '',
    })).toThrow(/resource ID/)

    expect(() => rawSubagentFromSave({
 capabilities: { ...structuredClone(defaultCapabilities), profile: false, workspace: true,
        memory: true, toolMode: 'all', tools: [], skills: { mode: 'default' as const, project: false, entries: [] } },
      index: 0,
      id: 'renamed-agent', name: 'renamed-agent',
      enabled: true,
      description: 'General work.',
      systemPrompt: 'Complete the task.',
    }, existing)).toThrow(/cannot be changed/)
  })

  it('requires routing text and a prompt only when the subagent is enabled', () => {
    const disabled = {
 capabilities: { ...structuredClone(defaultCapabilities), profile: false, workspace: false,
        memory: false, toolMode: 'selected' as const, tools: [], skills: { mode: 'custom' as const, project: false, entries: [] } },
      id: 'draft-agent', name: 'draft-agent',
      enabled: false,
      description: '',
      systemPrompt: '',
    }
    expect(rawSubagentFromSave(disabled)).toMatchObject({
      name: 'draft-agent',
      enabled: false
    })
    expect(() => rawSubagentFromSave({
      ...disabled,
      enabled: true
    })).toThrow(/description/)
  })
})
