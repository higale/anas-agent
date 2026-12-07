import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AvatarRequest } from '@shared/iconChoice'
const mocks = vi.hoisted(() => ({ clearAvatarImage: vi.fn(), clearNewAvatarRequest: vi.fn(), getAppConfigSnapshot: vi.fn(), setAvatarImageFromSource: vi.fn(), setAvatarSelection: vi.fn() }))
vi.mock('./config/appConfig', () => ({ assistantNewAvatarKey: 'profile.assistant.new_avatar', clearNewAvatarRequest: mocks.clearNewAvatarRequest, getAppConfigSnapshot: mocks.getAppConfigSnapshot }))
vi.mock('./attachments', () => ({ clearAvatarImage: mocks.clearAvatarImage, setAvatarImageFromSource: mocks.setAvatarImageFromSource, setAvatarSelection: mocks.setAvatarSelection }))
import { consumePendingAvatarUpdate } from './avatarConfigService'
const snapshot = (request: AvatarRequest | null) => ({ settings: { profile: { assistant: { newAvatar: request } } } })
beforeEach(() => { vi.resetAllMocks(); mocks.getAppConfigSnapshot.mockResolvedValue(snapshot(null)); mocks.clearNewAvatarRequest.mockResolvedValue(true) })
describe('one-time avatar requests', () => {
  it.each([{ type: 'image', path: '/pictures/avatar.svg' }, { type: 'emoji', emoji: '🍍' }, { type: 'icon', name: 'pineapple', color: 'green' }, { type: 'default' }] as AvatarRequest[])('applies and clears $type', async request => {
    mocks.getAppConfigSnapshot.mockResolvedValue(snapshot(request))
    await expect(consumePendingAvatarUpdate(request)).resolves.toMatchObject({ applied: true })
    expect(mocks.clearNewAvatarRequest).toHaveBeenCalledWith(request)
    if (request.type === 'image') expect(mocks.setAvatarImageFromSource).toHaveBeenCalledWith(request.path)
    else if (request.type === 'default') expect(mocks.clearAvatarImage).toHaveBeenCalledOnce()
    else expect(mocks.setAvatarSelection).toHaveBeenCalledWith(request)
  })
  it('clears failures and reports the same failure if a refresh consumed the request first', async () => {
    const request = { type: 'image', path: '/broken.png' } as const, error = new Error('Bad image')
    mocks.getAppConfigSnapshot.mockResolvedValueOnce(snapshot(request)).mockResolvedValue(snapshot(null))
    mocks.setAvatarImageFromSource.mockRejectedValue(error)
    await expect(consumePendingAvatarUpdate()).rejects.toBe(error)
    await expect(consumePendingAvatarUpdate(request)).rejects.toBe(error)
    expect(mocks.setAvatarImageFromSource).toHaveBeenCalledOnce()
    expect(mocks.clearNewAvatarRequest).toHaveBeenCalledWith(request)
  })
  it('does not consume a newer request for an older caller', async () => {
    mocks.getAppConfigSnapshot.mockResolvedValue(snapshot({ type: 'emoji', emoji: '🍍' }))
    await expect(consumePendingAvatarUpdate({ type: 'default' })).rejects.toThrow('superseded')
    expect(mocks.clearNewAvatarRequest).not.toHaveBeenCalled()
  })
  it('returns the completed result without repeating a successful update', async () => {
    const request = { type: 'icon', name: 'house' } as const
    mocks.getAppConfigSnapshot.mockResolvedValueOnce(snapshot(request)).mockResolvedValue(snapshot(null))
    await consumePendingAvatarUpdate()
    await expect(consumePendingAvatarUpdate(request)).resolves.toMatchObject({ applied: true })
    expect(mocks.setAvatarSelection).toHaveBeenCalledOnce()
  })
  it('does not report success when clearing the request fails', async () => {
    mocks.getAppConfigSnapshot.mockResolvedValue(snapshot({ type: 'default' }))
    mocks.clearNewAvatarRequest.mockRejectedValue(new Error('Write failed'))
    await expect(consumePendingAvatarUpdate()).rejects.toThrow('Write failed')
  })
})
