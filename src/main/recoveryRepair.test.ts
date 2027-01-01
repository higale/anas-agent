import { writeProjectFixture, readProjectFixture } from '../test/projectDirectories'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import settings from '../../data/config/settings.json'
import subagents from '../../data/config/subagents.json'
import models from '../../data/config/models.json'
import tools from '../../data/config/tools.json'
import capabilities from '../../data/config/capabilities.json'
import { DEFAULT_WORKSPACE_PROJECT_ID } from '@shared/types'
import { resettableConfigFiles } from '@shared/recovery'
import { defaultCapabilities, mcpToolAllowed } from '@shared/agentCapabilities'
import { normalizeModelProvider } from './config/modelConfigMapper'
import { inspectRecoveryRepair, recoverStartupConfiguration, repairDocument, repairRecoveryData } from './recoveryRepair'
import { preserveRecoveryData } from './recoveryData'
import { AgentStorage } from './agent/agentStorage'
import { readInputHistoryStoreFile } from './inputHistoryStore'
import { parseProjectStore } from './projectStore'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))) })
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'anas-field-repair-')))
  roots.push(root)
  const data = join(root, 'data')
  await mkdir(join(data, 'config'), { recursive: true })
  await mkdir(join(data, 'db'))
  for (const file of ['capabilities.json', 'settings.json', 'subagents.json', 'experts.json', 'models.json', 'mcps.json', 'tools.json', 'skills.json', 'plugins.json']) {
    await writeFile(join(data, 'config', file), await readFile(join(process.cwd(), 'data/config', file)))
  }
  return { root, data }
}

function providerFixture() {
  return {
    id: 'provider-1', name: 'Keep provider', protocol: 'openai_chat_completions',
    base_url: 'https://example.test/v1', model_list_url: '', api_key: 'keep-key', parameters: { temperature: 0.3 },
    models: [{ ...structuredClone(models.model_defaults), id: 'model-1', display_name: 'Keep model', model: 'example' }]
  }
}

