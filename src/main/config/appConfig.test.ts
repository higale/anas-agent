vi.mock('../toolsStore', () => ({ listToolSnapshot: vi.fn(async () => ({ roots: [], tools: [] })), saveToolPackage: vi.fn(), moveToolPackage: vi.fn() }))
import { diffViewSettingsFixture } from '../../test/diffViewSettingsFixture'
import { defaultCapabilities, serializeCapabilities } from '@shared/agentCapabilities'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RawAppConfig, RawMcpServer } from './rawAppConfig'
import { customToolDefaults } from '@shared/customTools'

it('persists one global search setting at a time and keeps variable references unexpanded', async () => {
  const raw = rawConfig()
  raw.settings!.search_tools = { firecrawl_search: { enabled: false } }
  const { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)
  const key = '${BAIDU_KEY}'
  await appConfig.saveSearchTool('baidu_search', { enabled: false, apiKey: key })
  const settings = writeRawSettingsConfig.mock.lastCall![0].settings
  expect(settings.search_tools).toEqual({ firecrawl_search: { enabled: false }, baidu_search: { enabled: false, api_key: key } })
  expect(appConfig.normalizeAppConfigSnapshot({ ...raw, settings }).searchTools).toMatchObject({
    baidu_search: { enabled: false, apiKey: key }, firecrawl_search: { enabled: false }
  })
  await expect(appConfig.saveSearchTool('baidu_search', { enabled: true, apiKey: 1 as unknown as string })).rejects.toThrow()
  expect(writeRawSettingsConfig).toHaveBeenCalledOnce()
})

it('reads and remembers the backup directory without loading or initializing unrelated resources', async () => {
  const raw = rawConfig()
  const { appConfig, readRawConfig, writeRawSettingsConfig } = await loadAppConfig(raw)
  readRawConfig.mockRejectedValue(new Error('Invalid plugin registration'))
  expect(await appConfig.getBackupDirectory()).toBe(raw.settings!.backup_dir ?? '')
  await appConfig.updateBackupDirectory('/backups')
  expect(writeRawSettingsConfig).toHaveBeenCalledExactlyOnceWith({ settings: { ...raw.settings, backup_dir: '/backups' } })
  expect(readRawConfig).not.toHaveBeenCalled()
})

it('acknowledges a committed tool form without requiring an unrelated configuration read', async () => {
  const { appConfig, readRawConfig } = await loadAppConfig(rawConfig())
  const { saveToolPackage } = await import('../toolsStore')
  readRawConfig.mockRejectedValue(new Error('Configuration unavailable after commit'))
  const input = { ...customToolDefaults, rootId: 'user', expected: { rootPath: '/tools' }, name: 'new_tool', description: 'Created.', inputSchema: { type: 'object' } }
  await expect(appConfig.saveCustomTool(input)).resolves.toBeUndefined()
  expect(saveToolPackage).toHaveBeenCalledExactlyOnceWith(input)
  expect(readRawConfig).not.toHaveBeenCalled()
})

it('acknowledges a committed tool reorder without requiring an unrelated configuration read', async () => {
  const { appConfig, readRawConfig } = await loadAppConfig(rawConfig())
  const { moveToolPackage } = await import('../toolsStore')
  readRawConfig.mockRejectedValue(new Error('Configuration unavailable after commit'))
  await expect(appConfig.moveCustomTool('user:guide', -1)).resolves.toBeUndefined()
  expect(moveToolPackage).toHaveBeenCalledExactlyOnceWith('user:guide', -1)
  expect(readRawConfig).not.toHaveBeenCalled()
})

function rawConfig(): Omit<RawAppConfig, 'mcp_servers'> & { mcp_servers: RawMcpServer[] } {
  return {
    providers: [rawProvider('first', 'First')],
    settings: {
      profile: {
        assistant: {
          name: 'Ananas',
          role: 'AI assistant',
          instructions: 'Be clear.',
          new_avatar: null
        },
        user: {
          preferred_name: '',
          personal_info: ''
        }
      },
      speech_reply: {
        enabled: false,
        voice: '',
        speed: 1
      },
      default_model_id: 'first',
      language: 'system',
      theme: 'system',
      font_size: 14,
      chat_content_width: 'narrow',
      attachment_text_max_chars: 200000,
      attachment_text_overflow: 'truncate',
      log_level: 'info',
      log_retention_days: 14,
      max_model_calls_per_run: 100,
      environment_context: {
        operating_system: true,
        bundled_rg: true,
        current_date: true,
        application_data_directory: true,
        user_home_directory: true,
        custom_information_enabled: true,
        custom_information: ''
      },
      diff_fold_unchanged: diffViewSettingsFixture.diffFoldUnchanged,
      diff_word_wrap: diffViewSettingsFixture.diffWordWrap,
      sidebar_visible: true,
      sidebar_width: 260,
      sidebar_collapsed_sections: {
        projects: false,
      },
      backup_dir: ''
    },
    mcp_servers: [
      { id: 'enabled', name: 'Enabled', enabled: true, type: 'stdio', command: 'enabled-server' },
      { id: 'disabled', name: 'Disabled', enabled: false, type: 'stdio', command: 'disabled-server' }
    ]
  }
}

it('defaults the project directory without writing and persists choosing and clearing it', async () => {
  const raw = rawConfig(), { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)
  expect((await appConfig.getAppSettings()).projectDefaultDirectory).toBe('')
  expect(writeRawSettingsConfig).not.toHaveBeenCalled()
  expect((await appConfig.updateSettings({ projectDefaultDirectory: '/isolated/projects' })).settings.projectDefaultDirectory).toBe('/isolated/projects')
  expect(raw.settings?.project_default_directory).toBe('/isolated/projects')
  await appConfig.updateSettings({ theme: 'dark' })
  expect(raw.settings?.project_default_directory).toBe('/isolated/projects')
  expect((await appConfig.updateSettings({ projectDefaultDirectory: '' })).settings.projectDefaultDirectory).toBe('')
  expect(raw.settings?.project_default_directory).toBe('')
})

it('defaults optional process preferences and preserves explicit collapsed and hidden rounds through saves', async () => {
  const raw = rawConfig(), { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)
  expect((await appConfig.getAppConfigSnapshot()).settings).toMatchObject({ runningProcessDisplay: 'expanded', showModelRounds: true })
  const saved = await appConfig.updateSettings({ runningProcessDisplay: 'collapsed', showModelRounds: false })
  expect(saved.settings).toMatchObject({ runningProcessDisplay: 'collapsed', showModelRounds: false })
  expect(writeRawSettingsConfig).toHaveBeenLastCalledWith(expect.objectContaining({ settings: expect.objectContaining({ running_process_display: 'collapsed', show_model_rounds: false }) }))
  expect((await appConfig.updateSettings({ theme: 'dark' })).settings).toMatchObject({ runningProcessDisplay: 'collapsed', showModelRounds: false })
  await expect(appConfig.updateSettings({ runningProcessDisplay: 'invalid' as 'expanded' })).rejects.toThrow('running_process_display')
})

it('defaults the theme shortcut without rewriting settings and persists hiding and showing it', async () => {
  const raw = rawConfig(), { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)
  expect((await appConfig.getAppSettings()).showThemeInTitlebar).toBe(true)
  expect(writeRawSettingsConfig).not.toHaveBeenCalled()
  await appConfig.updateSettings({ showThemeInTitlebar: false })
  expect((await appConfig.updateSettings({ theme: 'dark' })).settings).toMatchObject({ theme: 'dark', showThemeInTitlebar: false })
  expect(raw.settings?.show_theme_in_titlebar).toBe(false)
  expect((await appConfig.updateSettings({ showThemeInTitlebar: true })).settings.showThemeInTitlebar).toBe(true)
  expect(raw.settings?.show_theme_in_titlebar).toBe(true)
  writeRawSettingsConfig.mockClear()
  await expect(appConfig.updateSettings({ showThemeInTitlebar: 'false' as unknown as boolean })).rejects.toThrow('show_theme_in_titlebar')
  expect(writeRawSettingsConfig).not.toHaveBeenCalled()
})

function rawProvider(id: string, name: string) {
  return {
    id: `${id}-provider`,
    name,
    protocol: 'openai_chat_completions',
    base_url: 'https://example.com/v1',
    api_key: '',
    parameters: {},
    models: [{
      id,
      model: `${id}-model`,
      parameters: {},
      parameter_preset_mode: 'none',
      capabilities: { vision: true, tool_use: true },
      stream: true,
      max_context_tokens: 128_000,
      max_output_tokens: 16_000,
      context_compression_threshold: 0.8,
      context_compression_enabled: true
    }]
  }
}

