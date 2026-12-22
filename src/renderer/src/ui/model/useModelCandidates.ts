import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { TFunction } from 'i18next'
import type { ModelListRequest } from '@shared/types'
import { missingModelApiKeyEnvironmentVariable } from '@shared/modelConfig'
import { notice } from '../notice'
import { buildModelListRequest, type ModelDraft } from './modelDraft'

const emptyCandidates: string[] = []

function modelListErrorMessage(request: ModelListRequest, error: unknown, t: TFunction): string {
  if (request.volcengineCredentials) {
    // Electron can prefix a remote error. Only translate known codes, never the remote message.
    const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
    switch (/(?:^|Error: )volcengine_(config|auth|clock)$/.exec(message)?.[1]) {
      case 'config': return t('settings.model_list_volcengine_config')
      case 'auth': return t('settings.model_list_volcengine_auth')
      case 'clock': return t('settings.model_list_volcengine_clock')
      default: return t('settings.failed_fetch_model_list')
    }
  }
  const missing = missingModelApiKeyEnvironmentVariable(error)
  return missing ? t('settings.api_key_variable_missing', { name: missing }) : t('settings.failed_fetch_model_list')
}

export function useModelCandidates(draft: ModelDraft, enabled: boolean, t: TFunction) {
  const { providerId, baseUrl, name, modelListUrl, protocol, apiKey, usage } = draft
  const { volcengineAccessKeyId, volcengineSecretAccessKey } = usage
  const request = useMemo(() => enabled ? buildModelListRequest({
    providerId, baseUrl, name, modelListUrl, protocol, apiKey, usage: { volcengineAccessKeyId, volcengineSecretAccessKey }
  }) : undefined, [enabled, providerId, baseUrl, name, modelListUrl, protocol, apiKey, volcengineAccessKeyId, volcengineSecretAccessKey])
  // Hide stale results during render, without a second synchronous render on every provider switch.
  const [result, setResult] = useState<{ request: ModelListRequest; models: string[] }>()
  const modelCandidates = result && result.request === request ? result.models : emptyCandidates
  const [modelListLoading, setLoading] = useState(false)
  const generation = useRef(0)

  useLayoutEffect(() => {
    const id = ++generation.current
    setLoading(false)
    async function loadCache() {
      if (!request) return
      try {
        const cached = await window.gale.config.getCachedModels(request)
        if (generation.current === id && cached?.models.length) setResult({ request, models: cached.models })
      } catch { /* A cache miss leaves the list empty. */ }
    }
    void loadCache()
    return () => { generation.current++ }
  }, [request])

  async function refreshModelCandidates(): Promise<void> {
    if (!enabled) return
    if (!request) {
      notice.error(t('settings.base_url_required_for_models'))
      return
    }
    const id = ++generation.current
    setLoading(true)
    try {
      const { models } = await window.gale.config.fetchModels(request)
      if (generation.current !== id) return
      setResult({ request, models })
      notice.success(t('settings.model_list_refreshed'))
    } catch (reason) {
      if (generation.current !== id) return
      setResult(undefined)
      notice.error(modelListErrorMessage(request, reason, t))
    } finally {
      if (generation.current === id) setLoading(false)
    }
  }

  return { modelCandidates, modelListLoading, refreshModelCandidates }
}
