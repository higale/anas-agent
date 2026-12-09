const assert = require('node:assert/strict')
const { createWriteStream } = require('node:fs')
const { cp, mkdtemp, mkdir, rm, readFile, readdir, writeFile } = require('node:fs/promises')
const { createServer } = require('node:http')
const { tmpdir } = require('node:os')
const { join, relative, resolve } = require('node:path')
const { _electron: electron } = require('playwright')
const { expect } = require('playwright/test')
const { ZipFile } = require('yazl')
const { pluginPage, pluginGeometry, pluginWindow, windowCount, tooltipPage, observeStableControls } = require('./electron-plugin-helpers.cjs')

async function zipExample(directory, archive, prefix = '') {
  const files = await readdir(directory, { recursive: true, withFileTypes: true })
  await new Promise((resolve, reject) => {
    const zip = new ZipFile()
    const output = createWriteStream(archive)
    output.on('close', resolve)
    output.on('error', reject)
    zip.on('error', reject)
    zip.outputStream.on('error', reject)
    zip.outputStream.pipe(output)
    for (const file of files) {
      if (!file.isFile()) continue
      const path = join(file.parentPath, file.name)
      zip.addFile(path, `${prefix}${relative(directory, path).replaceAll('\\', '/')}`)
    }
    zip.end()
  })
}

async function checkInstallDialogLanguages(application, page) {
  await application.evaluate(({ dialog }) => {
    globalThis.__originalInstallDialog = dialog.showOpenDialog
    dialog.showOpenDialog = async (...args) => {
      globalThis.__pluginInstallDialog = args.at(-1)
      return { canceled: true, filePaths: [] }
    }
  })
  try {
    const systemLocale = await application.evaluate(({ app }) => app.getLocale())
    const english = ['Install plugin', 'Plugin ZIP', 'Plugin manifest (PLUGIN.json)']
    const chinese = ['安装插件', '插件 ZIP', '插件清单（PLUGIN.json）']
    const french = ['Installer un plugin', english[1], english[2]]
    const systemTexts = { zh: chinese, fr: french }[systemLocale.toLowerCase().split('-')[0]] ?? english
    for (const [language, [title, zip, manifest]] of [
      ['zh-CN', chinese],
      ['fr', french],
      ['system', systemTexts],
      ['en', english]
    ]) {
      await page.evaluate(language => globalThis.gale.config.updateSettings({ language }), language)
      assert.equal(await page.evaluate(() => globalThis.gale.plugins.install()), null)
      const options = await application.evaluate(() => globalThis.__pluginInstallDialog)
      assert.equal(options.title, title)
      assert.deepEqual(options.properties, ['openFile'])
      assert.deepEqual(options.filters, [
        { name: zip, extensions: ['zip'] },
        { name: manifest, extensions: ['json'] }
      ])
    }
  } finally {
    await application.evaluate(({ dialog }) => {
      dialog.showOpenDialog = globalThis.__originalInstallDialog
      delete globalThis.__originalInstallDialog
    })
    await page.evaluate(() => globalThis.gale.config.updateSettings({ language: 'en' }))
  }
}

async function checkNotepadLanguages(application, page, sidebar, popup) {
  const shell = await pluginWindow(application, popup)
  await popup.locator('#draft').fill('Window language draft')
  for (const [language, title, save, status] of [
    ['zh-CN', '记事本', '保存', '未保存'],
    ['fr', 'Bloc-notes', 'Save', 'Unsaved'],
    ['en', 'Notepad', 'Save', 'Unsaved']
  ]) {
    await page.evaluate(language => globalThis.gale.config.updateSettings({ language }), language)
    for (const [view, value] of [[sidebar, 'Unsaved page state'], [popup, 'Window language draft']]) {
      await view.evaluate(() => globalThis.dispatchEvent(new Event('focus')))
      await expect(view.locator('#save')).toHaveText(save, { timeout: 10000 })
      await expect(view.locator('#draft')).toHaveAccessibleName(title)
      await expect(view.locator('#status')).toHaveText(status)
      await expect(view.locator('#draft')).toHaveValue(value)
      await expect(view.locator('html')).toHaveAttribute('lang', language)
      await expect(view.locator('#language-warning')).toBeHidden()
    }
    await expect(shell.locator('.panel-window-titlebar > strong')).toHaveText(title)
    if (language === 'zh-CN') await popup.locator('body').screenshot({ path: join(tmpdir(), 'anas-notepad-chinese.png') })
    if (language === 'en') await sidebar.locator('body').screenshot({ path: join(tmpdir(), 'anas-notepad-english.png') })
  }
}

async function checkTopbarActions(page) {
  const layouts = await page.locator('.topbar').evaluate(topbar => {
    const title = topbar.querySelector('.thread-topbar-title')
    const original = title.textContent
    try {
      return ['Short', 'A long conversation title '.repeat(20)].map(text => {
        title.textContent = text
        const actions = topbar.querySelector('.topbar-actions')
        const buttons = [...actions.querySelectorAll('button')].map(button => button.getBoundingClientRect().toJSON())
        return {
          gap: topbar.getBoundingClientRect().right - buttons.at(-1).right,
          padding: parseFloat(globalThis.getComputedStyle(topbar).paddingRight),
          titleRight: title.getBoundingClientRect().right,
          actionsLeft: actions.getBoundingClientRect().left,
          buttons
        }
      })
    } finally {
      title.textContent = original
    }
  })
  for (const layout of layouts) {
    assert.ok(Math.abs(layout.gap - layout.padding) < 1, `Toolbar right spacing must survive a long title: ${JSON.stringify(layout)}`)
    assert.ok(layout.titleRight <= layout.actionsLeft, 'Conversation titles must yield space to toolbar actions.')
    assert.ok(layout.buttons.every(button => Math.abs(button.width - button.height) < 1), 'Toolbar icon buttons must keep their full square size.')
  }
}

async function checkPanelResize(application, page, frame) {
  const panel = page.locator('.workspace-panels')
  const handle = page.locator('.workspace-panel-resize')
  const initial = await panel.boundingBox()
  const target = await handle.boundingBox()
  const drawer = await panel.evaluate(element => element.classList.contains('workspace-panels-drawer'))
  assert.equal(target.width, 13, 'The resize target must include the 1px border, 2px to its left and 10px to its right.')
  // Chromium snaps CSS borders to physical pixels at fractional display scales.
  const pixel = await page.evaluate(() => 1 / globalThis.devicePixelRatio)
  assert.ok(Math.abs(target.x + 2 - initial.x) < pixel, 'The resize target must extend 2px to the left of the panel border, within one physical pixel.')
  for (const [offset, movement] of [[-1, -40], [10, 40]]) {
    const bounds = await panel.boundingBox()
    const grip = await handle.boundingBox()
    const conversation = await page.locator('.agent-message-panel').boundingBox()
    const content = await pluginGeometry(application, frame)
    if (drawer) {
      assert.ok(conversation.x + conversation.width > grip.x + grip.width, 'The drawer must overlay the conversation without reserving space.')
      assert.equal(await page.locator('.agent-chat-body').evaluate(element => globalThis.getComputedStyle(element).paddingRight), '0px')
    } else assert.ok(conversation.x + conversation.width <= grip.x + pixel, 'The conversation scrollbar must stay outside the resize target.')
    assert.ok(Math.abs(content.x - bounds.x - 1) < 1 && Math.abs(content.x + content.width - bounds.x - bounds.width) < 1,
      'Panel content must fill the area inside its border, underneath the resize target.')
    await checkTopbarActions(page)
    const y = content.y + content.height / 2
    const x = bounds.x + offset
    const hits = await page.evaluate(({ x, top, height }) => [0.1, 0.5, 0.9].map(fraction => (
      Boolean(globalThis.document.elementFromPoint(x, top + height * fraction)?.closest('.workspace-panel-resize'))
    )), { x, top: content.y, height: content.height })
    assert.ok(hits.every(Boolean), `Plugin panel divider must respond at offset ${offset}px from its edge: ${JSON.stringify(hits)}`)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + movement, y, { steps: 8 })
    await page.mouse.up()
    const expected = Math.round(bounds.width - movement)
    await expect.poll(() => page.evaluate(async () => (await globalThis.gale.config.get()).settings.workspacePanelWidth)).toBe(expected)
    await expect.poll(async () => Math.round((await panel.boundingBox()).width)).toBe(expected)
    await expect.poll(async () => {
      const slot = await page.locator('[data-plugin-panel="example-notepad"]').boundingBox()
      const rendered = await pluginGeometry(application, frame)
      return Math.abs(slot.x - rendered.x) + Math.abs(slot.width - rendered.width)
    }).toBeLessThan(2)
    await expect(frame.locator('#draft')).toHaveValue('Unsaved page state')
  }
  assert.equal(Math.round((await panel.boundingBox()).width), Math.round(initial.width))
  await frame.locator('#draft').click()
  await expect(frame.locator('#draft')).toBeFocused()
}

