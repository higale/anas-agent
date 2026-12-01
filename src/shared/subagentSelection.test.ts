import { expect, it } from 'vitest'
import { selectedSubagents } from './subagentSelection'

it('enforces global enabled state for custom names and excludes incomplete definitions', () => {
  const definitions = [
    { id: 'default-agent', name: 'default-agent', enabled: true, description: 'Default', systemPrompt: 'Complete task.' },
    { id: 'custom-agent', name: 'custom-agent', enabled: false, description: 'Custom', systemPrompt: 'Complete task.' },
    { id: 'draft-agent', name: 'draft-agent', enabled: false, description: 'Draft', systemPrompt: '' }
  ]
  expect(selectedSubagents(definitions).map(item => item.name)).toEqual(['default-agent'])
  expect(selectedSubagents(definitions, { mode: 'custom', ids: ['custom-agent', 'draft-agent', 'missing'] }).map(item => item.name)).toEqual([])
  expect(selectedSubagents(definitions, { mode: 'custom', ids: [] })).toEqual([])
  expect(selectedSubagents(definitions, { mode: 'off', ids: ['default-agent', 'custom-agent'] })).toEqual([])
  expect(definitions[1].enabled).toBe(false)
})
