import { describe, expect, it, vi } from 'vitest'
import { iconChoiceFromFields, type IconChoice } from './iconAppearance'
import { resolveModelListEndpoint } from './modelListEndpoint'
import { usageEndpoint } from './usageMeter'
import { findModelTemplate, findModelTemplateIcon, findModelTemplateWebsite, getModelTemplate, modelTemplateTree, modelTemplates, type ModelProviderTemplate, type ModelTemplateTreeNode } from './modelTemplates'

function automaticUrl({ protocol, baseUrl }: ModelProviderTemplate): string {
  return resolveModelListEndpoint({ protocol, baseUrl, modelListUrl: '' }).url
}

async function loadTemplates(templates: unknown[]) {
  vi.resetModules()
  vi.doMock('../../data/config/model-templates.json', () => ({ default: { version: 0, templates } }))
  try {
    return await import('./modelTemplates')
  } finally {
    vi.doUnmock('../../data/config/model-templates.json')
    vi.resetModules()
  }
}

describe('bundled model templates', () => {
  it('requires a root icon and inherits artwork and website independently across arbitrary groups', async () => {
    const template = { type: 'template', id: 'chat', label: 'Chat', config: {
      name: 'Sample', protocol: 'openai_chat_completions', base_url: 'https://api.sample.test/v1', model_list_url: ''
    } }
    const rootIcon = { type: 'icon', name: 'house' }
    const childIcon = { type: 'icon', name: 'brain', color: 'blue' }
    const root = { type: 'group', id: 'root', label: 'Root', website: 'https://sample.test/', children: [
      { type: 'group', id: 'child', label: 'Child', icon_choice: childIcon, children: [
        { type: 'group', id: 'plan', label: 'Plan', website_domains: ['sample.test'], children: [template] }
      ] },
      { ...template, id: 'direct', config: { ...template.config, base_url: 'https://other.sample.test/v1' } }
    ] }
    await expect(loadTemplates([root])).rejects.toThrow(/icon_choice/)
    const registry = await loadTemplates([{ ...root, icon_choice: rootIcon }])
    expect(registry.findModelTemplateIcon(template.config.base_url)).toEqual(childIcon)
    expect(registry.findModelTemplateIcon('https://other.sample.test/v1')).toEqual(rootIcon)
    expect(registry.findModelTemplateWebsite(template.config.base_url)).toBe(root.website)
  })

  it('uses the nearest declared artwork and site for each connection without repeating brand images', () => {
    const images = new Set<string>()
    function check(node: ModelTemplateTreeNode, icon?: IconChoice, website?: string): void {
      if (node.type === 'group') {
        if (node.iconChoice?.type === 'image') {
          expect(images.has(node.iconChoice.data), node.label).toBe(false)
          images.add(node.iconChoice.data)
        }
        for (const child of node.children) check(child, node.iconChoice ?? icon, node.website ?? website)
        return
      }
      const { template } = node
      expect(iconChoiceFromFields(template), template.templateId).toEqual(icon)
      expect(website, template.templateId).toMatch(/^https:\/\//)
      expect(findModelTemplateWebsite(template.baseUrl), template.templateId)
        .toBe(template.templateId.startsWith('local/') ? undefined : website)
    }
    for (const root of modelTemplateTree) {
      expect(root.type === 'group' && root.iconChoice, root.label).toBeTruthy()
      check(root)
    }
  })

  it('matches provider domains and subdomains but keeps unrelated hosts on shared platforms separate', () => {
    expect(findModelTemplateWebsite('https://deepseek.com')).toBe('https://platform.deepseek.com/')
    expect(findModelTemplateWebsite('https://new.api.deepseek.com/v2')).toBe('https://platform.deepseek.com/')
    expect(findModelTemplateWebsite(' https://API.DeepSeek.com:8443/v1/?a=1 ')).toBe('https://platform.deepseek.com/')
    expect(findModelTemplateWebsite('https://ollama.com/custom')).toBe('https://ollama.com/cloud')
    for (const url of [
      '', 'https://', 'http://localhost:11434/v1', 'http://127.0.0.1:8888', 'https://storage.googleapis.com',
      'https://notdeepseek.com', 'https://api.deepseek.com.example/v1', 'https://proxy.example/api.deepseek.com',
      'https://user@api.deepseek.com', 'https://another-site.vercel.sh', 'https://deepseek.com@proxy.example',
      'ftp://api.deepseek.com'
    ]) expect(findModelTemplateWebsite(url), url).toBeUndefined()
  })

  it('finds default artwork by API URL independent of the selected protocol', () => {
    const template = getModelTemplate('china/deepseek/anthropic')!
    expect(template).toBeDefined()
    expect(findModelTemplateIcon(` ${template.baseUrl}/// `)).toEqual({ type: 'image', data: template.iconData })
    expect(findModelTemplateIcon('https://unknown-provider.example/v1')).toBeUndefined()
    expect(findModelTemplateIcon('')).toBeUndefined()
    expect(findModelTemplateIcon('http://localhost:8080/v1', ' llama.cpp ')).toEqual({ type: 'image', data: getModelTemplate('local/llama-cpp/openai')?.iconData })
    expect(findModelTemplateIcon('http://LOCALHOST:8080/v1/', 'Strata')).toEqual({ type: 'image', data: getModelTemplate('local/strata/openai')?.iconData })
    expect(findModelTemplateIcon('http://localhost:8080', 'custom')).toBeUndefined()
    expect(findModelTemplateIcon('http://localhost:8000/v1')).toBeUndefined()
    for (const template of modelTemplates) {
      expect(findModelTemplateIcon(template.baseUrl, template.name)).toEqual({ type: 'image', data: template.iconData })
    }
  })

  it('recognizes both Beijing PAYG hosts across model protocols without changing the requested host', () => {
    for (const id of ['responses', 'openai', 'anthropic']) {
      const template = getModelTemplate(`china/alibaba-cloud/qianwen/payg-api/${id}`)!
      const baseUrl = template.baseUrl.replace('https://maas.', 'https://cn-beijing.maas.')
      expect(findModelTemplate(template.protocol, new URL(baseUrl))).toBe(template)
      expect(findModelTemplateIcon(baseUrl)).toEqual({ type: 'image', data: template.iconData })
      expect(automaticUrl({ ...template, baseUrl })).toBe('https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1/models')
    }
  })

  it('limits template and artwork matching to equivalent provider addresses', () => {
    const origin = 'https://cn-beijing.maas.qianwenaiapi.com'
    for (const baseUrl of [
      'https://us-east-1.maas.qianwenaiapi.com/apps/anthropic',
      'https://cn-beijing.maas.qianwenaiapi.com.example/apps/anthropic',
      'http://cn-beijing.maas.qianwenaiapi.com/apps/anthropic',
      'https://user@maas.qianwenaiapi.com/apps/anthropic',
      origin + ':8443/apps/anthropic', origin + '/apps/Anthropic', origin + '/apps/anthropic?tenant=one'
    ]) {
      expect(findModelTemplate('anthropic_messages', new URL(baseUrl)), baseUrl).toBeUndefined()
      expect(findModelTemplateIcon(baseUrl), baseUrl).toBeUndefined()
    }
    expect(findModelTemplateIcon('https://')).toBeUndefined()
  })

  it('keeps regional websites separate, including the international Agnes gateway on the Chinese domain', () => {
    expect(findModelTemplateWebsite('https://api.siliconflow.cn/v1')).toBe('https://www.siliconflow.cn/')
    expect(findModelTemplateWebsite('https://api.siliconflow.com/v1')).toBe('https://www.siliconflow.com/')
    expect(findModelTemplateWebsite('https://api.agnes-ai.cn/v1')).toBe('https://platform.agnes-ai.cn/')
    expect(findModelTemplateWebsite('https://apihub.agnes-ai.com/v1')).toBe('https://platform.agnes-ai.com/')
    expect(findModelTemplateWebsite('https://APIHUB.AGNES-AI.CN.:8443/v1')).toBe('https://platform.agnes-ai.com/')
    expect(findModelTemplateWebsite('https://apihub.agnes-ai.cn.example/v1')).toBeUndefined()
  })

  it('keeps the international Agnes alternate host for requests and resolves its original template', () => {
    for (const id of ['responses', 'openai', 'anthropic']) {
      const global = getModelTemplate(`singapore/agnes-ai/global/${id}`)!
      const china = getModelTemplate(`singapore/agnes-ai/china/${id}`)!
      const baseUrl = global.baseUrl.replace('agnes-ai.com', 'agnes-ai.cn')
      expect(findModelTemplate(global.protocol, new URL(baseUrl))).toBe(global)
      expect(findModelTemplate(china.protocol, new URL(china.baseUrl))).toBe(china)
      expect(findModelTemplateIcon(baseUrl)).toEqual(iconChoiceFromFields(global))
      expect(automaticUrl({ ...global, baseUrl })).toBe('https://apihub.agnes-ai.cn/v1/models')
    }
  })

  it('provides complete, uniquely identified connection presets', () => {
    expect(modelTemplates.length).toBeGreaterThan(0)
    expect(new Set(modelTemplates.map((template) => template.templateId)).size).toBe(modelTemplates.length)
    expect(modelTemplates.every((template) => (
      template.name.trim().length > 0
      && template.label.trim().length > 0
      && template.baseUrl.trim().length > 0
      && automaticUrl(template).length > 0
      && template.apiKey === ''
      && template.iconData?.startsWith('data:image/svg+xml;base64,')
      && typeof template.parameters === 'object'
    ))).toBe(true)
  })

  it('groups hosted services by country and keeps local servers separate', () => {
    expect(modelTemplateTree.map((node) => node.label)).toEqual([
      'Local',
      'China',
      'United States',
      'France',
      'Singapore',
      'Russia',
      'South Korea',
      'Canada'
    ])

    const unitedStates = modelTemplateTree.find((node) => node.id === 'united-states')
    expect(unitedStates).toMatchObject({ type: 'group', label: 'United States' })
    if (!unitedStates || unitedStates.type !== 'group') {
      throw new Error('Expected the United States template group.')
    }
    expect(unitedStates.children.map((node) => node.label)).toEqual([
      'OpenAI',
      'Anthropic',
      'Gemini',
      'xAI / Grok',
      'Groq',
      'OpenRouter',
      'Together AI',
      'Vercel AI Gateway',
      'Ollama Cloud',
      'NVIDIA NIM',
      'Synthetic',
      'NanoGPT',
      'Cerebras',
      'Fireworks AI'
    ])

    const france = modelTemplateTree.find((node) => node.id === 'france')
    expect(france).toMatchObject({ type: 'group', label: 'France' })
    if (!france || france.type !== 'group') throw new Error('Expected the France template group.')
    expect(france.children.map((node) => node.label)).toEqual(['Mistral'])

    const china = modelTemplateTree.find((node) => node.id === 'china')
    expect(china).toMatchObject({ type: 'group', label: 'China' })
    if (!china || china.type !== 'group') throw new Error('Expected the China template group.')
    expect(china.children.map((node) => node.label)).toEqual([
      'Alibaba Cloud',
      'Tencent',
      'DeepSeek',
      'MiniMax',
      'VolcEngine',
      'Kimi',
      'GLM',
      'MIMO',
      'StepFun',
      'LongCat',
      'SiliconFlow',
      'Ant Ling',
      'Baidu Qianfan'
    ])
  })

  it.each([
    {
      templateId: 'china/glm/responses',
      protocol: 'openai_responses',
      baseUrl: 'https://open.bigmodel.cn/api/v1',
      modelListUrl: 'https://open.bigmodel.cn/api/paas/v4/models',
    },
    {
      templateId: 'china/glm/openai',
      protocol: 'openai_chat_completions',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      modelListUrl: 'https://open.bigmodel.cn/api/paas/v4/models',
    },
    {
      templateId: 'united-states/openai/openai',
      protocol: 'openai_chat_completions',
      baseUrl: 'https://api.openai.com/v1',
      modelListUrl: 'https://api.openai.com/v1/models',
    },
    {
      templateId: 'united-states/anthropic/anthropic',
      protocol: 'anthropic_messages',
      baseUrl: 'https://api.anthropic.com',
      modelListUrl: 'https://api.anthropic.com/v1/models',
    },
    {
      templateId: 'united-states/anthropic/openai',
      protocol: 'openai_chat_completions',
      baseUrl: 'https://api.anthropic.com/v1',
      modelListUrl: 'https://api.anthropic.com/v1/models',
    },
    {
      templateId: 'united-states/gemini/openai',
      protocol: 'openai_chat_completions',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      modelListUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/models',
    },
    {
      templateId: 'united-states/xai/openai',
      protocol: 'openai_chat_completions',
      baseUrl: 'https://api.x.ai/v1',
      modelListUrl: 'https://api.x.ai/v1/language-models',
    },
    {
      templateId: 'france/mistral/openai',
      protocol: 'openai_chat_completions',
      baseUrl: 'https://api.mistral.ai/v1',
      modelListUrl: 'https://api.mistral.ai/v1/models',
    },
    {
      templateId: 'united-states/groq/openai',
      protocol: 'openai_chat_completions',
      baseUrl: 'https://api.groq.com/openai/v1',
      modelListUrl: 'https://api.groq.com/openai/v1/models',
    },
    {
      templateId: 'united-states/openrouter/anthropic',
      protocol: 'anthropic_messages',
      baseUrl: 'https://openrouter.ai/api',
      modelListUrl: 'https://openrouter.ai/api/v1/models',
    },
    {
      templateId: 'united-states/openrouter/openai',
      protocol: 'openai_chat_completions',
      baseUrl: 'https://openrouter.ai/api/v1',
      modelListUrl: 'https://openrouter.ai/api/v1/models',
    },
    {
      templateId: 'united-states/nvidia/openai',
      protocol: 'openai_chat_completions',
      baseUrl: 'https://integrate.api.nvidia.com/v1',
      modelListUrl: 'https://integrate.api.nvidia.com/v1/models',
    },
    {
      templateId: 'united-states/together-ai/openai',
      protocol: 'openai_chat_completions',
      baseUrl: 'https://api.together.ai/v1',
      modelListUrl: 'https://api.together.ai/v1/models',
    }
  ])('provides the official $templateId connection endpoint', ({ templateId, modelListUrl, ...expected }) => {
    const template = getModelTemplate(templateId)!
    expect(template).toMatchObject(expected)
    expect(automaticUrl(template)).toBe(modelListUrl)
  })

  it.each([
    ['local/lm-studio', 'http://localhost:1234/v1', 'http://localhost:1234/v1/models'],
    ['local/ollama', 'http://localhost:11434/v1', 'http://localhost:11434/v1/models'],
    ['local/llama-cpp', 'http://localhost:8080/v1', 'http://localhost:8080/v1/models'],
    ['local/vllm', 'http://localhost:8000/v1', 'http://localhost:8000/v1/models'],
    ['china/alibaba-cloud/bailian/payg-api', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'https://dashscope.aliyuncs.com/compatible-mode/v1/models'],
    ['china/alibaba-cloud/bailian/token-plan', 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/models'],
    ['china/deepseek', 'https://api.deepseek.com', 'https://api.deepseek.com/models'],
    ['china/minimax/payg-api', 'https://api.minimax.cn/v1', 'https://api.minimax.cn/v1/models'],
    ['china/volcengine/payg-api', 'https://ark.cn-beijing.volces.com/api/v3', 'https://ark.cn-beijing.volces.com/api/v3/models'],
    ['china/kimi/payg-api', 'https://api.moonshot.cn/v1', 'https://api.moonshot.cn/v1/models'],
    ['china/glm', 'https://open.bigmodel.cn/api/v1', 'https://open.bigmodel.cn/api/paas/v4/models'],
    ['china/mimo/payg-api', 'https://api.xiaomimimo.com/v1', 'https://api.xiaomimimo.com/v1/models'],
    ['china/tencent/tokenhub-guangzhou', 'https://tokenhub.tencentmaas.com/v1', 'https://tokenhub.tencentmaas.com/v1/models'],
    ['china/tencent/tokenhub-singapore', 'https://tokenhub-intl.tencentmaas.com/v1', 'https://tokenhub-intl.tencentmaas.com/v1/models'],
    ['china/tencent/token-plan-guangzhou', 'https://tokenhub.tencentmaas.com/plan/v3', 'https://tokenhub.tencentmaas.com/v1/models'],
    ['china/tencent/token-plan-singapore', 'https://tokenhub-intl.tencentmaas.com/plan/v3', 'https://tokenhub-intl.tencentmaas.com/v1/models'],
    ['united-states/openai', 'https://api.openai.com/v1', 'https://api.openai.com/v1/models'],
    ['united-states/xai', 'https://api.x.ai/v1', 'https://api.x.ai/v1/language-models'],
    ['united-states/groq', 'https://api.groq.com/openai/v1', 'https://api.groq.com/openai/v1/models'],
    ['united-states/openrouter', 'https://openrouter.ai/api/v1', 'https://openrouter.ai/api/v1/models'],
  ])('provides separate Responses and Chat Completions presets for %s', (providerPath, baseUrl, modelListUrl) => {
    const responses = getModelTemplate(`${providerPath}/responses`)
    const chat = getModelTemplate(`${providerPath}/openai`)
    expect(responses).toMatchObject({
      label: 'OpenAI Responses',
      protocol: 'openai_responses',
      baseUrl,
      parameters: {},
    })
    expect(automaticUrl(responses!)).toBe(modelListUrl)
    expect(chat).toMatchObject({
      label: 'OpenAI Chat Completions',
      protocol: 'openai_chat_completions',
      name: responses!.name,
    })
    expect(findModelTemplate('openai_responses', new URL(`${baseUrl}/`))?.templateId).toBe(responses!.templateId)
    expect(findModelTemplate('openai_chat_completions', new URL(chat!.baseUrl))?.templateId).toBe(chat!.templateId)
  })

  it.each([
    ['china/kimi/kimi-code', 'Kimi Code', 'https://api.kimi.com/coding', 'https://api.kimi.com/coding/v1/models'],
    ['china/kimi/kimi-code-global', 'Kimi Code (Global)', 'https://api.kimi.ai/coding', 'https://api.kimi.ai/coding/v1/models'],
    ['china/stepfun/payg-api', 'StepFun', 'https://api.stepfun.com', 'https://api.stepfun.com/v1/models'],
    ['china/stepfun/step-plan', 'StepFun (Step Plan)', 'https://api.stepfun.com/step_plan', 'https://api.stepfun.com/v1/models'],
  ])('uses the correct API root for each %s protocol', (path, name, root, modelListUrl) => {
    for (const [id, protocol, baseUrl] of [
      ['responses', 'openai_responses', `${root}/v1`],
      ['openai', 'openai_chat_completions', `${root}/v1`],
      ['anthropic', 'anthropic_messages', root],
    ] as const) {
      const templateId = `${path}/${id}`
      const template = getModelTemplate(templateId)
      expect(template).toMatchObject({ name, protocol, baseUrl })
      expect(automaticUrl(template!)).toBe(modelListUrl)
      expect(findModelTemplate(protocol, new URL(`${baseUrl}/`))?.templateId).toBe(templateId)
      expect(findModelTemplateIcon(baseUrl)).toEqual({ type: 'image', data: template?.iconData })
    }
  })

  it.each([
    ['mimo/token-plan-china', 'https://token-plan-cn.xiaomimimo.com', '/v1', '/anthropic'],
    ['mimo/token-plan-singapore', 'https://token-plan-sgp.xiaomimimo.com', '/v1', '/anthropic'],
    ['mimo/token-plan-europe', 'https://token-plan-ams.xiaomimimo.com', '/v1', '/anthropic'],
    ['volcengine/agent-plan', 'https://ark.cn-beijing.volces.com/api/plan', '/v3', ''],
    ['volcengine/coding-plan', 'https://ark.cn-beijing.volces.com/api/coding', '/v3', '']
  ])('keeps %s inference and discovery on the chosen plan', (path, root, openai, anthropic) => {
    for (const id of ['responses', 'openai', 'anthropic']) {
      const template = getModelTemplate(`china/${path}/${id}`)!
      expect(template.baseUrl).toBe(root + (id === 'anthropic' ? anthropic : openai))
      expect(automaticUrl(template)).toBe(path === 'volcengine/agent-plan'
        ? 'https://ark.cn-beijing.volcengineapi.com/?Action=ListArkAgentPlanModel&Version=2024-01-01'
        : root + openai + '/models')
      if (path.startsWith('mimo/')) {
        expect(usageEndpoint(template.baseUrl)).toMatchObject({ kind: 'plan', url: root + '/v1/platform/token_plan' })
      } else expect(usageEndpoint(template.baseUrl)).toMatchObject({ provider: 'volcengine', kind: path.endsWith('coding-plan') ? 'coding' : 'plan' })
      expect(template.usage?.enabled).toBe(true)
    }
  })

  it.each([
    ['payg-api', 'Qianwen AI', 'https://maas.qianwenaiapi.com'],
    ['token-plan', 'Qianwen AI Token Plan', 'https://token-plan.maas.qianwenaiapi.com']
  ])('keeps Qianwen AI %s protocols, catalog and artwork separate from Bailian', (group, name, origin) => {
    for (const [id, protocol, path] of [
      ['responses', 'openai_responses', '/compatible-mode/v1'],
      ['openai', 'openai_chat_completions', '/compatible-mode/v1'],
      ['anthropic', 'anthropic_messages', '/apps/anthropic']
    ] as const) {
      const baseUrl = origin + path
      const template = getModelTemplate(`china/alibaba-cloud/qianwen/${group}/${id}`)
      expect(template).toMatchObject({ name, protocol, baseUrl })
      expect(automaticUrl(template!)).toBe(origin + '/compatible-mode/v1/models')
      expect(findModelTemplate(protocol, new URL(baseUrl))).toBe(template)
      expect(findModelTemplateWebsite(baseUrl)).toBe('https://www.qianwenai.com/')
      const bailian = getModelTemplate(`china/alibaba-cloud/bailian/${group}/${id}`)!
      expect(findModelTemplateWebsite(bailian.baseUrl)).toBe('https://www.aliyun.com/product/bailian')
      expect(findModelTemplateIcon(baseUrl)).not.toEqual(findModelTemplateIcon(bailian.baseUrl))
    }
  })

  it('represents nested groups and templates with stable path IDs', () => {
    const china = modelTemplateTree.find((node) => node.id === 'china')
    if (!china || china.type !== 'group') throw new Error('Expected the China template group.')

    const cloud = china.children.find((node) => node.id === 'alibaba-cloud')
    if (!cloud || cloud.type !== 'group') throw new Error('Expected the Alibaba Cloud template group.')
    expect(cloud.children.map(node => node.label)).toEqual(['Bailian', 'Qianwen AI'])
    const bailian = cloud.children.find((node) => node.id === 'bailian')
    if (!bailian || bailian.type !== 'group') throw new Error('Expected the Bailian template group.')

    const tokenPlan = bailian.children.find((node) => node.id === 'token-plan')
    expect(tokenPlan).toMatchObject({ type: 'group', label: 'Token Plan' })
    if (!tokenPlan || tokenPlan.type !== 'group') throw new Error('Expected the Token Plan template group.')

    expect(tokenPlan.children.map((node) => node.label)).toEqual([
      'OpenAI Responses',
      'OpenAI Chat Completions',
      'Anthropic Messages'
    ])
    expect(getModelTemplate('china/alibaba-cloud/bailian/token-plan/openai')).toMatchObject({
      label: 'OpenAI Chat Completions',
      name: 'Bailian Token Plan',
      protocol: 'openai_chat_completions'
    })
    expect(getModelTemplate('china/alibaba-cloud/bailian/token-plan/anthropic')).toMatchObject({
      label: 'Anthropic Messages',
      name: 'Bailian Token Plan',
      protocol: 'anthropic_messages'
    })
  })

  it('keeps menu labels separate from created model names', () => {
    expect(getModelTemplate('united-states/anthropic/anthropic')).toMatchObject({
      label: 'Anthropic Messages',
      name: 'Anthropic',
    })
    expect(getModelTemplate('china/alibaba-cloud/bailian/payg-api/openai')).toMatchObject({
      label: 'OpenAI Chat Completions',
      name: 'Bailian',
      protocol: 'openai_chat_completions'
    })
    expect(getModelTemplate('china/alibaba-cloud/bailian/payg-api/anthropic')).toMatchObject({
      label: 'Anthropic Messages',
      name: 'Bailian',
    })
  })

  it('configures provider-level parameters only for the MiniMax OpenAI protocol', () => {
    expect(modelTemplates.filter((template) => Object.keys(template.parameters).length > 0)
      .map((template) => template.templateId))
      .toEqual(['china/minimax/payg-api/openai', 'china/minimax/m-plan/openai'])
    expect(getModelTemplate('china/minimax/payg-api/openai')).toMatchObject({
      parameters: { reasoning_split: true }
    })
    expect(getModelTemplate('china/minimax/payg-api/anthropic')).toMatchObject({
      parameters: {}
    })
  })

  it('groups local model servers under one nested menu', () => {
    const local = modelTemplateTree.find((node) => node.id === 'local')
    expect(local).toMatchObject({ type: 'group', label: 'Local' })
    if (!local || local.type !== 'group') throw new Error('Expected the Local template group.')

    expect(local.children.map((node) => node.label)).toEqual([
      'LM Studio', 'Ollama', 'llama.cpp', 'vLLM', 'Strata', 'Magnitude', 'Basalt', 'Colibri', 'oMLX', 'Splash', 'SGLang', 'ds4'
    ])
    expect(getModelTemplate('local/ollama/openai')).toMatchObject({
      name: 'Ollama',
      protocol: 'openai_chat_completions',
      baseUrl: 'http://localhost:11434/v1'
    })
    expect(getModelTemplate('local/llama-cpp/openai')).toMatchObject({
      name: 'llama.cpp',
      protocol: 'openai_chat_completions',
      baseUrl: 'http://localhost:8080/v1'
    })
  })

  it('follows local host and port changes and keeps cloud catalogs on the expected origin', () => {
    const localTemplates = modelTemplates.filter((template) => template.baseUrl.startsWith('http://localhost:'))
    const cloudTemplates = modelTemplates.filter((template) => !template.baseUrl.startsWith('http://localhost:'))

    expect(localTemplates).toHaveLength(35)
    for (const template of localTemplates) {
      const address = new URL(template.baseUrl)
      address.host = '192.168.1.4:8091'
      const prefix = template.name === 'Magnitude' ? '/inference' : ''
      expect(automaticUrl({ ...template, baseUrl: address.href })).toBe(`http://192.168.1.4:8091${prefix}/v1/models`)
    }
    for (const template of cloudTemplates) {
      const expectedOrigin = template.templateId.startsWith('china/volcengine/agent-plan/')
        ? 'https://ark.cn-beijing.volcengineapi.com'
        : new URL(template.baseUrl).origin
      expect(new URL(automaticUrl(template)).origin, template.templateId).toBe(expectedOrigin)
    }
  })

  it.each([
    ['local/strata', 'http://localhost:8080/v1', 'http://localhost:8080'],
    ['local/magnitude', 'http://localhost:10100/inference/v1', 'http://localhost:10100/inference/anthropic'],
    ['local/basalt', 'http://localhost:8080/v1', 'http://localhost:8080'],
    ['local/colibri', 'http://localhost:8000/v1', 'http://localhost:8000'],
    ['local/omlx', 'http://localhost:8000/v1', 'http://localhost:8000'],
    ['local/splash', 'http://localhost:8000/v1', 'http://localhost:8000'],
    ['local/sglang', 'http://localhost:30000/v1', 'http://localhost:30000'],
    ['local/ds4', 'http://localhost:8000/v1', 'http://localhost:8000'],
    ['china/longcat', 'https://api.longcat.chat/openai/v1', 'https://api.longcat.chat/anthropic'],
    ['china/siliconflow/china', 'https://api.siliconflow.cn/v1', 'https://api.siliconflow.cn'],
    ['china/siliconflow/global', 'https://api.siliconflow.com/v1', 'https://api.siliconflow.com'],
    ['singapore/agnes-ai/global', 'https://apihub.agnes-ai.com/v1', 'https://apihub.agnes-ai.com'],
    ['singapore/agnes-ai/china', 'https://api.agnes-ai.cn/v1', 'https://api.agnes-ai.cn'],
    ['china/ant-ling', 'https://api.ant-ling.com/v1', 'https://api.ant-ling.com/anthropic'],
    ['china/qianfan/payg-api', 'https://qianfan.baidubce.com/v2', 'https://qianfan.baidubce.com/anthropic'],
    ['china/qianfan/token-plan-personal', 'https://qianfan.baidubce.com/v2/tokenplan/personal', 'https://qianfan.baidubce.com/anthropic/tokenplan/personal'],
    ['china/qianfan/token-plan-team', 'https://qianfan.baidubce.com/v2/tokenplan/team', 'https://qianfan.baidubce.com/anthropic/tokenplan/team'],
    ['united-states/vercel', 'https://ai-gateway.vercel.sh/v1', 'https://ai-gateway.vercel.sh'],
    ['united-states/ollama-cloud', 'https://ollama.com/v1', 'https://ollama.com'],
    ['united-states/synthetic', 'https://api.synthetic.new/openai/v1', 'https://api.synthetic.new/anthropic']
  ])('connects %s to the matching protocol and catalog', (path, openai, anthropic) => {
    const catalog = openai + '/models' + (path === 'united-states/vercel' ? '?type=language' : '')
    const protocols = ['openai', 'anthropic']
    if (!/colibri|siliconflow|ant-ling|synthetic/.test(path)) protocols.push('responses')
    const presets = modelTemplates.filter(t => t.templateId.startsWith(path + '/'))
    expect(presets.map(preset => preset.templateId.split('/').at(-1)).sort()).toEqual(protocols.sort())
    for (const template of presets) {
      expect(template.baseUrl).toBe(template.protocol === 'anthropic_messages' ? anthropic : openai)
      expect(automaticUrl(template)).toBe(catalog)
    }
  })

  it.each([
    ['singapore/zenmux/payg-api', 'zenmux.ai/api/v1', 'zenmux.ai/api/anthropic', true],
    ['singapore/zenmux/builder-plan', 'zenmux.ai/api/v1', 'zenmux.ai/api/anthropic', true],
    ['singapore/sea-lion', 'api.sea-lion.ai/v1', '', false],
    ['russia/cloud-ru', 'foundation-models.api.cloud.ru/v1', 'foundation-models.api.cloud.ru', false],
    ['russia/polza', 'polza.ai/api/v1', 'polza.ai/api', true],
    ['russia/proxyapi', 'api.proxyapi.ru/v1', 'api.proxyapi.ru', true],
    ['united-states/nanogpt/payg-api', 'api.nano-gpt.com/api/v1', 'api.nano-gpt.com/api', true],
    ['united-states/nanogpt/pro', 'api.nano-gpt.com/api/subscription/v1', '', false],
    ['united-states/cerebras', 'api.cerebras.ai/v1', '', false],
    ['united-states/fireworks/payg-api', 'api.fireworks.ai/inference/v1', 'api.fireworks.ai/inference', true],
    ['united-states/fireworks/fire-pass', 'api.fireworks.ai/inference/v1', 'api.fireworks.ai/inference', false],
    ['south-korea/upstage', 'api.upstage.ai/v1', '', true],
    ['canada/cohere', 'api.cohere.com/compatibility/v1', '', false]
  ] as const)('resolves supported protocols, discovery and ordinary-key usage for %s', (path, openai, anthropic, responses) => {
    const templates = modelTemplates.filter(t => t.templateId.startsWith(path + '/'))
    const expected = ['openai_chat_completions']
    if (responses) expected.push('openai_responses')
    if (anthropic) expected.push('anthropic_messages')
    expect(templates.map(t => t.protocol).sort()).toEqual(expected.sort())
    for (const preset of templates) {
      const messages = preset.protocol === 'anthropic_messages'
      expect(preset.baseUrl).toBe('https://' + (messages ? anthropic : openai))
      let catalog = openai + '/models'
      if (path === 'canada/cohere') catalog = 'api.cohere.com/v1/models?endpoint=chat&page_size=1000'
      if (path === 'russia/polza') catalog += '?type=chat'
      if (messages && path.startsWith('singapore/zenmux/')) catalog = 'zenmux.ai/api/anthropic/v1/models'
      expect(automaticUrl(preset)).toBe('https://' + catalog)
      expect(preset.usage?.enabled).toBe(/polza|nanogpt/.test(path))
    }
  })

  it('finds a template by protocol and normalized Base URL', () => {
    expect(findModelTemplate(
      'anthropic_messages',
      new URL('https://TOKEN-PLAN.CN-BEIJING.MAAS.ALIYUNCS.COM:443/apps/anthropic/')
    )?.name).toBe('Bailian Token Plan')
    expect(findModelTemplate('openai_chat_completions', new URL('https://custom.example.com/v1'))).toBeUndefined()
  })
})
