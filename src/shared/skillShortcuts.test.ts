import { describe, expect, it } from 'vitest'
import { parseSlashSkillInput, skillShortcutQuery } from './skillShortcuts'

describe('parseSlashSkillInput', () => {
  it('matches the same command as completion without folding argument case', () => {
    expect(skillShortcutQuery('/ProofRead')).toBe('/proofread')
    expect(parseSlashSkillInput('/ProofRead ChapterOne')).toEqual({ name: 'proofread', args: 'ChapterOne' })
    expect(parseSlashSkillInput(' /!ProofRead@2\n/Users/Editor/A.md')).toEqual({
      name: 'proofread', includeDisabled: true, sourceId: '2', args: '/Users/Editor/A.md'
    })
    expect(parseSlashSkillInput('/Users/Editor/A.md')).toBeUndefined()
  })

  it('separates a skill name from its arguments', () => {
    expect(parseSlashSkillInput('/weather Beijing tomorrow')).toEqual({
      name: 'weather',
      args: 'Beijing tomorrow'
    })
  })

  it('parses a qualified source alias', () => {
    expect(parseSlashSkillInput('/proofread@plugin:writing-helper text')).toEqual({ name: 'proofread', sourceId: 'plugin:writing-helper', args: 'text' })
    expect(parseSlashSkillInput('/proofread@plugin:../outside text')).toBeUndefined()
    expect(parseSlashSkillInput('/weather@agents Beijing')).toEqual({
      name: 'weather',
      sourceId: 'agents',
      args: 'Beijing'
    })
  })

  it('rejects an empty command and invalid names', () => {
    expect(parseSlashSkillInput('/')).toBeUndefined()
    expect(parseSlashSkillInput('/!')).toBeUndefined()
    expect(parseSlashSkillInput('/bad.name value')).toBeUndefined()
    expect(parseSlashSkillInput('/weather@ value')).toBeUndefined()
    expect(parseSlashSkillInput('/weather@bad.alias value')).toBeUndefined()
  })

  it('parses /! shortcuts for manually invoking disabled skills', () => {
    expect(parseSlashSkillInput('/!weather Beijing tomorrow')).toEqual({
      name: 'weather',
      includeDisabled: true,
      args: 'Beijing tomorrow'
    })
    expect(parseSlashSkillInput('/!weather@2 Beijing')).toEqual({
      name: 'weather',
      sourceId: '2',
      includeDisabled: true,
      args: 'Beijing'
    })
    expect(parseSlashSkillInput('//weather Beijing')).toBeUndefined()
  })

  it.each(['/Users/tester/Desktop/报告 ', 'C:\\Users\\tester\\报告 # %.txt', '\\\\server\\共享目录\\报告.txt'])(
    'preserves native path arguments after a shortcut: %s', path => {
      expect(parseSlashSkillInput(`  /analyze\n${path}`)).toEqual({ name: 'analyze', args: path })
    }
  )

  it('still accepts a shortcut with only whitespace after its name', () => {
    expect(parseSlashSkillInput('  /analyze \n  ')).toEqual({ name: 'analyze', args: '' })
  })
})
