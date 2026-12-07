import { useEffect, useState } from 'react'
import type { TFunction } from 'i18next'
import type { AppAvatar } from '@shared/types'
import { notice } from '../notice'

export function usePersonaAvatarState({ t }: { t: TFunction }) {
  const [avatar, setAvatar] = useState<AppAvatar | null>(null)
  useEffect(() => {
    let cancelled = false
    let changed = false
    const unsubscribe = window.gale.files.onAvatarChanged(next => {
      changed = true
      if (!cancelled) setAvatar(next)
    })

    async function loadAvatar(): Promise<void> {
      try {
        const avatarSnapshot = await window.gale.files.getAvatar()
        if (!cancelled && !changed) setAvatar(avatarSnapshot)
      } catch {
        if (!cancelled && !changed) notice.error(t('chat.failed_load_app'))
      }
    }

    void loadAvatar()
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [t])

  return { avatar }
}
