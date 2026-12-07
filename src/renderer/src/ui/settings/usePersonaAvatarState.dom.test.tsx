import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { TFunction } from 'i18next'
import type { AppAvatar } from '@shared/types'
import { usePersonaAvatarState } from './usePersonaAvatarState'
it('loads the current selection and follows tool or settings updates', async () => {
  let notify: (avatar: AppAvatar) => void = () => undefined
  const unsubscribe = vi.fn(), initial = { icon: { type: 'emoji', emoji: '🍍' }, source: 'custom' } as const
  Object.defineProperty(window, 'gale', { configurable: true, value: { files: { getAvatar: vi.fn().mockResolvedValue(initial), onAvatarChanged: (listener: typeof notify) => { notify = listener; return unsubscribe } } } })
  const t = ((key: string) => key) as TFunction
  const view = renderHook(() => usePersonaAvatarState({ t }))
  await waitFor(() => expect(view.result.current.avatar).toEqual(initial))
  const next = { source: 'custom', icon: { type: 'icon', name: 'heart', color: 'red' } } as const
  act(() => notify(next))
  expect(view.result.current.avatar).toEqual(next)
  view.unmount(); expect(unsubscribe).toHaveBeenCalledOnce()
})

it('keeps an update received while the initial snapshot is pending', async () => {
  let notify!: (avatar: AppAvatar) => void
  let resolve!: (avatar: AppAvatar) => void
  Object.defineProperty(window, 'gale', { configurable: true, value: { files: {
    getAvatar: () => new Promise<AppAvatar>(done => { resolve = done }),
    onAvatarChanged: (listener: typeof notify) => { notify = listener; return vi.fn() }
  } } })
  const t = ((key: string) => key) as TFunction
  const view = renderHook(() => usePersonaAvatarState({ t }))
  const next = { source: 'custom', icon: { type: 'emoji', emoji: '🍍' } } as const
  act(() => notify(next))
  await act(async () => resolve({ source: 'default', icon: { type: 'image', data: 'old' } }))
  expect(view.result.current.avatar).toEqual(next)
})
