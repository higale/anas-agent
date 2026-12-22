import { PopoverContent } from '../PopoverContent'
import * as Popover from '@radix-ui/react-popover'
import { Link2 } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ModelProtocol } from '@shared/types'
import { resolveModelListEndpoint } from '@shared/modelListEndpoint'
import { CommitTextInput } from '../CommitTextField'
import { UI_ICON_SIZE_MEDIUM } from '../uiConstants'

export interface ModelListSettingsUpdate {
  modelListUrl: string
}

interface ModelListUrlPopoverProps {
  baseUrl: string
  modelListUrl: string
  portalContainer?: HTMLElement | null
  protocol: ModelProtocol
  onChange(update: ModelListSettingsUpdate): void
}

export function ModelListUrlPopover({
  baseUrl,
  modelListUrl,
  portalContainer,
  protocol,
  onChange
}: ModelListUrlPopoverProps) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState<string>()
  const [inputKey, setInputKey] = useState(0)
  const value = draft ?? modelListUrl
  let resolved: ReturnType<typeof resolveModelListEndpoint> | undefined
  try {
    resolved = resolveModelListEndpoint({ protocol, baseUrl, modelListUrl: value })
  } catch {
    // An invalid override stays visible and editable without falling back.
  }
  const fixed = resolved?.source === 'agentPlan' ? resolved : undefined
  const custom = !fixed && Boolean(value.trim())
  const tooltip = resolved?.url
    ? t('settings.model_list_url_value', { url: resolved.url })
    : t('settings.edit_model_list_settings')
  const source = resolved?.source ?? (custom ? 'custom' : 'default')
  const template = resolved?.source === 'template' ? resolved.template : undefined
  const templateHint = template && `${template.name} · ${template.label}\n${template.modelListUrlRule}`

  function clear(): void {
    // Discard any uncommitted input even when the saved value is already empty.
    setDraft(undefined)
    setInputKey(key => key + 1)
    if (modelListUrl) onChange({ modelListUrl: '' })
  }

  return (
    <Popover.Root onOpenChange={() => setDraft(undefined)}>
      <Popover.Trigger asChild>
        <button
          aria-label={t('settings.edit_model_list_settings')}
          className="model-list-url-inline-trigger"
          data-custom={custom}
          data-tooltip={tooltip}
          type="button"
        >
          <Link2 size={UI_ICON_SIZE_MEDIUM} />
        </button>
      </Popover.Trigger>
      <Popover.Portal container={portalContainer ?? undefined}>
        <PopoverContent
          align="start"
          className="model-list-url-popover ui-popover"
          collisionPadding={10}
          sideOffset={5}
        >
          {fixed ? (
            <>
              <label className="ui-field-stack">
                <span>{t('settings.model_list_url')}</span>
                <textarea className="ui-autosize-textarea" aria-label={t('settings.model_list_url')} value={fixed.url} readOnly />
              </label>
              <div className="ui-field-hint">{t('settings.model_list_volcengine_fixed')}</div>
            </>
          ) : (
            <>
              <label className="ui-field-stack">
                <span>{t('settings.model_list_url')}</span>
                <CommitTextInput
                  key={inputKey}
                  aria-label={t('settings.model_list_url')}
                  onDraftChange={setDraft}
                  onBlur={() => setDraft(undefined)}
                  onCommit={next => onChange({ modelListUrl: next })}
                  placeholder={t('settings.model_list_url_placeholder')}
                  value={modelListUrl}
                />
              </label>
              <div className="ui-field-hint" aria-live="polite">
                {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Tab exposes the same read-only template details as hover. */}
                <span className="model-list-url-rule" tabIndex={templateHint ? 0 : undefined}
                  data-tooltip={templateHint} aria-description={templateHint}
                >
                  {t(`settings.model_list_url_rule_${source}`)}
                </span>
                {!resolved
                  ? <div className="ui-status-danger">{t('settings.model_list_url_invalid')}</div>
                  : <div>{resolved.url ? t('settings.model_list_url_resolved', { url: resolved.url }) : t('settings.model_list_url_unconfigured')}</div>}
              </div>
              <div className="ui-row-between">
                <small className="ui-field-hint">{t('settings.model_list_url_placeholders')}</small>
                <button className="ui-button" disabled={!value} onMouseDown={event => event.preventDefault()} onClick={clear} type="button">
                  {t('settings.clear_model_list_url')}
                </button>
              </div>
            </>
          )}
        </PopoverContent>
      </Popover.Portal>
    </Popover.Root>
  )
}
