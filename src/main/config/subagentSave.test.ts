import { cp, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaultCapabilities, serializeCapabilities } from '@shared/agentCapabilities'
import { subagentSaveConflict } from '@shared/subagentPackages'
import type { SubagentConfig } from '@shared/types'
import { normalizeSubagent } from './subagentConfigMapper'
import type { RawAppConfig, RawSubagentConfig } from './rawAppConfig'

vi.mock('electron', () => ({ shell: { trashItem: vi.fn() } }))
vi.mock('../toolsStore', () => ({ assertToolDirectoryTreeIdle: vi.fn(), validateToolManifestFileEdit: vi.fn(), listToolSnapshot: vi.fn(async () => ({ roots: [], tools: [] })) }))
vi.mock('../projectStore', () => ({ getProject: vi.fn() }))
vi.mock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))
vi.mock('../languageStore', () => ({ resolveDefaultProfile: vi.fn(async () => ({ assistant: { name: 'Test', role: '', newAvatarPath: '' }, user: { preferredName: '', personalInfo: '' } })) }))

let root: string
let packages: typeof import('../subagentPackages')
let files: typeof import('../subagentPackageFiles')
let appConfig: typeof import('./appConfig')
let rejectReads: boolean
let afterCommit: (() => Promise<void>) | undefined
beforeEach(async () => {
  vi.resetModules()
  rejectReads = false
  afterCommit = undefined
  root = await realpath(await mkdtemp(join(tmpdir(), 'anas-subagent-save-')))
  const bundled = join(root, 'bundled')
  await cp(resolve('data/config'), join(bundled, 'config'), { recursive: true })
  await cp(resolve('data/subagents'), join(bundled, 'subagents'), { recursive: true })
  vi.doMock('./dataDir', () => ({ getDataDir: () => root, getBundledDataDir: () => bundled,
    getBundledExamplesDir: () => resolve('data/examples'), getConfigFile: (name: string) => join(root, 'config', name), getBundledConfigFile: (name: string) => join(bundled, 'config', name),
    skillsConfigFileName: 'skills.json', customToolsConfigFileName: 'tools.json', subagentsConfigFileName: 'subagents.json', getSkillsDir: () => join(root, 'skills'), getSystemSkillsDir: () => resolve('data/skills'), getSkillExamplesDir: () => join(root, 'examples/skills'), getSubagentExamplesDir: () => resolve('data/examples/subagents') }))
  // Keep the package catalog and transaction writes real, while isolating unrelated app settings.
  vi.doMock('./rawAppConfig', () => ({
    asRecord: (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value : {},
    readRawConfig: async () => {
      if (rejectReads) throw new Error('Catalog unavailable')
      return { providers: [], settings: JSON.parse(await readFile(resolve('data/config/settings.json'), 'utf8')), experts: [], mcp_servers: [], subagents: await packages.readSubagentPackages(root) }
    },
    readBundledRawConfig: async () => ({ providers: [], settings: {}, experts: [], mcp_servers: [], subagents: [] }),
    userSettingsConfigExists: async () => true,
    writeRawSubagentsConfig: async (config: RawAppConfig, expected: readonly RawSubagentConfig[], source?: { id: string; path: string }) => {
      const committed = await packages.writeSubagentPackages(config.subagents ?? [], expected, source)
      await afterCommit?.()
      return committed
    }
  }))
  packages = await import('../subagentPackages')
  files = await import('../subagentPackageFiles')
  appConfig = await import('./appConfig')
  await packages.initializeSubagentPackages()
  const existing = await packages.readSubagentPackages(root)
  await packages.writeSubagentPackages([...existing, { id: 'reader', name: 'Original', description: 'Before', enabled: true, system_prompt: 'Old prompt', capabilities: serializeCapabilities(defaultCapabilities) }], existing, { id: 'user', path: join(root, 'subagents') })
})
afterEach(async () => { vi.doUnmock('./dataDir'); vi.doUnmock('./rawAppConfig'); await rm(root, { recursive: true, force: true }) })

it.each(['file-save', 'source-replacement'] as const)('rejects an old form after %s and permits retry with the current baseline', async change => {
  const original = await packages.findSubagentPackage('reader')
  const baseline = normalizeSubagent(original, 1)
  let directory = original.directory!
  if (change === 'file-save') {
    const preview = await files.readSubagentFile('reader', 'PROMPT.md')
    await files.saveSubagentFile('reader', 'PROMPT.md', { content: 'New saved prompt', revision: preview.revision!, resolvedPath: preview.resolvedPath })
  } else {
    const external = join(root, 'external')
    await mkdir(external)
    await packages.addExternalSubagentDirectory(external)
    await rename(original.directory!, join(root, 'kept-original'))
    directory = join(external, 'reader')
    await packages.writeSubagentDefinition(directory, { ...original, name: 'Replacement', system_prompt: 'New saved prompt' })
  }
  const prompt = await readFile(join(directory, 'PROMPT.md'), 'utf8')
  const manifest = await readFile(join(directory, 'AGENT.json'), 'utf8')
  await expect(appConfig.saveSubagent({ ...baseline, originalId: baseline.id, description: 'Stale edit' }, baseline)).rejects.toThrow(subagentSaveConflict)
  expect(await readFile(join(directory, 'PROMPT.md'), 'utf8')).toBe(prompt)
  expect(await readFile(join(directory, 'AGENT.json'), 'utf8')).toBe(manifest)
  const current = (await appConfig.getAppConfigSnapshot()).subagents.find(agent => agent.id === 'reader')!
  const result = await appConfig.saveSubagent({ ...current, originalId: current.id, description: 'Current edit' }, current)
  expect(result).toMatchObject({ description: 'Current edit', systemPrompt: 'New saved prompt', directory })
  expect((await readFile(join(directory, 'PROMPT.md'), 'utf8')).trim()).toBe('New saved prompt')
})

it('compares the source directory even when the replacement has an identical definition', async () => {
  const original = await packages.findSubagentPackage('reader'), baseline = normalizeSubagent(original, 1)
  const external = join(root, 'external')
  await mkdir(external); await packages.addExternalSubagentDirectory(external)
  await rename(original.directory!, join(root, 'kept-original'))
  const directory = join(external, 'reader')
  await packages.writeSubagentDefinition(directory, original)
  const before = await readFile(join(directory, 'AGENT.json'), 'utf8')
  await expect(appConfig.saveSubagent({ ...baseline, originalId: baseline.id, description: 'Stale edit' }, baseline)).rejects.toThrow(subagentSaveConflict)
  expect(await readFile(join(directory, 'AGENT.json'), 'utf8')).toBe(before)
})

it('does not accept a missing baseline, a null update baseline or a removed target', async () => {
  const original = await packages.findSubagentPackage('reader'), baseline = normalizeSubagent(original, 1)
  const payload = { ...baseline, originalId: baseline.id, description: 'Unsafe edit' }
  const before = await readFile(join(original.directory!, 'AGENT.json'), 'utf8')
  await expect(appConfig.saveSubagent(payload, undefined as unknown as SubagentConfig)).rejects.toThrow(subagentSaveConflict)
  await expect(appConfig.saveSubagent(payload, null)).rejects.toThrow(subagentSaveConflict)
  expect(await readFile(join(original.directory!, 'AGENT.json'), 'utf8')).toBe(before)
  await rename(original.directory!, join(root, 'kept-original'))
  await expect(appConfig.saveSubagent(payload, baseline)).rejects.toThrow(subagentSaveConflict)
})

it('creates with an explicit null baseline and advances the baseline after a rename', async () => {
  const created = await appConfig.saveSubagent({ id: 'created', name: 'Created', enabled: false, description: '', systemPrompt: '', capabilities: structuredClone(defaultCapabilities) }, null, { id: 'user', path: join(root, 'subagents') })
  const renamed = await appConfig.saveSubagent({ ...created, originalId: created.id, id: 'renamed' }, created)
  expect(renamed.directory).toBe(join(root, 'subagents/renamed'))
  const saved = await appConfig.saveSubagent({ ...renamed, originalId: renamed.id, description: 'After rename' }, { ...renamed, index: 99 })
  expect(saved.description).toBe('After rename')
  await expect(appConfig.saveSubagent({ ...created, originalId: created.id, id: 'renamed', description: 'Old acknowledgement' }, created)).rejects.toThrow(subagentSaveConflict)
})

it('acknowledges the committed definition even when a subsequent catalog read would fail', async () => {
  const baseline = normalizeSubagent(await packages.findSubagentPackage('reader'), 1)
  afterCommit = async () => { rejectReads = true }
  const saved = await appConfig.saveSubagent({ ...baseline, originalId: baseline.id, systemPrompt: 'Committed prompt' }, baseline)
  expect(saved.systemPrompt).toBe('Committed prompt')
  expect((await readFile(join(saved.directory!, 'PROMPT.md'), 'utf8')).trim()).toBe('Committed prompt')
  await expect(appConfig.getAppConfigSnapshot()).rejects.toThrow('Catalog unavailable')
})

it('does not adopt an external edit made after publication as the acknowledgement for queued saves', async () => {
  const baseline = normalizeSubagent(await packages.findSubagentPackage('reader'), 1)
  afterCommit = () => writeFile(join(baseline.directory!, 'PROMPT.md'), 'External prompt after commit')
  const saved = await appConfig.saveSubagent({ ...baseline, originalId: baseline.id, systemPrompt: 'Our prompt' }, baseline)
  expect(saved.systemPrompt).toBe('Our prompt')
  await expect(appConfig.saveSubagent({ ...saved, originalId: saved.id, description: 'Queued edit' }, saved)).rejects.toThrow(subagentSaveConflict)
  expect(await readFile(join(saved.directory!, 'PROMPT.md'), 'utf8')).toBe('External prompt after commit')
})

it.each(['source-replacement', 'definition-change', 'removed'] as const)('rejects an old deletion confirmation after %s', async change => {
  const original = await packages.findSubagentPackage('reader'), baseline = normalizeSubagent(original, 1)
  let directory = original.directory!
  if (change === 'definition-change') await writeFile(join(directory, 'PROMPT.md'), 'New definition')
  else {
    await rename(directory, join(root, 'kept-original'))
    if (change === 'source-replacement') {
      const external = join(root, 'external')
      await mkdir(external); await packages.addExternalSubagentDirectory(external)
      directory = join(external, 'reader')
      await packages.writeSubagentDefinition(directory, original)
    }
  }
  await expect(appConfig.deleteSubagent(baseline.id, baseline)).rejects.toThrow(subagentSaveConflict)
  if (change !== 'removed') {
    expect(await readFile(join(directory, 'AGENT.json'), 'utf8')).toContain('reader')
    const current = normalizeSubagent(await packages.findSubagentPackage('reader'), 1)
    await appConfig.deleteSubagent(current.id, current)
    await expect(readFile(join(directory, 'AGENT.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  }
})

it('does not create or import into a root whose public ID now belongs to another path', async () => {
  const first = join(root, 'first'), replacement = join(root, 'replacement'), sourcePackage = join(root, 'source-package')
  await mkdir(first); await mkdir(replacement); await packages.addExternalSubagentDirectory(first)
  const source = (await packages.listSubagentRoots()).find(value => value.path === first)!
  const id = await packages.nextSubagentPackageName(source.id)
  await packages.writeSubagentDefinition(sourcePackage, { id: 'imported', name: 'Imported', description: 'Imported', enabled: true, system_prompt: 'Imported prompt', capabilities: serializeCapabilities(defaultCapabilities) })
  const configPath = join(root, 'config/subagents.json'), settings = JSON.parse(await readFile(configPath, 'utf8'))
  settings.external_directories[0].path = replacement
  await writeFile(configPath, JSON.stringify(settings))
  const payload = { id, name: 'Created', enabled: false, description: '', systemPrompt: '', capabilities: structuredClone(defaultCapabilities) }
  await expect(appConfig.saveSubagent(payload, null, source)).rejects.toThrow(subagentSaveConflict)
  await expect(packages.importSubagentPackages([sourcePackage], source)).rejects.toThrow(subagentSaveConflict)
  expect(await packages.packageExists(join(first, id))).toBe(false)
  expect(await packages.packageExists(join(replacement, id))).toBe(false)
  expect(await packages.packageExists(join(replacement, 'imported'))).toBe(false)
  const confirmed = { id: source.id, path: replacement }
  expect((await appConfig.saveSubagent(payload, null, confirmed)).directory).toBe(join(replacement, id))
  await packages.importSubagentPackages([sourcePackage], confirmed)
  expect((await packages.findSubagentPackage('imported')).directory).toBe(join(replacement, 'imported'))
})

it('acknowledges deletion without an unrelated post-commit catalog read', async () => {
  const baseline = normalizeSubagent(await packages.findSubagentPackage('reader'), 1)
  afterCommit = async () => { rejectReads = true }
  await expect(appConfig.deleteSubagent(baseline.id, baseline)).resolves.toBeUndefined()
  expect(await packages.packageExists(baseline.directory!)).toBe(false)
  await expect(appConfig.getAppConfigSnapshot()).rejects.toThrow('Catalog unavailable')
})

it('returns the committed move order without an unrelated post-commit catalog read', async () => {
  const created = await appConfig.saveSubagent({ id: 'second', name: 'Second', enabled: false, description: '', systemPrompt: '', capabilities: structuredClone(defaultCapabilities) }, null, { id: 'user', path: join(root, 'subagents') })
  afterCommit = async () => { rejectReads = true }
  const saved = await appConfig.moveSubagent(created.id, -1)
  expect(saved.map(agent => [agent.index, agent.id])).toEqual([[0, 'general-purpose'], [1, 'second'], [2, 'reader']])
  await expect(appConfig.getAppConfigSnapshot()).rejects.toThrow('Catalog unavailable')
})
