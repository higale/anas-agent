const assert = require('node:assert/strict')
const { mkdtemp, mkdir, readFile, writeFile, rename, cp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, basename } = require('node:path')
const { expect } = require('playwright/test')
const { closeElectronTestApplication } = require('./electron-test-close.cjs')

async function watchDirectoryEditor(page) {
  await page.evaluate(() => {
    const editor = globalThis.document.querySelector('.settings-skill-root-editor')
    const viewer = editor.closest('.settings-skill-viewer')
    const inputs = [...editor.querySelectorAll('input')]
    const appearance = element => {
      if (!element) return 'missing'
      const style = globalThis.getComputedStyle(element)
      let opacity = 1
      for (let node = element; node; node = node.parentElement) opacity *= Number(globalThis.getComputedStyle(node).opacity)
      return `${style.color}|${opacity}`
    }
    const buttons = [...globalThis.document.querySelectorAll('.ui-list-pane-header button'),
      ...[...globalThis.document.querySelectorAll('button')].filter(button => button.textContent.trim() === 'Add directory')]
      .filter(button => button.getClientRects().length > 0)
    const listButton = () => viewer.querySelector('[role="list"] .ui-list-item')
    const selectedRoot = () => [...globalThis.document.querySelectorAll('.settings-skill-tree-root.active')].find(root => root.getClientRects().length > 0)
    const expanded = selectedRoot()?.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')
    const observed = [...inputs, ...buttons].map(element => ({ element, style: appearance(element) }))
    const listStyle = appearance(listButton())
    const issues = new Set()
    const sample = () => {
      if (!editor.isConnected || inputs.some(input => !input.isConnected)) issues.add('Directory editor was remounted')
      if (!selectedRoot() || selectedRoot().querySelector('[aria-expanded]')?.getAttribute('aria-expanded') !== expanded) issues.add('Directory selection or expansion changed while saving')
      if (!listButton()) issues.add('Directory contents disappeared')
      else if (appearance(listButton()) !== listStyle) issues.add('Directory contents changed appearance while saving')
      for (const { element, style } of observed) {
        if (!element.isConnected || appearance(element) !== style) issues.add('Directory controls changed appearance while saving')
      }
    }
    const observer = new globalThis.MutationObserver(sample)
    observer.observe(globalThis.document.body, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['class', 'style', 'disabled', 'inert', 'readonly', 'aria-busy'] })
    let frame
    const tick = () => { sample(); frame = globalThis.requestAnimationFrame(tick) }
    frame = globalThis.requestAnimationFrame(tick)
    globalThis.__stopDirectoryWatch = () => {
      sample(); observer.disconnect(); globalThis.cancelAnimationFrame(frame)
      delete globalThis.__stopDirectoryWatch
      return [...issues]
    }
  })
  return async () => {
    await page.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))))
    assert.deepEqual(await page.evaluate(() => globalThis.__stopDirectoryWatch()), [])
  }
}

async function watchScopedDirectory(page, directory) {
  await directory.evaluate(element => {
    const inputs = [...element.querySelectorAll('.ui-resource-identity-fields input')]
    const list = element.querySelector('.ui-grid-auto')
    const appearance = node => {
      if (!node) return 'missing'
      let opacity = 1
      for (let parent = node; parent; parent = parent.parentElement) opacity *= Number(globalThis.getComputedStyle(parent).opacity)
      return `${globalThis.getComputedStyle(node).color}|${opacity}`
    }
    const observed = [...inputs, ...element.querySelectorAll('button')].map(node => ({ node, style: appearance(node) }))
    const listStyle = appearance(list?.firstElementChild)
    const choices = () => [...(list?.querySelectorAll('input[type="checkbox"]') ?? [])].map(input => input.checked).join(',')
    const checked = choices()
    const issues = new Set()
    const sample = () => {
      if (!element.isConnected || inputs.some(input => !input.isConnected)) issues.add('Scoped directory editor was remounted')
      if (!list?.isConnected || !list.firstElementChild) issues.add('Scoped directory contents disappeared')
      else if (appearance(list.firstElementChild) !== listStyle) issues.add('Scoped directory contents changed appearance')
      if (choices() !== checked) issues.add('Scoped directory selections changed while editing its identity')
      for (const { node, style } of observed) if (!node.isConnected || appearance(node) !== style) issues.add('Scoped directory controls changed appearance')
    }
    const observer = new globalThis.MutationObserver(sample)
    observer.observe(globalThis.document.body, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['class', 'style', 'disabled', 'inert', 'readonly', 'aria-busy'] })
    let frame
    const tick = () => { sample(); frame = globalThis.requestAnimationFrame(tick) }
    frame = globalThis.requestAnimationFrame(tick)
    globalThis.__stopScopedDirectoryWatch = () => {
      sample(); observer.disconnect(); globalThis.cancelAnimationFrame(frame)
      delete globalThis.__stopScopedDirectoryWatch
      return [...issues]
    }
  })
  return async () => {
    await page.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))))
    assert.deepEqual(await page.evaluate(() => globalThis.__stopScopedDirectoryWatch()), [])
  }
}

