import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { parseMcpHttpHeaders } from '@shared/mcpHeaders'
import { CommitTextarea } from '../CommitTextField'
import { FieldTemplateMenu } from '../FieldTemplateMenu'
import { UI_TEXTAREA_ROWS_COMPACT } from '../uiConstants'

const templates = [
  { name: 'Authorization', value: 'Bearer ', description: 'settings.mcp_header_authorization' },
  { name: 'X-API-Key', value: '', description: 'settings.mcp_header_api_key' },
  { name: 'api-key', value: '', description: 'settings.mcp_header_api_key' },
  { name: 'X-Auth-Token', value: '', description: 'settings.mcp_header_token' },
  { name: 'Cookie', value: '', description: 'settings.mcp_header_cookie' },
  { name: 'X-Tenant-ID', value: '', description: 'settings.mcp_header_tenant' }
] as const

export function McpHeadersField({ value, onCommit, onAutosizeInput, disabled, label, labelIcon, labelActions, inputActions }: {
  value: string
  onCommit(value: string): void
  onAutosizeInput(event: FormEvent<HTMLTextAreaElement>): void
  disabled?: boolean
  label?: string
  labelIcon?: ReactNode
  labelActions?: ReactNode
  inputActions?: ReactNode
}) {
  const { t } = useTranslation()
  const inputId = useId()
  const [draft, setDraft] = useState(value)
  const [open, setOpen] = useState(false)
  const focusAdded = useRef(false)
  useEffect(() => setDraft(value), [value])
  let headers: Record<string, string> | undefined
  if (open) {
    try { headers = parseMcpHttpHeaders(draft) } catch { /* Keep the invalid draft for correction. */ }
  }

  function addHeader(template: typeof templates[number]): void {
    if (disabled) return
    let current: Record<string, string>
    try { current = parseMcpHttpHeaders(draft) } catch { return }
    if (Object.hasOwn(current, template.name.toLowerCase())) return
    const next = `${draft}${draft && !draft.endsWith('\n') ? '\n' : ''}${template.name}=${template.value}`
    setDraft(next)
    onCommit(next)
    focusAdded.current = true
  }

  const input = <CommitTextarea id={inputId} aria-label={label ?? t('settings.mcp_headers')} className="ui-autosize-textarea ui-code-textarea"
    data-max-height="none" value={value} onDraftChange={setDraft} onInput={onAutosizeInput} onCommit={onCommit}
    placeholder="Authorization=Bearer xxx" rows={UI_TEXTAREA_ROWS_COMPACT} disabled={disabled} />

  return <div className="ui-field-stack">
    <div className="ui-row">
      <label className="ui-field-label ui-row" htmlFor={inputId}>{labelIcon}{label ?? t('settings.mcp_headers')}</label>
      <FieldTemplateMenu label={t('settings.mcp_add_header')} open={open} onOpenChange={setOpen} disabled={disabled} onCloseAutoFocus={event => {
        if (!focusAdded.current) return
        focusAdded.current = false
        const input = document.getElementById(inputId) as HTMLTextAreaElement | null
        if (!input || input.disabled) return
        event.preventDefault()
        input.focus()
        input.setSelectionRange(input.value.length, input.value.length)
        input.scrollTop = input.scrollHeight
      }}>
        {!headers && <div className="ui-menu-description ui-status-danger" role="alert">{t('settings.mcp_headers_invalid')}</div>}
        {templates.map(template => {
          const present = headers && Object.hasOwn(headers, template.name.toLowerCase())
          const itemId = `${inputId}-${template.name}`
          return <DropdownMenu.Item key={template.name} className="ui-menu-item ui-menu-item-row"
            aria-labelledby={`${itemId}-name`} aria-describedby={`${itemId}-description${present ? ` ${itemId}-state` : ''}`}
            textValue={template.name} disabled={disabled || !headers || present} onSelect={() => addHeader(template)}>
            <span className="ui-copy-stack">
              <span className="ui-row">
                <span id={`${itemId}-name`}>{template.name}</span>
                {present && <span id={`${itemId}-state`} className="ui-badge">{t('settings.model_already_added')}</span>}
              </span>
              <small id={`${itemId}-description`}>{t(template.description)}</small>
            </span>
          </DropdownMenu.Item>
        })}
      </FieldTemplateMenu>
      {labelActions}
    </div>
    {inputActions ? <div className="ui-input-action">{input}{inputActions}</div> : input}
  </div>
}
