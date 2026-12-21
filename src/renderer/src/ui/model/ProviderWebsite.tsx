import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { ExternalLink } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { notice } from '../notice'

export function ProviderWebsite({ website, menuItem }: { website: string; menuItem?: boolean }) {
  const { t } = useTranslation()
  const label = t('settings.provider_website')
  function openWebsite(): void {
    void window.gale.app.openExternalUrl(website).catch(() => notice.error(t('chat.failed_open_link')))
  }

  if (menuItem) {
    return (
      <>
        <DropdownMenu.Separator className="ui-menu-separator" />
        <DropdownMenu.Item className="ui-menu-item ui-menu-item-row" data-tooltip={website} onSelect={openWebsite}>
          <span>{label}</span>
          <ExternalLink className="model-template-chevron" aria-hidden="true" size={14} />
        </DropdownMenu.Item>
      </>
    )
  }
  return <button type="button" className="ui-link-button ui-text-link" data-tooltip={website} onClick={openWebsite}>{label}</button>
}
