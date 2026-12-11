import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { errorDetail } from '@shared/recovery'

interface Owner { id: string; scope: string; key: string }
interface Catalog<T> { scope: string; key: string; value?: T; pending: boolean; error?: string }

/** Publish and retry each owner independently; replaced requests cannot update the current catalog. */
export function useResourceCatalogs<T>(owners: readonly Owner[], load: (id: string) => Promise<T>) {
  const [catalogs, setCatalogs] = useState<Record<string, Catalog<T>>>({})
  const [retries, setRetries] = useState<Record<string, number>>({})
  const requests = useRef(new Map<string, Owner>())
  const read = useEffectEvent(load)
  const signature = JSON.stringify(owners.map(owner => ({ ...owner, key: JSON.stringify([owner.key, retries[owner.id] ?? 0]) })))
  useEffect(() => () => { requests.current.clear() }, [])
  useEffect(() => {
    const expected: Owner[] = JSON.parse(signature)
    const active = requests.current
    for (const id of active.keys()) if (!expected.some(owner => owner.id === id)) active.delete(id)
    setCatalogs(current => Object.fromEntries(Object.entries(current).filter(([id]) => active.has(id))))
    for (const owner of expected) {
      const current = active.get(owner.id)
      if (current?.scope === owner.scope && current.key === owner.key) continue
      active.set(owner.id, owner)
      setCatalogs(current => ({ ...current, [owner.id]: { scope: owner.scope, key: owner.key, pending: true,
        value: current[owner.id]?.scope === owner.scope ? current[owner.id].value : undefined } }))
      const publish = (result: { value: T } | { error: string }) => {
        if (active.get(owner.id) !== owner) return
        setCatalogs(current => active.get(owner.id) !== owner ? current : { ...current,
          [owner.id]: { ...current[owner.id], ...result, scope: owner.scope, key: owner.key, pending: false } })
      }
      void (async () => {
        try { publish({ value: await read(owner.id) }) }
        catch (error) { publish({ error: errorDetail(error) }) }
      })()
    }
  }, [signature])
  return {
    get(id: string) {
      const owner = owners.find(owner => owner.id === id), saved = catalogs[id]
      const current = Boolean(owner && saved?.scope === owner.scope)
      const matches = current && saved.key === JSON.stringify([owner!.key, retries[id] ?? 0])
      const pending = Boolean(owner && (!matches || saved.pending))
      const error = matches ? saved.error : undefined
      return { value: current ? saved.value : undefined, error, pending, failed: error !== undefined, stale: pending || error !== undefined,
        retry: () => setRetries(current => ({ ...current, [id]: (current[id] ?? 0) + 1 })) }
    }
  }
}
