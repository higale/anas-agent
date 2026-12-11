import { join } from 'node:path'
import { directoryFromSource, sourceFromDirectory, type ResourceDirectory } from '@shared/resourceIdentity'
import type { ResourcePackage, ResourceSource } from '@shared/resourceTree'
import { newResourceKey } from './resourceRegistration'
import { discoverResourceDirectories } from './resourceSourceDiscovery'
import { samePath } from './pathContainment'
import type { AgentCapabilities } from '@shared/agentCapabilities'
import type { PackageIssueReporter } from '@shared/packageErrors'

export function registerNativePackage(packages: ResourcePackage[], sourceId: string, relativePath: string): ResourcePackage {
  let registration = packages.find(item => item.sourceId === sourceId && samePath(item.relativePath, relativePath))
  if (!registration) {
    registration = { key: newResourceKey(packages), sourceId, relativePath, skillSources: [], toolSources: [] }
    packages.push(registration)
  }
  return registration
}

export async function discoverNativePackageSources(registration: ResourcePackage, directory: string, packageOnly = false, report?: PackageIssueReporter) {
  const load = async (kind: 'skill' | 'tool') => {
    const field = kind === 'skill' ? 'skillSources' : 'toolSources', location = `${kind}s`
    const sources = packageOnly ? registration[field].filter(source => source.path === location) : registration[field]
    let own = sources.find(source => source.path === location)
    if (!own) { own = { key: newResourceKey(sources), name: location, path: location, entries: [] }; sources.unshift(own) }
    const resolved = sources.map(source => ({ ...directoryFromSource(source), path: source === own ? join(directory, location) : source.path }))
    let discovered
    try { discovered = await discoverResourceDirectories(resolved, kind) }
    catch (error) { if (!report) throw error; report(location, error); discovered = resolved }
    registration[field] = discovered.map(sourceFromDirectory).map(source => source.key === own.key ? { ...source, path: location } : source)
    return { own: discovered.find(source => source.id === own.key)!, external: discovered.filter(source => source.id !== own.key) }
  }
  const [skills, tools] = await Promise.all([load('skill'), load('tool')])
  return { packageSkillSource: skills.own, packageToolSource: tools.own, skillDirectories: skills.external, toolDirectories: tools.external }
}

export function saveNativePackageSources(current: ResourceSource[], directories: readonly ResourceDirectory[], kind: 'skill' | 'tool'): ResourceSource[] {
  const own = current.filter(source => source.path === `${kind}s`)
  return [...own, ...directories.map(directory => {
    const previous = current.find(source => source.key === directory.id)
    if (previous && previous.path !== directory.path) throw new Error('Resource source location changed; refresh before saving.')
    const source = sourceFromDirectory(directory)
    source.entries = [...previous?.entries ?? [], ...source.entries.filter(entry => !previous?.entries.some(item => item.relativePath === entry.relativePath))]
    return source
  })]
}

/** Export portable defaults, never installation-specific references or keys. */
export function portablePackageCapabilities(capabilities: AgentCapabilities): AgentCapabilities {
  return { ...capabilities, subagents: { ...capabilities.subagents, ids: [] },
    skills: { mode: capabilities.skills.mode, project: capabilities.skills.project, entries: [] },
    customTools: { mode: capabilities.customTools.mode, project: capabilities.customTools.project, entries: [] },
    plugins: [], pluginTools: [], pluginPrompts: [], mcp: { ...capabilities.mcp, servers: [] } }
}