async function checkLifecycle(application, page, directory) {
  const source = join(directory, 'plugin-fixture')
  await mkdir(source)
  const responses = []
  const server = createServer((_request, response) => responses.push(response))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ version: 0, id: 'lifecycle-test', name: 'Lifecycle test', plugin_version: '1.0.0', api_version: 2, ui: 'index.html', backend: 'backend.cjs' }))
    await writeFile(join(source, 'index.html'), `<html><body><script src="/_anas/sdk.js"></script><script src="app.js"></script>Slow image<img src="http://127.0.0.1:${server.address().port}/slow.png"></body></html>`)
    await writeFile(join(source, 'app.js'), 'anas.registerLifecycle({prepare: async () => null}); anas.ready();')
    await writeFile(join(source, 'backend.cjs'), `
      const fs = require('node:fs/promises'); const path = require('node:path'); let directory;
      module.exports = {
        activate(context) { directory = context.dataDirectory },
        async call(_method, params) {
          await fs.appendFile(path.join(directory, 'executions.log'), params.id + '\\n');
          while (!(await fs.stat(path.join(directory, 'release')).catch(() => false))) await new Promise(resolve => setTimeout(resolve, 20));
          return params.id;
        },
        async deactivate() {
          await fs.appendFile(path.join(directory, 'executions.log'), 'deactivate\\n');
          if (await fs.stat(path.join(directory, 'fail-cleanup')).catch(() => false)) throw new Error('cleanup unavailable');
        }
      };
    `)
    await application.evaluate(({ dialog }, source) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] }) }, join(source, 'PLUGIN.json'))
    await page.evaluate(() => globalThis.gale.plugins.install())
    await page.evaluate(() => {
      globalThis.pluginWindowResult = undefined
      void globalThis.gale.plugins.openWindow('lifecycle-test').then(() => { globalThis.pluginWindowResult = 'opened' }, error => { globalThis.pluginWindowResult = String(error) })
    })
    await expect.poll(() => responses.length).toBeGreaterThan(0)
    await expect.poll(() => page.evaluate(() => globalThis.pluginWindowResult)).toBe('opened')
    // The image remains pending throughout these operations, including closing the window.
    await page.evaluate(() => {
      globalThis.pluginDataResult = undefined
      void globalThis.gale.plugins.invoke('example-notepad', 'data.set', { key: 'parallel', value: 42 }).then(() => { globalThis.pluginDataResult = 'saved' })
    })
    await expect.poll(() => page.evaluate(() => globalThis.pluginDataResult)).toBe('saved')
    await page.evaluate(() => globalThis.gale.plugins.setEnabled('lifecycle-test', false))
    await expect.poll(() => windowCount(application)).toBe(1)
    responses.forEach(response => response.end())
    await page.evaluate(() => globalThis.gale.plugins.setEnabled('lifecycle-test', true))
    await page.evaluate(() => globalThis.gale.plugins.startBackend('lifecycle-test'))
    await page.evaluate(() => {
      globalThis.pluginCallResults = []
      globalThis.pluginCalls = Promise.all([1, 2, 3].map(id => globalThis.gale.plugins.invoke('lifecycle-test', 'backend.call', { method: 'work', params: { id } }).then(
        value => { globalThis.pluginCallResults.push({ status: 'fulfilled', value }) },
        error => { globalThis.pluginCallResults.push({ status: 'rejected', reason: String(error) }) }
      )))
    })
    const log = join(directory, 'db/plugins/lifecycle-test/executions.log')
    await expect.poll(() => readFile(log, 'utf8').catch(() => '')).toBe('1\n')
    await page.evaluate(() => { globalThis.pluginStop = globalThis.gale.plugins.stopBackend('lifecycle-test') })
    await expect.poll(() => page.evaluate(() => globalThis.pluginCallResults.length), { timeout: 2000 }).toBe(2)
    // Cleanup starts before accepted calls settle; queued calls must never execute.
    await expect.poll(() => readFile(log, 'utf8')).toBe('1\ndeactivate\n')
    await writeFile(join(directory, 'db/plugins/lifecycle-test/release'), '')
    await page.evaluate(() => Promise.all([globalThis.pluginStop, globalThis.pluginCalls]))
    assert.equal(await readFile(log, 'utf8'), '1\ndeactivate\n')
    const results = await page.evaluate(() => globalThis.pluginCallResults)
    assert.deepEqual(results.filter(result => result.status === 'fulfilled'), [{ status: 'fulfilled', value: 1 }])
    assert.ok(results.filter(result => result.status === 'rejected').every(result => result.reason.includes('before this request started')))
    await writeFile(join(directory, 'db/plugins/lifecycle-test/fail-cleanup'), '')
    await page.evaluate(() => globalThis.gale.plugins.startBackend('lifecycle-test'))
    await assert.rejects(page.evaluate(() => globalThis.gale.plugins.stopBackend('lifecycle-test')), /cleanup failed: cleanup unavailable/)
    assert.equal(await page.evaluate(async () => (await globalThis.gale.plugins.list()).find(item => item.id === 'lifecycle-test').backendStatus), 'failed')
    await page.evaluate(() => globalThis.gale.plugins.uninstall('lifecycle-test'))
  } finally {
    responses.forEach(response => response.end())
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}

async function openPluginHome(page, name) {
  const back = page.getByRole('button', { name: 'Back to app', exact: true })
  if (await back.isVisible()) await back.click()
  if (await page.locator('.workspace-panels-drawer').isVisible()) {
    await page.getByRole('button', { name: 'Hide right workspace', exact: true }).click()
  }
  await page.getByRole('button', { name: 'Workspace menu', exact: true }).click()
  await page.getByRole('menuitem', { name, exact: true }).click()
}

