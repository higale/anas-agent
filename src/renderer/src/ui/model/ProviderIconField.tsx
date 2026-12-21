import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { findModelTemplateIcon } from '@shared/modelTemplates'
import { iconChoiceFromFields, iconFieldsFromChoice, sameIconChoice, type IconFields } from '@shared/iconAppearance'
import { IconField } from '../icons/IconField'
import { ProviderIcon } from './ProviderIcon'

export function ProviderIconField({ value, baseUrl, onChange }: {
  value: IconFields & { name?: string }; baseUrl?: string; onChange(value: IconFields): void
}) {
  const { t } = useTranslation()
  const current = iconChoiceFromFields(value)
  const defaultIcon = useMemo(() => findModelTemplateIcon(baseUrl ?? '', value.name), [baseUrl, value.name])
  return <IconField
    value={current}
    fallback={<ProviderIcon size={32} />}
    label={t('settings.provider_icon_edit')}
    clearLabel={t('settings.provider_icon_remove')}
    clearable={!sameIconChoice(current, defaultIcon)}
    onChange={choice => onChange(iconFieldsFromChoice(choice ?? defaultIcon))}
  />
}
