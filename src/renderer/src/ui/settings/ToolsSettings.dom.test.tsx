import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { publishSearchTools, refreshSearchTools } from '../searchToolSnapshot'
import { SearchSettingsNavigation } from '../SearchToolSettings'
import { searchToolIds } from '@shared/searchTools'
import userEvent from '@testing-library/user-event'
import { useState, type ComponentProps } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpToolStatus, RuntimeToolStatus } from '@shared/types'
import type { PluginSummary } from '@shared/plugins'
import { ToolsSettings as ToolsSettingsContent } from './ToolsSettings'
import codexPatchSpec from '../../../../main/codexPatchSpec.json'

function ToolsSettings(props: ComponentProps<typeof ToolsSettingsContent>) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  return <><header><div ref={setTarget} /></header><ToolsSettingsContent {...props} actionsTarget={target} /></>
}

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, values?: { effect: string; code: string; count: number }) => {
    if (key === 'search.show_all') return `${key} (+${values?.count})`
    return key === 'plugins.tool_execution_summary' && values ? `${key}: ${values.effect} (${values.code}); ${values.count}` : key
  },
  i18n: { language: 'en' } })
}))

const runtimeToolStatus: RuntimeToolStatus = {
  checkedAt: '',
  tools: [{ name: 'read_call', description: 'Read background call status.', parameters: [] }],
  toolNames: ['read_call']
}

const props = { plugins: [], customTools: [], onConfigChange: vi.fn(), mcpServers: [], mcpStatus: undefined, runtimeToolStatus }

const inputSchema = {
  type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1 } },
  required: ['query'], additionalProperties: false
}
function plugin(id: string, enabled = true): PluginSummary {
  return {
    id, enabled, backendStatus: 'stopped',
    languages: [{ code: 'en', name: 'English', pluginName: `${id} tools` }],
    manifest: { id, name: id, pluginVersion: '1.0.0', apiVersion: 2, description: '', backend: 'backend.cjs',
      tools: [{ id: 'lookup', description: `Look up with ${id}.`, inputSchema, handler: 'lookup', effect: 'read', timeoutSeconds: 30 }] }
  }
}

beforeEach(() => { vi.stubGlobal('gale', { config: { getSearchTools: async () => ({ tools: {}, issues: {} }) }, tools: { get: vi.fn(async () => ({ roots: [], tools: [] })) } }) })

