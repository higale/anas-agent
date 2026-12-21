import type { IconImageEdit, IconImageTransform } from './iconImageEdit'

export const ICON_NAMES = [
  'folder',
  'message-circle',
  'circle-dollar-sign',
  'book-open',
  'graduation-cap',
  'pencil',
  'pen-tool',
  'braces',
  'square-terminal',
  'music',
  'popcorn',
  'satellite',
  'palette',
  'stethoscope',
  'flower',
  'briefcase',
  'chart',
  'cooking-pot',
  'dumbbell',
  'notebook',
  'scale',
  'globe',
  'plane',
  'wrench',
  'paw-print',
  'flask',
  'brain',
  'heart',
  'sprout',
  'gamepad',
  'pineapple',
  'house'
] as const

export type IconName = typeof ICON_NAMES[number]

export const DEFAULT_ICON_NAME: IconName = 'folder'
export const DEFAULT_WORKSPACE_ICON: IconName = 'house'

export const ICON_COLORS = [
  'red',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink'
] as const

export type IconColor = typeof ICON_COLORS[number]

export type IconChoice =
  | { type: 'image'; data: string; edit?: IconImageEdit; svgTransform?: IconImageTransform }
  | { type: 'emoji'; emoji: string }
  | { type: 'icon'; name: IconName; color?: IconColor }

function sameTransform(a?: IconImageTransform, b?: IconImageTransform): boolean {
  if (!a || !b) return a === b
  return a.rotation === b.rotation && a.crop.x === b.crop.x && a.crop.y === b.crop.y
    && a.crop.width === b.crop.width && a.crop.height === b.crop.height
}

export function sameIconChoice(a?: IconChoice, b?: IconChoice): boolean {
  if (!a || !b) return a === b
  switch (a.type) {
    case 'emoji':
      return b.type === 'emoji' && a.emoji === b.emoji
    case 'icon':
      return b.type === 'icon' && a.name === b.name && a.color === b.color
    case 'image':
      return b.type === 'image' && a.data === b.data && a.edit?.sourcePath === b.edit?.sourcePath
        && sameTransform(a.edit, b.edit) && sameTransform(a.svgTransform, b.svgTransform)
  }
}

export interface IconFields {
  iconData?: string
  iconImageEdit?: IconImageEdit
  iconSvgTransform?: IconImageTransform
  iconEmoji?: string
  icon?: IconName
  iconColor?: IconColor
}

export function iconChoiceFromFields(value: IconFields, fallback?: IconName): IconChoice | undefined {
  if (value.iconData) return { type: 'image', data: value.iconData, ...(value.iconImageEdit ? { edit: value.iconImageEdit } : {}), ...(value.iconSvgTransform ? { svgTransform: value.iconSvgTransform } : {}) }
  if (value.iconEmoji) return { type: 'emoji', emoji: value.iconEmoji }
  const name = value.icon ?? fallback
  return name ? { type: 'icon', name, color: value.iconColor } : undefined
}

export function iconFieldsFromChoice(value?: IconChoice): IconFields {
  return {
    iconData: value?.type === 'image' ? value.data : '',
    iconImageEdit: value?.type === 'image' ? value.edit : undefined,
    iconSvgTransform: value?.type === 'image' ? value.svgTransform : undefined,
    iconEmoji: value?.type === 'emoji' ? value.emoji : undefined,
    icon: value?.type === 'icon' ? value.name : undefined,
    iconColor: value?.type === 'icon' ? value.color : undefined
  }
}

export function requireIconName(value: unknown): IconName {
  if (typeof value !== 'string' || !ICON_NAMES.includes(value as IconName)) throw new Error('Config value icon name is invalid.')
  return value as IconName
}

export function requireIconColor(value: unknown): IconColor | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !ICON_COLORS.includes(value as IconColor)) throw new Error('Config value icon color is invalid.')
  return value as IconColor
}
