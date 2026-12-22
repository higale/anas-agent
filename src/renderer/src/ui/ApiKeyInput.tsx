import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ModelApiKeyEnvironmentVariable } from '@shared/types'
import { modelApiKeyEnvironmentName } from '@shared/modelConfig'
import { SearchableOptionPicker } from './SearchableOptionPicker'
import { refreshSearchTools } from './searchToolSnapshot'

export function ApiKeyInput({ value, onChange, placeholder, commitMode = 'blur' }: {
  value: string
  onChange(value: string): void
  placeholder?: string
  commitMode?: 'blur' | 'change'
}) {
  const { t } = useTranslation()
  const [apiKeyVariables, setApiKeyVariables] = useState<ModelApiKeyEnvironmentVariable[]>([])
  const [apiKeyVariablesLoading, setApiKeyVariablesLoading] = useState(false)
  const [apiKeyVariablesFailed, setApiKeyVariablesFailed] = useState(false)
  const apiKeyVariablesRequest = useRef(0)

  useEffect(() => () => { apiKeyVariablesRequest.current += 1 }, [])

  async function loadApiKeyVariables(): Promise<void> {
    const request = ++apiKeyVariablesRequest.current
    setApiKeyVariables([])
    setApiKeyVariablesLoading(true)
    setApiKeyVariablesFailed(false)
    try {
      const variables = await window.gale.app.listApiKeyEnvironmentVariables()
      if (request === apiKeyVariablesRequest.current) setApiKeyVariables(variables)
    } catch {
      if (request === apiKeyVariablesRequest.current) setApiKeyVariablesFailed(true)
    } finally {
      // Listing variables reloads the application .env file, including external edits.
      void refreshSearchTools()
      if (request === apiKeyVariablesRequest.current) setApiKeyVariablesLoading(false)
    }
  }

  return <SearchableOptionPicker
    allowInput
    caseSensitive
    ariaLabel={t('settings.api_key')}
    searchable={false}
    inputCommitMode={commitMode}
    value={value}
    onChange={onChange}
    onOpenChange={(open) => { if (open) void loadApiKeyVariables() }}
    inputPlaceholder={placeholder ?? t('settings.api_key_placeholder')}
    inputType={(value, focused) => focused || modelApiKeyEnvironmentName(value) ? 'text' : 'password'}
    emptyLabel={apiKeyVariablesLoading ? t('common.loading') : apiKeyVariablesFailed
      ? t('settings.api_key_variables_failed') : t('settings.api_key_variables_empty')}
    options={apiKeyVariables.map(variable => {
      const label = variable.name.trim() === variable.name ? variable.name : JSON.stringify(variable.name)
      return {
        value: '${' + variable.name + '}',
        label: variable.hasValue ? label : `${label} (${t('settings.api_key_variable_empty')})`,
        group: variable.source === 'envFile' ? '.env' : t('settings.system_environment_variables')
      }
    })}
  />
}
