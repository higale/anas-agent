const assert = require('node:assert/strict')
const { mkdtemp, mkdir, readFile, writeFile, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { expect } = require('playwright/test')
const { closeElectronTestApplication } = require('./electron-test-close.cjs')

async function verifyProviderTemplateHover(page, output) {
  // Move from the button through China without jumping over the other menu rows.
  async function moveTo(name, steps) {
    const item = page.getByRole('menuitem', { name, exact: true })
    // Radix mounts a submenu off screen until it has measured and positioned it.
    // Wait for a stable, reachable target before following the real pointer path.
    await item.scrollIntoViewIfNeeded()
    await expect(item).toBeInViewport({ ratio: 0.9 })
    const box = await item.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps })
  }

  for (const provider of ['Bailian', 'Qianwen AI', 'Kimi', 'StepFun', 'MiniMax', 'MIMO', 'VolcEngine']) {
    await page.getByRole('button', { name: '新建提供商', exact: true }).click()
    await moveTo('China', 10)
    if (provider === 'Bailian' || provider === 'Qianwen AI') await moveTo('Alibaba Cloud', 7)
    await moveTo(provider, 7)
    await expect(page.getByRole('menuitem', { name: 'PAYG API', exact: true })).toBeVisible()
    if (provider === 'Qianwen AI') {
      const menu = page.getByRole('menu').filter({ has: page.getByRole('menuitem', { name: 'PAYG API', exact: true }) })
      await expect(menu.getByRole('menuitem', { name: '官网', exact: true })).toHaveAttribute('data-tooltip', 'https://www.qianwenai.com/')
      await page.getByRole('menuitem', { name: provider, exact: true }).locator('img').evaluate(image => image.decode())
      await moveTo('PAYG API', 7)
      await moveTo('OpenAI Responses', 7)
      await expect(page.getByRole('menuitem', { name: 'Anthropic Messages', exact: true })).toBeVisible()
      await page.screenshot({ path: join(output, 'qianwen-template.png') })
    }
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menuitem', { name: 'China', exact: true })).toBeHidden()
  }
}

