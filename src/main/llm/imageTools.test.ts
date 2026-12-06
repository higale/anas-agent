import { mkdtemp, rm, writeFile, truncate, readFile } from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { imageToolDefinitions } from './imageTools'
import { invokeCapability } from '../../runtime/toolInvocation'

vi.mock('node:fs/promises', async importOriginal => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return { ...original, stat: vi.fn(original.stat), open: vi.fn(original.open) }
})
const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const webp = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64')
let root: string
beforeEach(async () => {
  vi.mocked(fs.stat).mockReset().mockImplementation(actual.stat)
  vi.mocked(fs.open).mockReset().mockImplementation(actual.open)
  root = await mkdtemp(join(tmpdir(), 'anas-image-tools-'))
  await writeFile(join(root, '图.png'), png)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

function reportFileSize(path: string, size: number) {
  vi.mocked(fs.stat).mockImplementation(async requested => {
    const info = await actual.stat(requested)
    return String(requested) === path ? Object.assign(Object.create(info), { size }) : info
  })
}
const invoke = async (name: string, args: Record<string, unknown>, signal?: AbortSignal) => {
  const tool = imageToolDefinitions({ primaryFolder: root, signal }).find((tool) => tool.name === name)!
  const result = await invokeCapability(tool, args, { callId: 'image-call', signal })
  if (!Array.isArray(result.content)) throw new Error('Expected image tool content blocks')
  return { ...result, content: result.content }
}

it('returns original image blocks, with labels and per-file errors in input order', async () => {
  await writeFile(join(root, 'text.txt'), 'not an image')
  const result = await invoke('view_multiple_images', { paths: ['missing.png', '图.png', 'text.txt', '图.png'] })
  expect(result.content.map((block: any) => block.type)).toEqual(['text', 'text', 'image', 'text', 'text', 'image'])
  expect(result.content[0]).toEqual({ type: 'text', text: expect.stringContaining(`${join(root, 'missing.png')}: `) })
  expect(result.content[0].text).toContain('ENOENT')
  expect(result.content[1]).toEqual({ type: 'text', text: join(root, '图.png') })
  expect(result.content[2]).toEqual({ type: 'image', mimeType: 'image/png', data: png.toString('base64') })
  expect(result.content[3]).toEqual({ type: 'text', text: expect.stringContaining(`${join(root, 'text.txt')}: `) })
  expect(result.content[3].text).toContain('supported image formats')
  expect(result.content.slice(4)).toEqual(result.content.slice(1, 3))
  expect(result.status).toBe('error')
})

it.each([
  ['image/png', png], ['image/webp', webp]
])('returns only the original %s image block, identifying its format from content', async (mimeType, bytes) => {
  await writeFile(join(root, 'image.bin'), bytes)
  const result = await invoke('view_image', { path: 'image.bin' })
  expect(result.content).toEqual([{ type: 'image', mimeType, data: bytes.toString('base64') }])
  expect(result.status).toBe('success')
})

it('keeps the path label when the batch tool receives just one image', async () => {
  const result = await invoke('view_multiple_images', { paths: ['图.png'] })
  expect(result.content).toEqual([
    { type: 'text', text: join(root, '图.png') },
    { type: 'image', mimeType: 'image/png', data: png.toString('base64') }
  ])
  expect(result.status).toBe('success')
})

it('rejects empty, excessive and non-file input and invalid batch sizes', async () => {
  await writeFile(join(root, 'empty.png'), '')
  await writeFile(join(root, 'large.png'), png)
  reportFileSize(join(root, 'large.png'), 1024 * 1024 * 1024 + 1)
  for (const path of ['empty.png', 'large.png', '.']) {
    const result = await invoke('view_image', { path })
    expect(result.content).toHaveLength(1)
    expect(result.content[0]).toEqual({ type: 'text', text: expect.stringContaining(`${join(root, path)}: `) })
    expect(result.status).toBe('error')
  }
  await expect(invoke('view_multiple_images', { paths: [] })).rejects.toThrow()
  await expect(invoke('view_multiple_images', { paths: Array(11).fill('图.png') })).rejects.toThrow()
})

it('observes cancellation instead of converting it to a per-file error', async () => {
  const controller = new AbortController()
  controller.abort(new Error('stop images'))
  await expect(invoke('view_multiple_images', { paths: ['图.png'] }, controller.signal)).rejects.toThrow('stop images')
})

it.each([Math.ceil(8.3 * 1024 * 1024), 32 * 1024 * 1024])('returns the original %i-byte image above the former file and batch limits', async size => {
  await truncate(join(root, '图.png'), size)
  const result = await invoke('view_image', { path: '图.png' })
  expect(result.status).toBe('success')
  expect(result.content).toHaveLength(1)
  const image = result.content[0]
  expect(image.type).toBe('image')
  const bytes = Buffer.from(image.data, 'base64')
  expect(bytes.length).toBe(size)
  const hash = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex')
  expect(hash(bytes)).toBe(hash(await readFile(join(root, '图.png'))))
})

it('rejects a batch member before opening it when its reported size exceeds the remaining budget, and continues with smaller files', async () => {
  await truncate(join(root, '图.png'), 32 * 1024 * 1024)
  const large = join(root, 'remaining.png')
  await writeFile(large, png)
  reportFileSize(large, 1024 * 1024 * 1024)
  const open = vi.mocked(fs.open)
  const result = await invoke('view_multiple_images', { paths: ['图.png', 'remaining.png', '图.png'] })
  expect(result.content.filter((block: any) => block.type === 'image')).toHaveLength(2)
  expect(result.content[2].text).toContain(`${large}: `)
  expect(result.content[2].text).toContain('1 GiB')
  expect(open.mock.calls.some(([path]) => String(path) === large)).toBe(false)
  expect(result.status).toBe('error')
})
