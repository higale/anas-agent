import { ServerCog } from 'lucide-react'
import { iconChoiceFromFields, type IconFields } from '@shared/iconAppearance'
import { IconPreview } from '../icons/IconPreview'
export function ProviderIcon({ size = 18, ...value }: IconFields & { size?: number }) {
  return iconChoiceFromFields(value) ? <IconPreview {...value} size={size} /> : <ServerCog className="provider-icon" size={size} />
}
