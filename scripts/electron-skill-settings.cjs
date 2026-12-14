const assert = require('node:assert/strict')
const { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { expect } = require('playwright/test')

async function verifySkillSettings(launchApplication) {
  const root = await mkdtemp(join(tmpdir(), 'anas-skill-settings-e2e-'))
  let application
  try {
    const configFile = join(root, 'config', 'skills.json')
    const config = JSON.stringify({ version: 1, sources: [], disabled_skills: [] })
    await mkdir(join(root, 'config'), { recursive: true })
    await writeFile(configFile, config)
    const longDescription = 'Long description. '.repeat(83) + 'x'.repeat(16)
    await mkdir(join(root, 'skills', 'long-description'), { recursive: true })
    await writeFile(join(root, 'skills', 'long-description', 'SKILL.md'), `---\nname: long-description\ndescription: ${longDescription}\n---\n\nUse this skill.\n`)
    application = await launchApplication(root)
    let page = await application.firstWindow()
    await page.waitForSelector('[data-agent-composer-input]')
    const initial = await page.evaluate(() => globalThis.gale.skills.get())
    assert.equal(Object.hasOwn(initial, 'scriptAutoApprove'), false)
    assert.equal(initial.skills.some(skill => Object.hasOwn(skill, 'scriptAutoApprove')), false)
    await page.evaluate(() => globalThis.gale.config.updateSettings({ language: 'en' }))
    const projectSkills = join(root, 'project-skills')
    await mkdir(join(projectSkills, 'config'), { recursive: true })
    await writeFile(join(projectSkills, 'config', 'SKILL.md'), '---\nname: config\ndescription: Project config\n---\n\nProject instructions.\n')
    const projectId = await page.evaluate(async path => {
      const api = globalThis.gale
      const project = (await api.projects.list()).find(item => item.id === 'default-workspace')
      const saved = await api.projects.update(project.id, { ...project, skillDirectories: [{ id: '111111111111', name: 'Project skills', path }] })
      if (saved.status !== 'ok') throw new Error(JSON.stringify(saved))
      return project.id
    }, projectSkills)
    await page.reload()
    await page.waitForSelector('[data-agent-composer-input]')
    await page.locator('.sidebar-settings').click()
    await page.locator('.app-menu-item').first().click()
    await page.locator('[data-settings-tab="skills"]').click()
    const global = page.getByRole('checkbox', { name: 'Auto-approve Skill scripts', exact: true })
    await expect(global).toHaveCount(0)
    await page.locator('.settings-skill-tree-root').filter({ hasText: 'System' }).locator('.settings-skill-tree-toggle').click()
    await page.locator('.settings-skill-tree-select').filter({ hasText: /^config$/ }).click()
    await expect(page.getByRole('checkbox', { name: 'Auto-approve scripts', exact: true })).toHaveCount(0)
    const current = () => page.evaluate(async () => {
      const snapshot = await globalThis.gale.skills.get()
      const skill = snapshot.skills.find(skill => skill.source === 'system' && skill.name === 'config')
      return { enabled: skill.enabled, shortcut: skill.shortcut, manualShortcut: skill.manualShortcut }
    })
    const enabledToggle = page.getByRole('checkbox', { name: 'Enabled', exact: true })
    await expect(enabledToggle).toBeChecked()
    await enabledToggle.press('Space')
    await expect.poll(current).toEqual({ enabled: false, shortcut: undefined, manualShortcut: '/!config' })
    await expect(page.locator('.settings-skill-viewer').getByText('/!config', { exact: true })).toBeVisible()
    await enabledToggle.press('Space')
    await expect.poll(current).toEqual({ enabled: true, shortcut: '/config', manualShortcut: undefined })
    const viewer = page.locator('.settings-skill-viewer')
    await expect(viewer.getByRole('button', { name: 'Open', exact: true })).toHaveCount(0)
    const path = await page.evaluate(async () => (await globalThis.gale.skills.get()).skills.find(skill => skill.source === 'system' && skill.name === 'config').dirPath)
    const location = viewer.getByRole('button', { name: path, exact: true })
    await expect(location).toBeVisible()
    const shortcut = viewer.getByText('/config@2', { exact: true })
    await expect(shortcut).toBeVisible()
    const invoked = await page.evaluate(id => globalThis.gale.skills.invoke(id, 'config', '2', ''), projectId)
    assert.equal(invoked.displayText, await shortcut.textContent())
    assert.ok(invoked.promptText.includes(`<path>${join(path, 'SKILL.md')}</path>`))
    assert.ok((await location.boundingBox()).y < (await shortcut.boundingBox()).y, 'Skill location belongs above its shortcut.')
    await application.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('files:showItemInFolder')
      ipcMain.handle('files:showItemInFolder', (_event, path) => { globalThis.__revealedSkill = path })
    })
    await location.click()
    await expect.poll(() => application.evaluate(() => globalThis.__revealedSkill)).toBe(path)
    if (process.env.ANAS_E2E_SKILL_SETTINGS_SCREENSHOT) await page.screenshot({ path: process.env.ANAS_E2E_SKILL_SETTINGS_SCREENSHOT })
    await enabledToggle.press('Space')
    await expect.poll(current).toEqual({ enabled: false, shortcut: undefined, manualShortcut: '/!config' })
    await page.locator('.ui-list-pane').getByRole('button', { name: 'Expand group “User”', exact: true }).click()
    await page.locator('.settings-skill-tree-select').filter({ hasText: /^long-description$/ }).click()
    await expect(viewer.getByRole('img', { name: /description exceeds/ })).toBeVisible()
    await expect(viewer.getByRole('img', { name: /description exceeds/ })).toHaveAttribute('data-tooltip', new RegExp(`currently ${longDescription.length}`))
    const titleBox = await viewer.getByRole('button', { name: 'long-description', exact: true }).boundingBox()
    const warningBox = await viewer.getByRole('img', { name: /description exceeds/ }).boundingBox()
    assert.ok(Math.abs(titleBox.y + titleBox.height / 2 - warningBox.y - warningBox.height / 2) < 2, 'Warning belongs beside the skill name.')
    await expect(enabledToggle).toBeEnabled()
    await expect(enabledToggle).toBeChecked()
    const invocation = await page.evaluate(() => globalThis.gale.skills.invoke(undefined, 'long-description', undefined, 'Use it'))
    assert.ok(invocation.promptText.includes(longDescription), 'Shortcut must preserve the complete description.')
    if (process.env.ANAS_E2E_SKILL_WARNING_SCREENSHOT) await page.screenshot({ path: process.env.ANAS_E2E_SKILL_WARNING_SCREENSHOT })
    const names = ['z-imported', 'a-imported']
    const sources = await Promise.all(names.map(async name => {
      const source = join(root, 'incoming', name)
      await mkdir(source, { recursive: true })
      await writeFile(join(source, 'SKILL.md'), `---\nname: ${name}\ndescription: Imported example\n---\n\nRead the linked guides.\n`)
      return source
    }))
    const guides = join(root, 'incoming', 'shared-guides')
    await mkdir(guides)
    await writeFile(join(guides, 'walkthrough.md'), 'Open this linked guide.')
    await symlink(guides, join(sources[0], 'linked-guides'), process.platform === 'win32' ? 'junction' : 'dir')
    await application.evaluate(({ dialog }, paths) => {
      const original = dialog.showOpenDialog
      dialog.showOpenDialog = async () => {
        dialog.showOpenDialog = original
        return { canceled: false, filePaths: paths }
      }
    }, sources)
    await page.getByRole('button', { name: 'Import skill', exact: true }).click()
    await expect(viewer.getByRole('button', { name: 'z-imported', exact: true })).toBeVisible()
    await expect.poll(() => page.evaluate(() => globalThis.gale.skills.get().then(snapshot =>
      snapshot.skills.filter(skill => skill.source === 'user').map(skill => skill.name)))).toEqual(expect.arrayContaining(names))
    await rename(join(root, 'incoming'), join(root, 'moved-source'))
    await page.getByRole('button', { name: 'Expand Skill “z-imported”', exact: true }).click()
    await page.getByRole('button', { name: 'linked-guides', exact: true }).click()
    await page.getByRole('button', { name: 'walkthrough.md', exact: true }).click()
    await expect(viewer.getByText('Open this linked guide.', { exact: true })).toBeVisible()
    await expect(viewer.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled()
    await page.evaluate(async () => {
      const id = (await globalThis.gale.skills.get()).skills.find(skill => skill.source === 'user' && skill.name === 'z-imported').id
      const path = 'linked-guides/walkthrough.md'
      const preview = await globalThis.gale.skills.readFile(undefined, id, path)
      await globalThis.gale.skills.saveFile(undefined, id, path, {
        content: 'Edited after import.', revision: preview.revision, resolvedPath: preview.resolvedPath, rootPath: preview.rootPath
      })
    })
    assert.equal(await readFile(join(root, 'skills', 'z-imported', 'linked-guides', 'walkthrough.md'), 'utf8'), 'Edited after import.')
    assert.equal(await readFile(join(root, 'moved-source', 'shared-guides', 'walkthrough.md'), 'utf8'), 'Open this linked guide.')
    await application.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('skills:importDirectories')
      ipcMain.handle('skills:importDirectories', () => ({
        status: 'completed', names: [],
        failures: Array.from({ length: 60 }, (_, i) => ({ name: `skill-${i + 1}`, error: { code: 'failed', detail: 'Disk full' } }))
      }))
    })
    await page.getByRole('button', { name: 'Import skill', exact: true }).click()
    const details = page.locator('[data-sonner-toast] [data-description]').filter({ hasText: 'skill-60' })
    await expect(details).toBeVisible()
    await details.hover()
    await page.mouse.wheel(0, await details.evaluate(el => el.scrollHeight))
    await expect.poll(() => details.evaluate(el => {
      const text = el.firstChild
      const line = el.ownerDocument.createRange()
      line.setStart(text, text.textContent.lastIndexOf('skill-60'))
      line.setEnd(text, text.length)
      const rect = line.getBoundingClientRect()
      const box = el.getBoundingClientRect()
      return el.scrollTop > 0 && rect.top >= box.top && rect.bottom <= Math.min(box.bottom + 1, el.ownerDocument.documentElement.clientHeight)
    })).toBe(true)
    await application.close()
    application = await launchApplication(root)
    page = await application.firstWindow()
    await page.waitForSelector('[data-agent-composer-input]')
    await expect.poll(current).toEqual({ enabled: false, shortcut: undefined, manualShortcut: '/!config' })
    const saved = JSON.parse(await readFile(configFile, 'utf8'))
    assert.deepEqual(saved.disabled_skills, [initial.skills.find(skill => skill.source === 'system' && skill.name === 'config').id])
    assert.equal(Object.hasOwn(saved, 'script_auto_approve'), false)
    assert.equal(Object.hasOwn(saved, 'script_auto_approve_skills'), false)
    console.log('Skill settings E2E passed: skill import and selection, scrollable import failures, availability persistence, keyboard toggles, location reveal, and long-description warning.')
  } finally {
    await application?.close().catch(() => undefined)
    assert.ok(root.startsWith(join(tmpdir(), 'anas-skill-settings-e2e-')))
    await rm(root, { recursive: true, force: true })
  }
}

module.exports = { verifySkillSettings }
