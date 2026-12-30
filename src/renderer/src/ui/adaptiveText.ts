/** Try full readings in priority order. Keep all layout boxes to avoid resize oscillation. */
export function observeAdaptiveText(root: ParentNode): () => void {
  const rows = [...root.querySelectorAll<HTMLElement>('.ui-adaptive-text')].flatMap(container => {
    const full = [...container.querySelectorAll<HTMLElement>(':scope > [data-full-text]')]
    const short = container.querySelector<HTMLElement>(':scope > [data-short-text]')
    return full.length && short ? [{ container, full, short }] : []
  })
  const fit = () => {
    for (const { container, full, short } of rows) {
      const visible = full.find(item => item.scrollWidth <= container.clientWidth)
      container.toggleAttribute('data-condensed', !visible)
      for (const item of full) item.setAttribute('aria-hidden', String(item !== visible))
      short.setAttribute('aria-hidden', String(!!visible))
    }
  }
  const observer = rows.length ? new ResizeObserver(fit) : undefined
  for (const { container, full } of rows) {
    observer!.observe(container)
    for (const item of full) observer!.observe(item)
  }
  document.fonts?.addEventListener('loadingdone', fit)
  fit()
  return () => { observer?.disconnect(); document.fonts?.removeEventListener('loadingdone', fit) }
}
