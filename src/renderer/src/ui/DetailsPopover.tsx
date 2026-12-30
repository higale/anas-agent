import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { PopoverContent } from './PopoverContent'

/** Hover to preview, activate to keep open for reading, copying or using actions. */
export function DetailsPopover({ label, text, className, disabled, ariaLabel, iconSrc, previewOnFocus, previewGroup, interactive, side = 'top', children }: {
  label: string; text: ReactNode; className?: string; disabled?: boolean; ariaLabel?: string; iconSrc?: string; children?: ReactNode
  previewOnFocus?: boolean; interactive?: boolean; previewGroup?: RefObject<HTMLElement | null>; side?: 'top' | 'right'
}) {
  const [mode, setMode] = useState<'closed' | 'preview' | 'pinned'>('closed')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const triggerPointerDown = useRef<Event | null>(null)
  const clearTimer = () => { clearTimeout(timer.current); timer.current = undefined }
  useEffect(() => () => clearTimeout(timer.current), [])
  const enter = () => {
    clearTimer()
    if (!disabled && mode === 'closed') timer.current = setTimeout(() => {
      // A pinned reading stays unobstructed until another trigger is explicitly activated.
      if (!previewGroup?.current?.querySelector('[data-details-pinned]')) setMode('preview')
    }, 450)
  }
  const leave = () => {
    clearTimer()
    timer.current = setTimeout(() => setMode(current => current === 'preview' ? 'closed' : current), 150)
  }
  return <Popover.Root open={mode !== 'closed'} onOpenChange={open => {
    clearTimer()
    setMode(open ? 'pinned' : 'closed')
  }}>
    <Popover.Trigger asChild>
      <button ref={trigger} type="button" className={className} disabled={disabled} aria-label={ariaLabel}
        data-details-pinned={mode === 'pinned' ? '' : undefined}
        onKeyDown={event => {
          if (!interactive || mode !== 'pinned' || event.key !== 'Tab' || event.shiftKey) return
          const first = panel.current?.querySelector<HTMLButtonElement>('button:enabled')
          if (first) { event.preventDefault(); first.focus() }
        }}
        onPointerDown={event => { triggerPointerDown.current = event.nativeEvent }}
        onFocus={event => { if (previewOnFocus && event.currentTarget.matches(':focus-visible')) enter() }}
        onBlur={previewOnFocus ? leave : undefined}
        // Bubbling over/out events also work when entering a portal in a ShadowRoot.
        // React's synthesized enter/leave can miss that boundary crossing.
        onPointerOver={event => {
          if (event.pointerType !== 'touch' && !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) enter()
        }} onPointerOut={event => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) leave()
        }}
        onClick={event => {
          // Radix normally toggles; an already visible hover preview must instead become pinned.
          event.preventDefault()
          clearTimer()
          setMode(current => current === 'pinned' ? 'closed' : 'pinned')
        }}>{iconSrc ? <img src={iconSrc} alt="" draggable={false} /> : children ?? label}</button>
    </Popover.Trigger>
    <Popover.Portal>
      <PopoverContent ref={panel} className="ui-popover ui-details-popover" side={side} align={children ? 'center' : 'start'} sideOffset={7} collisionPadding={12}
        role={interactive || mode === 'pinned' ? 'dialog' : 'tooltip'} aria-label={ariaLabel ?? label}
        onFocus={interactive ? () => { clearTimer(); setMode('pinned') } : undefined}
        onPointerOver={clearTimer} onPointerOut={event => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) leave()
        }}
        onPointerDown={() => { clearTimer(); setMode('pinned') }}
        onOpenAutoFocus={event => event.preventDefault()} onCloseAutoFocus={event => event.preventDefault()}
        onInteractOutside={event => {
          // Shadow events are retargeted; deferred pointer dismissal has also lost composedPath().
          const original = event.detail.originalEvent
          if (original === triggerPointerDown.current || (trigger.current && original.composedPath().includes(trigger.current))) event.preventDefault()
        }}
        onEscapeKeyDown={() => trigger.current?.focus()}>
        {text}
      </PopoverContent>
    </Popover.Portal>
  </Popover.Root>
}