async function loadAppConfig(raw: RawAppConfig, bundled: RawAppConfig = raw) {
  vi.resetModules()
  for (const [index, value] of (raw.mcp_servers ?? []).entries()) {
    const server = value as RawMcpServer
    server.key ??= (index + 1).toString(16).padStart(12, '0')
  }
  vi.doMock('./mcpServerStore', () => ({ mcpServerWriter: { run: (operation: () => unknown) => operation() } }))
  const readRawConfig = vi.fn(async () => raw)
  const readBundledRawConfig = vi.fn(async () => bundled)
  const writeRawSettingsConfig = vi.fn()
  const writeRawModelsConfig = vi.fn()
  const writeRawSubagentsConfig = vi.fn(async (next: RawAppConfig) => { raw.subagents = next.subagents; return next.subagents ?? [] })
  const writeRawMcpServersConfig = vi.fn(async (next: RawAppConfig) => { raw.mcp_servers = next.mcp_servers })
  const userSettingsConfigExists = vi.fn(async () => true)
  const runtimeLog = vi.fn()
  const setDataEnvEnabled = vi.fn()
  const resolveDefaultProfile = vi.fn(async () => ({
    assistant: {
      name: 'Ananas',
      role: 'Localized role',
      newAvatar: null
    },
    user: {
      preferredName: '',
      personalInfo: ''
    }
  }))
  vi.doMock('./rawAppConfig', () => ({
    asRecord: (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value : {},
    readBundledRawConfig,
    readRawConfig,
    readSettingsDocument: async () => raw.settings,
    userSettingsConfigExists,
    writeRawSettingsConfig,
    writeRawModelsConfig,
    writeRawSubagentsConfig,
    writeRawMcpServersConfig
  }))
  vi.doMock('../runtimeLogger', () => ({ runtimeLog }))
  vi.doMock('../languageStore', () => ({ resolveDefaultProfile }))
  vi.doMock('./apiKeys', () => ({ setDataEnvEnabled }))
  return {
    appConfig: await import('./appConfig'),
    toolEffectScope: await import('../agent/toolEffectScope'),
    readBundledRawConfig,
    readRawConfig,
    userSettingsConfigExists,
    writeRawSettingsConfig,
    writeRawModelsConfig,
    writeRawSubagentsConfig,
    writeRawMcpServersConfig,
    runtimeLog,
    setDataEnvEnabled,
    resolveDefaultProfile
  }
}

afterEach(() => {
  vi.doUnmock('./mcpServerStore')
  vi.doUnmock('./rawAppConfig')
  vi.doUnmock('../runtimeLogger')
  vi.doUnmock('../languageStore')
  vi.doUnmock('./apiKeys')
  vi.resetModules()
})

describe('background memory model selection', () => {
  it('shows the activity shortcut by default and preserves an explicit false on unrelated edits', async () => {
    const raw = rawConfig()
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)
    expect((await appConfig.getAppSettings()).showMemoryActivityInTitlebar).toBe(true)
    expect(writeRawSettingsConfig).not.toHaveBeenCalled()
    await appConfig.updateSettings({ showMemoryActivityInTitlebar: false })
    await appConfig.updateSettings({ fontSize: 16 })
    expect(raw.settings?.show_memory_activity_in_titlebar).toBe(false)
    expect((await appConfig.getAppSettings()).showMemoryActivityInTitlebar).toBe(false)
  })
  it('defaults to background mode and retains the selected model when switching modes', async () => {
    const raw = rawConfig()
    raw.providers!.push(rawProvider('memory-model', 'Memory'))
    const { appConfig } = await loadAppConfig(raw)
    expect((await appConfig.getAppSettings()).memoryMode).toBe('background')
    await appConfig.updateSettings({ memoryModelId: 'memory-model', memoryMode: 'foreground' })
    expect((await appConfig.getAppSettings()).memoryMode).toBe('foreground')
    await appConfig.updateSettings({ memoryMode: 'background' })
    expect((await appConfig.getAppSettings()).memoryModelId).toBe('memory-model')
  })
  it('defaults to no selection without rewriting existing settings and persists selection and explicit clearing', async () => {
    const raw = rawConfig()
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)
    expect((await appConfig.getAppConfigSnapshot()).settings.memoryModelId).toBeNull()
    expect(writeRawSettingsConfig).not.toHaveBeenCalled()
    await appConfig.updateSettings({ memoryModelId: 'first' })
    expect(raw.settings?.memory_model_id).toBe('first')
    await appConfig.updateSettings({ fontSize: 16 })
    expect((await appConfig.getAppConfigSnapshot()).settings.memoryModelId).toBe('first')
    await appConfig.updateSettings({ memoryModelId: null })
    expect(raw.settings?.memory_model_id).toBeNull()
    expect((await appConfig.getAppConfigSnapshot()).defaultModelId).toBe('first')
  })
})

describe('profile initialization', () => {
  it('reads panel resource appearance without waiting for tool discovery', async () => {
    const { appConfig } = await loadAppConfig(rawConfig())
    const { listToolSnapshot } = await import('../toolsStore')
    await vi.mocked(listToolSnapshot).withImplementation(async () => { throw new Error('Tool discovery unavailable') }, async () => {
      expect(await appConfig.getAppResourceAppearance()).toMatchObject({ subagents: [], experts: [] })
    })
  })
  it('applies an automatic-color icon through update_config and clears the one-time request', async () => {
    const raw = rawConfig(), { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)
    writeRawSettingsConfig.mockImplementation(async (next: RawAppConfig) => { raw.settings = JSON.parse(JSON.stringify(next.settings)) })
    const { configToolDefinitions } = await import('../llm/configTools')
    const { invokeCapability } = await import('../../runtime/toolInvocation')
    const { onAvatarChanged, readAvatarImage } = await import('../attachments')
    await appConfig.writeAvatarChoice({ type: 'icon', name: 'heart', color: 'red' })
    const choice = { type: 'icon', name: 'heart' }
    const listener = vi.fn(), dispose = onAvatarChanged(listener)
    try {
      const result = await invokeCapability(configToolDefinitions('/workspace')[0], {
        summary: 'Use automatic theme color for the avatar',
        config: 'settings', key: 'profile.assistant.new_avatar', value: choice
      }, {})
      expect(JSON.parse(String(result.content))).toEqual({
        ok: true, changed: true, config: 'settings', key: 'profile.assistant.new_avatar', value: null, avatar_updated: true
      })
      expect(raw.settings?.profile?.assistant?.icon_choice).toStrictEqual(choice)
      expect(raw.settings?.profile?.assistant?.new_avatar).toBeNull()
      expect((await appConfig.getAppSettings()).profile.assistant.iconChoice).toStrictEqual(choice)
      expect(listener).toHaveBeenCalledExactlyOnceWith(await readAvatarImage())
    } finally { dispose() }
  })
  it('retains the tool catalog in avatar-change notifications and emits nothing when saving fails', async () => {
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(rawConfig())
    const { listToolSnapshot } = await import('../toolsStore')
    const listener = vi.fn()
    appConfig.onAppConfigChanged(listener)
    const tools = [{ name: 'retained-tool' }] as unknown as Awaited<ReturnType<typeof listToolSnapshot>>['tools']
    await vi.mocked(listToolSnapshot).withImplementation(async () => ({ roots: [], tools }), async () => {
      await appConfig.writeAvatarChoice({ type: 'emoji', emoji: '🍍' })
      expect(listener).toHaveBeenCalledWith(expect.objectContaining({ snapshot: expect.objectContaining({ customTools: tools }) }))
      listener.mockClear()
      writeRawSettingsConfig.mockRejectedValueOnce(new Error('disk full'))
      await expect(appConfig.writeAvatarChoice({ type: 'icon', name: 'heart' })).rejects.toThrow('disk full')
      expect(listener).not.toHaveBeenCalled()
    })
  })
  it('stores avatar choices in settings and preserves them through unrelated updates and pending tool requests', async () => {
    const raw = rawConfig(), { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)
    writeRawSettingsConfig.mockImplementation(async (next: RawAppConfig) => { raw.settings = JSON.parse(JSON.stringify(next.settings)) })
    expect((await appConfig.getAppSettings()).profile.assistant.iconChoice).toBeUndefined()
    expect(writeRawSettingsConfig).not.toHaveBeenCalled()
    const svg = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4='
    const svgTransform = { crop: { x: -50, y: 0, width: 200, height: 100 }, rotation: 90 }
    await appConfig.writeAvatarChoice({ type: 'image', data: svg, svgTransform })
    const saved = { type: 'image', data: svg, svg_transform: svgTransform }
    expect(raw.settings?.profile?.assistant?.icon_choice).toEqual(saved)
    await appConfig.updateSettings({ fontSize: 16 })
    await appConfig.updateProfile({ assistant: { name: 'Changed name' } })
    await appConfig.updateConfigValue('settings', 'profile.assistant.new_avatar', { type: 'emoji', emoji: '🍍' })
    await appConfig.clearNewAvatarRequest({ type: 'emoji', emoji: '🍍' })
    expect(raw.settings?.profile?.assistant?.icon_choice).toEqual(saved)
    await appConfig.writeAvatarChoice({ type: 'emoji', emoji: '🍍' })
    expect(raw.settings?.profile?.assistant?.icon_choice).toEqual({ type: 'emoji', emoji: '🍍' })
    await appConfig.writeAvatarChoice(undefined)
    expect(JSON.parse(JSON.stringify(raw.settings)).profile.assistant).not.toHaveProperty('icon_choice')
    expect((await appConfig.getAppSettings()).profile.assistant.iconChoice).toBeUndefined()
  })
  it('materializes localized defaults exactly once when the user settings config does not exist', async () => {
    const raw = rawConfig()
    const {
      appConfig,
      readBundledRawConfig,
      readRawConfig,
      resolveDefaultProfile,
      userSettingsConfigExists,
      writeRawSettingsConfig
    } = await loadAppConfig(raw)
    let exists = false
    userSettingsConfigExists.mockImplementation(async () => exists)
    writeRawSettingsConfig.mockImplementation(async () => {
      exists = true
    })

    await Promise.all([
      appConfig.initializeAppProfile(),
      appConfig.initializeAppProfile()
    ])

    expect(resolveDefaultProfile).toHaveBeenCalledOnce()
    expect(resolveDefaultProfile).toHaveBeenCalledWith('system')
    expect(readBundledRawConfig).toHaveBeenCalledOnce()
    expect(readRawConfig).not.toHaveBeenCalled()
    expect(writeRawSettingsConfig).toHaveBeenCalledOnce()
    expect(writeRawSettingsConfig).toHaveBeenCalledWith(expect.objectContaining({
      settings: expect.objectContaining({
        profile: {
          assistant: {
            name: 'Ananas',
            role: 'Localized role',
            new_avatar: null
          },
          user: {
            preferred_name: '',
            personal_info: ''
          }
        }
      })
    }))
  })

  it('does not touch an existing user profile during startup', async () => {
    const raw = rawConfig()
    const {
      appConfig,
      readBundledRawConfig,
      resolveDefaultProfile,
      writeRawSettingsConfig
    } = await loadAppConfig(raw)

    await appConfig.initializeAppProfile()

    expect(readBundledRawConfig).not.toHaveBeenCalled()
    expect(resolveDefaultProfile).not.toHaveBeenCalled()
    expect(writeRawSettingsConfig).not.toHaveBeenCalled()
  })

  it('retries initialization after an atomic settings-config write fails', async () => {
    const raw = rawConfig()
    const {
      appConfig,
      resolveDefaultProfile,
      userSettingsConfigExists,
      writeRawSettingsConfig
    } = await loadAppConfig(raw)
    let exists = false
    userSettingsConfigExists.mockImplementation(async () => exists)
    writeRawSettingsConfig
      .mockRejectedValueOnce(new Error('disk unavailable'))
      .mockImplementation(async () => {
        exists = true
      })

    await expect(appConfig.initializeAppProfile()).rejects.toThrow('disk unavailable')
    expect(exists).toBe(false)

    await expect(appConfig.initializeAppProfile()).resolves.toBeUndefined()
    expect(exists).toBe(true)
    expect(resolveDefaultProfile).toHaveBeenCalledTimes(2)
    expect(writeRawSettingsConfig).toHaveBeenCalledTimes(2)
  })
})

