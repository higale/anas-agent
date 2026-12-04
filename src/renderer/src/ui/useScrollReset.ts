import { useLayoutEffect, useRef } from 'react'

/** Reset for a different view identity, preserving position through saves and refreshes. */
export function useScrollReset(viewKey: string | undefined) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = 0
  }, [viewKey])
  return ref
}
