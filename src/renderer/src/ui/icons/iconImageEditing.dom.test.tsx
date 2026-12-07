import { describe, expect, it, vi } from 'vitest'
import { readIconImage } from './iconImageEditing'

describe('shared image import limits', () => {
  it('rejects oversized pixel dimensions before decoding', async () => {
    const bytes = new Uint8Array(33)
    bytes.set([137,80,78,71,13,10,26,10])
    const view = new DataView(bytes.buffer)
    view.setUint32(8, 13); bytes.set([73,72,68,82], 12)
    view.setUint32(16, 100_000); view.setUint32(20, 100_000)
    const decode = vi.fn()
    vi.stubGlobal('Image', class { decode = decode })
    try {
      await expect(readIconImage(new File([bytes], 'large.png'))).rejects.toThrow('too_large')
      expect(decode).not.toHaveBeenCalled()
    } finally { vi.unstubAllGlobals() }
  })
})
