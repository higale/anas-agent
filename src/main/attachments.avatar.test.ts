import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const mocks = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }))
vi.mock('electron', () => ({ app: {}, nativeImage: {}, protocol: {} }))
vi.mock('./config/appConfig', () => ({ getAppSettings: mocks.read, writeAvatarChoice: mocks.write }))
import { clearAvatarImage, onAvatarChanged, setAvatarImageFromSource, setAvatarSelection } from './attachments'
beforeEach(() => { vi.resetAllMocks(); mocks.read.mockResolvedValue({ profile: { assistant: { iconChoice: { type: 'emoji', emoji: '🍍' } } } }) })
describe('final avatar commit', () => {
  it('imports tool SVG content without source metadata or custom transforms', async () => {
    const root = await mkdtemp(join(tmpdir(), 'anas-avatar-tool-svg-'))
    try {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"/>'
      const path = join(root, 'source.svg')
      await writeFile(path, svg)
      await setAvatarImageFromSource(path)
      expect(mocks.write).toHaveBeenCalledWith({ type: 'image', data: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` })
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it('notifies observers only after committing the shared choice', async () => {
    const listener = vi.fn(), dispose = onAvatarChanged(listener)
    try {
      const next = await setAvatarSelection({ type: 'emoji', emoji: '🍍' })
      expect(mocks.write).toHaveBeenCalledWith({ type: 'emoji', emoji: '🍍' })
      expect(listener).toHaveBeenCalledWith(next)
      expect(mocks.write.mock.invocationCallOrder[0]).toBeLessThan(listener.mock.invocationCallOrder[0])
    } finally { dispose() }
  })
  it('rejects invalid selections without writing', async () => {
    await expect(setAvatarSelection({ type: 'icon', name: 'nonexistent' })).rejects.toThrow('icon name')
    expect(mocks.write).not.toHaveBeenCalled()
  })
  it('checks the pixel budget from the actual source bytes before decoding or writing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'anas-avatar-source-test-'))
    try {
      const png = Buffer.alloc(33)
      Buffer.from([137,80,78,71,13,10,26,10]).copy(png)
      png.writeUInt32BE(13, 8); png.write('IHDR', 12)
      png.writeUInt32BE(100_000, 16); png.writeUInt32BE(100_000, 20)
      const path = join(root, 'oversized.png')
      await writeFile(path, png)
      await expect(setAvatarImageFromSource(path)).rejects.toThrow('pixel budget')
      expect(mocks.write).not.toHaveBeenCalled()
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it('does not notify on failure and permits a later successful commit', async () => {
    const listener = vi.fn(), dispose = onAvatarChanged(listener)
    mocks.write.mockRejectedValueOnce(new Error('disk full'))
    try {
      await expect(setAvatarSelection({ type: 'emoji', emoji: '🍍' })).rejects.toThrow('disk full')
      expect(listener).not.toHaveBeenCalled()
      await clearAvatarImage()
      expect(mocks.write).toHaveBeenLastCalledWith(undefined)
      expect(listener).toHaveBeenCalledOnce()
    } finally { dispose() }
  })
})
