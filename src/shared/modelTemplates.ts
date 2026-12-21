import { iconChoiceFromRaw } from './iconChoice'
import { iconChoiceFromFields, iconFieldsFromChoice, type IconChoice } from './iconAppearance'
import { requireDataVersion } from './dataVersion'
import rawModelTemplates from '../../data/config/model-templates.json'
import {
  defaultModelProviderConfig,
  modelReservedParameterKeys,
  normalizeAnthropicUseBearer,
  requireModelProtocol
} from './modelConfig'
import type { ModelProtocol, ModelProviderConfigSave } from './types'
import { normalizeUsageSettings } from './usageMeter'

requireDataVersion(rawModelTemplates, 0, 'model templates')

export interface ModelProviderTemplate extends ModelProviderConfigSave {
  label: string
  templateId: string
  modelListUrl: string
}

export interface ModelTemplateGroupNode {
  type: 'group'
  id: string
  label: string
  website?: string
  websiteDomains?: string[]
  children: ModelTemplateTreeNode[]
}

export interface ModelTemplateLeafNode {
  type: 'template'
  id: string
  label: string
  template: ModelProviderTemplate
}

export type ModelTemplateTreeNode = ModelTemplateGroupNode | ModelTemplateLeafNode

const modelTemplateConfigKeys = new Set([
  'name',
  'icon_choice',
  'protocol',
  'base_url',
  'model_list_url',
  'anthropic_use_bearer',
  'usage_enabled',
  'parameters'
])

