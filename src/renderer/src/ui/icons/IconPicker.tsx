import * as Popover from '@radix-ui/react-popover'
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { DEFAULT_ICON_NAME, ICON_COLORS, ICON_NAMES, iconFieldsFromChoice, sameIconChoice, type IconChoice } from '@shared/iconAppearance'
import { PopoverContent } from '../PopoverContent'
import { CheckboxField } from '../CheckboxField'
import { SegmentedControl } from '../SegmentedControl'
import { dataTransferHasFiles } from '../dragDrop'
import { notice } from '../notice'
import { IconPreview } from './IconPreview'
import { IconGrid } from './IconGrid'
import { ImageCropEditor, type CropSelection } from './ImageCropEditor'
import { isSvgIcon } from '@shared/iconImage'
import { decodeIconImage, exportIconImage, iconImageAccept, readIconImage, restoreIconImage, type IconImageSource } from './iconImageEditing'

const EmojiPicker = lazy(() => import('./EmojiPicker'))

export interface IconPickerProps {
  value?: IconChoice
  onChange(value: IconChoice | undefined): void | Promise<void>
  /** Maximum raster edge; SVG retains its vector content, small bitmaps are not enlarged. */
  maxImageSize: number
  label: string
  disabled?: boolean
  onPendingChange?(pending: boolean): void
  className?: string
  children?: ReactNode
}

export function IconPicker(props: IconPickerProps) {
  const [open, setOpen] = useState(false)
  const [drag, setDrag] = useState(false)
  const [file, setFile] = useState<File>()
  const [saving, setSaving] = useState(false)
  const close = () => { setOpen(false); setFile(undefined) }
  return <Popover.Root modal open={open} onOpenChange={next => { if (!saving) { if (next) setOpen(true); else close() } }}>
    <Popover.Trigger asChild>
      <button type="button" className={`${props.className ?? 'ui-dialog-icon'} icon-picker-trigger`}
        disabled={props.disabled} aria-label={props.label} title={props.label} data-drag-active={drag || undefined}
        onDragOver={event => { if (!props.disabled && dataTransferHasFiles(event.dataTransfer)) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDrag(true) } }}
        onDragLeave={() => setDrag(false)} onDrop={event => {
          event.preventDefault(); event.stopPropagation(); setDrag(false)
          if (!props.disabled && event.dataTransfer.files[0]) { setFile(event.dataTransfer.files[0]); setOpen(true) }
        }}>
        {props.children ?? <IconPreview {...iconFieldsFromChoice(props.value)} size={18} />}
      </button>
    </Popover.Trigger>
    <Popover.Portal>
      <PopoverContent className="icon-picker-popover ui-popover" side="bottom" align="start" sideOffset={8} collisionPadding={12}
        onEscapeKeyDown={event => { if (saving) event.preventDefault() }}
        onInteractOutside={event => event.preventDefault()}>
        {open && <IconPickerSession {...props} initialFile={file} onClose={close} onSaving={setSaving} />}
      </PopoverContent>
    </Popover.Portal>
  </Popover.Root>
}

