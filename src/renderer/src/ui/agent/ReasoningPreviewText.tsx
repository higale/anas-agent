import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import { reasoningPreview, reasoningPreviewBlock } from '@shared/activityDisplay'
import type { AgentActivityDetailReference, ReasoningPreviewLine } from '@shared/agentTypes'
import { contentServices } from '../panels/contentServices'

type PreviewProps = {
  lines: ReasoningPreviewLine[]
  reference?: AgentActivityDetailReference
  reasoning: string
}

type Position = { paragraph: number; offset: number; prefix: string; text: string; reading?: boolean }

// Keep the start of the soft-wrapped line crossing the cut. Include lookahead
// in the layout so Chromium can resolve word boundaries on both sides.
function linePrefix(element: HTMLSpanElement, text: string, cut: number): string {
  const probe = element.cloneNode(false) as HTMLSpanElement
  const style = getComputedStyle(element)
  probe.style.cssText = 'position: fixed; visibility: hidden; width: ' + style.width
  const node = probe.appendChild(document.createTextNode(text))
  element.after(probe)
  try {
    const range = document.createRange()
    const top = (index: number) => {
      range.setStart(node, index)
      range.setEnd(node, index + 1)
      return range.getBoundingClientRect().top
    }
    const threshold = top(cut) - parseFloat(style.lineHeight) / 2
    // Even a pathological run of zero-width characters must stay bounded.
    let low = Math.max(0, cut - reasoningPreviewBlock), high = cut
    while (low < high) {
      const mid = Math.floor((low + high) / 2)
      if (top(mid) < threshold) low = mid + 1
      else high = mid
    }
    return text.slice(low, cut)
  } finally { probe.remove() }
}

export function ReasoningPreviewText({ lines, reference, reasoning }: PreviewProps) {
  const span = useRef<HTMLSpanElement>(null)
  const position = useRef<Position | undefined>(undefined)
  const resizing = useRef(false)
  const latestLines = useEffectEvent(() => lines)

  const render = useEffectEvent(async () => {
    const element = span.current!
    let tail = lines
    const paint = (prefix = '') => { element.textContent = prefix + tail.map(line => line.text).join('\n') }
    if (resizing.current) return paint()
    const { offset, paragraphStart = offset } = tail[0]
    let cursor = position.current
    if (!cursor || cursor.paragraph !== paragraphStart || cursor.offset > offset) {
      cursor = { paragraph: paragraphStart, offset: paragraphStart, prefix: '', text: '' }
      position.current = cursor
    }
    // An in-flight read can keep advancing to the latest tail of this paragraph.
    // Show new text immediately without restarting that read on every delta.
    if (cursor.reading) return paint()

    // An overlapping window already has everything needed to advance. On a
    // remount, resize or gap, replay only the missing part of this paragraph.
    while (cursor.offset < tail[0].offset) {
      let advance = tail[0].offset - cursor.offset
      let block = cursor.text
      if (block.length <= advance) {
        const previewFrom = cursor.offset
        const requestedTail = tail
        cursor.reading = true
        const result = reference
          ? await contentServices().agent.activities.detail({ ...reference, field: 'reasoningPreview', previewFrom })
            .then(detail => detail.reasoningPreview?.[0], () => undefined)
          : reasoningPreview(reasoning, previewFrom)[0]
        if (position.current !== cursor || span.current !== element) return
        cursor.reading = false
        tail = latestLines()
        // Leave the second half for lookahead when crossing multiple blocks.
        advance = Math.min(tail[0].offset - cursor.offset, reasoningPreviewBlock)
        if (result && cursor.offset + advance < tail[0].offset && /[\uDC00-\uDFFF]/.test(result.text[advance])) advance++
        // A delta may already have arrived while this read was pending.
        // Retry for that tail before clearing any newer text.
        if (result?.offset !== previewFrom || result.text.length <= advance) {
          if (tail !== requestedTail) continue
          element.textContent = ''
          return
        }
        block = result.text
      }
      cursor.prefix = linePrefix(element, cursor.prefix + block, cursor.prefix.length + advance)
      cursor.offset += advance
      cursor.text = ''
    }
    cursor.text = tail[0].text
    paint(cursor.prefix)
  })

  useLayoutEffect(() => {
    // A short preview can become a clipped paragraph during the same drag.
    const element = span.current!
    const layout = () => {
      const style = getComputedStyle(element)
      return [style.width, style.fontFamily, style.fontSize, style.lineHeight].join('/')
    }
    let measured = layout()
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new ResizeObserver(() => {
      const next = layout()
      if (measured === next) return
      measured = next
      if (!resizing.current) {
        // An interrupted read may have left the previous tail on screen.
        // Publish the latest one once, even if no more deltas arrive.
        position.current = undefined
        resizing.current = true
        void render()
      }
      clearTimeout(timer)
      timer = setTimeout(() => {
        resizing.current = false
        void render()
      }, 120)
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      clearTimeout(timer)
      resizing.current = false
    }
  }, [])

  useLayoutEffect(() => { void render() }, [lines])
  return <div className="agent-reasoning-preview" aria-hidden="true"><span ref={span} /></div>
}
