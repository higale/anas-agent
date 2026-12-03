const assert = require('node:assert/strict')
const { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } = require('node:fs/promises')
const { basename, dirname, join, resolve } = require('node:path')
const { expect } = require('playwright/test')
const { closeElectronTestApplication } = require('./electron-test-close.cjs')
const settingsDefaults = require('../data/config/settings.json')

async function verifyDataCleanup(launchApplication) {
  const temporaryRoot = resolve(__dirname, '../tmp')
  await mkdir(temporaryRoot, { recursive: true })
  const root = await mkdtemp(join(temporaryRoot, 'data-cleanup-e2e-'))
  assert.equal(dirname(root), temporaryRoot)
  assert.ok(basename(root).startsWith('data-cleanup-e2e-'))
  const data = join(root, 'profile'), documents = join(root, 'documents')
  let application
  const file = async (relative, content = 'fixture') => {
    const path = join(data, relative)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content)
  }
  try {
    await mkdir(documents)
    await file('config/settings.json', JSON.stringify({ ...settingsDefaults, language: 'zh-CN', font_size: 18 }))
    await file('plugins/cleanup-fixture/PLUGIN.json', JSON.stringify({ version: 0, id: 'cleanup-fixture', name: 'Cleanup fixture',
      plugin_version: '0.1.0', api_version: 2, description: 'Isolated cleanup fixture', backend: 'backend.cjs' }))
    await file('plugins/cleanup-fixture/backend.cjs', `const fs = require('node:fs'), path = require('node:path');
      module.exports = { activate({ dataDirectory }) {
        const marker = path.join(dataDirectory, 'activated');
        if (fs.existsSync(marker)) throw new Error('Injected second activation failure');
        fs.writeFileSync(marker, 'started');
      }, deactivate() {} };`)
    application = await launchApplication(data)
    const page = await application.firstWindow()
    const pageErrors = []
    page.on('pageerror', error => pageErrors.push(String(error)))
    await expect(page.locator('[data-agent-composer-input]')).toBeVisible({ timeout: 20000 })
    const cleanupWhenIdle = async request => {
      let result
      await expect.poll(async () => {
        result = await page.evaluate(async input => {
          try { return await globalThis.gale.app.cleanupData(input) }
          catch (error) {
            if (String(error).includes('Application data is busy.')) return null
            throw error
          }
        }, request)
        return result !== null
      }).toBe(true)
      return result
    }

    // Capture the real save-dialog options without opening a native dialog or writing a backup.
    await application.evaluate(({ app, dialog }, documents) => {
      app.setPath('documents', documents)
      dialog.showSaveDialog = async (...args) => {
        globalThis.__cleanupBackupDefault = args.at(-1).defaultPath
        return { canceled: true }
      }
    }, documents)
    // Initial UI reads may still be active when the composer first appears.
    // Busy maintenance must refuse without opening the dialog; retry this
    // cancelled-dialog probe only after those accepted operations finish.
    await expect.poll(() => page.evaluate(async () => {
      try { await globalThis.gale.app.backupData(); return true }
      catch (error) {
        if (String(error).includes('Application data is busy.')) return false
        throw error
      }
    })).toBe(true)
    assert.equal(dirname(await application.evaluate(() => globalThis.__cleanupBackupDefault)), join(documents, 'Anas', 'backups'))

    const unknown = ['assets/', 'attachments/', 'config/capabilities.json', 'config/custom_tools.json', 'file_edits/', 'old-backup.zip']
    for (const path of unknown) await file(path.endsWith('/') ? `${path}old.txt` : path)
    await file('cache/tool-results/retained.txt')
    await file('db/projects/default-workspace/conversations/unregistered/retained.txt')
    const snapshot = await page.evaluate(() => globalThis.gale.app.getDataStorageUsage())
    assert.deepEqual(snapshot.unknownFiles, unknown)
    assert.equal(snapshot.cleanup.input_history.hasData, false)

    await page.locator('.sidebar-settings').click()
    await page.getByRole('menuitem', { name: '设置', exact: true }).click()
    await page.locator('[data-settings-tab="general"]').click()
    await page.getByRole('button', { name: '清理...', exact: true }).click()
    const dialog = page.getByRole('alertdialog')
    const unknownItem = dialog.locator('.data-cleanup-option').filter({ hasText: '未知文件' })
    await expect(unknownItem.getByRole('checkbox')).toBeEnabled()
    await expect(unknownItem.getByRole('checkbox')).not.toBeChecked()
    await expect(dialog.locator('.data-cleanup-option').filter({ hasText: '输入历史' })).toHaveCount(0)
    await expect(dialog.locator('.data-cleanup-option').filter({ hasText: '记忆' })).toHaveCount(0)
    await dialog.locator('summary').click()
    assert.equal(await dialog.locator('pre').textContent(), unknown.join('\n'))
    const bounds = await dialog.boundingBox()
    const viewportHeight = await page.evaluate(() => globalThis.innerHeight)
    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= viewportHeight, 'Expanded preview must fit inside the window.')
    if (process.env.ANAS_E2E_CLEANUP_SCREENSHOT) await page.screenshot({ path: process.env.ANAS_E2E_CLEANUP_SCREENSHOT })
    for (const checkbox of await dialog.locator('.data-cleanup-option').getByRole('checkbox').all()) {
      if (await checkbox.isChecked()) await checkbox.uncheck()
    }
    await unknownItem.getByRole('checkbox').check()
    await dialog.getByRole('button', { name: '清理所选', exact: true }).click()
    await expect(dialog).not.toBeVisible({ timeout: 15000 })
    const after = await page.evaluate(() => globalThis.gale.app.getDataStorageUsage())
    assert.deepEqual(after.unknownFiles, [])
    assert.equal(after.cleanup.unknown_files.hasData, false)
    assert.equal(await readFile(join(data, 'cache/tool-results/retained.txt'), 'utf8'), 'fixture')
    assert.equal(await readFile(join(data, 'db/projects/default-workspace/conversations/unregistered/retained.txt'), 'utf8'), 'fixture')
    await page.getByRole('button', { name: '清理...', exact: true }).click()
    await expect(dialog.locator('.data-cleanup-option').filter({ hasText: '未知文件' })).toHaveCount(0)
    const logs = join(data, 'log'), savedLogs = join(root, 'saved-log'), outside = join(root, 'external')
    await mkdir(outside)
    const sentinel = join(outside, '2001-01-01_main.log')
    await writeFile(sentinel, 'must survive cleanup and logger retention')
    assert.equal(await realpath(logs), logs)
    await rename(logs, savedLogs)
    try {
      await symlink(outside, logs, process.platform === 'win32' ? 'junction' : 'dir')
      const rejected = await cleanupWhenIdle({ log_folder: true })
      assert.equal(rejected.items[0].ok, false)
      assert.equal(await readFile(sentinel, 'utf8'), 'must survive cleanup and logger retention')
    } finally {
      // Both locations were created and checked inside this isolated fixture.
      await rm(logs, { recursive: true, force: true })
      await rename(savedLogs, logs)
    }
    const developer = join(data, 'dev'), savedDeveloper = join(root, 'saved-dev')
    await mkdir(developer, { recursive: true })
    await mkdir(join(outside, 'model-http'))
    const traceSentinel = join(outside, 'model-http', 'keep.txt')
    await writeFile(traceSentinel, 'must survive linked parent cleanup')
    assert.equal(await realpath(developer), developer)
    await rename(developer, savedDeveloper)
    try {
      await symlink(outside, developer, process.platform === 'win32' ? 'junction' : 'dir')
      const rejected = await cleanupWhenIdle({ developer_http_trace: true })
      assert.equal(rejected.items[0].ok, false)
      assert.equal(await readFile(traceSentinel, 'utf8'), 'must survive linked parent cleanup')
    } finally {
      await rm(developer, { recursive: true, force: true })
      await rename(savedDeveloper, developer)
    }
    // An open memory reader must receive the invalidation after data admission reopens.
    await page.evaluate(async () => {
      const document = await globalThis.gale.preferences.read({ kind: 'global' })
      await globalThis.gale.preferences.save(document.scope, document.hash, 'memory to clear')
      globalThis.__cleanupMemoryReads = []
      globalThis.__cleanupStopMemory = globalThis.gale.preferences.onChanged(() => {
        globalThis.gale.preferences.read({ kind: 'global' }).then(
          value => globalThis.__cleanupMemoryReads.push({ content: value.content }),
          error => globalThis.__cleanupMemoryReads.push({ error: String(error) })
        )
      })
    })
    await cleanupWhenIdle({ memories: true })
    await expect.poll(() => page.evaluate(() => globalThis.__cleanupMemoryReads.at(-1))).toEqual({ content: '' })
    await page.evaluate(() => globalThis.__cleanupStopMemory())

    // Restart failure is reported separately from an already completed deletion.
    await page.evaluate(() => globalThis.gale.plugins.startBackend('cleanup-fixture'))
    await file('tmp/cleanup-marker', 'remove')
    const completedCleanup = await cleanupWhenIdle({ temp_folder: true })
    assert.ok(completedCleanup.items.some(item => item.target === 'temp_folder' && item.ok))
    assert.match(completedCleanup.warnings.join('\n'), /Injected second activation failure/)
    await assert.rejects(readFile(join(data, 'tmp/cleanup-marker')), { code: 'ENOENT' })
    assert.equal((await page.evaluate(() => globalThis.gale.preferences.read({ kind: 'global' }))).content, '')
    assert.deepEqual(pageErrors, [])
    console.log('Data cleanup: backup default, previews, linked-directory refusal, memory refresh and completed cleanup with plugin restart failure passed.')
  } finally {
    await closeElectronTestApplication(application)
    await rm(root, { recursive: true, force: true })
  }
}

module.exports = { verifyDataCleanup }