describe('automatic configuration recovery before startup', () => {
  it.each([true, false])('keeps project MCP choices when an unreadable copy shares a key (copy first: %s)', async first => {
    const { root, data } = await fixture()
    const path = join(data, 'config/mcps.json')
    const server = { id: 'remote', key: 'aaaaaaaaaaaa', enabled: true, type: 'http', url: 'https://example.test/mcp' }
    const copy = { ...server, id: 'bad id' }
    const original = JSON.stringify({ version: 0, mcp_servers: first ? [copy, server] : [server, copy] })
    await writeFile(path, original)
    const saved = await recoverStartupConfiguration(data, join(root, 'saved'))
    expect(await readFile(join(saved!, 'config/mcps.json'), 'utf8')).toBe(original)
    const { mcp_servers: servers } = JSON.parse(await readFile(path, 'utf8'))
    for (const [defaultMode, mode] of [['all', 'off'], ['selected', 'all']] as const) {
      const mcp = { defaultMode, servers: [{ id: server.key, mode, tools: [] }] }
      expect(mcpToolAllowed({ ...defaultCapabilities, mcp }, servers[0].key, 'mcp__remote__lookup')).toBe(mode === 'all')
    }
    expect(servers).toEqual([server])
    expect(await recoverStartupConfiguration(data, join(root, 'saved'))).toBeUndefined()
  })

  it('isolates invalid model presets and expert modes without losing unrelated entries or valid defaults', async () => {
    const { root, data } = await fixture()
    const preset = { id: 'keep', name: 'Normal', parameters: { temperature: 0 } }
    const second = { id: 'another', name: 'Detailed', parameters: { custom: false } }
    const provider = providerFixture()
    const model = { ...provider.models[0], parameter_preset_mode: 'custom', default_parameter_preset_id: 'keep',
      parameter_presets: [{ ...preset, parameters: 7 }, preset, null, { ...second, name: ' Normal ' }, second, { ...second, name: 'Duplicate' }] }
    const broken = { ...model, id: 'other', default_parameter_preset_id: 'removed',
      parameter_presets: [second, { id: 'removed', name: '', parameters: {} }] }
    const rawProvider = { ...provider, models: [model, broken] }
    expect(() => normalizeModelProvider(JSON.parse(JSON.stringify(rawProvider)), 0)).toThrow('parameters')
    const packages = ['aaaaaaaaaaaa', 'bbbbbbbbbbbb', 'cccccccccccc'].map(key => ({
      key, source_id: 'user', relative_path: key, skill_sources: [], tool_sources: []
    }))
    const experts = { version: 0, order: ['aaaaaaaaaaaa'], disabled: ['bbbbbbbbbbbb'], packages,
      default_modes: { aaaaaaaaaaaa: 'always', bbbbbbbbbbbb: 'broken', cccccccccccc: 'retain', invalid: 'always' } }
    const documents = { 'models.json': { version: 0, providers: [rawProvider] }, 'experts.json': experts }
    for (const [name, value] of Object.entries(documents)) await writeFile(join(data, 'config', name), JSON.stringify(value))
    const saved = await recoverStartupConfiguration(data, join(root, 'saved'))
    for (const [name, value] of Object.entries(documents)) expect(JSON.parse(await readFile(join(saved!, 'config', name), 'utf8'))).toEqual(value)
    const [savedProvider] = JSON.parse(await readFile(join(data, 'config/models.json'), 'utf8')).providers
    const [kept, cleared] = normalizeModelProvider(savedProvider, 0).models
    expect(kept.parameterPresets).toEqual([preset, second])
    expect(kept.defaultParameterPresetId).toBe('keep')
    expect(cleared.parameterPresets).toEqual([second])
    expect(cleared.defaultParameterPresetId).toBeUndefined()
    expect(JSON.parse(await readFile(join(data, 'config/experts.json'), 'utf8'))).toEqual({
      ...experts, default_modes: { aaaaaaaaaaaa: 'always', cccccccccccc: 'retain' }
    })
    expect(await recoverStartupConfiguration(data, join(root, 'saved'))).toBeUndefined()
  })

  it('removes only a leading UTF-8 BOM from valid configuration and preserves the exact originals', async () => {
    const { root, data } = await fixture()
    const modelText = JSON.stringify({ version: 0, providers: [providerFixture()] }, null, 4) + '\r\n'
    const settingsText = '{"version":0,"sidebar_visible":false,"log_retention_days":0}'
    const originals = new Map<string, string>()
    for (const name of resettableConfigFiles) {
      const path = join(data, 'config', name)
      const text = name === 'models.json' ? modelText : name === 'settings.json' ? settingsText : await readFile(path, 'utf8')
      originals.set(name, text)
      await writeFile(path, '\uFEFF' + text)
    }
    const saved = await recoverStartupConfiguration(data, join(root, 'saved'))
    for (const [name, text] of originals) {
      expect(await readFile(join(saved!, 'config', name), 'utf8')).toBe('\uFEFF' + text)
      expect(await readFile(join(data, 'config', name), 'utf8')).toBe(text)
    }
    expect(await recoverStartupConfiguration(data, join(root, 'saved'))).toBeUndefined()
  })

  it('checks document versions and repairs individual fields after decoding a BOM', async () => {
    const { root, data } = await fixture()
    const settingsPath = join(data, 'config/settings.json')
    const modelsPath = join(data, 'config/models.json')
    const differentVersion = '\uFEFF{"version":99,"providers":[]}'
    await writeFile(modelsPath, differentVersion)
    await writeFile(settingsPath, '\uFEFF{"version":0,"theme":"dark","sidebar_visible":true,"log_retention_days":"bad"}')
    const saved = await recoverStartupConfiguration(data, join(root, 'saved'))
    expect(await readdir(join(saved!, 'config'))).toEqual(['settings.json'])
    expect(await readFile(modelsPath, 'utf8')).toBe(differentVersion)
    expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toMatchObject({ theme: 'dark', log_retention_days: settings.log_retention_days })
  })

  it('retains remote MCP registrations when unused process launch fields are malformed', async () => {
    const { root, data } = await fixture()
    const path = join(data, 'config/mcps.json')
    const server = { id: 'remote', key: 'aaaaaaaaaaaa', enabled: true, type: 'http', url: 'https://example.test/mcp',
      http_headers: { Authorization: 'fixture' }, disabled_tools: ['keep'] }
    const servers = [{ ...server, args: [42] }, { ...server, id: 'env', key: 'bbbbbbbbbbbb', type: 'sse', env: { keep: 'ok', bad: 0 } },
      { ...server, id: 'cwd', key: 'cccccccccccc', working_dir: 42 }]
    const original = JSON.stringify({ version: 0, mcp_servers: servers })
    await writeFile(path, original)
    const saved = await recoverStartupConfiguration(data, join(root, 'saved'))
    expect(await readFile(join(saved!, 'config/mcps.json'), 'utf8')).toBe(original)
    expect(JSON.parse(await readFile(path, 'utf8')).mcp_servers).toEqual([
      { ...servers[0], args: [] }, { ...servers[1], env: { keep: 'ok' } }, { ...servers[2], working_dir: '' }
    ])
    expect(await recoverStartupConfiguration(data, join(root, 'saved'))).toBeUndefined()
  })

  it('leaves optional fields, false, zero, empty lists and a temporarily missing default alone', async () => {
    const { root, data } = await fixture()
    const path = join(data, 'config/settings.json')
    const original = JSON.stringify({ version: 0, default_model_id: 'missing', log_retention_days: 0, show_model_rounds: false })
    await writeFile(path, original)
    await rm(join(data, 'config/skills.json'))
    expect(await recoverStartupConfiguration(data, join(root, 'saved'))).toBeUndefined()
    expect(await readFile(path, 'utf8')).toBe(original)
    expect(await readdir(root)).toEqual(['data'])
    await expect(readFile(join(data, 'config/skills.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('restores only invalid preferences, including nested fields, and keeps the original bytes outside the profile', async () => {
    const { root, data } = await fixture()
    const path = join(data, 'config/settings.json')
    const original = JSON.stringify({
      version: 0, default_model_id: 42, memory_mode: 'invalid', running_process_display: 'bad',
      theme: 'dark', sidebar_visible: false, log_retention_days: 0,
      profile: { assistant: { name: '   ', role: 'Keep role' }, user: { preferred_name: 'Keep name' } },
      environment_context: { current_date: 'false', bundled_rg: false },
      search_tools: { baidu_search: { enabled: false, api_key: 'test-key' }, firecrawl_search: { api_key: 42 } }
    })
    await writeFile(path, original)
    const saved = await recoverStartupConfiguration(data, join(root, 'saved'))
    expect(await readdir(join(saved!, 'config'))).toEqual(['settings.json'])
    expect(await readFile(join(saved!, 'config/settings.json'), 'utf8')).toBe(original)
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({
      default_model_id: null, memory_mode: settings.memory_mode, running_process_display: settings.running_process_display,
      theme: 'dark', sidebar_visible: false, log_retention_days: 0,
      profile: { assistant: { name: settings.profile.assistant.name, role: 'Keep role' }, user: { preferred_name: 'Keep name' } },
      environment_context: { current_date: settings.environment_context.current_date, bundled_rg: false },
      search_tools: { baidu_search: { enabled: false, api_key: 'test-key' }, firecrawl_search: { enabled: false } }
    })
    expect(await recoverStartupConfiguration(data, join(root, 'saved'))).toBeUndefined()
  })

  it('isolates damaged entries without losing valid models, credentials, platform settings or disabled resources', async () => {
    const { root, data } = await fixture()
    const provider = providerFixture()
    const model = provider.models[0]
    const custom = { ...model, id: 'another', max_context_tokens: 8192, max_output_tokens: 1024,
      parameter_preset_mode: 'custom', default_parameter_preset_id: 'my-preset',
      parameter_presets: [{ id: 'my-preset', name: 'Custom', parameters: { temperature: 0.4 } }] }
    const args = { $platform: { darwin: ['one'], win32: ['two'] } }
    const server = { id: 'keep', type: 'stdio', command: 'test', enabled: false, args }
    const damaged = {
      'models.json': { version: 0, providers: [null, { ...provider, models: [
        null, { ...model, stream: 7, default_parameter_preset_id: 'removed' }, { ...custom, image_limits: false }, model
      ] }, { id: 'broken' }] },
      'mcps.json': { version: 0, mcp_servers: [server, null, { id: 'bad id' }, { ...server, id: 'second', enabled: 'false', tool_timeout_sec: -1 }] },
      'tools.json': { version: 1, order: ['keep', 0], disabled_tools: ['x', false], sources: [] },
      'skills.json': { version: 1, sources: [], disabled_skills: [42, 'disabled'] },
      'experts.json': { version: 0, packages: [], disabled: ['alpha'], order: 1 },
      'subagents.json': { version: 1, packages: [], disabled: ['beta'], order: 1 },
      'plugins.json': { version: 0, plugins: [{ id: 'keep', enabled: false }, null] }
    }
    const read = async (name: string) => JSON.parse(await readFile(join(data, 'config', name + '.json'), 'utf8'))
    for (const [name, value] of Object.entries(damaged)) await writeFile(join(data, 'config', name), JSON.stringify(value))
    const saved = await recoverStartupConfiguration(data, join(root, 'saved'))
    for (const [name, value] of Object.entries(damaged)) expect(JSON.parse(await readFile(join(saved!, 'config', name), 'utf8'))).toEqual(value)
    expect(await read('models')).toEqual({ version: 0, providers: [{ ...provider, models: [model, custom] }] })
    expect((await read('mcps')).mcp_servers).toEqual([server, { ...server, id: 'second', tool_timeout_sec: 60 }])
    expect(await read('tools')).toMatchObject({ order: ['keep'], disabled_tools: ['x'] })
    expect(await read('skills')).toMatchObject({ disabled_skills: ['disabled'] })
    expect(await read('experts')).toMatchObject({ order: [], disabled: ['alpha'] })
    expect(await read('subagents')).toMatchObject({ order: [], disabled: ['beta'] })
    expect(await read('plugins')).toMatchObject({ plugins: [{ id: 'keep', enabled: false }] })
    expect(await recoverStartupConfiguration(data, join(root, 'saved'))).toBeUndefined()
  })

  it('leaves an interrupted edit and a separately versioned document for their owners', async () => {
    const { root, data } = await fixture()
    const path = join(data, 'config/tools.json')
    await writeFile(path, '{')
    await writeFile(path + '.edit', 'pending')
    await writeFile(join(data, 'config/settings.json'), '{"version":99}')
    expect(await recoverStartupConfiguration(data, join(root, 'saved'))).toBeUndefined()
    expect(await readFile(path, 'utf8')).toBe('{')
    expect(await readFile(join(data, 'config/settings.json'), 'utf8')).toBe('{"version":99}')
  })

  it('preserves all unparseable originals before replacing them and never tries to reset databases or history', async () => {
    const { root, data } = await fixture()
    for (const file of resettableConfigFiles) await writeFile(join(data, 'config', file), '{')
    await writeFile(join(data, 'db/input_history.json'), 'damaged history')
    await expect(recoverStartupConfiguration(data, join(data, 'inside'))).rejects.toThrow('outside')
    for (const file of resettableConfigFiles) expect(await readFile(join(data, 'config', file), 'utf8')).toBe('{')
    const saved = await recoverStartupConfiguration(data, join(root, 'saved'))
    for (const file of resettableConfigFiles) {
      expect(await readFile(join(saved!, 'config', file), 'utf8')).toBe('{')
      const current = JSON.parse(await readFile(join(data, 'config', file), 'utf8'))
      expect(current.version).toBe(JSON.parse(await readFile(join('data/config', file), 'utf8')).version)
    }
    expect(await readFile(join(data, 'db/input_history.json'), 'utf8')).toBe('damaged history')
    expect(await recoverStartupConfiguration(data, join(root, 'saved'))).toBeUndefined()
  })
})

describe('field-level recovery', () => {
  it.each([
    { limits: { max_pixels: -2, min_short_side: 64 }, kept: { min_short_side: 64 } },
    { limits: { max_pixels: 16000000, min_short_side: 4000, max_long_side: 2000 }, kept: { max_pixels: 16000000 } },
    { limits: { max_long_side: 0, min_short_side: 512 }, kept: { min_short_side: 512 } }
  ])('preserves independent provider parameters and image limits after repairing $limits', ({ limits, kept }) => {
    const provider = providerFixture()
    const model = { ...provider.models[0], image_limits: { max_count: 0, ...limits, max_bytes: 1234 } }
    const damaged = { ...provider, models: [model], parameters: { temperature: 0.3, model: 'reserved' } }
    const repaired = repairDocument('models.json', { version: 0, providers: [damaged] })
    expect(repaired.value.providers).toEqual([{ ...provider, models: [{ ...model, image_limits: { max_count: 0, ...kept, max_bytes: 1234 } }] }])
    expect(repairDocument('models.json', repaired.value).fields).toEqual([])
  })

  it('can inspect and explicitly repair a BOM without losing providers or rewriting other bytes', async () => {
    const { data } = await fixture()
    const path = join(data, 'config/models.json')
    const text = JSON.stringify({ version: 0, providers: [providerFixture()] })
    await writeFile(path, '\uFEFF' + text)
    const plan = await inspectRecoveryRepair(data)
    expect(plan.candidates.find(entry => entry.file === 'models.json')?.after).toBe(text)
    expect(await readFile(path, 'utf8')).toBe('\uFEFF' + text)
    const result = await repairRecoveryData(data, 'models.json', async () => 'preserved')
    expect(result.unresolved).toEqual([])
    expect(await readFile(path, 'utf8')).toBe(text)
  })

  it('keeps a damaged process definition editable without running a changed command line', () => {
    const server = { id: 'local', type: 'stdio', command: 'node', enabled: true, args: ['server.js', 42], env: { port: '1000' } }
    const remote = { id: 'remote', type: 'http', url: 'https://example.test', enabled: true }
    const repaired = repairDocument('mcps.json', { version: 0, mcp_servers: [server, { ...remote, command: 42 }] })
    expect(repaired.value.mcp_servers).toEqual([{ ...server, enabled: false, args: [] }, { ...remote, command: '' }])
  })

  it('keeps stdio enabled if all supported launch values survive a platform key repair', () => {
    const server = { id: 'local', type: 'stdio', command: 'node', enabled: true, args: { $platform: { default: ['serve.js'], invalid: 3 } } }
    const repaired = repairDocument('mcps.json', { version: 0, mcp_servers: [server] })
    expect(repaired.value.mcp_servers).toEqual([{ ...server, args: { $platform: { default: ['serve.js'] } } }])
  })

  it('recovers MCP values by platform, without shifting positional arguments or dropping valid environment variables', () => {
    const server = { id: 'local', type: 'stdio', command: 'node', enabled: false,
      args: { $platform: { win32: ['--file', 42, 'other'], darwin: ['serve'] } },
      working_dir: { $platform: { win32: 'bad\0path', default: 'keep' } },
      env: { $platform: { win32: { '': 'bad', keep: 'ok', bad: 7 }, darwin: { other: 'value' }, invalid: {} } } }
    const repaired = repairDocument('mcps.json', { version: 0, mcp_servers: [server] })
    expect(repaired.value.mcp_servers).toEqual([{ ...server,
      args: { $platform: { win32: [], darwin: ['serve'] } },
      working_dir: { $platform: { win32: '', default: 'keep' } },
      env: { $platform: { win32: { keep: 'ok' }, darwin: { other: 'value' } } } }])
    expect(repairDocument('mcps.json', repaired.value).fields).toEqual([])
  })

  it('repairs expert MCP registrations without discarding package selections or valid identities', () => {
    const raw = { version: 0, order: ['aaaaaaaaaaaa'], disabled: [], external_directories: [], packages: [{ key: 'aaaaaaaaaaaa', source_id: 'user', relative_path: 'reader', skill_sources: [], tool_sources: [],
      settings: { capabilities, mcp_servers: [{ key: 'bbbbbbbbbbbb', id: 'local' }, { key: 'invalid', id: 'bad' }, { key: 'cccccccccccc', id: 'remote' }] } }] }
    const original = structuredClone(raw)
    const result = repairDocument('experts.json', raw)
    expect(result.value.packages).toEqual([{ ...raw.packages[0], settings: { capabilities,
      mcp_servers: [{ key: 'bbbbbbbbbbbb', id: 'local' }, { key: 'cccccccccccc', id: 'remote' }] } }])
    expect(result.fields).toHaveLength(1)
    expect(repairDocument('experts.json', result.value).fields).toEqual([])
    expect(raw).toEqual(original)
  })
  it('repairs search fields independently without enabling anonymous access or losing valid references', () => {
    const search_tools = {
      firecrawl_search: { enabled: true, api_key: 42 },
      baidu_search: { enabled: 'no', api_key: '${SEARCH_KEY}' },
      exa_search: { enabled: false, api_key: '' },
      searxng_search: { enabled: true, base_url: 'https://example.org', extra: true },
      tavily_search: null, unknown_search: { enabled: true }
    }
    const result = repairDocument('settings.json', { ...settings, search_tools })
    expect(result.value.search_tools).toEqual({
      firecrawl_search: { enabled: false },
      baidu_search: { enabled: false, api_key: '${SEARCH_KEY}' },
      exa_search: search_tools.exa_search,
      searxng_search: { enabled: true, base_url: 'https://example.org' },
      tavily_search: { enabled: false }
    })
    expect(result.fields).toContain('settings.json: search_tools.firecrawl_search.api_key')
    expect(repairDocument('settings.json', result.value).fields).toEqual([])
    expect(repairDocument('settings.json', settings).value).not.toHaveProperty('search_tools')
    const broken = repairDocument('settings.json', { ...settings, search_tools: [] })
    expect(broken.value.search_tools).toEqual({ firecrawl_search: { enabled: false }, anysearch_search: { enabled: false } })
  })

  it('repairs only damaged inline avatar metadata, retaining vector bytes and unrelated settings', () => {
    const data = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4='
    const raw = { ...structuredClone(settings), profile: { ...settings.profile, assistant: {
      ...settings.profile.assistant, icon_choice: { type: 'image', data, svg_transform: { crop: {}, rotation: 45 } }
    } } }
    const original = structuredClone(raw)
    const result = repairDocument('settings.json', raw)
    expect(result.value).toEqual({ ...raw, profile: { ...raw.profile, assistant: { ...raw.profile.assistant, icon_choice: { type: 'image', data } } } })
    expect(result.fields).toEqual(['settings.json: profile.assistant.icon_choice'])
    expect(repairDocument('settings.json', result.value).fields).toEqual([])
    expect(raw).toEqual(original)
  })
  it.each(['models.json', 'projects.json'])('repairs only damaged SVG transforms in %s and retains vector content', file => {
    const data = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4='
    const svg_transform = { crop: { x: 0, y: -50, width: 100, height: 200 }, rotation: 0 }
    const icon_choice = { type: 'image', data, svg_transform }
    const item = file === 'models.json' ? { ...providerFixture(), icon_choice }
      : { id: DEFAULT_WORKSPACE_PROJECT_ID, name: 'Keep', pinned: false, collapsed: false,
        createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-02T00:00:00Z', sourceFolders: [],
        prompt: '', coding_mode: false, capabilities: structuredClone(capabilities), icon_choice }
    const key = file === 'models.json' ? 'providers' : 'projects'
    const valid = { version: 0, [key]: [item] }
    expect(repairDocument(file, valid).fields).toEqual([])
    const damaged = { version: 0, [key]: [{ ...item, icon_choice: { ...icon_choice, svg_transform: { ...svg_transform, rotation: 45 } } }] }
    const before = structuredClone(damaged)
    const restored = { ...item, icon_choice: { type: 'image', data } }
    const result = repairDocument(file, damaged)
    expect(result.value).toEqual({ version: 0, [key]: [restored] })
    expect(result.fields).toEqual([`${file}: ${key}[0].icon_choice`])
    expect(damaged).toEqual(before)
  })

  it.each([null, undefined, { type: 'image', path: '/pictures/avatar.svg' }, { type: 'emoji', emoji: '🍍' },
    { type: 'icon', name: 'heart', color: 'red' }, { type: 'icon', name: 'pineapple' }, { type: 'default' }
  ])('keeps a valid or absent avatar request while repairing another setting: %j', request => {
    const assistant: Record<string, unknown> = { ...settings.profile.assistant }
    if (request === undefined) delete assistant.new_avatar
    else assistant.new_avatar = request
    const raw = { ...structuredClone(settings), font_size: -1, profile: { ...settings.profile, assistant } }
    const before = structuredClone(raw)
    const result = repairDocument('settings.json', raw)
    expect(result.value).toEqual({ ...raw, font_size: settings.font_size })
    expect(result.fields).toEqual(['settings.json: settings.font_size'])
    expect(repairDocument('settings.json', result.value).fields).toEqual([])
    expect(raw).toEqual(before)
  })

  it.each(['bad request', [], 1, { type: 'image', path: '' }, { type: 'emoji', emoji: 'bad' },
    { type: 'icon', name: 'missing' }, { type: 'icon', name: 'heart', color: 'missing' }
  ])('clears only a malformed current avatar request: %j', request => {
    const raw = { ...structuredClone(settings), profile: { ...settings.profile,
      assistant: { ...settings.profile.assistant, new_avatar: request } } }
    const before = structuredClone(raw)
    const result = repairDocument('settings.json', raw)
    expect(result.value).toEqual(settings)
    expect(result.fields).toEqual(['settings.json: profile.assistant.new_avatar'])
    expect(repairDocument('settings.json', result.value).fields).toEqual([])
    expect(raw).toEqual(before)
  })

  it.each([
    [{ type: 'icon', name: 'bad' }, undefined],
    [{ type: 'emoji', emoji: 'bad value' }, undefined],
    [{ type: 'icon', name: 'heart', color: 'bad' }, { type: 'icon', name: 'heart' }]
  ])('repairs invalid provider appearance %j while keeping credentials and models', (choice, expectedChoice) => {
    const provider = { ...providerFixture(), icon_choice: { type: 'icon', name: 'heart', color: 'red' } }
    const raw = { version: 0, providers: [{ ...provider, icon_choice: choice }, { ...provider, id: 'provider-2', models: [] }] }
    const before = structuredClone(raw)
    const expected = { ...providerFixture(), icon_choice: expectedChoice }
    const result = repairDocument('models.json', raw)
    expect(result.value).toEqual({ ...raw, providers: [expected, raw.providers[1]] })
    expect(result.fields).toEqual(['models.json: providers[0].icon_choice'])
    expect(repairDocument('models.json', result.value).fields).toEqual([])
    expect(raw).toEqual(before)
  })

  it('leaves absent provider appearance fields absent', () => {
    const raw = { version: 0, providers: [providerFixture()] }
    expect(repairDocument('models.json', raw)).toEqual({ value: raw, fields: [] })
  })

  it('preserves the originals before committing both icon-related configuration repairs', async () => {
    const { root, data } = await fixture()
    const documents = {
      'settings.json': { ...structuredClone(settings), profile: { ...settings.profile,
        assistant: { ...settings.profile.assistant, new_avatar: 'bad request' } } },
      'models.json': { version: 0, providers: [{ ...providerFixture(), icon_choice: { type: 'icon', name: 'bad', color: 'green' } }] }
    }
    for (const [file, raw] of Object.entries(documents)) await writeFile(join(data, 'config', file), JSON.stringify(raw))
    for (const file of ['settings.json', 'models.json'] as const) {
      const path = join(data, 'config', file)
      const before = await readFile(path, 'utf8')
      const status = (await inspectRecoveryRepair(data)).files.find(item => item.name === file)!
      expect(status.error).toBeUndefined()
      expect(status.repairableFields).toHaveLength(1)
      await expect(repairRecoveryData(data, file, async () => { throw new Error('Preservation failed') })).rejects.toThrow('Preservation failed')
      expect(await readFile(path, 'utf8')).toBe(before)
      const result = await repairRecoveryData(data, file, () => preserveRecoveryData(data, join(root, `preserved-${file}`)))
      expect(result.unresolved).toEqual([])
      expect(await readFile(join(result.preservationPath!, 'data/config', file), 'utf8')).toBe(before)
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(repairDocument(file, documents[file]).value)
      const verified = (await inspectRecoveryRepair(data)).files.find(item => item.name === file)!
      expect(verified.repairableFields).toEqual([])
      expect(verified.error).toBeUndefined()
    }
  })

  it('preserves valid tree siblings and the owning key when isolating a damaged child', () => {
    const raw = { version: 1, availability: {}, sources: [{ key: '111111111111', kind: 'user', name: 'User', path: 'skills', entries: [
      { key: '222222222222', relative_path: 'guide' }, { key: '222222222222', relative_path: 'copy' }, { key: '333333333333', relative_path: '../outside' }
    ] }] }
    const original = structuredClone(raw)
    const repaired = repairDocument('skills.json', raw)
    expect(repaired.value).toMatchObject({ sources: [{ key: '111111111111', entries: [original.sources[0].entries[0]] }] })
    expect(repaired.fields.length).toBeGreaterThan(0)
    expect(raw).toEqual(original)
    expect(repairDocument('skills.json', repaired.value).fields).toEqual([])
  })

  it('repairs only malformed or duplicate MCP registration keys while retaining definitions', () => {
    const servers = ['first', 'copy', 'broken'].map((id, index) => ({ id, name: id, enabled: true, type: 'stdio', command: 'node', args: [], env: {},
      key: index === 2 ? 'invalid' : '111111111111' }))
    const repaired = repairDocument('mcps.json', { version: 0, mcp_servers: servers })
    const result = repaired.value.mcp_servers as typeof servers
    expect(result[0]).toEqual(servers[0])
    expect(new Set(result.map(server => server.key)).size).toBe(3)
    expect(result.map(({ key: _key, ...server }) => server)).toEqual(servers.map(({ key: _key, ...server }) => server))
    for (const server of result) expect(server.key).toMatch(/^[a-f0-9]{12}$/)
    expect(repairDocument('mcps.json', repaired.value).fields).toEqual([])
  })
  it('exposes damaged subagent transactions and preserves their files before clearing the startup blocker', async () => {
    const { root, data } = await fixture()
    const stage = join(data, 'subagents', '.transaction')
    await mkdir(join(stage, 'previous'), { recursive: true })
    await writeFile(join(stage, 'transaction.json'), '{damaged')
    await writeFile(join(stage, 'previous', 'retained.txt'), 'retained Agent files')
    const config = await readFile(join(data, 'config', 'subagents.json'), 'utf8')
    const plan = await inspectRecoveryRepair(data)
    expect(plan.files.find(file => file.name === 'subagents/.transaction')).toMatchObject({ path: stage, repairableFields: ['subagents/.transaction'] })
    await expect(repairRecoveryData(data, 'subagents/.transaction', async () => { throw new Error('Preservation failed') })).rejects.toThrow('Preservation failed')
    expect(await readFile(join(stage, 'previous', 'retained.txt'), 'utf8')).toBe('retained Agent files')
    const result = await repairRecoveryData(data, 'subagents/.transaction', () => preserveRecoveryData(data, join(root, 'preserved')))
    expect(result.readyToRestart).toBe(true)
    expect(await readFile(join(result.preservationPath!, 'data/subagents/.transaction/previous/retained.txt'), 'utf8')).toBe('retained Agent files')
    expect(await readFile(join(result.preservationPath!, 'data/subagents/.transaction/transaction.json'), 'utf8')).toBe('{damaged')
    expect(JSON.parse(await readFile(join(data, 'config', 'subagents.json'), 'utf8'))).toMatchObject({ ...JSON.parse(config), packages: expect.arrayContaining([expect.objectContaining({ relative_path: 'general-purpose' })]) })
    expect((await inspectRecoveryRepair(data)).files.find(file => file.name === 'subagents/.transaction')?.repairableFields).toEqual([])
    const { readSubagentPackages } = await import('./subagentPackages')
    expect((await readSubagentPackages(data)).map(agent => agent.id)).toEqual(['general-purpose'])
  })

  it('exposes damaged expert transactions and preserves them before clearing the startup blocker', async () => {
    const { root, data } = await fixture()
    const stage = join(data, 'experts', '.transaction')
    await mkdir(stage, { recursive: true })
    await writeFile(join(stage, 'transaction.json'), '{damaged')
    await writeFile(join(stage, 'previous'), 'retained original manifest')
    const plan = await inspectRecoveryRepair(data)
    expect(plan.files.find(file => file.name === 'experts/.transaction')).toMatchObject({ path: stage, repairableFields: ['experts/.transaction'] })
    await expect(repairRecoveryData(data, 'experts/.transaction', async () => { throw new Error('Preservation failed') })).rejects.toThrow('Preservation failed')
    expect(await readFile(join(stage, 'previous'), 'utf8')).toBe('retained original manifest')
    const result = await repairRecoveryData(data, 'experts/.transaction', () => preserveRecoveryData(data, join(root, 'preserved')))
    expect(result.readyToRestart).toBe(true)
    expect(await readFile(join(result.preservationPath!, 'data/experts/.transaction/previous'), 'utf8')).toBe('retained original manifest')
    expect((await inspectRecoveryRepair(data)).files.find(file => file.name === 'experts/.transaction')?.repairableFields).toEqual([])
    const { readExpertPackages } = await import('./expertPackages')
    expect(await readExpertPackages(data)).toEqual([])
  })
  it('repairs expert management settings without reading or rewriting package definitions', () => {
    const repaired = repairDocument('experts.json', { version: 0, order: ['reader'], disabled: ['reader'], external_directories: 'invalid' })
    expect(repaired.value).toMatchObject({ version: 0, order: ['reader'], disabled: ['reader'], external_directories: [] })
    expect(repairDocument('experts.json', repaired.value).fields).toEqual([])
  })
  it.each(['subagents.json', 'experts.json', 'skills.json', 'tools.json'] as const)('does not require repair or rewrite for ignored old references in %s', file => {
    const value = { ...(file === 'tools.json' ? tools : {}), version: file === 'experts.json' ? 0 : 1, packages: [], sources: [], order: ['con', 'reader'], disabled: ['con', 'reader'], availability: {},
      external_directories: [{ id: 'x'.repeat(65), name: 'Old source', path: '/unused' }] }
    const result = repairDocument(file, value)
    expect(result.fields).toEqual([])
    expect(result.value).toEqual(value)
  })
  it('repairs an invalid project emoji without losing valid emoji or project settings', () => {
    const project = { id: DEFAULT_WORKSPACE_PROJECT_ID, name: 'Keep project', pinned: false, collapsed: true,
      createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-02T00:00:00Z', sourceFolders: ['/keep/path'],
      prompt: 'Keep prompt', coding_mode: true, restrict_subagents: true, capabilities: structuredClone(capabilities), icon_choice: { type: 'emoji', emoji: '🚀' } }
    const raw = { version: 0, projects: [{ ...project, icon_choice: { type: 'emoji', emoji: 'invalid text' } }, { ...project, id: 'valid-project' }] }
    const repaired = repairDocument('projects.json', raw)
    expect(repaired.value).toEqual({ ...raw, projects: [{ ...raw.projects[0], icon_choice: undefined }, raw.projects[1]] })
    expect(repaired.fields).toEqual(['projects.json: projects[0].icon_choice'])
    expect(raw.projects[0].icon_choice.emoji).toBe('invalid text')
    expect(repairDocument('projects.json', repaired.value).fields).toEqual([])
  })

  it('ignores retired plugin data when inspecting and repairing model configuration', async () => {
    const { data } = await fixture()
    const provider = { ...models.provider_defaults, id: 'cloud', name: 'Cloud', protocol: 'openai_chat_completions',
      base_url: 'https://tokenhub.tencentmaas.com/v1', api_key: 'fixture', model_list_url: '', models: [] }
    const before = JSON.stringify({ version: 0, providers: [provider] })
    await writeFile(join(data, 'config/models.json'), before)
    await mkdir(join(data, 'db/plugins/usage-meter'), { recursive: true })
    await writeFile(join(data, 'db/plugins/usage-meter/display.json'), '{damaged fixture')
    const status = (await inspectRecoveryRepair(data)).files.find(file => file.name === 'models.json')!
    expect(status.error).toBeUndefined()
    expect(status.repairableFields).toEqual([])
    const preserve = vi.fn()
    expect(await repairRecoveryData(data, 'models.json', preserve)).toEqual({ repaired: [], unresolved: [] })
    expect(preserve).not.toHaveBeenCalled()
    expect(await readFile(join(data, 'config/models.json'), 'utf8')).toBe(before)
  })
  it('repairs invalid Anthropic authentication without filling absent fields or changing other providers', () => {
    const provider = { ...providerFixture(), protocol: 'anthropic_messages' }
    const enabled = { ...provider, id: 'provider-2', anthropic_use_bearer: true, models: [] }
    const invalid = { ...provider, id: 'provider-3', anthropic_use_bearer: 'false', models: [] }
    const repaired = repairDocument('models.json', { version: 0, providers: [provider, enabled, invalid] })
    expect(repaired.fields).toEqual(['models.json: providers[2].anthropic_use_bearer'])
    expect(repaired.value.providers).toEqual([provider, enabled, { ...invalid, anthropic_use_bearer: false }])
  })

  it('repairs only invalid usage fields and preserves model credentials and explicit choices', () => {
    const provider = { ...models.provider_defaults, id: 'provider', name: 'Usage', api_key: 'model-fixture', protocol: 'openai_chat_completions',
      base_url: 'https://api.deepseek.com/v1', model_list_url: '', models: [], usage: { enabled: false,
        manual_query: 'invalid', glm_query: 'invalid', tencent_secret_id: 'fixture-id', tencent_secret_key: 'fixture-secret', bailian_access_key_secret: 42,
        volcengine_access_key_id: 'ark-id', volcengine_secret_access_key: 42, volcengine_show_balance: false } }
    const original = { version: 0, providers: [provider] }
    const repaired = repairDocument('models.json', original)
    expect(repaired.value.providers).toEqual([{ ...provider, usage: { ...provider.usage, manual_query: 'none', glm_query: 'balance',
      bailian_access_key_secret: '', volcengine_secret_access_key: '' } }])
    expect(repaired.fields).toHaveLength(4)
    expect(provider.usage.glm_query).toBe('invalid')
    expect(repairDocument('models.json', repaired.value).fields).toEqual([])
  })
  it('salvages MCP discovery metadata without losing server connections or valid tool choices', () => {
    const tool = { name: 'mcp__alpha__lookup', description: 'Look up', input_schema: { type: 'object' } }
    const server = { id: 'alpha', name: 'Alpha', enabled: true, type: 'http', url: 'https://example.test/mcp',
      args: [], env: {}, disabled_tools: [tool.name, 'another', false, '', tool.name],
      tool_catalog: { connection_key: 'a'.repeat(64), tools: [null, tool, { ...tool, name: 'bad', input_schema: null }, tool] } }
    const original = { version: 0, mcp_servers: [server] }
    const repaired = repairDocument('mcps.json', original)
    const fixed = (repaired.value.mcp_servers as Record<string, unknown>[])[0]
    expect(fixed).toEqual({ ...server, tool_catalog: { ...server.tool_catalog, tools: [tool] }, disabled_tools: [tool.name, 'another'] })
    expect(repaired.fields).toEqual(['mcps.json: mcp_servers[0].tool_catalog', 'mcps.json: mcp_servers[0].disabled_tools'])
    expect(original.mcp_servers[0]).toBe(server)
    expect(server.tool_catalog.tools).toHaveLength(4)
    expect(repairDocument('mcps.json', repaired.value).fields).toEqual([])
    const noIdentity = repairDocument('mcps.json', { ...original, mcp_servers: [{ ...server,
      tool_catalog: { ...server.tool_catalog, connection_key: 'broken' } }] })
    expect((noIdentity.value.mcp_servers as Record<string, unknown>[])[0]).not.toHaveProperty('tool_catalog')
    expect((noIdentity.value.mcp_servers as Record<string, unknown>[])[0]).toMatchObject({ id: 'alpha', url: server.url, enabled: true })
  })

  it('preserves complete platform values during MCP repair and isolates invalid header branches', () => {
    const original = { version: 0, mcp_servers: [{ id: 'portable', type: 'http', enabled: true, args: [], env: {},
      url: { $platform: { darwin: 'https://mac.example/mcp', win32: 'https://win.example/mcp' } },
      http_headers: { $platform: { darwin: { authorization: 'Mac value' }, win32: { authorization: 'Win value' } } } }] }
    expect(repairDocument('mcps.json', original)).toMatchObject({ value: original, fields: [] })
    const broken = structuredClone(original)
    Object.assign(broken.mcp_servers[0].http_headers.$platform.win32, { 'bad name': 'bad' })
    const repaired = repairDocument('mcps.json', broken)
    expect(repaired.value).toEqual(original)
    expect(repaired.fields).toEqual(['mcps.json: mcp_servers[0].http_headers'])
    expect(broken.mcp_servers[0].http_headers.$platform.win32).toHaveProperty('bad name')
  })

  it('repairs invalid MCP deadlines independently and leaves missing optional fields absent', () => {
    const server = { id: 'alpha', type: 'stdio', command: 'node', enabled: false, args: [], env: {} }
    const missing = { version: 0, mcp_servers: [server] }
    expect(repairDocument('mcps.json', missing)).toMatchObject({ value: missing, fields: [] })
    const original = { ...missing, mcp_servers: [{ ...server, startup_timeout_sec: 0, tool_timeout_sec: 120 },
      { ...server, id: 'beta', startup_timeout_sec: 0.5, tool_timeout_sec: 'bad' }] }
    const repaired = repairDocument('mcps.json', original)
    expect(repaired.value.mcp_servers).toEqual([
      { ...original.mcp_servers[0], startup_timeout_sec: 10 },
      { ...original.mcp_servers[1], tool_timeout_sec: 60 }
    ])
    expect(repaired.fields).toHaveLength(2)
    expect(original.mcp_servers[0].startup_timeout_sec).toBe(0)
    expect(repairDocument('mcps.json', repaired.value).fields).toEqual([])
  })

  it('salvages valid HTTP headers without guessing damaged credentials or rewriting valid configuration', () => {
    const raw = { version: 0, mcp_servers: [{ id: 'alpha', type: 'http', url: 'https://example.test/mcp',
      enabled: false, args: [], env: {}, http_headers: { Authorization: 'Bearer token==', 'X-Empty': '', 'Bad Name': 'bad', 'X-Number': 42 } }] }
    const repaired = repairDocument('mcps.json', raw)
    expect(repaired.value.mcp_servers).toEqual([{ ...raw.mcp_servers[0], http_headers: { authorization: 'Bearer token==', 'x-empty': '' } }])
    expect(repaired.fields).toEqual(['mcps.json: mcp_servers[0].http_headers'])
    expect(raw.mcp_servers[0].http_headers).toHaveProperty('Bad Name')
    expect(repairDocument('mcps.json', repaired.value).fields).toEqual([])
  })

  it.each([undefined, 1, 99])('rescues input history version %s without pruning, reordering, or changing pinned entries', async version => {
    const { root, data } = await fixture()
    const items = Array.from({ length: 59 }, (_, index) => ({ text: `Prompt ${index}`, pinned: index % 3 === 0,
      createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-28T00:00:00.000Z' }))
    const before = JSON.stringify({ version, maxHistory: 10, items })
    const path = join(data, 'db/input_history.json')
    await writeFile(path, before)
    await expect(readInputHistoryStoreFile(path)).rejects.toThrow('invalid format')
    const plan = await inspectRecoveryRepair(data)
    expect(plan.files.find(file => file.name === 'input_history.json')?.repairableFields).toEqual(['input_history.json: version'])
    expect(await readFile(path, 'utf8')).toBe(before)
    const result = await repairRecoveryData(data, 'input_history.json', () => preserveRecoveryData(data, root))
    expect(result.unresolved).toEqual([])
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ version: 0, maxHistory: 10, items })
    expect(await readFile(join(result.preservationPath!, 'data/db/input_history.json'), 'utf8')).toBe(before)
    await expect(readInputHistoryStoreFile(path)).resolves.toMatchObject({ version: 0, maxHistory: 10 })
    expect((await inspectRecoveryRepair(data)).files.find(file => file.name === 'input_history.json')?.repairableFields).toEqual([])
  })


  it('does not create optional stores during inspection or discard history with unreadable items', async () => {
    const { root, data } = await fixture()
    const inspected = await inspectRecoveryRepair(data)
    expect(inspected.candidates).toEqual([])
    expect(inspected.files.find(file => file.name === 'projects.json')?.error).toBeUndefined()
    await expect(readFile(join(data, 'db/input_history.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    const before = '{"version":1,"items":[{"text":7}]}'
    await writeFile(join(data, 'db/input_history.json'), before)
    const result = await repairRecoveryData(data, 'input_history.json', () => preserveRecoveryData(data, root))
    expect(result.unresolved.join('\n')).toContain('items[0] could not be recovered')
    expect(await readFile(join(data, 'db/input_history.json'), 'utf8')).toBe(before)
    expect(await readFile(join(result.preservationPath!, 'data/db/input_history.json'), 'utf8')).toBe(before)
  })

  it.each([false, true])('distinguishes missing project data with catalog conversations=%s from uninitialized storage', async hasConversation => {
    const { data } = await fixture()
    const storage = AgentStorage.openNative(data)
    try { if (hasConversation) storage.createThread({ title: 'Preserve catalog record' }) } finally { storage.close() }
    await rm(join(data, 'db/projects'), { recursive: true, force: true })
    const before = await readFile(join(data, 'db/catalog.sqlite'))
    const plan = await inspectRecoveryRepair(data)
    const status = plan.files.find(file => file.name === 'projects.json')!
    if (hasConversation) expect(status.error).toContain('Conversation databases are missing')
    else expect(status.error).toBeUndefined()
    expect(await readFile(join(data, 'db/catalog.sqlite'))).toEqual(before)
    await expect(readFile(join(data, 'db/projects/state.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each([0, 1])('recovers readable history independently of bad entries at version %s', async version => {
    const { root, data } = await fixture()
    const first = { text: 'Keep pinned', pinned: true, createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-28T00:00:00Z' }
    const second = { text: 'Keep ordinary', pinned: false, createdAt: '2026-09-02T00:00:00Z', updatedAt: '2026-09-27T00:00:00Z' }
    const before = JSON.stringify({ version, maxHistory: 100, items: [first, { text: 7, pinned: true }, second, null] })
    const path = join(data, 'db/input_history.json')
    await writeFile(path, before)
    const plan = await inspectRecoveryRepair(data)
    expect(plan.files.find(file => file.name === 'input_history.json')?.error).toContain('items[1]')
    expect(plan.files.find(file => file.name === 'input_history.json')?.repairableFields.length).toBeGreaterThan(0)
    expect(await readFile(path, 'utf8')).toBe(before)
    const result = await repairRecoveryData(data, 'input_history.json', async () => {
      expect(await readFile(path, 'utf8')).toBe(before)
      return preserveRecoveryData(data, root)
    })
    expect(result.repaired.length).toBeGreaterThan(0)
    expect(result.unresolved).toHaveLength(2)
    expect(result.unresolved.join('\n')).toContain('items[3]')
    expect(await readFile(join(result.preservationPath!, 'data/db/input_history.json'), 'utf8')).toBe(before)
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ version: 0, maxHistory: 100, items: [first, second] })
    expect((await readInputHistoryStoreFile(path)).items).toEqual([first, second])
    const preserve = vi.fn(async () => '/unused')
    expect(await repairRecoveryData(data, 'input_history.json', preserve)).toEqual({ repaired: [], unresolved: [] })
    expect(preserve).not.toHaveBeenCalled()
  })

  it('does not replace partially readable history if the original cannot be preserved', async () => {
    const { data } = await fixture()
    const path = join(data, 'db/input_history.json')
    const before = '{"version":0,"maxHistory":100,"items":[{"text":"keep"},{"text":7}]}'
    await writeFile(path, before)
    await expect(repairRecoveryData(data, 'input_history.json', async () => { throw new Error('preservation failed') })).rejects.toThrow('preservation failed')
    expect(await readFile(path, 'utf8')).toBe(before)
  })

  it('preserves unparseable input and reports the problem when no safe field repair is available', async () => {
    const { root, data } = await fixture()
    const path = join(data, 'config/tools.json'), before = '{broken tool data'
    await writeFile(path, before)
    const result = await repairRecoveryData(data, 'tools.json', () => preserveRecoveryData(data, root))
    expect(result.repaired).toEqual([])
    expect(result.unresolved).not.toEqual([])
    expect(await readFile(path, 'utf8')).toBe(before)
    expect(await readFile(join(result.preservationPath!, 'data/config/tools.json'), 'utf8')).toBe(before)
  })

  it.each(resettableConfigFiles)('repairs missing version metadata in %s only after preserving its original bytes', async (file) => {
    const { root, data } = await fixture()
    const path = join(data, 'config', file)
    const current = JSON.parse(await readFile(path, 'utf8'))
    const unversioned = structuredClone(current)
    delete unversioned.version
    const before = JSON.stringify(unversioned)
    await writeFile(path, before)
    const plan = await inspectRecoveryRepair(data)
    expect(plan.files.find((status) => status.name === file)?.repairableFields).toEqual([`${file}: version`])
    expect(await readFile(path, 'utf8')).toBe(before)
    const result = await repairRecoveryData(data, file, async () => {
      expect(await readFile(path, 'utf8')).toBe(before)
      return preserveRecoveryData(data, root)
    })
    expect(result.unresolved).toEqual([])
    expect(result.repaired).toEqual([`${file}: version`])
    expect(await readFile(join(result.preservationPath!, 'data/config', file), 'utf8')).toBe(before)
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(current)
    const preserve = vi.fn(async () => '/unused')
    expect((await repairRecoveryData(data, file, preserve)).repaired).toEqual([])
    expect(preserve).not.toHaveBeenCalled()
  })

  it('recreates a missing config through explicit repair without changing other config files', async () => {
    const { root, data } = await fixture()
    const path = join(data, 'config/settings.json')
    const other = await readFile(join(data, 'config/models.json'), 'utf8')
    await rm(path)
    expect((await inspectRecoveryRepair(data)).files.find((file) => file.name === 'settings.json')?.repairableFields).toContain('settings.json: version')
    const result = await repairRecoveryData(data, 'settings.json', () => preserveRecoveryData(data, root))
    expect(result.unresolved).toEqual([])
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(settings)
    expect(await readFile(join(data, 'config/models.json'), 'utf8')).toBe(other)
    await expect(readFile(join(result.preservationPath!, 'data/config/settings.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each([1, 4, 99, null, '0'])('repairs incorrect version metadata %s with current validation and preservation', async (version) => {
    const { root, data } = await fixture()
    const path = join(data, 'config/settings.json')
    const before = JSON.stringify({ ...settings, version })
    await writeFile(path, before)
    const preserve = vi.fn(() => preserveRecoveryData(data, root))
    const result = await repairRecoveryData(data, 'settings.json', preserve)
    expect(result.repaired).toEqual(['settings.json: version'])
    expect(result.unresolved).toEqual([])
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(settings)
    expect(await readFile(join(result.preservationPath!, 'data/config/settings.json'), 'utf8')).toBe(before)
    expect(preserve).toHaveBeenCalledOnce()
  })

  it('rejects removed subagent arrays without changing the source', () => {
    const old = { version: 0, subagents: [{ name: 'keep' }] }
    expect(() => repairDocument('subagents.json', old)).toThrow('no longer supported')
    expect(old).toEqual({ version: 0, subagents: [{ name: 'keep' }] })
  })

  it.each([false, true])('does not flag saved model configuration during another config failure (configured: %s)', async configured => {
    const { data } = await fixture()
    const path = join(data, 'config/models.json')
    const raw = { version: 0, providers: configured ? [{
      ...models.provider_defaults, id: 'provider', name: 'Custom', protocol: 'openai_chat_completions',
      base_url: 'https://example.com', api_key: 'keep-key', model_list_url: '',
      models: [{ ...models.model_defaults, id: 'model', name: 'Custom model', model: 'custom-model',
        stream: false, max_output_tokens: 0, parameters: { temperature: 0 } }]
    }] : [] }
    const before = JSON.stringify(raw)
    await writeFile(path, before)
    await writeFile(join(data, 'config/subagents.json'), JSON.stringify({ version: 0, subagents: [] }))

    expect(repairDocument('models.json', raw)).toEqual({ value: raw, fields: [] })
    const plan = await inspectRecoveryRepair(data)
    expect(plan.files.find(file => file.name === 'subagents.json')?.error).toContain('no longer supported')
    expect(plan.files.find(file => file.name === 'models.json')).toMatchObject({ repairableFields: [] })
    expect(plan.files.find(file => file.name === 'models.json')?.error).toBeUndefined()
    expect(plan.candidates.some(candidate => candidate.file === 'models.json')).toBe(false)
    const preserve = vi.fn(async () => '/unused')
    expect(await repairRecoveryData(data, 'models.json', preserve)).toEqual({ repaired: [], unresolved: [] })
    expect(preserve).not.toHaveBeenCalled()
    expect(await readFile(path, 'utf8')).toBe(before)

    // Real damage remains repairable without inserting template-only fields.
    const damaged = { ...raw, version: 'broken' }
    expect(repairDocument('models.json', damaged)).toEqual({ value: raw, fields: ['models.json: version'] })
  })

  it.each([undefined, 'strict_approval', 'smart_approval', 'full_access', 'unknown', null])('preserves optional project permissions and repairs only invalid choices: %s', accessMode => {
    const project = { id: DEFAULT_WORKSPACE_PROJECT_ID, name: 'Keep', pinned: false, collapsed: true,
      createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-02T00:00:00Z', sourceFolders: ['/keep/path'],
      prompt: 'Keep project rules', coding_mode: false, advanced_settings: false, restrict_subagents: false,
      capabilities: structuredClone(capabilities), ...(accessMode === undefined ? {} : { access_mode: accessMode }) }
    const raw = { version: 0, projects: [project] }
    const result = repairDocument('projects.json', raw)
    const invalid = accessMode === 'unknown' || accessMode === null
    expect(result.value).toEqual(invalid ? { ...raw, projects: [{ ...project, access_mode: 'smart_approval' }] } : raw)
    expect(result.fields).toHaveLength(invalid ? 1 : 0)
  })

  it.each([undefined, '', 'Keep sources: {conversation}', 42, 'Missing placeholder'])('preserves valid optional compression prompts and repairs only invalid values: %s', compressionPrompt => {
    const project = { id: DEFAULT_WORKSPACE_PROJECT_ID, name: 'Keep', pinned: false, collapsed: true,
      createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-02T00:00:00Z', sourceFolders: ['/keep/path'],
      prompt: 'Keep project rules', coding_mode: false, advanced_settings: false, restrict_subagents: false,
      capabilities: structuredClone(capabilities), ...(compressionPrompt === undefined ? {} : { compression_prompt: compressionPrompt }) }
    const raw = { version: 0, projects: [project] }
    const result = repairDocument('projects.json', raw)
    const invalid = compressionPrompt === 42 || compressionPrompt === 'Missing placeholder'
    expect(result.value).toEqual(invalid ? { ...raw, projects: [{ ...project, compression_prompt: '' }] } : raw)
    expect(result.fields).toHaveLength(invalid ? 1 : 0)
    expect(project.prompt).toBe('Keep project rules')
    expect(project.compression_prompt).toBe(compressionPrompt)
  })

  it.each(['projects.json'])('preserves valid off choices and repairs only invalid capability fields in %s', (file) => {
    const selection = { ...structuredClone(capabilities),
      skills: { mode: 'off', project: true, entries: [{ id: 'user:kept', shortcut: false, model: true }] },
      subagents: { mode: 'off', ids: ['web-researcher'] }, workspace: false }
    const project = { id: DEFAULT_WORKSPACE_PROJECT_ID, name: 'Keep project', pinned: false, collapsed: true,
      createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-02T00:00:00Z', sourceFolders: ['/keep/path'],
      prompt: 'Keep prompt', coding_mode: true, advanced_settings: true, restrict_subagents: true, capabilities: selection }
    const raw: any = { version: 0, projects: [project] }
    expect(repairDocument(file, raw)).toEqual({ value: raw, fields: [] })
    const broken = structuredClone(raw)
    const target = broken.projects[0].capabilities
    target.mcp.default_mode = 'unknown'
    target.tool_mode = 'unknown'
    target.skills.project = 'invalid'
    const repaired = repairDocument(file, broken)
    const expected = structuredClone(raw)
    const expectedSelection = expected.projects[0].capabilities
    expectedSelection.skills.project = capabilities.skills.project
    expect(repaired.value).toEqual(expected)
    expect(repaired.fields).toHaveLength(3)
    expect(repaired.fields.some((field) => field.endsWith('skills.mode'))).toBe(false)
    expect(repairDocument(file, repaired.value)).toEqual({ value: repaired.value, fields: [] })
  })

  function repairScope(capabilities: unknown) {
    const result = repairDocument('projects.json', { version: 0, projects: [{
      id: DEFAULT_WORKSPACE_PROJECT_ID, name: 'Keep', pinned: false, collapsed: false,
      createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z', sourceFolders: [],
      prompt: '', coding_mode: false, advanced_settings: false, restrict_subagents: false, capabilities
    }] })
    return { ...result, value: (result.value as any).projects[0].capabilities }
  }

  it('repairs rejected values with current defaults without converting old choices or discarding sibling settings', () => {
    const raw: any = structuredClone(capabilities)
    raw.subagents = false
    raw.skills.enabled = false
    raw.skills.mode = 'off'
    raw.skills.entries = [{ id: 'keep-skill', shortcut: true, model: false }]
    raw.tools = ['read_file']
    raw.tool_mode = 'selected'
    raw.environment = false
    const repaired = repairScope(raw)
    expect(repaired.value).toEqual({ ...raw, subagents: capabilities.subagents,
      skills: { mode: 'off', project: capabilities.skills.project, entries: raw.skills.entries } })
    expect(repaired.fields).toEqual(expect.arrayContaining(['projects.json: projects[0].capabilities.subagents', 'projects.json: projects[0].capabilities.skills.enabled']))
    expect(raw.subagents).toBe(false)
    expect(raw.skills.enabled).toBe(false)
  })

  it('restores invalid selection lists to their defaults while preserving valid modes and other selections', () => {
    const raw: any = structuredClone(capabilities)
    raw.skills = { mode: 'off', project: true, entries: [{ id: 'broken', shortcut: false }] }
    raw.subagents = { mode: 'custom', ids: [42] }
    raw.custom_tools = { mode: 'custom', project: true, entries: ['user:keep'] }
    raw.tool_mode = 'selected'
    raw.tools = [null]
    const repaired = repairScope(raw)
    expect(repaired.value).toEqual({ ...raw, tools: [],
      skills: { ...raw.skills, entries: capabilities.skills.entries },
      subagents: { ...raw.subagents, ids: capabilities.subagents.ids } })
    expect(repaired.fields).toHaveLength(3)
  })

  it('keeps recovery list limits without resetting oversized selections', () => {
    const raw = { ...structuredClone(capabilities), skills: { ...capabilities.skills,
      entries: Array.from({ length: 10_001 }, (_, index) => ({ id: `skill-${index}`, shortcut: false, model: false })) } }
    expect(() => repairScope(raw)).toThrow('too many selection items')
    expect(raw.skills.entries).toHaveLength(10_001)
  })

  it.each([undefined, null, 'true', 1, false, true])('repairs invalid coding mode %s only through explicit recovery', (codingMode) => {
    const project = { id: DEFAULT_WORKSPACE_PROJECT_ID, name: 'Keep',
      createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
      coding_mode: codingMode, advanced_settings: false, capabilities }
    const result = repairDocument('projects.json', { version: 0, projects: [project] })
    expect((result.value.projects as Record<string, unknown>[])[0].coding_mode).toBe(codingMode === true)
    expect(result.fields.some((field) => field.includes('coding_mode'))).toBe(typeof codingMode !== 'boolean')
    expect(project.coding_mode).toBe(codingMode)
  })

  it('keeps Agent ordering, disabled state and external sources during explicit settings repair', () => {
    const raw = { version: 1, order: ['custom', 'general-purpose'], disabled: ['general-purpose'],
      external_directories: [{ id: 'team', name: 'Team', path: '/agents' }] }
    expect(repairDocument('subagents.json', raw)).toEqual({ value: raw, fields: [] })
  })

  it('accepts persisted Agent settings without creation defaults or optional settings groups', () => {
    const raw = { version: 1, order: [], disabled: [] }
    expect(repairDocument('subagents.json', raw)).toEqual({ value: raw, fields: [] })
  })

  it('keeps valid false, zero, empty strings, custom parameters and empty lists', () => {
    const raw = { ...settings, font_size: 10, sidebar_visible: false, log_retention_days: 0, backup_dir: '' }
    expect(repairDocument('settings.json', raw)).toEqual({ value: raw, fields: [] })
    const rawModels = { ...models, providers: [{
      id: 'provider', name: 'Custom', protocol: 'openai_chat_completions', base_url: 'https://example.com',
      api_key: 'keep-key', parameters: { custom: { value: 0 } }, models: []
    }] }
    const repaired: any = repairDocument('models.json', rawModels).value
    expect(repaired.providers[0].api_key).toBe('keep-key')
    expect(repaired.providers[0].parameters).toEqual({ custom: { value: 0 } })
    expect(repaired.providers[0].models).toEqual([])
  })

  it('repairs setting types, out-of-range values and enums at the field level', () => {
    const raw: any = { ...settings, theme: 'purple', font_size: 900, sidebar_visible: 'false', profile: { assistant: { name: 'Keep me' } } }
    const repaired: any = repairDocument('settings.json', raw).value
    expect(repaired.theme).toBe(settings.theme)
    expect(repaired.font_size).toBe(settings.font_size)
    expect(repaired.sidebar_visible).toBe(settings.sidebar_visible)
    expect(repaired.profile.assistant.name).toBe('Keep me')
    expect(repaired.profile.assistant.role).toBe(settings.profile.assistant.role)
  })

  it('restores missing skill sources without resetting switches or adding an absent optional list', () => {
    const disabled = ['aaaaaaaaaaaa:bbbbbbbbbbbb']
    const repaired = repairDocument('skills.json', { version: 1, disabled_skills: disabled })
    expect(repaired.value).toEqual({ version: 1, sources: [], disabled_skills: disabled })
    expect(repaired.fields).toEqual(['skills.json: sources'])
    expect(repairDocument('skills.json', repaired.value).fields).toEqual([])
    expect(repairDocument('skills.json', { version: 1 }).value).toEqual({ version: 1, sources: [] })
  })

  it('repairs malformed disabled_skills entries and ignores legacy availability without failing', () => {
    const legacy = { version: 1, sources: [], availability: { example: { model_available: false, user_available: 'broken' } } }
    expect(repairDocument('skills.json', legacy)).toEqual({ value: legacy, fields: [] })
    const repaired: any = repairDocument('skills.json', { version: 1, sources: [], disabled_skills: ['valid:id', 42, '', 'valid:id'] }).value
    expect(repaired.disabled_skills).toEqual(['valid:id'])
  })

  it('does not block startup or require manual repair for an unavailable default model', async () => {
    const { data } = await fixture()
    const value = { ...settings, default_model_id: 'missing-model' }
    await writeFile(join(data, 'config/settings.json'), JSON.stringify(value))
    const plan = await inspectRecoveryRepair(data)
    expect(plan.issues).toEqual([])
    expect(plan.candidates).toEqual([])
    expect(JSON.parse(await readFile(join(data, 'config/settings.json'), 'utf8'))).toEqual(value)
  })

  it.each([{ sourceFolders: undefined }, { sourceFolders: [] }, { sourceFolders: ['/keep/path'] }])('preserves effective project folders during field repair: $sourceFolders', ({ sourceFolders }) => {
    const project = { id: DEFAULT_WORKSPACE_PROJECT_ID, name: 'Keep project', pinned: false, collapsed: false,
      createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
      ...(sourceFolders === undefined ? {} : { sourceFolders }) }
    const raw = { version: 0, projects: [project] }
    const before = parseProjectStore(raw).projects[0]
    const repaired = repairDocument('projects.json', raw)
    const after = parseProjectStore(repaired.value).projects[0]
    expect(before.sourceFolders).toEqual(sourceFolders ?? [])
    expect(after.sourceFolders).toEqual(before.sourceFolders)
    if (sourceFolders === undefined) expect(project).not.toHaveProperty('sourceFolders')
    expect(repairDocument('projects.json', repaired.value).fields).toEqual([])
  })

  it('repairs project fields without changing project identities and rejects unidentifiable projects', () => {
    const project: any = {
      id: DEFAULT_WORKSPACE_PROJECT_ID, name: 'Keep project',
      createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z', sourceFolders: ['/keep/path'],
      capabilities: { ...capabilities, workspace: false }, pinned: false
    }
    const repaired: any = repairDocument('projects.json', { version: 0, projects: [project] }).value
    expect(repaired.projects[0]).toMatchObject({ id: project.id, name: project.name, sourceFolders: ['/keep/path'], collapsed: false })
    expect(repaired.projects[0].capabilities.workspace).toBe(false)
    delete project.id
    expect(() => repairDocument('projects.json', { version: 0, projects: [project] })).toThrow('invalid format')
  })

  it.each([{ invalid: null }, { invalid: ['project:guide', false, '', 'project:extra'] }])('leaves retired project exemptions untouched during repair: $invalid', ({ invalid }) => {
    const project = { id: DEFAULT_WORKSPACE_PROJECT_ID, name: 'Keep project',
      createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z', sourceFolders: ['/keep/path'],
      capabilities: { ...capabilities, workspace: false }, pinned: false, script_auto_approve_skills: invalid }
    const repaired = repairDocument('projects.json', { version: 0, projects: [project] }).value as { projects: Record<string, unknown>[] }
    expect(repaired.projects[0]).toMatchObject({ id: project.id, capabilities: project.capabilities, script_auto_approve_skills: invalid })
  })

  it('preserves raw files before writing and leaves unparseable files and database untouched', async () => {
    const { root, data } = await fixture()
    const raw: any = structuredClone(subagents)
    raw.order = 'invalid'
    const before = JSON.stringify(raw)
    await writeFile(join(data, 'config/subagents.json'), before)
    await mkdir(join(data, 'db/projects'), { recursive: true })
    await writeFile(join(data, 'db/projects/state.json'), '{broken')
    await mkdir(join(data, 'sqlite'))
    await writeFile(join(data, 'sqlite/agent.sqlite'), 'leave database untouched')
    const result = await repairRecoveryData(data, 'subagents.json', () => preserveRecoveryData(data, root))
    expect(result.repaired.join('\n')).toContain('order')
    expect(result.unresolved).toEqual([])
    expect((await inspectRecoveryRepair(data)).files.find((file) => file.name === 'projects.json')?.error).toBeTruthy()
    expect(await readFile(join(result.preservationPath!, 'data/config/subagents.json'), 'utf8')).toBe(before)
    expect(await readFile(join(data, 'db/projects/state.json'), 'utf8')).toBe('{broken')
    expect(await readFile(join(data, 'sqlite/agent.sqlite'), 'utf8')).toBe('leave database untouched')
    expect((await inspectRecoveryRepair(data)).candidates).toEqual([])
  })

  it('repairs project capability settings without resetting projects or conversation data', async () => {
    const { root, data } = await fixture()
    const project = { id: DEFAULT_WORKSPACE_PROJECT_ID, name: 'Keep project', pinned: false, collapsed: true,
      createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-02T00:00:00Z', sourceFolders: ['/keep/path'],
      prompt: 'Keep prompt', coding_mode: true, advanced_settings: true, restrict_subagents: true,
      capabilities: { ...structuredClone(capabilities), subagents: false } }
    const raw = { projects: [project, { ...structuredClone(project), id: 'second-project', name: 'Keep second project' }] }
    const before = JSON.stringify(raw)
    await writeProjectFixture(data, raw)
    const storage = AgentStorage.openNative(data)
    const thread = storage.createThread({ title: 'Keep conversation' })
    storage.close()
    const plan = await inspectRecoveryRepair(data)
    expect(plan.files.find((file) => file.name === 'projects.json')?.error).toBeUndefined()
    expect(plan.files.find((file) => file.name === 'projects.json')?.repairableFields).toHaveLength(3)
    const result = await repairRecoveryData(data, 'projects.json', () => preserveRecoveryData(data, root))
    expect(result.unresolved).toEqual([])
    expect(result.readyToRestart).toBe(true)
    expect(JSON.parse(await readProjectFixture(data))).toEqual({ ...raw, version: 0,
      projects: raw.projects.map((entry) => ({ ...entry, capabilities: { ...entry.capabilities, subagents: capabilities.subagents } })) })
    expect(JSON.parse(await readProjectFixture(join(result.preservationPath!, 'data')))).toEqual(JSON.parse(before))
    const reopened = AgentStorage.openNative(data)
    try { expect(reopened.getThread(thread.id)?.title).toBe('Keep conversation') } finally { reopened.close() }
    const preserve = vi.fn(async () => '/unused')
    expect((await repairRecoveryData(data, 'projects.json', preserve)).repaired).toEqual([])
    expect(preserve).not.toHaveBeenCalled()
  })

  it('never writes after preservation fails or overwrites a file changed during preservation', async () => {
    const { data } = await fixture()
    const path = join(data, 'config/settings.json')
    await writeFile(path, '{}')
    await expect(repairRecoveryData(data, 'settings.json', async () => { throw new Error('disk full') })).rejects.toThrow('disk full')
    expect(await readFile(path, 'utf8')).toBe('{}')
    const result = await repairRecoveryData(data, 'settings.json', async () => { await writeFile(path, '{"changed":true}'); return '/preserved' })
    expect(result.repaired).toEqual([])
    expect(result.unresolved.join('\n')).toContain('File changed')
    expect(await readFile(path, 'utf8')).toBe('{"changed":true}')
    expect((await readdir(join(data, 'config'))).some((name) => name.endsWith('.tmp'))).toBe(false)
  })

  it('does not back up or rewrite valid files on a repeated repair', async () => {
    const { data } = await fixture()
    const preserve = vi.fn(async () => '/preserved')
    const result = await repairRecoveryData(data, 'settings.json', preserve)
    expect(result.repaired).toEqual([])
    expect(preserve).not.toHaveBeenCalled()
  })

  it('attributes errors to files and repairs only the clicked file even when several need repairs', async () => {
    const { data } = await fixture()
    await writeFile(join(data, 'config/settings.json'), '{"version":0}')
    await writeFile(join(data, 'config/subagents.json'), '{"version":0}')
    await writeFile(join(data, 'config/models.json'), '{broken')
    const plan = await inspectRecoveryRepair(data)
    expect(plan.files.find((file) => file.name === 'settings.json')?.repairableFields.length).toBeGreaterThan(0)
    expect(plan.files.find((file) => file.name === 'models.json')?.error).toBeTruthy()
    expect(plan.files.find((file) => file.name === 'projects.json')?.error).toBeUndefined()
    await repairRecoveryData(data, 'settings.json', async () => '/preserved')
    expect(await readFile(join(data, 'config/subagents.json'), 'utf8')).toBe('{"version":0}')
    expect(await readFile(join(data, 'config/models.json'), 'utf8')).toBe('{broken')
    expect(JSON.parse(await readFile(join(data, 'config/settings.json'), 'utf8'))).toEqual(settings)
  })
})


it('accepts missing optional plugin groups and salvages independent host settings', () => {
  expect(repairDocument('plugins.json', { version: 0 })).toEqual({ value: { version: 0 }, fields: [] })
  const value = { version: 0, order: ['123456789abc', 'invalid'], plugins: [
    { id: 'valid', key: '123456789abc', enabled: false, home_open_location: 'window' },
    { id: 'repairable', enabled: 'bad', show_in_titlebar: true, home_open_location: 'invalid' },
    { id: '../invalid', enabled: true }
  ] }
  const repaired = repairDocument('plugins.json', value)
  expect(repaired.value).toMatchObject({ order: ['123456789abc'], plugins: [
    { id: 'valid', key: '123456789abc', enabled: false, home_open_location: 'window' },
    { id: 'repairable', enabled: true, show_in_titlebar: true }
  ] })
  expect((repaired.value.plugins as any[])[1].home_open_location).toBeUndefined()
  expect(repaired.fields.length).toBeGreaterThan(0)
  expect(repairDocument('plugins.json', repaired.value).fields).toEqual([])
  expect(value.plugins).toHaveLength(3)
})