async function checkWorkspaceMenu(application, page, settings) {
  const toggle = page.getByRole('checkbox', { name: 'Title bar icon', exact: true })
  await expect(toggle).not.toBeChecked()
  const heading = page.locator('.plugin-settings .settings-detail-heading [data-selection="multiple"]')
  const verifyToggle = await observeStableControls(page, heading)
  await toggle.click()
  await expect(toggle).toBeChecked()
  await expect(heading).not.toHaveAttribute('aria-busy', 'true')
  await verifyToggle()
  const location = page.getByRole('radiogroup', { name: 'Home page opens in', exact: true })
  await expect(location.getByRole('radio', { name: 'Sidebar', exact: true })).toBeChecked()
  const verifyLocation = await observeStableControls(page, location)
  await location.getByText('Window', { exact: true }).click()
  await expect(location.getByRole('radio', { name: 'Window', exact: true })).toBeChecked()
  await expect(location).not.toHaveAttribute('aria-busy', 'true')
  await verifyLocation()
  await location.getByText('Sidebar', { exact: true }).click()
  await expect(location.getByRole('radio', { name: 'Sidebar', exact: true })).toBeChecked()
  await expect(location).not.toHaveAttribute('aria-busy', 'true')
  await mkdir(resolve('tmp'), { recursive: true })
  await page.locator('.plugin-settings').screenshot({ path: resolve('tmp/plugin-launch-settings.png') })
  await page.getByRole('button', { name: 'Back to app', exact: true }).click()
  const shortcut = page.locator('.topbar').getByRole('button', { name: 'Notepad', exact: true })
  await expect(shortcut).toBeVisible()
  await page.getByRole('button', { name: 'Workspace menu', exact: true }).click()
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem', { name: 'File changes', exact: true })).toBeVisible()
  await menu.screenshot({ path: resolve('tmp/workspace-menu.png') })
  const plugins = menu.getByRole('group', { name: 'Plugins', exact: true })
  await expect(plugins.getByRole('menuitem', { name: 'Notepad', exact: true })).toBeVisible()
  await plugins.getByRole('menuitem', { name: 'Plugin settings', exact: true }).click()
  await expect(toggle).toBeChecked()
  await page.getByRole('button', { name: 'Back to app', exact: true }).click()
  await shortcut.click()
  await pluginPage(application, 'example-notepad')
  const home = await page.evaluate(() => globalThis.gale.panels.list().then(views => views.find(view => view.content.pluginId === 'example-notepad' && view.content.instanceId === 'main')))
  await page.evaluate(id => globalThis.gale.panels.move(id, 'window'), home.viewId)
  await expect.poll(() => windowCount(application)).toBe(2)
  await shortcut.click()
  const homes = await page.evaluate(() => globalThis.gale.panels.list().then(views => views.filter(view => view.content.pluginId === 'example-notepad' && view.content.instanceId === 'main')))
  assert.equal(homes.length, 1, 'The titlebar shortcut must reuse the existing home.')
  assert.equal(homes[0].location, 'window')
  await page.evaluate(id => globalThis.gale.panels.close(id), home.viewId)
  await expect.poll(() => windowCount(application)).toBe(1)
  await settings()
  const verifyEnabled = await observeStableControls(page, heading)
  await page.getByRole('checkbox', { name: 'Enabled', exact: true }).click()
  await expect(heading).not.toHaveAttribute('aria-busy', 'true')
  await verifyEnabled()
  await expect(toggle).toBeChecked()
  await expect(toggle).toBeEnabled()
  await page.getByRole('button', { name: 'Back to app', exact: true }).click()
  await expect(shortcut).toHaveCount(0)
  await settings()
  await page.getByRole('checkbox', { name: 'Enabled', exact: true }).click()
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
}

