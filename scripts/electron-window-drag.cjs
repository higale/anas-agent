const assert = require('node:assert/strict')

async function verifyWindowDrag(application, page) {
  if (process.platform !== 'win32') return
  const koffi = require('koffi')
  const hitTest = koffi.load('user32.dll').func('intptr_t __stdcall SendMessageW(uintptr_t, uint32_t, uintptr_t, intptr_t)')
  const setDpiContext = koffi.load('user32.dll').func('intptr_t __stdcall SetThreadDpiAwarenessContext(intptr_t)')
  const panel = page.locator('.agent-message-panel')
  // Exercise real scrolling without requiring a model or changing stored data.
  await panel.evaluate(element => {
    const fixture = element.ownerDocument.createElement('div')
    fixture.id = 'window-drag-scroll-fixture'
    fixture.style.height = '3000px'
    fixture.textContent = 'Window drag scroll fixture'
    element.append(fixture)
  })
  try {
    const hit = async (selector, caption) => {
      const point = await page.locator(selector).first().evaluate(element => {
        const rect = element.getBoundingClientRect()
        return { x: rect.x + rect.width / 2, y: rect.y + 8 }
      })
      const native = await application.evaluate(({ BrowserWindow, screen }, point) => {
        const window = BrowserWindow.getAllWindows().find(window => window.webContents.getType() === 'window')
        const bounds = window.getContentBounds()
        return { handle: window.getNativeWindowHandle().readBigUInt64LE().toString(),
          point: screen.dipToScreenPoint({ x: Math.round(bounds.x + point.x), y: Math.round(bounds.y + point.y) }) }
      }, point)
      const { x, y } = native.point
      const previousContext = setDpiContext(-4)
      let result
      try { result = Number(hitTest(BigInt(native.handle), 0x84, 0, (y << 16) | (x & 0xffff))) }
      finally { setDpiContext(previousContext) }
      assert.equal(result, caption ? 2 : 1,
        `${selector} must remain ${caption ? 'draggable' : 'interactive'} after message scrolling.`)
    }
    for (const position of [0, 0.5, 1, 0]) {
      await panel.evaluate((element, position) => { element.scrollTop = (element.scrollHeight - element.clientHeight) * position }, position)
      // Wait for Chromium to publish the updated native drag regions.
      await page.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))))
      await hit('.topbar', true)
      await hit('.agent-message-panel', false)
      await hit('.topbar-actions button', false)
    }
  } finally {
    await page.locator('#window-drag-scroll-fixture').evaluate(element => element.remove())
    await panel.evaluate(element => { element.scrollTop = 0 })
  }
}

module.exports = { verifyWindowDrag }
