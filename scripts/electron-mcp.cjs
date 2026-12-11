const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { mkdtemp, mkdir, readFile, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { expect } = require('playwright/test')
const { closeElectronTestApplication } = require('./electron-test-close.cjs')
const { observeStableControls, expectWarningColor } = require('./electron-plugin-helpers.cjs')

async function verifyMcp(launchApplication) {
  const home = await mkdtemp(join(tmpdir(), 'anas-mcp-'))
  const requests = [], errors = [], mcpMethods = []
  let application, page, mode = 'success', starts = 0, lists = 0, calls = 0, releaseList
  let listGate
  const tools = ['lookup', 'read'].map(name => ({ name, description: `Fixture ${name}.`, inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }))
  const server = createServer((request, response) => {
    void (async () => {
      if (request.method !== 'POST') { response.writeHead(405); response.end(); return }
      let body = ''
      for await (const chunk of request) body += chunk
      const input = JSON.parse(body)
      if (request.url === '/mcp') {
        assert.equal(request.headers.authorization, 'Basic local-fixture==')
        assert.equal(request.headers['x-api-key'], 'key=value==')
        mcpMethods.push(input.method)
        if (input.id === undefined) { response.writeHead(202); response.end(); return }
        let result
        if (input.method === 'initialize') {
          starts++
          if (mode === 'failure') { response.writeHead(503); response.end('Fixture startup failure'); return }
          result = { protocolVersion: input.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'MCP fixture', version: '1' } }
        } else if (input.method === 'tools/list') {
          lists++
          if (listGate) await listGate
          result = { tools: mode === 'missing' ? [] : tools }
        } else if (input.method === 'tools/call') {
          calls++
          result = { content: [{ type: 'text', text: 'MCP_FIXTURE_RESULT' }] }
        } else result = {}
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ jsonrpc: '2.0', id: input.id, result }))
        return
      }
      requests.push({ mode, input })
      const finished = input.messages.at(-1).role === 'tool'
      const toolCalls = finished ? undefined : [{ id: `mcp-${requests.length}`, type: 'function', function: { name: 'mcp__fixture__lookup', arguments: '{}' } }]
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ id: `model-${requests.length}`, object: 'chat.completion', created: 1, model: input.model,
        choices: [{ index: 0, finish_reason: toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: toolCalls ? null : `MCP_DONE_${mode}`, ...(toolCalls ? { tool_calls: toolCalls } : {}) } }],
        usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 } }))
    })().catch(error => { errors.push(String(error)); response.writeHead(500); response.end() })
  })
  const status = () => page.evaluate(() => globalThis.gale.mcp.status())
  const configurePage = async () => {
    page = await application.firstWindow()
    page.setDefaultTimeout(30_000)
    page.on('pageerror', error => errors.push(String(error)))
    await page.locator('[data-agent-composer-input]').waitFor()
  }
  const openSettings = async () => {
    await page.locator('.sidebar-settings').click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await page.locator('[data-settings-tab="mcp"]').click()
  }
  try {
    await new Promise(done => server.listen(0, '127.0.0.1', done))
    application = await launchApplication(home)
    await configurePage()
    await page.evaluate(async ({ port, home }) => {
      const api = globalThis.gale
      await api.config.updateSettings({ language: 'en', theme: 'dark' })
      await api.config.saveMcpServer({ id: 'fixture', name: 'MCP Fixture', enabled: false, type: 'http', url: `http://127.0.0.1:${port}/mcp`, args: [], env: {} }, null)
      const saved = await api.config.saveModelProvider({ name: 'MCP test', protocol: 'openai_chat_completions', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: '', parameters: {} })
      const providerId = saved.providers.find(provider => provider.name === 'MCP test').id
      const config = await api.config.saveProviderModel({ providerId, displayName: 'MCP test', model: 'mcp-test', parameters: {}, parameterPresetMode: 'none', parameterPresets: [],
        capabilities: { vision: false, toolUse: true }, stream: false, maxContextTokens: 128000, maxOutputTokens: 1000, contextCompressionThreshold: 0.8, contextCompressionEnabled: false })
      await api.config.selectDefaultModel(config.providers.find(provider => provider.id === providerId).models[0].id)
      const base = (await api.projects.list()).find(project => project.id === 'default-workspace')
      const project = await api.projects.create({ ...base, name: 'MCP fixture', sourceFolders: [home], capabilities: { ...base.capabilities,
        toolMode: 'selected', tools: [], planning: false, environment: false, profile: false, workspace: false, memory: false, backgroundTools: false,
        skills: { mode: 'off', project: false, entries: [] }, subagents: { mode: 'off', ids: [] }, pluginGroupMode: 'off',
        mcp: { mode: 'all', defaultMode: 'all', servers: [] } } })
      if (project.status !== 'ok') throw new Error(JSON.stringify(project))
      await api.agent.workspace.set({ mode: 'new_thread', projectId: project.value.id, modelParameterPresetId: null })
    }, { port: server.address().port, home })
    await page.reload()
    await page.locator('[data-agent-composer-input]').waitFor()
    await openSettings()
    await expect(page.getByRole('spinbutton')).toHaveCount(0)
    const headersInput = page.getByRole('textbox', { name: 'Headers', exact: true })
    await expect(headersInput).toHaveValue('')
    await expect(headersInput).toHaveAttribute('placeholder', 'Authorization=Bearer xxx')
    assert.equal(await headersInput.evaluate(element => element.tagName), 'TEXTAREA')
    await page.getByRole('button', { name: 'Add common header', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Authorization', exact: true }).click()
    await expect(headersInput).toHaveValue('Authorization=Bearer ')
    await headersInput.fill('Authorization=Basic local-fixture==\nX-Api-Key=key=value==')
    await headersInput.press('Tab')
    await expect.poll(async () => (await page.evaluate(() => globalThis.gale.config.get())).mcpServers[0].httpHeaders)
      .toEqual({ authorization: 'Basic local-fixture==', 'x-api-key': 'key=value==' })
    const currentPlatform = await page.evaluate(() => globalThis.gale.app.getResourcePlatform())
    const localUrl = `http://127.0.0.1:${server.address().port}/mcp`
    await page.getByRole('button', { name: 'Platform values: URL', exact: true }).click()
    const platformDialog = page.getByRole('dialog', { name: 'Platform values: URL', exact: true })
    const platformUrls = { default: localUrl }
    for (const [key, label] of [['darwin-arm64', 'macOS · Apple Silicon'], ['darwin-x64', 'macOS · Intel'], ['win32-x64', 'Windows · x64'], ['win32-arm64', 'Windows · ARM64']]) {
      await platformDialog.getByRole('button', { name: 'Add platform', exact: true }).click()
      await page.getByRole('menuitem', { name: label, exact: true }).click()
      platformUrls[key] = key === `${currentPlatform.platform}-${currentPlatform.arch}` ? localUrl : `https://${key}.example.invalid/mcp`
      await platformDialog.getByRole('textbox', { name: label, exact: true }).fill(platformUrls[key])
    }
    await page.screenshot({ path: resolve(__dirname, '../tmp/mcp-platform-editor.png') })
    await platformDialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(platformDialog).toHaveCount(0)
    await expect.poll(async () => (await page.evaluate(() => globalThis.gale.config.get())).mcpServers[0].url)
      .toEqual({ $platform: platformUrls })
    await expect(page.getByRole('textbox', { name: 'URL', exact: true })).toHaveValue(localUrl)
    await expect(page.getByRole('textbox', { name: 'URL', exact: true })).toBeDisabled()
    const platformButton = page.getByRole('button', { name: 'Platform values: URL', exact: true })
    await expect(platformButton.locator('..').locator('..').locator('.ui-field-hint')).toContainText(`${currentPlatform.platform}-${currentPlatform.arch}`)
    await page.getByRole('button', { name: 'Platform values: URL', exact: true }).click()
    await platformDialog.getByRole('textbox', { name: 'macOS · Intel', exact: true }).fill('https://cancelled.example.invalid/mcp')
    await platformDialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    assert.deepEqual((await page.evaluate(() => globalThis.gale.config.get())).mcpServers[0].url, { $platform: platformUrls })
    await page.getByRole('button', { name: 'Platform values: Headers', exact: true }).click()
    const headersDialog = page.getByRole('dialog', { name: 'Platform values: Headers', exact: true })
    await headersDialog.getByRole('button', { name: 'Add platform', exact: true }).click()
    await page.getByRole('menuitem', { name: 'macOS · All architectures', exact: true }).click()
    const macHeaders = headersDialog.getByRole('textbox', { name: 'macOS · All architectures', exact: true })
    await macHeaders.locator('..').getByRole('button', { name: 'Add common header', exact: true }).click()
    await page.getByRole('menuitem', { name: 'X-Tenant-ID', exact: true }).click()
    await expect(macHeaders).toHaveValue(/X-Tenant-ID=$/)
    await macHeaders.fill('Authorization=Basic local-fixture==\nX-Api-Key=key=value==\nX-Tenant-ID=mac-tenant')
    await headersDialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(async () => (await page.evaluate(() => globalThis.gale.config.get())).mcpServers[0].httpHeaders)
      .toEqual({ $platform: { default: { authorization: 'Basic local-fixture==', 'x-api-key': 'key=value==' },
        darwin: { authorization: 'Basic local-fixture==', 'x-api-key': 'key=value==', 'x-tenant-id': 'mac-tenant' } } })
    await expect(headersInput).toBeDisabled()
    for (const name of ['URL', 'Headers']) {
      const bounds = await page.getByRole('button', { name: `Platform values: ${name}`, exact: true }).evaluate(button => {
        const input = button.parentElement.querySelector('input, textarea'), field = input.getBoundingClientRect(), icon = button.getBoundingClientRect()
        return { inside: icon.left >= field.left && icon.right <= field.right && icon.top >= field.top && icon.bottom <= field.bottom,
          atEnd: icon.left > field.left + field.width / 2, padding: Number.parseFloat(globalThis.getComputedStyle(input).paddingInlineEnd), width: icon.width }
      })
      assert.equal(bounds.inside, true, `${name}: edit button must be inside the input`)
      assert.equal(bounds.atEnd, true, `${name}: edit button must be at the trailing edge`)
      assert.ok(bounds.padding >= bounds.width, `${name}: text must leave room for the edit button`)
    }
    await page.screenshot({ path: resolve(__dirname, '../tmp/mcp-platform-display.png') })
    await expect(page.locator('.settings-page-header .ui-field-hint')).toHaveCount(0)
    assert.deepEqual(await page.locator('.ui-list-pane-header:visible button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))),
      ['Refresh', 'New MCP server', 'Move up', 'Move down', 'Delete MCP server'])
    const refreshConfig = page.locator('.ui-list-pane-header:visible').getByRole('button', { name: 'Refresh', exact: true })
    await refreshConfig.click()
    await expect(refreshConfig).toBeEnabled()
    await expect(page.getByText('No tool catalog yet. Start the server to discover tools.')).toBeVisible()
    assert.equal(starts, 0, 'Saving a server, opening settings, and refreshing configuration must not connect it.')
    await expect(page.getByRole('checkbox', { name: 'Enabled', exact: true })).not.toBeChecked()
    await expect(page.getByRole('checkbox', { name: 'Enabled', exact: true })).toBeDisabled()
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    await expect(page.getByRole('checkbox', { name: 'lookup', exact: true })).toBeChecked()
    await expect(page.locator('.ui-capability-list .ui-resource-unavailable')).toHaveCount(0)
    await expect(page.getByRole('checkbox', { name: 'Enabled', exact: true })).toBeEnabled()
    await expect(page.getByText('settings.tools', { exact: true })).toHaveCount(0)
    assert.equal(starts, 1)
    assert.equal(lists, 1)
    await expect(page.locator('.ui-list-item').getByText(/^running$/i)).toBeVisible()
    const previewTools = () => page.evaluate(async () => {
      const api = globalThis.gale
      const project = (await api.projects.list()).find(project => project.name === 'MCP fixture')
      return (await api.agent.context.previewModelRequest({ projectId: project.id, project, settings: (await api.config.get()).settings })).content
    })
    assert.equal((await previewTools()).includes('mcp__fixture__lookup'), false, 'Manual startup must not enable model tools.')
    const stable = await observeStableControls(page, page.locator('.ui-editor .ui-capability-list'))
    await expect(page.getByRole('button', { name: 'read', exact: true })).toHaveCount(0)
    await page.locator('.ui-capability-list code').filter({ hasText: /^read$/ }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect.poll(async () => (await status()).servers[0].disabledTools).toEqual(['mcp__fixture__read'])
    await stable()
    await page.getByRole('checkbox', { name: 'read', exact: true }).check()
    await expect.poll(async () => (await status()).servers[0].disabledTools).toEqual([])
    assert.deepEqual(JSON.parse(await readFile(join(home, 'config/mcps.json'), 'utf8')).mcp_servers[0].disabled_tools, [])
    await page.getByRole('checkbox', { name: 'read', exact: true }).uncheck()
    await expect.poll(async () => (await status()).servers[0].disabledTools).toEqual(['mcp__fixture__read'])
    assert.equal((await status()).servers[0].state, 'ready', 'Saving a tool choice must not stop a manually started disabled server.')
    await mkdir(resolve(__dirname, '../tmp'), { recursive: true })
    await page.screenshot({ path: resolve(__dirname, '../tmp/mcp-disabled-running.png') })
    await page.getByRole('checkbox', { name: 'Enabled', exact: true }).check()
    await expect.poll(async () => (await previewTools()).includes('mcp__fixture__lookup')).toBe(true)
    assert.equal((await status()).servers[0].state, 'ready')
    assert.equal(starts, 1, 'Enabling a manually started server must reuse its connection.')
    await platformButton.click()
    const foreignLabel = currentPlatform.platform === 'darwin' ? 'Windows · x64' : 'macOS · Intel'
    await platformDialog.getByRole('textbox', { name: foreignLabel, exact: true }).fill('https://changed-foreign.example.invalid/mcp')
    await platformDialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(platformDialog).toHaveCount(0)
    platformUrls[currentPlatform.platform === 'darwin' ? 'win32-x64' : 'darwin-x64'] = 'https://changed-foreign.example.invalid/mcp'
    await expect.poll(async () => (await page.evaluate(() => globalThis.gale.config.get())).mcpServers[0].url)
      .toEqual({ $platform: platformUrls })
    await expect.poll(async () => (await previewTools()).includes('mcp__fixture__lookup')).toBe(true)
    assert.equal((await status()).servers[0].state, 'ready', 'A foreign-platform edit must preserve the local connection and catalog.')
    assert.equal(starts, 1)
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
    await expect.poll(async () => (await status()).servers[0].state).toBe('stopped')
    await expect(page.getByRole('checkbox', { name: 'lookup', exact: true })).toBeChecked()
    const saved = JSON.parse(await readFile(join(home, 'config/mcps.json'), 'utf8'))
    assert.equal(saved.version, 0)
    assert.equal(saved.mcp_servers[0].tool_catalog.tools.length, 2)
    assert.deepEqual(saved.mcp_servers[0].disabled_tools, ['read'])
    assert.deepEqual(saved.mcp_servers[0].http_headers, { $platform: {
      default: { authorization: 'Basic local-fixture==', 'x-api-key': 'key=value==' },
      darwin: { authorization: 'Basic local-fixture==', 'x-api-key': 'key=value==', 'x-tenant-id': 'mac-tenant' }
    } })
    await expect(page.getByRole('button', { name: 'lookup', exact: true })).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.screenshot({ path: resolve(__dirname, '../tmp/mcp-settings.png') })
    await page.locator('[data-settings-tab="tools"]').click()
    await page.getByRole('button', { name: /^MCP\s*2$/ }).click()
    await expectWarningColor(page.locator('.settings-tool-catalog-name').filter({ hasText: 'mcp__fixture__read' }))
    await page.getByRole('button', { name: /^mcp__fixture__lookup:/ }).click()
    const details = page.getByRole('dialog', { name: 'mcp__fixture__lookup', exact: true })
    await expect(details).toBeVisible()
    assert.deepEqual(JSON.parse(await details.locator('pre').innerText()), {
      name: 'mcp__fixture__lookup', description: tools[0].description, parameters: tools[0].inputSchema
    })
    await page.screenshot({ path: resolve(__dirname, '../tmp/mcp-tool-preview.png') })
    await details.getByRole('button', { name: 'Copy', exact: true }).click()
    await expect.poll(() => application.evaluate(async ({ clipboard }) => (await clipboard.readText()).replace(/\r\n/g, '\n'))).toBe(JSON.stringify({
      name: 'mcp__fixture__lookup', description: tools[0].description, parameters: tools[0].inputSchema
    }, null, 2))
    await details.getByRole('button', { name: 'Close', exact: true }).click()
    assert.equal((await status()).servers[0].state, 'stopped', 'Inspecting tools must not start the server.')
    assert.equal(starts, 1)
    await closeElectronTestApplication(application)
    application = await launchApplication(home)
    await configurePage()
    await expect.poll(async () => (await status())?.tools.length).toBe(2)
    assert.equal(starts, 1, 'Restarting the app must hydrate the catalog without connecting.')
    assert.deepEqual((await status()).servers[0].disabledTools, ['mcp__fixture__read'])
    // Catalog hydration can finish before the saved draft project is restored.
    await expect(page.locator('.project-thread-heading[data-selected="true"]')).toContainText('MCP fixture')
    listGate = new Promise(done => { releaseList = done })
    await page.locator('[data-agent-composer-input]').fill('Call the MCP lookup tool.')
    await expect(page.locator('[data-agent-composer-input]')).toHaveValue('Call the MCP lookup tool.')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(page.getByText('· Starting MCP MCP Fixture…', { exact: true }).first()).toBeVisible()
    releaseList(); listGate = undefined
    await expect(page.getByText('MCP_DONE_success', { exact: true })).toBeVisible()
    assert.equal(starts, 2)
    assert.equal(lists, 2)
    assert.equal(calls, 1)
    assert.deepEqual(requests[0].input.tools.map(tool => tool.function.name), ['mcp__fixture__lookup'])
    assert.ok(JSON.stringify(requests.at(-1).input.messages).includes('MCP_FIXTURE_RESULT'))
    for (const nextMode of ['failure', 'missing']) {
      await page.evaluate(() => globalThis.gale.mcp.setRunning('fixture', false))
      mode = nextMode
      await page.locator('[data-agent-composer-input]').fill(`Call the lookup tool again: ${mode}.`)
      await page.getByRole('button', { name: 'Send', exact: true }).click()
      await expect(page.getByText(`MCP_DONE_${mode}`, { exact: true })).toBeVisible()
      const returned = requests.at(-1).input
      assert.ok(JSON.stringify(returned.messages.at(-1)).includes(mode === 'failure' ? 'MCP 启动失败' : '此工具已不存在'))
      assert.equal((await status()).tools.length, mode === 'failure' ? 2 : 0)
      if (mode === 'missing') assert.equal((returned.tools ?? []).length, 0, 'The next model request must omit vanished tools in the same turn.')
    }
    assert.equal(calls, 1, 'Failed startup and vanished tools must never be dispatched.')
    await openSettings()
    await page.getByRole('checkbox', { name: 'Enabled', exact: true }).uncheck()
    await expect(page.getByRole('checkbox', { name: 'Enabled', exact: true })).toBeDisabled()
    await expect.poll(async () => (await page.evaluate(() => globalThis.gale.config.get())).mcpServers[0].enabled).toBe(false)
    await page.screenshot({ path: resolve(__dirname, '../tmp/mcp-empty-disabled.png') })
    const missingTool = page.getByRole('checkbox', { name: 'read', exact: true })
    const missingHint = 'Not in the current tool list. Click to remove this disabled-tool setting.'
    await expect(missingTool).not.toBeChecked()
    await expectWarningColor(page.locator('.ui-capability-list code').filter({ hasText: /^read$/ }))
    await expect(page.getByText(missingHint, { exact: true })).not.toBeVisible()
    await missingTool.hover()
    await expect(page.getByRole('tooltip')).toContainText(missingHint)
    await page.screenshot({ path: resolve(__dirname, '../tmp/mcp-missing-disabled-tooltip.png') })
    const startsBeforeRemoval = starts, listsBeforeRemoval = lists
    await missingTool.click()
    await expect(missingTool).toHaveCount(0)
    await expect.poll(async () => (await status()).servers[0].disabledTools).toEqual([])
    assert.deepEqual(JSON.parse(await readFile(join(home, 'config/mcps.json'), 'utf8')).mcp_servers[0].disabled_tools, [])
    assert.equal(starts, startsBeforeRemoval, 'Removing a missing disabled tool must not start the server.')
    assert.equal(lists, listsBeforeRemoval, 'Removing a missing disabled tool must not discover tools.')
    await page.getByRole('button', { name: 'New MCP server', exact: true }).click()
    await expect(page.getByRole('textbox', { name: 'Headers', exact: true })).toHaveCount(0)
    const argumentsInput = page.getByRole('textbox', { name: 'Arguments', exact: true })
    assert.equal(await argumentsInput.evaluate(element => element.tagName), 'INPUT')
    await argumentsInput.fill('-y server "C:\\My Files\\" ""')
    await argumentsInput.press('Tab')
    await expect.poll(async () => (await page.evaluate(() => globalThis.gale.config.get())).mcpServers.at(-1).args)
      .toEqual(['-y', 'server', 'C:\\My Files\\', ''])
    await expect(page.getByRole('spinbutton')).toHaveCount(0)
    await page.screenshot({ path: resolve(__dirname, '../tmp/mcp-single-line-arguments.png') })
    assert.deepEqual(errors, [])
    assert.equal(mcpMethods.includes('ping'), false, 'MCP settings, calls and failures must not send health probes.')
    console.log('MCP Electron E2E passed: manual controls without health checks, stable tool switches, persistence, restart without connection, lazy startup progress, startup failure, and empty catalog refresh within the same turn.')
  } finally {
    releaseList?.()
    await closeElectronTestApplication(application)
    server.closeAllConnections()
    await new Promise(done => server.close(done))
    await rm(home, { recursive: true, force: true })
  }
}

module.exports = { verifyMcp }
