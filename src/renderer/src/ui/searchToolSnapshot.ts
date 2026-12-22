import { useSyncExternalStore } from 'react'
import type { SearchToolSnapshot } from '@shared/searchTools'

// The expert editor stays mounted while other settings pages edit the same engines.
const listeners = new Set<() => void>()
let current: SearchToolSnapshot | 'failed' | undefined
let revision = 0

export function publishSearchTools(snapshot: SearchToolSnapshot | 'failed' | undefined) {
  revision++
  current = listeners.size ? snapshot : undefined
  for (const notify of listeners) notify()
}

export async function refreshSearchTools() {
  if (!listeners.size) return
  const request = ++revision
  try {
    const snapshot = await window.gale.config.getSearchTools()
    if (revision !== request) return
    publishSearchTools(snapshot)
    return snapshot
  } catch {
    if (revision === request) publishSearchTools('failed')
  }
}

function subscribe(notify: () => void) {
  listeners.add(notify)
  if (listeners.size === 1) void refreshSearchTools()
  return () => {
    listeners.delete(notify)
    if (!listeners.size) publishSearchTools(undefined)
  }
}

export function useSearchToolSnapshot() {
  return useSyncExternalStore(subscribe, () => current)
}
