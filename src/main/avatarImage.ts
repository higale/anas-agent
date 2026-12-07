import { DOMParser } from '@xmldom/xmldom'
import { nativeImage } from 'electron'
import { decodeSvgText, isSvgIcon, maxIconSvgBytes } from '@shared/iconImage'
import { requireIconChoice } from '@shared/iconChoice'
import type { IconChoice } from '@shared/iconAppearance'

export function validateAvatarPng(bytes: Uint8Array): Buffer {
  const png = Buffer.from(bytes)
  if (!png.length || png.length > 8 * 1024 * 1024) throw new Error('Avatar PNG must be between 1 byte and 8 MB.')
  if (png.length < 24 || !png.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    || png.readUInt32BE(8) !== 13 || png.toString('ascii',12,16) !== 'IHDR') throw new Error('Avatar must be a valid PNG image.')
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20)
  if (!width || width !== height || width > 1024) throw new Error('Avatar image must be square and no larger than 1024 pixels.')
  const image = nativeImage.createFromBuffer(png)
  if (image.isEmpty() || image.getSize().width !== width || image.getSize().height !== height) throw new Error('Avatar image could not be decoded.')
  return png
}

export function validateAvatarSvg(bytes: Uint8Array): Buffer {
  const svg = Buffer.from(bytes)
  if (!svg.length || svg.length > maxIconSvgBytes) throw new Error('Avatar SVG must be between 1 byte and 1 MB.')
  const document = new DOMParser({ onError: (_level, message) => { throw new Error(message) } })
    .parseFromString(decodeSvgText(svg), 'image/svg+xml')
  if (document.documentElement?.localName !== 'svg' || document.documentElement.namespaceURI !== 'http://www.w3.org/2000/svg') {
    throw new Error('Avatar must be a valid SVG image.')
  }
  return svg
}

export function validateAvatarChoice(value: unknown): IconChoice {
  const choice = requireIconChoice(value)
  if (choice.type === 'image') {
    const bytes = Buffer.from(choice.data.split(',')[1], 'base64')
    const validate = isSvgIcon(choice.data) ? validateAvatarSvg : validateAvatarPng
    validate(bytes)
  }
  return choice
}
