import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { UsageContent } from '@shared/usageMeter'
import { UsageDetails, UsageMeterContent } from '../../renderer/src/ui/model/UsageMeter'

// Read the two columns together so assertions keep each value associated with its label.
function cardText(element: Element): string {
  if (!element.children.length) return element.textContent ?? ''
  const separator = element.matches('.context-meter-row')
    ? element.matches('.usage-meter-detail > :first-child:not(.context-meter-subrow)') ? ' ' : ': '
    : element.matches('.ui-stats-details') ? '\n\n' : '\n'
  return Array.from(element.children, cardText).join(separator)
}

export function renderUsageMeter(content: UsageContent, language: string) {
  const props = { content, language, onRefresh() {}, onSettings() {} }
  const html = renderToStaticMarkup(createElement(UsageMeterContent, props))
  const template = document.createElement('template')
  template.innerHTML = html
  const dom = template.content
  // Portals only mount in the browser. Render the same card independently for service fixtures.
  const card = document.createElement('template')
  card.innerHTML = renderToStaticMarkup(createElement(UsageDetails, props))
  const details = cardText(card.content.firstElementChild!)
  const rings = [...dom.querySelectorAll('svg g circle[stroke-dasharray]')].map(arc => Number.parseFloat(arc.getAttribute('stroke-dasharray')!))
  return { title: content.title, html, dom, text: dom.textContent!, details, rings, card: card.content,
    updatedAt: content.updatedAt, error: [content.notice, content.error].filter(Boolean).join('\n') || undefined,
    lines: content.lines.filter(line => line.progress !== undefined).map(({ label, value, progress, description }) =>
      ({ label, value, progress, ...(description ? { description } : {}) }))
  }
}
