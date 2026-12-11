import { Globe } from 'lucide-react'
import { useId } from 'react'
import type { PlatformKey } from '@shared/platformValue'

const badges = {
  win32: 'all', 'win32-x64': 'x64', 'win32-arm64': 'arm',
  darwin: 'all', 'darwin-x64': 'intel', 'darwin-arm64': 'appleSilicon'
} as const

// Draw the small architecture marks as paths so they do not depend on installed fonts.
const badgePaths = {
  all: 'M18 19c-1.3-1.7-2-2.5-3-2.5a2.5 2.5 0 0 0 0 5c1 0 1.7-.8 3-2.5s2-2.5 3-2.5a2.5 2.5 0 0 1 0 5c-1 0-1.7-.8-3-2.5Z',
  x64: 'M16.7 15.8c-2.8 0-3.2 2-3.2 4.2a1.7 1.7 0 1 0 1.7-1.8h-1.5M21.7 22v-6.2l-3.2 4.4h4.1',
  arm: 'm14 22 3.7-6.5 3.8 6.5M15.4 19.6H20',
  intel: 'M15 15.8h5M17.5 15.8V22M15 22h5',
  appleSilicon: 'M13.8 22v-6.3l4 4.1 4-4.1V22'
}

/** System outline with a lower-right architecture mark, shared by platform menus and fields. */
export function PlatformIcon({ platform, size = 20 }: { platform: PlatformKey; size?: number }) {
  const mask = useId()
  if (platform === 'default') return <Globe size={size} aria-hidden="true" />
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <defs><mask id={mask} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
      <rect width="24" height="24" fill="white" stroke="none" />
      <rect x="11.5" y="14" width="12.5" height="10" rx="2" fill="black" stroke="none" />
    </mask></defs>
    <g mask={`url(#${mask})`}>
      {platform.startsWith('win32') ? <path d="m2 4 7.5-1v7H2V4Zm10-1.3 8-1.2V10h-8V2.7ZM2 12.5h7.5v7L2 18.5v-6Zm10 0h8V21l-8-1.2v-7.3Z" />
        : <><path d="M12.2 6.5c-1.4 0-2.1.9-3.3.9s-2-.9-3.4-.8C2.8 6.7 1.5 9 1.5 11.5c0 3.7 2.6 8.3 4.8 8.3 1.2 0 1.5-.7 2.9-.7s1.7.7 2.9.7c1.8 0 3.9-3.4 4.5-4.9-2.6-1.1-2.8-4.7-.2-6.1-1-1.5-2.5-2.3-4.2-2.3Z" />
          <path d="M9 4.9c.1-1.8 1.8-3.4 3.7-3.4.2 1.9-1.5 3.5-3.7 3.4Z" /></>}
    </g>
    <path d={badgePaths[badges[platform]]} />
  </svg>
}