describe('MCP runtime configuration snapshot', () => {
  it('keeps a server with an empty display name saveable after a reorder', async () => {
    const raw = rawConfig(), { appConfig } = await loadAppConfig(raw)
    const selected = (await appConfig.getAppConfigSnapshot()).mcpServers[0]
    const unnamed = await appConfig.saveMcpServer({ ...selected, name: '' }, selected)
    await appConfig.moveMcpServer(unnamed.id, 1)
    await expect(appConfig.saveMcpServer({ ...unnamed, command: 'next-command' }, unnamed))
      .resolves.toMatchObject({ id: unnamed.id, command: 'next-command' })
    expect(raw.mcp_servers.map(server => server.id)).toEqual(['disabled', unnamed.id])
  })

  it('deletes the selected server after an external reorder instead of deleting the new occupant of its index', async () => {
    const raw = rawConfig()
    const { appConfig } = await loadAppConfig(raw)
    const selected = (await appConfig.getAppConfigSnapshot()).mcpServers[0]
    raw.mcp_servers!.reverse()
    await appConfig.deleteMcpServer(selected.id, selected)
    expect(raw.mcp_servers!.map(server => server.id)).toEqual(['disabled'])
  })

  it('saves the selected server after an external reorder and returns only its committed definition', async () => {
    const raw = rawConfig(), { appConfig } = await loadAppConfig(raw)
    const selected = (await appConfig.getAppConfigSnapshot()).mcpServers[0]
    raw.mcp_servers!.reverse()
    const saved = await appConfig.saveMcpServer({ ...selected, id: 'renamed', name: 'Renamed' }, selected)
    expect(saved).toEqual({ ...selected, index: 1, id: 'renamed', name: 'Renamed' })
    expect(raw.mcp_servers!.map(server => server.id)).toEqual(['disabled', 'renamed'])
    expect(raw.mcp_servers![0]).toMatchObject({ name: 'Disabled', command: 'disabled-server' })
  })

  it.each(['save', 'delete'] as const)('rejects stale %s after the same public ID is replaced', async operation => {
    const raw = rawConfig(), { appConfig, writeRawMcpServersConfig } = await loadAppConfig(raw)
    const selected = (await appConfig.getAppConfigSnapshot()).mcpServers[0]
    raw.mcp_servers![0] = { ...raw.mcp_servers![0], command: 'replacement-server' }
    const before = structuredClone(raw.mcp_servers)
    const attempt = operation === 'save'
      ? appConfig.saveMcpServer({ ...selected, name: 'Old draft' }, selected)
      : appConfig.deleteMcpServer(selected.id, selected)
    await expect(attempt).rejects.toThrow('changed while it was being edited')
    expect(raw.mcp_servers).toEqual(before)
    expect(writeRawMcpServersConfig).not.toHaveBeenCalled()
  })

  it.each(['save', 'delete', 'update', 'move'] as const)('acknowledges committed %s without an unrelated configuration reread', async operation => {
    const raw = rawConfig(), { appConfig, readRawConfig, writeRawMcpServersConfig } = await loadAppConfig(raw)
    const selected = (await appConfig.getAppConfigSnapshot()).mcpServers[0]
    readRawConfig.mockClear()
    writeRawMcpServersConfig.mockImplementationOnce(async next => {
      raw.mcp_servers = next.mcp_servers as RawMcpServer[]
      readRawConfig.mockRejectedValue(new Error('Configuration unavailable after commit'))
    })
    if (operation === 'save') {
      await expect(appConfig.saveMcpServer({ ...selected, name: 'Saved' }, selected)).resolves.toEqual({ ...selected, name: 'Saved' })
      expect(raw.mcp_servers![0].name).toBe('Saved')
    } else if (operation === 'delete') {
      await expect(appConfig.deleteMcpServer(selected.id, selected)).resolves.toBeUndefined()
      expect(raw.mcp_servers!.map(server => server.id)).toEqual(['disabled'])
    } else if (operation === 'update') {
      await expect(appConfig.updateMcpServer(selected.id, { enabled: false })).resolves.toEqual({ ...selected, enabled: false })
      expect(raw.mcp_servers![0].enabled).toBe(false)
    } else {
      await expect(appConfig.moveMcpServer(selected.id, 1)).resolves.toEqual(['disabled', 'enabled'])
      expect(raw.mcp_servers!.map(server => server.id)).toEqual(['disabled', 'enabled'])
    }
    expect(readRawConfig).toHaveBeenCalledTimes(1)
    expect(writeRawMcpServersConfig).toHaveBeenCalledTimes(1)
  })

  it('uses public IDs for toggles and reorders after indices change, and never redirects an obsolete ID', async () => {
    const raw = rawConfig(), { appConfig, writeRawMcpServersConfig } = await loadAppConfig(raw)
    raw.mcp_servers!.reverse()
    await expect(appConfig.updateMcpServer('enabled', { enabled: false })).resolves.toMatchObject({ id: 'enabled', index: 1, enabled: false })
    expect(raw.mcp_servers![0]).toMatchObject({ id: 'disabled', enabled: false })
    await expect(appConfig.moveMcpServer('enabled', -1)).resolves.toEqual(['enabled', 'disabled'])
    const selected = (await appConfig.getAppConfigSnapshot()).mcpServers[0]
    await appConfig.saveMcpServer({ ...selected, id: 'renamed' }, selected)
    writeRawMcpServersConfig.mockClear()
    await expect(appConfig.updateMcpServer('enabled', { enabled: false })).rejects.toThrow('changed while it was being edited')
    await expect(appConfig.moveMcpServer('enabled', -1)).rejects.toThrow('changed while it was being edited')
    await expect(appConfig.saveMcpServer(selected, selected)).rejects.toThrow('changed while it was being edited')
    await expect(appConfig.deleteMcpServer(selected.id, selected)).rejects.toThrow('changed while it was being edited')
    expect(writeRawMcpServersConfig).not.toHaveBeenCalled()
    expect(raw.mcp_servers!.map(server => server.id)).toEqual(['renamed', 'disabled'])
  })

  it('preserves file-only deadlines when stale UI details are saved and enabled state changes', async () => {
    const raw = rawConfig()
    const { appConfig, writeRawMcpServersConfig } = await loadAppConfig(raw)
    const detail = (await appConfig.getAppConfigSnapshot()).mcpServers[0]
    expect((await appConfig.getMcpRuntimeConfigSnapshot()).servers[0])
      .toMatchObject({ startupTimeoutSec: 10, toolTimeoutSec: 60 })
    expect(writeRawMcpServersConfig).not.toHaveBeenCalled()
    Object.assign(raw.mcp_servers![0] as object, { startup_timeout_sec: 25, tool_timeout_sec: 180 })
    await appConfig.saveMcpServer({ ...detail, name: 'Renamed' }, detail)
    await appConfig.updateMcpServer(detail.id, { enabled: false })
    expect(raw.mcp_servers![0]).toMatchObject({ name: 'Renamed', enabled: false, startup_timeout_sec: 25, tool_timeout_sec: 180 })
    expect((await appConfig.getMcpRuntimeConfigSnapshot()).servers[0])
      .toMatchObject({ startupTimeoutSec: 25, toolTimeoutSec: 180 })
    await appConfig.saveMcpServer({ ...detail, id: 'new', enabled: false }, null)
    const created = (await appConfig.getMcpRuntimeConfigSnapshot()).servers.at(-1)
    expect(created).toMatchObject({ startupTimeoutSec: 10, toolTimeoutSec: 60 })
  })

  it.each(['missing', 'empty', 'stale'])('rejects enabling a server with a %s tool catalog through either save path', async catalogState => {
    const raw = rawConfig()
    const { appConfig, writeRawMcpServersConfig } = await loadAppConfig(raw)
    const { mcpConfigKey } = await import('./mcpServerConfigMapper')
    const server = (await appConfig.getMcpRuntimeConfigSnapshot()).servers[1]
    if (catalogState !== 'missing') {
      await appConfig.saveMcpToolCatalog(server.id, { connection_key: mcpConfigKey(server), tools: catalogState === 'empty' ? []
        : [{ name: 'mcp__disabled__lookup', description: 'Look up', input_schema: { type: 'object' } }] })
      if (catalogState === 'stale') Object.assign(raw.mcp_servers![1] as object, { startup_timeout_sec: 5 })
    }
    const detail = (await appConfig.getAppConfigSnapshot()).mcpServers[1]
    const before = JSON.stringify(raw)
    writeRawMcpServersConfig.mockClear()
    await expect(appConfig.updateMcpServer(detail.id, { enabled: true })).rejects.toThrow('discover tools before enabling')
    await expect(appConfig.saveMcpServer({ ...detail, enabled: true }, detail)).rejects.toThrow('discover tools before enabling')
    await expect(appConfig.saveMcpServer({ ...detail, id: 'new-server', enabled: true }, null)).rejects.toThrow('discover tools before enabling')
    expect(writeRawMcpServersConfig).not.toHaveBeenCalled()
    expect(JSON.stringify(raw)).toBe(before)
  })

  it('allows enabling after discovery even when individual tools are deselected, and lets an existing enabled server without tools be turned off', async () => {
    const { appConfig } = await loadAppConfig(rawConfig())
    const { mcpConfigKey } = await import('./mcpServerConfigMapper')
    await expect(appConfig.updateMcpServer('enabled', { enabled: false })).resolves.toMatchObject({ id: 'enabled', enabled: false })
    const server = (await appConfig.getMcpRuntimeConfigSnapshot()).servers[1]
    const name = 'mcp__disabled__lookup'
    await appConfig.saveMcpToolCatalog(server.id, { connection_key: mcpConfigKey(server),
      tools: [{ name, description: 'Look up', input_schema: { type: 'object' } }] })
    await appConfig.setMcpToolEnabled(server.id, [name], false)
    expect((await appConfig.updateMcpServer(server.id, { enabled: true })).enabled).toBe(true)
    const disabled = await appConfig.updateMcpServer(server.id, { enabled: false })
    expect((await appConfig.saveMcpServer({ ...disabled, enabled: true }, disabled)).enabled).toBe(true)
  })

  it('persists discovery and disabled names and removes names when enabled again', async () => {
    const raw = rawConfig()
    const { appConfig, writeRawMcpServersConfig } = await loadAppConfig(raw)
    const { mcpConfigKey } = await import('./mcpServerConfigMapper')
    const initial = (await appConfig.getMcpRuntimeConfigSnapshot()).servers[0]
    expect(initial.toolCatalog).toBeUndefined()
    expect(initial.disabledTools).toEqual([])
    expect(writeRawMcpServersConfig).not.toHaveBeenCalled()
    const catalog = { connection_key: mcpConfigKey(initial), tools: [{ name: 'mcp__enabled__lookup', description: 'Look up',
      input_schema: { type: 'object', properties: { query: { type: 'string' } } }, annotations: { readOnlyHint: true } }] }
    await expect(appConfig.saveMcpToolCatalog(initial.id, catalog)).resolves.toBe(true)
    await appConfig.setMcpToolEnabled(initial.id, ['mcp__enabled__lookup'], false)
    let saved = (await appConfig.getMcpRuntimeConfigSnapshot()).servers[0]
    expect(saved.toolCatalog).toEqual(catalog)
    expect(saved.disabledTools).toEqual(['mcp__enabled__lookup'])
    await appConfig.updateMcpServer(initial.id, { enabled: false })
    saved = (await appConfig.getMcpRuntimeConfigSnapshot()).servers[0]
    expect(saved.toolCatalog).toEqual(catalog)
    expect(saved.disabledTools).toEqual(['mcp__enabled__lookup'])
    await appConfig.setMcpToolEnabled(initial.id, ['mcp__enabled__lookup'], true)
    expect((await appConfig.getMcpRuntimeConfigSnapshot()).servers[0].disabledTools).toEqual([])
    expect(raw.mcp_servers?.[0]).toMatchObject({ disabled_tools: [] })
    await appConfig.saveMcpToolCatalog(initial.id, { ...catalog, tools: [] })
    expect((await appConfig.getMcpRuntimeConfigSnapshot()).servers[0].toolCatalog?.tools).toEqual([])
    expect(writeRawMcpServersConfig).toHaveBeenCalled()
    await expect(appConfig.setMcpToolEnabled(initial.id, ['mcp__enabled__lookup'], true)).rejects.toThrow('no longer exists')
  })

  it('deduplicates bulk disables and preserves unrelated disabled tools when enabling a subset', async () => {
    const raw = rawConfig(), { appConfig } = await loadAppConfig(raw)
    const { mcpConfigKey } = await import('./mcpServerConfigMapper')
    const server = (await appConfig.getMcpRuntimeConfigSnapshot()).servers[0]
    const names = ['mcp__enabled__lookup', 'mcp__enabled__read']
    await appConfig.saveMcpToolCatalog(server.id, { connection_key: mcpConfigKey(server),
      tools: names.map(name => ({ name, description: '', input_schema: {} })) })
    await appConfig.setMcpToolEnabled(server.id, [...names, names[0]], false)
    await appConfig.setMcpToolEnabled(server.id, names, false)
    expect(raw.mcp_servers?.[0]).toMatchObject({ disabled_tools: ['lookup', 'read'] })
    await appConfig.setMcpToolEnabled(server.id, [names[0]], true)
    expect(raw.mcp_servers?.[0]).toMatchObject({ disabled_tools: ['read'] })
    await appConfig.setMcpToolEnabled(server.id, names, true)
    expect(raw.mcp_servers?.[0]).toMatchObject({ disabled_tools: [] })
  })

  it.each(['missing', 'empty', 'stale'])('clears an existing disabled name with a %s catalog while rejecting unknown names', async state => {
    const raw = rawConfig(), { appConfig, writeRawMcpServersConfig } = await loadAppConfig(raw)
    const { mcpConfigKey } = await import('./mcpServerConfigMapper')
    const server = (await appConfig.getMcpRuntimeConfigSnapshot()).servers[0]
    if (state !== 'missing') raw.mcp_servers[0].tool_catalog = {
      connection_key: state === 'empty' ? mcpConfigKey(server) : '0'.repeat(64),
      tools: state === 'empty' ? [] : [{ name: 'mcp__enabled__removed', description: '', input_schema: {} }]
    }
    raw.mcp_servers[0].disabled_tools = ['removed', 'other-platform']
    const before = structuredClone(raw.mcp_servers[0])
    for (const [names, enabled] of [
      [['mcp__enabled__removed'], false],
      [['mcp__enabled__removed', 'mcp__enabled__unknown'], true],
      [['mcp__disabled__removed'], true]
    ] as const) await expect(appConfig.setMcpToolEnabled(server.id, [...names], enabled)).rejects.toThrow('no longer exists')
    expect(writeRawMcpServersConfig).not.toHaveBeenCalled()
    expect(raw.mcp_servers[0]).toEqual(before)
    await appConfig.setMcpToolEnabled(server.id, ['mcp__enabled__removed'], true)
    expect(raw.mcp_servers[0]).toEqual({ ...before, disabled_tools: ['other-platform'] })
    await appConfig.setMcpToolEnabled(server.id, ['mcp__enabled__other-platform'], true)
    expect(raw.mcp_servers[0]).toEqual({ ...before, disabled_tools: [] })
  })

  it('rejects stale discovery after changing connection settings and preserves newer configuration', async () => {
    const raw = rawConfig()
    const { appConfig, writeRawMcpServersConfig } = await loadAppConfig(raw)
    const { mcpConfigKey } = await import('./mcpServerConfigMapper')
    const original = (await appConfig.getMcpRuntimeConfigSnapshot()).servers[0]
    Object.assign(raw.mcp_servers![0] as object, { tool_timeout_sec: 123.45 })
    writeRawMcpServersConfig.mockClear()
    await expect(appConfig.saveMcpToolCatalog(original.id, { connection_key: mcpConfigKey(original), tools: [] })).resolves.toBe(false)
    expect(writeRawMcpServersConfig).not.toHaveBeenCalled()
    expect((await appConfig.getMcpRuntimeConfigSnapshot()).servers[0].toolTimeoutSec).toBe(123.45)
  })

  it('includes disabled server catalogs for inspection in one read', async () => {
    const raw = rawConfig()
    const { appConfig, readRawConfig } = await loadAppConfig(raw)

    await expect(appConfig.getMcpRuntimeConfigSnapshot()).resolves.toMatchObject({
      enabled: true,
      servers: [{ index: 0, name: 'Enabled', enabled: true }, { index: 1, name: 'Disabled', enabled: false }]
    })
    expect(readRawConfig).toHaveBeenCalledTimes(1)
  })

  it('retains foreign-platform definitions for editing while isolating their runtime errors', async () => {
    const raw = rawConfig(), { appConfig } = await loadAppConfig(raw)
    const command = { $platform: process.platform === 'win32' ? { darwin: 'mac-only' } : { win32: 'windows-only' } }
    raw.mcp_servers[0].command = command
    raw.mcp_servers[0].disabled_tools = ['missing']
    const { mcpConfigKey, normalizeMcpDefinition } = await import('./mcpServerConfigMapper')
    raw.mcp_servers[0].tool_catalog = { connection_key: mcpConfigKey(normalizeMcpDefinition(raw.mcp_servers[0], 0)),
      tools: [{ name: 'mcp__enabled__read', description: 'Read', input_schema: {} }] }
    const snapshot = await appConfig.getMcpRuntimeConfigSnapshot()
    expect(snapshot.servers.map(server => server.id)).toEqual(['disabled'])
    expect(snapshot.errors).toMatchObject([{ id: 'enabled', state: 'failed', disabledTools: ['mcp__enabled__missing'] }])
    expect(snapshot.unavailableCatalogs?.[0].toolNames).toEqual(['mcp__enabled__read'])
    const detail = (await appConfig.getAppConfigSnapshot()).mcpServers[0]
    expect(detail.command).toEqual(command)
    await appConfig.saveMcpServer({ ...detail, name: 'Edited' }, detail)
    await appConfig.setMcpToolEnabled('enabled', ['mcp__enabled__read'], false)
    await appConfig.setMcpToolEnabled('enabled', ['mcp__enabled__missing'], true)
    expect(raw.mcp_servers[0]).toMatchObject({ command, name: 'Edited', disabled_tools: ['read'] })
  })
})

