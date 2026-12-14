const { openCapabilityProject } = require('./electron-capabilities.cjs')
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { mkdir, mkdtemp, rm, writeFile, readFile, cp, appendFile, realpath } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { expect } = require('playwright/test')
const { closeElectronTestApplication } = require('./electron-test-close.cjs')
const { pluginPage, observeStableControls, expectWarningColor } = require('./electron-plugin-helpers.cjs')

async function readHistoryImages(page, threadId) {
  return page.evaluate(async threadId => {
    const api = globalThis.gale.agent
    const thread = threadId ? { id: threadId } : (await api.threads.list())[0]
    const snapshot = await api.threads.get(thread.id)
    const tools = await Promise.all(snapshot.activities.map(async activity => {
      const input = { threadId: thread.id, runId: activity.runId, requestId: crypto.randomUUID() }
      const directory = await api.activities.directory(input)
      const groups = await Promise.all(directory.items.filter(item => item.type === 'process').map(group =>
        api.activities.directory({ ...input, parentId: group.key, requestId: crypto.randomUUID() })))
      return [...directory.items, ...groups.flatMap(group => group.items)]
        .flatMap(item => item.type === 'entry' && item.item.type === 'tool' && item.item.tool.call.name === 'plugin__example-text-tools__image' ? [item.item.tool] : [])
    }))
    const images = await Promise.all(tools.flat().map(tool => api.activities.detail({ ...tool.detail, field: 'output' })))
    return { thread, images }
  }, threadId)
}

