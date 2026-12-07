import { iconChoiceFromRaw, iconChoiceToRaw, normalizeAvatarRequest } from '@shared/iconChoice'
import { validateAvatarChoice } from '../avatarImage'
import type { AppProfile } from '@shared/types'
import { asRecord, type RawAppProfile } from './rawAppConfig'

function stringValue(record: Record<string, unknown>, key: string, path: string): string {
  const value = record[key]
  if (typeof value === 'string') return value
  throw new Error(`Config value ${path} must be a string.`)
}

export function normalizeAppProfile(value: unknown): AppProfile {
  const profile = asRecord(value)
  const assistant = asRecord(profile.assistant)
  const user = asRecord(profile.user)
  const choice = iconChoiceFromRaw(assistant.icon_choice)
  const assistantName = stringValue(assistant, 'name', 'profile.assistant.name').trim()
  if (!assistantName) throw new Error('Config value profile.assistant.name must not be empty.')
  return {
    assistant: {
      name: assistantName,
      role: stringValue(assistant, 'role', 'profile.assistant.role'),
      newAvatar: normalizeAvatarRequest(assistant.new_avatar),
      ...(choice ? { iconChoice: validateAvatarChoice(choice) } : {})
    },
    user: {
      preferredName: stringValue(user, 'preferred_name', 'profile.user.preferred_name'),
      personalInfo: stringValue(user, 'personal_info', 'profile.user.personal_info')
    }
  }
}

export function rawAppProfile(profile: AppProfile, previous?: RawAppProfile): RawAppProfile {
  const assistant = {
    ...previous?.assistant,
    name: profile.assistant.name,
    role: profile.assistant.role,
    new_avatar: profile.assistant.newAvatar,
    icon_choice: iconChoiceToRaw(profile.assistant.iconChoice)
  }
  if (assistant.icon_choice === undefined) delete assistant.icon_choice
  return {
    assistant,
    user: {
      preferred_name: profile.user.preferredName,
      personal_info: profile.user.personalInfo
    }
  }
}