async function checkForms(application, page, directory, settings) {
  const source = join(directory, 'form-fixture')
  await mkdir(join(source, 'assets'), { recursive: true })
  await cp(join(process.cwd(), 'data/examples/plugins/notepad/assets/save.svg'), join(source, 'assets/save.svg'))
  await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ version: 0, id: 'form-test', name: 'Form test', plugin_version: '1.0.0', api_version: 2, ui: 'index.html' }))
  await writeFile(join(source, 'index.html'), '<html><body><script src="/_anas/sdk.js"></script><form id="form"><input id="name" required><button id="submit">Submit</button></form><output id="count">0</output><form id="navigation" action="https://example.com/blocked"><button id="navigate">Navigate</button></form><script src="app.js"></script></body></html>')
  await writeFile(join(source, 'app.js'), `(async () => {
    const state = (await anas.getContext()).restoreState;
    const name = document.getElementById('name'), count = document.getElementById('count');
    if (state) { name.value = state.name; count.textContent = state.count; }
    document.getElementById('form').addEventListener('submit', event => { event.preventDefault(); count.textContent = String(Number(count.textContent) + 1); });
    anas.registerLifecycle({ prepare: async () => ({ name: name.value, count: count.textContent }) });
    anas.onToolbarAction(async id => { if (id.startsWith('action-')) { document.body.dataset.action = id; return; } if (id !== 'save') throw new Error('Wrong action'); count.textContent = String(Number(count.textContent) + 1); await new Promise(resolve => { globalThis.completeAction = resolve }); });
    await anas.setToolbar({ status: { label: 'Ready', tone: 'success' }, actions: [{ id: 'save', label: 'Save fixture', icon: 'assets/save.svg' }] });
    await anas.ready();
  })().catch(() => anas.failed());`)
  await application.evaluate(({ dialog }, source) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] }) }, join(source, 'PLUGIN.json'))
  await page.evaluate(() => globalThis.gale.plugins.install())
  await settings()
  await page.getByRole('button', { name: 'Form test', exact: true }).click()
  await openPluginHome(page, 'Form test')
  let frame = await pluginPage(application, 'form-test')
  await frame.locator('#submit').click()
  await expect(frame.locator('#count')).toHaveText('0')
  await frame.locator('#name').fill('Example')
  await frame.locator('#name').press('Enter')
  await expect(frame.locator('#count')).toHaveText('1')
  await frame.locator('#submit').click()
  await expect(frame.locator('#count')).toHaveText('2')
  await frame.evaluate(() => { void globalThis.anas.moveView('window'); })
  frame = await pluginPage(application, 'form-test', 'main', 'window')
  const shell = await pluginWindow(application, frame)
  await expect(shell.getByRole('status')).toHaveText('Ready')
  const saveButton = shell.getByRole('button', { name: 'Save fixture', exact: true })
  await expect.poll(() => saveButton.locator('img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0)
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => globalThis.gale.config.updateSettings({ theme }), theme)
    await expect(shell.locator('html')).toHaveAttribute('data-theme', theme)
    const visible = await saveButton.screenshot({ path: join(tmpdir(), `anas-toolbar-${theme}.png`) })
    await saveButton.locator('img').evaluate(icon => { icon.style.opacity = '0' })
    const hidden = await saveButton.screenshot()
    await saveButton.locator('img').evaluate(icon => { icon.style.opacity = '' })
    assert.notDeepEqual(visible, hidden, 'Package icons must draw actual pixels, not only load an invisible image')
  }
  const beforeTooltip = await pluginGeometry(application, frame)
  await shell.getByRole('button', { name: 'Save fixture', exact: true }).hover()
  const tip = await tooltipPage(application, 'Save fixture')
  assert.deepEqual(await pluginGeometry(application, frame), beforeTooltip, 'Tooltip must not hide, resize, or replace the iframe')
  assert.equal(tip, shell, 'Tooltip belongs to the same DOM window')
  await shell.mouse.move(200, 18)
  await expect(shell.getByRole('tooltip')).toHaveCount(0)
  await shell.getByRole('button', { name: 'Save fixture', exact: true }).click()
  await expect(frame.locator('#count')).toHaveText('3')
  await expect(shell.getByRole('button', { name: 'Save fixture', exact: true })).toBeDisabled()
  await frame.evaluate(() => globalThis.completeAction())
  await expect(shell.getByRole('button', { name: 'Save fixture', exact: true })).toBeEnabled()
  await frame.evaluate(async () => {
    await globalThis.anas.setToolbar({ status: { label: 'Ready', tone: 'success' }, actions: Array.from({ length: 12 }, (_, index) => ({
      id: `action-${index}`, label: `Toolbar action ${index}`, icon: 'assets/save.svg', disabled: index === 10, ...(index === 11 ? { pressed: true } : {})
    })) })
  })
  const nativeWindow = await application.browserWindow(shell)
  const originalBounds = await nativeWindow.evaluate(window => window.getBounds())
  await nativeWindow.evaluate(window => window.setSize(400, 480))
  await expect(shell.getByRole('button', { name: 'More', exact: true })).toBeVisible()
  const menuGeometry = await pluginGeometry(application, frame)
  await shell.getByRole('button', { name: 'More', exact: true }).click()
  await expect(shell.getByRole('menuitemcheckbox', { name: 'Toolbar action 11', checked: true })).toBeVisible()
  await expect(shell.getByRole('menuitem', { name: 'Toolbar action 10' })).toHaveAttribute('aria-disabled', 'true')
  await expect.poll(() => shell.getByRole('menuitemcheckbox', { name: 'Toolbar action 11' }).locator('img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0)
  assert.deepEqual(await pluginGeometry(application, frame), menuGeometry, 'Overflow menus must keep plugin content visible and stable')
  await shell.getByRole('menuitemcheckbox', { name: 'Toolbar action 11' }).click()
  await expect(frame.locator('body')).toHaveAttribute('data-action', 'action-11')
  await nativeWindow.evaluate((window, bounds) => window.setBounds(bounds), originalBounds)
  await expect(shell.getByRole('button', { name: 'Toolbar action 11', pressed: true })).toBeVisible()
  await expect(shell.getByRole('button', { name: 'More', exact: true })).toHaveCount(0)
  await shell.getByRole('button', { name: 'Move to side panel', exact: true }).hover()
  await tooltipPage(application, 'Move to side panel')
  await shell.getByRole('button', { name: 'Move to side panel', exact: true }).click()
  frame = await pluginPage(application, 'form-test')
  await expect(frame.locator('#count')).toHaveText('3')
  const navigations = []
  const violations = []
  const observe = request => { if (request.url().startsWith('https://example.com/blocked')) navigations.push(request.url()) }
  const consoleMessage = message => { if (message.text().includes('form-action')) violations.push(message.text()) }
  page.on('request', observe)
  page.on('console', consoleMessage)
  await frame.locator('#navigate').click({ noWaitAfter: true })
  await expect.poll(() => violations.length).toBeGreaterThan(0)
  assert.deepEqual(navigations, [])
  page.off('request', observe)
  page.off('console', consoleMessage)
  await page.evaluate(() => globalThis.gale.plugins.uninstall('form-test'))
}

async function checkBackup(application, page, directory) {
  const backups = await mkdtemp(join(tmpdir(), 'anas-plugin-backups-'))
  const previousDocuments = await application.evaluate(({ app }) => app.getPath('documents'))
  // Plugin/settings notifications may still be refreshing data. Retry only an
  // operation refused by the idle check; failures after admission must surface.
  async function whenDataIdle(operation) {
    let result
    await expect.poll(async () => {
      try { result = await operation(); return true }
      catch (error) {
        if (String(error).includes('Application data is busy.')) return false
        throw error
      }
    }, { timeout: 10000 }).toBe(true)
    return result
  }
  try {
    await application.evaluate(({ app }, directory) => app.setPath('documents', directory), backups)
    await application.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, join(backups, 'plugins.zip'))
    await page.evaluate(() => globalThis.gale.plugins.startBackend('example-backend'))
    await mkdir(join(directory, 'examples/plugins'), { recursive: true })
    await writeFile(join(directory, 'examples/plugins/README.md'), 'Stale example documentation')
    await writeFile(join(directory, 'examples/obsolete.txt'), 'Preserve the old example tree')
    const backup = await whenDataIdle(() => page.evaluate(() => globalThis.gale.app.backupData()))
    assert.ok(backup?.path)
    assert.equal(await page.evaluate(async () => (await globalThis.gale.plugins.list()).find(item => item.id === 'example-backend').backendStatus), 'running', 'Backup must resume the previously running backend after taking its snapshot.')
    await page.evaluate(() => globalThis.gale.plugins.invoke('example-notepad', 'data.set', { key: 'draft', value: 'Changed after backup' }))
    const home = await page.evaluate(() => globalThis.gale.panels.list().then(views => views.find(view => view.content.pluginId === 'example-notepad' && view.content.instanceId === 'main')))
    assert.ok(home)
    await page.evaluate(id => globalThis.gale.panels.close(id), home.viewId)
    await page.evaluate(() => globalThis.gale.plugins.openWindow('example-notepad'))
    await expect.poll(() => windowCount(application)).toBe(2)
    await page.evaluate(() => globalThis.gale.plugins.startBackend('example-backend'))
    await whenDataIdle(() => page.evaluate(path => globalThis.gale.app.restoreData(path), backup.path))
    assert.equal(await readFile(join(directory, 'examples/plugins/README.md'), 'utf8'), 'Stale example documentation')
    assert.equal(await readFile(join(directory, 'examples/obsolete.txt'), 'utf8'), 'Preserve the old example tree')
    await expect.poll(() => windowCount(application)).toBe(1)
    assert.equal((await page.evaluate(() => globalThis.gale.panels.list())).length, 0)
    assert.equal(await page.evaluate(() => globalThis.gale.plugins.invoke('example-notepad', 'data.get', { key: 'draft' })), 'Plugin saved draft')
    assert.equal(await page.evaluate(async () => (await globalThis.gale.plugins.list()).find(item => item.id === 'example-backend').backendStatus), 'stopped')
  } finally {
    await application.evaluate(({ app }, directory) => app.setPath('documents', directory), previousDocuments)
    await rm(backups, { recursive: true, force: true })
  }
}

async function checkHomePolicies(application, page, directory) {
  for (const location of ['window', 'sidebar']) {
    const id = `home-${location}`
    const source = join(directory, id)
    await mkdir(source)
    await writeFile(join(source, 'PLUGIN.json'), JSON.stringify({ version: 0, id, name: id, plugin_version: '1.0.0', api_version: 2,
      ui: 'index.html', home: { locations: [location] } }))
    await writeFile(join(source, 'index.html'), '<script src="/_anas/sdk.js"></script><script src="app.js"></script><p>Home fixture</p>')
    await writeFile(join(source, 'app.js'), 'anas.registerLifecycle({prepare: async () => null}); anas.ready();')
    await application.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, join(source, 'PLUGIN.json'))
    await page.evaluate(() => globalThis.gale.plugins.install())
    await page.getByRole('button', { name: 'Workspace menu', exact: true }).click()
    await page.getByRole('menuitem', { name: id, exact: true }).click()
    const plugin = await pluginPage(application, id, 'main', location)
    if (location === 'window') {
      await expect.poll(() => windowCount(application)).toBe(2)
      const popup = plugin
      await expect(popup.locator('p')).toHaveText('Home fixture')
      assert.deepEqual(await popup.evaluate(() => globalThis.anas.getHome()), { location, locations: [location] })
      await popup.evaluate(() => globalThis.anas.openHome())
      assert.equal(await windowCount(application), 2)
    } else {
      await expect(plugin.locator('p')).toHaveText('Home fixture')
      await assert.rejects(page.evaluate(id => globalThis.gale.plugins.openWindow(id), id), /PANEL_TARGET_UNAVAILABLE|[Uu]nsupported.*location|home location/)
    }
    const other = location === 'window' ? 'sidebar' : 'window'
    await assert.rejects(page.evaluate(({ id, other }) => globalThis.gale.plugins.invoke(id, 'host.openView', { instanceId: 'main', location: other }), { id, other }), /PANEL_TARGET_UNAVAILABLE|[Uu]nsupported.*location|home location/)
    await assert.rejects(page.evaluate(({ id, other }) => globalThis.gale.plugins.invoke(id, 'data.set', { key: 'home_open_location', value: other }), { id, other }), /PANEL_TARGET_UNAVAILABLE|[Uu]nsupported.*location|home location/)
    // Home restrictions do not constrain a plugin's other pages.
    await page.evaluate(({ id, other }) => globalThis.gale.plugins.invoke(id, 'host.openView', { instanceId: 'document', location: other }), { id, other })
    await page.evaluate(id => globalThis.gale.plugins.uninstall(id), id)
    await expect.poll(() => windowCount(application)).toBe(1)
    assert.equal((await page.evaluate(() => globalThis.gale.panels.list())).filter(view => view.content.pluginId === id).length, 0)
  }
}

