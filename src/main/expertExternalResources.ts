import { customToolCapabilityIssue, resolveCustomTool } from '@shared/customTools'
import { resourcePlatform } from './resourcePlatform'
import { homedir } from 'node:os'
import { resolve, posix, win32 } from 'node:path'
import { realpath, stat } from 'node:fs/promises'
import { expertExternalReferences, type ExpertExternalReference, type ExpertExternalSource } from '@shared/expertResources'
import { emptyExpertCapabilities, type ExpertSnapshot } from '@shared/expert'
import type { ExpertResourceDiscovery } from '@shared/expertDiscoveries'
import type { ResourceDirectory } from '@shared/resourceIdentity'
import { newResourceKey } from './resourceRegistration'
import { discoverResourceDirectories } from './resourceSourceDiscovery'
import { listExpertSkillSource } from './skillsStore'
import { listExpertToolSource } from './toolsStore'
import { assertUserResourceDirectory } from './bundledDirectories'
import { resolvePlatformValue } from '@shared/platformValue'

export function resolveExpertExternalSources(references: ExpertExternalReference[], platform = process.platform, home = homedir(), arch = process.arch): ExpertExternalSource[] {
  return expertExternalReferences(references).map(reference => {
    let selected: string
    try { selected = resolvePlatformValue(reference.path, { platform, arch }, 'path') }
    catch (error) { return { name: reference.name, kind: reference.kind, path: '', error: error instanceof Error ? error.message : String(error) } }
    const value = platform === 'win32' ? selected.replaceAll('\\', '/') : selected
    const paths = platform === 'win32' ? win32 : posix
    const path = value === '~' ? home : value.startsWith('~/') ? paths.resolve(home, ...value.slice(2).split('/')) : selected
    return { name: reference.name, kind: reference.kind, path }
  })
}

export async function discoverExpertExternalResources(expert: ExpertSnapshot, signal?: AbortSignal): Promise<ExpertResourceDiscovery> {
  const result: ExpertResourceDiscovery = { id: expert.id, configuration: { capabilities: emptyExpertCapabilities(), customTools: [], codingMode: false }, errors: [] }
  const capabilities = result.configuration.capabilities
  capabilities.skills.mode = 'custom'; capabilities.customTools.mode = 'custom'
  const directories: ResourceDirectory[] = [], seen = new Set<string>(), toolNames = new Set<string>(), keys: { key: string }[] = []
  for (const source of expert.externalSources ?? []) {
    signal?.throwIfAborted()
    try {
      if (source.error) throw new Error(source.error)
      if (!source.path) throw new Error('No resource directory configured.')
      if (!(process.platform === 'win32' ? /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/.test(source.path) : posix.isAbsolute(source.path))) {
        throw new Error('Resource directory must be an absolute path on this system.')
      }
      if (!(await stat(source.path)).isDirectory()) throw new Error('Resource path is not a directory.')
      const canonical = await realpath(source.path)
      await assertUserResourceDirectory(canonical)
      const identity = `${source.kind}:${process.platform === 'win32' ? canonical.toLowerCase() : canonical}`
      if (seen.has(identity)) continue
      seen.add(identity)
      const key = newResourceKey(keys); keys.push({ key })
      const [directory] = await discoverResourceDirectories([{ id: key, name: source.name, path: resolve(canonical), entries: [] }], source.kind)
      if (source.kind === 'skill') {
        const catalog = await listExpertSkillSource(expert.key!, directory)
        if (!catalog.roots[0].available) throw new Error(catalog.roots[0].issue ?? 'Resource directory unavailable.')
        directories.push(directory)
        for (const skill of catalog.skills) {
          if (skill.loadError) result.errors.push({ name: `${source.name}/${skill.name}`, error: JSON.stringify(skill.loadError) })
          else capabilities.skills.entries.push({ id: skill.id, model: true, shortcut: false })
        }
      } else {
        const catalog = await listExpertToolSource(expert.key!, directory)
        if (catalog.roots[0].error) throw new Error(JSON.stringify(catalog.roots[0].error))
        for (const tool of catalog.tools) {
          if (tool.error) result.errors.push({ name: `${source.name}/${tool.name}`, error: JSON.stringify(tool.error) })
          else if (customToolCapabilityIssue(tool.definition, expert.configuration.capabilities.backgroundTools)) result.errors.push({ name: `${source.name}/${tool.name}`, error: 'This tool requires the background tools capability.' })
          else if (tool.definition) {
            const name = tool.definition.name.toLowerCase()
            if (toolNames.has(name)) result.errors.push({ name: `${source.name}/${tool.name}`, error: 'Duplicate tool name; the earlier source takes precedence.' })
            else { toolNames.add(name); capabilities.customTools.entries.push(tool.id); result.configuration.customTools.push(resolveCustomTool(tool.definition, resourcePlatform())) }
          }
        }
      }
    } catch (error) {
      signal?.throwIfAborted()
      result.errors.push({ name: source.name, error: error instanceof Error ? error.message : String(error) })
    }
  }
  if (directories.length) result.configuration.expertSkillSources = [{ id: expert.key!, directories, frozen: true }]
  return result
}

export async function loadExpertExternalResources(experts: ExpertSnapshot[], previous: ExpertResourceDiscovery[], signal: AbortSignal, pending = new Map<string, Promise<ExpertResourceDiscovery>>()): Promise<ExpertResourceDiscovery[]> {
  const result: ExpertResourceDiscovery[] = []
  for (const expert of experts) {
    signal.throwIfAborted()
    if (!expert.externalSources?.length) continue
    const saved = previous.find(item => item.id === expert.id)
    if (saved) { result.push(saved); continue }
    let discovery = pending.get(expert.id)
    if (!discovery) { discovery = discoverExpertExternalResources(expert, signal); pending.set(expert.id, discovery) }
    result.push(await discovery)
  }
  return result
}

/** One loader belongs to one Agent run, including concurrent load_expert calls. */
export function createExpertExternalResourceLoader() {
  const pending = new Map<string, Promise<ExpertResourceDiscovery>>()
  return (experts: ExpertSnapshot[], previous: ExpertResourceDiscovery[], signal: AbortSignal) => loadExpertExternalResources(experts, previous, signal, pending)
}
