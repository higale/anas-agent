import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Cropper from 'react-easy-crop'
import { RotateCcw, RotateCw, RefreshCcw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { RangeField } from '../RangeField'
import { formatBytes } from '../formatBytes'
import type { IconImageSource, ImageCrop } from './iconImageEditing'

export interface CropSelection { crop: ImageCrop; rotation: number }

export function ImageCropEditor({ source, preview, sourcePath, initialTransform, disabled, loading, unavailableReason, onChooseImage, onChange, onEdit, imageInfoControl }: {
  source?: IconImageSource
  preview?: string
  sourcePath?: string
  initialTransform?: CropSelection
  disabled: boolean
  loading: boolean
  unavailableReason?: string
  imageInfoControl: ReactNode
  onChooseImage(): void
  onChange(value: CropSelection | undefined): void
  onEdit(): void
}) {
  const { t } = useTranslation()
  const [position, setPosition] = useState({ x: 0, y: 0 })
  const [zoom, setZoom] = useState(1)
  const [rotation, setRotation] = useState(initialTransform?.rotation ?? 0)
  const [initialCrop] = useState(initialTransform?.crop)
  const [ready, setReady] = useState(false)
  const [previewSize, setPreviewSize] = useState<{ data: string; width: number; height: number }>()
  const data = source?.data ?? preview
  const encoding = useMemo(() => {
    if (!data) return undefined
    const match = /^data:image\/([^;,]+);base64,/.exec(data)
    if (!match) return undefined
    const bytes = (data.length - match[0].length) * 3 / 4 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
    return { vector: match[1] === 'svg+xml', format: match[1] === 'svg+xml' ? 'SVG' : match[1].toUpperCase(), size: formatBytes(bytes) }
  }, [data])
  const dimensions = source ?? (previewSize?.data === preview ? previewSize : undefined)
  const summary = encoding?.vector ? t('icon_picker.image_info_vector', { size: encoding.size }) : dimensions && encoding
    ? t('icon_picker.image_info_summary', { width: dimensions.width, height: dimensions.height, ...encoding }) : undefined
  const path = source ? source.path : sourcePath
  const details = summary ? [
    t(source ? 'icon_picker.image_info_original' : 'icon_picker.image_info_final'), summary,
    path ? t('icon_picker.image_info_path', { path }) : undefined, unavailableReason
  ].filter(Boolean).join('\n') : undefined
  const frame = useRef<HTMLDivElement>(null)
  const [cropSize, setCropSize] = useState<{ width: number; height: number }>()
  useLayoutEffect(() => {
    const element = frame.current!
    const measure = () => {
      const side = Math.min(element.clientWidth, element.clientHeight)
      if (side > 0) setCropSize(current => current?.width === side ? current : { width: side, height: side })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const blocked = disabled || !source || !ready
  const rotate = (delta: number) => { onEdit(); onChange(undefined); setRotation((rotation + delta + 360) % 360) }
  return <div className="icon-image-editor">
    <div ref={frame} className={`icon-image-canvas${source ? ' icon-image-crop' : ''}`} aria-label={t('icon_picker.crop_preview')}
      data-tooltip={details} data-tooltip-placement="right" aria-busy={loading || Boolean(source && !ready)}>
      {source && cropSize ? <Cropper image={source.data} crop={position} zoom={zoom} rotation={rotation} aspect={1}
        objectFit="contain" cropSize={cropSize}
        initialCroppedAreaPercentages={initialCrop} onInteractionStart={onEdit} zoomWithScroll={!disabled} keyboardStep={disabled ? 0 : 1}
        restrictPosition={false} showGrid disableAutomaticStylesInjection minZoom={0.5} maxZoom={10}
        cropperProps={{ 'aria-label': t('icon_picker.crop_preview') }}
        style={{ containerStyle: { pointerEvents: disabled ? 'none' : undefined },
          mediaStyle: { width: source.width >= source.height ? '100%' : 'auto', height: source.height > source.width ? '100%' : 'auto' } }}
        onCropChange={setPosition} onZoomChange={setZoom}
        onMediaLoaded={() => setReady(true)}
        mediaProps={{ onError: () => { setReady(false); onChange(undefined) } }}
        onCropAreaChange={crop => onChange({ crop, rotation })} />
        : preview ? <img className="icon-image-preview" src={preview} alt={t('icon_picker.image_preview')} draggable={false}
          onLoad={event => { const image = event.currentTarget; setPreviewSize({ data: preview, width: image.naturalWidth, height: image.naturalHeight }) }} />
          : !source && <button type="button" className="icon-image-choose" disabled={disabled} onClick={onChooseImage}>
            {t('icon_picker.image_hint')}
          </button>}
    </div>
    <div className="icon-image-info" data-tooltip={details} aria-live="polite">{summary}</div>
    <RangeField className="icon-image-zoom" disabled={blocked}
      label={t('icon_picker.crop_zoom', { percent: Math.round(zoom * 100) })}
      min={0.5} max={10} step={0.01} value={zoom} onChange={value => { onEdit(); setZoom(value) }} />
    <div className="ui-row-between">
      <div>{imageInfoControl}</div>
      <div className="icon-image-actions">
      <button type="button" className="ui-icon-button" disabled={blocked}
        aria-label={t('icon_picker.rotate_left')} onClick={() => rotate(-90)}><RotateCcw size={16} /></button>
      <button type="button" className="ui-icon-button" disabled={blocked}
        aria-label={t('icon_picker.rotate_right')} onClick={() => rotate(90)}><RotateCw size={16} /></button>
      <button type="button" className="ui-button ui-button-compact" disabled={blocked}
        onClick={() => { onEdit(); setPosition({ x: 0, y: 0 }); setZoom(1); setRotation(0) }}>
        <RefreshCcw size={14} />{t('icon_picker.reset_crop')}</button>
      </div>
    </div>
  </div>
}
