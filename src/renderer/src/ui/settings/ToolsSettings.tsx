import { useContext, useId, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import {
  toolGroupOrder,
  orderedToolCatalog,
  runtimeToolSelectionId
} from '@shared/toolRegistry'
import type { McpServerConfigDetail, McpToolStatus, RuntimeToolDefinition, RuntimeToolStatus } from '@shared/types'
import { ContentPreviewDialog } from './ContentPreviewDialog'
import { toolDefinitionText } from './toolDefinitionText'
import { CustomToolsGroup } from './CustomToolsGroup'
import type { AppConfigSnapshot } from '@shared/types'
import type { ToolPackage } from '@shared/toolPackages'
import { pluginDisplayText, type PluginSummary } from '@shared/plugins'
import { pluginToolName, type PluginToolDefinition } from '@shared/pluginTools'
import { pluginCapabilityEnabled } from '@shared/pluginCapabilities'
import { SearchSettingsNavigation, useSearchToolSettings } from '../SearchToolSettings'
import { SegmentedControl } from '../SegmentedControl'
import type { AgentAccessMode } from '@shared/agentTypes'

interface ToolsSettingsProps {
  actionsTarget?: HTMLElement | null
  plugins: PluginSummary[]
  pluginError?: string
  customTools: ToolPackage[]
  onConfigChange: Dispatch<SetStateAction<AppConfigSnapshot | undefined>>
  mcpServers: McpServerConfigDetail[]
  mcpStatus: McpToolStatus | undefined
  runtimeToolStatus: RuntimeToolStatus | undefined
}

type CatalogEntry = (RuntimeToolDefinition | { name: string; description?: undefined }) & {
  inactiveReason?: string
  pluginTool?: PluginToolDefinition
}
interface ToolDisplayGroup {
  id: string
  name: string
  tools: CatalogEntry[]
  inactiveReason?: string
  error?: string
}

export function mcpToolDisplayGroups(
  status: McpToolStatus | undefined,
  configuredServers: McpServerConfigDetail[],
  disabledReason = 'MCP tool is disabled'
): ToolDisplayGroup[] {
  const definitions = new Map<string, RuntimeToolDefinition[]>()
  for (const tool of status?.tools ?? []) {
    definitions.set(tool.name, [...(definitions.get(tool.name) ?? []), tool])
  }
  const refs = configuredServers.length > 0
    ? configuredServers
    : (status?.servers ?? [])
  const groups: ToolDisplayGroup[] = refs.map((server) => {
    const loaded = status?.loaded.find((item) =>
      item.id === server.id && item.index === server.index
    )
    const runtime = status?.servers.find(item => item.id === server.id)
    const tools = (loaded?.toolNames ?? []).map((name) => {
      const matches = definitions.get(name) ?? []
      const definition = matches.shift()
      definitions.set(name, matches)
      return { ...(definition ?? { name }), inactiveReason: ('enabled' in server && !server.enabled || runtime?.disabledTools?.includes(name)) ? disabledReason : undefined }
    })
    return {
      id: `${server.id}:${server.index}`,
      name: server.name,
      tools
    }
  })
  const otherTools = [...definitions.values()].flat()
  if (otherTools.length > 0) {
    groups.push({
      id: 'other',
      name: '',
      tools: otherTools
    })
  }
  return groups
}

export function ToolsSettings({ actionsTarget, plugins, pluginError, customTools, onConfigChange, mcpServers, mcpStatus, runtimeToolStatus }: ToolsSettingsProps) {
  const reasonId = useId()
  const [showAllSearch, setShowAllSearch] = useState(false)
  const search = useSearchToolSettings(showAllSearch)
  const navigation = useContext(SearchSettingsNavigation)
  const networkSection = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (!navigation?.revealNetwork.current || !networkSection.current) return
    if (!showAllSearch) {
      setShowAllSearch(true)
      return
    }
    navigation.revealNetwork.current = false
    networkSection.current.focus({ preventScroll: true })
    networkSection.current.scrollIntoView({ block: 'center' })
  }, [navigation, showAllSearch])
  const { t, i18n } = useTranslation()
  const [selectedGroup, setSelectedGroup] = useState<'builtin' | 'mcp' | 'plugins' | 'customTools'>('builtin')
  const [selectedToolKey, setSelectedToolKey] = useState<string>()
  const [selectedFormat, setSelectedFormat] = useState<'json' | 'freeform'>('json')
  const [previewAccessMode, setPreviewAccessMode] = useState<AgentAccessMode>('smart_approval')
  const renderGroupTitle = (label: string) => (
    <strong className="settings-tool-group-title">{label}</strong>
  )
  const mcpGroups = useMemo(
    () => mcpToolDisplayGroups(mcpStatus, mcpServers, t('settings.mcp_tool_disabled')),
    [mcpServers, mcpStatus, t]
  )
  const pluginGroups = useMemo<ToolDisplayGroup[]>(() => plugins
    .filter(plugin => plugin.manifest?.tools.length || plugin.error)
    .map(plugin => {
      const inactiveReason = plugin.error || (!plugin.enabled ? t('capabilities.globally_disabled') : undefined)
      return {
        id: plugin.id,
        name: pluginDisplayText(plugin, i18n.language),
        inactiveReason,
        error: plugin.error,
        tools: (plugin.manifest?.tools ?? []).map(tool => ({
          name: pluginToolName(plugin.id, tool.id),
          description: tool.description,
          inactiveReason: inactiveReason || (!pluginCapabilityEnabled(plugin.capabilityChoices, 'tool', tool.id) ? t('plugins.tool_disabled') : undefined),
          inputSchema: tool.inputSchema,
          pluginTool: tool,
          parameters: []
        }))
      }
    }), [plugins, i18n.language, t])
  const catalogGroups = { mcp: mcpGroups, plugins: pluginGroups }
  const catalogLabels = { builtin: 'custom_tools.builtin', mcp: 'settings.mcp', plugins: 'plugins.title' }
  const toolDefinitions = useMemo(() => new Map<string, CatalogEntry>([
    ...(runtimeToolStatus?.tools ?? []).map((tool): [string, RuntimeToolDefinition] => [
      `runtime:${runtimeToolSelectionId(tool)}`, tool
    ]),
    ...mcpGroups.flatMap((group) => group.tools.map((tool, index): [string, CatalogEntry] => [
      `mcp:${group.id}:${tool.name}:${index}`, tool
    ])),
    ...pluginGroups.flatMap((group) => group.tools.map((tool, index): [string, CatalogEntry] => [
      `plugins:${group.id}:${tool.name}:${index}`, tool
    ]))
  ]), [runtimeToolStatus, mcpGroups, pluginGroups])
  const selectedEntry = selectedToolKey ? toolDefinitions.get(selectedToolKey) : undefined
  const selectedTool = selectedEntry && 'parameters' in selectedEntry ? selectedEntry : undefined
  const selectedName = selectedEntry?.name ?? (selectedToolKey?.startsWith('runtime:') ? selectedToolKey.slice('runtime:'.length) : undefined)
  const selectedVariant = selectedTool?.definitionVariants?.find(variant => variant.format === selectedFormat)
    ?? selectedTool?.definitionVariants?.[0]
  const smartDefinition = previewAccessMode === 'smart_approval' && selectedVariant?.format !== 'freeform'
    ? selectedTool?.smartApprovalDefinition : undefined
  const selectedToolText = smartDefinition ? JSON.stringify(smartDefinition, null, 2) : selectedVariant ? JSON.stringify(selectedVariant.definition, null, 2)
    : selectedTool ? toolDefinitionText(selectedTool) : ''
  function renderToolRow(key: string, catalogName: string) {
    const entry = toolDefinitions.get(key)
    const name = entry?.name ?? catalogName
    const engine = key.startsWith('runtime:') ? search.entry(catalogName) : undefined
    const inactiveReason = engine?.reason ?? entry?.inactiveReason
    const button = (
      <button
        aria-label={`${name}: ${t('settings.tools_view_details')}`}
        aria-describedby={inactiveReason ? `${reasonId}-${key}` : undefined}
        data-tooltip={inactiveReason}
        className="settings-tool-catalog-row"
        key={key}
        type="button"
        onClick={() => { setSelectedFormat('json'); setSelectedToolKey(key) }}
      >
        <code className={`settings-tool-catalog-name ui-tool-name ${engine?.disabled ? 'ui-resource-disabled' : inactiveReason ? 'ui-resource-unavailable' : ''}`}>{name}</code>
        {inactiveReason && <span id={`${reasonId}-${key}`} hidden>{inactiveReason}</span>}
      </button>
    )
    return engine ? <span className="search-tool-row" key={key}>{button}{engine.button}</span> : button
  }

  return (
    <>
      {search.dialog}
      <CustomToolsGroup actionsTarget={actionsTarget} tools={customTools} onConfigChange={onConfigChange} onSelectCustom={() => setSelectedGroup('customTools')}
        catalogKey={selectedGroup}
        catalogNavigation={<>{(['builtin', 'mcp', 'plugins'] as const).map(group => <button key={group} type="button"
          className={`ui-list-item ui-list-item-split${selectedGroup === group ? ' active' : ''}`} aria-pressed={selectedGroup === group}
          onClick={() => { setSelectedGroup(group); setSelectedToolKey(undefined) }}>
          <strong>{t(catalogLabels[group])}</strong>
          <em>{group === 'builtin' ? orderedToolCatalog.length : catalogGroups[group].reduce((total, source) => total + source.tools.length, 0)}</em>
        </button>)}</>}
        catalogView={selectedGroup === 'customTools' ? undefined : selectedGroup === 'mcp' || selectedGroup === 'plugins' ? <div className="ui-form-section settings-tool-group">
          {renderGroupTitle(t(catalogLabels[selectedGroup]))}
          {selectedGroup === 'plugins' && pluginError && <div className="ui-note ui-note-danger" role="alert">{t('plugins.load_failed')} {pluginError}</div>}
          <div className="settings-tool-source-groups">
            {catalogGroups[selectedGroup].map(group => <section className="settings-tool-source-group" key={group.id}
              aria-label={group.name || t('settings.tools_mcp_other')}>
              <div className="settings-tool-source-group-header ui-row"><strong className={group.inactiveReason ? 'ui-resource-unavailable' : undefined} data-tooltip={group.inactiveReason}>{group.name || t('settings.tools_mcp_other')}</strong>
                <small>{t('settings.tools_count', { count: group.tools.length })}</small>
              </div>
              {group.error && <div className="ui-note ui-note-danger" role="alert">{group.error}</div>}
              <div className="settings-tool-catalog">
                {group.tools.map((tool, index) => renderToolRow(`${selectedGroup}:${group.id}:${tool.name}:${index}`, tool.name))}
                {!group.tools.length && !group.error && <div className="ui-field-hint">{t('settings.tools_mcp_server_empty')}</div>}
              </div>
            </section>)}
            {!catalogGroups[selectedGroup].length && !(selectedGroup === 'plugins' && pluginError) && <div className="ui-field-hint">
              {t(selectedGroup === 'mcp' ? 'settings.tools_mcp_empty' : 'plugins.tools_catalog_empty')}
            </div>}
          </div>
        </div> : <div className="ui-form-section">
          {renderGroupTitle(t('custom_tools.builtin'))}
          <small className="ui-field-hint">{t('settings.tools_page_hint')}</small>
          {toolGroupOrder.filter(group => orderedToolCatalog.some(tool => (tool.feature ?? tool.id) === group)).map(group =>
            <section className="settings-tool-catalog" key={group} aria-label={t(`settings.capability_${group}`)}
              ref={group === 'networkAccess' ? networkSection : undefined} tabIndex={group === 'networkAccess' ? -1 : undefined}>
              {renderGroupTitle(`${t(`settings.capability_${group}`)}：`)}
              {(group === 'networkAccess' ? search.tools : orderedToolCatalog.filter(tool => (tool.feature ?? tool.id) === group))
                .map(tool => renderToolRow(`runtime:${tool.id}`, tool.id))}
              {group === 'networkAccess' && search.disabledCount > 0 && (
                <button type="button" className="ui-link-button ui-text-link" aria-expanded={showAllSearch}
                  onClick={() => setShowAllSearch(value => !value)}>
                  {showAllSearch ? t('search.collapse') : t('search.show_all', { count: search.disabledCount })}
                </button>
              )}
            </section>)}
        </div>}
      />

      {selectedName && <ContentPreviewDialog title={selectedName} description={t('settings.tool_definition_hint')}
        copyText={selectedToolText} onClose={() => setSelectedToolKey(undefined)}>
        {selectedEntry?.pluginTool && <p className="settings-tool-execution-summary">{t('plugins.tool_execution_summary', {
          effect: t(`plugins.effect_${selectedEntry.pluginTool.effect}`), code: selectedEntry.pluginTool.effect,
          count: selectedEntry.pluginTool.timeoutSeconds
        })}</p>}
        {selectedTool?.smartApprovalDefinition && <div className="settings-tool-definition-formats">
          <SegmentedControl<AgentAccessMode> ariaLabel={t('chat.access_mode')} value={previewAccessMode} onChange={setPreviewAccessMode}
            options={(['strict_approval', 'smart_approval', 'full_access'] as const).map(value => ({ value,
              label: t(value === 'full_access' ? 'chat.access_full' : `chat.access_${value}`) }))} />
        </div>}
        {selectedTool?.definitionVariants && selectedVariant && <div className="settings-tool-definition-formats">
          <SegmentedControl<'json' | 'freeform'> ariaLabel={t('settings.tool_definition_format')} value={selectedVariant.format} onChange={setSelectedFormat}
            options={selectedTool.definitionVariants.map(variant => ({ value: variant.format,
              label: `${selectedTool.name} (${variant.format === 'json' ? 'JSON' : 'Freeform'})` }))} />
          <small className="ui-field-hint">{t(`settings.tool_definition_${selectedVariant.format}_hint`)}</small>
        </div>}
        {selectedTool ? <pre className="ui-code-block settings-code-preview-code">{selectedToolText}</pre>
          : <p role="status">{t('settings.tool_definition_unavailable')}</p>}
      </ContentPreviewDialog>}
    </>
  )
}
