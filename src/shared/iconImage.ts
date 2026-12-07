export const maxIconSvgBytes = 1024 * 1024

export function isSvgIcon(data: string | undefined): boolean {
  return Boolean(data?.startsWith('data:image/svg+xml;base64,'))
}

export function decodeSvgText(bytes: Uint8Array): string {
  const prefix = String.fromCharCode(...bytes.subarray(0, 200))
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe || bytes[0] === 0x3c && bytes[1] === 0 ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff || bytes[0] === 0 && bytes[1] === 0x3c ? 'utf-16be'
    : /^\s*<\?xml\b[^?]*\bencoding\s*=\s*["']([^"']+)["']/i.exec(prefix)?.[1] ?? 'utf-8'
  return new TextDecoder(encoding, { fatal: true }).decode(bytes)
}

/** Stored icons are self-contained images; an empty value selects the default artwork. */
export function normalizeIconData(value: unknown, path = 'icon_choice.data'): string {
  if (value === undefined || value === '') return ''
  if (typeof value !== 'string') throw new Error(`Config value ${path} must be an image data URL.`)
  const match = /^data:image\/(svg\+xml|png);base64,/.exec(value)
  if (!match) throw new Error(`Config value ${path} must be a Base64 SVG or PNG image.`)
  const encoded = value.slice(match[0].length)
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0
  if (!encoded || encoded.length % 4 !== 0
    || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
    throw new Error(`Config value ${path} must be a valid Base64 image.`)
  }
  if (match[1] === 'svg+xml' && encoded.length / 4 * 3 - padding > maxIconSvgBytes) {
    throw new Error(`Config value ${path} must be an SVG image up to 1 MB.`)
  }
  return value
}
