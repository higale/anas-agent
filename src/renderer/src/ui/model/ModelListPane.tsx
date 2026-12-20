import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { ChevronRight, ExternalLink, Plus } from 'lucide-react'
import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { modelTemplateTree } from '@shared/modelTemplates'
import type { ModelTemplateTreeNode } from '@shared/modelTemplates'
import type { AppConfigSnapshot } from '@shared/types'
import { DropdownMenuContent, DropdownMenuRoot, DropdownMenuSubContent, DropdownMenuTrigger } from '../DropdownMenuShell'
import { notice } from '../notice'
import { SettingsSelectionActions } from '../settings/SettingsListActions'
import { ProviderIcon } from './ProviderIcon'
import { providerProtocolLabel } from './providerProtocol'

interface ModelListPaneProps {
  config: AppConfigSnapshot | undefined
  disabled?: boolean
  editingModelIndex?: number
  listRef: RefObject<HTMLDivElement | null>
  onCreateModel: (templateId?: string) => void | Promise<void>
  onDeleteModel: () => void | Promise<void>
  onEditModel: (index: number) => void | Promise<void>
  onMoveModel: (direction: -1 | 1) => void | Promise<void>
  onRefresh: () => void | Promise<void>
}

interface ModelTemplateMenuNodesProps {
  nodes: ModelTemplateTreeNode[]
  onCreateModel: (templateId: string) => void | Promise<void>
}

function templateNodeIcon(node: ModelTemplateTreeNode): string | undefined {
  if (node.type === 'template') return node.template.iconData
  const icons = node.children.map(templateNodeIcon)
  return icons.every((icon) => icon === icons[0]) ? icons[0] : undefined
}

function ProviderWebsiteItem({ website }: { website: string }) {
  const { t } = useTranslation()
  return (
    <>
      <DropdownMenu.Separator className="ui-menu-separator" />
      <DropdownMenu.Item
        className="ui-menu-item ui-menu-item-row"
        data-tooltip={website}
        onSelect={() => void window.gale.app.openExternalUrl(website).catch(() => notice.error(t('chat.failed_open_link')))}
      >
        <span>{t('settings.provider_website')}</span>
        <ExternalLink className="model-template-chevron" aria-hidden="true" size={14} />
      </DropdownMenu.Item>
    </>
  )
}

function ModelTemplateMenuNodes({ nodes, onCreateModel }: ModelTemplateMenuNodesProps) {
  return nodes.map((node) => {
    if (node.type === 'template') {
      return (
        <DropdownMenu.Item
          className="model-template-option ui-menu-item ui-menu-item-row"
          key={node.template.templateId}
          onSelect={() => void onCreateModel(node.template.templateId)}
          textValue={node.label}
        >
          <span>{node.label}</span>
        </DropdownMenu.Item>
      )
    }
    const iconData = node.website ? templateNodeIcon(node) : undefined
    return (
      <DropdownMenu.Sub key={node.id}>
        <DropdownMenu.SubTrigger className="model-template-group ui-menu-item ui-menu-item-row">
          {iconData !== undefined && <ProviderIcon iconData={iconData} />}
          <span>{node.label}</span>
          <ChevronRight aria-hidden="true" className="model-template-chevron" size={14} />
        </DropdownMenu.SubTrigger>
        <DropdownMenu.Portal>
          <DropdownMenuSubContent
            alignOffset={-8}
            className="model-template-submenu ui-menu ui-menu-list"
            collisionPadding={10}
            sideOffset={4}
          >
            <ModelTemplateMenuNodes nodes={node.children} onCreateModel={onCreateModel} />
            {node.website && <ProviderWebsiteItem website={node.website} />}
          </DropdownMenuSubContent>
        </DropdownMenu.Portal>
      </DropdownMenu.Sub>
    )
  })
}

function ModelProviderCreateButton({ disabled, onCreateModel }: {
  disabled?: boolean
  onCreateModel: (templateId?: string) => void | Promise<void>
}) {
  const { t } = useTranslation()
  return (
    <DropdownMenuRoot>
      <DropdownMenuTrigger asChild>
        <button className="ui-icon-button" type="button" disabled={disabled} aria-label={t('settings.new_provider')} data-tooltip={t('settings.new_provider')}>
          <Plus size={14} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenu.Portal>
        <DropdownMenuContent
          align="start"
          className="model-template-menu ui-menu ui-menu-list"
          collisionPadding={10}
          side="bottom"
          sideOffset={5}
        >
          <DropdownMenu.Item className="model-template-blank ui-menu-item ui-menu-item-row" onSelect={() => void onCreateModel()}>
            <Plus size={14} />
            {t('settings.blank_provider')}
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="ui-menu-separator" />
          <ModelTemplateMenuNodes nodes={modelTemplateTree} onCreateModel={onCreateModel} />
        </DropdownMenuContent>
      </DropdownMenu.Portal>
    </DropdownMenuRoot>
  )
}

export function ModelListPane({
  config,
  disabled,
  editingModelIndex,
  listRef,
  onCreateModel,
  onDeleteModel,
  onEditModel,
  onMoveModel,
  onRefresh
}: ModelListPaneProps) {
  const { t } = useTranslation()
  const providers = config?.providers ?? []
  const selectedPosition = providers.findIndex(provider => provider.index === editingModelIndex)
  const selectedProvider = providers[selectedPosition]

  return (
    <div className="ui-list-pane">
      <SettingsSelectionActions
        disabled={disabled} refreshLabel={t('common.refresh')} onRefresh={() => void onRefresh()}
        createControl={<ModelProviderCreateButton disabled={!config || disabled} onCreateModel={onCreateModel} />}
        moveUpLabel={t('common.move_up')} moveDownLabel={t('common.move_down')}
        deleteLabel={t('settings.delete_provider')} targetName={selectedProvider?.name || (selectedProvider ? t('settings.provider_fallback_name', { index: selectedProvider.index }) : undefined)}
        onMoveUp={selectedPosition > 0 ? () => void onMoveModel(-1) : undefined}
        onMoveDown={selectedPosition >= 0 && selectedPosition < providers.length - 1 ? () => void onMoveModel(1) : undefined}
        onDelete={selectedProvider ? () => void onDeleteModel() : undefined}
      />
      <div className="ui-scroll-list ui-list" ref={listRef}>
        {config && config.providers.length === 0 && <div className="ui-empty-state ui-empty-state-compact">{t('settings.no_providers_configured')}</div>}
        {config?.providers.map((provider) => (
          <button
            className={provider.index === editingModelIndex ? 'ui-list-item-split ui-list-item ui-list-item-active active' : 'ui-list-item-split ui-list-item'}
            aria-pressed={provider.index === editingModelIndex}
            data-model-index={provider.index}
            key={provider.id}
            type="button"
            onClick={() => void onEditModel(provider.index)}
          >
            <span className="model-list-item-main">
              <span className="provider-icon-badge">
                <ProviderIcon {...provider} />
              </span>
              <span className="ui-copy-stack">
                <strong>{provider.name || t('settings.provider_fallback_name', { index: provider.index })}</strong>
                <small className="ui-list-item-meta">{providerProtocolLabel(provider.protocol)}</small>
              </span>
            </span>
            <span className="model-list-item-badges ui-list-item-meta">{provider.models.length}</span>
          </button>
        ))}
      </div>
    </div>
  )
}
