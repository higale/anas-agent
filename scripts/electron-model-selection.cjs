const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { mkdir, mkdtemp, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { basename, dirname, join } = require('node:path')
const { expect } = require('playwright/test')
const { closeElectronTestApplication } = require('./electron-test-close.cjs')
const settingsDefaults = require('../data/config/settings.json')
const capabilityDefaults = require('../data/config/capabilities.json')

async function verifyModelSelection(launchApplication) {
  const root = await mkdtemp(join(tmpdir(), 'anas-model-selection-e2e-'))
  if (dirname(root) !== tmpdir() || !basename(root).startsWith('anas-model-selection-e2e-')) {
    throw new Error('Unexpected model-selection test directory.')
  }
  const profile = join(root, 'profile')
  const workspace = join(root, 'workspace')
  const requests = []
  const errors = []
  let application
  const server = createServer((request, response) => {
    void (async () => {
      let body = ''
      for await (const chunk of request) body += chunk
      const input = JSON.parse(body)
      assert.equal(request.url, '/v1/chat/completions')
      assert.equal(input.stream, false)
      assert.ok(input.tools.some(tool => tool.function.name === 'write_todos'))
      requests.push({ input, response })
    })().catch(error => {
      errors.push(String(error))
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: String(error) } }))
    })
  })
  const finishRequest = (index, toolCall) => {
    const { input, response } = requests[index]
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ id: `model-selection-${index}`, object: 'chat.completion', created: 1,
      model: input.model, choices: [{ index: 0, finish_reason: 'tool_calls', message: {
        role: 'assistant', content: null, tool_calls: [toolCall ?? { id: `planning-${index}`, type: 'function',
          function: { name: 'write_todos', arguments: JSON.stringify({ todos: [
            { content: 'Verify live model selection', status: index === 0 ? 'in_progress' : 'completed' }
          ] }) } }]
      } }], usage: { prompt_tokens: index === 0 ? 19000 : 1500, completion_tokens: 30,
        total_tokens: index === 0 ? 19030 : 1530 } }))
  }

  try {
    await mkdir(join(profile, 'config'), { recursive: true })
    await mkdir(workspace)
    const settings = structuredClone(settingsDefaults)
    settings.language = 'en'
    settings.default_model_id = 'removed-before-launch'
    settings.environment_context.custom_information = 'Controlled local model selection test.'
    await writeFile(join(profile, 'config', 'settings.json'), `${JSON.stringify(settings)}\n`)
    const capabilities = { ...structuredClone(capabilityDefaults), application_environment: false,
      background_tools: false, subagents: { mode: 'off', ids: [] }, planning: true, tool_mode: 'selected', tools: ['update_config'],
      profile: true, environment: false, workspace: false, memory: false,
      skills: { mode: 'off', project: false, entries: [] },
      mcp: { default_mode: 'selected', servers: [] } }
    const timestamp = new Date().toISOString()
    await mkdir(join(profile, 'db/projects/default-workspace'), { recursive: true })
    await writeFile(join(profile, 'db/projects/default-workspace/project.json'), `${JSON.stringify({ version: 0, project: {
      id: 'default-workspace', name: 'Model selection test',
      sourceFolders: [workspace], capabilities, advanced_settings: true,
      coding_mode: false, prompt: '', createdAt: timestamp, updatedAt: timestamp
    } })}\n`)
    await writeFile(join(profile, 'db/projects/state.json'), JSON.stringify({ version: 0, storage_layout: 'project-directories', projects: [] }))
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    application = await launchApplication(profile)
    const page = await application.firstWindow()
    page.setDefaultTimeout(15_000)
    const pageErrors = []
    page.on('pageerror', error => pageErrors.push(String(error)))
    await expect(page.locator('[data-agent-composer-input]')).toBeVisible()
    const initialConfig = await page.evaluate(() => globalThis.gale.config.get())
    assert.equal(initialConfig.defaultModelId, undefined)
    assert.equal(initialConfig.defaultModel, undefined)
    const selection = await page.evaluate(async (port) => {
      const api = globalThis.gale.config
      const saved = await api.saveModelProvider({ name: 'Controlled model server', protocol: 'openai_chat_completions',
        baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: '', parameters: {}, modelListUrl: '' })
      const providerId = saved.providers.find(provider => provider.name === 'Controlled model server').id
      let config
      for (const [index, name] of ['A', 'B'].entries()) {
        config = await api.saveProviderModel({ providerId, displayName: `Model ${name}`, model: `model-${name.toLowerCase()}`,
          parameters: { temperature: 0.2 }, parameterPresetMode: 'custom',
          parameterPresets: [{ id: 'balanced', name: 'Balanced', parameters: { temperature: 0.4 } },
            { id: 'deep', name: 'Deep', parameters: { temperature: 0.7 } }],
          capabilities: { vision: true, toolUse: true }, stream: false,
          imageLimits: index === 0 ? { minShortSide: 10, maxLongSide: 4096, maxPixels: 12_000_000,
            maxAspectRatio: 4, maxBytes: 1_500_000, byteBasis: 'base64', maxCount: 3 } : {},
          maxContextTokens: index === 0 ? 50000 : 100000, maxOutputTokens: index === 0 ? 10000 : 5000,
          contextCompressionThreshold: index === 0 ? 0.8 : 0.6, contextCompressionEnabled: true })
      }
      const models = config.providers.find(provider => provider.id === providerId).models
      return { providerId, firstId: models[0].id, secondId: models[1].id }
    }, server.address().port)
    const modelPicker = page.getByRole('button', { name: 'Select model', exact: true })
    const presetPicker = page.getByRole('button', { name: 'Reasoning options', exact: true })
    await modelPicker.click()
    const limitedModel = page.getByRole('menuitemradio', { name: 'Model A', exact: true })
    const unrestrictedModel = page.getByRole('menuitemradio', { name: 'Model B', exact: true })
    const limitedEye = limitedModel.getByLabel('Vision: On · Image limits configured', { exact: true })
    await expect(limitedEye).toBeVisible()
    await expect(unrestrictedModel.getByLabel('Vision: On', { exact: true })).toBeVisible()
    await expect(unrestrictedModel.locator('.lucide-eye circle')).toHaveCSS('fill', 'none')
    await limitedEye.hover()
    await expect(page.getByRole('tooltip')).toContainText('Minimum short side (px): 10')
    await expect(page.getByRole('tooltip')).toContainText('Maximum image size (bytes): 1,500,000 (Base64 encoded)')
    await expect(page.getByRole('tooltip')).toContainText('Images per request: 3')
    await expect(page.getByRole('tooltip')).not.toContainText('Protocol:')
    const pupil = await limitedEye.locator('circle').evaluate(element => ({
      fill: globalThis.getComputedStyle(element).fill, stroke: globalThis.getComputedStyle(element).stroke,
      outline: globalThis.getComputedStyle(element.parentElement).color
    }))
    assert.notEqual(pupil.fill, 'none')
    assert.equal(pupil.fill, pupil.stroke)
    assert.notEqual(pupil.fill, pupil.outline)
    await mkdir(join(__dirname, '../tmp'), { recursive: true })
    await page.screenshot({ path: join(__dirname, '../tmp/model-image-limits-eye.png') })
    await limitedModel.getByLabel('Tool use: On', { exact: true }).hover()
    await expect(page.getByRole('tooltip')).toHaveText('Tool use: On')
    await limitedModel.locator('.model-item-name').hover()
    await expect(page.getByRole('tooltip')).toContainText('Maximum long side (px): 4,096')
    await unrestrictedModel.locator('.model-item-name').hover()
    await expect(page.getByRole('tooltip')).toContainText('Image input limits: not configured')
    await page.getByRole('menuitemradio', { name: /^Model A(?: |$)/ }).click()
    await expect(modelPicker).toHaveText('Model A')
    await modelPicker.hover()
    await expect(page.getByRole('tooltip')).toContainText('80% (32,000)')
    await expect(page.getByRole('tooltip')).toContainText('Maximum image size (bytes): 1,500,000 (Base64 encoded)')
    const stats = page.locator('.composer-stats')
    const composerGap = () => page.locator('.composer').evaluate(form => globalThis.innerHeight - form.getBoundingClientRect().bottom)
    await page.locator('[data-agent-composer-input]').fill('Verify the model selected for the next request.')
    await expect(stats).toBeHidden()
    const idleGap = await composerGap()
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect.poll(() => requests.length, { timeout: 20_000 }).toBe(1)
    assert.equal(requests[0].input.model, 'model-a')
    await expect(stats).toBeVisible()
    await expect(stats).toHaveText('Calculating stats')
    await expect(stats.getByRole('button')).toHaveCount(0)
    await expect.poll(composerGap).toBe(idleGap)
    assert.equal(requests[0].input.max_tokens ?? requests[0].input.max_completion_tokens, 10000)
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeEnabled()
    await expect(modelPicker).toBeEnabled()
    await expect(presetPicker).toBeEnabled()
    const preparedStatus = await page.evaluate(async () => {
      const [thread] = await globalThis.gale.agent.threads.list()
      return (await globalThis.gale.agent.threads.get(thread.id)).contextStatus
    })
    assert.ok(preparedStatus.breakdown.toolDefinitionTokens > 0,
      'The local estimate must include the planning tool sent in the actual request.')
    assert.ok(preparedStatus.estimatedInputTokens > preparedStatus.breakdown.messageTokens,
      'Switching models must retain a full local estimate, including request tools and instructions.')
    const meter = page.locator('.context-meter')
    await expect(meter).toHaveText('')
    const meterBox = await meter.boundingBox()
    const modelBox = await modelPicker.boundingBox()
    assert.ok(meterBox && modelBox && meterBox.x + meterBox.width <= modelBox.x
      && Math.abs(meterBox.y + meterBox.height / 2 - modelBox.y - modelBox.height / 2) < 2,
      'The context ring must sit to the left of the model picker on the same row.')
    const row = (label) => page.locator('.context-meter-row').filter({ has: page.getByText(label, { exact: true }) })
    await meter.click()
    await expect(row('Model context window')).toContainText('50k')
    await page.keyboard.press('Escape')
    await modelPicker.click()
    await page.getByRole('menuitemradio', { name: /^Model B(?: |$)/ }).click()
    await expect(modelPicker).toHaveText('Model B')
    await presetPicker.click()
    await page.getByRole('menuitemradio', { name: 'Deep', exact: true }).click()
    await expect(presetPicker).toHaveText('Deep')
    await meter.click()
    await expect(row('Model context window')).toContainText('100k')
    await expect(row('Response reserve')).toContainText('5k')
    await expect(row('Automatic compression')).toContainText('57k · 60%')

    // The public settings API broadcasts to the running renderer; do not reload
    // or inject renderer state to make this update visible.
    await page.evaluate(async ({ providerId, secondId }) => {
      const api = globalThis.gale.config
      const config = await api.get()
      const model = config.providers.find(provider => provider.id === providerId).models.find(model => model.id === secondId)
      await api.saveProviderModel({ ...model, providerId, model: 'model-b-updated',
        maxContextTokens: 80000, maxOutputTokens: 4000, contextCompressionThreshold: 0.5,
        parameterPresets: model.parameterPresets.map(preset => preset.id === 'deep'
          ? { ...preset, parameters: { temperature: 0.8 } } : preset) })
    }, selection)
    await expect(row('Model context window')).toContainText('80k')
    await expect(row('Response reserve')).toContainText('4k')
    await expect(row('Usable context')).toContainText('76k')
    await expect(row('Automatic compression')).toContainText('38k · 50%')
    assert.equal(requests.length, 1, 'Changing settings must leave the first request pending.')
    const screenshot = process.env.ANAS_E2E_LIVE_MODEL_SCREENSHOT ?? join(tmpdir(), 'anas-live-model-selection.png')
    await page.screenshot({ path: screenshot })
    const firstRound = page.getByText('round 1', { exact: true })
    await expect(firstRound).toBeVisible()
    await page.evaluate(() => globalThis.gale.config.updateSettings({ showModelRounds: false }))
    await expect(firstRound).toHaveCount(0)
    await expect(stats).toBeHidden()
    finishRequest(0)
    await expect.poll(() => requests.length, { timeout: 20_000 }).toBe(2)
    assert.equal(requests[1].input.model, 'model-b-updated')
    assert.equal(requests[1].input.max_tokens ?? requests[1].input.max_completion_tokens, 4000)
    assert.equal(requests[1].input.temperature, 0.8)
    assert.ok(requests[1].input.messages.some(message => message.role === 'tool'))
    await expect(row('Model context window')).toContainText('80k')
    await expect(row('Automatic compression')).toContainText('38k · 50%')

    // A hidden first round still contributes to the stored task totals.
    await expect(page.locator('.composer-stats')).toHaveCount(0)
    const hiddenTotals = await page.evaluate(async () => {
      const [thread] = await globalThis.gale.agent.threads.list()
      return (await globalThis.gale.agent.threads.get(thread.id)).turnStats
    })
    assert.equal(hiddenTotals?.usage?.totalTokens, 19030)
    await page.evaluate(() => globalThis.gale.config.updateSettings({ showModelRounds: true }))
    await expect(firstRound).toBeVisible()
    await expect(page.getByRole('button', { name: /^Token usage/ })).toContainText('19K tok')
    await expect(page.getByRole('button', { name: /^Current turn/ })).toBeVisible()
    await expect(stats).toBeVisible()
    await expect.poll(composerGap).toBe(idleGap)
    await expect(meter).toBeVisible()

    // Deleting a selection during the second request must fail before a third
    // provider request, preserving the conversation and its explicit selection.
    await page.evaluate(({ providerId, secondId }) => globalThis.gale.config.deleteProviderModel(providerId, secondId), selection)
    await expect(modelPicker).toHaveText('Model unavailable')
    await expect(meter).toHaveCount(0)
    finishRequest(1)
    await expect.poll(async () => (await page.evaluate(() => globalThis.gale.agent.threads.list()))[0]?.status,
      { timeout: 20_000 }).toBe('failed')
    const snapshot = await page.evaluate(async () => {
      const [thread] = await globalThis.gale.agent.threads.list()
      return globalThis.gale.agent.threads.get(thread.id)
    })
    assert.equal(snapshot.thread.modelConfigId, selection.secondId)
    assert.ok(snapshot.messages.some(message => message.role === 'user'))
    await expect(page.getByText(/The selected model or its provider no longer exists/).first()).toBeVisible()
    assert.equal(requests.length, 2, 'Deleted model must not fall back to another provider request.')

    // Ended runs preview the next request's current project configuration.
    // Save through the project dialog so the renderer receives the real update.
    await modelPicker.click()
    await page.getByRole('menuitemradio', { name: /^Model A(?: |$)/ }).click()
    await expect(modelPicker).toHaveText('Model A')
    await meter.click()
    const localEstimate = page.locator('.context-meter-disclosure')
      .filter({ has: page.getByText('Local estimate', { exact: true }) })
      .locator('.context-meter-disclosure-value')
    await expect(localEstimate).toBeVisible()
    const priorEstimateText = await localEstimate.innerText()
    const priorPreview = await page.evaluate((threadId) => globalThis.gale.agent.context.status(threadId), snapshot.thread.id)
    await page.keyboard.press('Escape')
    await page.locator('.project-thread-group[data-default-workspace] .project-thread-more').click()
    await page.locator('.project-details-action').filter({ hasText: 'Edit' }).click()
    const projectDialog = page.locator('.project-dialog')
    await projectDialog.getByRole('textbox', { name: 'Project prompt', exact: true })
      .fill('Keep this project instruction in the next request.\n'.repeat(600))
    await projectDialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(projectDialog).toHaveCount(0)
    await meter.click()
    await expect(localEstimate).toBeVisible()
    await expect(localEstimate).not.toHaveText(priorEstimateText)
    const nextPreview = await page.evaluate((threadId) => globalThis.gale.agent.context.status(threadId), snapshot.thread.id)
    assert.ok(nextPreview.estimatedInputTokens > priorPreview.estimatedInputTokens + 6000,
      'The idle preview must include the newly saved project prompt.')
    assert.equal(requests.length, 2, 'Refreshing an idle context preview must not invoke the provider.')

    // An approval keeps the same persisted run ID across resumed execution.
    // Changing the profile while waiting must preview the resumed prompt now.
    await page.keyboard.press('Escape')
    const access = page.getByRole('button', { name: /^Permission mode: / })
    await access.click()
    await page.getByRole('menuitem', { name: /^Strict approval/ }).click()
    await expect(access).toHaveAccessibleName('Permission mode: Strict approval')
    const previousReadings = await stats.innerText()
    assert.match(previousReadings, /tok/)
    const opacity = () => stats.evaluate(row => Number(globalThis.getComputedStyle(row).opacity))
    const restingOpacity = await opacity()
    await page.locator('[data-agent-composer-input]').fill('Request a theme change, then continue after the approval decision.')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect.poll(() => requests.length, { timeout: 20_000 }).toBe(3)
    await expect.poll(() => stats.innerText()).toBe(previousReadings)
    await expect.poll(opacity).toBeLessThan(restingOpacity)
    await expect.poll(composerGap).toBe(idleGap)
    const oldUsage = stats.locator('button').filter({ hasText: 'tok' })
    assert.equal(await oldUsage.evaluate(button => {
      button.focus()
      const box = button.getBoundingClientRect()
      const target = button.ownerDocument.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
      return button.matches(':focus') || button.contains(target)
    }), false, 'Previous usage must not receive keyboard focus or pointer input.')
    finishRequest(2, { id: 'approve-theme', type: 'function', function: { name: 'update_config',
      arguments: JSON.stringify({ config: 'settings', key: 'theme', value: 'dark' }) } })
    const approval = page.locator('.agent-approval')
    await expect(approval).toBeVisible()
    await expect(stats).toContainText('1.53K tok')
    await expect.poll(opacity).toBe(restingOpacity)
    const interrupted = await page.evaluate((threadId) => globalThis.gale.agent.threads.get(threadId), snapshot.thread.id)
    assert.equal(interrupted.pendingRun.status, 'interrupted')
    await expect(meter).toHaveAttribute('aria-busy', 'false')
    const interruptedLabel = await meter.getAttribute('aria-label')
    const interruptedPreview = await page.evaluate((threadId) => globalThis.gale.agent.context.status(threadId), snapshot.thread.id)
    const resumedRole = 'Include the new assistant instructions after approval.\n'.repeat(600)
    await page.evaluate((role) => globalThis.gale.config.updateProfile({ assistant: { role } }), resumedRole)
    await expect(meter).toHaveAttribute('aria-busy', 'false')
    await expect(meter).not.toHaveAttribute('aria-label', interruptedLabel)
    const resumePreview = await page.evaluate((threadId) => globalThis.gale.agent.context.status(threadId), snapshot.thread.id)
    assert.equal(resumePreview.runId, interrupted.pendingRun.id)
    assert.ok(resumePreview.estimatedInputTokens > interruptedPreview.estimatedInputTokens + 6000,
      'The interrupted preview must include the current assistant profile.')
    assert.equal(requests.length, 3, 'An interrupted preview must not invoke the provider.')
    await approval.getByRole('button', { name: 'Reject (Esc)', exact: true }).click()
    await expect(approval).toHaveCount(0)
    await expect.poll(() => requests.length, { timeout: 20_000 }).toBe(4)
    const newUsage = stats.getByRole('button', { name: /^Token usage/ })
    await newUsage.click()
    await expect(page.getByRole('dialog', { name: /^Token usage/ })).toContainText('1,530 tok')
    await newUsage.click()
    assert.ok(requests[3].input.messages.some(message => message.role === 'system'
      && message.content.includes(resumedRole.trim())), 'The resumed request must use the changed profile.')
    const resumed = await page.evaluate((threadId) => globalThis.gale.agent.threads.get(threadId), snapshot.thread.id)
    assert.equal(resumed.pendingRun.id, interrupted.pendingRun.id)
    assert.ok(resumed.contextStatus.estimatedInputTokens > interruptedPreview.estimatedInputTokens + 6000,
      'The live report after resume must not revert to the old instance estimate.')
    const final = requests[3]
    final.response.writeHead(200, { 'content-type': 'application/json' })
    final.response.end(JSON.stringify({ id: 'model-selection-final', object: 'chat.completion', created: 1,
      model: final.input.model, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Verified.' } }],
      usage: { prompt_tokens: 16000, completion_tokens: 1, total_tokens: 16001 } }))
    await expect.poll(async () => (await page.evaluate(() => globalThis.gale.agent.threads.list()))[0]?.status,
      { timeout: 20_000 }).toBe('idle')
    assert.deepEqual(errors, [])
    assert.deepEqual(pageErrors, [])
    console.log(`Live model selection Electron E2E passed: pending-request model/preset selection, immediate budget broadcasts, next-request model/parameters, deleted-model termination, idle project-context refresh, interrupted profile refresh and same-run resume. Screenshot: ${screenshot}`)
  } finally {
    for (const { response } of requests) if (!response.writableEnded) response.destroy()
    server.closeAllConnections()
    await closeElectronTestApplication(application)
    await new Promise(resolve => server.close(resolve))
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
}

module.exports = { verifyModelSelection }
