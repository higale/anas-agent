import { createRequire } from 'node:module'

type RenderMetafile = (source: string, destination: string) => boolean
let render: RenderMetafile | undefined
const previewDpi = 96
const maxPixels = 25_000_000
const pixelFormat32bppArgb = 0x26200a

function bindRenderer(): RenderMetafile {
  const ffi = createRequire(import.meta.url)('koffi') as typeof import('koffi').default
  const gdi = ffi.load('gdiplus.dll')
  const startupInput = ffi.struct({
    version: 'uint32', callback: 'void *', suppressBackgroundThread: 'int', suppressExternalCodecs: 'int'
  })
  const start = gdi.func('__stdcall', 'GdiplusStartup', 'int', [ffi.out(ffi.pointer('uintptr_t')), ffi.pointer(startupInput), 'void *'])
  const stop = gdi.func('void __stdcall GdiplusShutdown(uintptr_t)')
  const load = gdi.func('int __stdcall GdipLoadImageFromFile(const char16_t *, _Out_ void **)')
  const width = gdi.func('int __stdcall GdipGetImageWidth(void *, _Out_ uint32 *)')
  const height = gdi.func('int __stdcall GdipGetImageHeight(void *, _Out_ uint32 *)')
  const horizontalDpi = gdi.func('int __stdcall GdipGetImageHorizontalResolution(void *, _Out_ float *)')
  const verticalDpi = gdi.func('int __stdcall GdipGetImageVerticalResolution(void *, _Out_ float *)')
  const createBitmap = gdi.func('int __stdcall GdipCreateBitmapFromScan0(int, int, int, int, void *, _Out_ void **)')
  const setResolution = gdi.func('int __stdcall GdipBitmapSetResolution(void *, float, float)')
  const getGraphics = gdi.func('int __stdcall GdipGetImageGraphicsContext(void *, _Out_ void **)')
  const draw = gdi.func('int __stdcall GdipDrawImageRectI(void *, void *, int, int, int, int)')
  const deleteGraphics = gdi.func('int __stdcall GdipDeleteGraphics(void *)')
  const save = gdi.func('int __stdcall GdipSaveImageToFile(void *, const char16_t *, const void *, void *)')
  const dispose = gdi.func('int __stdcall GdipDisposeImage(void *)')
  // CLSID of the Windows GDI+ PNG encoder.
  const pngEncoder = Buffer.from('06f47c55041ad3119a730000f81ef32e', 'hex')

  return (source, destination) => {
    const token = [0], image = [null], bitmap = [null]
    if (start(token, { version: 1, suppressExternalCodecs: 1 }, null) !== 0) return false
    try {
      if (load(source, image) !== 0) return false
      const w = [0], h = [0]
      if (width(image[0], w) !== 0 || height(image[0], h) !== 0 || !w[0] || !h[0]) return false
      if (!source.toLowerCase().endsWith('.wmf')) {
        return w[0] * h[0] <= maxPixels && save(image[0], destination, pngEncoder, null) === 0
      }

      // Saving WMF directly rasterizes at the screen DPI. Convert the file's
      // logical units to a fixed preview size before allocating the bitmap.
      const x = [0], y = [0], graphics = [null]
      if (horizontalDpi(image[0], x) !== 0 || verticalDpi(image[0], y) !== 0
        || !Number.isFinite(x[0]) || !Number.isFinite(y[0]) || x[0] <= 0 || y[0] <= 0) return false
      const pixelsWide = Math.max(1, Math.round(w[0] * previewDpi / x[0]))
      const pixelsHigh = Math.max(1, Math.round(h[0] * previewDpi / y[0]))
      if (pixelsWide * pixelsHigh > maxPixels
        || createBitmap(pixelsWide, pixelsHigh, 0, pixelFormat32bppArgb, null, bitmap) !== 0
        || setResolution(bitmap[0], previewDpi, previewDpi) !== 0
        || getGraphics(bitmap[0], graphics) !== 0) return false
      try {
        if (draw(graphics[0], image[0], 0, 0, pixelsWide, pixelsHigh) !== 0) return false
      } finally {
        deleteGraphics(graphics[0])
      }
      return save(bitmap[0], destination, pngEncoder, null) === 0
    } finally {
      if (bitmap[0]) dispose(bitmap[0])
      if (image[0]) dispose(image[0])
      stop(token[0])
    }
  }
}

export function renderWindowsMetafile(source: string, destination: string): boolean {
  render ??= bindRenderer()
  return render(source, destination)
}