async function verifyPluginTools(launchApplication) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'anas-plugin-tools-')))
  const archiveRoot = await realpath(await mkdtemp(join(tmpdir(), 'anas-plugin-backup-')))
  const requests = [], errors = []
  let application, mode = 'echo'
  const server = createServer((request, response) => {
    void (async () => {
      let body = ''
      for await (const chunk of request) body += chunk
      const input = JSON.parse(body)
      requests.push(input)
      const last = input.messages.at(-1)
      const toolName = input.tools.find(tool => tool.function.name === `plugin__example-text-tools__${mode}`)?.function.name
      const system = JSON.stringify(input.messages.filter(message => ['system', 'developer'].includes(message.role)))
      assert.equal(/plugin:[a-f0-9]{12}:(?:skill|tool|prompt):/.test(system), false, 'Configuration resource IDs must not be added to model instructions.')
      assert.equal(system.includes('<plugin_instructions>'), false)
      assert.equal(system.includes('Tool names:'), false)
      if (mode === 'instructions') {
        assert.ok(system.includes('preserve the author'))
        assert.ok(system.replace(/\\+/g, '/').includes('proofread/SKILL.md'), 'Plugin skills must join the ordinary skill catalog.')
      } else if (mode !== 'expert') assert.ok(toolName, 'The selected plugin declaration must reach the model.')
      const calls = mode === 'expert' ? privateExpertCalls(input, requests.length, system) : mode === 'instructions' || last.role === 'tool' || (Array.isArray(last.content) && last.content.some(block => block.type === 'image_url')) ? undefined : [{ id: `plugin-${requests.length}`, type: 'function',
        function: { name: toolName, arguments: JSON.stringify(mode === 'wait' ? { seconds: 60 } : mode === 'image' ? {} : { text: 'PLUGIN_ECHO_RESULT' }) } }]
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ id: `request-${requests.length}`, object: 'chat.completion', created: 1, model: input.model,
        choices: [{ index: 0, finish_reason: calls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: calls ? null : 'PLUGIN_TOOL_FINISHED', ...(calls ? { tool_calls: calls } : {}) } }],
        usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 } }))
    })().catch(error => { errors.push(String(error)); response.writeHead(500); response.end() })
  })
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const fixture = join(home, 'fixture'), callsFile = join(home, 'calls.jsonl'), startedCallsFile = join(home, 'started-calls.jsonl')
    await cp(resolve(__dirname, '../data/examples/plugins/text-tools'), fixture, { recursive: true })
    const fixtureManifest = JSON.parse(await readFile(join(fixture, 'PLUGIN.json'), 'utf8'))
    // Existing API 2 packages may retain dependency metadata; it must have no effect.
    fixtureManifest.skills = [{ id: 'echo-guide', path: 'skills/echo-guide/SKILL.md', tools: ['echo'] }]
    fixtureManifest.prompts = [{ id: 'echo-hint', path: 'echo-hint.md', description: 'Echo dependency fixture.', tools: ['echo'] }]
    await mkdir(join(fixture, 'skills/echo-guide'), { recursive: true })
    await writeFile(join(fixture, 'skills/echo-guide/SKILL.md'), '---\nname: echo-guide\ndescription: Echo dependency fixture.\n---\nUse plugin__example-text-tools__echo for supplied text.\n')
    await writeFile(join(fixture, 'echo-hint.md'), 'ECHO_DEPENDENCY_HINT')
    await writeFile(join(fixture, 'PLUGIN.json'), JSON.stringify(fixtureManifest))
    await appendFile(join(fixture, 'backend.cjs'), `
let calls = 0;
module.exports.activate = async ({ host }) => { await host.getViews(); };
for (const [name, handler] of Object.entries(module.exports.tools)) {
  module.exports.tools[name] = async (params, context) => {
    const index = ++calls;
    require('node:fs').appendFileSync(${JSON.stringify(startedCallsFile)}, JSON.stringify({ index, name }) + '\\n');
    try { return await handler(params, context); }
    finally {
      require('node:fs').appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify({ index, name,
        contextKeys: Object.keys(context).sort(), cancelled: context.signal.aborted }) + '\\n');
    }
  };
}
`)
    application = await launchApplication(home)
    application.process().stderr.on('data', chunk => { void writeFile(join(tmpdir(), 'anas-plugin-tools-startup.log'), chunk, { flag: 'a' }) })
    const page = await application.firstWindow()
    page.setDefaultTimeout(45_000)
    page.on('pageerror', error => errors.push(String(error)))
    await page.locator('[data-agent-composer-input]').waitFor()
    await application.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, join(fixture, 'PLUGIN.json'))
    await page.evaluate(async port => {
      const api = globalThis.gale
      await api.config.updateSettings({ language: 'en', theme: 'dark' })
      await api.plugins.install()
      const saved = await api.config.saveModelProvider({ name: 'Plugin test', protocol: 'openai_chat_completions', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: '', parameters: {} })
      const providerId = saved.providers.find(provider => provider.name === 'Plugin test').id
      const configured = await api.config.saveProviderModel({ providerId, displayName: 'Plugin test', model: 'plugin-test', parameters: {}, parameterPresetMode: 'none', parameterPresets: [],
        capabilities: { vision: true, toolUse: true }, stream: false, maxContextTokens: 128000, maxOutputTokens: 1000,
        contextCompressionThreshold: 0.8, contextCompressionEnabled: false })
      await api.config.selectDefaultModel(configured.providers.find(provider => provider.id === providerId).models[0].id)
      const base = (await api.projects.list()).find(project => project.id === 'default-workspace')
      const plugin = (await api.plugins.list()).find(item => item.id === 'example-text-tools')
      const project = await api.projects.create({ ...base, name: 'Plugin capability fixture', capabilities: { ...base.capabilities, toolMode: 'selected', tools: [], planning: false, environment: false, profile: false, workspace: false, memory: false,
          skills: { mode: 'off', project: false, entries: [] }, subagents: { mode: 'off', ids: [] }, mcp: { defaultMode: 'selected', servers: [] },
          backgroundTools: false, pluginMode: 'off', plugins: [{ id: plugin.key, mode: 'all' }], pluginTools: [] } })
      if (project.status !== 'ok') throw new Error(JSON.stringify(project))
      await api.agent.workspace.set({ mode: 'new_thread', projectId: project.value.id, modelParameterPresetId: null })
    }, server.address().port)
    await page.reload()
    await page.locator('[data-agent-composer-input]').waitFor()
    await page.getByRole('button', { name: 'Workspace menu', exact: true }).click()
    await expect(page.getByRole('menuitem', { name: 'Notepad', exact: true })).toHaveCount(0)
    await expect(page.getByRole('menuitem', { name: 'File changes', exact: true })).toBeVisible()
    await page.getByRole('menuitem', { name: 'Plugin settings', exact: true }).click()
    await expect(page.locator('.plugin-settings')).toBeVisible()
    await page.locator('[data-settings-tab="tools"]').click()
    await page.getByRole('button', { name: /^Plugins\s*3$/ }).click()
    await expect(page.getByRole('region', { name: 'Text tools', exact: true })).toBeVisible()
    await page.screenshot({ path: join(tmpdir(), 'anas-plugin-tools-catalog.png') })
    await page.getByRole('button', { name: /^plugin__example-text-tools__echo:/ }).click()
    const definition = page.getByRole('dialog')
    await expect(definition.getByText('Operation type: Read-only (read) · Timeout: 30 seconds', { exact: true })).toBeVisible()
    const modelDefinition = JSON.parse(await definition.locator('pre').textContent())
    assert.equal(modelDefinition.name, 'plugin__example-text-tools__echo')
    assert.deepEqual(modelDefinition.parameters, JSON.parse(await readFile(join(fixture, 'PLUGIN.json'), 'utf8')).tools[0].input_schema)
    await page.evaluate(() => globalThis.gale.config.updateSettings({ language: 'zh-CN' }))
    const executionSummary = definition.getByText('操作类型：只读 (read)　超时：30秒', { exact: true })
    await expect(executionSummary).toBeVisible()
    assert.ok(await executionSummary.evaluate(element => {
      const range = element.ownerDocument.createRange()
      range.selectNodeContents(element)
      return range.getClientRects().length === 1
    }),
      'Plugin operation type and timeout should fit on one line.')
    await page.screenshot({ path: resolve('tmp/plugin-tool-details.png') })
    await page.evaluate(() => globalThis.gale.config.updateSettings({ language: 'en' }))
    await definition.getByRole('button', { name: 'Close', exact: true }).click()
    assert.equal((await page.evaluate(() => globalThis.gale.plugins.list()))[0].backendStatus, 'stopped', 'Browsing the catalog must not start plugin code.')
    assert.deepEqual(await page.evaluate(async () => (await globalThis.gale.projects.list()).find(project => project.name === 'Plugin capability fixture').capabilities.pluginTools), [], 'Browsing definitions must not enable tools.')
    await page.getByRole('button', { name: 'Back to app', exact: true }).click()
    const capabilityDialog = await openCapabilityProject(page, 'Plugin capability fixture')
    await capabilityDialog.getByRole('button', { name: 'Plugins', exact: true }).click()
    const pluginCheckbox = capabilityDialog.getByRole('checkbox', { name: 'Text tools', exact: true })
    await expect(pluginCheckbox).not.toBeChecked()
    await expect(capabilityDialog.getByRole('radiogroup', { name: 'Plugins', exact: true })).toBeVisible()
    assert.equal((await page.evaluate(() => globalThis.gale.plugins.list()))[0].backendStatus, 'stopped')
    await expect(pluginCheckbox).toBeDisabled()
    await capabilityDialog.getByRole('radiogroup', { name: 'Plugins', exact: true }).getByText('Custom', { exact: true }).click()
    await pluginCheckbox.check()
    await pluginCheckbox.uncheck()
    await pluginCheckbox.check()
    await capabilityDialog.getByRole('button', { name: 'Plugins', exact: true }).click()
    await expect(pluginCheckbox).not.toBeVisible()
    await capabilityDialog.getByRole('button', { name: 'Plugins', exact: true }).click()
    await expect(pluginCheckbox).toBeChecked()
    await page.screenshot({ path: join(tmpdir(), 'anas-plugin-tools-capabilities.png') })
    await capabilityDialog.getByRole('button', { name: 'Save', exact: true }).click()
    const savedCapabilities = await page.evaluate(async () => (await globalThis.gale.projects.list()).find(project => project.name === 'Plugin capability fixture').capabilities)
    const textPluginKey = await page.evaluate(async () => (await globalThis.gale.plugins.list()).find(plugin => plugin.id === 'example-text-tools').key)
    assert.deepEqual(savedCapabilities.plugins, [{ id: textPluginKey, mode: 'all' }])
    assert.deepEqual(savedCapabilities.pluginTools, [])
    await page.locator('.sidebar-settings').click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await page.locator('[data-settings-tab="plugins"]').click()
    await expect(page.getByRole('radio', { name: 'Capabilities', exact: true })).toHaveCount(0)
    const echoChoice = page.getByRole('checkbox', { name: 'echo', exact: true })
    await expect(echoChoice).toBeChecked()
    await expect(page.getByRole('button', { name: 'echo', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'echo-guide', exact: true })).toHaveCount(0)
    const previewCapabilities = () => page.evaluate(async () => {
      const api = globalThis.gale
      const project = (await api.projects.list()).find(item => item.name === 'Plugin capability fixture')
      return (await api.agent.context.previewModelRequest({ projectId: project.id, project, settings: (await api.config.get()).settings })).content
    })
    await page.evaluate(() => {
      const selector = 'input[aria-label="wait"]'
      const original = globalThis.document.querySelector(selector)
      const samples = []
      const sample = () => {
        const current = globalThis.document.querySelector(selector)
        samples.push({ sameNode: current === original, opacity: current ? globalThis.getComputedStyle(current).opacity : null,
          height: globalThis.document.querySelector('.settings-contribution-group')?.getBoundingClientRect().height })
      }
        const observer = new globalThis.MutationObserver(sample)
      observer.observe(globalThis.document.querySelector('.plugin-settings'), { subtree: true, childList: true, attributes: true })
      sample()
      globalThis.__finishPluginSaveSamples = () => { sample(); observer.disconnect(); return samples }
    })
    await echoChoice.uncheck()
    await expect(echoChoice).not.toBeChecked()
    await expect(echoChoice).not.toHaveAttribute('aria-busy', 'true')
    assert.equal(await readFile(join(home, 'plugins/example-text-tools/PLUGIN.json'), 'utf8'), JSON.stringify(fixtureManifest))
    const saveSamples = await page.evaluate(() => globalThis.__finishPluginSaveSamples())
    assert.ok(saveSamples.every(sample => sample.sameNode && sample.opacity === '1' && sample.height === saveSamples[0].height),
      'Saving one capability must not dim, remount or resize unrelated controls: ' + JSON.stringify(saveSamples))
    assert.equal((await previewCapabilities()).includes('plugin__example-text-tools__echo'), false)
    assert.equal((await previewCapabilities()).includes('ECHO_DEPENDENCY_HINT'), true)
    assert.equal((await previewCapabilities()).replace(/\\+/g, '/').includes('echo-guide/SKILL.md'), true)
    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => globalThis.gale.config.updateSettings({ theme }), theme)
      for (const name of ['echo-guide', 'echo-hint']) {
        const dependent = name === 'echo-guide' ? page.locator('code').filter({ hasText: /^echo-guide$/ }) : page.getByRole('button', { name, exact: true })
        const dependentName = name === 'echo-guide' ? dependent : dependent.locator('code')
        const choice = page.getByRole('checkbox', { name, exact: true })
        await expect(choice).toBeChecked()
        await expect(dependent).not.toHaveAttribute('data-tooltip', /plugin__example-text-tools__echo/)
        await expect(dependentName).not.toHaveClass(/ui-resource-unavailable/)
        await dependent.hover()
        await expect(dependentName).not.toHaveClass(/ui-resource-unavailable/)
        if (name === 'echo-hint') {
          await choice.focus()
          await page.keyboard.press('Tab')
          await expect(dependent).toBeFocused()
          await expect(dependentName).not.toHaveClass(/ui-resource-unavailable/)
        }
      }
      await page.locator('[data-settings-tab="tools"]').click()
      await page.getByRole('button', { name: /^Plugins\s*3$/ }).click()
      const disabledTool = page.getByRole('button', { name: /^plugin__example-text-tools__echo:/ })
      await expect(disabledTool).toHaveAttribute('data-tooltip', 'This tool is disabled in plugin settings.')
      await expectWarningColor(disabledTool.locator('code'))
      await disabledTool.hover()
      await expectWarningColor(disabledTool.locator('code'))
      await page.locator('[data-settings-tab="plugins"]').click()
    }
    await page.screenshot({ path: resolve('tmp/plugin-independent-contributions.png') })
    await page.evaluate(() => globalThis.gale.config.updateSettings({ theme: 'dark' }))
    const toolChoices = page.getByRole('group', { name: 'Tools', exact: true })
    await toolChoices.getByRole('button', { name: 'Select all', exact: true }).click()
    await expect(echoChoice).toBeChecked()
    await expect(toolChoices).toHaveAttribute('open', '')
    await expect(page.locator('code').filter({ hasText: /^echo-guide$/ })).not.toHaveClass(/ui-resource-unavailable/)
    assert.ok((await previewCapabilities()).includes('ECHO_DEPENDENCY_HINT'))
    assert.ok((await previewCapabilities()).replace(/\\+/g, '/').includes('echo-guide/SKILL.md'))
    assert.ok((await previewCapabilities()).includes('plugin__example-text-tools__echo'))
    const skillChoices = page.getByRole('group', { name: 'Skills', exact: true })
    await skillChoices.getByRole('button', { name: 'Deselect all', exact: true }).click()
    for (const checkbox of await skillChoices.getByRole('checkbox').all()) await expect(checkbox).not.toBeChecked()
    await expect(skillChoices).toHaveAttribute('open', '')
    await expect.poll(async () => (await previewCapabilities()).replace(/\\+/g, '/').includes('echo-guide/SKILL.md')).toBe(false)
    await skillChoices.getByRole('button', { name: 'Select all', exact: true }).click()
    for (const checkbox of await skillChoices.getByRole('checkbox').all()) await expect(checkbox).toBeChecked()
    await expect.poll(async () => (await previewCapabilities()).replace(/\\+/g, '/').includes('echo-guide/SKILL.md')).toBe(true)
    await page.screenshot({ path: join(__dirname, '../tmp/plugin-capability-switches.png') })
    await page.getByRole('button', { name: 'echo-hint', exact: true }).click()
    await expect(page.getByRole('dialog').getByText('ECHO_DEPENDENCY_HINT', { exact: true })).toBeVisible()
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()

    await page.getByRole('radiogroup', { name: 'Plugin details' }).getByText('Settings', { exact: true }).click()
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    const form = page.getByRole('dialog')
    await form.getByRole('textbox', { name: 'Prefix / 前缀', exact: true }).fill('Configured: ')
    await form.getByRole('checkbox', { name: 'Uppercase / 大写', exact: true }).check()
    await page.screenshot({ path: join(tmpdir(), 'anas-plugin-settings.png') })
    const originalBounds = await application.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0], bounds = window.getBounds()
      window.setSize(800, 650)
      return bounds
    })
    await page.evaluate(() => globalThis.gale.config.updateSettings({ theme: 'light', fontSize: 22 }))
    await expect(form.getByRole('textbox', { name: 'Prefix / 前缀', exact: true })).toHaveValue('Configured: ')
    await expect.poll(() => form.evaluate(element => {
      const bounds = element.getBoundingClientRect()
      return bounds.left >= 0 && bounds.right <= globalThis.innerWidth && bounds.top >= 0 && bounds.bottom <= globalThis.innerHeight
    })).toBe(true)
    await page.screenshot({ path: join(tmpdir(), 'anas-plugin-settings-light-large.png') })
    const verifyForm = await observeStableControls(page, form)
    await form.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(form).toHaveCount(0)
    await verifyForm()
    await page.evaluate(() => globalThis.gale.config.updateSettings({ theme: 'dark', fontSize: 14 }))
    await application.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0].setBounds(bounds), originalBounds)
    assert.equal((await page.evaluate(() => globalThis.gale.plugins.invoke('example-text-tools', 'settings.get'))).values.prefix, 'Configured: ')
    assert.equal((await page.evaluate(() => globalThis.gale.plugins.list()))[0].backendStatus, 'stopped', 'Settings must not start plugin code.')
    await page.getByRole('button', { name: 'Back to app', exact: true }).click()
    await page.locator('[data-agent-composer-input]').fill('Echo the supplied test text.')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(page.getByText('PLUGIN_TOOL_FINISHED', { exact: true })).toBeVisible()
    assert.ok(requests.some(input => input.tools.some(tool => tool.function.name === 'plugin__example-text-tools__echo')), 'The selected plugin must supply its declared tools.')
    assert.ok(requests.some(input => input.messages.some(message => message.role === 'tool' && JSON.stringify(message.content).includes('Configured: PLUGIN_ECHO_RESULT'))))
    assert.equal(await page.locator('iframe').count(), 0, 'Tools must run without plugin pages.')
    assert.equal((await page.evaluate(() => globalThis.gale.plugins.list()))[0].backendStatus, 'running')
    mode = 'image'
    await page.locator('[data-agent-composer-input]').fill('Return the test image.')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(page.getByText('PLUGIN_TOOL_FINISHED', { exact: true })).toHaveCount(2)
    assert.ok(requests.some(input => input.messages.some(message => Array.isArray(message.content) && message.content.some(block => block.type === 'image_url' && block.image_url.url.startsWith('data:image/png;base64,')))), 'A native image block must reach the model.')
    const persisted = await readHistoryImages(page)
    assert.ok(JSON.stringify(persisted).includes('iVBORw0KGgo'), 'The normal thread history must retain the image.')
    mode = 'wait'
    const before = requests.length
    await page.locator('[data-agent-composer-input]').fill('Wait until I cancel.')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect.poll(() => requests.length).toBeGreaterThan(before)
    await expect.poll(() => page.evaluate(async () => {
      const [thread] = await globalThis.gale.agent.threads.list()
      const snapshot = await globalThis.gale.agent.threads.get(thread.id)
      return snapshot.activities.some(activity => activity.tools.some(tool => tool.status === 'running' && tool.call.name === 'plugin__example-text-tools__wait'))
    }), { timeout: 15000 }).toBe(true)
    await expect.poll(async () => (await readFile(startedCallsFile, 'utf8')).trim().split('\n')
      .map(line => JSON.parse(line)).some(call => call.name === 'wait')).toBe(true)
    const composer = page.locator('[data-agent-composer-input]')
    const pendingDraft = '/!missing-skill Check while running.'
    await composer.fill(pendingDraft)
    await composer.press('Enter')
    await expect(page.getByText('Skill not found: missing-skill', { exact: true })).toBeVisible()
    await expect(composer).toHaveValue(pendingDraft)
    await expect(page.locator('.composer-queue')).toHaveCount(0)
    await composer.fill('')
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
    assert.equal((await page.evaluate(() => globalThis.gale.plugins.list()))[0].backendStatus, 'running', 'Cooperative cancellation must retain the backend.')
    const completedCalls = async () => (await readFile(callsFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    await expect.poll(async () => (await completedCalls()).length).toBe(3)
    const completed = await completedCalls()
    assert.deepEqual(completed.map(item => item.index), [1, 2, 3], 'Independent turns must share the same plugin backend state.')
    assert.deepEqual(completed.map(item => item.cancelled), [false, false, true])
    assert.ok(completed.every(item => JSON.stringify(item.contextKeys) === JSON.stringify(['deadline', 'host', 'signal'])), 'Tools must receive per-call services without conversation identity.')
    await application.evaluate(({ dialog }, paths) => { dialog.showOpenDialog = async (_window, options) => {
      if (options.defaultPath !== paths.examples) throw new Error('Plugin installation must open the runtime examples directory.')
      return { canceled: false, filePaths: [paths.archive] }
    } }, { examples: join(process.cwd(), 'out/examples/plugins'), archive: join(process.cwd(), 'out/examples/plugins/writing-helper.zip') })
    await page.evaluate(() => globalThis.gale.plugins.install())
    await expect(page.getByRole('button', { name: 'Workspace menu', exact: true })).toBeVisible()
    await page.locator('.sidebar-settings').click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await page.getByRole('button', { name: 'Back to app', exact: true }).click()
    const writingDialog = await openCapabilityProject(page, 'Plugin capability fixture')
    await writingDialog.getByRole('button', { name: 'Plugins', exact: true }).click()
    await writingDialog.getByRole('checkbox', { name: 'Writing helper', exact: true }).check()
    await writingDialog.getByRole('button', { name: 'Save', exact: true }).click()
    await page.locator('.sidebar-settings').click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await page.locator('[data-settings-tab="skills"]').click()
    await expect(page.getByRole('button', { name: /^Writing helper/ })).toBeVisible()
    await page.screenshot({ path: join(tmpdir(), 'anas-plugin-static-skills.png') })
    await page.getByRole('button', { name: 'Back to app', exact: true }).click()
    await page.evaluate(async () => {
      const projects = await globalThis.gale.projects.list()
      const projectId = projects.find(project => project.name === 'Plugin capability fixture').id
      const invoked = await globalThis.gale.skills.invoke(projectId, 'proofread', undefined, 'Check this prose.')
      if (!invoked.promptText.includes('preserving') && !invoked.promptText.includes('Read the supplied text')) throw new Error('Plugin skill was not invoked.')
    })
    const writingSkillId = await page.evaluate(async () => {
      const plugin = (await globalThis.gale.plugins.list()).find(item => item.id === 'writing-helper')
      return (await globalThis.gale.skills.get()).skills.find(skill => skill.rootId === `plugin:${plugin.key}` && skill.name === 'proofread').id
    })
    await page.evaluate(async id => {
      await globalThis.gale.plugins.setCapabilityEnabled('writing-helper', 'prompt', ['writing-tone'], false)
      await globalThis.gale.skills.updateAvailability(undefined, id, { enabled: false })
    }, writingSkillId)
    const withoutInstructions = await previewCapabilities()
    assert.equal(withoutInstructions.includes('preserve the author'), false)
    assert.equal(withoutInstructions.includes('proofread/SKILL.md'), false)
    const disabledInvocation = await page.evaluate(async () => {
      const project = (await globalThis.gale.projects.list()).find(item => item.name === 'Plugin capability fixture')
      return globalThis.gale.skills.invoke(project.id, 'proofread', undefined, 'Check this prose.')
    })
    assert.equal(disabledInvocation.errorCode, 'user_unavailable')
    const beforeManual = requests.length
    await composer.fill('/!proof')
    await page.getByRole('option').getByText('!proofread', { exact: true }).click()
    await expect(composer).toHaveValue('/!proofread ')
    const draft = '/!proofread Check this prose.'
    await composer.fill(draft)
    await page.evaluate(() => globalThis.gale.plugins.setCapabilityEnabled('writing-helper', 'skill', ['proofread'], true))
    await composer.press('Enter')
    await expect(page.getByText('The skill source has changed. Select the skill again.', { exact: true })).toBeVisible()
    await expect(composer).toHaveValue(draft)
    await page.evaluate(async () => {
      await globalThis.gale.plugins.setCapabilityEnabled('writing-helper', 'skill', ['proofread'], false)
      await globalThis.gale.plugins.setEnabled('writing-helper', false)
    })
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(page.getByText('Skill not found: proofread', { exact: true })).toBeVisible()
    await expect(composer).toHaveValue(draft)
    await composer.fill('/!proofread@')
    await composer.press('Enter')
    await expect(page.getByText(/Incomplete or invalid manual command/)).toBeVisible()
    await expect(composer).toHaveValue('/!proofread@')
    assert.equal(requests.length, beforeManual)
    await composer.fill('')
    await page.locator('.sidebar-settings').click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await page.locator('[data-settings-tab="skills"]').click()
    await page.getByRole('button', { name: /^Writing helper/ }).click()
    const skillViewer = page.locator('.settings-skill-viewer:visible')
    await skillViewer.getByRole('button', { name: /^proofread/ }).click()
    await expect(skillViewer.getByRole('checkbox')).toHaveCount(0)
    await page.getByRole('button', { name: 'Expand Skill “proofread”', exact: true }).click()
    await page.getByRole('button', { name: 'SKILL.md', exact: true }).click()
    await expect(skillViewer).toContainText('Read the supplied text and identify its intended audience.')
    await page.locator('.settings-skill-tree-select').filter({ hasText: /^proofread/ }).click()
    await page.getByRole('button', { name: 'Plugin settings', exact: true }).click()
    const skillCheckbox = skillChoices.getByRole('checkbox', { name: 'proofread', exact: true })
    const storedSkill = () => page.evaluate(async id => (await globalThis.gale.skills.get()).skills.find(skill => skill.id === id), writingSkillId)
    await expect(skillCheckbox).not.toBeChecked()
    await expect(skillCheckbox).toBeEnabled()
    const stable = await observeStableControls(page, skillChoices)
    await skillCheckbox.check()
    await expect.poll(async () => (await storedSkill()).configuredEnabled).toBe(true)
    await skillCheckbox.uncheck()
    await expect.poll(async () => (await storedSkill()).configuredEnabled).toBe(false)
    await skillCheckbox.check()
    await expect.poll(async () => (await storedSkill()).configuredEnabled).toBe(true)
    await stable()
    await page.getByRole('button', { name: 'Refresh', exact: true }).click()
    await expect(skillCheckbox).toBeChecked()
    const inactiveSkill = await storedSkill()
    assert.equal(inactiveSkill.enabled, false)
    await page.screenshot({ path: resolve('tmp/plugin-disabled-skill-choices.png') })
    await page.getByRole('button', { name: 'Back to app', exact: true }).click()
    await page.evaluate(async () => {
      await globalThis.gale.plugins.setCapabilityEnabled('writing-helper', 'prompt', ['writing-tone'], true)
      await globalThis.gale.plugins.setEnabled('writing-helper', true)
    })
    mode = 'instructions'
    await composer.fill('/proof')
    await page.getByRole('option').getByText('proofread', { exact: true }).click()
    await expect(composer).toHaveValue('/proofread ')
    await composer.fill('/proofread Check this prose using the selected static instructions.')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(page.getByText('PLUGIN_TOOL_FINISHED', { exact: true })).toHaveCount(3, { timeout: 35000 })
    assert.equal(await page.locator('iframe').count(), 0)
    assert.match(JSON.stringify(requests.at(-1).messages.filter(message => message.role === 'user')), /Read the supplied text and identify its intended audience/)
    const staticPlugin = (await page.evaluate(() => globalThis.gale.plugins.list())).find(plugin => plugin.id === 'writing-helper')
    assert.equal(staticPlugin.backendStatus, 'stopped')

    // Keep the recorded source even after the original message has been removed for editing.
    const submitted = requests.length
    const bubble = page.locator('.message-sequence.user .bubble').last()
    await bubble.hover()
    await bubble.getByRole('button', { name: 'Edit', exact: true }).click()
    await page.locator('[role=dialog], [role=alertdialog]').getByRole('button', { name: 'Edit', exact: true }).click()
    await expect(composer).toHaveValue('/proofread Check this prose using the selected static instructions.')
    await page.evaluate(() => globalThis.gale.plugins.setEnabled('writing-helper', false))
    await composer.fill('/proofread Check my edited text.')
    await composer.press('Enter')
    await expect(page.getByText('Skill not found: proofread', { exact: true })).toBeVisible()
    await expect(composer).toHaveValue('/proofread Check my edited text.')
    assert.equal(requests.length, submitted)
    await page.evaluate(() => globalThis.gale.plugins.setEnabled('writing-helper', true))
    await composer.press('Enter')
    await expect(page.getByText('PLUGIN_TOOL_FINISHED', { exact: true })).toHaveCount(3, { timeout: 35000 })
    const editedInput = JSON.stringify(requests.at(-1).messages.filter(message => message.role === 'user'))
    assert.match(editedInput, /Check my edited text/)
    assert.match(editedInput, /Read the supplied text and identify its intended audience/)
    assert.equal(requests.length, submitted + 1)
    await application.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, join(process.cwd(), 'out/examples/plugins/notepad.zip'))
    await page.evaluate(() => globalThis.gale.plugins.install())
    await page.getByRole('button', { name: 'Workspace menu', exact: true }).click()
    await expect(page.getByRole('menuitem', { name: 'Notepad', exact: true })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Plugin settings', exact: true })).toBeVisible()
    await mkdir(resolve('tmp'), { recursive: true })
    await page.getByRole('menu').screenshot({ path: resolve('tmp/plugin-menu-settings.png') })
    await page.getByRole('menuitem', { name: 'Notepad', exact: true }).click()
    const notepad = await pluginPage(application, 'example-notepad')
    await expect(notepad.locator('#draft')).toBeEnabled()
    await page.evaluate(() => globalThis.gale.plugins.uninstall('example-notepad', true))
    await expect(page.getByRole('button', { name: 'Workspace menu', exact: true })).toBeVisible()
    await page.evaluate(() => globalThis.gale.plugins.setEnabled('writing-helper', false))
    await expect.poll(storedSkill)
      .toMatchObject({ enabled: false })
    await page.evaluate(() => globalThis.gale.plugins.setCapabilityEnabled('example-text-tools', 'tool', ['echo'], false))
    const archivePath = join(archiveRoot, 'plugin-history.zip')
    await mkdir(join(home, 'plugins/_system/usage-meter'), { recursive: true })
    await writeFile(join(home, 'plugins/_system/usage-meter/stale.txt'), 'bundled file from an older backup')
    await mkdir(join(home, 'examples/plugins/notepad'), { recursive: true })
    await writeFile(join(home, 'examples/plugins/notepad/stale.txt'), 'example file from an older backup')
    await application.evaluate(({ app }, directory) => app.setPath('documents', directory), archiveRoot)
    await application.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }) }, archivePath)
    // Plugin/settings notifications can still be refreshing data. Only retry a
    // refused operation; other failures must fail this regression immediately.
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
    const backup = await whenDataIdle(() => page.evaluate(() => globalThis.gale.app.backupData()))
    assert.equal(backup.path, archivePath)
    await page.evaluate(() => globalThis.gale.plugins.uninstall('example-text-tools', true))
    assert.ok(JSON.stringify(await readHistoryImages(page, persisted.thread.id)).includes('iVBORw0KGgo'), 'Uninstalling a plugin must not remove its ordinary history images.')
    await closeElectronTestApplication(application)
    application = await launchApplication(home)
    const restarted = await application.firstWindow()
    await restarted.locator('[data-agent-composer-input]').waitFor()
    assert.ok(JSON.stringify(await readHistoryImages(restarted, persisted.thread.id)).includes('iVBORw0KGgo'), 'Images must survive process restart with their plugin uninstalled.')
    await expect.poll(async () => {
      try {
        await restarted.evaluate(id => globalThis.gale.agent.threads.delete(id), persisted.thread.id)
        return true
      } catch (error) {
        if (String(error).includes('conversation operation is in progress')) return false
        throw error
      }
    }, { timeout: 10000 }).toBe(true)
    assert.equal((await restarted.evaluate(() => globalThis.gale.agent.threads.list())).some(thread => thread.id === persisted.thread.id), false)
    await application.evaluate(({ app }, directory) => app.setPath('documents', directory), archiveRoot)
    await whenDataIdle(() => restarted.evaluate(path => globalThis.gale.app.restoreData(path), archivePath))
    assert.ok(JSON.stringify(await readHistoryImages(restarted, persisted.thread.id)).includes('iVBORw0KGgo'), 'Restore must recover ordinary image history.')
    assert.equal((await restarted.evaluate(() => globalThis.gale.plugins.invoke('example-text-tools', 'settings.get'))).values.prefix, 'Configured: ')
    assert.equal((await restarted.evaluate(() => globalThis.gale.plugins.list())).find(plugin => plugin.id === 'example-text-tools').backendStatus, 'stopped')
    assert.equal((await restarted.evaluate(() => globalThis.gale.plugins.list())).find(plugin => plugin.id === 'example-text-tools').capabilityChoices.tool.echo, false)
    const builtin = (await restarted.evaluate(() => globalThis.gale.plugins.list())).find(plugin => plugin.id === 'usage-meter')
    assert.equal(builtin, undefined, 'The retired Usage Meter must not return as a plugin.')
    assert.equal(await readFile(join(home, 'plugins/_system/usage-meter/stale.txt'), 'utf8'), 'bundled file from an older backup')
    assert.equal(await readFile(join(home, 'examples/plugins/notepad/stale.txt'), 'utf8'), 'example file from an older backup')
    mode = 'expert'
    await verifyPrivateExpertExecution(application, restarted, home)
    assert.deepEqual(errors, [])
    console.log('Plugin backup E2E passed: image history after uninstall/restart and recovery of deleted conversation, package and settings.')
    console.log('Plugin tools E2E passed: ordinary tool results/history, per-call cancellation, persistent backend state without conversation identity, static contributions, shared capability selection and current settings without a page; dark/light settings and large-font layout.')
  } catch (error) {
    const page = application && (await application.windows())[0]
    if (page) {
      await page.screenshot({ path: join(tmpdir(), 'anas-plugin-tools-failure.png') }).catch(() => {})
      await writeFile(join(tmpdir(), 'anas-plugin-tools-failure.txt'), await page.locator('body').innerText().catch(() => 'No document'))
    }
    if (errors.length) console.error('Local plugin test endpoint:', errors)
    throw error
  } finally {
    await closeElectronTestApplication(application)
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    await rm(archiveRoot, { recursive: true, force: true })
  }
}
module.exports = { verifyPluginTools }

