import { findModelTemplate, type ModelProviderTemplate } from './modelTemplates'
import { usageEndpoint } from './usageMeter'
import { volcengineApiUrl } from './volcengine'
import type { ModelProtocol, ModelProviderConfig } from './types'

type ModelListSettings = Pick<ModelProviderConfig, 'protocol' | 'baseUrl' | 'modelListUrl'>

type ModelListEndpoint =
  | { source: 'agentPlan'; url: string }
  | { source: 'custom' | 'default'; url: string }
  | { source: 'template'; url: string; template: ModelProviderTemplate }

export function usesAgentPlanCatalog(baseUrl: string): boolean {
  const endpoint = usageEndpoint(baseUrl)
  return endpoint?.provider === 'volcengine' && endpoint.kind === 'plan'
}

export function resolveModelListEndpoint({ protocol, baseUrl, modelListUrl }: ModelListSettings): ModelListEndpoint {
  // Signed discovery always uses the fixed control-plane URL, never a saved override.
  if (usesAgentPlanCatalog(baseUrl)) return { source: 'agentPlan', url: volcengineApiUrl('ListArkAgentPlanModel') }
  const custom = modelListUrl.trim()
  if (custom) return { source: 'custom', url: resolveExpression(baseUrl, custom) }
  if (!baseUrl.trim()) return { source: 'default', url: '' }

  const base = parseHttpUrl(baseUrl)
  base.hash = ''
  const template = findModelTemplate(protocol, base)
  if (template?.modelListUrlRule) {
    return { source: 'template', template, url: resolveExpression(baseUrl, template.modelListUrlRule) }
  }

  base.pathname = modelListPath(protocol, base.pathname)
  return { source: 'default', url: base.href }
}

function modelListPath(protocol: ModelProtocol, pathname: string): string {
  const path = pathname.replace(/\/+$/, '')
  const prefix = path.replace(/\/(anthropic|compatible)$/, '')
  if (!path || prefix !== path) return `${prefix}/v1/models`
  // Anthropic base URLs normally precede the API version. Keep versioned gateway paths intact.
  const versioned = /\/v\d+(?:\.\d+)*(?:(?:alpha|beta)\d*)?(?:\/|$)/i.test(path)
  return protocol === 'anthropic_messages' && !versioned ? `${path}/v1/models` : `${path}/models`
}

function resolveExpression(baseUrl: string, expression: string): string {
  const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, '')
  let endpoint = expression.replaceAll('{base_url}', normalizedBaseUrl)
  if (endpoint.includes('{origin}')) {
    let origin: string
    try {
      origin = new URL(normalizedBaseUrl).origin
    } catch {
      throw new Error('Base URL must be valid before resolving {origin}.')
    }
    endpoint = endpoint.replaceAll('{origin}', origin)
  }
  parseHttpUrl(endpoint)
  return endpoint
}

function parseHttpUrl(endpoint: string): URL {
  const unsupportedPlaceholder = endpoint.match(/\{[^{}]+\}/)?.[0]
  if (unsupportedPlaceholder) {
    throw new Error(`Unsupported model list URL placeholder: ${unsupportedPlaceholder}.`)
  }
  if (endpoint.includes('{') || endpoint.includes('}')) {
    throw new Error('Model list URL contains a malformed placeholder.')
  }
  let parsedEndpoint: URL
  try {
    parsedEndpoint = new URL(endpoint)
  } catch {
    throw new Error('Model list URL must be a valid absolute URL.')
  }
  if (parsedEndpoint.protocol !== 'http:' && parsedEndpoint.protocol !== 'https:') {
    throw new Error('Model list URL must use HTTP or HTTPS.')
  }
  return parsedEndpoint
}
