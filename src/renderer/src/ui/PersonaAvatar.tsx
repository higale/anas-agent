import { AvatarPreview } from './icons/AvatarPreview'
import type { IconChoice } from '@shared/iconAppearance'
import { NoFocusButton } from './NoFocusButton'

type PersonaAvatarSize = 'sm' | 'md' | 'lg'

interface PersonaAvatarProps {
  ariaLabel: string
  value?: IconChoice
  onClick: () => void | Promise<void>
  size?: PersonaAvatarSize
}

export function PersonaAvatar({ ariaLabel, value, onClick, size = 'md' }: PersonaAvatarProps) {
  const content = <AvatarPreview value={value} size={size === 'sm' ? 24 : size === 'lg' ? 40 : 32} />

  return (
    <NoFocusButton
      aria-label={ariaLabel}
      className={`ui-avatar ui-avatar-${size}`}
      type="button"
      onClick={() => void onClick()}
    >
      {content}
    </NoFocusButton>
  )
}