function requireRecord(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Bundled config value ${path} must be an object.`)
  }
  return value as Record<string, unknown>
}

function requireArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`Bundled config value ${path} must be an array.`)
  return value
}

function requireString(value: unknown, path: string, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) {
    throw new Error(`Bundled config value ${path} must be ${allowEmpty ? 'a string' : 'a non-empty string'}.`)
  }
  return value
}

function parseNodeId(value: unknown, path: string): string {
  const id = requireString(value, path).trim()
  if (id.includes('/')) throw new Error(`Bundled config value ${path} must not contain "/".`)
  return id
}

function parseTemplateConfig(
  value: unknown,
  path: string,
  templateId: string,
  label: string
): ModelProviderTemplate {
  const config = requireRecord(value, path)
  const unsupportedKeys = Object.keys(config).filter((key) => !modelTemplateConfigKeys.has(key)).sort()
  if (unsupportedKeys.length > 0) {
    throw new Error(`Bundled config value ${path} contains unsupported keys: ${unsupportedKeys.join(', ')}.`)
  }
  const parameters = config.parameters === undefined
    ? defaultModelProviderConfig.parameters
    : requireRecord(config.parameters, `${path}.parameters`)
  const reserved = modelReservedParameterKeys(parameters)
  if (reserved.length > 0) {
    throw new Error(`Bundled config value ${path}.parameters contains reserved keys: ${reserved.join(', ')}.`)
  }
  const baseUrl = requireString(config.base_url, `${path}.base_url`)
  return {
    templateId,
    label,
    name: requireString(config.name, `${path}.name`),
    ...iconFieldsFromChoice(iconChoiceFromRaw(config.icon_choice)),
    protocol: requireModelProtocol(config.protocol, `${path}.protocol`),
    anthropicUseBearer: normalizeAnthropicUseBearer(config.anthropic_use_bearer, `${path}.anthropic_use_bearer`),
    baseUrl,
    usage: normalizeUsageSettings({ enabled: config.usage_enabled }, baseUrl),
    modelListUrl: requireString(config.model_list_url, `${path}.model_list_url`),
    apiKey: '',
    parameters
  }
}

function parseTemplateNodes(values: unknown[], parentPath: string[], configPath: string): ModelTemplateTreeNode[] {
  if (values.length === 0) throw new Error(`Bundled config value ${configPath} must not be empty.`)
  const siblingIds = new Set<string>()
  return values.map((value, index) => {
    const path = `${configPath}[${index}]`
    const node = requireRecord(value, path)
    const id = parseNodeId(node.id, `${path}.id`)
    if (siblingIds.has(id)) throw new Error(`Bundled config value ${configPath} contains duplicate id "${id}".`)
    siblingIds.add(id)
    const label = requireString(node.label, `${path}.label`).trim()
    const templatePath = [...parentPath, id]
    const isProvider = parentPath.length === 1
    if (isProvider && node.type !== 'group') throw new Error(`Expected a provider group at ${path}.`)
    if (node.type === 'group') {
      if ('config' in node) throw new Error(`Bundled config value ${path} cannot contain both config and children.`)
      const website = isProvider ? requireString(node.website, `${path}.website`) : undefined
      if (website) {
        const url = new URL(website)
        if (url.protocol !== 'https:' || url.username || url.password) throw new Error(`Invalid provider website at ${path}.`)
      }
      const websiteDomains = isProvider && parentPath[0] !== 'local'
        ? requireArray(node.website_domains, `${path}.website_domains`).map((domain, i) =>
          requireString(domain, `${path}.website_domains[${i}]`))
        : undefined
      return {
        type: 'group',
        id,
        label,
        website,
        websiteDomains,
        children: parseTemplateNodes(
          requireArray(node.children, `${path}.children`),
          templatePath,
          `${path}.children`
        )
      }
    }
    if (node.type === 'template') {
      if ('children' in node) throw new Error(`Bundled config value ${path} cannot contain both config and children.`)
      return {
        type: 'template',
        id,
        label,
        template: parseTemplateConfig(node.config, `${path}.config`, templatePath.join('/'), label)
      }
    }
    throw new Error(`Bundled config value ${path}.type must be "group" or "template".`)
  })
}

function flattenTemplates(nodes: ModelTemplateTreeNode[]): ModelProviderTemplate[] {
  return nodes.flatMap((node) => (
    node.type === 'template' ? [node.template] : flattenTemplates(node.children)
  ))
}

const rawRoot = requireRecord(rawModelTemplates, 'model_templates')

export const modelTemplateTree = parseTemplateNodes(
  requireArray(rawRoot.templates, 'model_templates.templates'),
  [],
  'model_templates.templates'
)

export const modelTemplates = flattenTemplates(modelTemplateTree)

const modelTemplateById = new Map(modelTemplates.map((template) => [template.templateId, template]))

export function getModelTemplate(templateId: string): ModelProviderTemplate | undefined {
  return modelTemplateById.get(templateId)
}

function normalizeTemplateBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '')
}

const providerWebsiteByDomain = new Map<string, string>()
for (const region of modelTemplateTree) {
  if (region.type !== 'group') continue
  for (const provider of region.children) {
    if (provider.type !== 'group' || !provider.website) continue
    for (const domain of provider.websiteDomains ?? []) {
      if (providerWebsiteByDomain.has(domain)) throw new Error(`Duplicate provider website domain: ${domain}`)
      providerWebsiteByDomain.set(domain, provider.website)
    }
  }
}

export function findModelTemplateWebsite(baseUrl: string): string | undefined {
  let url: URL
  try { url = new URL(baseUrl) } catch { return }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return
  const host = url.hostname.replace(/\.$/, '')
  for (const [domain, website] of providerWebsiteByDomain) {
    if (host === domain || host.endsWith(`.${domain}`)) return website
  }
  return undefined
}

export function findModelTemplateIcon(baseUrl: string, providerName?: string): IconChoice | undefined {
  const normalizedBaseUrl = normalizeTemplateBaseUrl(baseUrl)
  if (!normalizedBaseUrl) return undefined
  const matches = modelTemplates.filter((template) => (
    normalizeTemplateBaseUrl(template.baseUrl) === normalizedBaseUrl
  ))
  const [first] = matches
  if (!first) return undefined
  // Multiple local servers share a port. A custom name cannot identify their brand.
  const name = providerName?.trim().toLowerCase()
  const template = matches.every(item => item.iconData === first.iconData)
    ? first
    : matches.find(item => item.name.toLowerCase() === name)
  return template && iconChoiceFromFields(template)
}

export function findModelTemplate(protocol: ModelProtocol, baseUrl: string): ModelProviderTemplate | undefined {
  const normalizedBaseUrl = normalizeTemplateBaseUrl(baseUrl)
  if (!normalizedBaseUrl) return undefined
  return modelTemplates.find((template) => (
    template.protocol === protocol
    && normalizeTemplateBaseUrl(template.baseUrl) === normalizedBaseUrl
  ))
}