describe('tool catalog', () => {
  it('hides disabled engines until expanded and updates the count after enabling an engine', async () => {
    const user = userEvent.setup()
    const saveSearchTool = vi.fn(async () => ({ tools: { exa_search: { enabled: true } }, issues: { exa_search: 'missing_key' } }))
    vi.stubGlobal('gale', { ...window.gale, config: { ...window.gale.config, saveSearchTool },
      app: { listApiKeyEnvironmentVariables: async () => [] } })
    render(<ToolsSettings {...props} />)
    const more = await screen.findByRole('button', { name: 'search.show_all (+7)', expanded: false })
    expect(screen.getByText('http_request')).toBeVisible()
    expect(screen.getByText('firecrawl_search')).toBeVisible()
    expect(screen.getByText('anysearch_search')).toBeVisible()
    expect(screen.queryByText('exa_search')).toBeNull()
    await user.click(more)
    const exa = screen.getByText('exa_search').closest<HTMLElement>('.search-tool-row')!
    expect(within(exa).getByRole('button', { name: /exa_search:/ })).toHaveAccessibleDescription('capabilities.globally_disabled')
    await user.click(within(exa).getByRole('button', { name: 'search.settings' }))
    await user.click(screen.getByRole('checkbox', { name: 'settings.enabled' }))
    await user.click(screen.getByRole('button', { name: 'common.save' }))
    await user.click(await screen.findByRole('button', { name: 'search.collapse', expanded: true }))
    expect(screen.getByRole('button', { name: 'search.show_all (+6)' })).toBeVisible()
    expect(screen.getByText('exa_search').closest('button')).toHaveAccessibleDescription('search.missing_key')
    expect(screen.queryByText('baidu_search')).toBeNull()
    expect(saveSearchTool).toHaveBeenCalledOnce()
  })

  it('sorts configured tools before incomplete and disabled tools and tests DeepSeek search with its own key', async () => {
    const testSearchTool = vi.fn(async () => ({ count: 1 }))
    const getSearchTools = async () => ({
      tools: { baidu_search: { enabled: true }, deepseek_search: { enabled: true, apiKey: 'search-key' } },
      issues: { baidu_search: 'missing_key' }
    })
    vi.stubGlobal('gale', { ...window.gale, config: { getSearchTools, testSearchTool },
      app: { listApiKeyEnvironmentVariables: async () => [] } })
    render(<ToolsSettings {...props} />)
    await userEvent.click(await screen.findByRole('button', { name: 'search.show_all (+5)' }))
    const panel = within(screen.getByRole('region', { name: 'settings.capability_networkAccess' }))
    const tools = panel.getAllByRole('button', { name: /settings.tools_view_details/ }).map(button => button.querySelector('code')?.textContent)
    expect(tools.slice(0, 6)).toEqual(['http_request', 'firecrawl_search', 'deepseek_search', 'anysearch_search',
      'baidu_search', 'exa_search'])
    const entry = panel.getByText('deepseek_search').closest<HTMLElement>('.search-tool-row')!
    await userEvent.click(within(entry).getByRole('button', { name: 'search.settings' }))
    expect(screen.getByRole('combobox')).toHaveValue('search-key')
    await userEvent.click(screen.getByRole('button', { name: 'search.test' }))
    expect(testSearchTool).toHaveBeenCalledWith('deepseek_search', { enabled: true, apiKey: 'search-key' })
    expect(await screen.findByText('search.success')).toBeVisible()
  })

  it('shows all engines on capability navigation and resets when the catalog is reopened', async () => {
    const navigation = { open: vi.fn(), revealNetwork: { current: true } }
    const catalog = <SearchSettingsNavigation.Provider value={navigation}><ToolsSettings {...props} /></SearchSettingsNavigation.Provider>
    const view = render(catalog)
    expect(await screen.findByRole('button', { name: 'search.collapse' })).toBeVisible()
    expect(screen.getByRole('region', { name: 'settings.capability_networkAccess' })).toHaveFocus()
    expect(screen.getByText('baidu_search')).toBeVisible()
    view.unmount()
    render(catalog)
    expect(await screen.findByRole('button', { name: 'search.show_all (+7)' })).toBeVisible()
    expect(screen.queryByText('baidu_search')).toBeNull()
  })

  it('keeps an entry point with every engine disabled and hides the toggle when all are enabled', async () => {
    render(<ToolsSettings {...props} />)
    await screen.findByText('firecrawl_search')
    const update = (enabled: boolean) => act(() => publishSearchTools({
      tools: Object.fromEntries(searchToolIds.map(id => [id, { enabled }])), issues: {}
    }))
    update(false)
    expect(screen.getByText('http_request')).toBeVisible()
    expect(screen.queryByText('firecrawl_search')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'search.show_all (+9)' }))
    expect(screen.getByText('firecrawl_search')).toBeVisible()
    update(true)
    expect(screen.queryByRole('button', { name: /search\.(collapse|show_all)/ })).toBeNull()
    expect(screen.getAllByRole('button', { name: 'search.settings' })).toHaveLength(searchToolIds.length)
  })

  it('lets users retry a failed settings load from a disabled engine’s gear', async () => {
    const getSearchTools = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ tools: {}, issues: {} })
    vi.stubGlobal('gale', { ...window.gale, config: { getSearchTools } })
    render(<ToolsSettings {...props} />)
    const row = (await screen.findByText('searxng_search')).closest<HTMLElement>('.search-tool-row')!
    expect(within(row).getByRole('button', { name: /searxng_search:/ })).toHaveAccessibleDescription('search.load_failed')
    await userEvent.click(within(row).getByRole('button', { name: 'search.settings' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('checkbox', { name: 'settings.enabled' })).not.toBeChecked()
    await userEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }))
    expect(screen.queryByText('searxng_search')).toBeNull()
    expect(screen.getByRole('button', { name: 'search.show_all (+7)' })).toBeVisible()
  })

  it('keeps the saved search key when an earlier environment refresh finishes late', async () => {
    const original = { tools: { baidu_search: { enabled: true, apiKey: '${OLD_KEY}' } }, issues: { baidu_search: 'missing_variable' } }
    let finish!: (value: typeof original) => void
    const pending = new Promise<typeof original>(resolve => { finish = resolve })
    const getSearchTools = vi.fn().mockResolvedValueOnce(original).mockReturnValue(pending)
    const saveSearchTool = vi.fn(async () => ({ tools: { baidu_search: { enabled: true, apiKey: '${NEW_KEY}' } }, issues: {} }))
    const testSearchTool = vi.fn(async () => ({ count: 1 }))
    vi.stubGlobal('gale', { tools: window.gale.tools, config: { getSearchTools, saveSearchTool, testSearchTool },
      app: { listApiKeyEnvironmentVariables: async () => [{ name: 'NEW_KEY', source: 'envFile', hasValue: true }] } })
    render(<ToolsSettings {...props} />)
    const entry = (await screen.findByText('baidu_search')).closest<HTMLElement>('.search-tool-row')!
    const gear = within(entry).getByRole('button', { name: 'search.settings' })
    await waitFor(() => expect(gear).toBeEnabled())
    expect(within(entry).getByRole('button', { name: /baidu_search:/ })).toHaveAccessibleDescription('search.missing_variable')
    expect(screen.queryByText('exa_search')).toBeNull()
    void refreshSearchTools()
    await userEvent.click(gear)
    await userEvent.click(screen.getByRole('button', { name: 'settings.api_key' }))
    await userEvent.click(await screen.findByRole('option', { name: 'NEW_KEY' }))
    await userEvent.click(screen.getByRole('button', { name: 'search.test' }))
    expect(testSearchTool).toHaveBeenCalledWith('baidu_search', { enabled: true, apiKey: '${NEW_KEY}' })
    expect(saveSearchTool).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
    expect(saveSearchTool).toHaveBeenCalledWith('baidu_search', { enabled: true, apiKey: '${NEW_KEY}' })
    await act(async () => finish(original))
    expect(screen.getByText('baidu_search').closest('button')).not.toHaveAttribute('data-tooltip')
    await userEvent.click(gear)
    expect(screen.getByRole('combobox')).toHaveValue('${NEW_KEY}')
  })

  it('resets detail scrolling between catalog groups but keeps runtime updates in place', async () => {
    const view = render(<ToolsSettings {...props} />)
    const editor = view.container.querySelector<HTMLElement>('.ui-editor')!
    fireEvent.scroll(editor, { target: { scrollTop: 300 } })
    await userEvent.click(screen.getByRole('button', { name: /^settings\.mcp\s*0$/ }))
    expect(editor.scrollTop).toBe(0)
    fireEvent.scroll(editor, { target: { scrollTop: 180 } })
    view.rerender(<ToolsSettings {...props} runtimeToolStatus={{ ...runtimeToolStatus, checkedAt: 'updated' }} />)
    expect(editor.scrollTop).toBe(180)
    await userEvent.click(screen.getByRole('button', { name: /^custom_tools.builtin/ }))
    expect(editor.scrollTop).toBe(0)
  })

  it('switches and copies patch formats from one catalog entry and resets on reopen', async () => {
    const user = userEvent.setup()
    const writeText = vi.spyOn(navigator.clipboard, 'writeText')
    const json = { name: 'apply_patch', description: 'Patch with JSON arguments.',
      parameters: { type: 'object', properties: { patch: { type: 'string' } }, required: ['patch'], additionalProperties: false } }
    render(<ToolsSettings {...props} runtimeToolStatus={{ checkedAt: '', toolNames: ['apply_patch'], tools: [
      { name: json.name, description: json.description, parameters: [], inputSchema: json.parameters, freeformDefinition: codexPatchSpec }
    ] }} />)
    const entry = screen.getByRole('button', { name: 'apply_patch: settings.tools_view_details' })
    await user.click(entry)
    const dialog = screen.getByRole('dialog')
    const displayed = () => JSON.parse(dialog.querySelector('pre')!.textContent!)
    expect(within(dialog).getByRole('radio', { name: 'apply_patch (JSON)' })).toBeChecked()
    expect(displayed()).toEqual(json)
    await user.click(within(dialog).getByRole('button', { name: 'common.copy' }))
    expect(JSON.parse(writeText.mock.lastCall![0])).toEqual(json)
    await user.click(within(dialog).getByRole('radio', { name: 'apply_patch (Freeform)' }))
    expect(displayed()).toEqual(codexPatchSpec)
    expect(within(dialog).getByText('settings.tool_definition_freeform_hint')).toBeVisible()
    await user.click(within(dialog).getByRole('button', { name: 'common.copy' }))
    expect(JSON.parse(writeText.mock.lastCall![0])).toEqual(codexPatchSpec)
    await user.keyboard('{Escape}')
    await user.click(entry)
    expect(screen.getByRole('radio', { name: 'apply_patch (JSON)' })).toBeChecked()
  })

  it('shows approval parameters only in the smart JSON preview', async () => {
    const user = userEvent.setup()
    const normal = { name: 'apply_patch', description: '', parameters: { type: 'object', properties: { patch: { type: 'string' } } } }
    const smart = { ...normal, parameters: { ...normal.parameters, properties: { ...normal.parameters.properties, needs_approval: { type: 'boolean', default: true } } } }
    render(<ToolsSettings {...props} runtimeToolStatus={{ checkedAt: '', toolNames: ['apply_patch'], tools: [{ name: 'apply_patch', description: '', parameters: [],
      inputSchema: normal.parameters, smartApprovalInputSchema: smart.parameters, freeformDefinition: codexPatchSpec }] }} />)
    await user.click(screen.getByRole('button', { name: 'apply_patch: settings.tools_view_details' }))
    const dialog = screen.getByRole('dialog'), displayed = () => JSON.parse(dialog.querySelector('pre')!.textContent!)
    expect(displayed()).toEqual(smart)
    for (const name of ['chat.access_strict_approval', 'chat.access_full']) {
      await user.click(within(dialog).getByRole('radio', { name })); expect(displayed()).toEqual(normal)
    }
    await user.click(within(dialog).getByRole('radio', { name: 'chat.access_smart_approval' })); expect(displayed()).toEqual(smart)
    await user.click(within(dialog).getByRole('radio', { name: 'apply_patch (Freeform)' })); expect(displayed()).toEqual(codexPatchSpec)
    await user.click(within(dialog).getByRole('radio', { name: 'chat.access_strict_approval' }))
    expect(displayed()).toEqual(codexPatchSpec)
    await user.click(within(dialog).getByRole('radio', { name: 'apply_patch (JSON)' }))
    expect(displayed()).toEqual(normal)
  })

  it('copies the same flat shell definition shown in each approval mode', async () => {
    const user = userEvent.setup()
    const writeText = vi.spyOn(navigator.clipboard, 'writeText')
    const schema = { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] }
    const smart = { ...schema, properties: { ...schema.properties, needs_approval: { type: 'boolean' } }, required: ['command', 'needs_approval'] }
    const shell = { name: 'pwsh', capabilityId: 'run_shell', description: 'Run PowerShell.', parameters: [], inputSchema: schema, smartApprovalInputSchema: smart }
    render(<ToolsSettings {...props} runtimeToolStatus={{ checkedAt: '', toolNames: ['pwsh'], tools: [shell] }} />)
    await user.click(screen.getByRole('button', { name: 'pwsh: settings.tools_view_details' }))
    const dialog = screen.getByRole('dialog')
    for (const [name, parameters] of [['chat.access_strict_approval', schema], ['chat.access_smart_approval', smart], ['chat.access_full', schema]] as const) {
      await user.click(within(dialog).getByRole('radio', { name }))
      const displayed = dialog.querySelector('pre')!.textContent!
      expect(JSON.parse(displayed)).toEqual({ name: shell.name, description: shell.description, parameters })
      await user.click(within(dialog).getByRole('button', { name: 'common.copy' }))
      expect(writeText).toHaveBeenLastCalledWith(displayed)
    }
  })

  it('groups every built-in and framework tool under its matching capability', async () => {
    render(<ToolsSettings {...props} />)
    await userEvent.click(await screen.findByRole('button', { name: /search\.show_all/ }))
    const expected = {
      planning: ['write_todos'],
      request_user_input: ['request_user_input'],
      subagents: ['start_subagent', 'read_subagent', 'wait_subagent', 'cancel_subagent'],
      backgroundTools: ['read_call', 'read_call_output', 'write_call', 'wait_call', 'cancel_call'],
      fileRead: ['list_directory', 'directory_tree', 'get_file_info', 'read_file', 'read_multiple_files', 'view_image', 'view_multiple_images'],
      fileWrite: ['create_directory', 'document_to_markdown', 'write_file', 'apply_patch', 'get_file_edit_diff', 'restore_file_edit', 'move_file', 'delete_file'],
      commandExecution: ['run_shell'],
      networkAccess: ['http_request', 'firecrawl_search', 'anysearch_search', 'baidu_search', 'deepseek_search', 'exa_search', 'tavily_search', 'brave_search', 'perplexity_search', 'searxng_search'],
      configuration: ['update_config']
    }
    for (const [group, names] of Object.entries(expected)) {
      expect(within(screen.getByRole('region', { name: `settings.capability_${group}` })).getAllByRole('button', { name: /settings.tools_view_details/ }).map(button => button.querySelector('code')?.textContent)).toEqual(names)
    }
    for (const group of ['profile', 'environment', 'workspaceContext', 'applicationEnvironment', 'skills', 'memory_recall', 'memory']) {
      expect(screen.queryByText(`settings.capability_${group}`)).not.toBeInTheDocument()
    }
  })

  it('shows the runtime Shell name in the command capability group', () => {
    render(<ToolsSettings {...props} runtimeToolStatus={{ checkedAt: '', toolNames: ['zsh'], tools: [
      { name: 'zsh', capabilityId: 'run_shell', description: 'Run Z shell.', parameters: [] }
    ] }} />)
    expect(screen.getByRole('button', { name: /^zsh:/ })).toBeEnabled()
    expect(screen.queryByRole('button', { name: /^run_shell:/ })).not.toBeInTheDocument()
  })

  it('retains empty MCP server groups and shows import only for a writable source', async () => {
    vi.stubGlobal('gale', { tools: { get: vi.fn(async () => ({ roots: [{ id: 'user', name: 'User', source: 'user', path: '/tools' }], tools: [] })) } })
    const view = render(<ToolsSettings {...props} />)
    expect(screen.queryByRole('button', { name: 'custom_tools.import' })).not.toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: /^settings.skill_group_user/ }))
    expect(screen.getByRole('button', { name: 'custom_tools.import' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: /^settings\.mcp\s*0$/ }))
    expect(screen.queryByRole('button', { name: 'custom_tools.import' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^settings.skill_group_user/ }))
    expect(screen.getByRole('button', { name: 'custom_tools.import' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: /^custom_tools.builtin/ }))
    expect(screen.queryByRole('button', { name: 'custom_tools.import' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^settings\.mcp\s*0$/ }))
    expect(screen.getByRole('button', { name: /^custom_tools\.all\s*0$/ })).toBeVisible()
    expect(screen.getByText('settings.tools_mcp_empty')).toBeVisible()
    view.rerender(<ToolsSettings {...props} mcpStatus={{
      servers: [{ id: 'empty', index: 0, name: 'Empty MCP', type: 'http', state: 'stopped', toolCount: 0, toolNames: [] }],
      loaded: [], tools: [], toolNames: [], errors: []
    }} />)
    expect(screen.getByText('Empty MCP')).toBeVisible()
    expect(screen.getByText('settings.tools_mcp_server_empty')).toBeVisible()
  })

  it('allows inspecting every catalog entry even before runtime definitions are available', async () => {
    const user = userEvent.setup()
    const view = render(<ToolsSettings {...props} runtimeToolStatus={undefined} />)
    for (const name of ['update_memory', 'start_subagent', 'write_call', 'read_call', 'read_file']) {
      const button = screen.getByRole('button', { name: `${name}: settings.tools_view_details` })
      expect(button).toBeEnabled()
      await user.click(button)
      const dialog = screen.getByRole('dialog', { name })
      expect(within(dialog).getByRole('status')).toHaveTextContent('settings.tool_definition_unavailable')
      expect(within(dialog).getByRole('button', { name: 'common.copy' })).toBeDisabled()
      expect(dialog.querySelector('pre')).toBeNull()
      await user.keyboard('{Escape}')
    }
    await user.click(screen.getByRole('button', { name: 'read_call: settings.tools_view_details' }))
    view.rerender(<ToolsSettings {...props} />)
    expect(screen.getByRole('dialog')).toHaveTextContent('Read background call status.')
  })

  it('groups plugin declarations by source and copies the complete model definition even when disabled', async () => {
    const user = userEvent.setup()
    const writeText = vi.spyOn(navigator.clipboard, 'writeText')
    const onConfigChange = vi.fn()
    render(<ToolsSettings {...props} onConfigChange={onConfigChange} plugins={[plugin('first'), plugin('second', false)]} />)
    await user.click(screen.getByRole('button', { name: /^plugins\.title\s*2$/ }))
    const first = screen.getByRole('region', { name: 'first tools' })
    const second = screen.getByRole('region', { name: 'second tools' })
    expect(within(first).getByRole('button', { name: /^plugin__first__lookup:/ })).toBeEnabled()
    expect(within(second).getByRole('button', { name: /^plugin__second__lookup:/ })).toHaveAccessibleDescription('capabilities.globally_disabled')
    expect(within(second).getByText('plugin__second__lookup')).toHaveClass('ui-resource-unavailable')
    expect(within(second).queryByText('settings.disabled')).toBeNull()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'custom_tools.import' })).not.toBeInTheDocument()
    await user.click(within(second).getByRole('button', { name: /^plugin__second__lookup:/ }))
    const dialog = screen.getByRole('dialog')
    const expected = { name: 'plugin__second__lookup', description: 'Look up with second.', parameters: inputSchema }
    expect(within(dialog).getByText('plugins.tool_execution_summary: plugins.effect_read (read); 30')).toBeVisible()
    expect(JSON.parse(dialog.querySelector('pre')!.textContent!)).toEqual(expected)
    await user.click(within(dialog).getByRole('button', { name: 'common.copy' }))
    expect(JSON.parse(writeText.mock.calls[0][0])).toEqual(expected)
    expect(onConfigChange).not.toHaveBeenCalled()
  })

  it('marks disabled plugin tools with a reason and updates their appearance when re-enabled', async () => {
    const source = plugin('source')
    const view = render(<ToolsSettings {...props} plugins={[{ ...source, capabilityChoices: { tool: { lookup: false } } }]} />)
    await userEvent.click(screen.getByRole('button', { name: /^plugins\.title\s*1$/ }))
    const entry = screen.getByRole('button', { name: /^plugin__source__lookup:/ })
    expect(entry).toHaveAccessibleDescription('plugins.tool_disabled')
    expect(entry).toHaveAttribute('data-tooltip', 'plugins.tool_disabled')
    expect(within(entry).getByText('plugin__source__lookup')).toHaveClass('ui-resource-unavailable')
    await userEvent.click(entry)
    expect(screen.getByRole('dialog')).toHaveTextContent('Look up with source.')
    view.rerender(<ToolsSettings {...props} plugins={[source]} />)
    expect(entry).not.toHaveAttribute('data-tooltip')
    expect(within(entry).getByText('plugin__source__lookup')).not.toHaveClass('ui-resource-unavailable')
    view.rerender(<ToolsSettings {...props} plugins={[{ ...source, error: 'Invalid plugin definition.' }]} />)
    expect(entry).toHaveAccessibleDescription('Invalid plugin definition.')
    expect(within(entry).getByText('plugin__source__lookup')).toHaveClass('ui-resource-unavailable')
  })

  it('refreshes open plugin definitions and closes details after uninstall', async () => {
    const user = userEvent.setup()
    const source = plugin('source')
    const view = render(<ToolsSettings {...props} plugins={[source]} />)
    await user.click(screen.getByRole('button', { name: /^plugins\.title\s*1$/ }))
    await user.click(screen.getByRole('button', { name: /^plugin__source__lookup:/ }))
    view.rerender(<ToolsSettings {...props} plugins={[{ ...source, backendStatus: 'failed', backendError: 'Backend exited',
      manifest: { ...source.manifest!, tools: [{ ...source.manifest!.tools[0], description: 'Updated lookup.', effect: 'confirm', timeoutSeconds: 300 }] }
    }]} />)
    expect(screen.getByRole('dialog')).toHaveTextContent('Updated lookup.')
    expect(within(screen.getByRole('dialog')).getByText('plugins.tool_execution_summary: plugins.effect_confirm (confirm); 300')).toBeVisible()
    view.rerender(<ToolsSettings {...props} plugins={[]} />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByText('plugins.tools_catalog_empty')).toBeVisible()
  })

  it('distinguishes unavailable plugin declarations from an empty catalog', async () => {
    const user = userEvent.setup()
    const source = plugin('ui-only')
    const view = render(<ToolsSettings {...props} plugins={[{ ...source, manifest: { ...source.manifest!, tools: [] } }]} />)
    await user.click(screen.getByRole('button', { name: /^plugins\.title\s*0$/ }))
    expect(screen.getByText('plugins.tools_catalog_empty')).toBeVisible()
    expect(screen.queryByRole('region', { name: 'ui-only tools' })).not.toBeInTheDocument()
    view.rerender(<ToolsSettings {...props} pluginError="Could not read the plugin directory." />)
    expect(screen.getByRole('alert')).toHaveTextContent('Could not read the plugin directory.')
    expect(screen.queryByText('plugins.tools_catalog_empty')).not.toBeInTheDocument()
    view.rerender(<ToolsSettings {...props} plugins={[{ id: 'broken', enabled: false, backendStatus: 'stopped', error: 'Invalid PLUGIN.json.' }]} />)
    expect(within(screen.getByRole('region', { name: 'broken' })).getByRole('alert')).toHaveTextContent('Invalid PLUGIN.json.')
    expect(screen.queryByText('plugins.tools_catalog_empty')).not.toBeInTheDocument()
  })

  it.each(['stopped', 'failed', 'starting', 'ready'] as const)('keeps MCP definitions inspectable when the source is %s', async (state) => {
    const status: McpToolStatus = {
      servers: [{ id: 'source', index: 0, name: 'Source', type: 'http', state, toolCount: 1, toolNames: ['lookup'] }],
      loaded: [{ id: 'source', index: 0, name: 'Source', toolCount: 1, toolNames: ['lookup'] }],
      tools: [{ name: 'lookup', description: 'Look up a record.', parameters: [] }],
      toolNames: ['lookup'], errors: []
    }
    const view = render(<ToolsSettings {...props} mcpStatus={status} />)
    await userEvent.click(screen.getByRole('button', { name: /^settings\.mcp\s*1$/ }))
    const button = screen.getByRole('button', { name: 'lookup: settings.tools_view_details' })
    expect(button).toBeEnabled()
    expect(screen.queryByText('settings.load_failed')).not.toBeInTheDocument()
    await userEvent.click(button)
    expect(screen.getByRole('dialog')).toHaveTextContent('Look up a record.')
    view.rerender(<ToolsSettings {...props} mcpStatus={{ ...status, tools: [] }} />)
    const dialog = screen.getByRole('dialog', { name: 'lookup' })
    expect(within(dialog).getByRole('status')).toHaveTextContent('settings.tool_definition_unavailable')
    expect(within(dialog).getByRole('button', { name: 'common.copy' })).toBeDisabled()
  })
})
