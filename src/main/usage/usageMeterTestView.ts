import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { UsageContent } from '@shared/usageMeter'
import { usageDetails, UsageMeterContent } from '../../renderer/src/ui/model/UsageMeter'

// Read the two columns together so assertions keep each value associated with its label.
function cardText(element: Element): string {
  if (!element.children.length) return element.textContent ?? ''
  const separator = element.matches('.context-meter-row')
    ? element.matches('.usage-meter-detail > :first-child:not(.context-meter-subrow)') ? ' ' : ': '
    : element.matches('.ui-stats-details') ? '\n\n' : '\n'
  return Array.from(element.children, cardText).join(separator)
}

export function renderUsageMeter(content: UsageContent, language: string, compact: boolean) {
  const html = renderToStaticMarkup(createElement(UsageMeterContent, {
    content, language, compact, onRefresh() {}, onToggle() {}, onSettings() {}
  }))
  const template = document.createElement('template')
  template.innerHTML = html
  const dom = template.content
  // Portals only mount in the browser. Render the same card independently for service fixtures.
  const card = document.createElement('template')
  card.innerHTML = renderToStaticMarkup(usageDetails(content, language).summary)
  const details = cardText(card.content.firstElementChild!)
  const updated = card.content.querySelector('.usage-meter-updated')
  return { title: content.title, html, dom, text: dom.textContent!, details,
    updatedAt: updated && cardText(updated),
    error: dom.querySelector('[role="status"]')?.textContent,
    lines: [...dom.querySelectorAll('progress')].map(progress => {
      const section = progress.closest('section')!
      return { label: progress.getAttribute('aria-label'), value: section.textContent?.match(/[\d.]+%/)?.[0], progress: progress.value,
        ...(section.querySelector('small') ? { description: section.querySelector('small')!.textContent } : {}) }
    })
  }
}
