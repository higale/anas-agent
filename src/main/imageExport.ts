import type { BrowserWindow } from 'electron'
import { writeFile } from 'node:fs/promises'
import { showModalSaveDialog } from './modalDialog'

const extensions: Record<string, string> = {
  png: 'png', jpeg: 'jpg', jpg: 'jpg', gif: 'gif', webp: 'webp', avif: 'avif',
  bmp: 'bmp', 'x-ms-bmp': 'bmp', tiff: 'tiff', 'svg+xml': 'svg', apng: 'apng',
  'x-icon': 'ico', 'vnd.microsoft.icon': 'ico', heic: 'heic', heif: 'heif', jxl: 'jxl'
}

/** Export inline image bytes unchanged; the native dialog owns the destination. */
export async function saveImage(parent: BrowserWindow | undefined, dataUri: unknown): Promise<string | null> {
  if (typeof dataUri !== 'string') throw new Error('Invalid image data.')
  const comma = dataUri.indexOf(',')
  if (comma < 0 || comma > 1024) throw new Error('Invalid image data URI.')
  const header = /^data:image\/([a-z0-9.+-]+)(?:;[^;,=]+=[^;,]*)*;base64$/i.exec(dataUri.slice(0, comma))
  if (!header) throw new Error('A Base64 image is required.')
  const encoded = decodeURIComponent(dataUri.slice(comma + 1)).replace(/[ \t\r\n\f]/g, '')
  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
    || encoded.length % 4 === 1 || encoded.includes('=') && encoded.length % 4 !== 0) throw new Error('Invalid Base64 image data.')
  const bytes = Buffer.from(encoded, 'base64')
  const subtype = header[1].toLowerCase()
  const extension = Object.hasOwn(extensions, subtype) ? extensions[subtype] : 'img'
  const result = await showModalSaveDialog(parent, {
    defaultPath: `image.${extension}`,
    filters: [{ name: header[1].toUpperCase(), extensions: [extension] }]
  })
  if (result.canceled || !result.filePath) return null
  await writeFile(result.filePath, bytes)
  return result.filePath
}