async function verifyUsageMeter(launchApplication) {
  const home = await mkdtemp(join(tmpdir(), 'anas-native-usage-'))
  const output = resolve('tmp/native-usage')
  await mkdir(output, { recursive: true })
  let application
  const errors = []
  try {
    application = await launchApplication(home)
    const page = await application.firstWindow()
    // Native cursor moves on Windows can interrupt the Playwright hover before
    // Radix opens a submenu. Only the isolated test window needs CDP input alone.
    if (process.platform === 'win32') {
      const window = await application.browserWindow(page)
      await window.evaluate(win => win.setIgnoreMouseEvents(true))
    }
    page.setDefaultTimeout(15000)
    page.on('pageerror', error => errors.push(String(error)))
    await page.locator('[data-agent-composer-input]').waitFor()
    assert.equal((await page.evaluate(() => globalThis.gale.plugins.list())).some(plugin => plugin.id === 'usage-meter'), false)
    await application.evaluate(() => {
      globalThis.usageTestCalls = 0
      globalThis.usageBalanceCalls = 0
      globalThis.fetch = async (url, options) => {
        globalThis.usageTestCalls++
        if (globalThis.usageGate) await globalThis.usageGate.promise
        if (url === 'https://business.aliyuncs.com/') {
          globalThis.usageBalanceCalls++
          const amount = globalThis.usageCashAmount ?? '12.34'
          return Response.json({ Success: true, Code: '200', Data: { Currency: 'CNY', AvailableCashAmount: amount, AvailableAmount: amount, CreditAmount: '0.00' } })
        }
        if (url.endsWith('/models')) return Response.json({ data: [{ id: 'fixture-model' }] })
        if (url.startsWith('https://open.volcengineapi.com/?Action=QueryBalanceAcct&')) {
          return Response.json({ ResponseMetadata: {}, Result: { Currency: 'CNY', AvailableBalance: '18.56' } })
        }
        if (url.startsWith('https://ark.cn-beijing.volcengineapi.com/?Action=GetAFPUsage&')) {
          return Response.json({ ResponseMetadata: {}, Result: {
            PlanType: 'Large', AFPFiveHour: { Quota: '50', Used: '12.34', ResetTime: -1 },
            AFPDaily: { Quota: '100', Used: '22.5', ResetTime: Date.now() + 86400000 },
            AFPWeekly: { Quota: '500', Used: '150', ResetTime: Date.now() + 604800000 },
            AFPMonthly: { Quota: '2000', Used: '850.5', ResetTime: Date.now() + 2592000000 }
          } })
        }
        if (url.startsWith('https://ark.cn-beijing.volcengineapi.com/?Action=ListArkAgentPlanModel&')) {
          if (!options.headers.Authorization.startsWith('HMAC-SHA256 Credential=ark-id/')) return new Response(null, { status: 401 })
          return Response.json({ ResponseMetadata: {}, Result: { Datas: [{ ModelID: 'ark-code-latest' }] } })
        }
        if (url === 'https://api.kimi.com/coding/v1/usages') return Response.json({ usages: {
          limit_5h: { used_ratio: 0.1234 }, limit_7d: { used_ratio: 0.3322 }, limit_month_total: { used_ratio: 0.1212 }
        } })
        if (url === 'https://openrouter.ai/api/v1/key') return Response.json({ data: { limit: 100, limit_remaining: 100, usage: 0 } })
        if (url === 'https://openrouter.ai/api/v1/credits') return globalThis.usageLimited
          ? new Response('', { status: 429 }) : Response.json({ data: { total_credits: 0, total_usage: 0 } })
        if (url.endsWith('/api/biz/account/query-customer-account-report')) return Response.json({ code: 200, success: true, data: { availableBalance: 5.25 } })
        if (url.endsWith('/api/monitor/usage/quota/limit')) return Response.json({ code: 200, success: true, data: { limits: [{ type: 'CREDIT_LIMIT', unit: 3, percentage: 23 }] } })
        if (url === 'https://api.minimax.cn/backend/account/token_plan/remains_percent') return Response.json({ base_resp: { status_code: 0 }, model_remains: [{ model_name: 'general',
          current_interval_status: 1, current_interval_used_percent: '10%', current_interval_total_percent: '100%',
          current_weekly_status: 1, current_weekly_used_percent: '1.5%', current_weekly_total_percent: '150%', end_time: Date.now() + 3600000, weekly_end_time: Date.now() + 86400000 }] })
        if (url.includes('deepseek')) return Response.json({ is_available: true, balance_infos: [
          { currency: 'CNY', total_balance: '110.00001', granted_balance: '0', topped_up_balance: '110.00001' },
          { currency: 'USD', total_balance: '0.000001', granted_balance: '0', topped_up_balance: '0.000001' }
        ] })
        if (url.includes('tencentcloudapi')) {
          const action = options.headers['X-TC-Action']
          if (action === 'DescribeAccountBalance') return Response.json({ Response: { RealBalance: 12379 } })
          if (action === 'DescribeUsageRankList') {
            return Response.json({ Response: { Error: { Code: 'OperationDenied.WorkspaceRootOnly', Message: 'private upstream detail' } } })
          }
          if (action === 'DescribeTokenPlanPersonalPackage') return Response.json({ Response: {
            ProductType: JSON.parse(options.body).ProductType, PackageStatus: 'UNPURCHASED'
          } })
          if (action === 'DescribeTokenPlanList') {
            const plans = [{ TeamId: 'team-demo', Name: 'Demo', Status: 'enable', ProductType: 'enterprise-auto', PackageInfo: { TotalQuota: '10000', TotalUsed: '9' } }]
            if (globalThis.usageSecondPlan) plans.push({ ...plans[0], TeamId: 'team-extra', Name: 'Extra', PackageInfo: { TotalQuota: '10000', TotalUsed: '8650' } })
            return Response.json({ Response: { TotalCount: plans.length, TokenPlanSet: plans } })
          }
          return Response.json({ Response: { TotalStats: { TotalToken: 123 } } })
        }
        if (url.includes('generateAccessToken')) return Response.json({ cliAccessToken: 'fixture-token' })
        if (url.includes('bailian-cs')) {
          if (!globalThis.usagePayg) return Response.json({ success: false, message: 'BailianGateway.AuthorityPolicies.NoPermission 智能体-操作' })
          const api = new URL(url).searchParams.get('api')
          if (api.endsWith('.loginInfo')) return Response.json({ loginStatus: 'ALIYUN_LOGINED', aliyun: { uid: 'fixture-user' } })
          if (api.endsWith('.listApiKeys4Agent')) return Response.json({ total: 1, items: [{ id: 'key-id', key: 'sk-fixture' }] })
          if (api.endsWith('.getApiKey')) return Response.json({ id: 'key-id', key: 'sk-fixture', workspace_id: 'fixture-space' })
          if (api.endsWith('.queryFreeTierQuota')) return Response.json({ freeTierQuotas: [] })
        }
        if (url.includes('/modelstudio/model-usage/overview')) return Response.json({ success: true, data: { metrics: [
          { metricCode: 'MODEL_USAGE_CALL_COUNT', value: '42' },
          { metricCode: 'IMAGE_COUNT', value: '3' },
          { metricCode: 'TOKEN', value: '1234500', groups: [
            { key: 'input_token_cache', value: '800000' }, { key: 'input_token', value: '200000' }, { key: 'output_token', value: '234500' }
          ] }
        ] } })
        throw new Error('Unexpected test URL')
      }
    })
    const selected = await page.evaluate(async () => {
      const api = globalThis.gale
      await api.config.updateSettings({ language: 'zh-CN', theme: 'light' })
      const config = await api.config.saveModelProvider({ name: 'Usage fixture', protocol: 'openai_chat_completions', baseUrl: 'https://api.minimax.cn/v1', apiKey: 'fixture-key', parameters: {} })
      const providerId = config.providers.at(-1).id
      const saved = await api.config.saveProviderModel({ providerId, displayName: 'Fixture', model: 'fixture-model', parameters: {}, parameterPresetMode: 'none', parameterPresets: [],
        capabilities: { vision: false, toolUse: true }, stream: true, maxContextTokens: 128000, maxOutputTokens: 4096, contextCompressionThreshold: .8, contextCompressionEnabled: false })
      const modelId = saved.providers.at(-1).models[0].id
      await api.config.selectDefaultModel(modelId)
      const workspace = await api.agent.workspace.get()
      await api.agent.workspace.set({ ...workspace, mode: 'new_thread', modelConfigId: modelId, modelParameterPresetId: null })
      return { providerId, modelId }
    })
    await page.reload()
    const meter = page.locator('.usage-meter')
    const summary = meter.locator('.usage-meter-summary')
    const arcs = summary.locator('circle[stroke-dasharray]')
    const details = page.locator('.ui-details-popover').filter({ has: page.locator('.usage-meter-detail, .usage-meter-error') })
    const refresh = details.getByRole('button', { name: /立即刷新|Refresh now/ })
    const actions = page.locator('.sidebar-actions')
    const verifyLayout = async () => {
      await expect.poll(() => actions.evaluate(row => {
        const settings = row.querySelector('.sidebar-settings').getBoundingClientRect()
        const usage = row.querySelector('.usage-meter-summary').getBoundingClientRect()
        return Math.abs(settings.top - usage.top) < 1 && settings.right <= usage.left &&
          row.scrollWidth <= row.clientWidth + 1 && usage.right <= row.getBoundingClientRect().right + 1
      })).toBe(true)
    }
    await expect(summary).toHaveAccessibleName(/148.5%/)
    await expect(arcs).toHaveCount(1)
    await expect(summary.locator('svg')).toHaveCSS('width', '20px')
    await expect(summary.locator('svg path')).toBeVisible()
    for (const fontSize of [14, 18, 22]) {
      await page.evaluate(fontSize => globalThis.gale.config.updateSettings({ sidebarWidth: 220, fontSize }), fontSize)
      await page.locator('[data-agent-composer-input]').focus()
      await page.mouse.move(600, 300)
      await verifyLayout()
      const before = await summary.boundingBox()
      await actions.screenshot({ path: join(output, `ring-${fontSize}.png`) })
      await summary.hover()
      await expect(details).toContainText('148.5% / 150%')
      await expect(details.getByRole('progressbar', { name: '周额度剩余' })).toHaveJSProperty('position', 0.99)
      await expect(details).not.toContainText('已用')
      assert.deepEqual(await summary.boundingBox(), before)
      await page.mouse.move(600, 300)
      await expect(details).toHaveCount(0)
    }
    await page.evaluate(() => globalThis.gale.config.updateSettings({ fontSize: 14, sidebarWidth: 260 }))
    const count = await application.evaluate(() => globalThis.usageTestCalls)
    await summary.hover()
    await expect(details).toContainText('重置')
    await summary.click()
    await page.mouse.move(600, 300)
    await expect(details).toContainText('周额度剩余')
    await expect(details).not.toContainText('更新于')
    assert.equal(await application.evaluate(() => globalThis.usageTestCalls), count)
    await page.screenshot({ path: join(output, 'ring-details.png') })
    await refresh.click()
    await expect.poll(() => application.evaluate(() => globalThis.usageTestCalls)).toBeGreaterThan(count)
    await expect(refresh).toBeEnabled()
    await page.keyboard.press('Escape')
    await expect(details).toHaveCount(0)
    await expect(summary).toBeFocused()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    await expect(refresh).toBeFocused()
    const beforeKeyboardRefresh = await application.evaluate(() => globalThis.usageTestCalls)
    await page.keyboard.press('Enter')
    await expect.poll(() => application.evaluate(() => globalThis.usageTestCalls)).toBeGreaterThan(beforeKeyboardRefresh)
    await expect(refresh).toBeEnabled()
    await expect(refresh).toBeFocused()
    await page.keyboard.press('Enter')
    await expect.poll(() => application.evaluate(() => globalThis.usageTestCalls)).toBe(beforeKeyboardRefresh + 2)
    await expect(refresh).toBeEnabled()
    await expect(refresh).toBeFocused()
    await summary.click()
    await expect(details).toHaveCount(0)
    const refreshUsage = async () => {
      await summary.click()
      await refresh.click()
      await expect(refresh).toBeEnabled()
      await page.keyboard.press('Escape')
      await expect(details).toHaveCount(0)
    }
    await page.locator('.sidebar-settings').click()
    await page.getByRole('menuitem', { name: '设置', exact: true }).click()
    await page.locator('[data-settings-tab="model"]').click()
    await verifyProviderTemplateHover(page, output)
    const checkbox = page.getByRole('checkbox', { name: '显示用量信息', exact: true })
    const baseUrl = page.getByPlaceholder('https://...', { exact: true })
    await expect(checkbox).toBeChecked()
    await expect(page.getByRole('button', { name: '用量查询设置', exact: true })).toHaveCount(0)
    await checkbox.uncheck()
    await expect.poll(() => page.evaluate(async id => (await globalThis.gale.config.get()).providers.find(p => p.id === id).usage.enabled, selected.providerId)).toBe(false)
    const website = page.getByRole('button', { name: '官网', exact: true })
    await baseUrl.fill('https://custom.deepseek.com/v1')
    await expect(website).toHaveAttribute('data-tooltip', 'https://platform.deepseek.com/')
    await page.locator('[data-settings-group="provider"]').screenshot({ path: join(output, 'provider-website.png') })
    await baseUrl.fill('http://localhost:11434/v1')
    await expect(website).toHaveCount(0)
    await baseUrl.fill('https://unsupported.test/v1')
    await baseUrl.press('Tab')
    await expect(checkbox).toBeDisabled()
    await expect(checkbox).not.toBeChecked()
    const settings = page.getByRole('button', { name: '用量查询设置', exact: true })
    await baseUrl.fill('https://open.bigmodel.cn/api/anthropic')
    await baseUrl.press('Tab')
    await expect.poll(() => page.evaluate(async id => (await globalThis.gale.usage.read(id))?.lines[0]?.value, selected.modelId)).toBe('5.25')
    await settings.click()
    await expect(page.getByRole('radio', { name: '账户余额' })).toBeChecked()
    await page.getByText('Coding Plan', { exact: true }).click()
    await page.screenshot({ path: join(output, 'glm-settings.png') })
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => page.evaluate(async id => (await globalThis.gale.usage.read(id))?.lines[0]?.value, selected.modelId)).toBe('77%')
    await baseUrl.fill('https://api.deepseek.com/v1')
    await baseUrl.press('Tab')
    await expect(checkbox).toBeEnabled()
    await expect(checkbox).toBeChecked()
    await checkbox.uncheck()
    await baseUrl.fill('https://api.deepseek.com')
    await baseUrl.press('Tab')
    await expect(checkbox).not.toBeChecked()
    await baseUrl.fill('https://tokenhub.tencentmaas.com/v1')
    await baseUrl.press('Tab')
    await expect(checkbox).toBeChecked()
    await checkbox.uncheck()
    await expect(settings).toBeEnabled()
    await settings.click()
    await expect(page.getByRole('checkbox', { name: '显示余额', exact: true })).toBeChecked()
    await page.getByRole('checkbox', { name: '显示余额', exact: true }).uncheck()
    await page.getByLabel('SecretId', { exact: true }).fill('fixture-id')
    await page.getByLabel('SecretKey', { exact: true }).fill('fixture-secret')
    await page.getByRole('button', { name: '取消', exact: true }).click()
    await settings.click()
    await expect(page.getByLabel('SecretId', { exact: true })).toHaveValue('')
    await expect(page.getByRole('checkbox', { name: '显示余额', exact: true })).toBeChecked()
    await page.getByRole('checkbox', { name: '显示余额', exact: true }).uncheck()
    await page.getByLabel('SecretId', { exact: true }).fill('fixture-id')
    await page.getByLabel('SecretKey', { exact: true }).fill('fixture-secret')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => page.evaluate(async id => (await globalThis.gale.config.get()).providers.find(p => p.id === id).usage.tencentSecretId, selected.providerId)).toBe('fixture-id')
    await expect.poll(() => page.evaluate(async id => (await globalThis.gale.config.get()).providers.find(p => p.id === id).usage.tencentShowBalance, selected.providerId)).toBe(false)
    await settings.click()
    await expect(page.getByRole('checkbox', { name: '显示余额', exact: true })).not.toBeChecked()
    await page.screenshot({ path: join(output, 'tencent-settings.png') })
    await page.getByRole('button', { name: '取消', exact: true }).click()
    await baseUrl.fill('https://ark.cn-beijing.volces.com/api/plan/v3')
    await baseUrl.press('Tab')
    await settings.click()
    await expect(page.getByRole('checkbox', { name: '显示余额', exact: true })).toBeChecked()
    await page.getByLabel('AccessKeyID', { exact: true }).fill('ark-id')
    await page.getByLabel('SecretAccessKey', { exact: true }).fill('ark-secret')
    await page.getByLabel('SecretAccessKey', { exact: true }).press('Tab')
    await page.getByRole('dialog', { name: '用量查询设置' }).screenshot({ path: join(output, 'volcengine-settings.png') })
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => page.evaluate(async id => (await globalThis.gale.usage.read(id))?.lines.map(l => l.value), selected.modelId))
      .toEqual(['18.56', '75.32%', '70%', '57.48%'])
    const modelSection = page.locator('[data-settings-group="models"]')
    await modelSection.getByRole('button', { name: '编辑模型列表设置' }).click()
    const catalogPopover = page.locator('.model-list-url-popover')
    await expect(catalogPopover.getByRole('textbox')).toHaveAttribute('readonly', '')
    await expect(catalogPopover).toContainText('Access Key')
    await catalogPopover.screenshot({ path: join(output, 'volcengine-catalog.png') })
    await page.keyboard.press('Escape')
    await expect(catalogPopover).toBeHidden()
    await modelSection.getByRole('button', { name: '添加模型', exact: true }).click()
    const arkCatalog = page.getByRole('dialog', { name: '添加模型', exact: true })
    await expect(arkCatalog).toContainText('ark-code-latest')
    await arkCatalog.getByRole('button', { name: '编辑模型列表设置' }).click()
    await expect(catalogPopover.getByRole('textbox')).toHaveAttribute('readonly', '')
    await expect(catalogPopover).toContainText('Access Key')
    await page.keyboard.press('Escape')
    await expect(catalogPopover).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(arkCatalog).toBeHidden()
    await baseUrl.fill('https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1')
    await baseUrl.press('Tab')
    await settings.click()
    const bailianDialog = page.getByRole('dialog', { name: '用量查询设置', exact: true })
    await expect(bailianDialog).toContainText('智能体-操作')
    await expect(bailianDialog).toContainText('API-Key')
    const showBalance = page.getByRole('checkbox', { name: '显示余额', exact: true })
    await expect(showBalance).not.toBeChecked()
    assert.equal(await application.evaluate(() => globalThis.usageBalanceCalls), 0)
    await showBalance.check()
    await page.getByLabel('AccessKey ID', { exact: true }).fill('fixture-access-id')
    const secret = page.getByLabel('AccessKey Secret', { exact: true })
    await secret.fill('fixture-access-secret')
    await secret.press('Tab')
    await page.mouse.move(50, 50)
    await expect(secret).toHaveAttribute('type', 'password')
    await secret.hover()
    await expect(secret).toHaveAttribute('type', 'password')
    await secret.focus()
    await expect(secret).toHaveAttribute('type', 'text')
    await secret.press('Tab')
    await expect(secret).toHaveAttribute('type', 'password')
    await page.screenshot({ path: join(output, 'bailian-settings.png') })
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => page.evaluate(async id => (await globalThis.gale.config.get()).providers.find(p => p.id === id).usage.bailianAccessKeyId, selected.providerId)).toBe('fixture-access-id')
    await expect.poll(() => page.evaluate(async id => (await globalThis.gale.config.get()).providers.find(p => p.id === id).usage.bailianShowBalance, selected.providerId)).toBe(true)
    await page.evaluate(async id => {
      const p = (await globalThis.gale.config.get()).providers.find(p => p.id === id)
      await globalThis.gale.config.saveModelProvider({ ...p, apiKey: 'sk-sp-fixture-key' })
    }, selected.providerId)
    await page.reload()
    await expect(meter).toContainText('!')
    await expect(meter).toContainText('￥ 12.34')
    await summary.click()
    await expect(details).toContainText('智能体-操作')
    await expect(details).toContainText('API-Key')
    await page.screenshot({ path: join(output, 'permission-error.png') })
    await details.getByRole('button', { name: '配置', exact: true }).click()
    await expect(checkbox).toBeVisible()
    await page.evaluate(() => globalThis.gale.config.updateSettings({ fontSize: 22, language: 'en', theme: 'dark' }))
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 720))
    await expect(page.getByRole('checkbox', { name: 'Show usage information', exact: true })).toBeVisible()
    await page.screenshot({ path: join(output, 'model-settings-large-font-en.png') })
    const label = page.locator('.usage-key-label')
    assert.ok(await label.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Usage controls must fit the API key label row')
    await page.getByRole('button', { name: 'Usage query settings', exact: true }).click()
    const bailianDialogEn = page.getByRole('dialog', { name: 'Usage query settings', exact: true })
    await expect(bailianDialogEn).toContainText('Agent operations')
    await expect(bailianDialogEn).toContainText('API-Key')
    await expect(page.getByRole('checkbox', { name: 'Show balance', exact: true })).toBeChecked()
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible()
    await page.screenshot({ path: join(output, 'bailian-settings-large-font-en.png') })
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await application.evaluate(() => { globalThis.usagePayg = true })
    await page.evaluate(async id => {
      const api = globalThis.gale
      const p = (await api.config.get()).providers.find(p => p.id === id)
      await api.config.updateSettings({ fontSize: 14, sidebarWidth: 400 })
      await api.config.saveModelProvider({ ...p, baseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1', apiKey: 'sk-fixture' })
    }, selected.providerId)
    await page.reload()
    const visibleSummary = () => summary.evaluate(el => el.innerText.trim().replace(/\s+/g, ' '))
    await expect.poll(visibleSummary).toBe('￥ 12.34')
    await page.screenshot({ path: join(output, 'compact-payg.png') })
    await application.evaluate(() => { globalThis.usageCashAmount = '1234567.89' })
    await refreshUsage()
    await expect.poll(visibleSummary).toBe('￥ 1234567.89')
    const usageCalls = await application.evaluate(() => globalThis.usageTestCalls)
    await page.evaluate(() => globalThis.gale.config.updateSettings({ sidebarWidth: 220, fontSize: 18 }))
    await verifyLayout()
    await expect.poll(visibleSummary).toBe('￥ 1234567.89')
    await expect(actions.getByRole('button', { name: 'Settings', exact: true })).toBeVisible()
    await actions.screenshot({ path: join(output, 'compact-narrow-payg.png') })
    await page.evaluate(() => globalThis.gale.config.updateSettings({ sidebarWidth: 400, fontSize: 14 }))
    await expect.poll(visibleSummary).toBe('￥ 1234567.89')
    assert.equal(await application.evaluate(() => globalThis.usageTestCalls), usageCalls)
    await summary.click()
    const paygCard = page.getByRole('dialog').filter({ hasText: 'Qianwen AI' })
    await expect(paygCard).toContainText('online tokens over 7 days')
    await expect(paygCard).toContainText('1,234,500')
    await expect(paygCard).not.toContainText('Images')
    await expect(paygCard).not.toContainText('Cache hit rate')
    await expect(paygCard).not.toContainText('Query account')
    await page.screenshot({ path: join(output, 'qianwen-payg.png') })
    await page.keyboard.press('Escape')
    await page.evaluate(async id => {
      const api = globalThis.gale
      const provider = (await api.config.get()).providers.find(p => p.id === id)
      await api.config.saveModelProvider({ ...provider, baseUrl: 'https://tokenhub-intl.tencentmaas.com/plan/v3' })
    }, selected.providerId)
    await expect(summary).toHaveAccessibleName(/99.91%/)
    await expect(arcs).toHaveCount(1)
    await summary.click()
    const sgCard = page.getByRole('dialog', { name: 'Tencent Token Plan' })
    await expect(sgCard).toContainText('99.91%')
    await expect(sgCard).not.toContainText('123.79')
    await page.screenshot({ path: join(output, 'tencent-singapore-plan.png') })
    await page.keyboard.press('Escape')
    await page.evaluate(async id => {
      const api = globalThis.gale
      const provider = (await api.config.get()).providers.find(p => p.id === id)
      await api.config.saveModelProvider({ ...provider, usage: { ...provider.usage, tencentShowBalance: true } })
    }, selected.providerId)
    await expect.poll(visibleSummary).toBe('￥ 123.79')
    await meter.screenshot({ path: join(output, 'compact-single-plan.png') })
    await application.evaluate(() => { globalThis.usageSecondPlan = true })
    await refreshUsage()
    await expect(arcs).toHaveCount(1)
    await expect(summary).toHaveAccessibleName(/13\.5%/)
    await actions.screenshot({ path: join(output, 'compact-two-plans.png') })
    await page.evaluate(() => globalThis.gale.config.updateSettings({ sidebarWidth: 220, fontSize: 18 }))
    await verifyLayout()
    await expect(arcs).toHaveCount(1)
    await page.screenshot({ path: join(output, 'compact-narrow-plan.png') })
    await summary.click()
    await expect(sgCard).toContainText('123.79')
    await expect(sgCard).toContainText('Demo')
    await expect(sgCard).toContainText('Extra')
    await page.keyboard.press('Escape')
    await page.evaluate(async id => {
      const api = globalThis.gale
      const provider = (await api.config.get()).providers.find(p => p.id === id)
      await api.config.saveModelProvider({ ...provider, baseUrl: 'https://tokenhub.tencentmaas.com/v1' })
    }, selected.providerId)
    await expect(summary).toHaveAccessibleName(/Tencent TokenHub.*123\.79/)
    await expect.poll(visibleSummary).toBe('￥ 123.79')
    await expect(meter.getByRole('status')).toHaveCount(0)
    await summary.click()
    // During the first minute of a month the app waits for the first usage window.
    const usageNote = details.getByText(/^Usage this month:/)
    await expect(usageNote).toContainText(/root account|not available yet/)
    await expect(details).not.toContainText('private upstream detail')
    const mutedColor = await details.locator('.context-meter-row span').last().evaluate(el => globalThis.getComputedStyle(el).color)
    await expect(usageNote).toHaveCSS('color', mutedColor)
    await details.screenshot({ path: join(output, 'tokenhub-balance-note.png') })
    await page.keyboard.press('Escape')
    await page.evaluate(async id => {
      const api = globalThis.gale
      const provider = (await api.config.get()).providers.find(p => p.id === id)
      await api.config.updateSettings({ sidebarWidth: 220, fontSize: 18 })
      await api.config.saveModelProvider({ ...provider, baseUrl: 'https://openrouter.ai/api/v1' })
    }, selected.providerId)
    await page.reload()
    await expect(summary).toContainText('Account 0')
    await application.evaluate(() => { globalThis.usageLimited = true })
    await refreshUsage()
    await expect(meter.getByRole('status')).toHaveAccessibleName(/Account credits refresh failed/)
    await expect(summary.locator('[data-full-text]')).toHaveText('Account 0')
    assert.ok(await summary.evaluate(el => [el, ...el.querySelectorAll('span')]
      .filter(item => globalThis.getComputedStyle(item).visibility === 'visible').every(item =>
        item.scrollWidth <= item.clientWidth + 1 && item.scrollHeight <= item.clientHeight + 1)), 'Account balance must fit with the warning visible')
    await page.screenshot({ path: join(output, 'compact-account-warning.png') })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await application.evaluate(() => { globalThis.usageGate = Promise.withResolvers() })
    await page.evaluate(async id => {
      const api = globalThis.gale
      const provider = (await api.config.get()).providers.find(p => p.id === id)
      await api.config.saveModelProvider({ ...provider, baseUrl: 'https://api.deepseek.com/v1' })
    }, selected.providerId)
    await expect(meter).toHaveAttribute('aria-busy', 'true')
    await expect(summary).toHaveAccessibleName(/Loading/i)
    const spinning = (target = summary) => target.evaluate(el => el.getAnimations({ subtree: true }).some(a => a.playState === 'running' && a.effect.getTiming().iterations === Infinity))
    await expect.poll(spinning).toBe(true)
    await verifyLayout()
    await summary.click()
    const loadingCard = page.getByRole('dialog').filter({ hasText: 'Loading' })
    await expect.poll(() => spinning(loadingCard)).toBe(true)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect.poll(spinning).toBe(false)
    await expect.poll(() => spinning(loadingCard)).toBe(false)
    await page.keyboard.press('Escape')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await application.evaluate(() => { globalThis.usageGate.resolve(); delete globalThis.usageGate })
    await expect.poll(visibleSummary).toBe('￥ 110.00001')
    await expect.poll(spinning).toBe(false)
    await verifyLayout()
    await summary.click()
    await expect(details).toContainText('0.000001')
    await page.keyboard.press('Escape')
    const currencyCalls = await application.evaluate(() => globalThis.usageTestCalls)
    await page.evaluate(() => globalThis.gale.config.updateSettings({ sidebarWidth: 400, fontSize: 14 }))
    await expect.poll(visibleSummary).toBe('￥ 110.00001 · USD 0.000001')
    await page.evaluate(() => globalThis.gale.config.updateSettings({ sidebarWidth: 220, fontSize: 18 }))
    await expect.poll(visibleSummary).toBe('￥ 110.00001')
    assert.equal(await application.evaluate(() => globalThis.usageTestCalls), currencyCalls)
    await page.evaluate(async id => {
      const api = globalThis.gale
      const provider = (await api.config.get()).providers.find(p => p.id === id)
      await api.config.saveModelProvider({ ...provider, baseUrl: 'https://api.kimi.com/coding/v1' })
    }, selected.providerId)
    await page.reload()
    await expect(summary).toHaveAccessibleName(/87.88%/)
    for (const [sidebarWidth, fontSize] of [[220, 18], [220, 14], [400, 14]]) {
      await page.evaluate(settings => globalThis.gale.config.updateSettings(settings), { sidebarWidth, fontSize })
      await verifyLayout()
      await expect(arcs).toHaveCount(1)
    }
    await page.evaluate(async id => {
      const api = globalThis.gale
      const provider = (await api.config.get()).providers.find(p => p.id === id)
      await api.config.saveModelProvider({ ...provider, baseUrl: 'https://ark.cn-beijing.volces.com/api/plan' })
    }, selected.providerId)
    await expect(summary).toHaveAccessibleName(/75.32%.*70%.*57.48%/)
    await expect.poll(visibleSummary).toBe('￥ 18.56')
    const arkCalls = await application.evaluate(() => globalThis.usageTestCalls)
    await actions.screenshot({ path: join(output, 'volcengine-wide-plan.png') })
    await page.evaluate(() => globalThis.gale.config.updateSettings({ sidebarWidth: 220, fontSize: 18 }))
    await verifyLayout()
    await expect(arcs).toHaveCount(1)
    await actions.screenshot({ path: join(output, 'volcengine-narrow-plan.png') })
    await summary.click()
    await expect(details).toContainText('Volcengine Ark Agent Plan')
    await expect(details.getByRole('progressbar')).toHaveCount(3)
    await expect(details).toContainText('18.56')
    await expect(details).toContainText('57.48%')
    await expect(details).not.toContainText('AFP')
    await expect(details).not.toContainText('1d remaining')
    await page.screenshot({ path: join(output, 'volcengine-details.png') })
    await page.keyboard.press('Escape')
    await page.evaluate(() => globalThis.gale.config.updateSettings({ sidebarWidth: 400, fontSize: 14 }))
    await expect.poll(visibleSummary).toBe('￥ 18.56')
    assert.equal(await application.evaluate(() => globalThis.usageTestCalls), arkCalls)
    await page.evaluate(async id => {
      const api = globalThis.gale
      const provider = (await api.config.get()).providers.find(p => p.id === id)
      await api.config.saveModelProvider({ ...provider, usage: { ...provider.usage, volcengineShowBalance: false } })
    }, selected.providerId)
    await expect(summary).not.toHaveAccessibleName(/18.56/)
    await expect(arcs).toHaveCount(1)
    assert.deepEqual(errors, [])
    await closeElectronTestApplication(application)
    application = undefined
    const modelsPath = join(home, 'config/models.json')
    const models = JSON.parse(await readFile(modelsPath, 'utf8'))
    const provider = models.providers.find(item => item.id === selected.providerId)
    provider.base_url = 'https://tokenhub.tencentmaas.com/v1'
    delete provider.usage
    await writeFile(modelsPath, JSON.stringify(models))
    const legacy = join(home, 'db/plugins/usage-meter')
    await mkdir(legacy, { recursive: true })
    await writeFile(join(legacy, 'display.json'), '{damaged fixture')
    await writeFile(join(legacy, 'anas-installation.json'), JSON.stringify({ version: 0, enabled: false }))
    await writeFile(join(legacy, 'anas-settings.json'), JSON.stringify({ version: 0, values: { tencent_secret_id: 'retained-id', tencent_secret_key: 'retained-secret' } }))
    await writeFile(join(legacy, 'native-migration.json'), '{damaged marker')
    application = await launchApplication(home)
    const restarted = await application.firstWindow()
    await expect(restarted.locator('[data-agent-composer-input]')).toBeVisible()
    const native = await restarted.evaluate(async id => (await globalThis.gale.config.get()).providers.find(item => item.id === id), selected.providerId)
    assert.equal(native.usage.enabled, true)
    assert.equal(native.usage.glmQuery, 'balance')
    assert.equal(native.usage.tencentSecretId, '')
    assert.equal(native.usage.tencentSecretKey, '')
    assert.equal(native.usage.tencentShowBalance, true)
    assert.equal(await readFile(modelsPath, 'utf8'), JSON.stringify(models))
    await assert.rejects(readFile(join(legacy, 'models-before-native.json')), { code: 'ENOENT' })
    assert.equal((await restarted.evaluate(() => globalThis.gale.plugins.list())).some(plugin => plugin.id === 'usage-meter'), false)
    console.log('Legacy usage isolation passed: damaged plugin files do not affect startup or native defaults, and model configuration is not rewritten.')
    console.log('Native usage Electron checks passed: default/disabled switches, credentials save/cancel/masking, provider-scoped persistence, native quota, tooltip, layout and permission errors.')
  } finally {
    await closeElectronTestApplication(application)
    await rm(home, { recursive: true, force: true })
  }
}
module.exports = { verifyUsageMeter }
