import { parseRunConfiguration, serializeRunConfiguration, validateRunConfiguration, type RunConfiguration } from './agentCapabilities'
import { requireResourceId } from './resourceIdentity'

export interface ExpertResourceDiscovery {
  id: string
  configuration: RunConfiguration
  errors: { name: string; error: string }[]
}

export function expertResourceDiscoveries(value: unknown, stored = false): ExpertResourceDiscovery[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 100) throw new Error('Invalid Expert resource discoveries.')
  const items = value.map(item => {
    if (!item || !Array.isArray(item.errors) || item.errors.some((error: { name?: unknown; error?: unknown }) => !error || typeof error.name !== 'string' || typeof error.error !== 'string')) throw new Error('Invalid Expert discovery errors.')
    const configuration = stored ? parseRunConfiguration(item.configuration) : validateRunConfiguration(item.configuration)
    if (configuration.expert !== undefined) throw new Error('Expert discoveries cannot contain nested experts.')
    return { id: requireResourceId(item.id), configuration, errors: item.errors.map((error: { name: string; error: string }) => ({ name: error.name, error: error.error })) }
  })
  if (new Set(items.map(item => item.id)).size !== items.length) throw new Error('Duplicate Expert resource discovery.')
  return items
}

export function serializeExpertResourceDiscoveries(value: ExpertResourceDiscovery[]) {
  return expertResourceDiscoveries(value).map(item => ({ ...item, configuration: serializeRunConfiguration(item.configuration) }))
}

export function mergeExpertResourceDiscoveries(before: ExpertResourceDiscovery[], next: ExpertResourceDiscovery[]): ExpertResourceDiscovery[] {
  // The first committed discovery is authoritative for this run, including failed sources.
  return [...new Map([...next, ...before].map(item => [item.id, item])).values()]
}