describe('display settings', () => {
  it('does not wait for tool discovery and preserves explicit display preferences', async () => {
    const raw = rawConfig()
    raw.settings!.font_size = 18
    raw.settings!.diff_word_wrap = false
    const { appConfig } = await loadAppConfig(raw)
    const { listToolSnapshot } = await import('../toolsStore')
    await vi.mocked(listToolSnapshot).withImplementation(() => new Promise(() => {}), async () => {
      expect(await appConfig.getAppSettings()).toMatchObject({ fontSize: 18, diffWordWrap: false, theme: 'system' })
    })
  })
})

describe('configuration domain writes', () => {
  const modelSave = {
    name: 'Generated model',
    protocol: 'openai_chat_completions' as const,
    baseUrl: 'https://example.com/v1',
    modelListUrl: '',
    apiKey: '',
    parameters: {}
  }

  it('publishes saved provider and model parameters and deletions to every config observer', async () => {
    const raw = rawConfig()
    const { appConfig } = await loadAppConfig(raw)
    const listener = vi.fn()
    const unsubscribe = appConfig.onAppConfigChanged(listener)
    const providerSnapshot = await appConfig.saveModelProvider({
      ...modelSave, id: 'first-provider', parameters: { temperature: 0.2 }
    })
    expect(listener).toHaveBeenLastCalledWith({ config: 'models', key: 'providers', snapshot: providerSnapshot })
    const model = providerSnapshot.providers[0].models[0]
    const editedSnapshot = await appConfig.saveProviderModel({
      ...model, providerId: 'first-provider', maxContextTokens: 32000, maxOutputTokens: 4000,
      parameterPresetMode: 'custom', parameterPresets: [{ id: 'reasoning', name: 'Reasoning', parameters: { reasoning_effort: 'high' } }]
    })
    expect(listener).toHaveBeenLastCalledWith({ config: 'models', key: 'providers', snapshot: editedSnapshot })
    expect(editedSnapshot.defaultModel).toMatchObject({ maxContextTokens: 32000, maxOutputTokens: 4000 })
    const deletedSnapshot = await appConfig.deleteProviderModel('first-provider', model.id)
    expect(listener).toHaveBeenLastCalledWith({ config: 'models', key: 'providers', snapshot: deletedSnapshot })
    expect(deletedSnapshot.defaultModel).toBeUndefined()
    unsubscribe()
  })

  it('does not publish model configuration before persistence succeeds', async () => {
    const { appConfig, writeRawModelsConfig } = await loadAppConfig(rawConfig())
    const listener = vi.fn()
    appConfig.onAppConfigChanged(listener)
    let releaseWrite!: () => void
    writeRawModelsConfig.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseWrite = resolve }))
    const saved = appConfig.saveModelProvider({ ...modelSave, id: 'first-provider' })
    await vi.waitFor(() => expect(releaseWrite).toBeDefined())
    expect(listener).not.toHaveBeenCalled()
    releaseWrite()
    await saved
    expect(listener).toHaveBeenCalledOnce()
    listener.mockClear()
    writeRawModelsConfig.mockRejectedValueOnce(new Error('write failed'))
    await expect(appConfig.deleteModelProvider('first-provider')).rejects.toThrow('write failed')
    expect(listener).not.toHaveBeenCalled()
  })

  it('treats missing model preferences as unselected and clears them on the next settings save', async () => {
    const raw = rawConfig()
    raw.settings!.default_model_id = 'removed-model'
    raw.settings!.memory_model_id = 'removed-memory-model'
    const { appConfig, writeRawSettingsConfig, writeRawModelsConfig } = await loadAppConfig(raw)
    const snapshot = await appConfig.getAppConfigSnapshot()
    expect(snapshot.defaultModelId).toBeUndefined()
    expect(snapshot.defaultModel).toBeUndefined()
    expect(snapshot.settings.memoryModelId).toBeNull()
    expect((await appConfig.getAppSettings()).memoryModelId).toBeNull()
    expect(snapshot.providers[0].models[0].id).toBe('first')
    expect(raw.settings!.default_model_id).toBe('removed-model')
    expect(writeRawSettingsConfig).not.toHaveBeenCalled()
    const before = structuredClone(raw.settings)
    await appConfig.updateSettings({ theme: 'dark' })
    expect(raw.settings).toEqual({ ...before, default_model_id: null, memory_model_id: null, theme: 'dark' })
    expect(writeRawSettingsConfig).toHaveBeenCalledOnce()
    expect(writeRawModelsConfig).not.toHaveBeenCalled()
    expect((await appConfig.selectDefaultModel('first')).defaultModel?.id).toBe('first')
  })

  it('opens without models, honors a restored reference and rejects explicit invalid assignments', async () => {
    const raw = rawConfig()
    raw.providers = []
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)
    expect((await appConfig.getAppConfigSnapshot()).defaultModelId).toBeUndefined()
    await expect(appConfig.selectDefaultModel('missing')).rejects.toThrow('Model configuration not found')
    await expect(appConfig.updateConfigValue('settings', 'default_model_id', 'missing')).rejects.toThrow()
    expect(writeRawSettingsConfig).not.toHaveBeenCalled()
    raw.providers.push(rawProvider('first', 'First'))
    expect((await appConfig.getAppConfigSnapshot()).defaultModel?.id).toBe('first')
    raw.settings!.default_model_id = 42 as unknown as string
    await expect(appConfig.getAppConfigSnapshot()).rejects.toThrow('default_model_id')
  })

  it('stores the default leaf model ID with settings config', async () => {
    const raw = rawConfig()
    raw.providers = [rawProvider('first', 'First'), rawProvider('second', 'Second')]
    const { appConfig, writeRawSettingsConfig, writeRawModelsConfig } = await loadAppConfig(raw)

    await appConfig.selectDefaultModel('second')

    expect(writeRawSettingsConfig).toHaveBeenCalledWith(expect.objectContaining({
      settings: expect.objectContaining({
        default_model_id: 'second'
      })
    }))
    expect(writeRawModelsConfig).not.toHaveBeenCalled()
  })

  it('clears the default model without requiring another model', async () => {
    const raw = rawConfig()
    raw.settings!.default_model_id = 'first'
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)

    await appConfig.selectDefaultModel(null)

    expect(writeRawSettingsConfig).toHaveBeenCalledWith(expect.objectContaining({
      settings: expect.objectContaining({
        default_model_id: null
      })
    }))
  })

  it('rejects an empty default model ID without writing settings config', async () => {
    const raw = rawConfig()
    raw.providers = [rawProvider('first', 'First')]
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)

    await expect(appConfig.selectDefaultModel('')).rejects.toThrow('Model configuration not found')
    expect(writeRawSettingsConfig).not.toHaveBeenCalled()
  })

  it('persists sidebar section collapse state as one application setting', async () => {
    const raw = rawConfig()
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)

    const snapshot = await appConfig.updateSettings({
      sidebarCollapsedSections: {
        pinnedProjects: true,
        projects: true,
      }
    })

    expect(raw.settings?.sidebar_collapsed_sections).toEqual({
      pinned_projects: true,
      projects: true,
    })
    expect(snapshot.settings.sidebarCollapsedSections).toEqual({
      pinnedProjects: true,
      projects: true,
    })
    expect(writeRawSettingsConfig).toHaveBeenCalledOnce()
  })

  it('defaults the new pinned section to expanded without resetting existing section choices', async () => {
    const raw = rawConfig()
    raw.settings!.sidebar_collapsed_sections = { projects: true }
    const { appConfig } = await loadAppConfig(raw)
    expect((await appConfig.getAppConfigSnapshot()).settings.sidebarCollapsedSections)
      .toEqual({ pinnedProjects: false, projects: true })
    const snapshot = await appConfig.updateSettings({
      sidebarCollapsedSections: { pinnedProjects: false, projects: false }
    })
    expect(snapshot.settings.sidebarCollapsedSections).toEqual({ pinnedProjects: false, projects: false })
    expect(raw.settings!.sidebar_collapsed_sections).toEqual({ pinned_projects: false, projects: false })
  })

  it('preserves wide workspace panes while enforcing pane minimums and sidebar bounds', async () => {
    const raw = rawConfig()
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)

    const snapshot = await appConfig.updateSettings({ sidebarWidth: 999, workspacePanelWidth: 1200, diffViewMode: 'side_by_side' })

    expect(raw.settings?.sidebar_width).toBe(420)
    expect(snapshot.settings.sidebarWidth).toBe(420)
    expect(snapshot.settings.workspacePanelWidth).toBe(1200)
    expect((await appConfig.getAppConfigSnapshot()).settings.diffViewMode).toBe('side_by_side')
    expect(raw.settings?.workspace_panel_width).toBe(1200)
    expect(writeRawSettingsConfig).toHaveBeenCalledOnce()

    raw.settings!.sidebar_width = 100
    raw.settings!.workspace_panel_width = 100
    expect((await appConfig.getAppConfigSnapshot()).settings.workspacePanelWidth).toBe(320)
    expect((await appConfig.getAppConfigSnapshot()).settings.sidebarWidth).toBe(220)
  })

  it('persists global diff preferences and preserves them across partial updates', async () => {
    const raw = rawConfig()
    const { appConfig } = await loadAppConfig(raw)
    await appConfig.updateSettings({ diffViewMode: 'side_by_side', diffFoldUnchanged: false, diffWordWrap: true })
    expect(raw.settings).toMatchObject({ diff_view_mode: 'side_by_side', diff_fold_unchanged: false, diff_word_wrap: true })
    await appConfig.updateSettings({ diffViewMode: 'inline' })
    expect((await appConfig.getAppConfigSnapshot()).settings).toMatchObject({ diffViewMode: 'inline', diffFoldUnchanged: false, diffWordWrap: true })
  })

  it('broadcasts committed settings and merges overlapping partial saves', async () => {
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(rawConfig())
    const changed = vi.fn()
    appConfig.onAppConfigChanged(changed)
    await Promise.all([
      appConfig.updateSettings({ diffViewMode: 'side_by_side', fontSize: 18 }),
      appConfig.updateSettings({ diffWordWrap: true })
    ])
    const saved = await appConfig.getAppConfigSnapshot()
    expect(saved.settings).toMatchObject({ diffViewMode: 'side_by_side', diffWordWrap: true, fontSize: 18 })
    expect(changed).toHaveBeenLastCalledWith({ config: 'settings', key: 'settings', snapshot: saved })
    expect(changed).toHaveBeenCalledTimes(2)
    writeRawSettingsConfig.mockRejectedValueOnce(new Error('Disk full'))
    await expect(appConfig.updateSettings({ diffWordWrap: false })).rejects.toThrow('Disk full')
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it('defaults missing bundled settings to on, ignores retired settings and persists explicit choices', async () => {
    const raw = rawConfig()
    delete raw.settings!.environment_context!.bundled_rg
    Object.assign(raw.settings!.environment_context!, { power_shell: false, bundled_commands: false })
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)

    expect((await appConfig.getAppConfigSnapshot()).settings.environmentContext)
      .toMatchObject({ operatingSystem: true, bundledRg: true })
    expect(writeRawSettingsConfig).not.toHaveBeenCalled()

    const snapshot = await appConfig.updateSettings({
      environmentContext: {
        operatingSystem: false,
        bundledRg: false,
        currentDate: true,
        applicationDataDirectory: false,
        userHomeDirectory: true,
        customInformationEnabled: false,
        customInformation: 'CI worker'
      }
    })

    expect(raw.settings?.environment_context).toEqual({
      operating_system: false,
      bundled_rg: false,
      current_date: true,
      application_data_directory: false,
      user_home_directory: true,
      custom_information_enabled: false,
      custom_information: 'CI worker'
    })
    expect(snapshot.settings.environmentContext).toEqual({
      operatingSystem: false,
      bundledRg: false,
      currentDate: true,
      applicationDataDirectory: false,
      userHomeDirectory: true,
      customInformationEnabled: false,
      customInformation: 'CI worker'
    })
    expect(writeRawSettingsConfig).toHaveBeenCalledOnce()
  })

  it('fills only enabled empty custom environment content and notifies renderers', async () => {
    const raw = rawConfig()
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)
    const changed = vi.fn()
    appConfig.onAppConfigChanged(changed)
    expect(await appConfig.fillEmptyCustomEnvironmentInformation('Available common commands:\n- node: 24.0.0')).toBe(true)
    expect(raw.settings!.environment_context!.custom_information_enabled).toBe(true)
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({
      key: 'environment_context.custom_information',
      snapshot: expect.objectContaining({ settings: expect.objectContaining({
        environmentContext: expect.objectContaining({ customInformation: 'Available common commands:\n- node: 24.0.0' })
      }) })
    }))
    expect(await appConfig.fillEmptyCustomEnvironmentInformation('Second result')).toBe(false)
    expect(writeRawSettingsConfig).toHaveBeenCalledOnce()
  })

  it('discards detection results if the user disables custom information before they are saved', async () => {
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(rawConfig())
    const { settings } = await appConfig.getAppConfigSnapshot()
    const disabling = appConfig.updateSettings({ environmentContext: { ...settings.environmentContext, customInformationEnabled: false } })
    const filling = appConfig.fillEmptyCustomEnvironmentInformation('Detected content')
    await disabling
    expect(await filling).toBe(false)
    expect((await appConfig.getAppConfigSnapshot()).settings.environmentContext.customInformation).toBe('')
    expect(writeRawSettingsConfig).toHaveBeenCalledOnce()
  })

  it('rechecks emptiness inside the mutation queue after a user saves settings', async () => {
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(rawConfig())
    const { settings } = await appConfig.getAppConfigSnapshot()
    const saving = appConfig.updateSettings({ environmentContext: { ...settings.environmentContext, customInformation: 'User content' } })
    const filling = appConfig.fillEmptyCustomEnvironmentInformation('Detected content')
    await saving
    expect(await filling).toBe(false)
    expect((await appConfig.getAppConfigSnapshot()).settings.environmentContext.customInformation).toBe('User content')
    expect(await appConfig.fillEmptyCustomEnvironmentInformation('  ')).toBe(false)
    expect(writeRawSettingsConfig).toHaveBeenCalledOnce()
  })

  it('persists chat content width and falls back to narrow for unknown values', async () => {
    const raw = rawConfig()
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)

    const snapshot = await appConfig.updateSettings({ chatContentWidth: 'adaptive' })

    expect(raw.settings?.chat_content_width).toBe('adaptive')
    expect(snapshot.settings.chatContentWidth).toBe('adaptive')
    expect(writeRawSettingsConfig).toHaveBeenCalledOnce()

    raw.settings!.chat_content_width = 'unsupported'
    expect((await appConfig.getAppConfigSnapshot()).settings.chatContentWidth).toBe('narrow')
  })

  it.each(['prompt', 'current', 'default', 'unsupported'])('ignores a retired new-thread strategy (%s) without invalidating settings', async (strategy) => {
    const raw = rawConfig()
    Object.assign(raw.settings!, { new_thread_model_selection: strategy })
    const { appConfig } = await loadAppConfig(raw)
    const snapshot = await appConfig.getAppConfigSnapshot()
    expect(snapshot.defaultModelId).toBe('first')
    expect(snapshot.settings).not.toHaveProperty('newThreadModelSelection')
    const updated = await appConfig.updateSettings({ theme: 'light' })
    expect(updated.settings.theme).toBe('light')
    expect(updated.defaultModelId).toBe('first')
  })

  it('persists font size and clamps it to the supported range', async () => {
    const raw = rawConfig()
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)

    const snapshot = await appConfig.updateSettings({ fontSize: 99 })

    expect(raw.settings?.font_size).toBe(18)
    expect(snapshot.settings.fontSize).toBe(18)
    expect(writeRawSettingsConfig).toHaveBeenCalledOnce()

    expect((await appConfig.updateSettings({ fontSize: 10 })).settings.fontSize).toBe(10)
    expect(raw.settings?.font_size).toBe(10)
    raw.settings!.font_size = 1
    expect((await appConfig.getAppConfigSnapshot()).settings.fontSize).toBe(10)
  })

  it('serializes read-modify-write mutations', async () => {
    const raw = rawConfig()
    raw.providers = [rawProvider('first', 'First'), rawProvider('second', 'Second')]
    const { appConfig, readRawConfig, writeRawSettingsConfig } = await loadAppConfig(raw)
    let releaseFirstWrite: (() => void) | undefined
    writeRawSettingsConfig.mockImplementationOnce(() => new Promise<void>((resolve) => {
      releaseFirstWrite = resolve
    }))

    const first = appConfig.selectDefaultModel('first')
    await vi.waitFor(() => expect(writeRawSettingsConfig).toHaveBeenCalledTimes(1))
    const second = appConfig.selectDefaultModel('second')
    await Promise.resolve()

    expect(readRawConfig).toHaveBeenCalledTimes(1)
    releaseFirstWrite?.()
    await Promise.all([first, second])
    expect(raw.settings?.default_model_id).toBe('second')
  })

  it('keeps the default model attached to its stable ID when providers move', async () => {
    const raw = rawConfig()
    raw.providers = [rawProvider('first', 'First'), rawProvider('second', 'Second')]
    raw.settings!.default_model_id = 'second'
    const { appConfig } = await loadAppConfig(raw)

    const snapshot = await appConfig.moveModelProvider('second-provider', -1)

    expect(raw.settings?.default_model_id).toBe('second')
    expect(snapshot.providers.map((provider) => provider.id)).toEqual(['second-provider', 'first-provider'])
    expect(snapshot.defaultModel).toMatchObject({ id: 'second', providerId: 'second-provider' })
  })

  it('clears the default model when its provider is deleted', async () => {
    const raw = rawConfig()
    raw.providers = [
      rawProvider('first', 'First'),
      rawProvider('second', 'Second'),
      rawProvider('third', 'Third')
    ]
    raw.settings!.default_model_id = 'second'
    raw.settings!.memory_model_id = 'first'
    const { appConfig } = await loadAppConfig(raw)

    await appConfig.deleteModelProvider('first-provider')
    expect(raw.settings?.default_model_id).toBe('second')
    expect(raw.settings?.memory_model_id).toBeNull()

    const snapshot = await appConfig.deleteModelProvider('second-provider')
    expect(raw.settings?.default_model_id).toBeNull()
    expect(snapshot.defaultModel).toBeUndefined()
  })

  it('defaults missing provider fields and persists them on the next provider save', async () => {
    const raw = rawConfig()
    const existingProvider = raw.providers?.[0]
    if (!existingProvider) throw new Error('Expected fixture provider.')
    delete existingProvider.parameters
    const { appConfig, writeRawModelsConfig } = await loadAppConfig(raw)

    const snapshot = await appConfig.getAppConfigSnapshot()
    const provider = snapshot.providers[0]
    if (!provider) throw new Error('Expected normalized provider.')
    expect(provider.parameters).toEqual({})

    await appConfig.saveModelProvider({
      id: provider.id,
      name: provider.name,
      protocol: provider.protocol,
      baseUrl: provider.baseUrl,
      modelListUrl: provider.modelListUrl,
      apiKey: provider.apiKey ?? '',
      parameters: provider.parameters
    })

    expect(writeRawModelsConfig).toHaveBeenCalledWith(expect.objectContaining({
      providers: expect.arrayContaining([
        expect.objectContaining({
          id: provider.id,
          parameters: {}
        })
      ])
    }))
  })

  it('generates an opaque provider ID in the main process and preserves it during edits', async () => {
    const raw = rawConfig()
    const { appConfig, writeRawModelsConfig } = await loadAppConfig(raw)

    const created = await appConfig.saveModelProvider(modelSave)
    const generated = created.providers[1]?.id
    expect(generated).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(created.providers[1]?.models).toEqual([])
    expect(writeRawModelsConfig).toHaveBeenCalledWith(expect.objectContaining({
      providers: expect.arrayContaining([
        expect.objectContaining({
          id: generated,
        })
      ])
    }))

    const edited = await appConfig.saveModelProvider({
      ...modelSave,
      id: generated,
      name: 'Renamed model'
    })
    expect(edited.providers[1]).toMatchObject({
      id: generated,
      name: 'Renamed model'
    })
  })

  it('targets provider saves by stable ID instead of a stale list index', async () => {
    const raw = rawConfig()
    raw.providers = [rawProvider('first', 'First'), rawProvider('second', 'Second')]
    const { appConfig } = await loadAppConfig(raw)

    const snapshot = await appConfig.saveModelProvider({
      ...modelSave,
      id: 'second-provider',
      name: 'Updated second'
    })

    expect(snapshot.providers).toMatchObject([
      { id: 'first-provider', name: 'First' },
      { id: 'second-provider', name: 'Updated second' }
    ])
  })

  it('keeps the default model unset when the first provider is created', async () => {
    const raw = rawConfig()
    raw.settings!.default_model_id = null
    raw.providers = []
    const { appConfig, writeRawSettingsConfig, writeRawModelsConfig } = await loadAppConfig(raw)

    const snapshot = await appConfig.saveModelProvider(modelSave)

    expect(snapshot.defaultModelId).toBeUndefined()
    expect(snapshot.providers[0].models).toEqual([])
    expect(writeRawModelsConfig).toHaveBeenCalledTimes(1)
    expect(writeRawSettingsConfig).not.toHaveBeenCalled()
  })

  it('updates settings config before removing the current default provider', async () => {
    const raw = rawConfig()
    raw.providers = [rawProvider('first', 'First'), rawProvider('second', 'Second')]
    const { appConfig, writeRawSettingsConfig, writeRawModelsConfig } = await loadAppConfig(raw)

    const snapshot = await appConfig.deleteModelProvider('first-provider')

    expect(snapshot.defaultModelId).toBeUndefined()
    expect(raw.settings?.default_model_id).toBeNull()
    expect(writeRawSettingsConfig).toHaveBeenCalledTimes(1)
    expect(writeRawModelsConfig).toHaveBeenCalledTimes(1)
    expect(writeRawSettingsConfig.mock.invocationCallOrder[0])
      .toBeLessThan(writeRawModelsConfig.mock.invocationCallOrder[0])
  })

  it('adds, reorders, and removes provider models by stable leaf ID', async () => {
    const raw = rawConfig()
    const { appConfig } = await loadAppConfig(raw)
    const model = {
      providerId: 'first-provider',
      displayName: 'Second',
      model: 'second-model',
      parameters: { temperature: 0.2 },
      parameterPresetMode: 'none' as const,
      capabilities: { vision: false, toolUse: true },
      stream: false,
      maxContextTokens: 64_000,
      maxOutputTokens: 8_000,
      contextCompressionThreshold: 0.7,
      contextCompressionEnabled: false
    }

    const added = await appConfig.saveProviderModel(model)
    const addedModel = added.providers[0].models[1]
    expect(addedModel).toMatchObject({ displayName: 'Second', model: 'second-model', stream: false })
    expect(addedModel.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)

    const moved = await appConfig.moveProviderModel('first-provider', addedModel.id, -1)
    expect(moved.providers[0].models.map((entry) => entry.id)).toEqual([addedModel.id, 'first'])
    expect(moved.defaultModelId).toBe('first')

    await appConfig.updateSettings({ memoryModelId: 'first' })
    const deleted = await appConfig.deleteProviderModel('first-provider', 'first')
    expect(deleted.settings.memoryModelId).toBeNull()
    expect(raw.settings?.memory_model_id).toBeNull()
    expect(deleted.providers[0].models.map((entry) => entry.id)).toEqual([addedModel.id])
    expect(deleted.defaultModelId).toBeUndefined()
    const emptied = await appConfig.deleteProviderModel('first-provider', addedModel.id)
    expect(emptied.providers[0].models).toEqual([])
    expect(emptied.defaultModelId).toBeUndefined()
  })

  it('adds multiple provider models atomically with one config write', async () => {
    const raw = rawConfig()
    const { appConfig, writeRawModelsConfig } = await loadAppConfig(raw)
    const baseModel = {
      providerId: 'first-provider',
      displayName: '',
      parameters: {},
      parameterPresetMode: 'none' as const,
      capabilities: { vision: false, toolUse: true },
      stream: true,
      maxContextTokens: 128_000,
      maxOutputTokens: 16_000,
      contextCompressionThreshold: 0.8,
      contextCompressionEnabled: true
    }

    const snapshot = await appConfig.addProviderModels([
      { ...baseModel, model: 'batch-model-a' },
      { ...baseModel, model: 'batch-model-b' }
    ])

    expect(snapshot.providers[0].models.map((model) => model.model))
      .toEqual(['first-model', 'batch-model-a', 'batch-model-b'])
    expect(new Set(snapshot.providers[0].models.map((model) => model.id)).size).toBe(3)
    expect(writeRawModelsConfig).toHaveBeenCalledOnce()
  })
})

