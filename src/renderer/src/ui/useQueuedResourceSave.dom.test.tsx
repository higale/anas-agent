import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useQueuedResourceSave } from './useQueuedAutosave'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(yes => { resolve = yes })
  return { promise, resolve }
}

describe('independent resource saves', () => {
  it('keeps a failed draft while saving another resource and retries only the failed one', async () => {
    const persist = vi.fn(async (id: string, value: number) => {
      if (id === 'a' && persist.mock.calls.length === 1) throw new Error('Resource unavailable')
      return value
    })
    const onSaved = vi.fn(), onSettled = vi.fn()
    const { result } = renderHook(() => useQueuedResourceSave({ merge: (_previous, update: number) => update, persist, onSaved, onSettled }))
    await act(async () => result.current.save({ a: 1, b: 2 }))
    expect(onSaved).toHaveBeenCalledExactlyOnceWith('b', 2, 2)
    expect(result.current.draft).toEqual({ a: 1 })
    expect(onSettled).toHaveBeenLastCalledWith({ a: 1 }, expect.any(Function), { a: expect.any(Error) })
    await act(async () => onSettled.mock.lastCall![1]())
    await act(async () => result.current.waitForIdle())
    expect(persist.mock.calls).toEqual([['a', 1], ['b', 2], ['a', 1]])
    expect(result.current.draft).toBeUndefined()
    expect(onSettled).toHaveBeenLastCalledWith(undefined, expect.any(Function), {})
  })

  it('retains a newer draft while another resource finishes and does not replay the acknowledged resource', async () => {
    const second = deferred<number>(), latest = deferred<number>()
    const persist = vi.fn(async (id: string, value: number) => {
      if (id === 'a' && value === 1) throw new Error('First version failed')
      return id === 'b' ? second.promise : latest.promise
    })
    const onSaved = vi.fn(), onSettled = vi.fn()
    const { result } = renderHook(() => useQueuedResourceSave({ merge: (_previous, update: number) => update, persist, onSaved, onSettled }))
    act(() => { void result.current.save({ a: 1, b: 2 }) })
    await waitFor(() => expect(persist).toHaveBeenCalledWith('b', 2))
    act(() => { void result.current.save({ a: 3 }) })
    await act(async () => second.resolve(2))
    await waitFor(() => expect(persist).toHaveBeenCalledWith('a', 3))
    expect(result.current.draft).toEqual({ a: 3 })
    expect(onSettled).not.toHaveBeenCalled()
    await act(async () => latest.resolve(3))
    await act(async () => result.current.waitForIdle())
    expect(persist.mock.calls).toEqual([['a', 1], ['b', 2], ['a', 3]])
    expect(result.current.draft).toBeUndefined()
  })

  it('keeps a draft when its acknowledgement conflicts and continues independent writes', async () => {
    const conflict = new Error('A newer definition was received')
    const persist = vi.fn(async (_id: string, value: number) => value)
    const onSaved = vi.fn((id: string) => { if (id === 'a') throw conflict })
    const onSettled = vi.fn()
    const { result } = renderHook(() => useQueuedResourceSave({ merge: (_previous, update: number) => update, persist, onSaved, onSettled }))
    await act(async () => result.current.save({ a: 1, b: 2 }))
    expect(onSaved.mock.calls).toEqual([['a', 1, 1], ['b', 2, 2]])
    expect(result.current.draft).toEqual({ a: 1 })
    expect(onSettled).toHaveBeenLastCalledWith({ a: 1 }, expect.any(Function), { a: conflict })
  })
})
