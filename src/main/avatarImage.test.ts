import { expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ nativeImage: { createFromBuffer: (bytes: Buffer) => ({ isEmpty: () => bytes.length < 24, getSize: () => ({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }) }) } }))
import { validateAvatarChoice, validateAvatarSvg } from './avatarImage'

it.each(['utf8', 'utf16le', 'utf16be', 'windows-1252'])('preserves valid SVG bytes encoded as %s', encoding => {
  const svg = `<?xml version="1.0" encoding="${encoding.startsWith('utf16') ? 'UTF-16' : encoding === 'utf8' ? 'UTF-8' : encoding}"?><svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><title>café</title></svg>`
  const bytes = encoding.startsWith('utf16') ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(svg, 'utf16le')]) : Buffer.from(svg, encoding === 'windows-1252' ? 'latin1' : 'utf8')
  if (encoding === 'utf16be') bytes.swap16()
  expect(validateAvatarSvg(bytes)).toEqual(bytes)
  const choice = { type: 'image', data: `data:image/svg+xml;base64,${bytes.toString('base64')}` }
  expect(validateAvatarChoice(choice)).toEqual(choice)
})

it.each(['<html/>', '<svg xmlns="http://www.w3.org/2000/svg"><g></svg>'])('rejects invalid SVG %s', svg => {
  expect(() => validateAvatarSvg(Buffer.from(svg))).toThrow()
})

it('accepts final PNG and rejects invalid bytes or non-square output', () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=', 'base64')
  const choice = { type: 'image', data: `data:image/png;base64,${png.toString('base64')}` }
  expect(validateAvatarChoice(choice)).toEqual(choice)
  png.writeUInt32BE(2, 16)
  expect(() => validateAvatarChoice({ ...choice, data: `data:image/png;base64,${png.toString('base64')}` })).toThrow('square')
  expect(() => validateAvatarChoice({ type: 'image', data: 'data:image/png;base64,YQ==' })).toThrow('PNG')
})
