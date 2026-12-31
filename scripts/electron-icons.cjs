const assert = require('node:assert/strict')
const { mkdtemp, readFile, stat, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { expect } = require('playwright/test')
const { closeElectronTestApplication } = require('./electron-test-close.cjs')
const labels = require('../data/lang/en.json').icon_picker

// Sample the actual shared component markup and styles, including its SVG transforms.
async function sampleIcon(page, selector = '.sidebar-profile-header .ui-icon-image', size = 400) {
  await page.locator(selector).first().evaluate((element, size) => {
    const frame = globalThis.document.createElement('div')
    frame.id = 'icon-render-probe'; frame.className = 'ui-avatar'
    Object.assign(frame.style, { position: 'fixed', left: '8px', top: '8px', width: `${size}px`, height: `${size}px`,
      zIndex: '2147483647', background: 'rgb(9, 8, 7)', borderRadius: '0' })
    const clone = element.cloneNode(true)
    Object.assign(clone.style, { width: `${size}px`, height: `${size}px` })
    frame.append(clone); globalThis.document.body.append(frame)
  }, size)
  try {
    await page.locator('#icon-render-probe img').evaluate(image => image.decode())
    const shot = await page.locator('#icon-render-probe').screenshot()
    return await page.evaluate(async data => {
      const image = new globalThis.Image(); image.src = data; await image.decode()
      const canvas = globalThis.document.createElement('canvas'); canvas.width = canvas.height = 1024
      const context = canvas.getContext('2d'); context.drawImage(image, 0, 0, 1024, 1024)
      return Object.fromEntries(Object.entries({ corner: [5,5], center: [512,512], left: [10,512], right: [1013,512], top: [512,10], bottom: [512,1013] })
        .map(([name,[x,y]]) => {
          const pixel = [...context.getImageData(x,y,1,1).data]
          return [name, pixel.join(',') === '9,8,7,255' ? [0,0,0,0] : pixel]
        }))
    }, `data:image/png;base64,${shot.toString('base64')}`)
  } finally { await page.locator('#icon-render-probe').evaluate(element => element.remove()) }
}

async function verifyIcons(launchApplication) {
  const root = await mkdtemp(join(tmpdir(), 'anas-shared-icons-'))
  let application
  try {
    application = await launchApplication(root)
    const page = await application.firstWindow()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.locator('[data-agent-composer-input]').waitFor()
    await page.evaluate(() => globalThis.gale.config.updateSettings({ language: 'en', theme: 'dark' }))
    await page.locator('.sidebar-profile-header .ui-avatar').click()
    const open = () => page.getByRole('button', { name: 'Edit avatar', exact: true }).click()
    const picker = page.locator('.icon-picker-popover')
    const done = picker.getByRole('button', { name: 'Done', exact: true })
    const avatar = () => page.evaluate(() => globalThis.gale.files.getAvatar())
    await open()
    await expect(picker.getByRole('radio')).toHaveCount(3)
    await expect(picker.locator('.icon-image-crop')).toHaveCount(0)
    await picker.getByText(labels.emoji, { exact: true }).click()
    await picker.getByRole('searchbox').fill('pineapple')
    await picker.getByRole('button', { name: /^🍍 / }).click()
    await page.mouse.click(20, 20)
    await expect(picker).toBeVisible()
    assert.notDeepEqual((await avatar()).icon, { type: 'emoji', emoji: '🍍' })
    await done.click()
    await expect(picker).toHaveCount(0)
    assert.deepEqual((await avatar()).icon, { type: 'emoji', emoji: '🍍' })
    await expect(page.locator('.sidebar-profile-header .icon-emoji')).toHaveText('🍍')
    await assert.rejects(stat(join(root, 'config/assets')), { code: 'ENOENT' })

    await open()
    await picker.getByText(labels.icon_tab, { exact: true }).click()
    await picker.getByRole('button', { name: labels.icon_option.replace('{{name}}', labels.icon_names.heart), exact: true }).click()
    await picker.getByRole('button', { name: labels.icon_color_option.replace('{{color}}', labels.color_red), exact: true }).click()
    await done.click()
    await expect(picker).toHaveCount(0)
    assert.deepEqual((await avatar()).icon, { type: 'icon', name: 'heart', color: 'red' })
    await expect(page.locator('.sidebar-profile-header [data-icon-color="red"]')).toBeVisible()

    const square = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="red"/></svg>'
    const squareData = `data:image/svg+xml;base64,${Buffer.from(square).toString('base64')}`
    await open()
    await picker.getByText(labels.image_tab, { exact: true }).click()
    const emptyCanvas = picker.getByRole('button', { name: labels.image_hint })
    const [cancelled] = await Promise.all([
      page.waitForEvent('filechooser'),
      picker.locator('.icon-image-canvas').click({ position: { x: 8, y: 8 } })
    ])
    await cancelled.setFiles([])
    await expect(emptyCanvas).toBeEnabled()
    if (process.env.ANAS_E2E_ICON_SCREENSHOT) await picker.screenshot({ path: `${process.env.ANAS_E2E_ICON_SCREENSHOT}-empty.png` })
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), emptyCanvas.press('Enter')])
    await chooser.setFiles({ name: 'square.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(square) })
    await expect(picker.locator('.icon-image-crop')).toBeVisible()
    await expect(emptyCanvas).toHaveCount(0)
    await expect(done).toBeEnabled()
    await picker.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(emptyCanvas).toBeEnabled()
    await picker.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(picker).toHaveCount(0)
    assert.deepEqual((await avatar()).icon, { type: 'icon', name: 'heart', color: 'red' })

    // The two SVG branches fill the real consumer frame identically, without probe overrides.
    for (const svgTransform of [undefined, { crop: { x: 0, y: 0, width: 100, height: 100 }, rotation: 0 }]) {
      await page.evaluate(icon => globalThis.gale.files.setAvatar(icon), { type: 'image', data: squareData, svgTransform })
      const icon = page.locator('.sidebar-profile-header .ui-icon-image').first()
      await expect.poll(async () => {
        const frame = await page.locator('.sidebar-profile-header .ui-avatar').boundingBox()
        const bounds = await icon.boundingBox()
        return Math.abs(frame.width - bounds.width) + Math.abs(frame.height - bounds.height)
      }).toBeLessThan(1)
    }
    for (const endian of ['le', 'be']) {
      const encoded = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(square, 'utf16le')])
      if (endian === 'be') encoded.swap16()
      const path = join(root, `utf16-${endian}.svg`)
      await writeFile(path, encoded)
      await open()
      await picker.getByText('Image', { exact: true }).click()
      await picker.locator('input[type=file]').setInputFiles(path)
      await expect(done).toBeEnabled()
      await done.click(); await expect(picker).toHaveCount(0)
      assert.deepEqual(Buffer.from((await avatar()).icon.data.split(',')[1], 'base64'), encoded)
      const saved = JSON.parse(await readFile(join(root, 'config/settings.json'), 'utf8')).profile.assistant.icon_choice
      assert.equal(saved.data, (await avatar()).icon.data)
      assert.ok(saved.svg_transform)
    }

    const svgPath = join(root, 'source.svg')
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" viewBox="0 0 400 240"><rect width="400" height="240" fill="#ffcc00"/><circle cx="200" cy="120" r="90" fill="#e14565"/><rect width="20" height="240" fill="cyan"/><rect x="380" width="20" height="240" fill="blue"/></svg>'
    await writeFile(svgPath, svg)
    const tallSvgPath = join(root, 'tall.svg')
    await writeFile(tallSvgPath, '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="400"><rect width="240" height="400" fill="#ffcc00"/><rect width="240" height="20" fill="cyan"/><rect y="380" width="240" height="20" fill="blue"/></svg>')
    const widePngPath = join(root, 'wide.png'), tallPngPath = join(root, 'tall.png')
    for (const [source, destination] of [[svgPath, widePngPath], [tallSvgPath, tallPngPath]]) {
      const data = await page.evaluate(async data => {
        const image = new globalThis.Image(); image.src = data; await image.decode()
        const canvas = globalThis.document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight
        canvas.getContext('2d').drawImage(image, 0, 0)
        return canvas.toDataURL('image/png')
      }, `data:image/svg+xml;base64,${(await readFile(source)).toString('base64')}`)
      await writeFile(destination, Buffer.from(data.split(',')[1], 'base64'))
    }
    const assertFullImage = (pixels, tall) => {
      assert.deepEqual(pixels.corner, [0,0,0,0])
      assert.deepEqual(pixels[tall ? 'top' : 'left'], [0,255,255,255])
      assert.deepEqual(pixels[tall ? 'bottom' : 'right'], [0,0,255,255])
    }
    let actionPosition
    for (const path of [svgPath, tallSvgPath, widePngPath, tallPngPath]) {
      await open()
      await picker.getByText('Image', { exact: true }).click()
      await picker.locator('input[type=file]').setInputFiles(path)
      await expect(done).toBeEnabled()
      const actions = await picker.locator('.icon-image-actions').boundingBox()
      if (actionPosition) { assert.ok(Math.abs(actions.x - actionPosition.x) < 1); assert.ok(Math.abs(actions.y - actionPosition.y) < 1) }
      actionPosition = actions
      if (path.endsWith('.svg')) {
        await expect(picker.getByRole('checkbox')).toHaveCount(0)
        await expect(picker.locator('.icon-image-info')).not.toContainText('px')
      } else await expect(picker.getByRole('checkbox')).not.toBeChecked()
      if (process.env.ANAS_E2E_ICON_SCREENSHOT) await page.screenshot({ path: `${process.env.ANAS_E2E_ICON_SCREENSHOT}-${path === svgPath || path === widePngPath ? 'wide' : 'tall'}-${path.endsWith('.svg') ? 'svg' : 'png'}.png` })
      await done.click(); await expect(picker).toHaveCount(0)
      const data = (await avatar()).icon.data
      assertFullImage(await sampleIcon(page), path === tallSvgPath || path === tallPngPath)
      const bytes = Buffer.from(data.split(',')[1], 'base64')
      if (path.endsWith('.svg')) assert.equal(bytes.toString(), await readFile(path, 'utf8'))
      else { assert.equal(bytes.readUInt32BE(16), 400); assert.equal(bytes.readUInt32BE(20), 400) }
    }
    for (const [path, key, zoom, corner] of [[svgPath, 'Home', '0.5', [0,0,0,0]], [widePngPath, 'End', '10', [225,69,101,255]]]) {
      await open()
      await picker.getByText('Image', { exact: true }).click()
      await picker.locator('input[type=file]').setInputFiles(path)
      await expect(done).toBeEnabled()
      const slider = picker.getByRole('slider')
      await slider.focus(); await slider.press(key)
      await expect(slider).toHaveAttribute('aria-valuenow', zoom)
      await page.mouse.click(20, 20)
      await expect(picker).toBeVisible()
      await expect(slider).toHaveAttribute('aria-valuenow', zoom)
      await done.click(); await expect(picker).toHaveCount(0)
      const pixels = await sampleIcon(page)
      assert.deepEqual(pixels.corner, corner)
      assert.deepEqual(pixels.center, [225,69,101,255])
      if (zoom === '0.5') { assert.deepEqual(pixels.left, [0,0,0,0]); assert.deepEqual(pixels.right, [0,0,0,0]) }
    }
    await open()
    await picker.getByText('Image', { exact: true }).click()
    await picker.locator('input[type=file]').setInputFiles(svgPath)
    await expect(picker.locator('.icon-image-crop')).toBeVisible()
    await expect.poll(() => picker.locator('.reactEasyCrop_CropArea').evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(130)
    await expect(done).toBeEnabled()
    await expect(picker.locator('.icon-image-info')).toContainText('SVG · Vector')
    await picker.locator('.icon-image-canvas').hover()
    await expect(page.getByRole('tooltip')).toContainText('Original image')
    await expect(page.getByRole('tooltip')).toContainText(svgPath)
    if (process.env.ANAS_E2E_ICON_SCREENSHOT) await page.screenshot({ path: `${process.env.ANAS_E2E_ICON_SCREENSHOT}-info-original.png` })
    await page.mouse.move(20, 20)
    await picker.getByRole('button', { name: 'Reset', exact: true }).click()
    await expect(done).toBeEnabled()
    await picker.getByRole('button', { name: 'Rotate right', exact: true }).click()
    await picker.getByRole('slider').focus()
    await page.keyboard.press('ArrowRight')
    await expect(done).toBeEnabled()
    const editorCanvasBounds = await picker.locator('.icon-image-canvas').boundingBox()
    if (process.env.ANAS_E2E_ICON_SCREENSHOT) await page.screenshot({ path: `${process.env.ANAS_E2E_ICON_SCREENSHOT}-crop.png` })
    await done.click()
    await expect(picker).toHaveCount(0)
    const image = (await avatar()).icon
    assert.equal(image.type, 'image')
    const bytes = Buffer.from(image.data.split(',')[1], 'base64')
    assert.equal(bytes.toString(), svg)
    const pixels = await sampleIcon(page)
    assert.deepEqual(pixels.corner, [0,0,0,0])
    assert.deepEqual(pixels.center, [225,69,101,255])
    await assert.rejects(stat(join(root, 'config/assets')), { code: 'ENOENT' })
    assert.equal(image.edit, undefined)
    assert.equal(image.svgTransform.rotation, 90)
    const pngPath = join(root, 'final.png')
    await writeFile(pngPath, await readFile(widePngPath))
    await open()
    await expect(picker.getByRole('slider')).toHaveAttribute('aria-disabled', 'false')
    await expect.poll(async () => Math.abs(Number(await picker.getByRole('slider').getAttribute('aria-valuenow')) - 1.01)).toBeLessThan(0.001)
    await expect(picker.getByRole('checkbox', { name: labels.keep_image_info })).toHaveCount(0)
    const restoredCanvas = await picker.locator('.icon-image-canvas').boundingBox()
    assert.ok(Math.abs(restoredCanvas.width - editorCanvasBounds.width) < 1)
    await done.click(); await expect(picker).toHaveCount(0)
    assert.deepEqual((await avatar()).icon, image)

    // The embedded vector remains editable after deleting the imported file.
    await rm(svgPath)
    await open()
    await expect(picker.getByRole('button', { name: 'Reset', exact: true })).toBeEnabled()
    await expect(picker.getByRole('checkbox')).toHaveCount(0)
    await expect(picker.locator('.icon-image-info')).toContainText('SVG · Vector')
    await done.click(); await expect(picker).toHaveCount(0)
    assert.deepEqual((await avatar()).icon, image)
    await page.reload()
    await expect(page.locator('.sidebar-profile-header .ui-icon-image-transformed')).toBeVisible()
    assert.deepEqual((await avatar()).icon, image)
    await page.locator('.sidebar-profile-header .ui-avatar').click()
    for (const size of [32, 128, 256]) {
      const pixels = await sampleIcon(page, undefined, size)
      assert.deepEqual(pixels.center, [225,69,101,255])
      assert.deepEqual(pixels.corner, [0,0,0,0])
    }
    await writeFile(svgPath, svg)

    // Bitmap source information is opt-in; missing originals preserve the final image.
    await open()
    await picker.locator('input[type=file]').setInputFiles(widePngPath)
    await expect(done).toBeEnabled()
    const keep = picker.getByRole('checkbox', { name: labels.keep_image_info })
    const keepLabel = picker.locator('.ui-checkbox-field-label').filter({ hasText: labels.keep_image_info })
    const normalKeepColor = await keepLabel.evaluate(element => globalThis.getComputedStyle(element).color)
    await expect(keep).not.toBeChecked()
    await keep.check()
    await done.click(); await expect(picker).toHaveCount(0)
    const bitmap = (await avatar()).icon
    assert.equal(bitmap.edit.sourcePath, widePngPath)
    const originalBytes = await readFile(widePngPath)
    await rm(widePngPath)
    await open()
    await expect(picker.locator('.icon-image-preview')).toBeVisible()
    await expect(emptyCanvas).toHaveCount(0)
    await expect(picker.getByRole('button', { name: labels.upload_icon, exact: true })).toBeEnabled()
    await expect(picker.getByRole('button', { name: 'Reset', exact: true })).toBeDisabled()
    await expect(keep).toBeChecked()
    await expect(keep).toBeEnabled()
    await expect(keep).toHaveAccessibleDescription(labels.image_source_unavailable)
    await expect(keepLabel).not.toHaveCSS('color', normalKeepColor)
    if (process.env.ANAS_E2E_ICON_SCREENSHOT) await picker.screenshot({ path: `${process.env.ANAS_E2E_ICON_SCREENSHOT}-missing-source.png` })
    await keep.uncheck()
    await expect(keep).toBeDisabled()
    await expect(keep).not.toHaveAccessibleDescription(labels.image_source_unavailable)
    await expect(keepLabel).toHaveCSS('color', normalKeepColor)
    await done.click(); await expect(picker).toHaveCount(0)
    assert.deepEqual((await avatar()).icon, { type: 'image', data: bitmap.data })
    await writeFile(widePngPath, originalBytes)

    // Exercise the same one-time request consumer used by update_config, in the real main process.
    const settingsPath = join(root, 'config/settings.json')
    for (const request of [{ type: 'image', path: svgPath }, { type: 'image', path: tallSvgPath }, { type: 'image', path: widePngPath }, { type: 'image', path: tallPngPath }, { type: 'image', path: pngPath }, { type: 'emoji', emoji: '👩🏽‍💻' }, { type: 'default' }, { type: 'icon', name: 'pineapple', color: 'green' }]) {
      const settings = JSON.parse(await readFile(settingsPath, 'utf8'))
      settings.profile.assistant.new_avatar = request
      await writeFile(settingsPath, JSON.stringify(settings))
      await page.evaluate(() => globalThis.gale.config.get())
      const actual = await avatar()
      if (request.type === 'default') assert.equal(actual.source, 'default')
      else {
        assert.equal(actual.icon.type, request.type)
        if (request.type !== 'image') assert.deepEqual(actual.icon, request)
        else {
          assert.equal(actual.icon.edit, undefined)
          assert.equal(actual.icon.svgTransform, undefined)
          assertFullImage(await sampleIcon(page), request.path === tallSvgPath || request.path === tallPngPath)
        }
      }
      assert.equal(JSON.parse(await readFile(settingsPath, 'utf8')).profile.assistant.new_avatar, null)
    }
    await page.reload()
    await expect(page.locator('.sidebar-profile-header [data-icon-color="green"]')).toBeVisible()
    await page.locator('.sidebar-profile-header .ui-avatar').click()
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(720, 520))
    await open()
    await expect(done).toBeInViewport()
    await picker.getByText('Image', { exact: true }).click()
    await picker.locator('input[type=file]').setInputFiles(svgPath)
    await expect(done).toBeEnabled()
    await expect(done).toBeInViewport()
    if (process.env.ANAS_E2E_ICON_SCREENSHOT) await page.screenshot({ path: `${process.env.ANAS_E2E_ICON_SCREENSHOT}-small.png` })
    await picker.getByRole('button', { name: 'Cancel', exact: true }).click()
    assert.deepEqual((await avatar()).icon, { type: 'icon', name: 'pineapple', color: 'green' })
    await open()
    await picker.getByText('Image', { exact: true }).click()
    await picker.locator('input[type=file]').setInputFiles(widePngPath)
    await expect(done).toBeEnabled()
    const smallEditorBounds = await picker.boundingBox()
    await done.click(); await expect(picker).toHaveCount(0)
    await open()
    await expect(picker.getByRole('button', { name: 'Reset', exact: true })).toBeDisabled()
    await expect(done).toBeInViewport()
    const smallPreviewBounds = await picker.boundingBox()
    assert.ok(Math.abs(smallPreviewBounds.width - smallEditorBounds.width) < 1)
    assert.ok(Math.abs(smallPreviewBounds.height - smallEditorBounds.height) < 1)
    if (process.env.ANAS_E2E_ICON_SCREENSHOT) await page.screenshot({ path: `${process.env.ANAS_E2E_ICON_SCREENSHOT}-preview-small.png` })
    await picker.getByRole('button', { name: 'Cancel', exact: true }).click()
    assert.deepEqual(errors, [])
    console.log('Shared icons passed: full landscape/portrait SVG and PNG, 0.5–10 zoom, rotation, persistent SVG content/transforms, opt-in bitmap source controls, centered tool imports, one-time requests, reload and small-window layout.')
  } finally {
    await closeElectronTestApplication(application)
    await rm(root, { recursive: true, force: true })
  }
}

module.exports = { verifyIcons, sampleIcon }
