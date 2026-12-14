import type { TFunction } from 'i18next'
import { skillShortcutCommand, type SkillShortcut, type SkillShortcutSource } from '@shared/skillShortcuts'

export async function invokeSkillShortcut(projectId: string | undefined, shortcut: SkillShortcut, t: TFunction, expectedSource?: SkillShortcutSource) {
  const { name, sourceId, args, includeDisabled } = shortcut
  const result = await window.gale.skills.invoke(projectId, name, sourceId, args, includeDisabled, expectedSource)
  switch (result.errorCode) {
    case 'skill_invalid':
      return { error: t('chat.skill_invalid', { name }) }
    case 'skill_not_found':
      return { error: t('settings.skill_not_found', { name }) }
    case 'source_changed':
      return { error: t('chat.skill_source_changed') }
    case 'manual_unavailable':
      return { error: t('chat.skill_manual_unavailable', { name }) }
    case 'user_unavailable':
      return { error: t('chat.skill_user_unavailable', { name, command: skillShortcutCommand(name, sourceId, true) }) }
    case 'source_not_found':
      return { error: t('chat.skill_source_not_found', { source: sourceId ?? '' }) }
    case 'source_skill_not_found':
      return { error: t('chat.skill_not_found_in_source', { name, source: sourceId ?? '' }) }
    default:
      return result
  }
}
