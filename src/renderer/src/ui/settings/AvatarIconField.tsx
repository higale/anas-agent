import { useTranslation } from 'react-i18next'
import type { AppAvatar } from '@shared/types'
import { IconField } from '../icons/IconField'
import { AvatarPreview } from '../icons/AvatarPreview'

export function AvatarIconField({ avatar }: { avatar: AppAvatar | null }) {
  const { t } = useTranslation()
  return <IconField label={t('settings.edit_avatar')} value={avatar?.icon} maxImageSize={1024}
    className="ui-avatar ui-avatar-lg" clearable={avatar?.source === 'custom'}
    onChange={async icon => { if (icon) await window.gale.files.setAvatar(icon); else await window.gale.files.clearAvatar() }}>
    <AvatarPreview value={avatar?.icon} size={40} />
  </IconField>
}
