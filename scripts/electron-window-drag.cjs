const assert = require('node:assert/strict')

async function verifyWindowDrag(application, page, {
  scrollSelector = '.agent-message-panel',
  titleSelector = '.topbar:visible',
  controlSelector = '.topbar-actions button',
  sharedControls = false
} = {}) {
  if (process.platform !== 'win32') return
  const koffi = require('koffi')
  const hitTest = koffi.load('user32.dll').func('intptr_t __stdcall SendMessageW(uintptr_t, uint32_t, uintptr_t, intptr_t)')
  const setDpiContext = koffi.load('user32.dll').func('intptr_t __stdcall SetThreadDpiAwarenessContext(intptr_t)')
  const windowId = await (await application.browserWindow(page)).evaluate(window => window.id)
  const panel = page.locator(scrollSelector)
  const originalScroll = await panel.evaluate(element => element.scrollTop)
  // Exercise real scrolling without requiring a model or changing stored data.
  await panel.evaluate((element, sharedControls) => {
    const fixture = element.ownerDocument.createElement('div')
    fixture.id = 'window-drag-scroll-fixture'
    fixture.style.height = '3000px'
    fixture.style.flex = '0 0 3000px'
    fixture.textContent = 'Window drag scroll fixture'
    if (sharedControls) {
      for (const className of ['ui-segmented-control', 'ui-checkbox-button']) {
        const control = element.ownerDocument.createElement('div')
        control.className = className
        control.style.width = '100%'
        control.textContent = className
        fixture.append(control)
      }
    }
    element.append(fixture)
  }, sharedControls)
  try {
    const hit = async (selector, caption) => {
      const point = await page.locator(selector).first().evaluate(element => {
        const rect = element.getBoundingClientRect()
        return { x: rect.x + rect.width / 2, y: rect.y + 8 }
      })
      const native = await application.evaluate(({ BrowserWindow, screen }, { point, windowId }) => {
        const window = BrowserWindow.fromId(windowId)
        const bounds = window.getContentBounds()
        return { handle: window.getNativeWindowHandle().readBigUInt64LE().toString(),
          point: screen.dipToScreenPoint({ x: Math.round(bounds.x + point.x), y: Math.round(bounds.y + point.y) }) }
      }, { point, windowId })
      const { x, y } = native.point
      const previousContext = setDpiContext(-4)
      let result
      try { result = Number(hitTest(BigInt(native.handle), 0x84, 0, (y << 16) | (x & 0xffff))) }
      finally { setDpiContext(previousContext) }
      assert.equal(result, caption ? 2 : 1,
        `${selector} must remain ${caption ? 'draggable' : 'interactive'} after scrolling ${scrollSelector}.`)
    }
    const titleY = await page.locator(titleSelector).first().evaluate(element => element.getBoundingClientRect().top + 8)
    const offsets = await panel.evaluate((element, titleY) => {
      const maximum = element.scrollHeight - element.clientHeight
      return [0, maximum / 2, maximum, ...Array.from(element.querySelectorAll('#window-drag-scroll-fixture > div'),
        control => element.scrollTop + control.getBoundingClientRect().top - titleY), 0]
    }, titleY)
    for (const offset of offsets) {
      await panel.evaluate((element, offset) => { element.scrollTop = offset }, offset)
      // Wait for Chromium to publish the updated native drag regions.
      await page.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))))
      await hit(titleSelector, true)
      await hit(scrollSelector, false)
      if (controlSelector) await hit(controlSelector, false)
    }
  } finally {
    await page.locator('#window-drag-scroll-fixture').evaluate(element => element.remove())
    await panel.evaluate((element, originalScroll) => { element.scrollTop = originalScroll }, originalScroll)
  }
}

module.exports = { verifyWindowDrag }
