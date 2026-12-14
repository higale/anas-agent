import { act, renderHook } from '@testing-library/react'
import type { TFunction } from 'i18next'
import { useComposerDrafts } from './composerDrafts'
import { describe, expect, it } from 'vitest'
import type { SkillSnapshot } from '@shared/types'
import { useComposerSuggestions } from './useComposerSuggestions'

const t = ((key: string) => key) as TFunction

const skills: SkillSnapshot = {
  roots: [],
  skills: [
    {
      id: 'user:enabled-skill', rootId: 'user', name: 'enabled-skill', description: 'Enabled skill',
      enabled: true, shortcut: '/enabled-skill', dirPath: '/skills/enabled-skill', linked: false,
      relativePath: 'enabled-skill', source: 'user', rootName: 'User'
    },
    {
      id: 'user:disabled-skill', rootId: 'user', name: 'disabled-skill', description: 'Disabled skill',
      enabled: false, manualShortcut: '/!disabled-skill', dirPath: '/skills/disabled-skill', linked: false,
      relativePath: 'disabled-skill', source: 'user', rootName: 'User'
    },
    {
      id: 'user:broken-skill', rootId: 'user', name: 'broken-skill', description: '',
      enabled: false, dirPath: '/skills/broken-skill', linked: false,
      relativePath: 'broken-skill', source: 'user', rootName: 'User',
      loadError: { code: 'missing_frontmatter' }
    }
  ]
}

describe('useComposerSuggestions skill shortcuts', () => {
  it('shows enabled skills for / and disabled valid skills for /!', () => {
    const { result } = renderHook(() => {
      const { input, selectedSkillSource, setInput } = useComposerDrafts('one')
      return {
        input,
        selectedSkillSource,
        ...useComposerSuggestions({
          input,
          inputHistory: { items: [], maxHistory: 50 },
          setInput,
          skills,
          skillShortcutsEnabled: true,
          t
        })
      }
    })

    act(() => result.current.handleInputChange('/'))
    expect(result.current.composerSuggestions.map(item => item.text)).toEqual(['/all', '/fav', '/enabled-skill'])

    act(() => result.current.handleInputChange('/!'))
    expect(result.current.composerSuggestions.map(item => item.text)).toEqual(['/!disabled-skill'])

    act(() => result.current.applyComposerSuggestion(result.current.composerSuggestions[0]))
    expect(result.current.input).toBe('/!disabled-skill ')
    act(() => result.current.handleInputChange('/!disabled-skill edit this'))
    expect(result.current.selectedSkillSource).toEqual({ id: 'user:disabled-skill' })
    act(() => result.current.handleInputChange('/!disabled-skill@2 edit this'))
    expect(result.current.selectedSkillSource).toBeUndefined()
    act(() => result.current.handleInputChange('/!disabled-skill edit this'))
    expect(result.current.selectedSkillSource).toBeUndefined()
  })

  it.each(['/enabled-skill', '/!disabled-skill'])('keeps completions while typing %s and its ordinal', name => {
    const regular = name === '/enabled-skill'
    const skill = skills.skills[regular ? 0 : 1]
    const command = `${name}@2`
    const catalog = { roots: [], skills: [skill, {
      ...skill, id: 'other', [regular ? 'shortcut' : 'manualShortcut']: command
    }] }
    const { result, rerender } = renderHook((key: string) => {
      const { input, selectedSkillSource, setInput } = useComposerDrafts(key)
      const history = { text: `${command} earlier task`, pinned: false, createdAt: '2026-01-01', updatedAt: '2026-01-02' }
      return { selectedSkillSource, ...useComposerSuggestions({ input, setInput, skills: catalog, t, skillShortcutsEnabled: true,
        inputHistory: { items: [history], maxHistory: 50 } }) }
    }, { initialProps: 'one' })
    for (const prefix of [name.slice(0, -5), name, `${name}@`]) {
      act(() => result.current.handleInputChange(prefix))
      expect(result.current.composerSuggestions).toContainEqual(expect.objectContaining({ kind: 'command', text: command }))
    }
    act(() => result.current.applyComposerSuggestion(result.current.composerSuggestions[0]))
    expect(result.current.selectedSkillSource).toEqual({ id: 'other' })
    rerender('two')
    expect(result.current.selectedSkillSource).toBeUndefined()
    rerender('one')
    expect(result.current.selectedSkillSource).toEqual({ id: 'other' })
    act(() => result.current.handleInputChange(`${command} earlier`))
    expect(result.current.composerSuggestions).toHaveLength(0)
    act(() => result.current.handleInputChange('/all'))
    act(() => result.current.applyComposerSuggestion(result.current.composerSuggestions[0]))
    expect(result.current.selectedSkillSource).toBeUndefined()
  })
})
