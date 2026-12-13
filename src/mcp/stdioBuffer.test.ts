import { createRequire } from 'node:module'
import { ReadBuffer } from '@modelcontextprotocol/sdk/shared/stdio.js'
import { describe, expect, it, vi } from 'vitest'

const common = createRequire(import.meta.url)('@modelcontextprotocol/sdk/shared/stdio.js') as typeof import('@modelcontextprotocol/sdk/shared/stdio.js')
const message = (value: string) => ({ jsonrpc: '2.0', id: 1, result: { value } })
const line = (value: string) => Buffer.from(JSON.stringify(message(value)) + '\r\n')

describe.each([['ESM', ReadBuffer], ['CommonJS', common.ReadBuffer]] as const)('MCP stdio %s', (_, Reader) => {
  it('bounds copying and scanning by the input size when a line arrives in fragments', () => {
    const reader = new Reader()
    const text = 'A'.repeat(512 * 1024)
    const input = line(text)
    // Measure byte traffic, independent of CPU speed and event-loop scheduling.
    const copies = vi.spyOn(Buffer, 'concat')
    const scans = vi.spyOn(Buffer.prototype, 'indexOf')
    try {
      let result
      for (let offset = 0; offset < input.length; offset += 4096) {
        reader.append(input.subarray(offset, offset + 4096))
        result = reader.readMessage()
      }
      const copied = copies.mock.calls.reduce((total, [parts]) => total + parts.reduce((n, part) => n + part.length, 0), 0)
      const scanned = scans.mock.calls.reduce((total, [, start], i) =>
        total + scans.mock.contexts[i].length - (typeof start === 'number' ? start : 0), 0)
      expect(result).toEqual(message(text))
      expect(copied).toBeLessThanOrEqual(4 * input.length)
      expect(scanned).toBeLessThanOrEqual(4 * input.length)
    } finally {
      scans.mockRestore()
      copies.mockRestore()
    }
  })

  it('preserves split UTF-8 and CRLF, queued lines and the partial tail after invalid JSON', () => {
    const reader = new Reader()
    const text = 'a'.repeat(16000) + '截图🍍'
    const first = line(text)
    const split = first.indexOf('🍍') + 1
    reader.append(first.subarray(0, split))
    expect(reader.readMessage()).toBeNull()
    reader.append(first.subarray(split, -1))
    expect(reader.readMessage()).toBeNull()
    reader.append(Buffer.from('\ninvalid\n'))
    reader.append(line('next'))
    const tail = line('尾部')
    reader.append(tail.subarray(0, -4))
    expect(reader.readMessage()).toEqual(message(text))
    expect(() => reader.readMessage()).toThrow()
    expect(reader.readMessage()).toEqual(message('next'))
    expect(reader.readMessage()).toBeNull()
    for (const byte of tail.subarray(-4)) reader.append(Buffer.from([byte]))
    expect(reader.readMessage()).toEqual(message('尾部'))
    expect(reader.readMessage()).toBeNull()
  })

  it('counts only unread bytes, accepts the exact limit and discards all fragments on overflow or clear', () => {
    const full = line('x'.repeat(20000))
    const reader = new Reader({ maxBufferSize: full.length })
    reader.append(Buffer.concat([line('one'), full.subarray(0, 10000)]))
    expect(reader.readMessage()).toEqual(message('one'))
    reader.append(full.subarray(10000))
    expect(reader.readMessage()).toEqual(message('x'.repeat(20000)))
    for (const overflow of [true, false]) {
      reader.append(full.subarray(0, 10000))
      reader.append(full.subarray(10000, -1))
      expect(reader.readMessage()).toBeNull()
      if (overflow) expect(() => reader.append(Buffer.from('ab'))).toThrow(/maximum size/)
      else reader.clear()
      reader.append(line('recovered'))
      expect(reader.readMessage()).toEqual(message('recovered'))
    }
  })
})
