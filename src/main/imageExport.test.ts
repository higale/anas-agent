import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { showModalSaveDialog } from './modalDialog'
import { saveImage } from './imageExport'

vi.mock('./modalDialog', () => ({ showModalSaveDialog: vi.fn() }))

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'anas-image-export-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

describe('inline image export', () => {
  it.each([
    ['png', 'png'], ['jpeg', 'jpg'], ['gif', 'gif'], ['webp', 'webp'], ['svg+xml', 'svg'], ['constructor', 'img']
  ])('keeps original %s bytes and offers a .%s filename', async (subtype, extension) => {
    const path = join(root, `图片.${extension}`)
    vi.mocked(showModalSaveDialog).mockResolvedValue({ canceled: false, filePath: path })
    const bytes = subtype === 'png' ? Buffer.from(png, 'base64') : Buffer.from([0, 255, 1, 254, 128, 10])
    const encoded = bytes.toString('base64')
    expect(await saveImage(undefined, `data:image/${subtype};base64,${encoded}`)).toBe(path)
    expect(await readFile(path)).toEqual(bytes)
    expect(showModalSaveDialog).toHaveBeenCalledWith(undefined, expect.objectContaining({
      defaultPath: `image.${extension}`, filters: [expect.objectContaining({ extensions: [extension] })]
    }))
  })

  it('accepts wrapped and unpadded Base64 without altering the decoded image', async () => {
    const path = join(root, 'wrapped.png')
    vi.mocked(showModalSaveDialog).mockResolvedValue({ canceled: false, filePath: path })
    await saveImage(undefined, `data:image/png;charset=utf-8;base64,\n${png.slice(0, 20)}\r\n${png.slice(20).replace(/=+$/, '')} `)
    expect(await readFile(path)).toEqual(Buffer.from(png, 'base64'))
  })

  it('saves percent-encoded Base64 data URLs with the same bytes as their preview', async () => {
    const path = join(root, 'encoded.png')
    vi.mocked(showModalSaveDialog).mockResolvedValue({ canceled: false, filePath: path })
    await saveImage(undefined, `data:image/png;base64,${encodeURIComponent(png)}`)
    expect(await readFile(path)).toEqual(Buffer.from(png, 'base64'))
  })

  it.each([null, '', 'https://example.com/image.png', 'data:text/plain;base64,YQ==',
    'data:image/png;base64,', 'data:image/png;base64,?', 'data:image/png;base64,A', 'data:image/png;base64,AA=', 'data:image/png;base64,AA===',
    'data:image/png;base64,%ZZ', 'data:image/png;base64,YQ%253D%253D'])('rejects invalid input before selecting a destination: %s', async input => {
    await expect(saveImage(undefined, input)).rejects.toThrow()
    expect(showModalSaveDialog).not.toHaveBeenCalled()
    expect(await readdir(root)).toEqual([])
  })

  it('exports large tool images without applying attachment preview limits', async () => {
    const path = join(root, 'large.png')
    const bytes = Buffer.alloc(26 * 1024 * 1024, 123)
    vi.mocked(showModalSaveDialog).mockResolvedValue({ canceled: false, filePath: path })
    expect(await saveImage(undefined, `data:image/png;base64,${bytes.toString('base64')}`)).toBe(path)
    expect((await readFile(path)).equals(bytes)).toBe(true)
  })

  it('does not write when the save dialog is cancelled', async () => {
    vi.mocked(showModalSaveDialog).mockResolvedValue({ canceled: true, filePath: join(root, 'cancelled.png') })
    expect(await saveImage(undefined, `data:image/png;base64,${png}`)).toBeNull()
    expect(await readdir(root)).toEqual([])
  })

  it('reports a write failure instead of returning a saved path', async () => {
    vi.mocked(showModalSaveDialog).mockResolvedValue({ canceled: false, filePath: join(root, 'missing', 'image.png') })
    await expect(saveImage(undefined, `data:image/png;base64,${png}`)).rejects.toThrow()
    expect(await readdir(root)).toEqual([])
  })
})
