import { createContext, useContext } from 'react'
import { Bot } from 'lucide-react'
import { resourceIconCatalog } from '@shared/iconChoice'
import { IconPreview } from '../icons/IconPreview'
import { ExpertIcon } from '../ExpertIcon'

export const ResourceIcons = createContext(resourceIconCatalog({}))

export function ResourceActivityIcon({ kind, resourceKey, size }: {
  kind: 'subagents' | 'experts'; resourceKey?: string; size: number
}) {
  const icons = useContext(ResourceIcons)
  return <IconPreview value={resourceKey ? icons[kind][resourceKey] : undefined} size={size}
    fallback={kind === 'subagents' ? <Bot size={size} /> : <ExpertIcon size={size} />} />
}
