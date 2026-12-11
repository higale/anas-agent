import { readFileSync } from 'node:fs'
import { directoryReference } from '../test/resourceFixtures'
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultCapabilities, parseCapabilities, resolvePluginCapabilities, resolveSkillSelection, serializeCapabilities } from '@shared/agentCapabilities'
import { customToolDefaults, serializeToolManifest } from '@shared/customTools'
import { resolveToolSelection } from '@shared/toolPackages'
import type { RawSubagentConfig } from './config/rawAppConfig'

vi.mock('electron', () => ({ shell: { trashItem: vi.fn() } }))
vi.mock('./projectStore', () => ({ getProject: vi.fn(), registerProjectResources: vi.fn(async () => []) }))
vi.mock('./runtimeLogger', () => ({ runtimeLog: vi.fn() }))
let root: string
let bundled: string
let packages: typeof import('./subagentPackages')
let files: typeof import('./subagentPackageFiles')
let tools: typeof import('./toolsStore')
let skills: typeof import('./skillsStore')
async function text(path: string, value: string) { await mkdir(dirname(path), { recursive: true }); await writeFile(path, value) }
const agentDefinition = (name: string): RawSubagentConfig => ({ id: name, name, description: 'Own resources.', enabled: true,
  system_prompt: 'Complete work.', capabilities: serializeCapabilities(defaultCapabilities) })