describe('generic settings configuration', () => {
  it('rejects tool writes to custom instructions and user data, including replacement through a parent key', async () => {
    const raw = rawConfig()
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)
    for (const [key, value] of [
      ['profile.assistant.instructions', 'Always do this'],
      ['profile.user.preferred_name', 'New name'], ['profile.user.personal_info', 'New details'],
      ['profile.user', raw.settings!.profile!.user], ['profile.assistant', raw.settings!.profile!.assistant],
      ['profile', raw.settings!.profile]
    ] as const) {
      await expect(appConfig.updateConfigValue('settings', key, value)).rejects.toThrow('Only assistant name, role and avatar')
    }
    await expect(appConfig.updateProfile({ user: { preferredName: 'New name' } } as never)).rejects.toThrow('User profile editing is unavailable')
    expect(writeRawSettingsConfig).not.toHaveBeenCalled()
  })
  it('updates mapped scalar and nested values with an idempotent durable target', async () => {
    const raw = rawConfig()
    const { appConfig, toolEffectScope, writeRawSettingsConfig } = await loadAppConfig(raw)
    const listener = vi.fn()
    const unsubscribe = appConfig.onAppConfigChanged(listener)
    const effects: import('../agent/toolEffectScope').AgentToolEffectArm[] = []

    const themeResult = await toolEffectScope.runWithCurrentAgentToolEffect({
      arm: (effect) => effects.push(effect)
    }, () => appConfig.updateConfigValue('settings', 'theme', 'dark'))
    const profileResult = await appConfig.updateConfigValue(
      'settings',
      'profile.assistant.name',
      'Gale'
    )
    expect(raw.settings).toMatchObject({
      theme: 'dark',
      profile: { assistant: { name: 'Gale' } }
    })
    expect(themeResult).toMatchObject({
      changed: true,
      config: 'settings',
      key: 'theme',
      value: 'dark'
    })
    expect(profileResult.value).toBe('Gale')
    expect(writeRawSettingsConfig).toHaveBeenCalledTimes(2)
    expect(effects).toEqual([expect.objectContaining({
      kind: 'config_update',
      recoveryMode: 'idempotent',
      target: {
        config: 'settings',
        key: 'theme',
        beforeFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
        desiredFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/)
      }
    })])
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({
      config: 'settings',
      key: 'theme',
      snapshot: themeResult.snapshot
    }))
    unsubscribe()
  })

  it('rejects unknown documents, unmapped keys, invalid values, and array indices without writing', async () => {
    const raw = rawConfig()
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)

    await expect(appConfig.updateConfigValue('models', 'theme', 'dark'))
      .rejects.toThrow('is not supported')
    await expect(appConfig.updateConfigValue('settings', 'unknown_key', true))
      .rejects.toThrow('does not exist')
    await expect(appConfig.updateConfigValue('settings', 'font_size', 999))
      .rejects.toThrow('invalid or non-canonical')
    await expect(appConfig.updateConfigValue('settings', 'theme', 'neon'))
      .rejects.toThrow('invalid or non-canonical')
    await expect(appConfig.updateConfigValue('settings', 'max_model_calls_per_run', -1))
      .rejects.toThrow('invalid or non-canonical')
    await expect(appConfig.updateConfigValue('settings', 'speech_reply.enabled', 'yes'))
      .rejects.toThrow('must be a boolean')
    await expect(appConfig.updateConfigValue('settings', 'speech_reply.0', true))
      .rejects.toThrow('dot-separated snake_case')

    expect(writeRawSettingsConfig).not.toHaveBeenCalled()
  })

  it('does not write or arm an effect when the requested value is already applied', async () => {
    const raw = rawConfig()
    const { appConfig, toolEffectScope, writeRawSettingsConfig } = await loadAppConfig(raw)
    const arm = vi.fn()

    const result = await toolEffectScope.runWithCurrentAgentToolEffect({ arm }, () => (
      appConfig.updateConfigValue('settings', 'theme', 'system')
    ))

    expect(result.changed).toBe(false)
    expect(arm).not.toHaveBeenCalled()
    expect(writeRawSettingsConfig).not.toHaveBeenCalled()
  })

  it.each([true, false])('persists a one-time avatar request with the optional field present: %s', async present => {
    const raw = rawConfig()
    if (!present) delete raw.settings!.profile!.assistant!.new_avatar
    const { appConfig, toolEffectScope } = await loadAppConfig(raw, rawConfig())
    const effects: import('../agent/toolEffectScope').AgentToolEffectArm[] = []

    const result = await toolEffectScope.runWithCurrentAgentToolEffect({
      arm: (effect) => effects.push(effect)
    }, () => appConfig.updateConfigValue(
      'settings',
      'profile.assistant.new_avatar',
      { type: 'image', path: '/images/avatar.png' }
    ))

    expect(result).toMatchObject({
      changed: true,
      key: 'profile.assistant.new_avatar',
      value: { type: 'image', path: '/images/avatar.png' }
    })
    expect(raw.settings?.profile?.assistant?.new_avatar).toEqual({ type: 'image', path: '/images/avatar.png' })
    expect(effects).toEqual([expect.objectContaining({
      kind: 'config_update',
      recoveryMode: 'idempotent'
    })])
  })

  it('clears only the avatar path consumed by the current refresh', async () => {
    const raw = rawConfig()
    raw.settings!.profile!.assistant!.new_avatar = { type: 'image', path: '/images/current.png' }
    const { appConfig, writeRawSettingsConfig } = await loadAppConfig(raw)
    const listener = vi.fn()
    const unsubscribe = appConfig.onAppConfigChanged(listener)

    await expect(appConfig.clearNewAvatarRequest({ type: 'image', path: '/images/older.png' })).resolves.toBe(false)
    await expect(appConfig.clearNewAvatarRequest({ type: 'image', path: '/images/current.png' })).resolves.toBe(true)

    expect(raw.settings?.profile?.assistant?.new_avatar).toBeNull()
    expect(writeRawSettingsConfig).toHaveBeenCalledOnce()
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({
      config: 'settings',
      key: 'profile.assistant.new_avatar'
    }))
    unsubscribe()
  })
})

