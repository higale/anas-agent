import { normalizeIconData } from './iconImage'
import { iconImageEditFromRaw, iconImageEditToRaw, requireIconImageEdit, requireIconSvgTransform, type RawIconImageEdit, type IconImageTransform } from './iconImageEdit'
import { normalizeIconEmoji } from './iconEmoji'
import { requireIconColor, requireIconName, type IconChoice } from './iconAppearance'

export type AvatarRequest =
  | { type: 'image'; path: string }
  | Exclude<IconChoice, { type: 'image' }>
  | { type: 'default' }

/** One persisted representation for resource icons and avatars. */
export type RawIconChoice = Exclude<IconChoice, { type: 'image' }>
  | { type: 'image'; data: string; edit?: RawIconImageEdit; svg_transform?: IconImageTransform }

export interface ResourceIconCatalog { subagents: Record<string, IconChoice>; experts: Record<string, IconChoice> }
export function resourceIconCatalog(resources: {
  subagents?: readonly { key?: string; iconChoice?: IconChoice }[]
  experts?: readonly { key?: string; iconChoice?: IconChoice }[]
}): ResourceIconCatalog {
  const choices = (items: typeof resources.subagents) => Object.fromEntries((items ?? []).flatMap(item => {
    const choice = item.iconChoice
    if (!item.key || !choice) return []
    return [[item.key, choice.type === 'image' ? { type: 'image' as const, data: choice.data,
      ...(choice.svgTransform ? { svgTransform: choice.svgTransform } : {}) } : choice]]
  }))
  return { subagents: choices(resources.subagents), experts: choices(resources.experts) }
}

export function iconChoiceFromRaw(value: unknown): IconChoice | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Config value icon_choice must be an object.')
  const item = value as Record<string, unknown>
  return requireIconChoice(item.type === 'image'
    ? { type: 'image', data: item.data, edit: iconImageEditFromRaw(item.edit), svgTransform: item.svg_transform }
    : item)
}

export function iconChoiceToRaw(value: IconChoice | undefined): RawIconChoice | undefined {
  if (value === undefined) return undefined
  const choice = requireIconChoice(value)
  if (choice.type === 'emoji') return choice
  if (choice.type === 'icon') return { type: 'icon', name: choice.name, ...(choice.color ? { color: choice.color } : {}) }
  return { type: 'image', data: choice.data, ...(choice.edit ? { edit: iconImageEditToRaw(choice.edit) } : {}),
    ...(choice.svgTransform ? { svg_transform: choice.svgTransform } : {}) }
}

/** Used only by explicit current-format repair after the original is preserved. */
export function repairIconChoice(value: unknown): RawIconChoice | undefined {
  try { return iconChoiceToRaw(iconChoiceFromRaw(value)) } catch { /* salvage optional fields below */ }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const item = { ...value } as Record<string, unknown>
  if (item.type === 'image') {
    try { iconImageEditFromRaw(item.edit) } catch { delete item.edit }
    try { requireIconSvgTransform(item.svg_transform, item.data) } catch { delete item.svg_transform }
  } else if (item.type === 'icon') {
    try { requireIconColor(item.color) } catch { delete item.color }
  }
  try { return iconChoiceToRaw(iconChoiceFromRaw(item)) } catch { return undefined }
}

export function requireIconChoice(value: unknown): IconChoice {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Config value icon must be an object.')
  const item = value as Record<string, unknown>
  if (item.type === 'emoji') {
    const emoji = normalizeIconEmoji(item.emoji)
    if (!emoji) throw new Error('Config value icon emoji must not be empty.')
    return { type: 'emoji', emoji }
  }
  if (item.type === 'icon') {
    const name = requireIconName(item.name), color = requireIconColor(item.color)
    return { type: 'icon', name, ...(color === undefined ? {} : { color }) }
  }
  if (item.type === 'image') {
    const data = normalizeIconData(item.data)
    if (!data) throw new Error('Config value icon image must not be empty.')
    const edit = requireIconImageEdit(item.edit)
    const svgTransform = requireIconSvgTransform(item.svgTransform, data)
    return { type: 'image', data, ...(edit ? { edit } : {}), ...(svgTransform ? { svgTransform } : {}) }
  }
  throw new Error('Config value icon type must be image, emoji, or icon.')
}

export function normalizeAvatarRequest(value: unknown): AvatarRequest | null {
  if (value === undefined || value === null) return null
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Config value avatar request must be an object.')
  const item = value as Record<string, unknown>
  if (item.type === 'default') return { type: 'default' }
  if (item.type === 'image') {
    if (typeof item.path !== 'string' || !item.path.trim()) throw new Error('Config value avatar image path must not be empty.')
    return { type: 'image', path: item.path }
  }
  const choice = requireIconChoice(item)
  if (choice.type === 'image') throw new Error('Config value avatar image requires a path.')
  return choice
}