it('retains a large SVG choice through manifest editing and rename, then removes it on reset', async () => {
  await addAgent('icon-agent')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><desc>${'x'.repeat(800_000)}</desc></svg>`
  const icon = { type: 'image' as const, data: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
    svg_transform: { crop: { x: -50, y: 0, width: 200, height: 100 }, rotation: 90 } }
  const opening = await packages.readSubagentPackages(root)
  await packages.writeSubagentPackages(opening.map(item => item.id === 'icon-agent' ? { ...item, icon_choice: icon } : item), opening)
  const { readSubagentFile, saveSubagentFile } = await import('./subagentPackageFiles')
  const file = await readSubagentFile('icon-agent', 'AGENT.json')
  expect(file.size).toBeGreaterThan(1024 * 1024)
  expect(JSON.parse(file.content!).icon_choice).toEqual(icon)
  await saveSubagentFile('icon-agent', 'AGENT.json', { content: file.content!.replace('Own resources.', 'Edited description.'), revision: file.revision!, resolvedPath: file.resolvedPath })
  const current = await packages.readSubagentPackages(root), original = current.find(item => item.id === 'icon-agent')!
  await packages.writeSubagentPackages(current.map(item => item.id === original.id ? { ...item, id: 'renamed-icon' } : item), current)
  expect(await packages.findSubagentPackage('renamed-icon')).toMatchObject({ key: original.key, icon_choice: icon, description: 'Edited description.' })
  const renamed = await packages.readSubagentPackages(root)
  await packages.writeSubagentPackages(renamed.map(item => item.id === 'renamed-icon' ? { ...item, icon_choice: undefined } : item), renamed)
  const saved = await packages.findSubagentPackage('renamed-icon')
  expect(JSON.parse(await readFile(join(saved.directory!, 'AGENT.json'), 'utf8'))).not.toHaveProperty('icon_choice')
})
const registrationCache = new Map<string, { key: string; skill_sources: { key: string; entries: { key: string }[] }[]; tool_sources: { key: string; entries: { key: string }[] }[] }>()
function agentRegistration(id: string) {
  const entry = JSON.parse(readFileSync(join(root, 'config/subagents.json'), 'utf8')).packages?.find((item: { relative_path: string }) => item.relative_path === id)
  if (entry) registrationCache.set(id, entry)
  const found = entry ?? registrationCache.get(id)
  if (!found) throw new Error(`Test Agent registration missing: ${id}`)
  return found as NonNullable<ReturnType<typeof registrationCache.get>>
}
function agentKey(id: string) { return agentRegistration(id).key }
function agentResource(id: string, kind: 'skill' | 'tool') {
  const owner = agentRegistration(id), source = owner[kind === 'skill' ? 'skill_sources' : 'tool_sources'][0]
  return `subagent:${owner.key}:${kind}:${source.key}:${source.entries[0].key}`
}
async function addAgent(name: string) {
  await packages.writeSubagentPackages([...(await packages.readSubagentPackages(root)), agentDefinition(name)], undefined, { id: 'user', path: join(root, 'subagents') })
  return (await packages.findSubagentPackage(name)).directory!
}

it('keeps Agent registration, local resources and host bindings when the invocation ID changes', async () => {
  const directory = await addAgent('registered')
  await addResources(directory)
  const opening = await packages.readSubagentPackages(root), original = opening.find(item => item.id === 'registered')!
  const source = original.packageToolSource!, child = source.entries![0]
  const capabilities = parseCapabilities(original.capabilities)
  const changed = { ...original, id: 'new-call-id', enabled: false, model_config_id: 'local-model', model_parameter_preset_id: null,
    capabilities: serializeCapabilities({ ...capabilities, customTools: { ...capabilities.customTools, sourceModes: { [`subagent:${original.key}:tool:${source.id}`]: 'off' } } }) }
  await packages.writeSubagentPackages(opening.map(item => item.key === original.key ? changed : item), opening)
  const saved = await packages.findSubagentPackage('new-call-id')
  expect(saved).toMatchObject({ key: original.key, enabled: false, model_config_id: 'local-model', model_parameter_preset_id: null })
  expect(saved.packageToolSource?.id).toBe(source.id)
  expect(saved.packageToolSource?.entries).toEqual(source.entries)
  expect(parseCapabilities(saved.capabilities).customTools.sourceModes).toEqual({ [`subagent:${original.key}:tool:${source.id}`]: 'off' })
  expect(parseCapabilities(saved.capabilities).customTools).not.toHaveProperty('package')
  const manifest = await readFile(join(saved.directory!, 'AGENT.json'), 'utf8')
  expect(manifest).not.toContain(original.key)
  expect(manifest).not.toContain(child.key)
  expect(JSON.parse(manifest)).not.toHaveProperty('model_config_id')
  const host = JSON.parse(await readFile(join(root, 'config/subagents.json'), 'utf8'))
  expect(host.disabled).toContain(original.key)
  expect(host.packages.find((item: { key: string }) => item.key === original.key).settings.model_config_id).toBe('local-model')
})

it.each(['user', 'external'] as const)('reports unsupported %s Agent packages while keeping valid packages and original files', async source => {
  const directory = source === 'user' ? join(root, 'subagents') : join(root, 'old-library')
  if (source === 'external') { await mkdir(directory); await packages.addExternalSubagentDirectory(directory) }
  await packages.writeSubagentDefinition(join(directory, 'reader'), agentDefinition('reader'))
  const invalid = JSON.stringify({ ...agentDefinition('old-agent'), id: 'con', version: 0 })
  await text(join(directory, 'old-agent/AGENT.json'), invalid)
  await text(join(directory, 'old-agent/PROMPT.md'), 'Keep the original prompt.')
  const file = join(root, 'config/subagents.json')
  await packages.readSubagentPackages(root)
  const config = JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), order: ['000000000000', agentKey('reader')], disabled: ['000000000000', agentKey('reader')] })
  await writeFile(file, config)
  expect((await packages.readSubagentPackages(root)).map(agent => [agent.id, agent.enabled])).toEqual([['reader', false], ['general-purpose', true]])
  const catalog = (await packages.listSubagentRoots()).find(item => item.path === directory)!
  expect(catalog).toMatchObject({ available: true, agentIds: ['reader'] })
  expect(catalog.errors).toHaveLength(1)
  expect(catalog.errors[0]).toMatchObject({ path: join(directory, 'old-agent'), message: expect.stringContaining('Invalid resource ID') })
  expect(await readFile(file, 'utf8')).toBe(config)
  expect(await readFile(join(directory, 'old-agent/AGENT.json'), 'utf8')).toBe(invalid)
  expect(await readFile(join(directory, 'old-agent/PROMPT.md'), 'utf8')).toBe('Keep the original prompt.')
})

it.each(['save', 'rename', 'delete'] as const)('allows %s after a user Agent prompt was deleted', async operation => {
  const directory = await addAgent('missing-prompt')
  await writeFile(join(directory, 'resource.txt'), 'Preserved resource')
  await rm(join(directory, 'PROMPT.md'))
  const current = await packages.readSubagentPackages(root)
  const next = operation === 'delete' ? current.filter(item => item.id !== 'missing-prompt') : current.map(item => item.id === 'missing-prompt'
    ? { ...item, ...(operation === 'rename' ? { id: 'restored-agent' } : {}), system_prompt: 'Restored instructions' } : item)
  await packages.writeSubagentPackages(next, current)
  if (operation === 'delete') expect(await packages.packageExists(directory)).toBe(false)
  else {
    const saved = await packages.findSubagentPackage(operation === 'rename' ? 'restored-agent' : 'missing-prompt')
    expect(saved.system_prompt).toBe('Restored instructions')
    expect(await readFile(join(saved.directory!, 'resource.txt'), 'utf8')).toBe('Preserved resource')
    expect((await packages.listSubagentRoots()).flatMap(root => root.errors)).toEqual([])
  }
})

it.each(['save', 'rename', 'delete'] as const)('restores the missing prompt and partial manifest state after a failed Agent %s', async operation => {
  const directory = await addAgent('partial-agent'), path = join(directory, 'AGENT.json')
  const raw = JSON.parse(await readFile(path, 'utf8'))
  raw.capabilities.environment = 'invalid'
  const original = JSON.stringify(raw)
  await writeFile(path, original); await rm(join(directory, 'PROMPT.md'))
  const current = await packages.readSubagentPackages(root)
  const next = operation === 'delete' ? current.filter(item => item.id !== 'partial-agent') : current.map(item => item.id === 'partial-agent'
    ? { ...item, ...(operation === 'rename' ? { id: 'renamed-agent' } : {}), system_prompt: 'New prompt' } : item)
  const atomic = await import('./atomicJson')
  let fail = true
  vi.doMock('./atomicJson', () => ({ ...atomic, writeJsonFileAtomic: async (...args: Parameters<typeof atomic.writeJsonFileAtomic>) => {
    if (fail && args[0] === join(root, 'config/subagents.json')) { fail = false; throw new Error('Partial Agent commit failed') }
    await atomic.writeJsonFileAtomic(...args)
  } }))
  vi.resetModules(); packages = await import('./subagentPackages')
  await expect(packages.writeSubagentPackages(next, current)).rejects.toThrow('Partial Agent commit failed')
  expect(await readFile(path, 'utf8')).toBe(original)
  expect(await packages.packageExists(join(directory, 'PROMPT.md'))).toBe(false)
  expect(await packages.packageExists(join(root, 'subagents/.transaction'))).toBe(false)
  expect((await packages.readSubagentPackages(root)).some(item => item.id === 'partial-agent')).toBe(true)
  await packages.writeSubagentPackages(next, current)
})

it('keeps invalid bundled Agent definitions fatal', async () => {
  await writeFile(join(bundled, 'subagents/general-purpose/AGENT.json'), '{broken')
  await expect(packages.readSubagentPackages(root)).rejects.toThrow()
})

it('keeps external Agent registration keys immutable when editing source names', async () => {
  const first = join(root, 'first-library'), second = join(root, 'second-library')
  await mkdir(first); await mkdir(second)
  await packages.addExternalSubagentDirectory(first); await packages.addExternalSubagentDirectory(second)
  const roots = (await packages.listSubagentRoots()).filter(item => item.kind === 'external')
  await packages.updateExternalSubagentDirectory(roots[0].id, { id: roots[0].id, name: 'First' })
  const file = join(root, 'config/subagents.json'), before = await readFile(file, 'utf8')
  await expect(packages.updateExternalSubagentDirectory(roots[1].id, { id: roots[0].id, name: 'Second' })).rejects.toThrow('cannot be changed')
  expect(await readFile(file, 'utf8')).toBe(before)
  expect((await packages.listSubagentRoots()).filter(item => item.kind === 'external').map(item => item.path)).toEqual([first, second])
})

it.each(['root', 'manifest'] as const)('reports user Agent %s filesystem failures at the affected boundary', async kind => {
  const directory = await addAgent('reader'), fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  const denied = Object.assign(new Error('Access denied'), { code: 'EACCES' })
  vi.doMock('node:fs/promises', () => ({ ...fs,
    readdir: async (...args: Parameters<typeof fs.readdir>) => {
      if (kind === 'root' && args[0] === join(root, 'subagents')) throw denied
      return fs.readdir(...args)
    },
    readFile: async (...args: Parameters<typeof fs.readFile>) => {
      if (kind === 'manifest' && args[0] === join(directory, 'AGENT.json')) throw denied
      return fs.readFile(...args)
    }
  }))
  vi.resetModules(); packages = await import('./subagentPackages')
  if (kind === 'root') await expect(packages.readSubagentPackages(root)).rejects.toThrow('Access denied')
  else {
    expect((await packages.readSubagentPackages(root)).some(agent => agent.id === 'general-purpose')).toBe(true)
    const user = (await packages.listSubagentRoots()).find(source => source.kind === 'user')!
    expect(user.errors).toEqual([{ path: directory, message: 'Error: Access denied' }])
  }
})

it('retains an editable Agent and its valid capabilities when one selection and its prompt fail', async () => {
  const directory = join(root, 'subagents/partial'), path = join(directory, 'AGENT.json')
  await packages.writeSubagentDefinition(directory, agentDefinition('partial'))
  const manifest = JSON.parse(await readFile(path, 'utf8'))
  manifest.capabilities.skills.entries = [null, { id: 'guide', model: true, shortcut: false }]
  const content = JSON.stringify(manifest)
  await writeFile(path, content)
  await rm(join(directory, 'PROMPT.md'))
  const agent = await packages.findSubagentPackage('partial')
  expect(parseCapabilities(agent.capabilities).skills.entries.map(item => item.id)).toEqual(['guide'])
  expect(parseCapabilities(agent.capabilities).memory).toBe(true)
  expect(agent.system_prompt).toBe('')
  const issues = (await packages.listSubagentRoots()).find(source => source.kind === 'user')!.errors
  expect(issues).toHaveLength(2)
  expect(issues.map(issue => issue.path)).toEqual([path, join(directory, 'PROMPT.md')])
  expect(issues.every(issue => issue.packageId === 'partial')).toBe(true)
  expect((await files.readSubagentFile('partial', 'AGENT.json')).content).toBe(content)
  expect(await readFile(path, 'utf8')).toBe(content)
})

it.each(['root', 'ancestor'])('rejects Agent creation and import after the external %s is redirected, without leaving a transaction', async kind => {
  const parent = join(root, 'library-parent'), library = join(parent, 'library')
  const replacement = join(root, 'replacement'), destination = join(replacement, 'library')
  await mkdir(library, { recursive: true }); await mkdir(destination, { recursive: true })
  await packages.addExternalSubagentDirectory(library)
  const source = (await packages.listSubagentRoots()).find(item => item.path === library)!
  const before = await readFile(join(root, 'config/subagents.json'), 'utf8')
  const existing = await packages.readSubagentPackages(root)
  const redirected = kind === 'root' ? library : parent
  await rename(redirected, `${redirected}-original`)
  await symlink(kind === 'root' ? destination : replacement, redirected, process.platform === 'win32' ? 'junction' : 'dir')
  expect((await packages.listSubagentRoots()).find(item => item.id === source.id)?.available).toBe(false)
  await packages.writeSubagentDefinition(join(root, 'incoming'), agentDefinition('imported'))
  await expect(packages.nextSubagentPackageName(source.id)).rejects.toThrow('unavailable')
  await expect(packages.writeSubagentPackages([...existing, agentDefinition('new-agent')], existing, source)).rejects.toThrow('unavailable')
  await expect(packages.importSubagentPackages([join(root, 'incoming')], source)).rejects.toThrow('unavailable')
  expect(await readdir(destination)).toEqual([])
  expect(await readdir(join(root, 'subagents'))).toEqual([])
  expect(await readFile(join(root, 'config/subagents.json'), 'utf8')).toBe(before)
  await expect(packages.readSubagentPackages(root)).resolves.toEqual(existing)
  await rename(redirected, `${redirected}-link`)
  await rename(`${redirected}-original`, redirected)
  await packages.initializeSubagentPackages()
  await packages.writeSubagentPackages([...existing, agentDefinition('new-agent')], existing, source)
  expect((await packages.findSubagentPackage('new-agent')).directory).toBe(join(library, 'new-agent'))
})

it('does not make a full external Agent directory unavailable by creating one more package', async () => {
  const library = join(root, 'full-library')
  await mkdir(library)
  await packages.addExternalSubagentDirectory(library)
  const source = (await packages.listSubagentRoots()).find(item => item.path === library)!
  const existing = await packages.readSubagentPackages(root)
  await Promise.all(Array.from({ length: 2048 }, (_, index) => writeFile(join(library, `entry-${index}`), '')))
  await expect(packages.writeSubagentPackages([...existing, agentDefinition('overflow')], existing, source)).rejects.toThrow('2048')
  expect(await readdir(library)).toHaveLength(2048)
  expect(await readdir(join(root, 'subagents'))).toEqual([])
  expect((await packages.listSubagentRoots()).find(item => item.id === source.id)?.available).toBe(true)
})

it('creates and imports subagents in the selected external directory without a user fallback', async () => {
  const library = join(root, 'create-library')
  await mkdir(join(library, 'custom-agent-1'), { recursive: true })
  await packages.addExternalSubagentDirectory(library)
  const source = (await packages.listSubagentRoots()).find(item => item.path === library)!
  expect(await packages.nextSubagentPackageName(source.id)).toBe('custom-agent-2')
  const current = await packages.readSubagentPackages(root)
  await packages.writeSubagentPackages([...current, agentDefinition('external-new')], current, source)
  expect((await packages.findSubagentPackage('external-new')).directory).toBe(join(library, 'external-new'))
  expect(await packages.packageExists(join(root, 'subagents/external-new'))).toBe(false)
  await packages.writeSubagentDefinition(join(root, 'import-source'), agentDefinition('imported-new'))
  await packages.importSubagentPackages([join(root, 'import-source')], source)
  expect((await packages.findSubagentPackage('imported-new')).directory).toBe(join(library, 'imported-new'))
  const next = [...await packages.readSubagentPackages(root), agentDefinition('missing-target')]
  await expect(packages.writeSubagentPackages(next)).rejects.toThrow('Select an editable')
  await expect(packages.writeSubagentPackages(next, undefined, { id: 'system', path: join(bundled, 'subagents') })).rejects.toThrow('Select an editable')
  await packages.updateExternalSubagentDirectory(source.id, { remove: true })
  await expect(packages.writeSubagentPackages([...await packages.readSubagentPackages(root), agentDefinition('removed-target')], undefined, source)).rejects.toThrow('Select an editable')
})

it.each([false, true])('retains a published new subagent after a failed commit and allows retry, external=%s', async external => {
  const library = join(root, external ? 'create-library' : 'subagents')
  if (external) { await mkdir(library); await packages.addExternalSubagentDirectory(library) }
  const rootId = external ? (await packages.listSubagentRoots()).find(item => item.path === library)!.id : 'user'
  const current = await packages.readSubagentPackages(root)
  const atomic = await import('./atomicJson')
  vi.doMock('./atomicJson', () => ({ ...atomic, writeJsonFileAtomic: async (...args: Parameters<typeof atomic.writeJsonFileAtomic>) => {
    if (args[0] === join(root, 'config/subagents.json')) {
      await text(join(library, 'external-new/after-publication.txt'), 'External edit')
      throw new Error('Commit failed')
    }
    await atomic.writeJsonFileAtomic(...args)
  } }))
  vi.resetModules(); packages = await import('./subagentPackages')
  await expect(packages.writeSubagentPackages([...current, agentDefinition('external-new')], current, { id: rootId, path: library })).rejects.toThrow('Commit failed')
  const entries = await readdir(library)
  expect(entries).toHaveLength(1)
  expect(entries[0]).toMatch(/^\.recovery-/)
  expect(await readFile(join(library, entries[0], 'after-publication.txt'), 'utf8')).toBe('External edit')
  expect(await packages.packageExists(join(library, 'external-new'))).toBe(false)
  vi.doUnmock('./atomicJson'); vi.resetModules(); packages = await import('./subagentPackages')
  await packages.writeSubagentPackages([...current, agentDefinition('external-new')], current, { id: rootId, path: library })
  expect((await packages.findSubagentPackage('external-new')).directory).toBe(join(library, 'external-new'))
})
async function addResources(directory: string) {
  await text(join(directory, 'skills/local-guide/SKILL.md'), '---\nname: local-guide\ndescription: Private guide.\n---\nRead the local report.\n')
  await text(join(directory, 'tools/query/TOOL.json'), JSON.stringify(serializeToolManifest({ ...customToolDefaults,
    id: 'query', name: 'query_local', description: 'Query local reports.', inputSchema: { type: 'object' } })))
  await text(join(directory, 'tools/query/report.txt'), 'keep')
  await packages.readSubagentPackages(root)
}
it.each(['regular', 'manifest', 'directory', 'external'] as const)('validates Agent Skill edits through %s paths and keeps ordinary files editable', async linked => {
  const directory = await addAgent('reporter')
  await addResources(directory)
  const declared = join(directory, 'skills/local-guide/SKILL.md')
  const original = await readFile(declared, 'utf8')
  let targetPath = 'skills/local-guide/SKILL.md'
  if (linked === 'directory') {
    await mkdir(join(directory, 'storage'))
    await rename(join(directory, 'skills/local-guide'), join(directory, 'storage/library'))
    await symlink(join(directory, 'storage/library'), join(directory, 'skills/local-guide'), 'junction')
    targetPath = 'storage/library/SKILL.md'
  } else if (linked === 'manifest' || linked === 'external') {
    const target = linked === 'external' ? join(root, 'outside-definition.md') : join(directory, 'storage/definition.md')
    await mkdir(dirname(target), { recursive: true })
    await rename(declared, target)
    await symlink(target, declared)
    targetPath = linked === 'external' ? 'outside.md' : 'storage/definition.md'
    if (linked === 'external') await symlink(target, join(directory, targetPath))
  }
  await symlink(declared, join(directory, 'alias.md'))
  for (const path of new Set(['skills/local-guide/SKILL.md', targetPath, 'alias.md'])) {
    const preview = await files.readSubagentFile('reporter', path)
    await expect(files.saveSubagentFile('reporter', path, { content: original.replace('name: local-guide', 'name: renamed'),
      revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('Invalid Skill: name_mismatch')
    expect(await readFile(declared, 'utf8')).toBe(original)
  }
  const preview = await files.readSubagentFile('reporter', targetPath)
  const updated = original.replace('Private guide.', 'Updated private guide.')
  await files.saveSubagentFile('reporter', targetPath, { content: updated, revision: preview.revision!, resolvedPath: preview.resolvedPath })
  expect(await readFile(declared, 'utf8')).toBe(updated)
  await text(join(directory, 'notes/SKILL.md'), 'Ordinary notes')
  const notes = await files.readSubagentFile('reporter', 'notes/SKILL.md')
  await files.saveSubagentFile('reporter', 'notes/SKILL.md', { content: 'Updated notes', revision: notes.revision!, resolvedPath: notes.resolvedPath })
  expect(await readFile(notes.resolvedPath, 'utf8')).toBe('Updated notes')
})

it('does not rewrite a Skill manifest shared by two Agent package declarations', async () => {
  const directory = await addAgent('reporter')
  await addResources(directory)
  await mkdir(join(directory, 'skills/other-guide'))
  await symlink(join(directory, 'skills/local-guide/SKILL.md'), join(directory, 'skills/other-guide/SKILL.md'))
  const preview = await files.readSubagentFile('reporter', 'skills/local-guide/SKILL.md')
  await expect(files.saveSubagentFile('reporter', preview.relativePath, { content: preview.content!.replace('Private guide.', 'Updated instructions'),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('shared by multiple Skill packages')
  expect(await readFile(preview.resolvedPath, 'utf8')).toBe(preview.content)
})

it.each(['renamed', 'taken'])('rejects changing a nested Agent tool name to %s through file editing', async name => {
  const directory = await addAgent('reporter')
  await addResources(directory)
  await text(join(directory, 'tools/other/TOOL.json'), JSON.stringify(serializeToolManifest({ ...customToolDefaults,
    id: 'taken', name: 'taken', description: 'Other tool.', inputSchema: { type: 'object' } })))
  const preview = await files.readSubagentFile('reporter', 'tools/query/TOOL.json')
  const original = JSON.parse(preview.content!)
  await symlink('tools/query/TOOL.json', join(directory, 'alias.json'))
  for (const path of ['tools/query/TOOL.json', 'alias.json']) {
    await expect(files.saveSubagentFile('reporter', path, { content: JSON.stringify({ ...original, name }),
      revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('Edit the tool name')
  }
  expect(await readFile(preview.resolvedPath, 'utf8')).toBe(preview.content)
  expect(await readdir(join(directory, 'tools'))).toEqual(['other', 'query'])
  await files.saveSubagentFile('reporter', 'tools/query/TOOL.json', { content: JSON.stringify({ ...original, description: 'Updated description.' }),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })
  const catalog = await tools.listSubagentTools([agentKey('reporter')])
  expect(catalog.map(tool => [tool.name, tool.error])).toEqual([['query_local', undefined], ['taken', undefined]])
  expect(catalog.find(tool => tool.name === 'query_local')?.description).toBe('Updated description.')
})
it.each(['invalid JSON', 'invalid name'])('repairs a nested Agent tool with %s without requiring its broken identity', async damaged => {
  const directory = await addAgent('reporter')
  await addResources(directory)
  const path = join(directory, 'tools/query/TOOL.json')
  const original = JSON.parse(await readFile(path, 'utf8'))
  await text(path, damaged === 'invalid JSON' ? '{broken' : JSON.stringify({ ...original, name: 'invalid name' }))
  const preview = await files.readSubagentFile('reporter', 'tools/query/TOOL.json')
  await files.saveSubagentFile('reporter', 'tools/query/TOOL.json', { content: JSON.stringify(original), revision: preview.revision!, resolvedPath: preview.resolvedPath })
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(original)
})
it('repairs duplicate nested Agent tool names while rejecting names occupied by another package', async () => {
  const directory = await addAgent('reporter')
  await addResources(directory)
  const path = join(directory, 'tools/query/TOOL.json'), original = JSON.parse(await readFile(path, 'utf8'))
  await text(join(directory, 'tools/duplicate/TOOL.json'), JSON.stringify(original))
  await text(join(directory, 'tools/other/TOOL.json'), JSON.stringify({ ...original, name: 'Taken' }))
  const preview = await files.readSubagentFile('reporter', 'tools/query/TOOL.json')
  await expect(files.saveSubagentFile('reporter', 'tools/query/TOOL.json', { content: JSON.stringify({ ...original, name: 'taken' }),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('already exists')
  expect(await readFile(path, 'utf8')).toBe(preview.content)
  await files.saveSubagentFile('reporter', 'tools/query/TOOL.json', { content: JSON.stringify({ ...original, name: 'repaired' }),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })
  const catalog = await tools.listSubagentTools([agentKey('reporter')])
  expect(catalog.every(tool => tool.definition && !tool.error)).toBe(true)
  expect(catalog.find(tool => tool.directory === join(directory, 'tools/query'))?.name).toBe('repaired')
})
it.each(['manifest', 'directory'])('validates Agent tool %s links by their declared source, including direct target edits', async linked => {
  const directory = await addAgent('reporter')
  await addResources(directory)
  const tool = join(directory, 'tools/query'), storage = join(directory, 'storage')
  await mkdir(storage)
  const target = linked === 'manifest' ? join(storage, 'definition.json') : join(storage, 'query/TOOL.json')
  if (linked === 'manifest') {
    await rename(join(tool, 'TOOL.json'), target)
    await symlink(target, join(tool, 'TOOL.json'))
  } else {
    await rename(tool, join(storage, 'query'))
    await symlink(join(storage, 'query'), tool, 'dir')
  }
  const original = JSON.parse(await readFile(target, 'utf8'))
  await text(join(directory, 'tools/other/TOOL.json'), JSON.stringify({ ...original, name: 'Taken' }))
  await text(join(storage, 'unrelated/TOOL.json'), JSON.stringify({ ...original, name: 'repaired' }))
  const targetPath = linked === 'manifest' ? 'storage/definition.json' : 'storage/query/TOOL.json'
  const preview = await files.readSubagentFile('reporter', targetPath)
  for (const path of ['tools/query/TOOL.json', targetPath]) {
    await expect(files.saveSubagentFile('reporter', path, { content: JSON.stringify({ ...original, name: 'renamed' }),
      revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('Edit the tool name')
  }
  expect(JSON.parse(await readFile(target, 'utf8'))).toEqual(original)
  await files.saveSubagentFile('reporter', targetPath, { content: JSON.stringify({ ...original, description: 'Linked description.' }),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })
  expect(JSON.parse(await readFile(target, 'utf8')).description).toBe('Linked description.')
  await expect(files.saveSubagentFile('reporter', targetPath, { content: JSON.stringify(original),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('changed outside')
  await writeFile(target, '{broken')
  const broken = await files.readSubagentFile('reporter', targetPath)
  await expect(files.saveSubagentFile('reporter', targetPath, { content: JSON.stringify({ ...original, name: 'taken' }),
    revision: broken.revision!, resolvedPath: broken.resolvedPath })).rejects.toThrow('already exists')
  await files.saveSubagentFile('reporter', targetPath, { content: JSON.stringify({ ...original, name: 'repaired' }),
    revision: broken.revision!, resolvedPath: broken.resolvedPath })
  expect((await tools.listSubagentTools([agentKey('reporter')])).find(entry => entry.directory === tool)).toMatchObject({ name: 'repaired', definition: { name: 'repaired' } })
})
it('rejects Agent tool edits when multiple declarations share the same manifest', async () => {
  const directory = await addAgent('reporter')
  await addResources(directory)
  await mkdir(join(directory, 'tools/duplicate'))
  await symlink(join(directory, 'tools/query/TOOL.json'), join(directory, 'tools/duplicate/TOOL.json'))
  const preview = await files.readSubagentFile('reporter', 'tools/query/TOOL.json')
  await expect(files.saveSubagentFile('reporter', 'tools/query/TOOL.json', { content: JSON.stringify({ ...JSON.parse(preview.content!), name: 'repaired' }),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('multiple tool packages')
  expect(await readFile(preview.resolvedPath, 'utf8')).toBe(preview.content)
})

async function pendingAgentRename(external: boolean) {
  const parent = join(root, external ? 'external' : 'subagents')
  const original = join(parent, 'reporter'), target = join(parent, 'research')
  await packages.writeSubagentDefinition(original, agentDefinition('reporter'))
  await addResources(original)
  if (external) await packages.addExternalSubagentDirectory(parent)
  const source = external ? (await packages.listSubagentRoots()).find(item => item.path === parent)! : undefined
  const stage = join(root, 'subagents/.transaction'), payload = external ? join(parent, '.anas-subagent-retained-test') : stage
  const before = await readFile(join(root, 'config/subagents.json'), 'utf8')
  await mkdir(stage); if (external) await mkdir(payload)
  await cp(original, join(payload, 'incoming'), { recursive: true })
  await packages.writeSubagentDefinition(join(payload, 'incoming'), agentDefinition('research'))
  await rename(original, join(payload, 'previous'))
  await rename(join(payload, 'incoming'), target)
  await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, directory: 'research', previous_directory: 'reporter', hadPackage: true, remove: false,
    before, after: JSON.stringify({ ...JSON.parse(before), revision: 'published' }), ...(source ? { externalRootId: source.id, stageId: 'retained-test' } : {}) }))
  return { parent, original, target, stage, payload, before }
}

async function preserveAgentRepair() {
  const preserved = await mkdtemp(join(root, 'preserved-'))
  await cp(join(root, 'subagents'), join(preserved, 'subagents'), { recursive: true, dereference: false, verbatimSymlinks: true })
  return preserved
}

beforeEach(async () => {
  vi.resetModules()
  registrationCache.clear()
  root = await realpath(await mkdtemp(join(tmpdir(), 'anas-agent-packages-')))
  bundled = join(root, 'bundled')
  await cp(resolve('data/config'), join(bundled, 'config'), { recursive: true })
  await writeFile(join(bundled, 'config/skills.json'), JSON.stringify({ version: 1, sources: [], availability: {} }))
  await cp(resolve('data/subagents'), join(bundled, 'subagents'), { recursive: true })
  vi.doMock('./config/dataDir', () => ({
    getDataDir: () => root, getBundledDataDir: () => bundled,
    getBundledExamplesDir: () => resolve('data/examples'),
    getConfigFile: (file: string) => join(root, 'config', file), getBundledConfigFile: (file: string) => join(bundled, 'config', file),
    skillsConfigFileName: 'skills.json', customToolsConfigFileName: 'tools.json', subagentsConfigFileName: 'subagents.json',
    getSkillsDir: () => join(root, 'skills'), getSystemSkillsDir: () => resolve('data/skills'),
    getSkillExamplesDir: () => join(root, 'examples/skills'),
    getSubagentExamplesDir: () => resolve('data/examples/subagents')
  }))
  packages = await import('./subagentPackages')
  tools = await import('./toolsStore')
  skills = await import('./skillsStore')
  files = await import('./subagentPackageFiles')
  await packages.initializeSubagentPackages()
})
afterEach(async () => { vi.doUnmock('./config/dataDir'); vi.doUnmock('./atomicJson'); vi.doUnmock('node:fs/promises'); await rm(root, { recursive: true, force: true }) })

describe('Agent directory packages', () => {
  it('allocates default names around existing names and differently named package directories', async () => {
    await packages.writeSubagentDefinition(join(root, 'subagents/custom-agent-1'), agentDefinition('research'))
    await packages.writeSubagentDefinition(join(root, 'subagents/writer'), agentDefinition('custom-agent-2'))
    expect(await packages.nextSubagentPackageName('user')).toBe('custom-agent-3')
  })

  it('allocates new names around case-insensitive IDs from another source', async () => {
    const library = join(root, 'external')
    await packages.writeSubagentDefinition(join(library, 'other-folder'), agentDefinition('CUSTOM-AGENT-1'))
    await packages.addExternalSubagentDirectory(library)
    const id = await packages.nextSubagentPackageName('user')
    expect(id).toBe('custom-agent-2')
    await addAgent(id)
    expect((await packages.findSubagentPackage(id)).directory).toBe(join(root, 'subagents', id))
  })

  it.each([false, true])('rejects occupied rename destinations and preserves both packages, external=%s', async external => {
    const parent = join(root, external ? 'external' : 'subagents')
    await packages.writeSubagentDefinition(join(parent, 'reporter'), agentDefinition('reporter'))
    if (external) await packages.addExternalSubagentDirectory(parent)
    await addResources(join(parent, 'reporter'))
    if (!external) await packages.writeSubagentDefinition(join(parent, 'research'), agentDefinition('other'))
    await text(join(parent, 'research/notes.txt'), 'Unrelated content')
    const values = await packages.readSubagentPackages(root)
    await expect(packages.writeSubagentPackages(values.map(agent => agent.id === 'reporter' ? { ...agent, id: 'research', name: 'research' } : agent), values, { id: 'user', path: join(root, 'subagents') })).rejects.toThrow(/directory already exists|Duplicate resource package location/)
    expect(await packages.findSubagentPackage('reporter')).toMatchObject({ name: 'reporter', directory: join(parent, 'reporter') })
    expect(await readFile(join(parent, 'research/notes.txt'), 'utf8')).toBe('Unrelated content')
    expect(await readFile(join(parent, 'reporter/tools/query/report.txt'), 'utf8')).toBe('keep')
  })

  it('rolls back a renamed package when its configuration commit fails and supports retry', async () => {
    const original = await addAgent('reporter')
    await addResources(original)
    const values = await packages.readSubagentPackages(root)
    const next = values.map(agent => agent.id === 'reporter' ? { ...agent, id: 'research', name: 'research' } : agent)
    const atomic = await import('./atomicJson')
    vi.doMock('./atomicJson', () => ({ ...atomic, writeJsonFileAtomic: async (...args: Parameters<typeof atomic.writeJsonFileAtomic>) => {
      if (args[0] === join(root, 'config/subagents.json')) throw new Error('Commit failed')
      await atomic.writeJsonFileAtomic(...args)
    } }))
    vi.resetModules(); packages = await import('./subagentPackages')
    await expect(packages.writeSubagentPackages(next, values, { id: 'user', path: join(root, 'subagents') })).rejects.toThrow('Commit failed')
    expect(await packages.findSubagentPackage('reporter')).toMatchObject({ name: 'reporter', directory: original })
    expect(await readFile(join(original, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    expect(await packages.packageExists(join(root, 'subagents/research'))).toBe(false)
    vi.doUnmock('./atomicJson'); vi.resetModules(); packages = await import('./subagentPackages')
    await packages.writeSubagentPackages(next, values, { id: 'user', path: join(root, 'subagents') })
    expect(await packages.findSubagentPackage('research')).toMatchObject({ id: 'research', name: 'research', directory: join(root, 'subagents/research') })
  })

  it.each([
    { committed: false, id: 'research' }, { committed: true, id: 'research' },
    { committed: false, id: 'Reporter' }, { committed: true, id: 'Reporter' }
  ])('recovers an Agent ID rename to $id according to the durable commit, committed=$committed', async ({ committed, id }) => {
    const original = await addAgent('reporter')
    await addResources(original)
    const target = join(root, 'subagents', id), stage = join(root, 'subagents/.transaction'), config = join(root, 'config/subagents.json')
    const before = await readFile(config, 'utf8'), after = JSON.stringify({ ...JSON.parse(before), revision: 'renamed', order: ['general-purpose', id] })
    await mkdir(stage)
    await cp(original, join(stage, 'incoming'), { recursive: true })
    await packages.writeSubagentDefinition(join(stage, 'incoming'), { ...agentDefinition('reporter'), id })
    await rename(original, join(stage, 'previous'))
    await rename(join(stage, 'incoming'), target)
    await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, directory: id, previous_directory: 'reporter', hadPackage: true, remove: false, before, after }))
    if (committed) await writeFile(config, after)
    await packages.initializeSubagentPackages()
    const expected = committed ? target : original
    expect(await packages.findSubagentPackage(committed ? id : 'reporter')).toMatchObject({ id: committed ? id : 'reporter', name: 'reporter', directory: expected })
    expect(await readFile(join(expected, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    expect(await readdir(join(root, 'subagents'))).not.toContain(committed ? 'reporter' : id)
    expect(await packages.packageExists(stage)).toBe(false)
  })

  it('retains recovery files when the original Agent directory was recreated', async () => {
    const original = await addAgent('reporter'), target = join(root, 'subagents/research')
    const stage = join(root, 'subagents/.transaction'), config = join(root, 'config/subagents.json')
    const before = await readFile(config, 'utf8'), after = JSON.stringify({ ...JSON.parse(before), revision: 'renamed' })
    await mkdir(stage)
    await rename(original, join(stage, 'previous'))
    await packages.writeSubagentDefinition(target, agentDefinition('research'))
    await text(join(original, 'keep.txt'), 'Recreated directory')
    await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, directory: 'research', previous_directory: 'reporter', hadPackage: true, remove: false, before, after }))
    await expect(packages.initializeSubagentPackages()).rejects.toThrow(/directory already exists|Duplicate resource package location/)
    expect(await readFile(join(original, 'keep.txt'), 'utf8')).toBe('Recreated directory')
    expect(JSON.parse(await readFile(join(stage, 'previous/AGENT.json'), 'utf8')).id).toBe('reporter')
    expect(JSON.parse(await readFile(join(target, 'AGENT.json'), 'utf8')).id).toBe('research')
    expect(await readFile(config, 'utf8')).toBe(before)
  })

  it.each([
    { external: false, replacement: false }, { external: true, replacement: false },
    { external: false, replacement: true }, { external: true, replacement: true }
  ])('retains the complete published package when rolling back an ID rename, external=$external replacement=$replacement', async ({ external, replacement }) => {
    const fixture = await pendingAgentRename(external)
    if (replacement) await packages.writeSubagentDefinition(fixture.target, agentDefinition('replacement'))
    await text(join(fixture.target, 'tools/query/report.txt'), 'Updated after publication')
    await text(join(fixture.target, 'added.txt'), 'Only copy')
    await packages.initializeSubagentPackages()
    const retained = (await readdir(fixture.parent)).filter(name => name.startsWith('.recovery-'))
    expect(retained).toHaveLength(1)
    const retainedPath = join(fixture.parent, retained[0])
    expect((await packages.readSubagentPackage(retainedPath)).id).toBe(replacement ? 'replacement' : 'research')
    expect(await readFile(join(retainedPath, 'tools/query/report.txt'), 'utf8')).toBe('Updated after publication')
    expect(await readFile(join(retainedPath, 'added.txt'), 'utf8')).toBe('Only copy')
    expect(await readFile(join(fixture.original, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    expect(await packages.packageExists(fixture.target)).toBe(false)
    expect(await packages.packageExists(fixture.stage)).toBe(false)
    expect((await packages.readSubagentPackages(root)).map(agent => agent.id)).toEqual(['general-purpose', 'reporter'])
    const { runtimeLog } = await import('./runtimeLogger')
    expect(runtimeLog).toHaveBeenCalledWith('warn', 'recovery', expect.stringContaining('retained'), { path: fixture.target, retained: retainedPath })
  })

  it.each(['retain', 'restore'] as const)('keeps recovery retryable when the %s rename fails', async phase => {
    const fixture = await pendingAgentRename(true)
    await text(join(fixture.target, 'added.txt'), 'Keep this edit')
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    vi.doMock('node:fs/promises', () => ({ ...fs, rename: async (from: string, to: string) => {
      if (phase === 'retain' ? from === fixture.target : from === join(fixture.payload, 'previous')) throw new Error('Recovery move failed')
      await fs.rename(from, to)
    } }))
    vi.resetModules(); packages = await import('./subagentPackages')
    await expect(packages.initializeSubagentPackages()).rejects.toThrow('Recovery move failed')
    expect(await packages.packageExists(fixture.stage)).toBe(true)
    expect(await packages.packageExists(join(fixture.payload, 'previous'))).toBe(true)
    vi.doUnmock('node:fs/promises'); vi.resetModules(); packages = await import('./subagentPackages')
    await packages.initializeSubagentPackages()
    const retained = (await readdir(fixture.parent)).filter(name => name.startsWith('.recovery-'))
    expect(retained).toHaveLength(1)
    expect(await readFile(join(fixture.parent, retained[0], 'added.txt'), 'utf8')).toBe('Keep this edit')
    expect((await packages.findSubagentPackage('reporter')).directory).toBe(fixture.original)
    expect(await packages.packageExists(fixture.stage)).toBe(false)
    expect(await packages.packageExists(fixture.payload)).toBe(false)
  })

  it('excludes retained recovery packages from source capacity while preserving other entry limits', async () => {
    const fixture = await pendingAgentRename(true)
    await Promise.all(Array.from({ length: 2046 }, (_, index) => text(join(fixture.parent, `entry-${index}`), '')))
    await text(join(fixture.parent, '.recovery-not-a-uuid'), 'Count this unrelated entry')
    await packages.initializeSubagentPackages()
    const source = (await packages.listSubagentRoots()).find(item => item.path === fixture.parent)!
    expect(source).toMatchObject({ available: true, agentIds: ['reporter'] })
    const current = await packages.readSubagentPackages(root)
    await packages.writeSubagentDefinition(join(root, 'import-source'), agentDefinition('imported'))
    await expect(packages.writeSubagentPackages([...current, agentDefinition('new-agent')], current, source)).rejects.toThrow('2048')
    await expect(packages.importSubagentPackages([join(root, 'import-source')], source)).rejects.toThrow('2048')
    await rm(join(fixture.parent, 'entry-0'))
    await packages.writeSubagentPackages([...current, agentDefinition('new-agent')], current, source)
    const created = await packages.readSubagentPackages(root)
    expect(created.map(agent => agent.id)).toContain('new-agent')
    await packages.writeSubagentPackages(created.filter(agent => agent.id !== 'new-agent'), created)
    await packages.importSubagentPackages([join(root, 'import-source')], source)
    expect((await packages.listSubagentRoots()).find(item => item.id === source.id)).toMatchObject({ available: true, agentIds: expect.arrayContaining(['reporter', 'imported']) })
    expect((await readdir(fixture.parent)).filter(name => /^\.recovery-[0-9a-f]{8}-/.test(name))).toHaveLength(1)
  })

  it.each(['version', 'null', 'missing', 'example'] as const)('salvages a complete previous package without requiring a valid repair record (%s)', async kind => {
    const fixture = await pendingAgentRename(false)
    const file = join(fixture.stage, 'transaction.json')
    const record = JSON.parse(await readFile(file, 'utf8'))
    if (kind === 'version') await writeFile(file, JSON.stringify({ ...record, version: 99 }))
    else if (kind === 'null') await writeFile(file, 'null')
    else if (kind === 'missing') await rm(file)
    else {
      await packages.writeSubagentDefinition(join(fixture.payload, 'previous'), agentDefinition('web-researcher'))
      await writeFile(file, JSON.stringify({ ...record, version: 99 }))
    }
    await expect(packages.repairSubagentTransaction(root, async () => { throw new Error('Preservation failed') })).rejects.toThrow('Preservation failed')
    expect(await packages.packageExists(join(fixture.payload, 'previous/AGENT.json'))).toBe(true)
    const result = await packages.repairSubagentTransaction(root, preserveAgentRepair)
    expect(result.readyToRestart).toBe(true)
    expect((await packages.readSubagentPackages(root)).map(agent => agent.id)).toContain(kind === 'example' ? 'web-researcher' : 'reporter')
    expect(await readFile(join(fixture.original, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    expect(await packages.packageExists(fixture.stage)).toBe(false)
  })

  it('preserves first and completes normal rollback through the manual repair entry', async () => {
    const fixture = await pendingAgentRename(false)
    const result = await packages.repairSubagentTransaction(root, preserveAgentRepair)
    expect(result).toMatchObject({ readyToRestart: true, unresolved: [], repaired: ['subagents/.transaction'] })
    expect(await packages.findSubagentPackage('reporter')).toMatchObject({ directory: fixture.original })
    expect(await readFile(join(result.preservationPath!, 'subagents/.transaction/previous/AGENT.json'), 'utf8')).toContain('reporter')
    expect(await packages.packageExists(fixture.stage)).toBe(false)
  })

  it.each(['complete', 'invalid', 'duplicate', 'same-directory', 'case-only'] as const)('does not reactivate a committed old ID when the published package is kept (%s)', async kind => {
    const fixture = await pendingAgentRename(false), config = join(root, 'config/subagents.json')
    const file = join(fixture.stage, 'transaction.json'), record = JSON.parse(await readFile(file, 'utf8'))
    let target = fixture.target
    if (kind === 'same-directory' || kind === 'case-only') {
      const id = kind === 'same-directory' ? 'reporter' : 'Reporter'
      target = join(fixture.parent, id)
      await rename(fixture.target, target)
      await packages.writeSubagentDefinition(target, agentDefinition(id))
      record.directory = id
      if (kind === 'same-directory') delete record.previous_directory
    } else if (kind === 'invalid') await writeFile(join(target, 'AGENT.json'), '{damaged published package')
    else if (kind === 'duplicate') {
      await packages.writeSubagentDefinition(target, agentDefinition('occupied'))
      await packages.writeSubagentDefinition(join(fixture.parent, 'other'), agentDefinition('occupied'))
    }
    record.version = 99
    const next = JSON.parse(record.after), registration = next.packages.find((item: { relative_path: string }) => item.relative_path === 'reporter')
    registration.relative_path = record.directory
    next.order = [agentKey('general-purpose'), registration.key]
    record.after = JSON.stringify(next)
    await writeFile(file, JSON.stringify(record))
    await writeFile(config, record.after)
    await expect(packages.readSubagentPackages(root)).rejects.toThrow('Invalid Agent transaction')
    const result = await packages.repairSubagentTransaction(root, preserveAgentRepair)
    expect(result.readyToRestart).toBe(true)
    const ids = (await packages.readSubagentPackages(root)).map(agent => agent.id)
    const keepsPublished = kind !== 'invalid' && kind !== 'duplicate'
    expect(ids).toEqual(keepsPublished ? ['general-purpose', record.directory]
      : kind === 'duplicate' ? ['general-purpose', 'occupied', 'reporter'] : ['general-purpose', 'reporter'])
    expect(JSON.parse(await readFile(join(result.preservationPath!, 'subagents/.transaction/previous/AGENT.json'), 'utf8')).id).toBe('reporter')
    if (keepsPublished) {
      const retained = (await readdir(fixture.parent)).find(name => name.startsWith('.recovery-'))!
      expect(JSON.parse(await readFile(join(fixture.parent, retained, 'previous/AGENT.json'), 'utf8')).id).toBe('reporter')
      expect(await readFile(join(target, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    } else expect(await readFile(join(fixture.original, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    const repairedSettings = JSON.parse(await readFile(config, 'utf8'))
    expect(repairedSettings.order).toEqual(JSON.parse(record.after).order)
    expect(repairedSettings.disabled).toEqual(JSON.parse(record.after).disabled)
    expect(await packages.packageExists(fixture.stage)).toBe(false)
  })

  it.each(['manifest', 'duplicate', 'builtin'] as const)('retains a committed transaction with a damaged %s target until manual repair restores usable packages', async kind => {
    const fixture = await pendingAgentRename(false)
    const record = JSON.parse(await readFile(join(fixture.stage, 'transaction.json'), 'utf8'))
    await writeFile(join(root, 'config/subagents.json'), record.after)
    if (kind === 'manifest') await writeFile(join(fixture.target, 'AGENT.json'), '{damaged')
    else if (kind === 'duplicate') await packages.writeSubagentDefinition(join(fixture.parent, 'other'), agentDefinition('RESEARCH'))
    else await packages.writeSubagentDefinition(fixture.target, agentDefinition('general-purpose'))
    const before = await readFile(join(fixture.target, 'AGENT.json'), 'utf8')
    await expect(packages.readSubagentPackages(root)).rejects.toThrow(kind === 'manifest' ? 'invalid' : 'duplicated')
    expect(await packages.packageExists(fixture.stage)).toBe(true)
    expect(await readFile(join(fixture.payload, 'previous/tools/query/report.txt'), 'utf8')).toBe('keep')
    expect(await readFile(join(fixture.target, 'AGENT.json'), 'utf8')).toBe(before)
    const result = await packages.repairSubagentTransaction(root, preserveAgentRepair)
    expect(result.readyToRestart).toBe(true)
    expect(await packages.findSubagentPackage('reporter')).toMatchObject({ directory: fixture.original })
    const agents = await packages.readSubagentPackages(root)
    expect(agents.map(agent => agent.id)).toEqual(kind === 'duplicate' ? ['general-purpose', 'RESEARCH', 'reporter'] : ['general-purpose', 'reporter'])
    expect(await readFile(join(result.preservationPath!, 'subagents/research/AGENT.json'), 'utf8')).toBe(before)
    expect(await readFile(join(result.preservationPath!, 'subagents/.transaction/previous/tools/query/report.txt'), 'utf8')).toBe('keep')
    expect(await packages.packageExists(fixture.stage)).toBe(false)
  })

  it.each([
    { external: false, recreated: 'absent' }, { external: false, recreated: 'invalid' }, { external: false, recreated: 'valid' },
    { external: true, recreated: 'absent' }, { external: true, recreated: 'invalid' }, { external: true, recreated: 'valid' }
  ])('keeps a committed deletion while preserving retained and recreated packages, external=$external recreated=$recreated', async ({ external, recreated }) => {
    const fixture = await pendingAgentRename(external), file = join(fixture.stage, 'transaction.json'), config = join(root, 'config/subagents.json')
    const record = JSON.parse(await readFile(file, 'utf8'))
    await rm(fixture.target, { recursive: true })
    if (recreated === 'valid') await packages.writeSubagentDefinition(fixture.original, agentDefinition('replacement'))
    if (recreated === 'invalid') await text(join(fixture.original, 'AGENT.json'), '{recreated damaged package')
    const after = JSON.stringify({ ...JSON.parse(record.after), order: ['general-purpose'], disabled: [] })
    await writeFile(file, JSON.stringify({ ...record, version: 99, directory: 'reporter', previous_directory: undefined, remove: true, after }))
    await writeFile(config, after)
    await expect(packages.readSubagentPackages(root)).rejects.toThrow('Invalid Agent transaction')
    expect(await packages.packageExists(join(fixture.payload, 'previous/AGENT.json'))).toBe(true)
    const result = await packages.repairSubagentTransaction(root, preserveAgentRepair)
    expect(result.readyToRestart).toBe(true)
    expect((await packages.readSubagentPackages(root)).map(agent => agent.id)).toEqual(recreated === 'valid' ? ['general-purpose', 'replacement'] : ['general-purpose'])
    expect(await readFile(config, 'utf8')).toBe(after)
    expect(await packages.packageExists(fixture.stage)).toBe(false)
    if (external) {
      const retained = (await readdir(fixture.parent)).filter(name => name.startsWith('.recovery-'))
      const retainedPrevious = (await Promise.all(retained.map(async name => {
        const path = join(fixture.parent, name, 'previous/tools/query/report.txt')
        return await packages.packageExists(path) ? path : undefined
      }))).find(Boolean)!
      expect(await readFile(retainedPrevious, 'utf8')).toBe('keep')
    } else expect(await readFile(join(result.preservationPath!, 'subagents/.transaction/previous/tools/query/report.txt'), 'utf8')).toBe('keep')
    if (recreated === 'valid') expect(JSON.parse(await readFile(join(fixture.original, 'AGENT.json'), 'utf8')).id).toBe('replacement')
    else expect(await packages.packageExists(fixture.original)).toBe(false)
  })

  it.each(['manifest', 'link', 'duplicate'] as const)('preserves an invalid %s rollback package and its journal until manual repair', async kind => {
    const fixture = await pendingAgentRename(false), previous = join(fixture.payload, 'previous')
    const linked = join(root, 'linked-previous')
    if (kind === 'manifest') await writeFile(join(previous, 'AGENT.json'), '{damaged')
    else if (kind === 'link') {
      await rename(previous, linked)
      await symlink(linked, previous, process.platform === 'win32' ? 'junction' : 'dir')
    } else await packages.writeSubagentDefinition(join(fixture.parent, 'other'), agentDefinition('REPORTER'))
    await expect(packages.readSubagentPackages(root)).rejects.toThrow(kind === 'duplicate' ? 'duplicated' : 'invalid')
    expect(await packages.packageExists(fixture.stage)).toBe(true)
    expect(await packages.packageExists(previous)).toBe(true)
    expect(await packages.packageExists(fixture.original)).toBe(false)
    expect(await readFile(join(fixture.target, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    const result = await packages.repairSubagentTransaction(root, preserveAgentRepair)
    expect(result.readyToRestart).toBe(true)
    expect((await packages.readSubagentPackages(root)).map(agent => agent.id)).toEqual(kind === 'duplicate' ? ['general-purpose', 'REPORTER', 'research'] : ['general-purpose', 'research'])
    expect(await readFile(join(fixture.target, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    expect(await packages.packageExists(fixture.stage)).toBe(false)
    if (kind === 'link') expect(await readFile(join(linked, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    else expect(await readFile(join(result.preservationPath!, 'subagents/.transaction/previous/AGENT.json'), 'utf8')).toContain(kind === 'manifest' ? '{damaged' : 'reporter')
  })

  it.each(['prepared', 'removed'] as const)('retains a journal when a %s transaction leaves a damaged active directory', async phase => {
    const fixture = await pendingAgentRename(false)
    const file = join(fixture.stage, 'transaction.json'), record = JSON.parse(await readFile(file, 'utf8'))
    if (phase === 'prepared') {
      await rename(fixture.target, join(fixture.payload, 'incoming'))
      await rename(join(fixture.payload, 'previous'), fixture.original)
      await writeFile(join(fixture.original, 'AGENT.json'), '{damaged original')
    } else {
      await rm(fixture.target, { recursive: true })
      await text(join(fixture.original, 'AGENT.json'), '{recreated after deletion')
      await writeFile(file, JSON.stringify({ ...record, directory: 'reporter', previous_directory: undefined, remove: true }))
      await writeFile(join(root, 'config/subagents.json'), record.after)
    }
    await expect(packages.readSubagentPackages(root)).rejects.toThrow('invalid')
    expect(await packages.packageExists(fixture.stage)).toBe(true)
    const result = await packages.repairSubagentTransaction(root, preserveAgentRepair)
    expect(result.readyToRestart).toBe(true)
    expect((await packages.readSubagentPackages(root)).map(agent => agent.id)).toEqual(['general-purpose'])
    expect(await readFile(join(result.preservationPath!, 'subagents/reporter/AGENT.json'), 'utf8')).toContain(phase === 'prepared' ? 'damaged original' : 'recreated after deletion')
    expect(await packages.packageExists(fixture.stage)).toBe(false)
  })

  it.each(['journal', 'previous', 'external-payload'] as const)('does not follow a linked %s during manual repair', async kind => {
    const fixture = await pendingAgentRename(kind === 'external-payload')
    const linked = kind === 'journal' ? fixture.stage : kind === 'previous' ? join(fixture.stage, 'previous') : fixture.payload
    const actual = join(root, 'retained-link-target')
    await rename(linked, actual)
    const manifest = join(actual, ...(kind === 'previous' ? [] : ['previous']), 'AGENT.json')
    const before = await readFile(manifest, 'utf8')
    await symlink(actual, linked, process.platform === 'win32' ? 'junction' : 'dir')
    const result = await packages.repairSubagentTransaction(root, preserveAgentRepair)
    expect(result.readyToRestart).toBe(true)
    expect(await readFile(manifest, 'utf8')).toBe(before)
    expect(await packages.findSubagentPackage('research')).toMatchObject({ id: 'research' })
    expect(await packages.packageExists(fixture.original)).toBe(false)
    expect(await packages.packageExists(fixture.stage)).toBe(false)
  })

  it.each([
    { external: false, enabled: false }, { external: true, enabled: false },
    { external: false, enabled: true }, { external: true, enabled: true }
  ])('salvages previous packages and respects confirmed host switches, external=$external enabled=$enabled', async ({ external, enabled }) => {
    const fixture = await pendingAgentRename(external), file = join(fixture.stage, 'transaction.json')
    const record = JSON.parse(await readFile(file, 'utf8'))
    record.before = JSON.stringify({ ...JSON.parse(record.before), disabled: [agentKey('reporter')] })
    await writeFile(file, JSON.stringify(record))
    const current = JSON.parse(fixture.before), key = agentKey('reporter')
    if (!enabled) current.packages = current.packages.filter((item: { key: string }) => item.key !== key)
    await writeFile(join(root, 'config/subagents.json'), JSON.stringify({ ...current, revision: 'newer', order: enabled ? [key, '000000000000'] : ['000000000000'], disabled: [] }))
    const result = await packages.repairSubagentTransaction(root, preserveAgentRepair)
    expect(result.readyToRestart).toBe(true)
    expect(await packages.findSubagentPackage('reporter')).toMatchObject({ enabled })
    expect(await packages.findSubagentPackage('research')).toMatchObject({ id: 'research' })
    expect(await packages.packageExists(fixture.stage)).toBe(false)
    if (external) {
      expect(await packages.packageExists(fixture.payload)).toBe(false)
      expect((await readdir(fixture.parent)).some(name => name.startsWith('.recovery-'))).toBe(true)
      expect((await packages.listSubagentRoots()).find(source => source.path === fixture.parent)?.available).toBe(true)
    }
  })

  it('keeps a case-only renamed package intact when newer settings require manual recovery', async () => {
    const fixture = await pendingAgentRename(false), target = join(fixture.parent, 'Reporter'), file = join(fixture.stage, 'transaction.json')
    await rename(fixture.target, target)
    await packages.writeSubagentDefinition(target, agentDefinition('Reporter'))
    const record = JSON.parse(await readFile(file, 'utf8'))
    await writeFile(file, JSON.stringify({ ...record, directory: 'Reporter' }))
    await writeFile(join(root, 'config/subagents.json'), JSON.stringify({ ...JSON.parse(fixture.before), revision: 'newer' }))
    const result = await packages.repairSubagentTransaction(root, preserveAgentRepair)
    expect(result.readyToRestart).toBe(true)
    expect((await packages.readSubagentPackages(root)).map(agent => agent.id)).toEqual(['general-purpose', 'Reporter'])
    expect(await readFile(join(target, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  })

  it.each([false, true])('preserves recreated original directories while repairing a rename, damaged=%s', async damaged => {
    const fixture = await pendingAgentRename(false)
    if (!damaged) await packages.writeSubagentDefinition(fixture.original, agentDefinition('replacement'))
    await text(join(fixture.original, 'new-file.txt'), 'Recreated directory')
    const result = await packages.repairSubagentTransaction(root, preserveAgentRepair)
    expect(result.readyToRestart).toBe(true)
    expect((await packages.readSubagentPackages(root)).map(agent => agent.id)).toContain(damaged ? 'reporter' : 'replacement')
    const retained = (await readdir(fixture.parent)).filter(name => name.startsWith('.recovery-'))
    const preservedFile = damaged ? (await Promise.all(retained.map(async name => {
      const path = join(fixture.parent, name, 'new-file.txt')
      return await packages.packageExists(path) ? path : undefined
    }))).find(Boolean)! : join(fixture.original, 'new-file.txt')
    expect(await readFile(preservedFile, 'utf8')).toBe('Recreated directory')
    expect(await packages.findSubagentPackage('research')).toMatchObject({ id: 'research' })
  })

  it.each([false, true])('isolates an unavailable external transaction without removing a repointed source, repointed=%s', async repointed => {
    const fixture = await pendingAgentRename(true), config = join(root, 'config/subagents.json')
    const settings = JSON.parse(await readFile(config, 'utf8')), source = settings.external_directories[0]
    await rename(fixture.parent, `${fixture.parent}-offline`)
    if (repointed) {
      const replacement = join(root, 'replacement')
      await mkdir(replacement)
      await writeFile(config, JSON.stringify({ ...settings, external_directories: [{ ...source, path: replacement }] }))
    }
    const result = await packages.repairSubagentTransaction(root, preserveAgentRepair)
    expect(result.readyToRestart).toBe(true)
    expect((await packages.readSubagentSettings()).external_directories).toHaveLength(repointed ? 1 : 0)
    expect(await packages.packageExists(join(`${fixture.parent}-offline`, '.anas-subagent-retained-test/previous/AGENT.json'))).toBe(true)
    expect(await packages.packageExists(fixture.stage)).toBe(false)
  })

  it.each(['restore', 'payload', 'journal'] as const)('keeps manual repair retryable when the %s move fails', async phase => {
    const fixture = await pendingAgentRename(true)
    await writeFile(join(root, 'config/subagents.json'), JSON.stringify({ ...JSON.parse(fixture.before), revision: 'newer' }))
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    vi.doMock('node:fs/promises', () => ({ ...fs, rename: async (from: string, to: string) => {
      const failure = phase === 'restore' ? join(fixture.payload, 'previous') : phase === 'payload' ? fixture.payload : fixture.stage
      if (from === failure) throw new Error('Repair move failed')
      await fs.rename(from, to)
    } }))
    vi.resetModules(); packages = await import('./subagentPackages')
    await expect(packages.repairSubagentTransaction(root, preserveAgentRepair)).rejects.toThrow('Repair move failed')
    expect(await packages.packageExists(fixture.stage)).toBe(true)
    vi.doUnmock('node:fs/promises'); vi.resetModules(); packages = await import('./subagentPackages')
    expect((await packages.repairSubagentTransaction(root, preserveAgentRepair)).readyToRestart).toBe(true)
    expect(await packages.findSubagentPackage('reporter')).toMatchObject({ id: 'reporter' })
    expect(await packages.findSubagentPackage('research')).toMatchObject({ id: 'research' })
  })

  it('retains a recreated package when an Agent deletion fails to commit', async () => {
    const original = await addAgent('reporter'), values = await packages.readSubagentPackages(root)
    const atomic = await import('./atomicJson')
    vi.doMock('./atomicJson', () => ({ ...atomic, writeJsonFileAtomic: async (...args: Parameters<typeof atomic.writeJsonFileAtomic>) => {
      if (args[0] === join(root, 'config/subagents.json')) {
        await text(join(original, 'new-file.txt'), 'Recreated after deletion')
        throw new Error('Commit failed')
      }
      await atomic.writeJsonFileAtomic(...args)
    } }))
    vi.resetModules(); packages = await import('./subagentPackages')
    await expect(packages.writeSubagentPackages(values.filter(agent => agent.id !== 'reporter'), values)).rejects.toThrow('Commit failed')
    const retained = (await readdir(join(root, 'subagents'))).find(name => name.startsWith('.recovery-'))!
    expect(await readFile(join(root, 'subagents', retained, 'new-file.txt'), 'utf8')).toBe('Recreated after deletion')
    expect((await packages.findSubagentPackage('reporter')).directory).toBe(original)
  })

  it('does not overwrite a destination created between preparation and publication', async () => {
    const original = await addAgent('reporter'), values = await packages.readSubagentPackages(root)
    const target = join(root, 'subagents/research'), stage = join(root, 'subagents/.transaction')
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    vi.doMock('node:fs/promises', () => ({ ...fs, rename: async (from: string, to: string) => {
      await fs.rename(from, to)
      if (to === join(original, 'PROMPT.md')) await text(join(target, 'unrelated.txt'), 'Keep target')
    } }))
    vi.resetModules(); packages = await import('./subagentPackages')
    await expect(packages.writeSubagentPackages(values.map(agent => agent.id === 'reporter' ? { ...agent, id: 'research' } : agent), values))
      .rejects.toThrow('Conflicting Agent recovery directories')
    expect(await readFile(join(target, 'unrelated.txt'), 'utf8')).toBe('Keep target')
    expect(await packages.packageExists(join(stage, 'previous/AGENT.json'))).toBe(true)
    expect(await packages.packageExists(join(stage, 'incoming/AGENT.json'))).toBe(true)
  })

  it('cleans unpublished staging after publication fails without creating a retained package', async () => {
    const original = await addAgent('reporter'), values = await packages.readSubagentPackages(root)
    const target = join(root, 'subagents/research')
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    vi.doMock('node:fs/promises', () => ({ ...fs, rename: async (from: string, to: string) => {
      if (to === target) throw new Error('Publication failed')
      await fs.rename(from, to)
    } }))
    vi.resetModules(); packages = await import('./subagentPackages')
    await expect(packages.writeSubagentPackages(values.map(agent => agent.id === 'reporter' ? { ...agent, id: 'research' } : agent), values))
      .rejects.toThrow('Publication failed')
    expect(await readdir(join(root, 'subagents'))).toEqual(['reporter'])
    expect((await packages.findSubagentPackage('reporter')).directory).toBe(original)
  })

  it('loads system definitions and keeps user identities, resources, switches and order when editing', async () => {
    expect((await packages.readSubagentPackages(root)).map(a => a.id)).toEqual(['general-purpose'])
    expect((await packages.readSubagentPackages(root)).every(a => a.directory === join(bundled, 'subagents', a.id!))).toBe(true)
    const directory = await addAgent('reporter')
    await addResources(directory)
    const values = await packages.readSubagentPackages(root)
    const agent = values.find(a => a.id === 'reporter')!
    agent.name = 'renamed'
    agent.system_prompt = 'Updated instructions.'
    agent.capabilities = serializeCapabilities({ ...defaultCapabilities, customTools: { ...defaultCapabilities.customTools } })
    agent.enabled = false
    await packages.writeSubagentPackages([agent, ...values.filter(a => a.id !== agent.id)], undefined, { id: 'user', path: join(root, 'subagents') })
    await packages.initializeSubagentPackages()
    const renamed = directory
    expect(await packages.packageExists(directory)).toBe(true)
    expect((await packages.readSubagentPackages(root))[0]).toMatchObject({ id: 'reporter', name: 'renamed', enabled: false, directory: renamed,
      capabilities: { custom_tools: { mode: 'all' } }, system_prompt: 'Updated instructions.' })
    expect(await readFile(join(renamed, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    const saved = JSON.parse(await readFile(join(renamed, 'AGENT.json'), 'utf8'))
    expect(saved).not.toHaveProperty('enabled')
    expect(saved.capabilities.custom_tools.package).toBeUndefined()
    const hostSettings = JSON.parse(await readFile(join(root, 'config/subagents.json'), 'utf8'))
    expect(Object.keys(hostSettings).sort()).toEqual(['disabled', 'external_directories', 'order', 'packages', 'revision', 'version'])
    expect(await readdir(join(root, 'subagents'))).not.toContain('.transaction')
  })

  it('allows only the enabled switch for built-in Agents and rejects definition edits without writing', async () => {
    const original = await packages.findSubagentPackage('general-purpose')
    const config = await readFile(join(root, 'config/subagents.json'), 'utf8')
    const changes: Partial<RawSubagentConfig>[] = [
      { name: 'renamed' }, { description: 'Changed' }, { system_prompt: 'Changed' },
      { icon_choice: { type: 'emoji', emoji: '🍍' } },
      { model_config_id: 'chosen-model' }, { model_parameter_preset_id: null }, { preset: undefined },
      { capabilities: serializeCapabilities({ ...defaultCapabilities, memory: false }) }
    ]
    for (const change of changes) {
      await expect(packages.writeSubagentPackages([{ ...original, ...change }], undefined, { id: 'user', path: join(root, 'subagents') })).rejects.toThrow('read-only')
      expect(await readFile(join(root, 'config/subagents.json'), 'utf8')).toBe(config)
      expect(await packages.findSubagentPackage(original.id!)).toEqual(original)
    }
    await packages.writeSubagentPackages([{ ...original, enabled: false }], undefined, { id: 'user', path: join(root, 'subagents') })
    expect(await packages.findSubagentPackage(original.id!)).toEqual({ ...original, enabled: false })
    expect(await packages.readSubagentSettings()).toMatchObject({ version: 1, order: [original.key], disabled: [original.key], external_directories: [],
      packages: [expect.objectContaining({ key: original.key, sourceId: 'system', relativePath: 'general-purpose' })] })
    await expect(packages.writeSubagentPackages([], undefined, { id: 'user', path: join(root, 'subagents') })).rejects.toThrow('cannot be deleted')
    await expect(packages.importSubagentPackages([original.directory!], { id: 'user', path: join(root, 'subagents') })).rejects.toThrow('built-in')
    await packages.writeSubagentPackages([original], undefined, { id: 'user', path: join(root, 'subagents') })
    expect((await packages.readSubagentSettings()).disabled).toEqual([])
  })

  it('keeps all built-in files read-only, including prompts and package resources', async () => {
    const agent = await packages.findSubagentPackage('general-purpose')
    await addResources(agent.directory!)
    for (const path of ['AGENT.json', 'PROMPT.md', 'skills/local-guide/SKILL.md', 'tools/query/TOOL.json']) {
      const preview = await files.readSubagentFile(agent.id!, path)
      expect(preview.editable).toBe(false)
      await expect(files.saveSubagentFile(agent.id!, path, { content: 'Replace', revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('read-only')
      expect(await readFile(preview.resolvedPath, 'utf8')).toBe(preview.content)
    }
  })

  it('uses current bundled packages while preserving old system copies, user packages and settings', async () => {
    const directory = await addAgent('reporter')
    const values = await packages.readSubagentPackages(root)
    values.find(a => a.id === 'general-purpose')!.enabled = false
    await packages.writeSubagentPackages(values, undefined, { id: 'user', path: join(root, 'subagents') })
    const config = await readFile(join(root, 'config/subagents.json'), 'utf8')
    await text(join(root, 'subagents/_system/general-purpose/PROMPT.md'), 'Outdated bundled prompt')
    await text(join(root, 'subagents/_system/project-analyst/PROMPT.md'), 'Retired bundled prompt')
    vi.resetModules()
    packages = await import('./subagentPackages')
    await packages.initializeSubagentPackages()
    expect(await readFile(join(root, 'subagents/_system/general-purpose/PROMPT.md'), 'utf8')).toBe('Outdated bundled prompt')
    expect(await readdir(join(root, 'subagents/_system'))).toEqual(['general-purpose', 'project-analyst'])
    expect(await readFile(join(root, 'config/subagents.json'), 'utf8')).toBe(config)
    expect(await packages.findSubagentPackage('general-purpose')).toMatchObject({ enabled: false, directory: join(bundled, 'subagents/general-purpose') })
    expect(await packages.findSubagentPackage('reporter')).toMatchObject({ directory, system_prompt: 'Complete work.' })
  })

  it.each(['web-researcher', 'project-analyst'])('imports %s as an editable and removable user package', async id => {
    await expect(packages.findSubagentPackage(id)).rejects.toThrow('unavailable')
    await packages.importSubagentPackages([resolve('data/examples/subagents', id)], { id: 'user', path: join(root, 'subagents') })
    const agent = await packages.findSubagentPackage(id)
    expect(agent.preset).toBeUndefined()
    expect(agent.directory).toBe(join(root, 'subagents', id))
    const preview = await files.readSubagentFile(id, 'PROMPT.md')
    expect(preview.editable).toBe(true)
    await files.saveSubagentFile(id, 'PROMPT.md', { content: 'My example prompt', revision: preview.revision!, resolvedPath: preview.resolvedPath })
    expect((await packages.findSubagentPackage(id)).system_prompt).toBe('My example prompt')
    await packages.writeSubagentPackages((await packages.readSubagentPackages(root)).filter(item => item.id !== id), undefined, { id: 'user', path: join(root, 'subagents') })
    await expect(packages.findSubagentPackage(id)).rejects.toThrow('unavailable')
    expect(await packages.packageExists(agent.directory!)).toBe(false)
  })

  it('keeps local resources out of global catalogs and resolves only the owning Agent resources', async () => {
    const directory = await addAgent('reporter')
    await addResources(directory)
    await addAgent('other')
    const ownSkills = await skills.listSubagentSkills([agentKey('reporter')])
    const ownTools = await tools.listSubagentTools([agentKey('reporter')])
    expect((await skills.listSkillSnapshot()).skills.some(s => s.source === 'subagent')).toBe(false)
    expect((await tools.listToolSnapshot()).tools).toEqual([])
    expect((await skills.listSubagentSkills([agentKey('other')])).skills).toEqual([])
    expect(await tools.listSubagentTools([agentKey('other')])).toEqual([])
    const capability = resolvePluginCapabilities({ ...structuredClone(defaultCapabilities), skills: { mode: 'custom', project: false,
      entries: [{ id: ownSkills.skills[0].id, model: true, shortcut: false }] } }, [])
    expect(capability.skills.entries).toHaveLength(1) // Agent namespaces are not plugin namespaces.
    const selection = resolveSkillSelection({ mode: 'custom', project: false, entries: [] }, ownSkills.skills, true, true)
    expect(selection.entries).toEqual([{ id: agentResource('reporter', 'skill'), model: true, shortcut: false }])
    expect(await skills.buildSkillsPrompt({ agent: { kind: 'subagent', id: agentKey('reporter') }, selection: selection, skillDirectories: [] })).toContain(join(directory, 'skills/local-guide/SKILL.md'))
    expect(resolveToolSelection({ mode: 'custom', project: false, entries: [] }, ownTools, true).entries).toEqual([agentResource('reporter', 'tool')])
    expect(resolveToolSelection({ mode: 'off', project: false, entries: [] }, ownTools, true).entries).toEqual([agentResource('reporter', 'tool')])
    expect(resolveSkillSelection({ ...selection, mode: 'off' }, ownSkills.skills, true, true).entries.every(s => s.model)).toBe(true)
    const agents = await packages.readSubagentPackages(root)
    agents.find(a => a.id === 'reporter')!.capabilities = serializeCapabilities({ ...defaultCapabilities,
      skills: { ...defaultCapabilities.skills }, customTools: { ...defaultCapabilities.customTools } })
    await packages.writeSubagentPackages(agents, undefined, { id: 'user', path: join(root, 'subagents') })
    expect(resolveToolSelection({ mode: 'all', project: true, entries: [] }, await tools.listSubagentTools([agentKey('reporter')]), true).entries).toEqual([agentResource('reporter', 'tool')])
    expect(resolveSkillSelection(selection, (await skills.listSubagentSkills([agentKey('reporter')])).skills, true, true).entries.every(s => s.model)).toBe(true)
    await expect(tools.withToolPackageDirectory(ownTools[0].definition!, async () => 'executed')).resolves.toBe('executed')
  })

  it('keeps main-session shortcuts independent of saved grants after deleting a subagent', async () => {
    const directory = await addAgent('reporter')
    await addResources(directory)
    const workspace = join(root, 'workspace')
    const userSkill = join(root, 'skills/local-guide/SKILL.md')
    const projectSkill = join(workspace, '.agents/skills/project-guide/SKILL.md')
    await text(userSkill, '---\nname: local-guide\ndescription: User guide.\n---\nUse the user guide.\n')
    await text(projectSkill, '---\nname: project-guide\ndescription: Project guide.\n---\nUse the project guide.\n')
    const userScript = join(root, 'skills/local-guide/query.py')
    await text(userScript, 'print(1)')
    const ownSkills = await skills.listSubagentSkills([agentKey('reporter')])
    const catalog = await skills.listSkillSnapshot({ skillDirectories: [directoryReference(join(workspace, '.agents/skills'))] })
    const local = catalog.skills.find(skill => skill.source === 'project')!
    const capabilities = structuredClone(defaultCapabilities)
    capabilities.skills = { mode: 'custom', project: false, entries: [
      { id: catalog.skills.find(item => item.source === 'user')!.id, shortcut: true, model: true },
      { id: local.id, shortcut: true, model: false },
      { id: ownSkills.skills[0].id, shortcut: false, model: true }
    ] }
    const { getProject, registerProjectResources } = await import('./projectStore')
    vi.mocked(getProject, { partial: true }).mockResolvedValue({ id: 'project', sourceFolders: [workspace], skillDirectories: [directoryReference(join(workspace, '.agents/skills'))], capabilities })
    vi.mocked(registerProjectResources).mockResolvedValue(catalog.roots.filter(item => item.kind === 'project').map(item => ({ ...item, id: item.id.split(':')[1] })))
    const savedSelection = structuredClone(capabilities.skills)
    const ownSelection = resolveSkillSelection(defaultCapabilities.skills, ownSkills.skills, true, true)
    expect(await skills.buildSkillsPrompt({ agent: { kind: 'subagent', id: agentKey('reporter') }, selection: ownSelection, skillDirectories: [] })).toContain(join(directory, 'skills/local-guide/SKILL.md'))

    for (const deleted of [false, true]) {
      if (deleted) await packages.writeSubagentPackages((await packages.readSubagentPackages(root)).filter(agent => agent.id !== 'reporter'), undefined, { id: 'user', path: join(root, 'subagents') })
      for (const alias of [undefined, '1']) {
        const invocation = await skills.buildUserSkillInvocation('project', 'local-guide', alias, 'check')
        expect(invocation.promptText).toContain(userSkill)
        expect(invocation.promptText).toContain('Use the user guide.')
        expect(invocation.promptText).not.toContain(directory)
      }
      expect((await skills.buildUserSkillInvocation('project', 'project-guide', '1', 'check')).promptText).toContain(projectSkill)
      const main = { agent: { kind: 'main' as const }, projectId: 'project', selection: capabilities.skills }
      const prompt = await skills.buildSkillsPrompt(main)
      expect(prompt).toContain(userSkill)
      expect(prompt).not.toContain(directory)
      expect(capabilities.skills).toEqual(savedSelection)
    }
    await expect(packages.findSubagentPackage('reporter')).rejects.toThrow('unavailable')
    capabilities.skills.mode = 'off'
    await expect(skills.buildUserSkillInvocation('project', 'local-guide', '1', '')).resolves.toMatchObject({ errorCode: 'user_unavailable' })
  })

  it('loads only the explicit owner for prompts, independently of saved grants', async () => {
    const owner = await addAgent('reporter')
    const other = await addAgent('other')
    await addResources(owner)
    await addResources(other)
    const ownScript = join(owner, 'skills/local-guide/query.py')
    const otherScript = join(other, 'skills/local-guide/query.py')
    await text(ownScript, 'print(1)')
    await text(otherScript, 'print(2)')
    const selection = { mode: 'custom' as const, project: false, entries: [
      { id: agentResource('reporter', 'skill'), shortcut: false, model: true },
      { id: agentResource('other', 'skill'), shortcut: false, model: true }
    ] }
    const main = { agent: { kind: 'main' as const }, selection, skillDirectories: [] }
    const child = { ...main, agent: { kind: 'subagent' as const, id: agentKey('reporter') } }
    expect(await skills.buildSkillsPrompt({ ...child, selection: defaultCapabilities.skills })).toContain(join(owner, 'skills/local-guide/SKILL.md'))
    expect(await skills.buildSkillsPrompt(main)).not.toContain(owner)
    for (const deleted of [false, true]) {
      if (deleted) await packages.writeSubagentPackages((await packages.readSubagentPackages(root)).filter(agent => agent.id !== 'other'), undefined, { id: 'user', path: join(root, 'subagents') })
      const prompt = await skills.buildSkillsPrompt(child)
      expect(prompt).toContain(join(owner, 'skills/local-guide/SKILL.md'))
      expect(prompt).not.toContain(other)
    }
    const denied = { ...child, selection: { ...selection, entries: selection.entries.map(entry => ({ ...entry, model: false })) } }
    expect(await skills.buildSkillsPrompt(denied)).toBe('')
    await packages.writeSubagentPackages((await packages.readSubagentPackages(root)).filter(agent => agent.id !== 'reporter'), undefined, { id: 'user', path: join(root, 'subagents') })
    await expect(skills.buildSkillsPrompt(child)).rejects.toThrow('Agent package registration is unavailable')
    await expect(skills.buildSkillsPrompt({ ...child, selection: defaultCapabilities.skills })).rejects.toThrow('Agent package registration is unavailable')
  })

  it.each([false, true])('keeps unused deleted packages out of frozen skill dependencies (ordinary skill %s)', async useGlobal => {
    const owner = await addAgent('reporter')
    await addResources(owner)
    const file = join(root, 'skills/global-guide/SKILL.md')
    const script = join(root, 'skills/global-guide/query.py')
    await text(file, '---\nname: global-guide\ndescription: Global instructions.\n---\nUse global instructions.\n')
    await text(script, 'print(1)')
    const selection = { mode: 'custom' as const, project: false, entries: [
      ...(useGlobal ? [{ id: (await skills.listSkillSnapshot()).skills.find(item => item.name === 'global-guide')!.id, shortcut: false, model: true }] : []),
      { id: agentResource('reporter', 'skill'), shortcut: false, model: false },
      { id: 'subagent:reporter-other:skill:local-guide', shortcut: false, model: true },
      { id: 'subagent:skill:guide', shortcut: true, model: true }
    ] }
    const scope = { agent: { kind: 'subagent' as const, id: agentKey('reporter') }, selection, skillDirectories: [] }
    const before = await skills.buildSkillsPrompt(scope)
    expect(before.includes(file)).toBe(useGlobal)
    await packages.writeSubagentPackages((await packages.readSubagentPackages(root)).filter(agent => agent.id !== 'reporter'), undefined, { id: 'user', path: join(root, 'subagents') })
    await expect(skills.buildSkillsPrompt(scope)).resolves.toBe(before)
    const disabled = { ...scope, selection: { ...selection, mode: 'off' as const,
      entries: [{ id: agentResource('reporter', 'skill'), shortcut: false, model: true }] } }
    expect(await skills.buildSkillsPrompt(disabled)).toBe('')
  })

  it('rejects a stale settings save after a file edit or a newly imported package', async () => {
    await addAgent('reporter')
    const before = await packages.readSubagentPackages(root)
    const changed = structuredClone(before)
    changed.find(a => a.id === 'reporter')!.description = 'New description'
    const prompt = await files.readSubagentFile('reporter', 'PROMPT.md')
    await files.saveSubagentFile('reporter', 'PROMPT.md', { content: 'External edit', revision: prompt.revision!, resolvedPath: prompt.resolvedPath })
    await expect(packages.writeSubagentPackages(changed, before, { id: 'user', path: join(root, 'subagents') })).rejects.toThrow('changed')
    expect((await packages.findSubagentPackage('reporter')).system_prompt).toBe('External edit')
    const current = await packages.readSubagentPackages(root)
    await addAgent('newcomer')
    await expect(packages.writeSubagentPackages(current, current, { id: 'user', path: join(root, 'subagents') })).rejects.toThrow('changed')
    expect((await packages.findSubagentPackage('newcomer')).id).toBe('newcomer')
  })

  it('blocks replacing or deleting a package while its tool directory is in use', async () => {
    const directory = await addAgent('reporter')
    await addResources(directory)
    const [tool] = await tools.listSubagentTools([agentKey('reporter')])
    await tools.withToolPackageDirectory(tool.definition!, async pinned => {
      expect(pinned).toBe(join(directory, 'tools/query'))
      const agents = await packages.readSubagentPackages(root)
      agents.find(a => a.id === 'reporter')!.description = 'Changed'
      await expect(packages.writeSubagentPackages(agents, undefined, { id: 'user', path: join(root, 'subagents') })).rejects.toThrow('running')
      await expect(packages.writeSubagentPackages(agents.filter(a => a.id !== 'reporter'), undefined, { id: 'user', path: join(root, 'subagents') })).rejects.toThrow('running')
      expect(await readFile(join(pinned, 'report.txt'), 'utf8')).toBe('keep')
    })
    await packages.writeSubagentPackages((await packages.readSubagentPackages(root)).filter(a => a.id !== 'reporter'), undefined, { id: 'user', path: join(root, 'subagents') })
    await expect(packages.findSubagentPackage('reporter')).rejects.toThrow('unavailable')
  })

  it('validates canonical files, rejects stale edits, and preserves directory identity', async () => {
    const directory = await addAgent('reporter')
    const prompt = await files.readSubagentFile('reporter', 'PROMPT.md')
    await files.saveSubagentFile('reporter', './PROMPT.md', { content: 'Changed prompt', revision: prompt.revision!, resolvedPath: prompt.resolvedPath })
    await expect(files.saveSubagentFile('reporter', 'PROMPT.md', { content: 'Stale prompt', revision: prompt.revision!, resolvedPath: prompt.resolvedPath })).rejects.toThrow('changed outside')
    const manifest = await files.readSubagentFile('reporter', 'AGENT.json')
    const changed = { ...JSON.parse(manifest.content!), id: 'wrong' }
    await expect(files.saveSubagentFile('reporter', './AGENT.json', { content: JSON.stringify(changed), revision: manifest.revision!, resolvedPath: manifest.resolvedPath })).rejects.toThrow(/ID/)
    await symlink('AGENT.json', join(directory, 'alias.json'))
    await expect(files.saveSubagentFile('reporter', 'alias.json', { content: JSON.stringify(changed), revision: manifest.revision!, resolvedPath: manifest.resolvedPath })).rejects.toThrow(/ID/)
    expect((await packages.findSubagentPackage('reporter')).system_prompt).toBe('Changed prompt')
  })

  it('applies the settings validation when an enabled Agent manifest is edited as a file', async () => {
    await addAgent('reporter')
    const manifest = await files.readSubagentFile('reporter', 'AGENT.json')
    const content = JSON.stringify({ ...JSON.parse(manifest.content!), description: '' })
    const update = { content, revision: manifest.revision!, resolvedPath: manifest.resolvedPath }
    await expect(files.saveSubagentFile('reporter', 'AGENT.json', update)).rejects.toThrow('description must not be empty')
    expect(await readFile(manifest.resolvedPath, 'utf8')).toBe(manifest.content)
    const agents = await packages.readSubagentPackages(root)
    await packages.writeSubagentPackages(agents.map(agent => agent.id === 'reporter' ? { ...agent, enabled: false } : agent), undefined, { id: 'user', path: join(root, 'subagents') })
    await files.saveSubagentFile('reporter', 'AGENT.json', update)
    expect(await packages.findSubagentPackage('reporter')).toMatchObject({ enabled: false, description: '' })
  })

  it.each([false, true])('recovers a directory replacement according to its durable settings commit (%s)', async committed => {
    const directory = await addAgent('reporter')
    await addResources(directory)
    const before = await readFile(join(root, 'config/subagents.json'), 'utf8')
    const after = JSON.stringify({ ...JSON.parse(before), revision: 'new' })
    const stage = join(root, 'subagents/.transaction')
    await mkdir(stage)
    await rename(directory, join(stage, 'previous'))
    await packages.writeSubagentDefinition(directory, { ...agentDefinition('reporter'), system_prompt: 'Replacement' })
    await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, directory: 'reporter', hadPackage: true, remove: false, before, after }))
    if (committed) await writeFile(join(root, 'config/subagents.json'), after)
    const agent = await packages.findSubagentPackage('reporter')
    expect(agent.system_prompt).toBe(committed ? 'Replacement' : 'Complete work.')
    if (!committed) expect(await readFile(join(directory, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    expect(await readdir(join(root, 'subagents'))).not.toContain('.transaction')
  })

  it('imports the whole folder, copies linked files and rejects collisions, and never imports its destination', async () => {
    const source = join(root, 'incoming')
    await packages.writeSubagentDefinition(source, { ...agentDefinition('imported'), capabilities: serializeCapabilities({ ...defaultCapabilities,
      skills: { ...defaultCapabilities.skills }, customTools: { ...defaultCapabilities.customTools } }) })
    await addResources(source)
    await packages.importSubagentPackages([source], { id: 'user', path: join(root, 'subagents') })
    const directory = (await packages.findSubagentPackage('imported')).directory!
    expect(await readFile(join(directory, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    expect(parseCapabilities((await packages.findSubagentPackage('imported')).capabilities)).toEqual(defaultCapabilities)
    expect((await tools.listSubagentTools([agentKey('imported')]))[0].enabled).toBe(true)
    expect((await skills.listSubagentSkills([agentKey('imported')])).skills[0].modelAvailable).toBe(true)
    await expect(packages.importSubagentPackages([source], { id: 'user', path: join(root, 'subagents') })).rejects.toThrow('already exists')
    const imported = await packages.findSubagentPackage('imported')
    await packages.writeSubagentDefinition(source, { ...imported, id: 'copied', name: 'copied' })
    await packages.importSubagentPackages([source], { id: 'user', path: join(root, 'subagents') })
    await packages.findSubagentPackage('copied')
    expect((await tools.listSubagentTools([agentKey('copied')]))[0]).toMatchObject({ id: agentResource('copied', 'tool'), enabled: true })
    expect((await skills.listSubagentSkills([agentKey('copied')])).skills[0]).toMatchObject({ id: agentResource('copied', 'skill'), modelAvailable: true })
    await packages.writeSubagentDefinition(source, agentDefinition('linked'))
    await symlink('PROMPT.md', join(source, 'alias'))
    await rename(join(source, 'PROMPT.md'), join(source, 'source-prompt.md'))
    await symlink('source-prompt.md', join(source, 'PROMPT.md'), 'file')
    await packages.importSubagentPackages([source], { id: 'user', path: join(root, 'subagents') })
    const copy = (await packages.findSubagentPackage('linked')).directory!
    expect((await lstat(join(copy, 'PROMPT.md'))).isFile()).toBe(true)
    expect((await lstat(join(copy, 'alias'))).isFile()).toBe(true)
    await rename(source, join(root, 'moved-source'))
    await writeFile(join(copy, 'alias'), 'Edited')
    expect(await readFile(join(copy, 'PROMPT.md'), 'utf8')).toBe(await readFile(join(root, 'moved-source/source-prompt.md'), 'utf8'))
    await expect(packages.importSubagentPackages([root], { id: 'user', path: join(root, 'subagents') })).rejects.toThrow('ancestor')
    expect((await readdir(join(root, 'subagents'))).some(name => name.startsWith('.import'))).toBe(false)
  })

  it('imports multiple complete packages in one selection', async () => {
    const sources = ['first', 'second'].map(name => join(root, 'incoming', name))
    for (const [index, source] of sources.entries()) {
      await packages.writeSubagentDefinition(source, agentDefinition(index === 0 ? 'first' : 'second'))
      await addResources(source)
    }
    await packages.importSubagentPackages(sources, { id: 'user', path: join(root, 'subagents') })
    for (const name of ['first', 'second']) {
      const agent = await packages.findSubagentPackage(name)
      expect(await readFile(join(agent.directory!, 'tools/query/report.txt'), 'utf8')).toBe('keep')
      expect(agent.system_prompt).toBe('Complete work.')
    }
    expect((await readdir(join(root, 'subagents'))).some(name => name.startsWith('.import'))).toBe(false)
  })

  it('does not import any selected package when a later one conflicts with an existing Agent', async () => {
    const existing = await addAgent('existing')
    const before = await readFile(join(existing, 'AGENT.json'), 'utf8')
    const fresh = join(root, 'incoming/fresh'), collision = join(root, 'incoming/collision')
    await packages.writeSubagentDefinition(fresh, agentDefinition('fresh'))
    await packages.writeSubagentDefinition(collision, agentDefinition('existing'))
    await expect(packages.importSubagentPackages([fresh, collision], { id: 'user', path: join(root, 'subagents') })).rejects.toThrow('already exists')
    expect((await packages.readSubagentPackages(root)).map(a => a.id)).toEqual(['general-purpose', 'existing'])
    expect(await readFile(join(existing, 'AGENT.json'), 'utf8')).toBe(before)
  })

  it('rejects imports beyond the directory limit without making the existing catalog unreadable', async () => {
    const destination = join(root, 'subagents')
    await Promise.all(Array.from({ length: 2047 }, (_, index) => writeFile(join(destination, `.retained-${index}`), 'keep')))
    const first = join(root, 'incoming/first'), second = join(root, 'incoming/second')
    await packages.writeSubagentDefinition(first, agentDefinition('first'))
    await packages.writeSubagentDefinition(second, agentDefinition('second'))
    const before = (await readdir(destination)).sort()
    await expect(packages.importSubagentPackages([first, second], { id: 'user', path: join(root, 'subagents') })).rejects.toThrow('limit of 2048')
    expect((await readdir(destination)).sort()).toEqual(before)
    expect((await packages.readSubagentPackages(root)).map(agent => agent.id)).toEqual(['general-purpose'])
    await packages.importSubagentPackages([first], { id: 'user', path: join(root, 'subagents') })
    expect((await packages.readSubagentPackages(root)).map(agent => agent.id)).toEqual(['general-purpose', 'first'])
  })

  it.each(['id'] as const)('rejects duplicate %s values within a multi-selection', async key => {
    const first = join(root, 'incoming/first'), second = join(root, 'incoming/second')
    await packages.writeSubagentDefinition(first, agentDefinition('first'))
    await packages.writeSubagentDefinition(second, { ...agentDefinition('second'), [key]: 'first' })
    await expect(packages.importSubagentPackages([first, second], { id: 'user', path: join(root, 'subagents') })).rejects.toThrow('already exists')
    expect((await packages.readSubagentPackages(root)).map(a => a.id)).toEqual(['general-purpose'])
  })

  it('keeps valid packages unpublished if a later package fails while copying', async () => {
    const first = join(root, 'incoming/first'), second = join(root, 'incoming/second')
    await packages.writeSubagentDefinition(first, agentDefinition('first'))
    await packages.writeSubagentDefinition(second, agentDefinition('second'))
    await symlink('missing.md', join(second, 'alias'), 'file')
    await expect(packages.importSubagentPackages([first, second], { id: 'user', path: join(root, 'subagents') })).rejects.toThrow(/ENOENT|missing/)
    expect(await readdir(join(root, 'subagents'))).toEqual([])
  })

  it('rolls back earlier packages when publishing a later package fails', async () => {
    const first = join(root, 'incoming/first'), second = join(root, 'incoming/second')
    await packages.writeSubagentDefinition(first, agentDefinition('first'))
    await packages.writeSubagentDefinition(second, agentDefinition('second'))
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    vi.doMock('node:fs/promises', () => ({ ...fs, rename: async (from: string, to: string) => {
      if (to === join(root, 'subagents/second')) throw new Error('Disk write failed')
      return fs.rename(from, to)
    } }))
    vi.resetModules()
    packages = await import('./subagentPackages')
    await expect(packages.importSubagentPackages([first, second], { id: 'user', path: join(root, 'subagents') })).rejects.toThrow('Disk write failed')
    expect(await readdir(join(root, 'subagents'))).toEqual([])
  })

  it('rejects the old array format without migrating, overwriting, or deleting it', async () => {
    const before = JSON.stringify({ version: 0, subagents: [agentDefinition('old')] })
    await writeFile(join(root, 'config/subagents.json'), before)
    await expect(packages.readSubagentPackages(root)).rejects.toThrow('Unsupported')
    await expect(packages.writeSubagentPackages([], undefined, { id: 'user', path: join(root, 'subagents') })).rejects.toThrow('Unsupported')
    expect(await readFile(join(root, 'config/subagents.json'), 'utf8')).toBe(before)
  })
})

describe('external Agent directories', () => {
  it('preserves existing bundled-example references as unavailable instead of exposing editable package files', async () => {
    const source = resolve('data/examples/subagents')
    const path = join(root, 'config/subagents.json')
    await packages.readSubagentPackages(root)
    const saved = JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')),
      external_directories: [{ id: '111111111111', name: 'Examples', path: source }] })
    await writeFile(path, saved)
    const external = (await packages.listSubagentRoots()).find(item => item.id === '111111111111')!
    expect(external).toMatchObject({ available: false, agentIds: [] })
    expect(external.errors[0].message).toContain('overlaps')
    expect((await packages.readSubagentPackages(root)).map(agent => agent.id)).toEqual(['general-purpose'])
    expect(await readFile(path, 'utf8')).toBe(saved)
  })

  it('requires importing bundled examples instead of exposing them as editable external packages', async () => {
    const source = resolve('data/examples/subagents')
    const settings = await readFile(join(root, 'config/subagents.json'), 'utf8')
    await expect(packages.addExternalSubagentDirectory(source)).rejects.toThrow('overlaps')
    const alias = join(root, 'example-alias')
    await symlink(source, alias, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(packages.addExternalSubagentDirectory(alias)).rejects.toThrow('overlaps')
    expect(await readFile(join(root, 'config/subagents.json'), 'utf8')).toBe(settings)
    await packages.importSubagentPackages([join(source, 'project-analyst')], { id: 'user', path: join(root, 'subagents') })
    const imported = await packages.findSubagentPackage('project-analyst')
    expect(imported.directory).toBe(join(root, 'subagents/project-analyst'))
    expect((await files.readSubagentFile(imported.id!, 'PROMPT.md')).editable).toBe(true)
  })

  async function external(name = 'external') {
    const source = join(root, name)
    await packages.writeSubagentDefinition(join(source, 'reporter'), agentDefinition('reporter'))
    await addResources(join(source, 'reporter'))
    await packages.addExternalSubagentDirectory(source)
    const entry = (await packages.listSubagentRoots()).find(item => item.path === source)!
    return { source, entry, directory: join(source, 'reporter') }
  }

  it('defaults absent external roots to empty without changing existing settings', async () => {
    await packages.readSubagentPackages(root)
    const value = { ...JSON.parse(await readFile(join(root, 'config/subagents.json'), 'utf8')), disabled: [agentKey('general-purpose')] }
    delete value.external_directories
    await writeFile(join(root, 'config/subagents.json'), JSON.stringify(value))
    expect((await packages.readSubagentSettings()).external_directories).toEqual([])
    expect((await packages.findSubagentPackage('general-purpose')).enabled).toBe(false)
    expect(JSON.parse(await readFile(join(root, 'config/subagents.json'), 'utf8'))).toEqual(value)
  })

  it('references packages in place, edits definitions and files, and discovers private resources', async () => {
    const { entry, directory, source } = await external()
    expect(entry).toMatchObject({ kind: 'external', available: true, agentIds: ['reporter'], errors: [] })
    const agent = await packages.findSubagentPackage('reporter')
    expect(agent.directory).toBe(directory)
    expect((await tools.listSubagentTools([agentKey('reporter')]))[0].directory).toBe(join(directory, 'tools/query'))
    expect((await skills.listSubagentSkills([agentKey('reporter')])).skills[0].dirPath).toBe(join(directory, 'skills/local-guide'))
    const before = await packages.readSubagentPackages(root)
    await packages.writeSubagentPackages(before.map(item => item.id === 'reporter' ? { ...item, system_prompt: 'Updated external prompt', enabled: false } : item), before, { id: 'user', path: join(root, 'subagents') })
    expect(await readFile(join(directory, 'PROMPT.md'), 'utf8')).toBe('Updated external prompt\n')
    expect(await readFile(join(directory, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    const preview = await files.readSubagentFile('reporter', 'PROMPT.md')
    expect(preview.editable).toBe(true)
    await files.saveSubagentFile('reporter', 'PROMPT.md', { content: 'Edited file', resolvedPath: preview.resolvedPath, revision: preview.revision! })
    expect((await packages.findSubagentPackage('reporter')).system_prompt).toBe('Edited file')
    expect(await packages.packageExists(join(root, 'subagents/reporter'))).toBe(false)
    expect(await readdir(source)).toEqual(['reporter'])
    expect(await packages.packageExists(join(root, 'subagents/.transaction'))).toBe(false)
  })

  it('renames and orders references, and removes a reference without touching the package', async () => {
    const { entry, directory } = await external()
    const other = join(root, 'second')
    await mkdir(other)
    await packages.addExternalSubagentDirectory(other)
    const second = (await packages.listSubagentRoots()).at(-1)!
    await packages.updateExternalSubagentDirectory(entry.id, { id: entry.id, name: 'Shared agents' })
    await packages.updateExternalSubagentDirectory(second.id, { direction: -1 })
    expect((await packages.listSubagentRoots()).slice(2).map(item => item.name)).toEqual(['second', 'Shared agents'])
    await packages.updateExternalSubagentDirectory(entry.id, { remove: true })
    await expect(packages.findSubagentPackage('reporter')).rejects.toThrow('unavailable')
    expect((await packages.readSubagentPackage(directory)).name).toBe('reporter')
    expect(await readFile(join(directory, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  })

  it('retains offline package switches through unrelated edits, and reports missing or invalid packages', async () => {
    const { source, entry } = await external()
    const before = await packages.readSubagentPackages(root)
    await packages.writeSubagentPackages(before.map(item => item.id === 'reporter' ? { ...item, enabled: false } : item), undefined, { id: 'user', path: join(root, 'subagents') })
    await rename(source, `${source}-offline`)
    expect((await packages.listSubagentRoots()).find(item => item.id === entry.id)).toMatchObject({ available: false, issue: 'not_found', agentIds: [] })
    const available = await packages.readSubagentPackages(root)
    available[0].enabled = false
    await packages.writeSubagentPackages(available, undefined, { id: 'user', path: join(root, 'subagents') })
    await rename(`${source}-offline`, source)
    expect((await packages.findSubagentPackage('reporter')).enabled).toBe(false)
    await text(join(source, 'broken/AGENT.json'), '{}')
    const restored = (await packages.listSubagentRoots()).find(item => item.id === entry.id)!
    expect(restored.agentIds).toEqual(['reporter'])
    expect(restored.errors[0].path).toBe(join(source, 'broken'))
    expect((await packages.readSubagentPackages(root)).map(item => item.id)).toContain('reporter')
  })

  it('rejects overlapping roots and single-package roots, and reports duplicate identities without hiding local packages', async () => {
    const { source, directory, entry } = await external()
    await expect(packages.addExternalSubagentDirectory(source)).rejects.toThrow('overlaps')
    await expect(packages.addExternalSubagentDirectory(root)).rejects.toThrow('overlaps')
    await expect(packages.addExternalSubagentDirectory(join(bundled, 'subagents'))).rejects.toThrow('overlaps')
    await expect(packages.addExternalSubagentDirectory(directory)).rejects.toThrow('parent directory')
    await packages.writeSubagentDefinition(join(source, 'duplicate'), { ...agentDefinition('general-purpose'), name: 'different-name' })
    expect((await packages.listSubagentRoots()).find(item => item.id === entry.id)?.errors[0].message).toContain('Duplicate')
    expect((await packages.findSubagentPackage('general-purpose')).preset).toBe('general-purpose')
  })

  it.each([false, true])('recovers external volume transaction with committed=%s', async committed => {
    const { directory, source, entry } = await external()
    const marker = join(root, 'subagents/.transaction')
    const payload = join(source, '.anas-subagent-recovery-test')
    await mkdir(marker); await mkdir(payload)
    const before = await readFile(join(root, 'config/subagents.json'), 'utf8')
    const after = JSON.stringify({ ...JSON.parse(before), revision: 'commit-external' })
    await rename(directory, join(payload, 'previous'))
    await packages.writeSubagentDefinition(directory, { ...agentDefinition('reporter'), system_prompt: 'Replacement' })
    await text(join(marker, 'transaction.json'), JSON.stringify({ version: 0, directory: 'reporter', hadPackage: true, remove: false, before, after,
      externalRootId: entry.id, stageId: 'recovery-test' }))
    if (committed) await writeFile(join(root, 'config/subagents.json'), after)
    expect((await packages.findSubagentPackage('reporter')).system_prompt).toBe(committed ? 'Replacement' : 'Complete work.')
    expect(await packages.packageExists(payload)).toBe(false)
    expect(await packages.packageExists(marker)).toBe(false)
  })

  it('does not replay external filesystem transactions while validating a backup', async () => {
    const { directory, source, entry } = await external()
    const backup = join(root, 'backup')
    const payload = join(source, '.anas-subagent-retained')
    await mkdir(payload)
    const before = await readFile(join(root, 'config/subagents.json'), 'utf8')
    const after = JSON.stringify({ ...JSON.parse(before), revision: 'backup-commit' })
    await rename(directory, join(payload, 'previous'))
    await text(join(backup, 'config/subagents.json'), before)
    await text(join(backup, 'subagents/.transaction/transaction.json'), JSON.stringify({ version: 0, directory: 'reporter', hadPackage: true, remove: false, before, after,
      externalRootId: entry.id, stageId: 'retained' }))
    await expect(packages.readSubagentPackages(backup)).rejects.toThrow('original data directory')
    expect(await packages.packageExists(join(payload, 'previous'))).toBe(true)
    expect(await packages.packageExists(directory)).toBe(false)
  })

  it('deletes an external package only when the Agent itself is deleted', async () => {
    const { directory, entry } = await external()
    const before = await packages.readSubagentPackages(root)
    await packages.writeSubagentPackages(before.filter(agent => agent.id !== 'reporter'), before, { id: 'user', path: join(root, 'subagents') })
    expect(await packages.packageExists(directory)).toBe(false)
    expect((await packages.listSubagentRoots()).find(item => item.id === entry.id)?.agentIds).toEqual([])
  })
})
