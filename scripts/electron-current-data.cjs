const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { dirname, join, resolve } = require('node:path')
const { expect } = require('playwright/test')
const { closeElectronTestApplication } = require('./electron-test-close.cjs')

async function verifyCurrentData(launch) {
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'anas-current-data-e2e-'))
  const root = join(temporaryRoot, 'profile')
  const documents = join(temporaryRoot, 'documents')
  await mkdir(documents)
  async function launchApplication(dataRoot) {
    const instance = await launch(dataRoot)
    await instance.evaluate(({ app }, directory) => app.setPath('documents', directory), documents)
    return instance
  }
  let application
  try {
    await mkdir(join(root, 'config'), { recursive: true })
    const path = join(root, 'config/tools.json')
    await writeFile(path, JSON.stringify({ version: 1, order: [], sources: [] }))
    await writeFile(join(root, 'projects.json'), 'abandoned project metadata')
    await writeFile(join(root, 'input_history.json'), 'abandoned input history')
    const ignoredProjectFiles = ['db/projects.json', 'db/conversations/old/conversation.sqlite']
    await mkdir(join(root, 'db/conversations/old'), { recursive: true })
    for (const file of ignoredProjectFiles) await writeFile(join(root, file), 'ignored old layout')
    await mkdir(join(root, 'db/projects/personal notes'), { recursive: true })
    await writeFile(join(root, 'db/projects/.DS_Store'), 'Finder metadata')
    await writeFile(join(root, 'db/projects/personal notes/notes.txt'), 'User notes')
    await cp(resolve(__dirname, '../data/examples/tools/read_text_raw'), join(root, 'tools/read_text_raw'), { recursive: true })
    application = await launchApplication(root)
    const page = await application.firstWindow()
    await expect(page.locator('[data-agent-composer-input]')).toBeVisible({ timeout: 20000 })
    const name = await page.evaluate(async () => {
      const initial = await globalThis.gale.tools.get()
      const tool = initial.tools.find(tool => tool.source === 'user' && tool.name === 'read_text_raw')
      if (!tool?.definition) throw new Error('Current tool definition is unavailable')
      const source = initial.roots.find(root => root.id === tool.rootId)
      if (!source) throw new Error('Current tool source is unavailable')
      await globalThis.gale.config.saveCustomTool({ ...tool.definition, originalId: tool.id,
        expected: { rootPath: source.resolvedPath ?? source.path, definition: tool.definition }, description: 'Saved without upgrade modules' })
      const saved = await globalThis.gale.config.get()
      return saved.customTools.find(item => item.id === tool.id)?.description
    })
    assert.equal(name, 'Saved without upgrade modules')
    assert.equal(JSON.parse(await readFile(path, 'utf8')).version, 1)
    await assert.rejects(readFile(`${path}.v0.bak`), { code: 'ENOENT' })
    await closeElectronTestApplication(application)
    application = undefined
    for (const file of ['settings', 'models', 'subagents', 'mcp_servers', 'skills', 'tools']) {
      assert.equal(JSON.parse(await readFile(join(root, `config/${file}.json`), 'utf8')).version, ['subagents', 'skills', 'tools'].includes(file) ? 1 : 0)
    }
    // Configuration failures must open recovery directly, before normal UI
    // subscriptions can request plugins or skills against closed data.
    const mcpPath = join(root, 'config/mcp_servers.json')
    const mcpBefore = await readFile(mcpPath, 'utf8')
    const invalidMcp = JSON.stringify({ ...JSON.parse(mcpBefore), version: 99 })
    await writeFile(mcpPath, invalidMcp)
    application = await launchApplication(root)
    const configFailure = await application.firstWindow()
    await expect(configFailure.getByRole('group', { name: 'mcp_servers.json', exact: true })).toBeVisible({ timeout: 20000 })
    assert.equal(new URL(configFailure.url()).hash, '#recovery')
    await expect(configFailure.locator('[data-agent-composer-input]')).toHaveCount(0)
    const configFailureState = await configFailure.evaluate(() => globalThis.gale.recovery.inspect())
    assert.ok(configFailureState.startupError.includes('mcp_servers.json'))
    assert.ok(configFailureState.startupError.includes('expected 0'))
    assert.equal(await readFile(mcpPath, 'utf8'), invalidMcp)
    await closeElectronTestApplication(application)
    application = undefined
    const startupLogs = (await Promise.all((await readdir(join(root, 'log')))
      .filter(name => name.endsWith('_main.log')).map(name => readFile(join(root, 'log', name), 'utf8')))).join('\n')
    assert.ok(!startupLogs.includes('Application data is unavailable while it is being restored.'), 'Startup failure must not leave the normal UI requesting closed data.')
    await writeFile(mcpPath, mcpBefore)
    await assert.rejects(readFile(join(root, 'config/capabilities.json')), { code: 'ENOENT' })
    assert.equal(JSON.parse(await readFile(join(root, 'db/projects/state.json'), 'utf8')).version, 0)
    assert.equal(await readFile(join(root, 'projects.json'), 'utf8'), 'abandoned project metadata')
    assert.equal(await readFile(join(root, 'input_history.json'), 'utf8'), 'abandoned input history')
    await mkdir(join(root, 'sqlite'), { recursive: true })
    await writeFile(join(root, 'sqlite/agent.sqlite'), 'Keep unrelated historical data')
    await mkdir(join(root, 'db/projects/default-workspace/conversations/empty-folder'), { recursive: true })
    await writeFile(join(root, 'db/projects/default-workspace/conversations/.DS_Store'), 'Finder metadata')
    application = await launchApplication(root)
    await expect((await application.firstWindow()).locator('[data-agent-composer-input]')).toBeVisible({ timeout: 20000 })
    const projectCreated = await (await application.firstWindow()).evaluate(async () => globalThis.gale.projects.create({
      ...(await globalThis.gale.projects.list()).find(project => project.id === 'default-workspace'), name: 'Retained after database reset', prompt: 'Keep project prompt'
    }))
    assert.equal(projectCreated.status, 'ok')
    await closeElectronTestApplication(application)
    application = undefined

    // A former simple project uses the same v0 reader without rewriting it at startup.
    const projectFile = join(root, 'db/projects', projectCreated.value.id, 'project.json')
    const oldDefinition = JSON.parse(await readFile(projectFile, 'utf8'))
    oldDefinition.project.kind = 'simple_chat'
    for (const key of ['sourceFolders', 'capabilities', 'coding_mode', 'skill_sources', 'tool_sources']) {
      delete oldDefinition.project[key]
    }
    const oldBytes = JSON.stringify(oldDefinition)
    await writeFile(projectFile, oldBytes)
    application = await launchApplication(root)
    const unifiedPage = await application.firstWindow()
    await expect(unifiedPage.locator('[data-agent-composer-input]')).toBeVisible({ timeout: 20000 })
    const loaded = await unifiedPage.evaluate(async id => (await globalThis.gale.projects.list()).find(project => project.id === id), projectCreated.value.id)
    assert.equal(loaded.kind, undefined)
    assert.deepEqual(loaded.sourceFolders, [])
    assert.equal(loaded.capabilities.memory, true)
    assert.equal(loaded.codingMode, false)
    assert.equal(await readFile(projectFile, 'utf8'), oldBytes)
    await unifiedPage.locator('.project-thread-group').filter({ hasText: loaded.name }).locator('.project-thread-more').click()
    await unifiedPage.locator('.project-details-action').filter({ hasText: /Edit|编辑/ }).click()
    const projectDialog = unifiedPage.locator('.project-dialog')
    await expect(projectDialog.locator('.project-folder-item:not([data-default])')).toHaveCount(0)
    await expect(projectDialog.locator('.project-folder-item[data-default]')).toContainText(documents)
    await expect(projectDialog.getByRole('textbox', { name: /^(项目提示词|Project prompt)$/ })).toHaveValue('Keep project prompt')
    if (process.env.ANAS_E2E_PROJECT_SCREENSHOT) await unifiedPage.screenshot({ path: process.env.ANAS_E2E_PROJECT_SCREENSHOT })
    await projectDialog.locator('button[type="submit"]').click()
    await expect(projectDialog).not.toBeVisible()
    const savedDefinition = JSON.parse(await readFile(projectFile, 'utf8'))
    assert.equal(savedDefinition.version, 0)
    assert.equal(savedDefinition.project.kind, undefined)
    assert.equal(savedDefinition.project.id, projectCreated.value.id)
    assert.deepEqual(savedDefinition.project.sourceFolders, [])
    await unifiedPage.evaluate(() => globalThis.gale.config.updateSettings({ language: 'zh-CN' }))
    await unifiedPage.reload()
    for (const number of [1, 2]) {
      await unifiedPage.locator('.project-picker-trigger').click()
      await unifiedPage.getByRole('menuitem', { name: '新建项目', exact: true }).click()
      const creation = unifiedPage.locator('.project-dialog')
      await expect(creation.getByRole('textbox', { name: '项目名称', exact: true })).toHaveValue('')
      await expect(creation.getByRole('textbox', { name: '项目名称', exact: true })).toHaveAttribute('placeholder', `未命名项目${number}`)
      await expect(creation.locator('.project-folder-item[data-default]')).toHaveText(`默认：${documents}`)
      await expect(creation.locator('.project-folder-item[data-default] svg')).toHaveCount(0)
      assert.deepEqual(await creation.locator('.project-folders').evaluate(element => {
        const style = selector => globalThis.getComputedStyle(element.querySelector(selector))
        const label = element.querySelector('.project-folder-add-label').getBoundingClientRect()
        const path = element.querySelector('.project-folder-item').getBoundingClientRect()
        return [style('.project-folder-item').textAlign, style('.project-folder-add').justifyContent, style('.project-folder-add').borderTopWidth, label.bottom <= path.top]
      }), ['center', 'center', '0px', true])
      if (number === 1) {
        await application.evaluate(({ dialog }, folder) => {
          const original = dialog.showOpenDialog
          dialog.showOpenDialog = async () => {
            dialog.showOpenDialog = original
            return { canceled: false, filePaths: [folder] }
          }
        }, documents)
        await creation.locator('.project-folder-item[data-default]').click()
        await expect(creation.locator('.project-folder-item[data-default]')).toHaveCount(0)
        await expect(creation.locator('.project-folder-item')).toHaveCount(1)
        await creation.locator('.project-folder-item .ui-icon-button').click()
        await expect(creation.locator('.project-folder-item[data-default]')).toHaveText(`默认：${documents}`)
        if (process.env.ANAS_E2E_PROJECT_SCREENSHOT) await unifiedPage.screenshot({ path: process.env.ANAS_E2E_PROJECT_SCREENSHOT.replace(/\.png$/, '-new.png') })
      }
      await creation.locator('button[type="submit"]').click()
      await expect(creation).not.toBeVisible()
      const named = await unifiedPage.evaluate(async name => (await globalThis.gale.projects.list()).find(project => project.name === name), `未命名项目${number}`)
      assert.ok(named)
      assert.deepEqual(named.sourceFolders, [])
      assert.deepEqual(JSON.parse(await readFile(join(root, 'db/projects', named.id, 'project.json'), 'utf8')).project.sourceFolders, [])
    }
    const customDirectory = join(temporaryRoot, 'custom-projects')
    await mkdir(customDirectory)
    await unifiedPage.locator('.sidebar-settings').click()
    await unifiedPage.locator('.app-menu-item').first().click()
    await unifiedPage.locator('[data-settings-tab="chatMode"]').click()
    const directoryInput = unifiedPage.getByRole('textbox', { name: /项目默认目录/ })
    await expect(directoryInput).toHaveValue('')
    await application.evaluate(({ dialog }, folder) => {
      const original = dialog.showOpenDialog
      dialog.showOpenDialog = async (...args) => {
        dialog.showOpenDialog = original
        const options = args.at(-1)
        if (options.properties.includes('multiSelections')) throw new Error('The default directory picker must select one folder.')
        return { canceled: false, filePaths: [folder] }
      }
    }, customDirectory)
    await unifiedPage.getByRole('button', { name: '选择项目默认目录', exact: true }).click()
    await expect(directoryInput).toHaveValue(customDirectory)
    await expect.poll(async () => JSON.parse(await readFile(join(root, 'config/settings.json'), 'utf8')).project_default_directory).toBe(customDirectory)
    assert.equal(await unifiedPage.evaluate(() => globalThis.gale.projects.getDefaultDirectory()), customDirectory)
    const editedDirectory = join(temporaryRoot, 'edited projects')
    await mkdir(editedDirectory)
    await directoryInput.fill(editedDirectory)
    await expect.poll(async () => JSON.parse(await readFile(join(root, 'config/settings.json'), 'utf8')).project_default_directory).toBe(editedDirectory)
    assert.equal(await unifiedPage.evaluate(() => globalThis.gale.projects.getDefaultDirectory()), editedDirectory)
    if (process.env.ANAS_E2E_PROJECT_SCREENSHOT) await unifiedPage.screenshot({ path: process.env.ANAS_E2E_PROJECT_SCREENSHOT.replace(/\.png$/, '-settings.png') })
    // Editing an empty project keeps following the setting without inserting the selected directory.
    await unifiedPage.getByRole('button', { name: /返回应用|Back to app/ }).click()
    await unifiedPage.locator('.project-thread-group').filter({ hasText: loaded.name }).locator('.project-thread-more').click()
    await unifiedPage.locator('.project-details-action').filter({ hasText: /Edit|编辑/ }).click()
    await expect(projectDialog.locator('.project-folder-item[data-default]')).toHaveText(`默认：${editedDirectory}`)
    await expect(projectDialog.locator('.project-folder-item:not([data-default])')).toHaveCount(0)
    await projectDialog.locator('button[type="submit"]').click()
    assert.deepEqual(JSON.parse(await readFile(projectFile, 'utf8')).project.sourceFolders, [])
    await unifiedPage.locator('.sidebar-settings').click()
    await unifiedPage.locator('.app-menu-item').first().click()
    await unifiedPage.locator('[data-settings-tab="chatMode"]').click()
    await directoryInput.fill('')
    await expect(directoryInput).toHaveValue('')
    await expect.poll(async () => JSON.parse(await readFile(join(root, 'config/settings.json'), 'utf8')).project_default_directory).toBe('')
    assert.equal(await unifiedPage.evaluate(() => globalThis.gale.projects.getDefaultDirectory()), documents)
    await closeElectronTestApplication(application)
    application = undefined
    const projectsBeforeReset = await readFile(join(root, 'db/projects/state.json'))
    await mkdir(join(root, 'db/projects/default-workspace/conversations/reset-scope-fixture'), { recursive: true })
    await writeFile(join(root, 'db/projects/default-workspace/conversations/reset-scope-fixture/material.txt'), 'Retained in preservation copy')
    await promisify(execFile)(require('electron'), ['-e', `
      const Database = require('better-sqlite3');
      const db = new Database(require('node:path').join(process.argv[1], 'db/catalog.sqlite'));
      db.pragma('user_version = 1'); db.close();
    `, root], { cwd: resolve(__dirname, '..'), env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
    application = await launchApplication(root)
    const databaseRecovery = await application.firstWindow()
    await expect(databaseRecovery.locator('.initial-app-status-error')).toBeVisible({ timeout: 20000 })
    const resetPlan = await databaseRecovery.evaluate(() => globalThis.gale.recovery.inspect())
    assert.equal(resetPlan.preservationParent, join(documents, 'Anas/recovery'))
    await databaseRecovery.getByRole('button', { name: /^(重置全部项目与会话|Reset all projects and conversations)$/ }).click()
    const allResetDialog = databaseRecovery.getByRole('alertdialog')
    assert.deepEqual(await allResetDialog.locator('li code').allTextContents(), resetPlan.resetTargets.projects.map(target => target.path))
    await allResetDialog.getByRole('button', { name: /^(取消|Cancel)$/ }).click()
    await databaseRecovery.getByRole('button', { name: /^(重置会话数据库|Reset conversation database)$/ }).click()
    const resetDialog = databaseRecovery.getByRole('alertdialog')
    assert.deepEqual(await resetDialog.locator('li code').allTextContents(), resetPlan.resetTargets.execution.map(target => target.path))
    assert.ok(!resetPlan.resetTargets.execution.some(target => target.path.endsWith('/projects.json')))
    if (process.env.ANAS_E2E_RESET_SCREENSHOT) await databaseRecovery.screenshot({ path: process.env.ANAS_E2E_RESET_SCREENSHOT })
    await resetDialog.getByRole('button', { name: /^(重置会话数据库|Reset conversation database)$/ }).click()
    await expect(databaseRecovery.locator('.initial-app-status-error')).toHaveAttribute('aria-busy', 'false')
    assert.deepEqual(await readFile(join(root, 'db/projects/state.json')), projectsBeforeReset)
    const resetStatus = await databaseRecovery.evaluate(() => globalThis.gale.recovery.inspect())
    assert.equal(dirname(resetStatus.lastPreservationPath), await realpath(join(documents, 'Anas/recovery')))
    assert.deepEqual(await readFile(join(resetStatus.lastPreservationPath, 'data/db/projects/state.json')), projectsBeforeReset)
    assert.equal(await readFile(join(resetStatus.lastPreservationPath, 'data/db/projects/default-workspace/conversations/reset-scope-fixture/material.txt'), 'utf8'), 'Retained in preservation copy')
    await assert.rejects(readFile(join(root, 'db/projects/default-workspace/conversations/reset-scope-fixture/material.txt')), { code: 'ENOENT' })
    await closeElectronTestApplication(application)
    application = await launchApplication(root)
    const afterReset = await application.firstWindow()
    await expect(afterReset.locator('[data-agent-composer-input]')).toBeVisible({ timeout: 20000 })
    assert.ok((await afterReset.evaluate(() => globalThis.gale.projects.list())).some(project => project.name === 'Retained after database reset'))
    await closeElectronTestApplication(application)
    application = undefined
    for (const invalid of ['{"order":["111111111111:222222222222"]}', '{"version":99,"order":["111111111111:222222222222"]}']) {
      await writeFile(path, invalid)
      const numbered = Object.hasOwn(JSON.parse(invalid), 'version')
      if (numbered) {
        const projects = JSON.parse(await readFile(join(root, 'db/projects/state.json'), 'utf8'))
        await writeFile(join(root, 'db/projects/state.json'), JSON.stringify({ ...projects, version: 4 }))
        await promisify(execFile)(require('electron'), ['-e', `
          const Database = require('better-sqlite3');
          const db = new Database(require('node:path').join(process.argv[1], 'db/catalog.sqlite'));
          db.pragma('user_version = 1'); db.close();
        `, root], { cwd: resolve(__dirname, '..'), env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
      }
      application = await launchApplication(root)
      const failed = await application.firstWindow()
      await expect(failed.locator('.initial-app-status-error')).toBeVisible({ timeout: 20000 })
      await expect(failed.locator('[data-agent-composer-input]')).toHaveCount(0)
      assert.equal(await readFile(path, 'utf8'), invalid)
      const fileRow = failed.getByRole('group', { name: 'tools.json', exact: true })
      const repairButton = fileRow.getByRole('button', { name: /^(修复|Repair)$/ })
      {
        await repairButton.click()
        await failed.getByRole('alertdialog').getByRole('button', { name: /^(修复|Repair)$/ }).click()
        await expect.poll(async () => JSON.parse(await readFile(path, 'utf8')).version).toBe(1)
        await expect(failed.locator('.initial-app-status-error')).toHaveAttribute('aria-busy', 'false')
        const preserved = await failed.evaluate(async () => (await globalThis.gale.recovery.inspect()).lastPreservationPath)
        assert.ok(preserved)
        assert.equal(await readFile(join(preserved, 'data/config/tools.json'), 'utf8'), invalid)
        const repaired = JSON.parse(await readFile(path, 'utf8'))
        assert.deepEqual(repaired.order, ['111111111111:222222222222'])
        assert.deepEqual(repaired.sources, [])
        if (numbered) {
          const projectsBefore = await readFile(join(root, 'db/projects/state.json'), 'utf8')
          await failed.getByRole('group', { name: 'projects.json', exact: true }).getByRole('button', { name: /^(修复|Repair)$/ }).click()
          await failed.getByRole('alertdialog').getByRole('button', { name: /^(修复|Repair)$/ }).click()
          await expect.poll(async () => JSON.parse(await readFile(join(root, 'db/projects/state.json'), 'utf8')).version, { timeout: 15000 }).toBe(0)
          await expect(failed.locator('.initial-app-status-error')).toHaveAttribute('aria-busy', 'false')
          const status = await failed.evaluate(() => globalThis.gale.recovery.inspect())
          assert.equal(status.files.find(file => file.name === 'projects.json').error, undefined)
          assert.equal(await readFile(join(status.lastPreservationPath, 'data/db/projects/state.json'), 'utf8'), projectsBefore)
          assert.equal(await readFile(join(root, 'sqlite/agent.sqlite'), 'utf8'), 'Keep unrelated historical data')
        }
        await closeElectronTestApplication(application)
        application = await launchApplication(root)
        await expect((await application.firstWindow()).locator('[data-agent-composer-input]')).toBeVisible({ timeout: 20000 })
      }
      await closeElectronTestApplication(application)
      application = undefined
    }
    const history = { maxHistory: 100, items: Array.from({ length: 59 }, (_, index) => ({
      text: `Keep input ${index}`, pinned: index % 2 === 0, createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-28T00:00:00.000Z'
    })) }
    for (const file of ['input_history.json', 'settings.json']) {
      const relative = file === 'input_history.json' ? 'db/input_history.json' : 'config/settings.json'
      const current = file === 'input_history.json' ? history : JSON.parse(await readFile(join(root, relative), 'utf8'))
      if (file === 'settings.json') current.profile.assistant.icon_choice = { type: 'emoji', emoji: '🍍' }
      const invalid = JSON.stringify({ ...current, version: 1 })
      await writeFile(join(root, relative), invalid)
      application = await launchApplication(root)
      const recovery = await application.firstWindow()
      await expect(recovery.getByRole('group', { name: file, exact: true })).toBeVisible({ timeout: 20000 })
      await expect(recovery.locator('[data-agent-composer-input]')).toHaveCount(0)
      await expect(recovery.locator('.app-issue-tray')).toHaveCount(0)
      assert.equal(await readFile(join(root, relative), 'utf8'), invalid)
      await recovery.getByRole('group', { name: file, exact: true }).getByRole('button', { name: /^(修复|Repair)$/ }).click()
      await recovery.getByRole('alertdialog').getByRole('button', { name: /^(修复|Repair)$/ }).click()
      await expect(recovery.locator('.initial-app-status-error')).toHaveAttribute('aria-busy', 'false')
      const status = await recovery.evaluate(() => globalThis.gale.recovery.inspect())
      assert.equal(status.files.find(item => item.name === file).error, undefined)
      assert.equal(await readFile(join(status.lastPreservationPath, 'data', relative), 'utf8'), invalid)
      assert.deepEqual(JSON.parse(await readFile(join(root, relative), 'utf8')), { ...current, version: 0 })
      await closeElectronTestApplication(application)
      application = await launchApplication(root)
      const restored = await application.firstWindow()
      await expect(restored.locator('[data-agent-composer-input]')).toBeVisible({ timeout: 20000 })
      assert.equal((await restored.evaluate(() => globalThis.gale.inputHistory.get())).items.length, 59)
      assert.ok(await restored.evaluate(() => globalThis.gale.files.getAvatar()))
      await closeElectronTestApplication(application)
      application = undefined
    }
    const mixedHistory = JSON.stringify({ version: 0, ...history, items: [...history.items, { text: 7 }] })
    await writeFile(join(root, 'db/input_history.json'), mixedHistory)
    const finalImage = await readFile(join(process.cwd(), 'data/config/assets/avatar.png'))
    const damagedSettings = JSON.parse(await readFile(join(root, 'config/settings.json'), 'utf8'))
    damagedSettings.profile.assistant.icon_choice = { type: 'image', data: `data:image/png;base64,${finalImage.toString('base64')}`, edit: { source_path: '/missing.png', crop: {}, rotation: 0 } }
    const damagedSettingsText = JSON.stringify(damagedSettings)
    await writeFile(join(root, 'config/settings.json'), damagedSettingsText)
    application = await launchApplication(root)
    const rescue = await application.firstWindow()
    await expect(rescue.getByRole('group', { name: 'input_history.json', exact: true })).toBeVisible({ timeout: 20000 })
    await expect(rescue.getByRole('group', { name: 'settings.json', exact: true })).toBeVisible()
    await expect(rescue.locator('[data-agent-composer-input]')).toHaveCount(0)
    for (const file of ['input_history.json', 'settings.json']) {
      await rescue.getByRole('group', { name: file, exact: true }).getByRole('button', { name: /^(修复|Repair)$/ }).click()
      await rescue.getByRole('alertdialog').getByRole('button', { name: /^(修复|Repair)$/ }).click()
      await expect(rescue.locator('.initial-app-status-error')).toHaveAttribute('aria-busy', 'false')
      const status = await rescue.evaluate(() => globalThis.gale.recovery.inspect())
      assert.equal(status.files.find(item => item.name === file).error, undefined)
      if (file === 'input_history.json') {
        assert.equal(await readFile(join(status.lastPreservationPath, 'data/db/input_history.json'), 'utf8'), mixedHistory)
        await expect(rescue.getByText(/已部分修复|Partially repaired/)).toBeVisible()
      } else {
        assert.equal(await readFile(join(status.lastPreservationPath, 'data/config/settings.json'), 'utf8'), damagedSettingsText)
        assert.deepEqual(JSON.parse(await readFile(join(root, 'config/settings.json'), 'utf8')).profile.assistant.icon_choice, { type: 'image', data: `data:image/png;base64,${finalImage.toString('base64')}` })
      }
    }
    await closeElectronTestApplication(application)
    application = await launchApplication(root)
    const usable = await application.firstWindow()
    await expect(usable.locator('[data-agent-composer-input]')).toBeVisible({ timeout: 20000 })
    assert.equal((await usable.evaluate(() => globalThis.gale.inputHistory.get())).items.length, 59)
    const avatar = await usable.evaluate(() => globalThis.gale.files.getAvatar())
    assert.ok(avatar)
    assert.equal(avatar.icon.type, 'image')
    assert.equal(await application.evaluate(({ nativeImage }, data) => !nativeImage.createFromDataURL(data).isEmpty(), avatar.icon.data), true)
    await closeElectronTestApplication(application)
    application = undefined
    await writeFile(join(root, 'db/projects/state.json'), 'broken current state')
    application = await launchApplication(root)
    const fullReset = await application.firstWindow()
    await expect(fullReset.locator('.initial-app-status-error')).toBeVisible({ timeout: 20000 })
    await fullReset.getByRole('button', { name: /^(重置全部项目与会话|Reset all projects and conversations)$/ }).click()
    await fullReset.getByRole('alertdialog').getByRole('button', { name: /^(重置全部项目与会话|Reset all projects and conversations)$/ }).click()
    await expect(fullReset.locator('.initial-app-status-error')).toHaveAttribute('aria-busy', 'false')
    const fullResetStatus = await fullReset.evaluate(() => globalThis.gale.recovery.inspect())
    assert.equal(fullResetStatus.files.find(file => file.name === 'projects.json').error, undefined)
    assert.equal(await readFile(join(fullResetStatus.lastPreservationPath, 'data/db/projects/state.json'), 'utf8'), 'broken current state')
    for (const file of ignoredProjectFiles) assert.equal(await readFile(join(root, file), 'utf8'), 'ignored old layout')
    await closeElectronTestApplication(application)
    application = await launchApplication(root)
    await expect((await application.firstWindow()).locator('[data-agent-composer-input]')).toBeVisible({ timeout: 20000 })
    await closeElectronTestApplication(application)
    application = undefined
    await rm(join(root, 'db/projects'), { recursive: true })
    application = await launchApplication(root)
    await expect((await application.firstWindow()).locator('[data-agent-composer-input]')).toBeVisible({ timeout: 20000 })
    await closeElectronTestApplication(application)
    application = undefined
    await rm(join(root, 'db/projects'), { recursive: true })
    await promisify(execFile)(require('electron'), ['-e', `
      const Database = require('better-sqlite3');
      const db = new Database(require('node:path').join(process.argv[1], 'db/catalog.sqlite'));
      db.prepare("INSERT INTO agent_conversations (id,title,project_id,pinned,access_mode,status,user_turn_count,has_queued_inputs,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run('missing-conversation', 'Preserve missing conversation evidence', 'default-workspace', 0, 'smart_approval', 'idle', 0, 0, '2026-10-29T00:00:00Z', '2026-10-29T00:00:00Z');
      db.close();
    `, root], { cwd: resolve(__dirname, '..'), env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
    application = await launchApplication(root)
    const missingProjects = await application.firstWindow()
    const projectRecovery = missingProjects.getByRole('group', { name: 'projects.json', exact: true })
    await expect(projectRecovery).toBeVisible({ timeout: 20000 })
    await projectRecovery.getByRole('button', { name: /^(修复|Repair)$/ }).click()
    await missingProjects.getByRole('alertdialog').getByRole('button', { name: /^(修复|Repair)$/ }).click()
    await expect(missingProjects.locator('.initial-app-status-error')).toHaveAttribute('aria-busy', 'false')
    const repairedProjects = await missingProjects.evaluate(() => globalThis.gale.recovery.inspect())
    assert.ok(repairedProjects.lastPreservationPath)
    await closeElectronTestApplication(application)
    application = await launchApplication(root)
    await expect((await application.firstWindow()).locator('[data-agent-composer-input]')).toBeVisible({ timeout: 20000 })
    const backupPage = await application.firstWindow()
    async function readMainLogs() {
      const directory = join(root, 'log')
      const files = (await readdir(directory)).filter(file => file.endsWith('_main.log'))
      return (await Promise.all(files.map(file => readFile(join(directory, file), 'utf8')))).join('\n')
    }
    const skillFailure = await backupPage.evaluate(async () => {
      try {
        await globalThis.gale.skills.get({ projectId: 'default-workspace', skillDirectories: [{ id: '333333333333', name: 'Invalid', path: 'relative-skill-source' }] })
        return ''
      } catch (error) {
        return error.message
      }
    })
    assert.match(skillFailure, /Resource directories must be absolute directory paths/)
    await expect.poll(readMainLogs).toMatch(/\[ipc\] IPC request failed\.[\s\S]*channel: 'skills:get'[\s\S]*Resource directories must be absolute directory paths[\s\S]*stack:/)
    await application.evaluate(({ dialog }, archive) => {
      dialog.showSaveDialog = async (_parent, options) => {
        globalThis.__backupDefaultPath = options.defaultPath
        return { canceled: false, filePath: archive }
      }
    }, join(temporaryRoot, 'manual.zip'))
    const backup = await backupPage.evaluate(() => globalThis.gale.app.backupData())
    assert.equal(dirname(await application.evaluate(() => globalThis.__backupDefaultPath)), join(documents, 'Anas/backups'))
    async function confirmRestore(archive) {
      await application.evaluate(({ dialog }, filePath) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] })
      }, archive)
      await backupPage.locator('.sidebar-settings').click()
      await backupPage.getByRole('menuitem', { name: /^(设置|Settings)$/ }).click()
      await backupPage.locator('[data-settings-tab="general"]').click()
      await backupPage.getByRole('button', { name: /^(恢复|Restore)$/ }).click()
      await backupPage.getByRole('alertdialog').getByRole('button', { name: /^(恢复|Restore)$/ }).click()
    }
    const invalidBackup = join(temporaryRoot, 'invalid.zip')
    await writeFile(invalidBackup, 'not a ZIP archive')
    await confirmRestore(invalidBackup)
    const restoreFailure = backupPage.getByRole('alert')
    await expect(restoreFailure).toContainText(/恢复数据目录失败|Failed to restore/)
    await expect.poll(readMainLogs).toMatch(/\[ipc\] IPC request failed\.[\s\S]*channel: 'app:restoreData'[\s\S]*stack:/)
    await expect(backupPage.locator('.sidebar-settings')).toHaveCount(0)
    if (process.env.ANAS_E2E_RESTORE_ERROR_SCREENSHOT) await backupPage.screenshot({ path: process.env.ANAS_E2E_RESTORE_ERROR_SCREENSHOT })
    await backupPage.getByRole('button', { name: /^(重新加载|Reload)$/ }).click()
    await expect(backupPage.locator('[data-agent-composer-input]')).toBeVisible({ timeout: 20000 })

    const restoreUi = []
    await backupPage.exposeFunction('__recordRestoreUi', record => restoreUi.push(record))
    await backupPage.evaluate(() => {
      const capture = () => {
        for (const node of globalThis.document.querySelectorAll('[role="status"], [data-sonner-toast]')) {
          if (/正在恢复数据|Restoring data/.test(node.textContent ?? '')) void globalThis.__recordRestoreUi('restoring')
          if (node.getAttribute('data-type') === 'error') void globalThis.__recordRestoreUi(`error: ${node.textContent}`)
        }
      }
      new globalThis.MutationObserver(capture).observe(globalThis.document.body, { childList: true, subtree: true, characterData: true })
    })
    const reloaded = backupPage.waitForEvent('domcontentloaded')
    await confirmRestore(backup.path)
    await reloaded
    await expect(backupPage.locator('[data-agent-composer-input]')).toBeVisible({ timeout: 20000 })
    assert.ok(restoreUi.includes('restoring'), 'Restore must replace the normal app with a pending view.')
    assert.deepEqual(restoreUi.filter(value => value.startsWith('error:')), [], 'Restoring must not trigger background loading error notices.')
    const preRestoreRoot = join(documents, 'Anas/backups/before-restore')
    const copies = await readdir(preRestoreRoot)
    assert.equal(copies.length, 1)
    const archives = await readdir(join(preRestoreRoot, copies[0]))
    assert.equal(archives.length, 1)
    assert.ok((await readFile(join(preRestoreRoot, copies[0], archives[0]))).length > 0)
    console.log('Current-data Electron E2E passed: configuration and native storage repair, Documents preservation and backup restore, full reset, missing project initialization, missing conversation isolation and usable restart.')
  } finally {
    await closeElectronTestApplication(application)
    await rm(temporaryRoot, { recursive: true, force: true })
  }
}

module.exports = { verifyCurrentData }
