import { expect, it } from 'vitest'
import { emptyExpertCapabilities, type ExpertSnapshot } from '../shared/expert'
import { expertInstructionPrompt, expertPrompt } from './expert'

const expert = (id: string, additionalPrompt?: string): ExpertSnapshot => ({ id, name: id, description: `Use ${id}`,
  additionalPrompt, configuration: { capabilities: emptyExpertCapabilities(), customTools: [], codingMode: false } })

it('only injects loaded instructions, once each in frozen catalog order, without exposing unloaded text', () => {
  const first = { ...expert('review', '# Review\n\n- Verify evidence.\n'), name: '审核 "代码" & <文档>' }
  const second = expert('style', 'Keep answers concise.')
  const catalog = [first, second, expert('unloaded', 'PRIVATE_UNLOADED_INSTRUCTIONS')]
  expect(expertPrompt(catalog, [])).not.toContain('PRIVATE_UNLOADED_INSTRUCTIONS')
  expect(expertPrompt(catalog, ['review'])).not.toContain('# Review')
  expect(expertInstructionPrompt(catalog, [])).toBe('')
  const result = expertInstructionPrompt(catalog, ['style', 'review', 'review'])
  expect(result).toBe('<expert_instruction id="review" name="审核 &quot;代码&quot; &amp; &lt;文档&gt;">\n# Review\n\n- Verify evidence.\n\n</expert_instruction>\n\n'
    + '<expert_instruction id="style" name="style">\nKeep answers concise.\n</expert_instruction>')
  expect(expertInstructionPrompt(catalog, ['review', 'style'])).toBe(result)
  expect(expertInstructionPrompt(catalog, [])).toBe('')
})

it('does not emit wrappers for missing, empty or whitespace-only prompts', () => {
  const catalog = [expert('missing'), expert('empty', ''), expert('blank', ' \r\n\t\uFEFF')]
  expect(expertInstructionPrompt(catalog, catalog.map(item => item.id))).toBe('')
})