async function checkReplacement(application, page, directory, repository, settings) {
  const source = join(directory, 'replacement-source'), archive = join(directory, 'replacement.zip')
  await cp(join(repository, 'data/examples/plugins/backend-demo'), source, { recursive: true })
  const manifestPath = join(source, 'PLUGIN.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  manifest.id = 'replacement-test'
  manifest.name = 'Replacement test'
  manifest.plugin_version = '1.0.0'
  await writeFile(manifestPath, JSON.stringify(manifest))
  // Reinstallation is the supported way to replace the obsolete nested layout.
  const obsolete = join(directory, 'plugins/replacement-test')
  await cp(source, join(obsolete, 'package'), { recursive: true })
  await writeFile(join(obsolete, 'installation.json'), '{"version":0,"enabled":false}')
  await mkdir(join(directory, 'db/plugins/replacement-test'), { recursive: true })
  await writeFile(join(directory, 'db/plugins/replacement-test/state.json'), '{"version":0,"values":{"draft":"retained old draft"}}')
  await application.evaluate(({ dialog }, path) => {
    globalThis.__replacementOriginalDialog = dialog.showOpenDialog
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, manifestPath)
  try {
    await settings()
    await page.getByRole('button', { name: 'Install plugin', exact: true }).click()
    const reinstall = page.getByRole('alertdialog')
    await expect(reinstall).toBeVisible()
    await expect(reinstall.getByRole('checkbox', { name: 'Delete plugin data', exact: true })).not.toBeChecked()
    await reinstall.getByRole('button', { name: 'Replace plugin', exact: true }).click()
    await expect(page.locator('.plugin-settings .settings-detail-heading')).toContainText('1.0.0')
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    assert.equal(await page.evaluate(() => globalThis.gale.plugins.invoke('replacement-test', 'data.get', { key: 'draft' })), 'retained old draft')
    await assert.rejects(readFile(join(obsolete, 'package/PLUGIN.json')), { code: 'ENOENT' })
    assert.equal(JSON.parse(await readFile(join(obsolete, 'PLUGIN.json'), 'utf8')).id, 'replacement-test')
    await page.evaluate(async () => {
      await globalThis.gale.plugins.invoke('replacement-test', 'data.set', { key: 'draft', value: 'keep me' })
      await globalThis.gale.plugins.openWindow('replacement-test')
      await globalThis.gale.plugins.invoke('replacement-test', 'backend.call', { method: 'count' })
    })
    const popup = await pluginPage(application, 'replacement-test', 'main', 'window')
    await expect(popup.locator('#call')).toBeVisible()
    await page.bringToFront()
    manifest.plugin_version = '2.0.0'
    await writeFile(manifestPath, JSON.stringify(manifest))
    await zipExample(source, archive)
    await application.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, archive)
    const open = async () => {
      await page.getByRole('button', { name: 'Install plugin', exact: true }).click()
      const dialog = page.getByRole('alertdialog')
      await expect(dialog.getByText('1.0.0', { exact: true })).toBeVisible()
      await expect(dialog.getByText('2.0.0', { exact: true })).toBeVisible()
      return dialog
    }
    let dialog = await open()
    await expect(dialog.getByRole('checkbox', { name: 'Delete plugin data', exact: true })).not.toBeChecked()
    const summary = () => page.evaluate(async () => (await globalThis.gale.plugins.list()).find(item => item.id === 'replacement-test'))
    assert.equal((await summary()).backendStatus, 'running')
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(popup.locator('#call')).toBeVisible()
    assert.equal((await summary()).manifest.pluginVersion, '1.0.0')
    assert.equal((await summary()).backendStatus, 'running')
    await expect.poll(async () => (await readdir(join(directory, 'tmp'))).filter(name => name.startsWith('plugin-install-')).length).toBe(0)
    dialog = await open()
    await page.screenshot({ path: join(tmpdir(), 'anas-plugin-replacement.png') })
    await page.evaluate(() => globalThis.gale.config.updateSettings({ language: 'zh-CN', theme: 'light' }))
    await expect(dialog.getByRole('checkbox', { name: '删除插件数据', exact: true })).not.toBeChecked()
    await page.screenshot({ path: join(tmpdir(), 'anas-plugin-replacement-chinese.png') })
    await page.evaluate(() => globalThis.gale.config.updateSettings({ language: 'en', theme: 'dark' }))
    // Read the registry while the old directory is staged and the new one is not
    // installed yet. Backend shutdown also requests a refresh during this transaction.
    await application.evaluate(({ app }) => {
      const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')
      const fs = require('stubborn-fs').default
      globalThis.__replacementRename = fs.retry.rename
      fs.retry.rename = (...args) => {
        const move = globalThis.__replacementRename(...args)
        return async (from, to) => {
          await move(from, to)
          if (require('node:path').basename(to) === 'previous') {
            await new Promise(resolve => { globalThis.__resumeReplacement = resolve })
          }
        }
      }
    })
    try {
      await dialog.getByRole('button', { name: 'Replace plugin', exact: true }).click()
      await expect.poll(() => application.evaluate(() => Boolean(globalThis.__resumeReplacement))).toBe(true)
      let readFinished = false
      const duringReplacement = page.evaluate(() => globalThis.gale.plugins.list()).then(value => { readFinished = true; return value })
      await new Promise(resolve => setTimeout(resolve, 100))
      const publishedIncompleteSnapshot = readFinished
      await application.evaluate(() => globalThis.__resumeReplacement())
      const refreshed = (await duringReplacement).find(item => item.id === 'replacement-test')
      assert.equal(publishedIncompleteSnapshot, false, 'Registry refresh must wait for replacement to finish')
      assert.equal(refreshed?.manifest?.pluginVersion, '2.0.0')
      assert.equal(refreshed?.error, undefined)
    } finally {
      await application.evaluate(({ app }) => {
        const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')
        globalThis.__resumeReplacement?.()
        require('stubborn-fs').default.retry.rename = globalThis.__replacementRename
        delete globalThis.__replacementRename
        delete globalThis.__resumeReplacement
      })
    }
    await expect.poll(async () => (await summary()).manifest.pluginVersion).toBe('2.0.0')
    await expect.poll(() => windowCount(application)).toBe(1)
    assert.equal((await summary()).backendStatus, 'stopped')
    assert.equal(await page.evaluate(() => globalThis.gale.plugins.invoke('replacement-test', 'data.get', { key: 'draft' })), 'keep me')
    assert.equal((await page.evaluate(() => globalThis.gale.panels.list())).filter(view => view.content.pluginId === 'replacement-test').length, 0)
    // A real shutdown failure must remain visible after the install refresh.
    const backendPath = join(directory, 'plugins/replacement-test', manifest.backend)
    await writeFile(backendPath, `${await readFile(backendPath, 'utf8')}\nmodule.exports.deactivate = async () => { throw new Error('Replacement cleanup failed') }\n`)
    await page.evaluate(() => globalThis.gale.plugins.startBackend('replacement-test'))
    await page.getByRole('button', { name: 'Install plugin', exact: true }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Replace plugin', exact: true }).click()
    const failure = page.locator('.ui-editor [role="alert"]').filter({ hasText: 'Replacement cleanup failed' })
    await expect(failure).toBeVisible()
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Replacement cleanup failed' })).toBeVisible()
    await page.locator('.ui-list-pane-header').getByRole('button', { name: 'Refresh', exact: true }).click()
    await expect.poll(async () => (await summary()).backendError).toContain('Replacement cleanup failed')
    await expect(failure).toBeVisible()
    assert.equal((await summary()).manifest.pluginVersion, '2.0.0')
    assert.equal(await page.evaluate(() => globalThis.gale.plugins.invoke('replacement-test', 'data.get', { key: 'draft' })), 'keep me')
    await page.evaluate(() => globalThis.gale.plugins.setEnabled('replacement-test', false))
    await page.getByRole('button', { name: 'Install plugin', exact: true }).click()
    dialog = page.getByRole('alertdialog')
    await expect(dialog.getByRole('checkbox', { name: 'Delete plugin data', exact: true })).not.toBeChecked()
    await dialog.getByRole('checkbox', { name: 'Delete plugin data', exact: true }).check()
    await dialog.getByRole('button', { name: 'Replace plugin', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Install plugin', exact: true })).toBeEnabled()
    assert.equal((await summary()).enabled, false)
    await assert.rejects(readFile(join(directory, 'db/plugins/replacement-test/state.json')), { code: 'ENOENT' })
    await page.evaluate(() => globalThis.gale.plugins.uninstall('replacement-test', true))
    console.log('Plugin replacement passed: versions, cancel with live page/backend, atomic registry refresh, visible cleanup failures, ZIP update, default data retention, explicit data removal, and enabled-state preservation.')
  } finally {
    await application.evaluate(({ dialog }) => {
      dialog.showOpenDialog = globalThis.__replacementOriginalDialog
      delete globalThis.__replacementOriginalDialog
    })
  }
}

async function main() {
  const repository = resolve(__dirname, '..')
  const directory = await mkdtemp(join(tmpdir(), 'anas-plugin-e2e-'))
  const environment = { ...process.env }
  delete environment.ELECTRON_RUN_AS_NODE
  let application
  try {
    const backendZip = join(directory, 'backend.zip')
    const notepadZip = join(directory, 'notepad.zip')
    const notepadSource = join(directory, 'notepad-source')
    await cp(join(repository, 'data/examples/plugins/notepad'), notepadSource, { recursive: true })
    const iconManifest = JSON.parse(await readFile(join(notepadSource, 'PLUGIN.json'), 'utf8'))
    iconManifest.icon = { light: 'assets/light.svg', dark: 'assets/dark.svg' }
    await writeFile(join(notepadSource, 'PLUGIN.json'), JSON.stringify(iconManifest))
    await mkdir(join(notepadSource, 'assets'), { recursive: true })
    for (const [name, color] of [['light', '#181818'], ['dark', '#eeeeee'], ['page', '#1890ff']]) {
      await writeFile(join(notepadSource, 'assets', `${name}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="${color}" d="M3 3h18v18H3z"/></svg>`)
    }
    // Partial translations exercise missing and empty text fallback in the real example.
    await writeFile(join(notepadSource, 'lang/fr.json'), JSON.stringify({ version: 0, _meta: { name: 'Français' }, plugin: { name: 'Bloc-notes' }, actions: { save: '' } }))
    await mkdir(join(directory, 'lang'))
    await writeFile(join(directory, 'lang/fr.json'), JSON.stringify({ version: 0, _meta: { name: 'Français' }, plugins: { install: 'Installer un plugin', install_zip_filter: '' } }))
    await zipExample(join(repository, 'data/examples/plugins/backend-demo'), backendZip, 'backend-demo/')
    await zipExample(join(repository, 'data/examples/plugins/notepad'), notepadZip)
    application = await electron.launch({ args: [repository, '--data-dir', directory], cwd: repository, env: environment, executablePath: require('electron'), timeout: 45000 })
    const page = await application.firstWindow({ timeout: 45000 })
    const errors = []
    page.on('pageerror', error => errors.push(String(error)))
    await page.locator('[data-agent-composer-input]').waitFor({ timeout: 45000 })
    await page.evaluate(() => globalThis.gale.config.updateSettings({ language: 'en', theme: 'dark' }))
    await page.reload()
    await page.locator('[data-agent-composer-input]').waitFor()
    await checkInstallDialogLanguages(application, page)
    await application.evaluate(({ dialog, BrowserWindow }, paths) => {
      globalThis.__pluginTestErrors = []
      dialog.showErrorBox = (title, content) => globalThis.__pluginTestErrors.push(`${title}: ${content}`)
      dialog.showOpenDialog = async (...args) => {
        globalThis.__pluginInstallDialog = args.at(-1)
        return { canceled: false, filePaths: [paths.shift()] }
      }
      BrowserWindow.getAllWindows()[0].setSize(1360, 800)
    }, [join(notepadSource, 'PLUGIN.json'), backendZip, notepadZip])
    const settings = async () => {
      const tab = page.locator('[data-settings-tab="plugins"]')
      if (!await tab.isVisible()) {
        await page.locator('.sidebar-settings').click()
        await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
      }
      await tab.click()
    }
    await checkReplacement(application, page, directory, repository, settings)
    if (process.argv.includes('--replacement-only')) {
      assert.deepEqual(errors, [])
      assert.deepEqual(await application.evaluate(() => globalThis.__pluginTestErrors), [])
      return
    }
    await settings()
    await page.getByRole('button', { name: 'Install plugin', exact: true }).click()
    await expect(page.locator('.plugin-settings .settings-detail-heading')).toContainText('Notepad')
    await expect(page.getByRole('button', { name: /^(Open in side panel|Open window)$/ })).toHaveCount(0)
    const settingsIcon = page.locator('.plugin-settings .settings-detail-heading .plugin-icon img:visible')
    await expect(settingsIcon).toHaveAttribute('src', /assets\/dark.svg$/)
    await expect.poll(() => settingsIcon.evaluate(image => image.naturalWidth)).toBeGreaterThan(0)
    await page.evaluate(() => globalThis.gale.config.updateSettings({ theme: 'light' }))
    await expect(settingsIcon).toHaveAttribute('src', /assets\/light.svg$/)
    await page.evaluate(() => globalThis.gale.config.updateSettings({ theme: 'dark' }))
    await checkWorkspaceMenu(application, page, settings)
    if (process.argv.includes('--launch-settings-only')) {
      assert.deepEqual(errors, [])
      assert.deepEqual(await application.evaluate(() => globalThis.__pluginTestErrors), [])
      console.log('Plugin launch settings passed: stable controls during titlebar, availability and home location saves, and correct launcher behavior.')
      return
    }
    const installDialog = await application.evaluate(() => globalThis.__pluginInstallDialog)
    assert.deepEqual(installDialog.properties, ['openFile'])
    assert.deepEqual(installDialog.filters.map(filter => filter.extensions), [['zip'], ['json']])
    await openPluginHome(page, 'Notepad')
    let frame = await pluginPage(application, 'example-notepad')
    await expect(frame.locator('#draft')).toBeEnabled({ timeout: 10000 })
    assert.equal(await frame.locator('body').evaluate(() => typeof globalThis.gale), 'undefined')
    await frame.locator('#draft').fill('Plugin saved draft')
    await frame.locator('#save').click()
    await expect(frame.locator('#status')).toHaveText('Saved')
    await frame.locator('#draft').fill('Unsaved page state')
    await checkPanelResize(application, page, frame)
    await page.screenshot({ path: join(tmpdir(), 'anas-panel-splitter.png') })
    await page.getByRole('button', { name: 'Expand right workspace to fill conversation area', exact: true }).click()
    await expect(page.locator('.workspace-panel-resize')).toHaveCount(0)
    const maximizedPanel = await page.locator('.workspace-panels').boundingBox()
    const maximizedSlot = await page.locator('[data-plugin-panel="example-notepad"]').boundingBox()
    assert.ok(Math.abs(maximizedSlot.x - maximizedPanel.x) < 1, 'A maximized panel must not reserve splitter space.')
    await page.getByRole('button', { name: 'Restore right workspace width', exact: true }).click()
    await page.getByRole('button', { name: 'Hide right workspace', exact: true }).click()
    await expect.poll(async () => (await pluginGeometry(application, frame))?.visible).toBe(false)
    await checkTopbarActions(page)
    const closedChat = await page.locator('.agent-chat-column').boundingBox()
    const closedScroll = await page.locator('.agent-message-panel').boundingBox()
    assert.ok(Math.abs(closedChat.x + closedChat.width - closedScroll.x - closedScroll.width) < 1, 'Closing the sidebar must release the conversation gutter.')
    await page.getByRole('button', { name: 'Workspace menu', exact: true }).click()
    await expect(page.getByRole('menuitem', { name: 'Notepad', exact: true }).locator('img:visible')).toHaveAttribute('src', /assets\/dark.svg$/)
    await page.getByRole('menuitem', { name: 'Notepad', exact: true }).click()
    await expect(page.getByRole('tab', { name: 'Notepad', exact: true }).locator('img:visible')).toHaveAttribute('src', /assets\/dark.svg$/)
    await expect(frame.locator('#draft')).toHaveValue('Unsaved page state')
    await settings()
    await expect.poll(async () => (await pluginGeometry(application, frame))?.visible).toBe(false)
    await page.screenshot({ path: join(tmpdir(), 'anas-plugin-settings.png') })
    await page.getByText('Window', { exact: true }).click()
    await expect(page.getByRole('radio', { name: 'Window', exact: true })).toBeChecked()
    await openPluginHome(page, 'Notepad')
    await expect(frame.locator('#draft')).toHaveValue('Unsaved page state')
    assert.equal(await windowCount(application), 1, 'Opening a home again must reuse its current sidebar placement.')
    assert.equal((await page.evaluate(() => globalThis.gale.panels.list())).filter(view => view.content.pluginId === 'example-notepad' && view.content.instanceId === 'main').length, 1)
    await page.evaluate(() => globalThis.gale.plugins.invoke('example-notepad', 'data.set', { key: 'home_open_location', value: 'sidebar' }))
    // A separate business page still has its own placement and unsaved draft.
    await frame.evaluate(() => globalThis.anas.openView({ instanceId: 'language-window', location: 'window' }))
    await expect.poll(() => windowCount(application)).toBe(2)
    const popup = await pluginPage(application, 'example-notepad', 'language-window', 'window')
    await expect(popup.locator('#draft')).toHaveValue('Plugin saved draft')
    assert.equal(await popup.evaluate(() => typeof globalThis.gale), 'undefined')
    // The public API is identical in both placements.
    await popup.evaluate(() => globalThis.anas.openView({ instanceId: 'second', location: 'window', title: 'Second notepad', icon: 'assets/page.svg' }))
    await expect.poll(() => windowCount(application)).toBe(3)
    let second = await pluginPage(application, 'example-notepad', 'second', 'window')
    await expect(second.locator('#draft')).toBeEnabled()
    const secondShell = await pluginWindow(application, second)
    await expect(secondShell.locator('.panel-window-titlebar > .plugin-icon img')).toHaveAttribute('src', /assets\/page.svg$/)
    await expect.poll(() => secondShell.locator('.panel-window-titlebar > .plugin-icon img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0)
    await second.evaluate(() => { void globalThis.anas.moveView('sidebar') })
    second = await pluginPage(application, 'example-notepad', 'second')
    await expect(page.getByRole('tab', { name: 'Second notepad', exact: true }).locator('img')).toHaveAttribute('src', /assets\/page.svg$/)
    await second.evaluate(() => { void globalThis.anas.moveView('window') })
    second = await pluginPage(application, 'example-notepad', 'second', 'window')
    await expect((await pluginWindow(application, second)).locator('.panel-window-titlebar > .plugin-icon img')).toHaveAttribute('src', /assets\/page.svg$/)
    assert.deepEqual(await second.evaluate(async () => (await globalThis.anas.getInfo()).view), { instanceId: 'second', location: 'window' })
    await second.locator('#draft').fill('Second window state')
    await popup.evaluate(() => globalThis.anas.openView({ instanceId: 'second', location: 'window' }))
    assert.equal(await windowCount(application), 3)
    await expect(second.locator('#draft')).toHaveValue('Second window state')
    await second.evaluate(() => globalThis.anas.openView({ instanceId: 'side-two', location: 'sidebar', title: 'Second sidebar' }))
    const sideTwo = await pluginPage(application, 'example-notepad', 'side-two')
    await expect(sideTwo.locator('#draft')).toBeEnabled()
    assert.deepEqual(await sideTwo.locator('body').evaluate(async () => (await globalThis.anas.getInfo()).view), { instanceId: 'side-two', location: 'sidebar' })
    await sideTwo.locator('#draft').fill('Second sidebar state')
    await second.evaluate(() => globalThis.anas.openView({ instanceId: 'side-two', location: 'sidebar', title: 'Second sidebar' }))
    assert.equal((await page.evaluate(() => globalThis.gale.panels.list())).filter(view => view.content.pluginId === 'example-notepad' && view.content.instanceId === 'side-two').length, 1)
    await expect(sideTwo.locator('#draft')).toHaveValue('Second sidebar state')
    await second.evaluate(() => globalThis.anas.openView({ instanceId: 'main', location: 'sidebar', title: 'Notepad' }))
    await expect(frame.locator('#draft')).toHaveValue('Unsaved page state')
    await checkNotepadLanguages(application, page, frame, popup)
    assert.equal((await page.evaluate(() => globalThis.gale.panels.list())).filter(view => view.content.pluginId === 'example-notepad' && view.content.instanceId === 'main' && view.location === 'sidebar').length, 1)
    await assert.rejects(second.evaluate(() => globalThis.anas.openView({ instanceId: '../bad', location: 'window' })), /Invalid plugin view/)
    await settings()
    await page.getByRole('checkbox', { name: 'Enabled', exact: true }).click()
    await expect(page.getByRole('checkbox', { name: 'Enabled', exact: true })).not.toBeChecked()
    // Force a fresh image request while disabled; ordinary plugin APIs remain unavailable.
    await settingsIcon.evaluate(image => { image.src += '?disabled-check' })
    await expect.poll(() => settingsIcon.evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true)
    const installedIcon = join(directory, 'plugins/example-notepad/assets/dark.svg')
    await writeFile(installedIcon, '<svg broken')
    await settingsIcon.evaluate(image => { image.src += '&invalid-image' })
    await expect(page.getByRole('alert').filter({ hasText: 'Could not load the plugin icon.' })).toBeVisible()
    await expect(page.getByRole('checkbox', { name: 'Enabled', exact: true })).toBeEnabled()
    await writeFile(installedIcon, await readFile(join(notepadSource, 'assets/dark.svg')))
    await expect.poll(() => windowCount(application)).toBe(1)
    assert.equal((await page.evaluate(() => globalThis.gale.panels.list())).length, 0)
    await assert.rejects(page.evaluate(() => globalThis.gale.plugins.invoke('example-notepad', 'data.get', { key: 'draft' })), /disabled/)
    await page.getByRole('checkbox', { name: 'Enabled', exact: true }).click()
    await expect(page.getByRole('checkbox', { name: 'Enabled', exact: true })).toBeChecked()
    await page.getByRole('button', { name: 'Install plugin', exact: true }).click()
    await expect(page.getByText('Backend stopped; starts on the first call.', { exact: true })).toBeVisible()
    const backendStatusBounds = await page.getByText('Backend stopped; starts on the first call.', { exact: true }).boundingBox()
    const startBackendBounds = await page.getByRole('button', { name: 'Start backend', exact: true }).boundingBox()
    assert.ok(backendStatusBounds.x + backendStatusBounds.width <= startBackendBounds.x
      && backendStatusBounds.y >= startBackendBounds.y
      && backendStatusBounds.y + backendStatusBounds.height <= startBackendBounds.y + startBackendBounds.height,
    'Backend status must be left of the control in the same row.')
    await openPluginHome(page, 'Backend demo')
    const backend = await pluginPage(application, 'example-backend')
    await backend.locator('#call').waitFor()
    await expect(backend.getByRole('heading')).toHaveText('Optional backend')
    await expect(backend.locator('#call')).toHaveText('Call')
    await expect(backend.locator('#fail')).toHaveText('Test error')
    await backend.locator('body').screenshot({ path: join(tmpdir(), 'anas-plugin-backend.png') })
    await backend.locator('#call').click()
    await expect(backend.locator('#result')).toContainText('"count": 1', { timeout: 10000 })
    await backend.locator('#fail').click()
    await expect(backend.locator('#result')).toContainText('Example backend error')
    await page.getByRole('button', { name: 'Hide right workspace', exact: true }).click()
    const status = await page.evaluate(() => globalThis.gale.plugins.list())
    assert.equal(status.find(item => item.id === 'example-backend').backendStatus, 'running')
    await settings()
    await page.getByRole('button', { name: 'Backend demo', exact: true }).click()
    await page.getByRole('button', { name: 'Stop backend', exact: true }).click()
    await expect(page.getByText('Backend stopped; starts on the first call.', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Notepad', exact: true }).click()
    await page.getByRole('button', { name: 'Uninstall plugin', exact: true }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: /Confirm|确认/ }).click()
    await expect(page.getByRole('button', { name: 'Notepad', exact: true })).toHaveCount(0)
    assert.equal(JSON.parse(await readFile(join(directory, 'db/plugins/example-notepad/state.json'), 'utf8')).values.draft, 'Plugin saved draft')
    await page.getByRole('button', { name: 'Install plugin', exact: true }).click()
    await openPluginHome(page, 'Notepad')
    frame = await pluginPage(application, 'example-notepad')
    await expect(frame.locator('#draft')).toHaveValue('Plugin saved draft')
    await page.evaluate(() => globalThis.gale.config.updateSettings({ language: 'fr' }))
    await frame.evaluate(() => globalThis.dispatchEvent(new Event('focus')))
    await expect.poll(() => frame.evaluate(async () => (await globalThis.anas.getInfo()).language)).toBe('fr')
    await expect(frame.locator('#save')).toHaveText('Save')
    await expect(frame.locator('html')).toHaveAttribute('lang', 'en')
    await page.evaluate(() => globalThis.gale.config.updateSettings({ language: 'en' }))
    await page.screenshot({ path: join(tmpdir(), 'anas-plugin-panel.png') })
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 700))
    await expect(page.locator('.workspace-panels-drawer')).toBeVisible()
    await expect(page.locator('.workspace-panel-resize')).toBeVisible()
    await frame.locator('#draft').fill('Unsaved page state')
    await checkPanelResize(application, page, frame)
    await page.locator('.workspace-panel-resize').press('End')
    await expect.poll(async () => {
      const body = await page.locator('.agent-workspace-body').boundingBox()
      const panel = await page.locator('.workspace-panels-drawer').boundingBox()
      return body.width - panel.width
    }).toBe(16)
    await page.locator('.workspace-panel-resize').press('Home')
    await expect.poll(async () => (await page.locator('.workspace-panels-drawer').boundingBox()).width).toBe(320)
    await frame.locator('#draft').fill('Narrow panel state')
    await expect(frame.locator('#draft')).toHaveValue('Narrow panel state')
    await expect.poll(() => page.evaluate(async () => (await globalThis.gale.config.get()).settings.workspacePanelWidth)).toBe(320)
    const slotBounds = await page.locator('[data-plugin-panel="example-notepad"]').boundingBox()
    const drawerBounds = await page.locator('.workspace-panels-drawer').boundingBox()
    assert.ok(slotBounds.x - drawerBounds.x <= 1, 'Drawer content must not reserve splitter space.')
    await expect.poll(async () => {
      const currentSlot = await page.locator('[data-plugin-panel="example-notepad"]').boundingBox()
      const frameBounds = await pluginGeometry(application, frame)
      return Math.abs(frameBounds.x - currentSlot.x) + Math.abs(frameBounds.width - currentSlot.width)
    }).toBeLessThan(2)
    await page.evaluate(() => globalThis.gale.config.updateSettings({ theme: 'light', fontSize: 18 }))
    await expect.poll(() => page.locator('.topbar').evaluate(element => globalThis.getComputedStyle(element).fontSize)).toBe('18px')
    await checkTopbarActions(page)
    await page.screenshot({ path: join(tmpdir(), 'anas-plugin-narrow.png') })
    await checkForms(application, page, directory, settings)
    await require('./electron-plugin-transfer.cjs')(application, page, directory)
    await checkLifecycle(application, page, directory)
    await checkBackup(application, page, directory)
    assert.deepEqual(errors, [])
    assert.deepEqual(await application.evaluate(() => globalThis.__pluginTestErrors), [])
    const installedBeforeRestart = await page.evaluate(async () =>
      (await globalThis.gale.plugins.list()).map(({ id, enabled }) => ({ id, enabled })))
    await application.close()
    application = await electron.launch({ args: [repository, '--data-dir', directory], cwd: repository, env: environment, executablePath: require('electron'), timeout: 45000 })
    const restarted = await application.firstWindow({ timeout: 45000 })
    await restarted.locator('[data-agent-composer-input]').waitFor({ timeout: 45000 })
    const restored = await restarted.evaluate(() => globalThis.gale.plugins.list())
    assert.deepEqual(restored.map(({ id, enabled }) => ({ id, enabled })), installedBeforeRestart)
    assert.equal(restored.find(item => item.id === 'example-backend').backendStatus, 'stopped')
    assert.equal(await restarted.evaluate(() => globalThis.gale.plugins.invoke('example-notepad', 'data.get', { key: 'draft' })), 'Plugin saved draft')
    await checkHomePolicies(application, restarted, directory)
    console.log('Plugins passed: PLUGIN.json and root/wrapped ZIP installation, nested language files, live translations and English fallback with unsaved drafts, sidebar and narrow drawer, named sidebar/window instances, duplicate/default instance reuse, isolated popup, persistent data, disable, optional backend RPC/errors/stop, queued cancellation with active results, slow-resource isolation, backup/restore, reinstall, and restart without backend activation.')
  } finally {
    await application?.close().catch(() => undefined)
    await rm(directory, { recursive: true, force: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
