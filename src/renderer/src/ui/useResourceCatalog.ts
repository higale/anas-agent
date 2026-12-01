import { useEffect, useEffectEvent, useState } from 'react'

/** Keep one owner's last catalog visible during refresh, but never make stale entries selectable. */
export function useResourceCatalog<T>(scope: string, key: string, load: () => Promise<T>, onError?: (reason: unknown) => void) {
  const [catalog, setCatalog] = useState<{ scope: string; key: string; value?: T; pending: boolean; failed?: boolean; error?: unknown }>()
  const [revision, setRevision] = useState(0)
  const read = useEffectEvent(load)
  const report = useEffectEvent((reason: unknown) => onError?.(reason))
  useEffect(() => {
    if (!scope) { setCatalog(undefined); return }
    let active = true
    setCatalog(current => ({ scope, key, pending: true, value: current?.scope === scope ? current.value : undefined }))
    void read().then(value => {
      if (active) setCatalog({ scope, key, value, pending: false })
    }).catch(reason => {
      if (!active) return
      setCatalog(current => ({ scope, key, value: current?.scope === scope ? current.value : undefined, pending: false, failed: true, error: reason }))
      report(reason)
    })
    return () => { active = false }
  }, [scope, key, revision])
  const current = Boolean(scope && catalog?.scope === scope)
  const pending = Boolean(scope && (!current || catalog?.key !== key || catalog.pending))
  const failed = Boolean(current && catalog?.key === key && catalog.failed)
  return { value: current ? catalog?.value : undefined, pending, failed, error: failed ? catalog?.error : undefined, stale: pending || failed,
    retry: () => setRevision(current => current + 1) }
}