function IconPickerSession({ value, onChange, maxImageSize, disabled = false, onPendingChange, initialFile, onClose, onSaving }: IconPickerProps & {
  initialFile?: File; onClose(): void; onSaving(value: boolean): void
}) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState(value)
  const [mode, setMode] = useState<'emoji' | 'icon' | 'image'>(initialFile ? 'image' : value?.type ?? 'icon')
  const [query, setQuery] = useState('')
  const [source, setSource] = useState<IconImageSource>()
  const [sourceVersion, setSourceVersion] = useState(0)
  const [crop, setCrop] = useState<CropSelection>()
  const [imageChanged, setImageChanged] = useState(false)
  const [keepImageInfo, setKeepImageInfo] = useState(value?.type === 'image' && Boolean(value.edit))
  const [sourceUnavailable, setSourceUnavailable] = useState(false)
  const original = useRef(value)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const operation = useRef(0)
  const savingRef = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const openImageFileDialog = () => input.current?.click()
  const busy = disabled || loading || saving
  useEffect(() => () => { operation.current++ }, [])

  const chooseImage = useCallback(async (file: File | undefined) => {
    if (!file || savingRef.current) return
    const current = ++operation.current
    setLoading(true); setMode('image')
    try {
      const next = await readIconImage(file)
      if (operation.current !== current) return
      setSource(next); setSourceVersion(version => version + 1); setCrop(undefined)
      setImageChanged(true); setKeepImageInfo(false); setSourceUnavailable(false)
    } catch {
      if (operation.current === current) notice.error(t('icon_picker.image_failed'))
    } finally { if (operation.current === current) setLoading(false) }
  }, [t])
  useEffect(() => { if (initialFile) void chooseImage(initialFile) }, [initialFile, chooseImage])
  useEffect(() => {
    const value = original.current
    if (initialFile || value?.type !== 'image') return
    const vector = isSvgIcon(value.data)
    if (!vector && !value.edit) return
    const current = ++operation.current
    setLoading(true)
    void (vector ? decodeIconImage(value.data, true) : restoreIconImage(value.edit!.sourcePath)).then(source => {
      if (current !== operation.current) return
      setSource(source); setCrop(vector ? value.svgTransform : value.edit); setSourceVersion(version => version + 1)
    }).catch(() => {
      if (current === operation.current) setSourceUnavailable(true)
    }).finally(() => { if (current === operation.current) setLoading(false) })
  }, [initialFile])


  function select(next: IconChoice | undefined) {
    operation.current++; setLoading(false); setSource(undefined); setCrop(undefined); setDraft(next); setImageChanged(false); setKeepImageInfo(false); setSourceUnavailable(false)
  }

  async function save() {
    if (busy || savingRef.current || source && !crop) return
    savingRef.current = true; setSaving(true); onSaving(true); onPendingChange?.(true)
    try {
      let next = draft
      if (source && crop && imageChanged) {
        const edit = keepImageInfo && source.path ? { sourcePath: source.path, crop: crop.crop, rotation: crop.rotation } : undefined
        next = source.vector
          ? { type: 'image', data: source.data, svgTransform: crop }
          : { type: 'image', data: await exportIconImage(source, crop.crop, crop.rotation, maxImageSize), ...(edit ? { edit } : {}) }
      } else if (next?.type === 'image' && !isSvgIcon(next.data) && !keepImageInfo) {
        next = { type: 'image', data: next.data }
      }
      if (!sameIconChoice(next, value)) await onChange(next)
      onClose()
    } catch { notice.error(t('icon_picker.save_failed')) }
    finally { savingRef.current = false; setSaving(false); onSaving(false); onPendingChange?.(false) }
  }

  const color = draft?.type === 'icon' ? draft.color : undefined
  return <>
    <SegmentedControl ariaLabel={t('icon_picker.icon_type')} value={mode} disabled={saving || disabled}
      options={[{ value: 'emoji', label: t('icon_picker.emoji') }, { value: 'icon', label: t('icon_picker.icon_tab') }, { value: 'image', label: t('icon_picker.image_tab') }]}
      onChange={next => { setMode(next); setQuery('') }} />
    {mode === 'emoji' && <>
      <input autoFocus className="ui-input" type="search" value={query} disabled={saving || disabled}
        aria-label={t('icon_picker.search_emoji')} placeholder={t('icon_picker.search_emoji')}
        onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }} />
      <Suspense fallback={<p role="status">{t('common.loading')}</p>}>
        <EmojiPicker query={query} value={draft?.type === 'emoji' ? draft.emoji : undefined} disabled={saving || disabled}
          onChange={emoji => select({ type: 'emoji', emoji })} />
      </Suspense>
    </>}
    {mode === 'icon' && <>
      <div className="icon-picker-colors" role="group" aria-label={t('icon_picker.icon_color')}>
        {[undefined, ...ICON_COLORS].map(option => <button key={option ?? 'auto'} type="button"
          className={`icon-picker-color${option ? '' : ' icon-picker-color-auto'}`}
          disabled={saving || disabled} aria-pressed={draft?.type === 'icon' && color === option}
          aria-label={option ? t('icon_picker.icon_color_option', { color: t(`icon_picker.color_${option}`) }) : t('icon_picker.icon_color_auto')}
          style={option ? { '--icon-option-color': `var(--icon-${option})` } as CSSProperties : undefined}
          onClick={() => select({ type: 'icon', name: draft?.type === 'icon' ? draft.name : DEFAULT_ICON_NAME, color: option })} />)}
      </div>
      <div className="icon-picker-results">
        <IconGrid label={t('icon_picker.icon')} disabled={saving || disabled} value={draft?.type === 'icon' ? draft.name : undefined}
          options={ICON_NAMES.map(name => ({ value: name, label: t('icon_picker.icon_option', { name: t(`icon_picker.icon_names.${name}`) }), content: <IconPreview icon={name} iconColor={color} size={18} /> }))}
          onChange={name => select({ type: 'icon', name, color })} />
      </div>
    </>}
    {mode === 'image' && <div className="icon-picker-results icon-image-page"
      onDragOver={event => { if (!busy && dataTransferHasFiles(event.dataTransfer)) event.preventDefault() }}
      onDrop={event => { event.preventDefault(); event.stopPropagation(); if (!busy) void chooseImage(event.dataTransfer.files[0]) }}>
      <ImageCropEditor key={sourceVersion} source={source} preview={draft?.type === 'image' ? draft.data : undefined}
        onChooseImage={openImageFileDialog}
        sourcePath={draft?.type === 'image' ? draft.edit?.sourcePath : undefined}
        initialTransform={crop} disabled={busy} loading={loading} onChange={setCrop} onEdit={() => setImageChanged(true)}
        unavailableReason={sourceUnavailable ? t('icon_picker.image_source_unavailable') : undefined}
        imageInfoControl={(source ? source.vector : draft?.type === 'image' && isSvgIcon(draft.data)) ? null : <CheckboxField label={t('icon_picker.keep_image_info')} tooltip={t('icon_picker.keep_image_info_hint')}
          inactiveReason={sourceUnavailable && keepImageInfo ? t('icon_picker.image_source_unavailable') : undefined}
          checked={keepImageInfo} disabled={busy || sourceUnavailable && !keepImageInfo || !(source?.path || draft?.type === 'image' && draft.edit)} onChange={setKeepImageInfo} />} />
      <input ref={input} hidden type="file" accept={iconImageAccept} aria-label={t('icon_picker.upload_icon')}
        onChange={event => { void chooseImage(event.target.files?.[0]); event.target.value = '' }} />
      <div className="ui-row-between">
        <button className="ui-button ui-button-compact" type="button" disabled={busy} onClick={openImageFileDialog}>{t('icon_picker.upload_icon')}</button>
        {(source || draft?.type === 'image') && <button className="ui-button ui-button-compact" type="button" disabled={busy} onClick={() => select(undefined)}>{t('common.delete')}</button>}
      </div>
    </div>}
    <footer className="ui-row-between icon-picker-footer">
      <button type="button" className="ui-button ui-button-compact" disabled={saving} onClick={onClose}>{t('common.cancel')}</button>
      <button type="button" className="ui-button ui-button-compact ui-button-primary" disabled={busy || Boolean(source && !crop)} onClick={() => void save()}>{t('common.done')}</button>
    </footer>
  </>
}
