import { Bot } from 'lucide-react'
import type { IconChoice } from '@shared/iconAppearance'
import { iconFieldsFromChoice } from '@shared/iconAppearance'
import { IconPreview } from './IconPreview'

export function AvatarPreview({ value, size = 32 }: { value?: IconChoice; size?: number }) {
  if (!value) return <Bot />
  return <IconPreview {...iconFieldsFromChoice(value)} size={value.type === 'image' ? size : Math.round(size * 0.78)}
    className={value.type === 'image' ? undefined : 'icon-avatar-content'} />
}
