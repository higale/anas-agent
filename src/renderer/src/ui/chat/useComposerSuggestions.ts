import { useCallback, useMemo, useState } from 'react'
import type { TFunction } from 'i18next'
import type { InputHistorySnapshot, SkillSnapshot } from '@shared/types'
import { parseSlashSkillInput, skillShortcutQuery, type SkillShortcutSource } from '@shared/skillShortcuts'
import type { ComposerSuggestion, SlashCommand } from './composerTypes'

interface UseComposerSuggestionsOptions {
  input: string
  inputHistory: InputHistorySnapshot
  setInput: (input: string, source?: SkillShortcutSource | null) => void
  skills: SkillSnapshot | undefined
  skillShortcutsEnabled: boolean
  t: TFunction
}

export function useComposerSuggestions({
  input,
  inputHistory,
  setInput,
  skills,
  skillShortcutsEnabled,
  t
}: UseComposerSuggestionsOptions) {
  const [suggestionMode, setSuggestionMode] = useState<'auto' | 'all' | 'fav'>('auto')
  const [dismissedSuggestionText, setDismissedSuggestionText] = useState<string | undefined>()

  const builtInSlashCommands = useMemo<SlashCommand[]>(() => [
    { name: '/all', description: t('chat.command_all'), action: () => { setSuggestionMode('all') } },
    { name: '/fav', description: t('chat.command_fav'), action: () => { setSuggestionMode('fav') } }
  ], [t])

  const slashCommands = useMemo(() => {
    const regular = [...builtInSlashCommands]
    const manual: SlashCommand[] = []
    if (skillShortcutsEnabled) {
      for (const skill of skills?.skills ?? []) {
        const name = skill.shortcut ?? skill.manualShortcut
        if (!name) continue
        const commands = skill.manualShortcut ? manual : regular
        commands.push({ name, description: `${skill.rootName} · ${skill.description || skill.name}`, skillId: skill.id })
      }
    }
    return { regular, manual }
  }, [builtInSlashCommands, skillShortcutsEnabled, skills])

  const composerSuggestions = useMemo<ComposerSuggestion[]>(() => {
    const rawQuery = input.trim()
    const query = rawQuery.toLowerCase()
    const items = inputHistory.items
    const activeSuggestionMode = query === '/all' || query === '/fav'
      ? query.slice(1)
      : suggestionMode

    if (activeSuggestionMode === 'all') {
      return items.map((item) => ({
        id: `history:${item.text}`,
        kind: item.pinned ? 'favorite' : 'history',
        text: item.text,
        item
      }))
    }

    if (activeSuggestionMode === 'fav') {
      return items.filter((item) => item.pinned).map((item) => ({
        id: `favorite:${item.text}`,
        kind: 'favorite',
        text: item.text,
        item
      }))
    }

    const prefix = skillShortcutQuery(rawQuery)
    if (prefix) {
      const commands = prefix.startsWith('/!') ? slashCommands.manual : slashCommands.regular
      return commands
        .filter(command => command.name.startsWith(prefix) && command.name !== prefix)
        .map((command) => ({
          id: command.skillId ? `skill:${command.skillId}:${command.name}` : `command:${command.name}`,
          kind: 'command',
          text: command.name,
          description: command.description,
          command
        }))
    }

    if (!query || query.startsWith('/!') || parseSlashSkillInput(rawQuery)) return []
    return items
      .filter((item) => item.text.toLowerCase().includes(query) && item.text.trim().toLowerCase() !== query)
      .slice(0, 10)
      .map((item) => ({
        id: `${item.pinned ? 'favorite' : 'history'}:${item.text}`,
        kind: item.pinned ? 'favorite' : 'history',
        text: item.text,
        item
      }))
  }, [input, inputHistory.items, slashCommands, suggestionMode])

  const showComposerSuggestions = composerSuggestions.length > 0 && input !== dismissedSuggestionText

  const handleInputChange = useCallback((value: string): void => {
    setInput(value)
    setSuggestionMode('auto')
    if (value !== dismissedSuggestionText) setDismissedSuggestionText(undefined)
  }, [dismissedSuggestionText, setInput])

  const applyComposerSuggestion = useCallback((suggestion: ComposerSuggestion): void => {
    setDismissedSuggestionText(undefined)
    if (suggestion.kind === 'command' && suggestion.command) {
      const exactInput = input.trim().toLowerCase() === suggestion.command.name.toLowerCase()
      if (exactInput && suggestion.command.action) {
        void suggestion.command.action()
        return
      }
      const { name, skillId } = suggestion.command
      setInput(skillId ? `${name} ` : name, skillId ? { id: skillId } : null)
      setSuggestionMode('auto')
      return
    }
    setInput(suggestion.text, null)
    setSuggestionMode('auto')
  }, [input, setInput])

  const dismissComposerSuggestions = useCallback((): void => {
    setDismissedSuggestionText(input)
    setSuggestionMode('auto')
  }, [input])

  const resetComposerSuggestions = useCallback((): void => {
    setDismissedSuggestionText(undefined)
    setSuggestionMode('auto')
  }, [])

  const executeExactSlashCommand = useCallback((): boolean => {
    const value = input.trim().toLowerCase()
    const command = builtInSlashCommands.find((item) => item.name.toLowerCase() === value)
    if (!command?.action) return false
    void command.action()
    return true
  }, [builtInSlashCommands, input])

  return {
    applyComposerSuggestion,
    composerSuggestions,
    dismissComposerSuggestions,
    executeExactSlashCommand,
    handleInputChange,
    resetComposerSuggestions,
    showComposerSuggestions,
  }
}
