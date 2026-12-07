import { imageDimensionsFromData } from 'image-dimensions'
import { bmpImageDimensions } from '@shared/imageDimensions'
import { maxIconSvgBytes } from '@shared/iconImage'
import { maxImageDimension, maxImagePixels } from '@shared/imageLimits'
import type { ImageCrop } from '@shared/iconImageEdit'
export type { ImageCrop } from '@shared/iconImageEdit'

export interface IconImageSource {
  data: string
  width: number
  height: number
  vector: boolean
  path?: string
}

export const iconImageAccept = '.svg,.png,.jpg,.jpeg,.webp,.gif,.bmp'
const mimeTypes: Record<string, string> = {
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp'
}

export async function readIconImage(file: File): Promise<IconImageSource> {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
  const mime = mimeTypes[extension]
  if (!mime) throw new Error('unsupported_type')
  if (!file.size || file.size > (extension === 'svg' ? maxIconSvgBytes : 50 * 1024 * 1024)) throw new Error('too_large')
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('read_failed'))
    reader.onload = () => resolve(`data:${mime};base64,${String(reader.result).split(',')[1]}`)
    reader.readAsDataURL(file)
  })
  if (extension !== 'svg') {
    const bytes = Uint8Array.from(atob(data.split(',')[1]), char => char.charCodeAt(0))
    const dimensions = bmpImageDimensions(bytes) ?? imageDimensionsFromData(bytes)
    if (!dimensions || !dimensions.width || !dimensions.height) throw new Error('invalid')
    if (dimensions.width > maxImageDimension || dimensions.height > maxImageDimension || dimensions.width * dimensions.height > maxImagePixels) throw new Error('too_large')
  }
  return decodeIconImage(data, extension === 'svg', window.gale.files.getPathForFile(file) || undefined)
}

export async function decodeIconImage(data: string, vector: boolean, path?: string): Promise<IconImageSource> {
  // SVG is decoded only as an image, never inserted as document markup.
  const image = new Image()
  image.src = data
  await image.decode()
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('invalid')
  return { data, width: image.naturalWidth, height: image.naturalHeight, vector, path }
}

export async function restoreIconImage(path: string): Promise<IconImageSource> {
  const source = await window.gale.files.readIconImageSource(path)
  return decodeIconImage(source.data, source.vector, source.path)
}

/** Percentages refer to the rotated source. Only the bounded output allocates a canvas. */
export async function exportIconImage(source: IconImageSource, crop: ImageCrop, rotation: number, maxSize: number): Promise<string> {
  if (!Number.isInteger(maxSize) || maxSize < 1 || maxSize > 4096) throw new Error('Invalid icon output size.')
  if (source.vector) throw new Error('SVG icons must retain their vector content.')
  const image = new Image()
  image.src = source.data
  await image.decode()
  const rotated = rotation % 180 !== 0
  const width = rotated ? source.height : source.width
  const height = rotated ? source.width : source.height
  const cropWidth = crop.width / 100 * width
  const cropHeight = crop.height / 100 * height
  if (!(cropWidth > 0 && cropHeight > 0)) throw new Error('Invalid crop size.')
  const side = Math.max(1, Math.min(maxSize, Math.round(Math.min(cropWidth, cropHeight))))
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = side
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas is unavailable.')
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  context.scale(side / cropWidth, side / cropHeight)
  context.translate(-crop.x / 100 * width, -crop.y / 100 * height)
  context.translate(width / 2, height / 2)
  context.rotate(rotation * Math.PI / 180)
  context.drawImage(image, -source.width / 2, -source.height / 2, source.width, source.height)
  return canvas.toDataURL('image/png')
}
