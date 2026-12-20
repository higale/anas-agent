import { Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { findModelTemplateIcon } from '@shared/modelTemplates'
import { iconChoiceFromFields, iconFieldsFromChoice, type IconFields } from '@shared/iconAppearance'
import { IconPicker } from '../icons/IconPicker'
import { UI_ICON_SIZE_TINY } from '../uiConstants'
import { ProviderIcon } from './ProviderIcon'

export function ProviderIconField({ value, baseUrl, onChange }: {
  value: IconFields & { name?: string }; baseUrl?: string; onChange(value: IconFields): void
}) {
  const { t } = useTranslation()
  return <div className="provider-icon-field ui-corner-host ui-hover-reveal">
    <IconPicker value={iconChoiceFromFields(value)} maxImageSize={128} label={t('settings.provider_icon_edit')}
      className="ui-avatar ui-avatar-lg ui-avatar-contain" onChange={choice => onChange(iconFieldsFromChoice(choice))}>
      <ProviderIcon {...value} size={32} />
    </IconPicker>
    {(iconChoiceFromFields(value) || baseUrl) && <button type="button"
      className="ui-corner-action ui-hover-reveal-target ui-icon-button ui-icon-button-xs ui-button-danger"
      aria-label={t('settings.provider_icon_remove')} data-tooltip={t('settings.provider_icon_remove')}
      onClick={() => onChange(iconFieldsFromChoice(findModelTemplateIcon(baseUrl ?? '', value.name)))}>
      <Trash2 size={UI_ICON_SIZE_TINY} />
    </button>}
  </div>
}
