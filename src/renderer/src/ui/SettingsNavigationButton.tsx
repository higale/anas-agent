import { ChevronLeft, Settings } from 'lucide-react'
import { useTranslation } from 'react-i18next'

export function SettingsNavigationButton({ back = false, onClick }: { back?: boolean; onClick(): void | Promise<void> }) {
  const { t } = useTranslation()
  const label = t(back ? 'settings.back' : 'settings.title')
  const Icon = back ? ChevronLeft : Settings
  return <button type="button" className="topbar-navigation-button ui-tool-button ui-tool-button-square"
    aria-label={label} data-tooltip={label} onClick={() => void onClick()}><Icon size={18} /></button>
}
