import { AvatarIconField } from './AvatarIconField'
import { useTranslation } from 'react-i18next'
import type { AppAvatar, AppProfile, AppProfileUpdate } from '@shared/types'
import { CommitTextInput, CommitTextarea } from '../CommitTextField'
import { UI_TEXTAREA_ROWS_COMPACT } from '../uiConstants'
import { SettingsGroup } from './SettingsGroup'

interface ProfileSettingsProps {
  avatar: AppAvatar | null
  profile: AppProfile | undefined
  onProfileChange: (profile: AppProfileUpdate) => void | Promise<void>
}

export function ProfileSettings({ avatar, profile, onProfileChange }: ProfileSettingsProps) {
  const { t } = useTranslation()
  const assistant = profile?.assistant ?? { name: '', role: '' }
  const textareaClass = 'ui-autosize-textarea ui-code-textarea ui-textarea-wrap'

  return (
    <div className="settings-profile">
      <SettingsGroup
        title={t('settings.assistant_profile')}
      >
        <div className="ui-form-row ui-form-row-wide settings-profile-name-row">
          <div className="settings-profile-name-label">
            <AvatarIconField avatar={avatar} />
            <div className="ui-copy-stack">
              <label htmlFor="assistant-name-input">
                <strong>{t('settings.assistant_name')}</strong>
              </label>
              <small id="assistant-name-hint">{t('settings.assistant_name_hint')}</small>
            </div>
          </div>
          <CommitTextInput
            id="assistant-name-input"
            aria-describedby="assistant-name-hint"
            className="ui-form-control"
            type="text"
            value={assistant.name}
            onCommit={(name) => void onProfileChange({ assistant: { name } })}
          />
        </div>
        <label className="ui-form-row ui-form-row-wide" htmlFor="assistant-role-input">
          <span>
            <strong>{t('settings.assistant_role')}</strong>
            <small>{t('settings.assistant_role_hint')}</small>
          </span>
          <CommitTextarea
            id="assistant-role-input"
            className={textareaClass}
            data-max-height="none"
            rows={UI_TEXTAREA_ROWS_COMPACT}
            value={assistant.role}
            onCommit={(role) => void onProfileChange({ assistant: { role } })}
          />
        </label>
      </SettingsGroup>
    </div>
  )
}
