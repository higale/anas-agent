export interface ImageCrop { x: number; y: number; width: number; height: number }
export interface IconImageTransform { crop: ImageCrop; rotation: number }
export interface IconImageEdit extends IconImageTransform { sourcePath: string }
export interface RawIconImageEdit extends IconImageTransform { source_path: string }
export interface IconImageSourceFile { path: string; data: string; vector: boolean }

export function requireIconImageTransform(value: unknown): IconImageTransform | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Config value image edit must be an object.')
  const item = value as Record<string, unknown>
  if (![0, 90, 180, 270].includes(item.rotation as number)) throw new Error('Config value image rotation is invalid.')
  if (!item.crop || typeof item.crop !== 'object' || Array.isArray(item.crop)) throw new Error('Config value image crop is invalid.')
  const crop = item.crop as Record<string, unknown>
  for (const key of ['x', 'y', 'width', 'height']) {
    if (typeof crop[key] !== 'number' || !Number.isFinite(crop[key])) throw new Error('Config value image crop must contain finite numbers.')
  }
  if ((crop.width as number) <= 0 || (crop.height as number) <= 0) throw new Error('Config value image crop size must be positive.')
  // Percentages may extend beyond the source to represent transparent padding.
  return { rotation: item.rotation as number,
    crop: { x: crop.x as number, y: crop.y as number, width: crop.width as number, height: crop.height as number } }
}

export function requireIconImageEdit(value: unknown): IconImageEdit | undefined {
  const transform = requireIconImageTransform(value)
  if (!transform) return undefined
  const { sourcePath } = value as Record<string, unknown>
  if (typeof sourcePath !== 'string' || sourcePath.length > 32768 || sourcePath.includes('\0')
    || !/^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+|\/)/.test(sourcePath)) throw new Error('Config value image source path must be absolute.')
  return { sourcePath, ...transform }
}

export function requireIconSvgTransform(value: unknown, data: unknown): IconImageTransform | undefined {
  const transform = requireIconImageTransform(value)
  if (transform && (typeof data !== 'string' || !data.startsWith('data:image/svg+xml;base64,'))) {
    throw new Error('Config value SVG transform requires an SVG image.')
  }
  return transform
}

export function iconImageEditFromRaw(value: unknown): IconImageEdit | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Config value image edit must be an object.')
  const item = value as Record<string, unknown>
  return requireIconImageEdit({ sourcePath: item.source_path, crop: item.crop, rotation: item.rotation })
}

export function iconImageEditToRaw(value: unknown): RawIconImageEdit | undefined {
  const edit = requireIconImageEdit(value)
  return edit && { source_path: edit.sourcePath, crop: edit.crop, rotation: edit.rotation }
}