function privateExpertCalls(input, index, system) {
  const names = input.tools.map(tool => tool.function.name)
  const tool = 'expert__private-writer__plugin__private-plugin__echo'
  const current = input.messages.slice(input.messages.findLastIndex(message => message.role === 'user'))
  const results = current.filter(message => message.role === 'tool')
  let name, args
  if (!results.length) {
    assert.ok(!names.includes(tool), 'Each new turn starts without private plugin tools.')
    assert.ok(!system.includes('PRIVATE_PLUGIN_INSTRUCTION'), 'Private prompts require loading the expert.')
    name = 'load_expert'; args = { ids: ['private-writer'] }
  } else {
    assert.ok(names.includes(tool), 'Loading the expert publishes its private plugin tool.')
    assert.ok(system.includes('PRIVATE_PLUGIN_INSTRUCTION'))
    assert.ok(JSON.stringify(results[0].content).includes('plugin_errors'), 'Private prompt errors must be returned by load_expert.')
    assert.ok(JSON.stringify(results[0].content).includes('Selected plugin prompts exceed 64 KiB.'))
    assert.ok(system.replace(/\\+/g, '/').includes('private-plugin-guide/SKILL.md'))
    if (results.length > 1) {
      assert.ok(JSON.stringify(results.at(-1).content).includes('PRIVATE_PLUGIN_RESULT'))
      return undefined
    }
    name = tool; args = {}
  }
  return [{ id: `private-${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }]
}

async function verifyPrivateExpertExecution(application, page, home) {
  const expert = await page.evaluate(async () => {
    const api = globalThis.gale, base = (await api.projects.list()).find(project => project.id === 'default-workspace')
    const capabilities = { ...base.capabilities, toolMode: 'selected', tools: [], planning: false, environment: false, profile: false, workspace: false, memory: false,
      applicationEnvironment: false, skills: { mode: 'off', project: false, entries: [] }, customTools: { mode: 'off', project: false, entries: [] },
      subagents: { mode: 'off', ids: [] }, mcp: { mode: 'off', defaultMode: 'selected', servers: [] }, backgroundTools: false,
      pluginGroupMode: 'off', pluginMode: 'off', plugins: [], pluginTools: [], pluginPrompts: [] }
    const root = (await api.experts.roots()).find(item => item.kind === 'user')
    const expert = await api.experts.save({ id: 'private-writer', name: 'Private writer', description: 'Private fixture', enabled: true, capabilities }, null, { id: root.id, path: root.path })
    const project = await api.projects.create({ ...base, name: 'Private plugin fixture', capabilities, expert: { mode: 'all', ids: [] } })
    if (project.status !== 'ok') throw new Error(JSON.stringify(project))
    await api.agent.workspace.set({ mode: 'new_thread', projectId: project.value.id, modelParameterPresetId: null })
    return expert
  })
  const directory = join(expert.directory, 'plugins/private-plugin'), markers = join(home, 'private-plugin-lifecycle.log')
  await mkdir(join(directory, 'skills/private-plugin-guide'), { recursive: true })
  await writeFile(join(directory, 'PLUGIN.json'), JSON.stringify({ version: 0, id: 'private-plugin', name: 'Private', plugin_version: '1.0.0', api_version: 2,
    home: { default_location: 'window', locations: ['window', 'sidebar'] },
    backend: 'backend.cjs', ui: 'index.html', tools: [{ id: 'echo', handler: 'echo', description: 'Private echo', input_schema: { type: 'object', properties: {}, additionalProperties: false }, effect: 'read' }],
    skills: [{ id: 'guide', path: 'skills/private-plugin-guide/SKILL.md' }],
    prompts: Array.from({ length: 5 }, (_, index) => ({ id: `instruction-${index}`, path: `prompt-${index}.md`, description: 'Instruction' })) }))
  await writeFile(join(directory, 'skills/private-plugin-guide/SKILL.md'), '---\nname: private-plugin-guide\ndescription: Private guide\n---\nRead this guide.')
  for (let index = 0; index < 5; index++) await writeFile(join(directory, `prompt-${index}.md`), 'PRIVATE_PLUGIN_INSTRUCTION\n' + 'x'.repeat(14 * 1024))
  await writeFile(join(directory, 'backend.cjs'), `const fs = require('node:fs'), path = require('node:path'); const markers = ${JSON.stringify(markers)};
const { WebSocketServer } = require(${JSON.stringify(require.resolve('ws'))});
let context, server;
module.exports = {
  async activate(value) {
    context = value; fs.appendFileSync(markers, 'start\\n');
    server = new WebSocketServer({ host: '127.0.0.1', port: 0,
      verifyClient: request => request.origin === 'anas-plugin://' + context.pluginId });
    await new Promise(resolve => server.once('listening', resolve));
  },
  async deactivate() { for (const client of server.clients) client.terminate(); await new Promise(resolve => server.close(resolve)); fs.appendFileSync(markers, 'stop\\n'); },
  call(method, params) {
    if (method === 'display') return { url: 'ws://127.0.0.1:' + server.address().port, pluginId: context.pluginId };
    const file = path.join(context.dataDirectory, 'value.txt');
    if (method === 'save') fs.writeFileSync(file, params);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  },
  tools: { async echo(params, ctx) { await ctx.host.openView({ instanceId: 'desktop', location: 'window' }); return 'PRIVATE_PLUGIN_RESULT'; } }
};`)
  await writeFile(join(directory, 'index.html'), '<html><body><label>Value<input id="value"></label><button id="save">Save</button><output id="status"></output><script src="/_anas/sdk.js"></script><script type="module" src="app.js"></script></body></html>')
  await writeFile(join(directory, 'app.js'), `let socket;
try {
  const info = await anas.getInfo(), display = await anas.backend.call('display');
  if (info.pluginId !== display.pluginId || location.hostname !== info.pluginId) throw new Error('Mismatched plugin runtime identity');
  socket = new WebSocket(display.url);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('Display origin rejected')); });
  document.querySelector('#value').value = await anas.backend.call('read');
  document.querySelector('#save').onclick = async () => {
    await anas.backend.call('save', document.querySelector('#value').value); document.querySelector('#status').textContent = 'Saved';
  };
  anas.registerLifecycle({ prepare() { return null }, activate() {}, resume() {}, dispose() { socket.close() } });
  await anas.ready();
} catch (error) { document.querySelector('#status').textContent = error.message; await anas.failed(); }`)
  await page.reload()
  await page.locator('[data-agent-composer-input]').waitFor()
  assert.equal((await page.evaluate(() => globalThis.gale.plugins.list())).some(plugin => plugin.id === 'private-plugin'), false)
  assert.equal((await page.evaluate(() => globalThis.gale.skills.get())).skills.some(skill => skill.name === 'private-plugin-guide'), false)
  await page.locator('.sidebar-settings').click()
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
  await page.locator('[data-settings-tab="expert"]').click()
  await page.getByRole('button', { name: 'Expand group “Private writer”', exact: true }).click()
  await page.getByRole('button', { name: /^Package plugins(?:\s*\d+)?$/ }).click()
  await expect(page.getByRole('button', { name: 'Open plugin page', exact: true })).toBeVisible()
  const privateSkill = page.getByRole('checkbox', { name: 'private-plugin-guide', exact: true })
  const privateSkillEnabled = () => page.evaluate(async id => {
    const plugins = await globalThis.gale.experts.pluginRequest(id, 'list', [])
    return plugins.find(plugin => plugin.id === 'private-plugin').capabilityChoices.skill.guide
  }, expert.id)
  await expect(privateSkill).toBeChecked()
  await privateSkill.uncheck()
  await expect.poll(privateSkillEnabled).toBe(false)
  await privateSkill.check()
  await expect.poll(privateSkillEnabled).toBe(true)
  await assert.rejects(readFile(markers, 'utf8'), { code: 'ENOENT' })
  await page.getByRole('button', { name: 'Open plugin page', exact: true }).click()
  let settingsView
  await expect.poll(async () => {
    settingsView = await page.evaluate(() => globalThis.gale.panels.list().then(items => items.find(item => item.content.kind === 'plugin' && item.content.pluginId.startsWith('expert-'))))
    return Boolean(settingsView)
  }).toBe(true)
  let frame = await pluginPage(application, settingsView.content.pluginId, 'main', 'window')
  await frame.getByRole('textbox', { name: 'Value' }).fill('Expert-specific setting')
  await frame.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(frame.locator('#status')).toHaveText('Saved')
  await frame.evaluate(() => globalThis.anas.data.set('home_open_location', 'sidebar'))
  await page.evaluate(id => globalThis.gale.panels.close(id), settingsView.viewId)
  await page.getByRole('button', { name: 'Open plugin page', exact: true }).click()
  frame = await pluginPage(application, settingsView.content.pluginId, 'main', 'sidebar')
  await expect(frame.getByRole('textbox', { name: 'Value' })).toHaveValue('Expert-specific setting')
  await page.screenshot({ path: resolve('tmp/expert-plugin-page-entry.png') })
  await page.locator('.sidebar-settings').click()
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
  await page.evaluate(id => globalThis.gale.experts.pluginRequest(id, 'setEnabled', ['private-plugin', false]), expert.id)
  await expect.poll(() => page.evaluate(() => globalThis.gale.panels.list().then(items => items.filter(item => item.content.kind === 'plugin' && item.content.pluginId.startsWith('expert-')).length))).toBe(0)
  await page.evaluate(id => globalThis.gale.experts.pluginRequest(id, 'setEnabled', ['private-plugin', true]), expert.id)
  assert.equal(await readFile(join(home, 'db/plugins/.experts', expert.key, 'private-plugin/value.txt'), 'utf8'), 'Expert-specific setting')
  await writeFile(markers, '')
  await page.getByRole('button', { name: 'Back to app', exact: true }).click()
  for (let count = 1; count <= 2; count++) {
    await page.locator('[data-agent-composer-input]').fill(`Use the private expert, round ${count}.`)
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(page.getByText('PLUGIN_TOOL_FINISHED', { exact: true })).toHaveCount(count)
    await expect.poll(async () => (await readFile(markers, 'utf8')).trim().split('\n')).toEqual(Array.from({ length: count }, () => ['start', 'stop']).flat())
  }
  console.log('Expert plugin E2E passed: settings entry honors the saved home location, persistence, private WebSocket origins, Agent pages, turn cleanup and next-turn isolation.')
}