async function verifyResourceIdentity(launch) {
  const home = await mkdtemp(join(tmpdir(), 'anas-resource-identity-'))
  const recoveryDocuments = await mkdtemp(join(tmpdir(), 'anas-agent-recovery-documents-'))
  let application
  try {
    const skillRoot = join(home, 'shared-skills'), toolRoot = join(home, 'shared-tools')
    await mkdir(join(skillRoot, 'guide'), { recursive: true })
    await mkdir(join(toolRoot, 'lookup'), { recursive: true })
    await writeFile(join(skillRoot, 'guide/SKILL.md'), '---\nname: guide\ndescription: Reference instructions.\n---\nUse these instructions.\n')
    await writeFile(join(toolRoot, 'lookup/TOOL.json'), JSON.stringify({ version: 0, name: 'lookup', description: 'Look up a value.', command: 'node --version {{args}}', input_schema: { type: 'object' }, timeout_seconds: 0, interactive: false }))
    application = await launch(home)
    let page = await application.firstWindow()
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', error => errors.push(String(error)))
    await page.locator('[data-agent-composer-input]').waitFor()
    await page.evaluate(() => globalThis.gale.config.updateSettings({ language: 'en', theme: 'dark' }))
    await page.reload()
    await page.locator('.sidebar-settings').click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await page.locator('[data-settings-tab="expert"]').click()
    await page.locator('.ui-list-pane').getByRole('button', { name: /^User\s*\d+$/ }).click()
    await page.getByRole('button', { name: 'New expert', exact: true }).click()
    const snapshot = () => page.evaluate(() => globalThis.gale.config.get())
    await expect.poll(async () => (await snapshot()).experts.length).toBe(1)
    const first = (await snapshot()).experts[0]
    const editor = page.locator('section[aria-label="Experts"] .ui-editor')
    const name = editor.getByRole('textbox', { name: 'Name', exact: true }).first()
    const id = editor.getByRole('textbox', { name: 'ID', exact: true }).first()
    await name.fill('资料专家'); await name.press('Tab')
    await expect.poll(async () => (await snapshot()).experts[0].name).toBe('资料专家')
    assert.equal((await snapshot()).experts[0].directory, first.directory)
    await id.fill('reference'); await id.press('Tab')
    await expect.poll(async () => (await snapshot()).experts[0].id).toBe('reference')
    assert.equal(basename((await snapshot()).experts[0].directory), 'reference')
    await expect(page.locator('.ui-list-pane .settings-skill-tree-select[aria-pressed="true"] .settings-skill-tree-label')).toHaveText('资料专家')
    const nameBox = await name.boundingBox(), idBox = await id.boundingBox()
    assert.ok(Math.abs(nameBox.y - idBox.y) < 2 && idBox.x > nameBox.x, 'Name and ID inputs must share the second row.')
    const labels = editor.locator('.ui-resource-identity-fields').first().locator('label > span')
    assert.ok((await labels.first().boundingBox()).y < nameBox.y, 'Labels must be above their inputs.')
    for (const [sectionName, buttonName, path] of [['Skills', 'Add skill directories', skillRoot], ['Custom tools', 'Add tool directories', toolRoot]]) {
      await application.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, path)
      const section = editor.getByRole('region', { name: sectionName, exact: true })
      await section.getByRole('button', { name: buttonName, exact: true }).click()
      await section.getByRole('button', { name: sectionName, exact: true }).click()
      const directory = section.getByRole('region', { name: path, exact: true })
      const directoryId = directory.getByRole('textbox', { name: 'ID', exact: true })
      await expect(directoryId).toHaveValue(/^[a-f0-9]{12}$/)
      const resourceKind = sectionName === 'Skills' ? 'skill' : 'tool'
      const oldRootId = `expert:reference:${resourceKind}:${await directoryId.inputValue()}`
      const resourceName = resourceKind === 'skill' ? 'guide' : 'lookup'
      const oldSelectionId = `${oldRootId}:${resourceName}`
      await section.getByRole('radiogroup', { name: sectionName, exact: true }).getByText('Custom', { exact: true }).click()
      await directory.getByRole('checkbox').first().check()
      await expect.poll(async () => {
        const capabilities = (await snapshot()).experts[0].capabilities
        return resourceKind === 'skill' ? capabilities.skills.entries.some(item => item.id === oldSelectionId && item.model)
          : capabilities.customTools.entries.includes(oldSelectionId)
      }).toBe(true)
      const directoryNameBox = await directory.getByRole('textbox', { name: 'Name', exact: true }).boundingBox()
      const directoryIdBox = await directoryId.boundingBox()
      assert.ok(Math.abs(directoryNameBox.y - directoryIdBox.y) < 2, 'Scoped directory fields should remain side by side in the narrower nested editor.')
      for (const [field, value] of [['name', `Private ${sectionName}`], ['id', sectionName === 'Skills' ? 'private-skills' : 'private-tools']]) {
        const stop = await watchScopedDirectory(page, directory)
        const input = directory.getByRole('textbox', { name: field === 'id' ? 'ID' : 'Name', exact: true })
        await input.fill(value); await input.press('Tab')
        await expect.poll(async () => (await snapshot()).experts[0][sectionName === 'Skills' ? 'skillDirectories' : 'toolDirectories'][0][field]).toBe(value)
        await expect(input).toHaveValue(value)
        await expect(directory.getByRole('checkbox').first()).toBeVisible()
        await expect.poll(() => directory.evaluate(node => Boolean(node.closest('[inert]')))).toBe(false)
        await stop()
      }
      await expect(section.getByRole('region', { name: oldRootId, exact: true })).toHaveCount(0)
      await expect(directory.getByRole('checkbox').first()).toBeChecked()
      const saved = (await snapshot()).experts[0].capabilities
      const selectedIds = resourceKind === 'skill' ? saved.skills.entries.map(item => item.id) : saved.customTools.entries
      assert.ok(selectedIds.includes(`expert:reference:${resourceKind}:private-${resourceKind === 'skill' ? 'skills' : 'tools'}:${resourceName}`))
      assert.ok(!selectedIds.includes(oldSelectionId))
      if (process.env.ANAS_E2E_DIRECTORY_SCREENSHOT_PREFIX) await section.screenshot({ path: `${process.env.ANAS_E2E_DIRECTORY_SCREENSHOT_PREFIX}-retained-${resourceKind}.png` })
    }
    for (const nextId of ['reference-renamed', 'reference']) {
      await id.fill(nextId); await id.press('Tab')
      await expect.poll(async () => (await snapshot()).experts[0].id).toBe(nextId)
      const saved = (await snapshot()).experts[0]
      assert.equal(basename(saved.directory), nextId)
      assert.deepEqual(saved.capabilities.skills.entries, [{ id: `expert:${nextId}:skill:private-skills:guide`, model: true, shortcut: false }])
      assert.deepEqual(saved.capabilities.customTools.entries, [`expert:${nextId}:tool:private-tools:lookup`])
      const manifest = JSON.parse(await readFile(join(saved.directory, 'EXPERT.json'), 'utf8'))
      assert.deepEqual(manifest.capabilities.skills.entries, saved.capabilities.skills.entries)
      assert.deepEqual(manifest.capabilities.custom_tools.entries, saved.capabilities.customTools.entries)
      for (const [sectionName, path] of [['Skills', skillRoot], ['Custom tools', toolRoot]]) {
        const section = editor.getByRole('region', { name: sectionName, exact: true })
        const toggle = section.getByRole('button', { name: sectionName, exact: true })
        if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
        await expect(section.getByRole('region', { name: path, exact: true }).getByRole('checkbox').first()).toBeChecked()
        await expect(section.getByText('Missing references', { exact: false })).toHaveCount(0)
      }
    }
    await page.evaluate(async () => {
      const previous = (await globalThis.gale.config.get()).experts[0]
      await globalThis.gale.experts.save({ ...previous, capabilities: { ...previous.capabilities,
        skills: { ...previous.capabilities.skills, entries: [...previous.capabilities.skills.entries,
          { id: 'expert:former:skill:gone:guide', model: true, shortcut: false },
          { id: 'expert:former:skill:gone:notes', model: false, shortcut: false }] },
        customTools: { ...previous.capabilities.customTools, entries: [...previous.capabilities.customTools.entries,
          'expert:former:tool:gone:lookup', 'expert:former:tool:gone:second'] }
      } }, previous)
    })
    await page.locator('.ui-list-pane-header').getByRole('button', { name: 'Refresh', exact: true }).click()
    for (const [sectionName, kind] of [['Skills', 'skill'], ['Custom tools', 'tool']]) {
      const section = editor.getByRole('region', { name: sectionName, exact: true })
      const toggle = section.getByRole('button', { name: sectionName, exact: true })
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
      const missing = section.getByRole('region', { name: `expert:former:${kind}:gone`, exact: true })
      await expect(missing.getByRole('checkbox')).toHaveCount(2)
      if (kind === 'skill') {
        for (const selected of [true, false, true]) {
          await missing.getByRole('button', { name: selected ? 'Select all' : 'Deselect all', exact: true }).click()
          await expect.poll(async () => (await snapshot()).experts[0].capabilities.skills.entries
            .filter(entry => entry.id.startsWith('expert:former:skill:gone:')).every(entry => entry.model === selected && !entry.shortcut)).toBe(true)
          for (const checkbox of await missing.getByRole('checkbox').all()) await expect(checkbox).toBeChecked({ checked: selected })
        }
      }
      if (process.env.ANAS_E2E_DIRECTORY_SCREENSHOT_PREFIX) await section.screenshot({ path: `${process.env.ANAS_E2E_DIRECTORY_SCREENSHOT_PREFIX}-missing-${kind}.png` })
      await missing.getByRole('button', { name: 'Remove missing references in this group', exact: true }).click()
      await expect(missing).toHaveCount(0)
      await expect.poll(async () => {
        const capabilities = (await snapshot()).experts[0].capabilities
        return kind === 'skill' ? capabilities.skills.entries.map(entry => entry.id) : capabilities.customTools.entries
      }).toEqual([kind === 'skill' ? 'expert:reference:skill:private-skills:guide' : 'expert:reference:tool:private-tools:lookup'])
    }
    const screenshot = process.env.ANAS_E2E_RESOURCE_SCREENSHOT
    if (screenshot) await page.screenshot({ path: screenshot })
    await page.locator('[data-settings-tab="subagents"]').click()
    await page.locator('.ui-list-pane').getByRole('button', { name: /^User\s*\d+$/ }).click()
    await page.getByRole('button', { name: 'New subagent', exact: true }).click()
    await expect.poll(async () => (await snapshot()).subagents.filter(item => !item.builtIn).length).toBe(1)
    const agent = (await snapshot()).subagents.find(item => !item.builtIn)
    const agentId = page.getByRole('textbox', { name: 'ID', exact: true })
    await agentId.fill('delegate'); await agentId.press('Tab')
    await expect.poll(async () => (await snapshot()).subagents.find(item => !item.builtIn).id).toBe('delegate')
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('协作助手')
    await page.getByRole('textbox', { name: 'Name', exact: true }).press('Tab')
    await expect.poll(async () => (await snapshot()).subagents.find(item => !item.builtIn).name).toBe('协作助手')
    assert.notEqual((await snapshot()).subagents.find(item => !item.builtIn).directory, agent.directory)
    await expect(page.getByText('Failed to load packaged resources', { exact: false })).toHaveCount(0)
    const subagentRoot = join(home, 'shared-subagents'), expertRoot = join(home, 'shared-experts')
    for (const [source, destination, manifestFile, publicId] of [
      [(await snapshot()).subagents.find(item => item.id === 'delegate').directory, join(subagentRoot, 'external-agent'), 'AGENT.json', 'external-agent'],
      [(await snapshot()).experts.find(item => item.id === 'reference').directory, join(expertRoot, 'external-expert'), 'EXPERT.json', 'external-expert']
    ]) {
      await cp(source, destination, { recursive: true })
      const manifestPath = join(destination, manifestFile)
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
      await writeFile(manifestPath, JSON.stringify({ ...manifest, id: publicId, name: publicId }))
    }
    for (const [kind, path, displayName, publicId] of [
      ['skills', skillRoot, 'Skill library', 'library-skills'],
      ['tools', toolRoot, 'Tool library', 'library-tools'],
      ['subagents', subagentRoot, 'Agent library', 'library-agents'],
      ['expert', expertRoot, 'Expert library', 'library-experts']
    ]) {
      await page.locator(`[data-settings-tab="${kind}"]`).click()
      await application.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, path)
      await page.getByRole('button', { name: 'Add directory', exact: true }).click()
      const rootRow = page.locator('.settings-skill-tree-root').filter({ hasText: basename(path) })
      await rootRow.locator('.settings-skill-tree-select').click()
      if (await rootRow.locator('.settings-skill-tree-toggle').getAttribute('aria-expanded') === 'false') await rootRow.locator('.settings-skill-tree-toggle').click()
      const directoryEditor = page.locator('.settings-skill-root-editor')
      const fields = { name: directoryEditor.getByRole('textbox', { name: 'Name', exact: true }), id: directoryEditor.getByRole('textbox', { name: 'ID', exact: true }) }
      for (const [field, value] of [['name', displayName], ['id', publicId]]) {
        const stop = await watchDirectoryEditor(page)
        await fields[field].fill(value); await fields[field].press('Tab')
        await expect.poll(async () => page.evaluate(async ({ kind, path, field }) => {
          const roots = kind === 'expert' ? await globalThis.gale.experts.roots()
            : kind === 'subagents' ? await globalThis.gale.config.listSubagentRoots() : (await globalThis.gale[kind].get()).roots
          return roots.find(root => root.path === path)?.[field]
        }, { kind, path, field })).toBe(value)
        await expect(fields[field]).toHaveValue(value)
        await expect(page.locator('.ui-list-pane-header[aria-busy="true"]')).toHaveCount(0)
        await stop()
      }
      if (process.env.ANAS_E2E_DIRECTORY_SCREENSHOT_PREFIX) await page.screenshot({ path: `${process.env.ANAS_E2E_DIRECTORY_SCREENSHOT_PREFIX}-${kind}.png` })
    }
    const projectId = await page.evaluate(async ({ skillRoot, toolRoot }) => {
      const api = globalThis.gale, base = (await api.projects.list())[0]
      const reference = (id, path) => ({ id, name: '共享目录', path })
      const result = await api.projects.create({ ...base, name: 'Resource references', sourceFolders: [], skillDirectories: [reference('selected-skills', skillRoot)], toolDirectories: [reference('selected-tools', toolRoot)] })
      if (result.status !== 'ok') throw new Error(JSON.stringify(result))
      const project = result.value
      const before = await api.tools.get({ projectId: project.id })
      const oldId = before.tools.find(item => item.source === 'project').id
      const saved = await api.projects.update(project.id, { ...project, toolDirectories: [reference('renamed-tools', toolRoot)], capabilities: { ...project.capabilities, customTools: { mode: 'custom', project: false, entries: [oldId] } } })
      if (saved.status !== 'ok') throw new Error(JSON.stringify(saved))
      const after = await api.tools.get({ projectId: project.id })
      if (after.tools.some(item => item.id === oldId)) throw new Error('Old directory selection was retargeted')
      return project.id
    }, { skillRoot, toolRoot })
    await page.getByRole('button', { name: 'Back to app', exact: true }).click()
    await page.reload()
    await page.locator('.project-thread-group').filter({ hasText: 'Resource references' }).locator('.project-thread-more').click()
    await page.locator('.project-details-action').filter({ hasText: 'Edit' }).click()
    const projectDialog = page.locator('.project-dialog')
    for (const [sectionName, path, publicId] of [['Skills', skillRoot, 'project-skills'], ['Custom tools', toolRoot, 'project-tools']]) {
      const section = projectDialog.getByRole('region', { name: sectionName, exact: true })
      await section.getByRole('button', { name: sectionName, exact: true }).click()
      const directory = section.getByRole('region', { name: path, exact: true })
      if (sectionName === 'Skills') {
        await section.getByRole('radiogroup', { name: sectionName, exact: true }).getByText('Custom', { exact: true }).click()
        await directory.getByRole('checkbox').first().check()
      }
      for (const [field, value] of [['name', `Project ${sectionName}`], ['id', publicId]]) {
        const stop = await watchScopedDirectory(page, directory)
        const input = directory.getByRole('textbox', { name: field === 'id' ? 'ID' : 'Name', exact: true })
        await input.fill(value); await input.press('Tab')
        await expect(input).toHaveValue(value)
        await expect(directory.getByRole('checkbox').first()).toBeVisible()
        await expect.poll(() => directory.evaluate(node => Boolean(node.closest('[inert]')))).toBe(false)
        await stop()
      }
      const oldRootId = sectionName === 'Skills' ? 'project:selected-skills' : 'project:selected-tools'
      const missing = section.getByRole('region', { name: oldRootId, exact: true })
      if (sectionName === 'Skills') {
        await expect(missing).toHaveCount(0)
        await expect(directory.getByRole('checkbox').first()).toBeChecked()
      } else {
        await expect(missing.getByRole('checkbox', { name: 'lookup', exact: true })).toBeChecked()
        await expect(missing.getByRole('checkbox', { name: 'lookup', exact: true })).toHaveAccessibleDescription('Missing references')
        await expect(directory.getByRole('checkbox').first()).not.toBeChecked()
      }
    }
    if (process.env.ANAS_E2E_DIRECTORY_SCREENSHOT_PREFIX) await page.screenshot({ path: `${process.env.ANAS_E2E_DIRECTORY_SCREENSHOT_PREFIX}-project.png` })
    await projectDialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(projectDialog).toHaveCount(0)
    const editedProject = await page.evaluate(async id => (await globalThis.gale.projects.list()).find(project => project.id === id), projectId)
    assert.equal(editedProject.skillDirectories[0].id, 'project-skills')
    assert.equal(editedProject.toolDirectories[0].id, 'project-tools')
    assert.deepEqual(editedProject.capabilities.skills.entries, [{ id: 'project:project-skills:guide', model: true, shortcut: true }])
    assert.deepEqual(editedProject.capabilities.customTools.entries, ['project:selected-tools:lookup'], 'Editing one directory must not retarget references to a different, missing directory.')
    assert.deepEqual(errors, [])
    await closeElectronTestApplication(application); application = undefined
    const projectPath = join(home, 'db/projects', projectId, 'project.json')
    const stored = JSON.parse(await readFile(projectPath, 'utf8'))
    stored.project.skill_directories = [skillRoot]; stored.project.tool_directories = [toolRoot]
    const original = JSON.stringify(stored)
    await writeFile(projectPath, original)
    application = await launch(home)
    page = await application.firstWindow()
    await page.locator('[data-agent-composer-input]').waitFor()
    const legacy = await page.evaluate(async id => (await globalThis.gale.projects.list()).find(item => item.id === id), projectId)
    assert.deepEqual(legacy.skillDirectories, []); assert.deepEqual(legacy.toolDirectories, [])
    assert.equal(await readFile(projectPath, 'utf8'), original)
    await closeElectronTestApplication(application); application = undefined
    const agentDirectory = join(home, 'subagents/delegate'), stage = join(home, 'subagents/.transaction')
    const settingsFile = join(home, 'config/subagents.json'), before = await readFile(settingsFile, 'utf8')
    await mkdir(stage)
    await rename(agentDirectory, join(stage, 'previous'))
    await writeFile(join(stage, 'previous/retained.txt'), 'Retain the complete Agent package.')
    const transaction = JSON.stringify({ version: 99, directory: 'delegate', hadPackage: true, remove: false, before, after: 'uncommitted' })
    await writeFile(join(stage, 'transaction.json'), transaction)
    application = await launch(home)
    await application.evaluate(({ app }, directory) => app.setPath('documents', directory), recoveryDocuments)
    const recovery = await application.firstWindow()
    await recovery.reload()
    await recovery.getByRole('group', { name: 'subagents/.transaction', exact: true }).getByRole('button', { name: /^(修复|Repair)$/ }).click()
    await recovery.getByRole('alertdialog').getByRole('button', { name: /^(修复|Repair)$/ }).click()
    await expect.poll(async () => (await recovery.evaluate(() => globalThis.gale.recovery.inspect())).files.find(file => file.name === 'subagents/.transaction').repairableFields).toEqual([])
    const repair = await recovery.evaluate(() => globalThis.gale.recovery.inspect())
    assert.equal(await readFile(join(repair.lastPreservationPath, 'data/subagents/.transaction/transaction.json'), 'utf8'), transaction)
    assert.equal(await readFile(join(repair.lastPreservationPath, 'data/subagents/.transaction/previous/retained.txt'), 'utf8'), 'Retain the complete Agent package.')
    assert.equal(await readFile(settingsFile, 'utf8'), before)
    await closeElectronTestApplication(application); application = undefined
    application = await launch(home)
    page = await application.firstWindow()
    await page.locator('[data-agent-composer-input]').waitFor()
    assert.equal((await page.evaluate(() => globalThis.gale.config.get())).subagents.find(item => item.id === 'delegate').name, '协作助手')
    assert.equal(await readFile(join(agentDirectory, 'retained.txt'), 'utf8'), 'Retain the complete Agent package.')
    await closeElectronTestApplication(application); application = undefined
    const publishedDirectory = join(home, 'subagents/delegate-new')
    const prior = await readFile(settingsFile, 'utf8')
    await mkdir(stage)
    await rename(agentDirectory, join(stage, 'previous'))
    await cp(join(stage, 'previous'), publishedDirectory, { recursive: true })
    const manifestPath = join(publishedDirectory, 'AGENT.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    await writeFile(manifestPath, JSON.stringify({ ...manifest, id: 'delegate-new' }))
    const committedSettings = JSON.parse(prior)
    committedSettings.order = committedSettings.order.map(id => id === 'delegate' ? 'delegate-new' : id)
    committedSettings.disabled = committedSettings.disabled.map(id => id === 'delegate' ? 'delegate-new' : id)
    const committed = JSON.stringify(committedSettings)
    await writeFile(settingsFile, committed)
    await writeFile(join(stage, 'transaction.json'), JSON.stringify({ version: 99, directory: 'delegate-new', previous_directory: 'delegate', hadPackage: true, remove: false, before: prior, after: committed }))
    application = await launch(home)
    await application.evaluate(({ app }, directory) => app.setPath('documents', directory), recoveryDocuments)
    const committedRecovery = await application.firstWindow()
    await committedRecovery.reload()
    await committedRecovery.getByRole('group', { name: 'subagents/.transaction', exact: true }).getByRole('button', { name: /^(修复|Repair)$/ }).click()
    await committedRecovery.getByRole('alertdialog').getByRole('button', { name: /^(修复|Repair)$/ }).click()
    await expect.poll(async () => (await committedRecovery.evaluate(() => globalThis.gale.recovery.inspect())).files.find(file => file.name === 'subagents/.transaction').repairableFields).toEqual([])
    const committedRepair = await committedRecovery.evaluate(() => globalThis.gale.recovery.inspect())
    assert.equal(JSON.parse(await readFile(join(committedRepair.lastPreservationPath, 'data/subagents/.transaction/previous/AGENT.json'), 'utf8')).id, 'delegate')
    assert.equal(await readFile(settingsFile, 'utf8'), committed)
    await closeElectronTestApplication(application); application = undefined
    application = await launch(home)
    page = await application.firstWindow()
    await page.locator('[data-agent-composer-input]').waitFor()
    const repairedAgents = (await page.evaluate(() => globalThis.gale.config.get())).subagents
    assert.equal(repairedAgents.some(item => item.id === 'delegate'), false)
    assert.equal(repairedAgents.find(item => item.id === 'delegate-new').name, '协作助手')
    assert.equal(await readFile(join(publishedDirectory, 'retained.txt'), 'utf8'), 'Retain the complete Agent package.')
    console.log('Resource identity UI, scoped roots, ID rename, old-reference invalidation, nonblocking reads and preserved Agent transaction repair with usable restart and no reactivation of committed old IDs passed.')
  } finally {
    if (application) await closeElectronTestApplication(application)
    await rm(home, { recursive: true, force: true })
    await rm(recoveryDocuments, { recursive: true, force: true })
  }
}
module.exports = { verifyResourceIdentity }