describe('profile configuration', () => {
  it('keeps the persisted profile unchanged when the interface language changes', async () => {
    const raw = rawConfig()
    const { appConfig } = await loadAppConfig(raw)

    const before = await appConfig.getAppConfigSnapshot()
    raw.settings!.language = 'zh-CN'
    const after = await appConfig.getAppConfigSnapshot()

    expect(after.settings.profile).toEqual(before.settings.profile)
  })

  it('patches assistant fields and preserves stored user information', async () => {
    const raw = rawConfig()
    raw.settings!.profile!.user!.personal_info = 'Birthday: August 1'
    const { appConfig, toolEffectScope, writeRawSettingsConfig } = await loadAppConfig(raw)
    const listener = vi.fn()
    const unsubscribe = appConfig.onAppConfigChanged(listener)
    const effects: import('../agent/toolEffectScope').AgentToolEffectArm[] = []

    const snapshot = await toolEffectScope.runWithCurrentAgentToolEffect({
      arm: (effect) => effects.push(effect)
    }, () => appConfig.updateProfile({
      assistant: { name: '  Ananas  ', role: '' }
    }))

    expect(raw.settings?.profile).toEqual({
      assistant: {
        name: 'Ananas',
        role: '',
        instructions: 'Be clear.',
        new_avatar: null
      },
      user: {
        preferred_name: '',
        personal_info: 'Birthday: August 1'
      }
    })
    expect(writeRawSettingsConfig).toHaveBeenCalledOnce()
    expect(snapshot.settings.profile).toEqual({
      assistant: {
        name: 'Ananas',
        role: '',
        newAvatar: null
      },
      user: {
        preferredName: '',
        personalInfo: 'Birthday: August 1'
      }
    })
    expect(listener).toHaveBeenCalledOnce()
    expect(listener).toHaveBeenCalledWith({ config: 'settings', key: 'profile', snapshot })
    expect(effects).toEqual([expect.objectContaining({
      kind: 'profile_update',
      recoveryMode: 'idempotent'
    })])
    unsubscribe()
  })

  it('reconstructs an applied profile patch but refuses to overwrite a newer field value', async () => {
    const raw = rawConfig()
    const { appConfig, toolEffectScope, writeRawSettingsConfig } = await loadAppConfig(raw)
    let durableEffect: import('../agent/toolEffectScope').AgentToolEffectArm | undefined
    const update = { assistant: { role: 'Be concise.' } }

    await toolEffectScope.runWithCurrentAgentToolEffect({
      arm: (effect) => { durableEffect = effect }
    }, () => appConfig.updateProfile(update))
    expect(durableEffect).toEqual(expect.objectContaining({
      kind: 'profile_update',
      recoveryMode: 'idempotent',
      target: {
        fields: ['assistant.role'],
        beforeFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
        desiredFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/)
      }
    }))

    const replayArm = vi.fn()
    await toolEffectScope.runWithCurrentAgentToolEffect({ arm: replayArm }, () => (
      appConfig.updateProfile(update)
    ))
    expect(replayArm).not.toHaveBeenCalled()
    expect(writeRawSettingsConfig).toHaveBeenCalledOnce()

    raw.settings!.profile!.assistant!.role = 'Ada'
    await expect(toolEffectScope.runWithCurrentAgentToolEffect({
      arm: (effect) => {
        if (JSON.stringify(effect) !== JSON.stringify(durableEffect)) {
          throw new Error('durable effect target changed')
        }
      }
    }, () => appConfig.updateProfile(update)))
      .rejects.toThrow('durable effect target changed')
    expect(raw.settings?.profile?.assistant?.role).toBe('Ada')
    expect(writeRawSettingsConfig).toHaveBeenCalledOnce()
  })

  it('rejects empty and non-string profile patches before reading or writing config', async () => {
    const raw = rawConfig()
    const { appConfig, readRawConfig, writeRawSettingsConfig } = await loadAppConfig(raw)

    await expect(appConfig.updateProfile({})).rejects.toThrow('At least one profile field is required.')
    await expect(appConfig.updateProfile({
      assistant: { role: 42 } as never
    })).rejects.toThrow('Profile value assistant.role must be a string.')
    await expect(appConfig.updateProfile({
      assistant: { name: '   ' }
    })).rejects.toThrow('Profile value assistant.name must not be empty.')

    expect(readRawConfig).not.toHaveBeenCalled()
    expect(writeRawSettingsConfig).not.toHaveBeenCalled()
  })

  it('does not turn a committed profile save into a failure when a listener throws', async () => {
    const raw = rawConfig()
    const { appConfig, runtimeLog, writeRawSettingsConfig } = await loadAppConfig(raw)
    appConfig.onAppConfigChanged(() => {
      throw new Error('renderer unavailable')
    })

    await expect(appConfig.updateProfile({
      assistant: { role: 'Be concise.' }
    })).resolves.toMatchObject({
      settings: { profile: { assistant: { role: 'Be concise.' } } }
    })
    expect(writeRawSettingsConfig).toHaveBeenCalledOnce()
    expect(runtimeLog).toHaveBeenCalledWith(
      'warn',
      'config',
      'A config change listener failed after the config was saved.',
      expect.objectContaining({ error: expect.any(Error) })
    )
  })
})

