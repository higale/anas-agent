import { iconChoiceFromRaw } from './iconChoice'
import { iconChoiceFromFields, iconFieldsFromChoice, sameIconChoice, type IconChoice } from './iconAppearance'
import { requireDataVersion } from './dataVersion'
import rawModelTemplates from '../../data/config/model-templates.json'
import {
  defaultModelProviderConfig,
  modelReservedParameterKeys,
  normalizeAnthropicUseBearer,
  requireModelProtocol
} from './modelConfig'
import type { ModelProtocol, ModelProviderConfigSave } from './types'
import { providerUrlForMatching } from './modelProviderUrl'
import { normalizeUsageSettings } from './usageMeter'

requireDataVersion(rawModelTemplates, 0, 'model templates')

export interface ModelProviderTemplate extends Omit<ModelProviderConfigSave, 'modelListUrl'> {
  label: string
  templateId: string
  modelListUrlRule: string
}

interface TemplateDefaults {
  iconChoice: IconChoice
  website?: string
}

export interface ModelTemplateGroupNode {
  type: 'group'
  id: string
  label: string
  iconChoice?: IconChoice
  website?: string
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
  label: string,
  iconChoice: IconChoice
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
    ...iconFieldsFromChoice(iconChoice),
    protocol: requireModelProtocol(config.protocol, `${path}.protocol`),
    anthropicUseBearer: normalizeAnthropicUseBearer(config.anthropic_use_bearer, `${path}.anthropic_use_bearer`),
    baseUrl,
    usage: normalizeUsageSettings({ enabled: config.usage_enabled }, baseUrl),
    modelListUrlRule: requireString(config.model_list_url, `${path}.model_list_url`, true).trim(),
    apiKey: '',
    parameters
  }
}

const providerWebsiteByDomain = new Map<string, string>()

function registerWebsiteDomains(value: unknown, path: string, website?: string): void {
  if (value === undefined) return
  if (!website) throw new Error(`Missing website for ${path}.`)
  for (const [i, item] of requireArray(value, path).entries()) {
    const domain = requireString(item, `${path}[${i}]`).trim().toLowerCase()
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain)) throw new Error(`Invalid website domain at ${path}[${i}].`)
    if (providerWebsiteByDomain.has(domain)) throw new Error(`Duplicate provider website domain: ${domain}`)
    providerWebsiteByDomain.set(domain, website)
  }
}

function parseTemplateNodes(
  values: unknown[], parentPath: string[], configPath: string, parent?: TemplateDefaults
): ModelTemplateTreeNode[] {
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
    if (node.type === 'group') {
      if ('config' in node) throw new Error(`Bundled config value ${path} cannot contain both config and children.`)
      // Keep only declarations on menu nodes. Resolve each property separately for descendants.
      const iconChoice = iconChoiceFromRaw(node.icon_choice)
      const icon = iconChoice ?? parent?.iconChoice
      if (!icon) throw new Error(`Root template group ${path} requires icon_choice.`)
      const website = node.website === undefined ? undefined : requireString(node.website, `${path}.website`)
      if (website) {
        const url = new URL(website)
        if (url.protocol !== 'https:' || url.username || url.password) throw new Error(`Invalid provider website at ${path}.`)
      }
      const defaults = { iconChoice: icon, website: website ?? parent?.website }
      registerWebsiteDomains(node.website_domains, `${path}.website_domains`, defaults.website)
      return {
        type: 'group',
        id,
        label,
        iconChoice,
        website,
        children: parseTemplateNodes(
          requireArray(node.children, `${path}.children`),
          templatePath,
          `${path}.children`,
          defaults
        )
      }
    }
    if (node.type === 'template') {
      if (!parent) throw new Error(`Expected a root template group at ${path}.`)
      if ('children' in node) throw new Error(`Bundled config value ${path} cannot contain both config and children.`)
      return {
        type: 'template',
        id,
        label,
        template: parseTemplateConfig(node.config, `${path}.config`, templatePath.join('/'), label, parent.iconChoice)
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

function endpointKey(baseUrl: string | URL): string | undefined {
  const url = providerUrlForMatching(baseUrl)
  return url && `${url.origin}${url.pathname.replace(/\/+$/, '')}${url.search}`
}

// One address can serve several protocols, plans or local servers.
const templatesByEndpoint = new Map<string, ModelProviderTemplate[]>()
for (const template of modelTemplates) {
  const key = endpointKey(template.baseUrl)
  if (!key) throw new Error(`Invalid Base URL in model template: ${template.templateId}`)
  const matches = templatesByEndpoint.get(key)
  if (matches) matches.push(template)
  else templatesByEndpoint.set(key, [template])
}

function matchingTemplates(baseUrl: string | URL): ModelProviderTemplate[] {
  const key = endpointKey(baseUrl)
  return key ? templatesByEndpoint.get(key) ?? [] : []
}

export function findModelTemplateWebsite(baseUrl: string): string | undefined {
  const url = providerUrlForMatching(baseUrl)
  if (!url) return
  // A gateway may belong to a different site than its parent domain.
  let host = url.hostname.replace(/\.$/, '')
  while (host.includes('.')) {
    const website = providerWebsiteByDomain.get(host)
    if (website) return website
    host = host.slice(host.indexOf('.') + 1)
  }
  return undefined
}

export function findModelTemplateIcon(baseUrl: string, providerName?: string): IconChoice | undefined {
  const matches = matchingTemplates(baseUrl)
  const [first] = matches
  if (!first) return undefined
  // Multiple local servers share a port. A custom name cannot identify their brand.
  const icon = iconChoiceFromFields(first)
  if (matches.every(item => item === first || sameIconChoice(iconChoiceFromFields(item), icon))) return icon
  const name = providerName?.trim().toLowerCase()
  const template = matches.find(item => item.name.toLowerCase() === name)
  return template && iconChoiceFromFields(template)
}

export function findModelTemplate(protocol: ModelProtocol, baseUrl: URL): ModelProviderTemplate | undefined {
  return matchingTemplates(baseUrl).find(template => template.protocol === protocol)
}
