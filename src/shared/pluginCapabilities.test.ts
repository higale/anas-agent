import { expect, it } from 'vitest'
import { parsePluginCapabilityChoices, pluginCapabilityEnabled } from './pluginCapabilities'

it('defaults missing choices on and preserves explicit false and stale IDs', () => {
  expect(parsePluginCapabilityChoices(undefined)).toEqual({})
  expect(pluginCapabilityEnabled(undefined, 'tool', 'echo')).toBe(true)
  expect(pluginCapabilityEnabled(undefined, 'skill', 'guide')).toBe(true)
  const choices = parsePluginCapabilityChoices({ tool: { echo: false, retired: true }, skill: { guide: false } })
  expect(pluginCapabilityEnabled(choices, 'tool', 'echo')).toBe(false)
  expect(pluginCapabilityEnabled(choices, 'skill', 'guide')).toBe(false)
  expect(choices).toEqual({ tool: { echo: false, retired: true }, skill: { guide: false } })
  expect(choices.tool?.retired).toBe(true)
})
it.each([null, [], { unknown: {} }, { tool: [] }, { tool: { 'bad-id': true } }, { prompt: { '../bad': false } }, { skill: { '../bad': false } }, { skill: { guide: 'invalid' } }])('rejects invalid choices: %j', value => {
  expect(() => parsePluginCapabilityChoices(value)).toThrow()
})
