const assert = require('node:assert/strict')
const { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { expect } = require('playwright/test')
const { closeElectronTestApplication } = require('./electron-test-close.cjs')

async function verifyPluginTransactions(launchApplication) {
  const root = await mkdtemp(join(tmpdir(), 'anas-plugin-transactions-e2e-'))
  const id = 'recovery-fixture', live = join(root, 'plugins', id), data = join(root, 'db/plugins', id)
  let application
  try {
    await mkdir(live, { recursive: true })
    await writeFile(join(live, 'PLUGIN.json'), JSON.stringify({ version: 0, id, name: 'Recovery fixture',
      plugin_version: '1.0.0', api_version: 2, ui: 'index.html' }))
    await writeFile(join(live, 'index.html'), 'original package')
    await mkdir(data, { recursive: true })
    await writeFile(join(data, 'anas-installation.json'), '{obsolete broken host settings')
    const configPath = join(root, 'config/plugins.json')
    const initialState = { id, key: 'abcdef012345', enabled: false, show_in_titlebar: false,
      resources: { skill: [], tool: [], prompt: [] } }
    await mkdir(join(root, 'config'), { recursive: true })
    await writeFile(configPath, JSON.stringify({ version: 0, plugins: [initialState], order: [initialState.key] }))
    const obsolete = join(root, 'plugins/.replace-obsolete')
    await mkdir(obsolete)
    await writeFile(join(obsolete, 'transaction.json'), '{obsolete broken transaction')
    const saved = '{"version":0,"values":{"draft":"retained original data"}}'
    await writeFile(join(data, 'state.json'), saved)
    // An interrupted first journal write is still preparation, outside recovery.
    const preparing = join(root, 'tmp/plugin-remove-interrupted')
    await mkdir(preparing, { recursive: true })
    await writeFile(join(preparing, '.transaction.json.interrupted.tmp'), '{"version":0')
    for (const operation of ['replace', 'remove', 'committed-remove']) {
      const replace = operation === 'replace', committed = operation === 'committed-remove'
      const stage = join(root, 'plugins', replace ? '.transaction-replace-e2e' : '.transaction-remove-e2e')
      const config = JSON.parse(await readFile(configPath, 'utf8'))
      const before = config.plugins.find(plugin => plugin.id === id)
      const after = replace ? { ...before, show_in_titlebar: true } : null
      const configuration = { before, after, order: config.order }
      await mkdir(stage)
      if (replace) {
        await cp(live, join(stage, 'incoming'), { recursive: true })
        await writeFile(join(stage, 'incoming/index.html'), 'uncommitted replacement')
      }
      await rename(live, join(stage, 'previous'))
      await rename(data, join(stage, 'data'))
      if (replace) await rename(join(stage, 'incoming'), live)
      await writeFile(configPath, JSON.stringify({ ...config,
        plugins: [...config.plugins.filter(plugin => plugin.id !== id), ...(after ? [after] : [])],
        order: after ? config.order : config.order.filter(key => key !== before.key) }))
      await writeFile(join(stage, 'transaction.json'), JSON.stringify({ version: 0, plugin_id: id,
        operation: replace ? 'replace' : 'remove', had_package: true, move_data: true,
        configuration, configuration_pending: true,
        phase: committed ? 'committed' : 'pending', completed_moves: replace ? 3 : committed ? 2 : 1,
        move_pending: !replace && !committed }))
      application = await launchApplication(root)
      const page = await application.firstWindow()
      await expect(page.locator('[data-agent-composer-input]')).toBeVisible({ timeout: 20000 })
      const plugins = await page.evaluate(() => globalThis.gale.plugins.list())
      await assert.rejects(lstat(join(root, 'examples')), { code: 'ENOENT' })
      if (committed) {
        assert.equal(plugins.some(plugin => plugin.id === id), false)
        await assert.rejects(lstat(live), { code: 'ENOENT' })
        await assert.rejects(lstat(data), { code: 'ENOENT' })
      } else {
        assert.equal(plugins.find(plugin => plugin.id === id).enabled, false)
        assert.equal(plugins.find(plugin => plugin.id === id).showInTitlebar, false)
        assert.equal(plugins.find(plugin => plugin.id === id).key, before.key)
        assert.equal(await readFile(join(live, 'index.html'), 'utf8'), 'original package')
        assert.equal(await readFile(join(data, 'state.json'), 'utf8'), saved)
      }
      await assert.rejects(lstat(stage), { code: 'ENOENT' })
      assert.equal(await readFile(join(obsolete, 'transaction.json'), 'utf8'), '{obsolete broken transaction')
      await closeElectronTestApplication(application)
      application = undefined
    }
    const unknown = join(root, 'plugins/.transaction-replace-unrecognized')
    await mkdir(unknown)
    await writeFile(join(unknown, 'retained'), 'must not discard')
    application = await launchApplication(root)
    const recovery = await application.firstWindow()
    await expect(recovery.locator('.initial-app-status-error')).toBeVisible({ timeout: 20000 })
    await expect(recovery.locator('[data-agent-composer-input]')).toHaveCount(0)
    await recovery.locator('summary').click()
    const detail = recovery.locator('textarea').first()
    await expect(detail).toBeVisible()
    await expect(detail).toHaveValue(/Plugin transaction needs recovery/)
    await expect(detail).toHaveValue(new RegExp(unknown.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.equal(await readFile(join(unknown, 'retained'), 'utf8'), 'must not discard')
    await closeElectronTestApplication(application)
    application = undefined
    const retained = join(root, 'retained-unknown')
    await rename(unknown, retained)
    application = await launchApplication(root)
    await expect((await application.firstWindow()).locator('[data-agent-composer-input]')).toBeVisible({ timeout: 20000 })
    assert.equal(await readFile(join(retained, 'retained'), 'utf8'), 'must not discard')
    console.log('Plugin transactions Electron E2E passed: interrupted preparation, package/data/configuration rollback, committed cleanup, ignored obsolete host files, retained data and visible recovery error for unknown current state.')
  } finally {
    await closeElectronTestApplication(application)
    await rm(root, { recursive: true, force: true })
  }
}

module.exports = { verifyPluginTransactions }
