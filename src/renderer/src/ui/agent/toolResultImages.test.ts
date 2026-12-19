import { describe, expect, it } from 'vitest'
import { presentConversationMessage } from '../../../../main/agent/conversationPresentation'
import { decodeExecutionValue, encodeExecutionValue } from '../../../../runtime/executionValue'
import { toolResultImages } from './toolResultImages'

const image = { type: 'image', mimeType: 'image/png', data: 'AA==' }
const src = 'data:image/png;base64,AA=='

describe('tool result images', () => {
  it('keeps every image in return order, including duplicates and more than four images', () => {
    const output = { content: [{ type: 'text', text: 'Screenshot' }, ...Array.from({ length: 6 }, () => image)] }
    const before = JSON.stringify(output)
    expect(toolResultImages(output)).toEqual(Array(6).fill(src))
    expect(JSON.stringify(output)).toBe(before)
  })

  it.each([
    image,
    { type: 'image', source_type: 'base64', mime_type: 'image/png', data: 'AA==' },
    { type: 'image_url', image_url: { url: src } },
    { type: 'image_url', image_url: src },
    { type: 'input_image', image_url: src }
  ])('reads raw and persisted conversation image content: $type', (block) => {
    expect(toolResultImages(block)).toEqual([src])
    const native = { kind: 'tool' as const, resultFor: 'capture', content: [block] }
    const restored = presentConversationMessage(decodeExecutionValue(encodeExecutionValue(native)) as typeof native, 'capture-result')
    expect(toolResultImages(restored.content)).toEqual([src])
  })

  it('reads known content envelopes without treating arbitrary JSON or text as images', () => {
    expect(toolResultImages({ type: 'json', value: { content: [image] } })).toEqual([src])
    for (const output of [null, 'done', JSON.stringify(image), { type: 'text', text: JSON.stringify(image) },
      { metadata: image }, { type: 'image', mimeType: 'image/png' }, { ...image, data: '' }, { ...image, mimeType: 'text/plain' }]) {
      expect(toolResultImages(output)).toEqual([])
    }
  })

  it('keeps previews for model-specific image sources and screenshots', () => {
    expect(toolResultImages([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } },
      { type: 'image', source: { type: 'url', url: 'https://fixture.invalid/image' } },
      { type: 'computer_screenshot', image_url: src }
    ])).toEqual([src, 'https://fixture.invalid/image', src])
  })
})