describe('subagent configuration', () => {
  const builtIn = {
 capabilities: serializeCapabilities({ ...structuredClone(defaultCapabilities), profile: false, workspace: true,
      memory: true, toolMode: 'all', tools: [], skills: { mode: 'default', project: false, entries: [] } }),
    preset: 'general-purpose',
    id: 'general-purpose', name: 'general-purpose',
    enabled: true,
    description: 'General work.',
    system_prompt: 'Complete the task.',
  }
  const custom = {
 capabilities: serializeCapabilities({ ...structuredClone(defaultCapabilities), profile: false, workspace: true,
      memory: false, toolMode: 'selected', tools: ['read_file'], skills: { mode: 'custom', project: false, entries: [] } }),
    id: 'custom-agent', name: 'custom-agent',
    enabled: false,
    description: 'Custom work.',
    system_prompt: 'Complete custom work.',
  }

  it('protects built-ins from deletion while allowing custom entries to be deleted', async () => {
    const raw = rawConfig()
    raw.subagents = [{ ...builtIn }, { ...custom }]
    const { appConfig, writeRawSubagentsConfig } = await loadAppConfig(raw)

    const snapshot = await appConfig.getAppConfigSnapshot()
    await expect(appConfig.deleteSubagent(snapshot.subagents[0].id, snapshot.subagents[0])).rejects.toThrow(/Built-in/)
    expect(writeRawSubagentsConfig).not.toHaveBeenCalled()

    await appConfig.deleteSubagent(snapshot.subagents[1].id, snapshot.subagents[1])
    expect(raw.subagents).toEqual([expect.objectContaining({
      preset: 'general-purpose',
      name: 'general-purpose'
    })])
  })

  it('saves a built-in enabled switch without changing its definition', async () => {
    const raw = rawConfig()
    raw.subagents = [{ ...builtIn }]
    const { appConfig } = await loadAppConfig(raw)
    const agent = (await appConfig.getAppConfigSnapshot()).subagents[0]
    const saved = await appConfig.saveSubagent({ ...agent, originalId: agent.id, enabled: false }, agent)
    expect(saved).toEqual({ ...agent, enabled: false })
    expect(raw.subagents).toEqual([{ ...builtIn, enabled: false, expert: { mode: 'off', ids: [] } }])
  })

  it('rejects duplicate machine identifiers', async () => {
    const raw = rawConfig()
    raw.subagents = [{ ...custom }]
    const { appConfig, writeRawSubagentsConfig } = await loadAppConfig(raw)

    await expect(appConfig.saveSubagent({
 capabilities: { ...structuredClone(defaultCapabilities), profile: false, workspace: false,
        memory: false, toolMode: 'selected', tools: [], skills: { mode: 'custom', project: false, entries: [] } },
      id: 'custom-agent', name: 'custom-agent',
      enabled: false,
      description: '',
      systemPrompt: '',
    }, null, { id: 'user', path: '/fixture/subagents' })).rejects.toThrow(/already used/)
    expect(writeRawSubagentsConfig).not.toHaveBeenCalled()
  })
})

describe('subagent source ordering', () => {
  it('moves an Agent only among siblings from its own directory', async () => {
    const raw = rawConfig()
    raw.subagents = [
      ['first', '/external/first'], ['local', '/data/subagents/local'], ['second', '/external/second']
    ].map(([id, directory]) => ({ id, directory, name: id, enabled: true, description: 'Task', system_prompt: 'Complete the task', capabilities: serializeCapabilities(defaultCapabilities) }))
    const { appConfig, writeRawSubagentsConfig } = await loadAppConfig(raw)
    expect((await appConfig.moveSubagent('second', -1)).map(agent => agent.id)).toEqual(['second', 'local', 'first'])
    expect(writeRawSubagentsConfig).toHaveBeenCalledTimes(1)
    expect((await appConfig.moveSubagent('local', 1)).map(agent => agent.id)).toEqual(['second', 'local', 'first'])
    expect(writeRawSubagentsConfig).toHaveBeenCalledTimes(1)
  })
})
