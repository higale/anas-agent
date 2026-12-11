import { StrictMode } from 'react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useResourceCatalogs } from './useResourceCatalogs'

afterEach(cleanup)
const owner = (id: string, key = '1', scope = `/packages/${id}`) => ({ id, scope, key })
function deferred() {
  let resolve!: (value: string) => void, reject!: (error: Error) => void
  const promise = new Promise<string>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

it('publishes healthy owners immediately and retries only the failed owner', async () => {
  const slow = deferred(), broken = deferred()
  const load = vi.fn((id: string) => id === 'slow' ? slow.promise : id === 'broken' ? broken.promise : Promise.resolve('healthy'))
  const { result } = renderHook(() => useResourceCatalogs([owner('slow'), owner('healthy'), owner('broken')], load))
  await waitFor(() => expect(result.current.get('healthy')).toMatchObject({ value: 'healthy', stale: false }))
  expect(result.current.get('slow').pending).toBe(true)
  await act(async () => broken.reject(new Error('offline')))
  expect(result.current.get('broken')).toMatchObject({ failed: true, error: 'Error: offline' })
  load.mockImplementation(async id => id === 'broken' ? 'recovered' : slow.promise)
  act(() => result.current.get('broken').retry())
  await waitFor(() => expect(result.current.get('broken')).toMatchObject({ value: 'recovered', stale: false }))
  expect(load.mock.calls.map(([id]) => id)).toEqual(['slow', 'healthy', 'broken', 'broken'])
  await act(async () => slow.resolve('finished'))
  expect(result.current.get('slow').value).toBe('finished')
})

it('discards replaced requests, clears removed owners, and keeps refresh values inert', async () => {
  const first = deferred(), refresh = deferred(), moved = deferred()
  const load = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce('initial').mockReturnValueOnce(refresh.promise).mockReturnValueOnce(moved.promise)
  const { result, rerender } = renderHook(({ owners }) => useResourceCatalogs<string>(owners, load), { initialProps: { owners: [owner('a')] } })
  rerender({ owners: [owner('a', '2')] })
  await waitFor(() => expect(result.current.get('a').value).toBe('initial'))
  await act(async () => first.resolve('obsolete'))
  expect(result.current.get('a').value).toBe('initial')
  rerender({ owners: [owner('a', '3')] })
  expect(result.current.get('a')).toMatchObject({ value: 'initial', stale: true })
  rerender({ owners: [owner('a', '3', '/moved')] })
  expect(result.current.get('a')).toMatchObject({ value: undefined, pending: true })
  await act(async () => refresh.reject(new Error('old location')))
  expect(result.current.get('a').error).toBeUndefined()
  rerender({ owners: [] })
  await act(async () => moved.resolve('removed'))
  expect(result.current.get('a')).toMatchObject({ value: undefined, stale: false })
  load.mockResolvedValue('readded')
  rerender({ owners: [owner('a')] })
  await waitFor(() => expect(result.current.get('a').value).toBe('readded'))
})

it('survives StrictMode effect restarts and ignores results after unmount', async () => {
  const first = deferred(), second = deferred()
  const load = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const { result, unmount } = renderHook(() => useResourceCatalogs<string>([owner('a')], load), { wrapper: StrictMode })
  await act(async () => second.resolve('current'))
  expect(result.current.get('a').value).toBe('current')
  unmount()
  await act(async () => first.resolve('obsolete'))
})
