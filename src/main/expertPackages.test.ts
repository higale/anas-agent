import { readFileSync } from 'node:fs'
import { directoryReference } from '../test/resourceFixtures'
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaultCapabilities, resolveSkillSelection, serializeRunConfiguration, parseRunConfiguration, serializeCapabilities } from '@shared/agentCapabilities'
import { emptyExpertCapabilities, type Expert } from '@shared/expert'
import { customToolDefaults, serializeToolManifest } from '@shared/customTools'
import { resolveToolSelection } from '@shared/toolPackages'
import { dataCleanupDisposition } from './unknownDataCleanup'
import { expertSaveConflict } from '@shared/expertPackages'

vi.mock('electron', () => ({ shell: { trashItem: vi.fn() } }))
vi.mock('./projectStore', () => ({ getProject: vi.fn() }))
let root: string
let packages: typeof import('./expertPackages')
let files: typeof import('./expertPackageFiles')
let tools: typeof import('./toolsStore')
let skills: typeof import('./skillsStore')
const userSource = () => ({ id: 'user', path: join(root, 'experts') })
async function writeExpertFixture(directory: string, expert: Expert): Promise<void> {
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'EXPERT.json'), JSON.stringify({ version: 0, id: expert.id, name: expert.name, description: expert.description,
    ...(expert.key === undefined ? { capabilities: serializeCapabilities(expert.capabilities) } : {}) }, null, 2) + '\n')
}
function expertKey(id: string): string {
  const settings = JSON.parse(readFileSync(join(root, 'config/experts.json'), 'utf8'))
  const entry = settings.packages?.find((item: { relative_path: string }) => item.relative_path === id)
  if (!entry) throw new Error(`Test Expert registration missing: ${id}`)
  return entry.key
}
function withRecoveredLocation(content: string, directory: string, renamed: string) {
  const value = JSON.parse(content)
  const registration = value.packages.find((item: { relative_path: string }) => item.relative_path === directory)
  registration.relative_path = renamed
  return value
}
const definition = (id: string): Expert => ({ id, name: id, description: 'Private resources', enabled: true, capabilities: structuredClone(defaultCapabilities) })
const largeSvgIcon = () => ({ type: 'image' as const,
  data: `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><desc>${'x'.repeat(800_000)}</desc></svg>`).toString('base64')}` })

it.each([false, true])('recovers a failed Expert edit with a large SVG and allows retry, external=%s', async external => {
  let source = userSource()
  if (external) {
    const library = join(root, 'library')
    await mkdir(library)
    await packages.addExternalExpertDirectory(library)
    source = (await packages.listExpertRoots()).find(item => item.path === library)!
  }
  const original = await packages.saveExpertPackage({ ...definition('large-icon'), iconChoice: largeSvgIcon() }, null, source)
  const manifest = join(original.directory!, 'EXPERT.json'), config = join(root, 'config/experts.json')
  const before = await readFile(manifest, 'utf8'), settingsBefore = await readFile(config, 'utf8')
  expect(Buffer.byteLength(before)).toBeGreaterThan(1024 * 1024)
  let fail = true
  await interceptWrites(async (path, commit) => {
    if (fail && path === config) { fail = false; throw new Error('Commit failed') }
    await commit()
  })
  await expect(packages.saveExpertPackage({ ...original, name: 'Changed' }, original)).rejects.toThrow('Commit failed')
  vi.doUnmock('./atomicJson'); vi.resetModules(); packages = await import('./expertPackages')
  await packages.initializeExpertPackages()
  expect(await readFile(manifest, 'utf8')).toBe(before)
  expect(await readFile(config, 'utf8')).toBe(settingsBefore)
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
  const saved = await packages.saveExpertPackage({ ...original, name: 'Changed' }, original)
  expect(saved).toMatchObject({ name: 'Changed', iconChoice: original.iconChoice })
})

it('imports a large SVG through a linked Expert manifest with another filename', async () => {
  const source = join(root, 'source'), target = join(root, 'definition.json'), iconChoice = largeSvgIcon()
  await mkdir(source)
  await writeFile(target, JSON.stringify({ version: 0, id: 'linked', name: 'Linked', description: 'Linked icon', icon_choice: iconChoice }))
  await symlink(target, join(source, 'EXPERT.json'))
  await packages.importExpertPackages([source], userSource())
  await rm(source, { recursive: true }); await rm(target)
  expect(await packages.findExpertPackage('linked')).toMatchObject({ iconChoice })
})

it('saves shared icons in the package, detects concurrent edits and retains a large SVG through file editing and rename', async () => {
  const original = await packages.saveExpertPackage({ ...definition('icon-expert'), iconChoice: { type: 'icon', name: 'heart' } }, null, userSource())
  expect(original.iconChoice).toStrictEqual({ type: 'icon', name: 'heart' })
  const changed = await packages.saveExpertPackage({ ...original, iconChoice: { type: 'emoji', emoji: '🍍' } }, original)
  await expect(packages.saveExpertPackage({ ...original, description: 'Stale edit' }, original)).rejects.toThrow(expertSaveConflict)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><desc>${'x'.repeat(800_000)}</desc></svg>`
  const choice = { type: 'image' as const, data: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
    svgTransform: { crop: { x: -50, y: 0, width: 200, height: 100 }, rotation: 90 } }
  const saved = await packages.saveExpertPackage({ ...changed, iconChoice: choice }, changed)
  const file = await files.readExpertFile(saved.id, 'EXPERT.json')
  expect(file.size).toBeGreaterThan(1024 * 1024)
  expect(JSON.parse(file.content!).icon_choice).toEqual({ type: 'image', data: choice.data, svg_transform: choice.svgTransform })
  await files.saveExpertFile(saved.id, 'EXPERT.json', { content: file.content!.replace('Private resources', 'Edited description'), revision: file.revision!, resolvedPath: file.resolvedPath })
  const current = await packages.findExpertPackage(saved.id)
  const renamed = await packages.saveExpertPackage({ ...current, id: 'renamed-icon' }, current)
  expect(renamed).toMatchObject({ key: original.key, iconChoice: choice, description: 'Edited description' })
  const reset = await packages.saveExpertPackage({ ...renamed, iconChoice: undefined }, renamed)
  expect(JSON.parse(await readFile(join(reset.directory!, 'EXPERT.json'), 'utf8'))).not.toHaveProperty('icon_choice')
})

it('keeps host and child registration keys when the public Expert ID changes', async () => {
  let expert = await packages.saveExpertPackage(definition('registered'), null, userSource())
  await addResources(expert.directory!)
  expert = await packages.findExpertPackage(expert.id)
  const key = expert.key, source = expert.packageToolSource!
  const child = source.entries![0]
  expert = await packages.saveExpertPackage({ ...expert, enabled: false, capabilities: { ...expert.capabilities,
    customTools: { ...expert.capabilities.customTools, sourceModes: { [`expert:${key}:tool:${source.id}`]: 'off' } } } }, expert)
  const renamed = await packages.saveExpertPackage({ ...expert, id: 'new-call-id' }, expert)
  expect(renamed.key).toBe(key)
  expect(renamed.enabled).toBe(false)
  expect(renamed.packageToolSource?.id).toBe(source.id)
  expect(renamed.packageToolSource?.entries).toEqual(source.entries)
  expect(renamed.capabilities.customTools.sourceModes).toEqual({ [`expert:${key}:tool:${source.id}`]: 'off' })
  expect(renamed.capabilities.customTools).not.toHaveProperty('package')
  const content = await readFile(join(renamed.directory!, 'EXPERT.json'), 'utf8')
  expect(JSON.parse(content)).toMatchObject({ id: 'new-call-id' })
  expect(content).not.toContain(key)
  expect(content).not.toContain(child.key)
  const host = JSON.parse(await readFile(join(root, 'config/experts.json'), 'utf8'))
  expect(host.disabled).toContain(key)
  expect(host.packages.find((item: { key: string }) => item.key === key).relative_path).toBe('new-call-id')
})

it('registers copied Expert files independently and does not confuse discovery with an editor conflict', async () => {
  const opening = await packages.saveExpertPackage(definition('original'), null, userSource())
  await addResources(opening.directory!)
  await packages.findExpertPackage(opening.id)
  const saved = await packages.saveExpertPackage({ ...opening, description: 'Saved after discovery' }, opening)
  expect(saved.key).toBe(opening.key)
  const copy = join(root, 'experts/copied')
  await cp(saved.directory!, copy, { recursive: true })
  const path = join(copy, 'EXPERT.json'), raw = JSON.parse(await readFile(path, 'utf8'))
  raw.id = 'copied'; await writeFile(path, JSON.stringify(raw))
  const copied = await packages.findExpertPackage('copied')
  expect(copied.key).not.toBe(saved.key)
  expect(copied.packageToolSource?.entries).toHaveLength(saved.packageToolSource!.entries!.length)
  expect(JSON.parse(await readFile(path, 'utf8'))).not.toHaveProperty('key')
})

it('creates an empty prompt, edits it through the file editor and preserves it across settings saves, renames and imports', async () => {
  let expert = await packages.saveExpertPackage(definition('prompted'), null, userSource())
  const preview = await files.readExpertFile(expert.id, 'PROMPT.md')
  expect(preview.content).toBe('')
  expect(preview.editable).toBe(true)
  const content = '# Instructions\n\nKeep the original formatting.\n'
  await files.saveExpertFile(expert.id, 'PROMPT.md', { content, revision: preview.revision!, resolvedPath: preview.resolvedPath })
  await expect(files.saveExpertFile(expert.id, 'PROMPT.md', { content: 'stale', revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('changed outside')
  expert = await packages.saveExpertPackage({ ...expert, id: 'renamed', description: 'Updated purpose' }, expert)
  expect(await files.readExpertPrompt(expert.directory!)).toBe(content)
  expect(await readFile(join(expert.directory!, 'EXPERT.json'), 'utf8')).not.toContain(content)
  const source = join(root, 'import-prompt')
  await writeExpertFixture(source, definition('imported'))
  await writeFile(join(source, 'PROMPT.md'), content)
  await packages.importExpertPackages([source], userSource())
  await writeFile(join(source, 'PROMPT.md'), 'Changed source')
  expect(await files.readExpertPrompt((await packages.findExpertPackage('imported')).directory!)).toBe(content)
})

it('treats an absent prompt as empty without creating it on reads or settings saves', async () => {
  const directory = join(root, 'experts/no-prompt')
  await writeExpertFixture(directory, definition('no-prompt'))
  expect(await files.readExpertPrompt(directory)).toBe('')
  const expert = await packages.findExpertPackage('no-prompt')
  await packages.saveExpertPackage({ ...expert, description: 'Updated' }, expert)
  expect(await packages.packageExists(join(directory, 'PROMPT.md'))).toBe(false)
})

it.each(['blank', 'invalid-utf8', 'binary', 'oversized', 'directory'] as const)('reads an optional expert prompt without silently ignoring invalid content: %s', async kind => {
  const directory = join(root, 'prompt-content'), path = join(directory, 'PROMPT.md')
  await mkdir(directory)
  if (kind === 'directory') await mkdir(path)
  else await writeFile(path, kind === 'blank' ? ' \n\t' : kind === 'invalid-utf8' ? Buffer.from([0xff, 0xfe]) : kind === 'binary' ? 'a\0b' : 'x'.repeat(1024 * 1024 + 1))
  if (kind === 'blank') expect(await files.readExpertPrompt(directory)).toBe(' \n\t')
  else await expect(files.readExpertPrompt(directory)).rejects.toThrow()
})

it.each(['create', 'import'] as const)('does not %s an Expert in a replacement path that reused the selected source ID', async action => {
  const first = join(root, 'first-library'), next = join(root, 'next-library')
  await mkdir(first); await mkdir(next)
  await packages.addExternalExpertDirectory(first)
  const source = (await packages.listExpertRoots()).find(item => item.path === first)!
  const id = await packages.nextExpertPackageName(source.id)
  const incoming = join(root, 'incoming')
  await writeExpertFixture(incoming, definition(id))
  const path = join(root, 'config/experts.json')
  const settings = JSON.parse(await readFile(path, 'utf8'))
  settings.external_directories[0].path = next
  const changed = JSON.stringify(settings)
  await writeFile(path, changed)
  await expect(action === 'create' ? packages.saveExpertPackage(definition(id), null, source)
    : packages.importExpertPackages([incoming], source)).rejects.toThrow(expertSaveConflict)
  expect(await readdir(first)).toEqual([])
  expect(await readdir(next)).toEqual([])
  expect(await readFile(path, 'utf8')).toBe(changed)
})

it('returns the committed Expert definition and directory for creation, edits, renames and switches', async () => {
  let acknowledged = await packages.saveExpertPackage(definition('reader'), null, userSource())
  expect(acknowledged).toEqual(await packages.findExpertPackage('reader'))
  for (const change of [{ name: 'New display' }, { id: 'renamed' }, { enabled: false }]) {
    acknowledged = await packages.saveExpertPackage({ ...acknowledged, ...change }, acknowledged)
    expect(acknowledged).toEqual(await packages.findExpertPackage(acknowledged.id))
  }
  expect(acknowledged).toMatchObject({ id: 'renamed', name: 'New display', enabled: false, directory: join(root, 'experts/renamed') })
})

it.each(['source', 'definition', 'enabled'] as const)('rejects deleting an Expert changed after confirmation opened: %s', async change => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const confirmed = await packages.findExpertPackage('reader')
  if (change === 'source') {
    await rename(confirmed.directory!, join(root, 'original-reader'))
    await writeExpertFixture(join(root, 'replacement/reader'), definition('reader'))
    await packages.addExternalExpertDirectory(join(root, 'replacement'))
  } else if (change === 'definition') {
    await writeExpertFixture(confirmed.directory!, { ...confirmed, description: 'External definition' })
  } else await packages.saveExpertPackage({ ...confirmed, enabled: false }, confirmed)
  let current = await packages.findExpertPackage('reader')
  await addResources(current.directory!)
  current = await packages.findExpertPackage('reader')
  const settings = await readFile(join(root, 'config/experts.json'), 'utf8')
  await expect(packages.deleteExpertPackage(confirmed.id, confirmed)).rejects.toThrow(expertSaveConflict)
  expect(await packages.findExpertPackage('reader')).toEqual(current)
  expect(await readFile(join(current.directory!, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await readFile(join(root, 'config/experts.json'), 'utf8')).toBe(settings)
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
  await packages.deleteExpertPackage(current.id, current)
  expect(await packages.readExpertPackages(root)).toEqual([])
})

it('ignores unsupported stored Expert references without rewriting their configuration', async () => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const file = join(root, 'config/experts.json')
  const before = JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), order: ['000000000000', expertKey('reader')], disabled: ['000000000000', expertKey('reader')], external_directories: [{ id: 'x'.repeat(65), name: 'Old source', path: join(root, 'unused') }] })
  await writeFile(file, before)
  expect(await packages.readExpertPackages(root)).toEqual([expect.objectContaining({ id: 'reader', enabled: false })])
  expect(await readFile(file, 'utf8')).toBe(before)
})

it.each(['root', 'ancestor'])('rejects Expert creation and import after the external %s is redirected, without leaving a transaction', async kind => {
  const parent = join(root, 'library-parent'), library = join(parent, 'library')
  const replacement = join(root, 'replacement'), destination = join(replacement, 'library')
  await mkdir(library, { recursive: true }); await mkdir(destination, { recursive: true })
  await packages.addExternalExpertDirectory(library)
  const source = (await packages.listExpertRoots()).find(item => item.path === library)!
  const before = await readFile(join(root, 'config/experts.json'), 'utf8')
  const redirected = kind === 'root' ? library : parent
  await rename(redirected, `${redirected}-original`)
  await symlink(kind === 'root' ? destination : replacement, redirected, process.platform === 'win32' ? 'junction' : 'dir')
  expect((await packages.listExpertRoots()).find(item => item.id === source.id)?.available).toBe(false)
  await writeExpertFixture(join(root, 'incoming'), definition('imported'))
  await expect(packages.nextExpertPackageName(source.id)).rejects.toThrow('unavailable')
  await expect(packages.saveExpertPackage(definition('new-expert'), null, source)).rejects.toThrow('unavailable')
  await expect(packages.importExpertPackages([join(root, 'incoming')], source)).rejects.toThrow('unavailable')
  expect(await readdir(destination)).toEqual([])
  expect(await readdir(join(root, 'experts'))).toEqual([])
  expect(await readFile(join(root, 'config/experts.json'), 'utf8')).toBe(before)
  await expect(packages.readExpertPackages(root)).resolves.toEqual([])
  await rename(redirected, `${redirected}-link`)
  await rename(`${redirected}-original`, redirected)
  await packages.initializeExpertPackages()
  await packages.saveExpertPackage(definition('new-expert'), null, source)
  expect((await packages.findExpertPackage('new-expert')).directory).toBe(join(library, 'new-expert'))
})

it('does not make a full external Expert directory unavailable by creating one more package', async () => {
  const library = join(root, 'full-library')
  await mkdir(library)
  await packages.addExternalExpertDirectory(library)
  const source = (await packages.listExpertRoots()).find(item => item.path === library)!
  await Promise.all(Array.from({ length: 2048 }, (_, index) => writeFile(join(library, `entry-${index}`), '')))
  await expect(packages.saveExpertPackage(definition('overflow'), null, source)).rejects.toThrow('2048')
  expect(await readdir(library)).toHaveLength(2048)
  expect(await readdir(join(root, 'experts'))).toEqual([])
  expect((await packages.listExpertRoots()).find(item => item.id === source.id)?.available).toBe(true)
})

it('creates and imports Experts in the selected external directory without a user fallback', async () => {
  const library = join(root, 'create-library')
  await mkdir(join(library, 'custom-expert-1'), { recursive: true })
  await packages.addExternalExpertDirectory(library)
  const source = (await packages.listExpertRoots()).find(item => item.path === library)!
  expect(await packages.nextExpertPackageName(source.id)).toBe('custom-expert-2')
  await packages.saveExpertPackage(definition('external-new'), null, source)
  expect((await packages.findExpertPackage('external-new')).directory).toBe(join(library, 'external-new'))
  expect(await packages.packageExists(join(root, 'experts/external-new'))).toBe(false)
  await writeExpertFixture(join(root, 'import-source'), definition('imported-new'))
  await packages.importExpertPackages([join(root, 'import-source')], source)
  expect((await packages.findExpertPackage('imported-new')).directory).toBe(join(library, 'imported-new'))
  await expect(packages.saveExpertPackage(definition('missing-target'), null)).rejects.toThrow('Select an editable')
  await expect(packages.saveExpertPackage(definition('system-target'), null, { id: 'system', path: root })).rejects.toThrow('Select an editable')
  await packages.updateExternalExpertDirectory(source.id, { remove: true })
  await expect(packages.saveExpertPackage(definition('removed-target'), null, source)).rejects.toThrow('Select an editable')
  expect(await packages.packageExists(join(root, 'experts/removed-target'))).toBe(false)
})

it('rolls back a new external Expert if the catalog commit fails and allows retry', async () => {
  const library = join(root, 'create-library')
  await mkdir(library)
  await packages.addExternalExpertDirectory(library)
  const source = (await packages.listExpertRoots()).find(item => item.path === library)!
  await interceptWrites(async (path, commit) => {
    if (path === join(root, 'config/experts.json')) throw new Error('Commit failed')
    await commit()
  })
  await expect(packages.saveExpertPackage(definition('external-new'), null, source)).rejects.toThrow('Commit failed')
  expect(await readdir(library)).toEqual([])
  expect(await packages.packageExists(join(root, 'experts/external-new'))).toBe(false)
  vi.doUnmock('./atomicJson'); vi.resetModules(); packages = await import('./expertPackages')
  await packages.saveExpertPackage(definition('external-new'), null, source)
  expect((await packages.findExpertPackage('external-new')).directory).toBe(join(library, 'external-new'))
})
async function text(path: string, value: string) { await mkdir(dirname(path), { recursive: true }); await writeFile(path, value) }
async function addResources(directory: string) {
  await text(join(directory, 'skills/local-guide/SKILL.md'), '---\nname: local-guide\ndescription: Private instructions\n---\nRead the private report.\n')
  await text(join(directory, 'tools/query/TOOL.json'), JSON.stringify(serializeToolManifest({ ...customToolDefaults,
    id: 'query', name: 'query_local', description: 'Query local reports.', inputSchema: { type: 'object' } })))
  await text(join(directory, 'tools/query/report.txt'), 'keep')
  await packages.readExpertPackages(root)
}
it.each(['regular', 'manifest', 'directory', 'external'] as const)('validates Expert Skill edits through %s paths and keeps ordinary files editable', async linked => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const directory = (await packages.findExpertPackage('reader')).directory!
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
    const preview = await files.readExpertFile('reader', path)
    await expect(files.saveExpertFile('reader', path, { content: original.replace('name: local-guide', 'name: renamed'),
      revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('Invalid Skill: name_mismatch')
    expect(await readFile(declared, 'utf8')).toBe(original)
  }
  const preview = await files.readExpertFile('reader', targetPath)
  const updated = original.replace('Private instructions', 'Updated private instructions')
  await files.saveExpertFile('reader', targetPath, { content: updated, revision: preview.revision!, resolvedPath: preview.resolvedPath })
  expect(await readFile(declared, 'utf8')).toBe(updated)
  await text(join(directory, 'notes/SKILL.md'), 'Ordinary notes')
  const notes = await files.readExpertFile('reader', 'notes/SKILL.md')
  await files.saveExpertFile('reader', 'notes/SKILL.md', { content: 'Updated notes', revision: notes.revision!, resolvedPath: notes.resolvedPath })
  expect(await readFile(notes.resolvedPath, 'utf8')).toBe('Updated notes')
})

it('does not rewrite a Skill manifest shared by two Expert package declarations', async () => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const directory = (await packages.findExpertPackage('reader')).directory!
  await addResources(directory)
  await mkdir(join(directory, 'skills/other-guide'))
  await symlink(join(directory, 'skills/local-guide/SKILL.md'), join(directory, 'skills/other-guide/SKILL.md'))
  const preview = await files.readExpertFile('reader', 'skills/local-guide/SKILL.md')
  await expect(files.saveExpertFile('reader', preview.relativePath, { content: preview.content!.replace('Private instructions', 'Updated instructions'),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('shared by multiple Skill packages')
  expect(await readFile(preview.resolvedPath, 'utf8')).toBe(preview.content)
})

it.each(['renamed', 'taken'])('rejects changing a nested Expert tool name to %s through file editing', async name => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const directory = (await packages.findExpertPackage('reader')).directory!
  await addResources(directory)
  await text(join(directory, 'tools/other/TOOL.json'), JSON.stringify(serializeToolManifest({ ...customToolDefaults,
    id: 'taken', name: 'taken', description: 'Other tool.', inputSchema: { type: 'object' } })))
  const preview = await files.readExpertFile('reader', 'tools/query/TOOL.json')
  const original = JSON.parse(preview.content!)
  await symlink('tools/query/TOOL.json', join(directory, 'alias.json'))
  for (const path of ['tools/query/TOOL.json', 'alias.json']) {
    await expect(files.saveExpertFile('reader', path, { content: JSON.stringify({ ...original, name }),
      revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('Edit the tool name')
  }
  expect(await readFile(preview.resolvedPath, 'utf8')).toBe(preview.content)
  expect(await readdir(join(directory, 'tools'))).toEqual(['other', 'query'])
  await files.saveExpertFile('reader', 'tools/query/TOOL.json', { content: JSON.stringify({ ...original, description: 'Updated description.' }),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })
  const catalog = await tools.listToolSnapshot({ expertSources: [await toolSource('reader')] })
  expect(catalog.tools.filter(tool => tool.source === 'expert').map(tool => [tool.name, tool.error])).toEqual([['query_local', undefined], ['taken', undefined]])
  expect(catalog.tools.find(tool => tool.name === 'query_local')?.description).toBe('Updated description.')
})
it.each(['invalid JSON', 'invalid name'])('repairs a nested Expert tool with %s without requiring its broken identity', async damaged => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const directory = (await packages.findExpertPackage('reader')).directory!
  await addResources(directory)
  const path = join(directory, 'tools/query/TOOL.json')
  const original = JSON.parse(await readFile(path, 'utf8'))
  await text(path, damaged === 'invalid JSON' ? '{broken' : JSON.stringify({ ...original, name: 'invalid name' }))
  const preview = await files.readExpertFile('reader', 'tools/query/TOOL.json')
  await files.saveExpertFile('reader', 'tools/query/TOOL.json', { content: JSON.stringify(original), revision: preview.revision!, resolvedPath: preview.resolvedPath })
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(original)
})
it('repairs duplicate nested Expert tool names while rejecting names occupied by another package', async () => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const directory = (await packages.findExpertPackage('reader')).directory!
  await addResources(directory)
  const path = join(directory, 'tools/query/TOOL.json'), original = JSON.parse(await readFile(path, 'utf8'))
  await text(join(directory, 'tools/duplicate/TOOL.json'), JSON.stringify(original))
  await text(join(directory, 'tools/other/TOOL.json'), JSON.stringify({ ...original, name: 'Taken' }))
  const preview = await files.readExpertFile('reader', 'tools/query/TOOL.json')
  await expect(files.saveExpertFile('reader', 'tools/query/TOOL.json', { content: JSON.stringify({ ...original, name: 'taken' }),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('already exists')
  expect(await readFile(path, 'utf8')).toBe(preview.content)
  await files.saveExpertFile('reader', 'tools/query/TOOL.json', { content: JSON.stringify({ ...original, name: 'repaired' }),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })
  const toolsRoot = join(directory, 'tools')
  const catalog = await tools.listToolSnapshot({ expertSources: [await toolSource('reader')] })
  expect(catalog.tools.filter(tool => tool.source === 'expert').every(tool => tool.definition && !tool.error)).toBe(true)
  expect(catalog.tools.find(tool => tool.directory === join(toolsRoot, 'query'))?.name).toBe('repaired')
})
it.each(['manifest', 'directory'])('validates Expert tool %s links by their declared source, including direct target edits', async linked => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const directory = (await packages.findExpertPackage('reader')).directory!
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
  const preview = await files.readExpertFile('reader', targetPath)
  for (const path of ['tools/query/TOOL.json', targetPath]) {
    await expect(files.saveExpertFile('reader', path, { content: JSON.stringify({ ...original, name: 'renamed' }),
      revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('Edit the tool name')
  }
  expect(JSON.parse(await readFile(target, 'utf8'))).toEqual(original)
  await files.saveExpertFile('reader', targetPath, { content: JSON.stringify({ ...original, description: 'Linked description.' }),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })
  expect(JSON.parse(await readFile(target, 'utf8')).description).toBe('Linked description.')
  await expect(files.saveExpertFile('reader', targetPath, { content: JSON.stringify(original),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('changed outside')
  await writeFile(target, '{broken')
  const broken = await files.readExpertFile('reader', targetPath)
  await expect(files.saveExpertFile('reader', targetPath, { content: JSON.stringify({ ...original, name: 'taken' }),
    revision: broken.revision!, resolvedPath: broken.resolvedPath })).rejects.toThrow('already exists')
  await files.saveExpertFile('reader', targetPath, { content: JSON.stringify({ ...original, name: 'repaired' }),
    revision: broken.revision!, resolvedPath: broken.resolvedPath })
  const catalog = await tools.listToolSnapshot({ expertSources: [await toolSource('reader')] })
  expect(catalog.tools.find(entry => entry.directory === tool)).toMatchObject({ name: 'repaired', definition: { name: 'repaired' } })
})
it('rejects Expert tool edits when multiple declarations share the same manifest', async () => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const directory = (await packages.findExpertPackage('reader')).directory!
  await addResources(directory)
  await mkdir(join(directory, 'tools/duplicate'))
  await symlink(join(directory, 'tools/query/TOOL.json'), join(directory, 'tools/duplicate/TOOL.json'))
  const preview = await files.readExpertFile('reader', 'tools/query/TOOL.json')
  await expect(files.saveExpertFile('reader', 'tools/query/TOOL.json', { content: JSON.stringify({ ...JSON.parse(preview.content!), name: 'repaired' }),
    revision: preview.revision!, resolvedPath: preview.resolvedPath })).rejects.toThrow('multiple tool packages')
  expect(await readFile(preview.resolvedPath, 'utf8')).toBe(preview.content)
})
async function interceptWrites(hook: (path: string, commit: () => Promise<void>) => Promise<void>) {
  vi.doMock('./atomicJson', async () => {
    const actual = await vi.importActual<typeof import('./atomicJson')>('./atomicJson')
    return { ...actual, writeJsonFileAtomic: (path: string, value: unknown, beforeReplace?: () => Promise<void>) => hook(path, () => actual.writeJsonFileAtomic(path, value, beforeReplace)) }
  })
  vi.resetModules()
  packages = await import('./expertPackages')
}
beforeEach(async () => {
  vi.resetModules()
  root = await realpath(await mkdtemp(join(tmpdir(), 'anas-expert-package-')))
  const bundled = join(root, 'bundled')
  await cp(resolve('data/config'), join(bundled, 'config'), { recursive: true })
  await writeFile(join(bundled, 'config/skills.json'), JSON.stringify({ version: 1, sources: [], availability: {} }))
  vi.doMock('./config/dataDir', () => ({
    getDataDir: () => root, getBundledDataDir: () => bundled,
    getBundledExamplesDir: () => resolve('data/examples'),
    getConfigFile: (file: string) => join(root, 'config', file), getBundledConfigFile: (file: string) => join(bundled, 'config', file),
    skillsConfigFileName: 'skills.json', customToolsConfigFileName: 'tools.json', subagentsConfigFileName: 'subagents.json',
    getSkillsDir: () => join(root, 'skills'), getSystemSkillsDir: () => resolve('data/skills'),
    getSkillExamplesDir: () => join(root, 'examples/skills'), getSubagentExamplesDir: () => resolve('data/examples/subagents')
  }))
  packages = await import('./expertPackages'); files = await import('./expertPackageFiles')
  tools = await import('./toolsStore'); skills = await import('./skillsStore')
  await packages.initializeExpertPackages()
})
afterEach(async () => { vi.doUnmock('./config/dataDir'); vi.doUnmock('./atomicJson'); vi.doUnmock('node:fs/promises'); await rm(root, { recursive: true, force: true }) })

async function directoryFixture() {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const first = join(root, 'first-library'), second = join(root, 'second-library')
  const added = join(root, 'added-library'), concurrent = join(root, 'concurrent-library')
  await writeExpertFixture(join(first, 'owned'), definition('owned'))
  await addResources(join(first, 'owned'))
  await mkdir(second); await mkdir(added); await mkdir(concurrent)
  await packages.addExternalExpertDirectory(first); await packages.addExternalExpertDirectory(second)
  await packages.readExpertPackages(root)
  const config = join(root, 'config/experts.json'), before = await readFile(config, 'utf8')
  const settings = JSON.parse(before), firstId = settings.external_directories[0].id
  const changed = JSON.stringify({ ...settings, order: [expertKey('owned'), expertKey('reader')], disabled: [expertKey('reader')],
    external_directories: [settings.external_directories[0], { id: directoryReference(concurrent).id, name: 'Concurrent', path: concurrent }] })
  const apply = (action: 'add' | 'rename' | 'remove' | 'move') => action === 'add' ? packages.addExternalExpertDirectory(added)
    : packages.updateExternalExpertDirectory(firstId, action === 'rename' ? { id: firstId, name: 'Renamed library' }
      : action === 'remove' ? { remove: true } : { direction: 1 })
  return { first, second, added, concurrent, config, before, changed, apply }
}

it.each([
  ['path-check', 'add'], ['snapshot', 'add'], ['snapshot', 'rename'], ['snapshot', 'remove'], ['snapshot', 'move']
] as const)('rejects directory conflicts during %s for %s and permits a fresh retry', async (phase, action) => {
  const fixture = await directoryFixture()
  let injected = false
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    const change = async () => { await actual.writeFile(fixture.config, fixture.changed); injected = true }
    return { ...actual,
      readFile: async (...args: Parameters<typeof readFile>) => {
        const result = await actual.readFile(...args)
        if (!injected && phase === 'snapshot' && args[0] === fixture.config) await change()
        return result
      },
      realpath: async (...args: Parameters<typeof realpath>) => {
        const result = await actual.realpath(...args)
        if (!injected && phase === 'path-check' && args[0] === join(root, 'experts')) await change()
        return result
      }
    }
  })
  vi.resetModules(); packages = await import('./expertPackages')
  await expect(fixture.apply(action)).rejects.toThrow(expertSaveConflict)
  expect(injected).toBe(true)
  expect(await readFile(fixture.config, 'utf8')).toBe(fixture.changed)
  expect((await packages.findExpertPackage('reader')).enabled).toBe(false)
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
  await fixture.apply(action)
  const settings = await packages.readExpertSettings()
  expect(settings.disabled).toEqual([expertKey('reader')])
  expect(settings.order).toEqual([expertKey('owned'), expertKey('reader')])
  expect(settings.external_directories.map(item => item.path)).toEqual(action === 'add' ? [fixture.first, fixture.concurrent, fixture.added]
    : action === 'remove' ? [fixture.concurrent] : action === 'move' ? [fixture.concurrent, fixture.first] : [fixture.first, fixture.concurrent])
  if (action === 'rename') expect(settings.external_directories[0].name).toBe('Renamed library')
  expect(await readFile(join(fixture.first, 'owned/tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await packages.packageExists(fixture.second)).toBe(true)
})

it('retains configuration and source files when a directory commit fails, then retries successfully', async () => {
  const fixture = await directoryFixture()
  let fail = true
  await interceptWrites(async (path, commit) => {
    if (fail && path === fixture.config) { fail = false; throw new Error('Directory commit failed') }
    await commit()
  })
  await expect(fixture.apply('remove')).rejects.toThrow('Directory commit failed')
  expect(await readFile(fixture.config, 'utf8')).toBe(fixture.before)
  await fixture.apply('remove')
  expect((await packages.readExpertSettings()).external_directories.map(item => item.path)).toEqual([fixture.second])
  expect(await readFile(join(fixture.first, 'owned/tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
})

it('keeps an offline recovery transaction retryable when its directory unreference conflicts', async () => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const config = join(root, 'config/experts.json'), stage = join(root, 'experts/.transaction')
  const settings = JSON.parse(await readFile(config, 'utf8'))
  const before = JSON.stringify({ ...settings, external_directories: [{ id: '111111111111', name: 'Offline', path: join(root, 'offline-library') }] })
  await text(config, before)
  await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, original_id: 'owned', directory: 'owned', hadPackage: true, remove: false,
    manifest_only: true, manifest_after: '{}', before, after: 'uncommitted', externalRootId: '111111111111', stageId: 'pending' }))
  const changed = JSON.stringify({ ...JSON.parse(before), disabled: [expertKey('reader')] })
  let injected = false
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, readFile: async (...args: Parameters<typeof readFile>) => {
      const result = await actual.readFile(...args)
      if (!injected && args[0] === config) { await actual.writeFile(config, changed); injected = true }
      return result
    } }
  })
  vi.resetModules(); packages = await import('./expertPackages')
  const preserve = async () => { const target = join(root, 'preserved'); await cp(stage, target, { recursive: true }); return target }
  await expect(packages.repairExpertTransaction(root, preserve)).rejects.toThrow(expertSaveConflict)
  expect(injected).toBe(true)
  expect(await readFile(config, 'utf8')).toBe(changed)
  expect(await packages.packageExists(join(stage, 'transaction.json'))).toBe(true)
  const result = await packages.repairExpertTransaction(root, preserve)
  expect(result.readyToRestart).toBe(true)
  expect(await packages.readExpertSettings()).toMatchObject({ disabled: [expertKey('reader')], external_directories: [] })
  await packages.initializeExpertPackages()
  expect((await packages.findExpertPackage('reader')).enabled).toBe(false)
})

it.each(['add', 'rename', 'remove', 'move'] as const)('rejects a late directory %s conflict after the temporary config is written', async action => {
  const fixture = await directoryFixture()
  let injected = false
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, writeFile: async (...args: Parameters<typeof writeFile>) => {
      await actual.writeFile(...args)
      const path = String(args[0])
      if (!injected && dirname(path) === dirname(fixture.config) && basename(path).startsWith('.experts.json.')) {
        await actual.writeFile(fixture.config, fixture.changed); injected = true
      }
    } }
  })
  vi.resetModules(); packages = await import('./expertPackages')
  await expect(fixture.apply(action)).rejects.toThrow(expertSaveConflict)
  expect(injected).toBe(true)
  expect(await readFile(fixture.config, 'utf8')).toBe(fixture.changed)
  expect((await readdir(dirname(fixture.config))).filter(name => name.endsWith('.tmp'))).toEqual([])
  await fixture.apply(action)
  expect((await packages.findExpertPackage('reader')).enabled).toBe(false)
  expect(await readFile(join(fixture.first, 'owned/tools/query/report.txt'), 'utf8')).toBe('keep')
})

it.each([
  ['create', false], ['edit', false], ['delete', false], ['edit', true], ['delete', true]
] as const)('rolls back a published %s on a late config conflict with external=%s', async (action, external) => {
  if (external) {
    await writeExpertFixture(join(root, 'library/reader'), definition('reader'))
    await packages.addExternalExpertDirectory(join(root, 'library'))
  } else await packages.saveExpertPackage(definition('reader'), null, userSource())
  const expert = await packages.findExpertPackage('reader')
  await addResources(expert.directory!)
  const config = join(root, 'config/experts.json'), manifest = join(expert.directory!, 'EXPERT.json')
  const original = await readFile(manifest, 'utf8')
  const changed = JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')), disabled: [expertKey('reader')] })
  let injected = false
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, writeFile: async (...args: Parameters<typeof writeFile>) => {
      await actual.writeFile(...args)
      const path = String(args[0])
      if (!injected && dirname(path) === dirname(config) && basename(path).startsWith('.experts.json.')) {
        await actual.writeFile(config, changed); injected = true
      }
    } }
  })
  vi.resetModules(); packages = await import('./expertPackages')
  const save = action === 'delete' ? packages.deleteExpertPackage('reader', expert)
    : packages.saveExpertPackage(action === 'create' ? definition('new-reader') : { ...expert, name: 'changed' }, action === 'create' ? null : expert, userSource())
  await expect(save).rejects.toThrow(expertSaveConflict)
  expect(injected).toBe(true)
  expect(await readFile(config, 'utf8')).toBe(changed)
  expect(await readFile(manifest, 'utf8')).toBe(original)
  expect(await readFile(join(expert.directory!, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await packages.packageExists(join(root, 'experts/new-reader'))).toBe(false)
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
  expect((await readdir(dirname(expert.directory!))).some(name => name.startsWith('.anas-expert-'))).toBe(false)
  await packages.initializeExpertPackages()
  expect(await packages.findExpertPackage('reader')).toMatchObject({ name: 'reader', enabled: false })
  const refreshed = await packages.findExpertPackage('reader')
  await packages.saveExpertPackage({ ...refreshed, name: 'fresh-retry' }, refreshed, userSource())
  expect((await packages.findExpertPackage('reader')).name).toBe('fresh-retry')
})

it('rolls back a manifest when config replacement retries encounter an external edit', async () => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const expert = await packages.findExpertPackage('reader'), config = join(root, 'config/experts.json')
  const changed = JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')), disabled: [expertKey('reader')] })
  let attempts = 0
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, rename: async (...args: Parameters<typeof rename>) => {
      if (args[1] === config && ++attempts === 1) {
        await actual.writeFile(config, changed)
        throw Object.assign(new Error('Temporarily locked'), { code: 'EPERM' })
      }
      return actual.rename(...args)
    } }
  })
  vi.resetModules(); packages = await import('./expertPackages')
  await expect(packages.saveExpertPackage({ ...expert, id: 'changed', name: 'changed' }, expert, userSource())).rejects.toThrow(expertSaveConflict)
  expect(attempts).toBe(1)
  expect(await readFile(config, 'utf8')).toBe(changed)
  expect(await packages.findExpertPackage('reader')).toMatchObject({ name: 'reader', enabled: false })
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
})

it('retains a committed manifest when transaction cleanup fails and recovers on restart', async () => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const expert = await packages.findExpertPackage('reader'), stage = join(root, 'experts/.transaction')
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, rm: async (...args: Parameters<typeof rm>) => {
      if (args[0] === stage) throw new Error('Cleanup failed')
      return actual.rm(...args)
    } }
  })
  vi.resetModules(); packages = await import('./expertPackages')
  await expect(packages.saveExpertPackage({ ...expert, name: 'committed' }, expert, userSource())).rejects.toThrow('Cleanup failed')
  expect(JSON.parse(await readFile(join(root, 'experts/reader/EXPERT.json'), 'utf8')).name).toBe('committed')
  vi.doUnmock('node:fs/promises'); vi.resetModules(); packages = await import('./expertPackages')
  await packages.initializeExpertPackages()
  expect((await packages.findExpertPackage('reader')).name).toBe('committed')
  expect(await packages.packageExists(stage)).toBe(false)
})

it.each(['create', 'create-prompt', 'delete'] as const)('retains externally added files when a published %s is aborted', async action => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const expert = await packages.findExpertPackage('reader')
  await addResources(expert.directory!)
  const config = join(root, 'config/experts.json'), stage = join(root, 'experts/.transaction')
  const changed = JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')), disabled: [expertKey('reader')] })
  const note = join(root, 'experts', action === 'delete' ? 'reader' : 'new-reader', action === 'create-prompt' ? 'PROMPT.md' : 'notes.md')
  await interceptWrites(async (path, commit) => {
    if (path === config) {
      await text(note, 'Concurrent user notes')
      await text(config, changed)
    }
    await commit()
  })
  await expect(action !== 'delete' ? packages.saveExpertPackage(definition('new-reader'), null, userSource()) : packages.deleteExpertPackage('reader', expert)).rejects.toThrow()
  expect(await readFile(note, 'utf8')).toBe('Concurrent user notes')
  expect(await readFile(config, 'utf8')).toBe(changed)
  expect(await packages.packageExists(stage)).toBe(true)
  vi.doUnmock('./atomicJson'); vi.resetModules(); packages = await import('./expertPackages')
  const result = await packages.repairExpertTransaction(root, async () => {
    const preserved = join(root, 'preserved'); await cp(stage, preserved, { recursive: true }); return preserved
  })
  expect(result.readyToRestart).toBe(true)
  await packages.initializeExpertPackages()
  expect(await readFile(note, 'utf8')).toBe('Concurrent user notes')
  if (action !== 'delete') expect((await packages.findExpertPackage('new-reader')).name).toBe('new-reader')
  else {
    const retained = (await readdir(join(root, 'experts'))).find(name => name.startsWith('.recovery-'))!
    expect(await readFile(join(root, 'experts', retained, 'previous/tools/query/report.txt'), 'utf8')).toBe('keep')
  }
})

it('finishes a known committed save without overwriting later host settings or blocking reads', async () => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const expert = await packages.findExpertPackage('reader'), config = join(root, 'config/experts.json')
  const changed = JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')), disabled: [expertKey('reader')] })
  await interceptWrites(async (path, commit) => {
    await commit()
    if (path === config) await text(config, changed)
  })
  await packages.saveExpertPackage({ ...expert, name: 'committed' }, expert, userSource())
  expect(await readFile(config, 'utf8')).toBe(changed)
  expect(await packages.findExpertPackage('reader')).toMatchObject({ name: 'committed', enabled: false })
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
})

it('preserves an interrupted live rollback for manual repair and a usable restart', async () => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const expert = await packages.findExpertPackage('reader'), config = join(root, 'config/experts.json')
  const stage = join(root, 'experts/.transaction'), manifest = join(expert.directory!, 'EXPERT.json')
  const original = await readFile(manifest, 'utf8')
  const changed = JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')), disabled: [expertKey('reader')] })
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual,
      writeFile: async (...args: Parameters<typeof writeFile>) => {
        await actual.writeFile(...args)
        const path = String(args[0])
        if (dirname(path) === dirname(config) && basename(path).startsWith('.experts.json.')) await actual.writeFile(config, changed)
      },
      rename: async (...args: Parameters<typeof rename>) => {
        if (args[0] === join(stage, 'previous') && args[1] === manifest) throw new Error('Rollback interrupted')
        return actual.rename(...args)
      }
    }
  })
  vi.resetModules(); packages = await import('./expertPackages')
  await expect(packages.saveExpertPackage({ ...expert, name: 'uncommitted' }, expert, userSource())).rejects.toThrow('Rollback interrupted')
  expect(await readFile(join(stage, 'previous'), 'utf8')).toBe(original)
  expect(await readFile(config, 'utf8')).toBe(changed)
  vi.doUnmock('node:fs/promises'); vi.resetModules(); packages = await import('./expertPackages')
  await expect(packages.initializeExpertPackages()).rejects.toThrow('settings changed during transaction recovery')
  const result = await packages.repairExpertTransaction(root, async () => {
    const preserved = join(root, 'preserved'); await cp(stage, preserved, { recursive: true }); return preserved
  })
  expect(result.readyToRestart).toBe(true)
  await packages.initializeExpertPackages()
  expect(await packages.findExpertPackage('reader')).toMatchObject({ name: 'reader', enabled: false })
  expect(await readFile(manifest, 'utf8')).toBe(original)
  expect(await readFile(config, 'utf8')).toBe(changed)
})

it.each([
  ['staging', 'create'], ['staging', 'edit'], ['staging', 'delete'],
  ['catalog', 'edit'], ['catalog', 'enable'], ['catalog', 'move']
] as const)('retains newer management edits during %s when saving %s', async (phase, action) => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  await packages.saveExpertPackage(definition('writer'), null, userSource())
  const draft = await packages.findExpertPackage('reader')
  await addResources(draft.directory!)
  const config = join(root, 'config/experts.json'), manifest = join(draft.directory!, 'EXPERT.json')
  const original = await readFile(manifest, 'utf8')
  const external = { id: '111111111111', name: 'New library', path: join(root, 'new-library') }
  await mkdir(external.path)
  const changed = JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')), order: [expertKey('writer'), expertKey('reader')], disabled: [expertKey('writer')], external_directories: [external] })
  let injected = false, manifestReads = 0
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    const change = async () => { await actual.writeFile(config, changed); injected = true }
    return { ...actual,
      mkdir: async (...args: Parameters<typeof mkdir>) => {
        const result = await actual.mkdir(...args)
        if (phase === 'staging' && args[0] === join(root, 'experts/.transaction')) await change()
        return result
      },
      readFile: async (...args: Parameters<typeof readFile>) => {
        const result = await actual.readFile(...args)
        // The second catalog is the one used to prepare the commit.
        if (phase === 'catalog' && args[0] === manifest && ++manifestReads === 2) await change()
        return result
      }
    }
  })
  vi.resetModules(); packages = await import('./expertPackages')
  const save = action === 'delete' ? packages.deleteExpertPackage('reader', draft)
    : action === 'move' ? packages.moveExpertPackage('reader', 1)
    : packages.saveExpertPackage(action === 'create' ? definition('third')
      : action === 'enable' ? { ...draft, enabled: false } : { ...draft, name: 'renamed' }, action === 'create' ? null : draft, userSource())
  await expect(save).rejects.toThrow(expertSaveConflict)
  expect(injected).toBe(true)
  expect(await readFile(config, 'utf8')).toBe(changed)
  expect(await readFile(manifest, 'utf8')).toBe(original)
  expect(await readFile(join(draft.directory!, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
  await packages.initializeExpertPackages()
  expect((await packages.readExpertPackages(root)).map(item => item.id)).toEqual(['writer', 'reader'])
  expect((await packages.findExpertPackage('writer')).enabled).toBe(false)
  // A fresh edit can succeed without losing the other writer's choices.
  const refreshed = await packages.findExpertPackage('reader')
  await packages.saveExpertPackage({ ...refreshed, name: 'renamed-after-refresh' }, refreshed, userSource())
  expect(await packages.readExpertSettings()).toMatchObject({ disabled: [expertKey('writer')], external_directories: [external], order: [expertKey('writer'), expertKey('reader')] })
})

async function interruptOriginalMove(remove: boolean, external: boolean) {
  if (external) {
    await writeExpertFixture(join(root, 'external/reader'), definition('reader'))
    await packages.addExternalExpertDirectory(join(root, 'external'))
  } else await packages.saveExpertPackage(definition('reader'), null, userSource())
  const expert = await packages.findExpertPackage('reader')
  await addResources(expert.directory!)
  const config = join(root, 'config/experts.json'), before = await readFile(config, 'utf8')
  const stage = join(root, 'experts/.transaction'), stageId = 'repair-fixture'
  const source = (await packages.readExpertSettings()).external_directories[0]
  const payload = external ? join(source.path, `.anas-expert-${stageId}`) : stage
  await mkdir(stage)
  await writeExpertFixture(join(payload, 'incoming'), { ...expert, name: 'uncommitted' })
  const target = remove ? expert.directory! : join(expert.directory!, 'EXPERT.json')
  await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, original_id: 'reader', directory: 'reader', hadPackage: true, remove,
    manifest_only: !remove, manifest_after: await readFile(join(payload, 'incoming/EXPERT.json'), 'utf8'),
    before, after: JSON.stringify({ ...JSON.parse(before), revision: 'pending-commit' }),
    ...(external ? { externalRootId: source.id, stageId } : {}) }))
  if (remove) await rm(join(payload, 'incoming'), { recursive: true })
  await rename(target, join(payload, 'previous'))
  const changed = JSON.stringify({ ...JSON.parse(before), disabled: [expertKey('reader')], revision: 'external-edit' })
  await text(config, changed)
  const preservation = join(root, 'preserved')
  const preserve = async () => {
    await cp(stage, preservation, { recursive: true })
    if (external) await cp(payload, join(preservation, 'external-payload'), { recursive: true })
    return preservation
  }
  return { config, changed, stage, payload, target, expert, preservation, preserve }
}

it.each([
  ['create', false], ['edit', false], ['delete', false], ['edit', true], ['delete', true]
] as const)('aborts an unpublished %s with external=%s while retaining newer host settings', async (action, external) => {
  if (external) {
    await writeExpertFixture(join(root, 'external/reader'), definition('reader'))
    await packages.addExternalExpertDirectory(join(root, 'external'))
  } else await packages.saveExpertPackage(definition('reader'), null, userSource())
  const expert = await packages.findExpertPackage('reader')
  await addResources(expert.directory!)
  const config = join(root, 'config/experts.json')
  const changed = `${JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')), disabled: [expertKey('reader')] }, null, 2)}\n\n`
  await interceptWrites(async (path, commit) => {
    await commit()
    if (path === join(root, 'experts/.transaction/transaction.json')) await text(config, changed)
  })
  const save = action === 'delete' ? packages.deleteExpertPackage('reader', expert)
    : packages.saveExpertPackage(action === 'create' ? definition('writer') : { ...expert, name: 'changed' }, action === 'create' ? null : expert, userSource())
  await expect(save).rejects.toThrow(expertSaveConflict)
  expect(await readFile(config, 'utf8')).toBe(changed)
  await packages.initializeExpertPackages()
  expect((await packages.readExpertPackages(root)).map(item => ({ id: item.id, name: item.name, enabled: item.enabled })))
    .toEqual([{ id: 'reader', name: 'reader', enabled: false }])
  expect(await readFile(join(expert.directory!, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
  expect((await readdir(dirname(expert.directory!))).some(name => name.startsWith('.anas-expert-'))).toBe(false)
})

it('discards unpublished staging on startup even after host settings change', async () => {
  const fixture = await interruptOriginalMove(false, false)
  await rename(join(fixture.payload, 'previous'), fixture.target)
  await packages.initializeExpertPackages()
  expect((await packages.findExpertPackage('reader')).enabled).toBe(false)
  expect(await readFile(fixture.config, 'utf8')).toBe(fixture.changed)
  expect(await packages.packageExists(fixture.stage)).toBe(false)
})

it.each([[false, false], [true, false], [false, true], [true, true]])(
  'repairs a missing original after host settings change (remove=%s, external=%s)', async (remove, external) => {
    const fixture = await interruptOriginalMove(remove, external)
    await expect(packages.initializeExpertPackages()).rejects.toThrow('settings changed during transaction recovery')
    await expect(packages.repairExpertTransaction(root, async () => { throw new Error('Preservation failed') })).rejects.toThrow('Preservation failed')
    expect(await packages.packageExists(fixture.target)).toBe(false)
    const result = await packages.repairExpertTransaction(root, fixture.preserve)
    expect(result.unresolved).toEqual([])
    expect(result.repaired).toContain(fixture.target)
    await packages.initializeExpertPackages()
    expect(await packages.findExpertPackage('reader')).toMatchObject({ name: 'reader', enabled: false })
    expect(await readFile(fixture.config, 'utf8')).toBe(fixture.changed)
    expect(await readFile(join(fixture.expert.directory!, 'skills/local-guide/SKILL.md'), 'utf8')).toContain('Read the private report.')
    expect(await readFile(join(fixture.expert.directory!, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    expect(await packages.packageExists(fixture.stage)).toBe(false)
    const retained = (await readdir(join(root, 'experts'))).find(name => name.startsWith('.recovery-'))!
    expect(await packages.packageExists(join(root, 'experts', retained, 'transaction.json'))).toBe(true)
    if (!remove) {
      const remaining = external ? result.repaired.find(item => item.startsWith('External recovery files retained: '))!.slice('External recovery files retained: '.length) : join(root, 'experts', retained)
      expect(await readFile(join(remaining, 'incoming/EXPERT.json'), 'utf8')).toContain('"name": "uncommitted"')
    }
    const preserved = external ? join(fixture.preservation, 'external-payload') : fixture.preservation
    expect(await readFile(join(preserved, remove ? 'previous/EXPERT.json' : 'previous'), 'utf8')).toContain('"name": "reader"')
  }
)

it('does not mistake a missing committed package for unpublished staging', async () => {
  const config = join(root, 'config/experts.json'), stage = join(root, 'experts/.transaction')
  const before = await readFile(config, 'utf8'), after = JSON.stringify({ version: 0, order: ['reader'], revision: 'committed' })
  await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, original_id: 'reader', directory: 'reader', hadPackage: false, remove: false,
    manifest_only: false, manifest_after: '{}', before, after }))
  await text(config, after)
  await expect(packages.initializeExpertPackages()).rejects.toThrow('Committed Expert package is missing')
  expect(await packages.packageExists(stage)).toBe(true)
  expect(await readFile(config, 'utf8')).toBe(after)
})

it('retains an invalid original for manual recovery instead of claiming it was restored', async () => {
  const fixture = await interruptOriginalMove(false, false)
  await text(join(fixture.payload, 'previous'), '{broken')
  const result = await packages.repairExpertTransaction(root, fixture.preserve)
  expect(result.readyToRestart).toBe(true)
  expect(result.unresolved.length).toBeGreaterThan(0)
  expect(result.repaired).not.toContain(fixture.target)
  const retained = (await readdir(join(root, 'experts'))).find(name => name.startsWith('.recovery-'))!
  expect(await readFile(join(root, 'experts', retained, 'previous'), 'utf8')).toBe('{broken')
})

async function publishedExpertRollback(external: boolean, operation: 'edit' | 'rename' | 'delete') {
  const fixture = await interruptOriginalMove(operation === 'delete', external)
  const recordPath = join(fixture.stage, 'transaction.json')
  const record = JSON.parse(await readFile(recordPath, 'utf8'))
  let target = fixture.target, directory = fixture.expert.directory!
  if (operation !== 'delete') {
    if (operation === 'rename') {
      await writeExpertFixture(join(fixture.payload, 'incoming'), { ...fixture.expert, id: 'research', name: 'Published' })
      record.manifest_after = await readFile(join(fixture.payload, 'incoming/EXPERT.json'), 'utf8')
      record.renamed_directory = 'research'
    }
    await rename(join(fixture.payload, 'incoming/EXPERT.json'), target)
    if (operation === 'rename') {
      directory = join(dirname(directory), 'research')
      await rename(fixture.expert.directory!, directory)
      target = join(directory, 'EXPERT.json')
    }
  }
  await writeFile(recordPath, JSON.stringify(record))
  await writeFile(fixture.config, record.before)
  return { ...fixture, record, target, directory, previous: join(fixture.payload, operation === 'delete' ? 'previous/EXPERT.json' : 'previous') }
}

it.each(([false, true] as const).flatMap(external => (['edit', 'rename', 'delete'] as const).flatMap(operation =>
  (['invalid', 'changed-id'] as const).map(damage => ({ external, operation, damage }))))) (
  'preserves a $damage original during uncommitted $operation recovery, external=$external', async ({ external, operation, damage }) => {
    const fixture = await publishedExpertRollback(external, operation)
    const damaged = damage === 'invalid' ? '{broken previous' : JSON.stringify({ ...JSON.parse(await readFile(fixture.previous, 'utf8')), id: 'unrelated' })
    await writeFile(fixture.previous, damaged)
    await expect(packages.initializeExpertPackages()).rejects.toThrow()
    expect(await readFile(join(fixture.stage, 'transaction.json'), 'utf8')).toBe(JSON.stringify(fixture.record))
    expect(await readFile(fixture.previous, 'utf8')).toBe(damaged)
    if (operation !== 'delete') expect(await readFile(fixture.target, 'utf8')).toBe(fixture.record.manifest_after)
    const result = await packages.repairExpertTransaction(root, fixture.preserve)
    expect(result.readyToRestart).toBe(true)
    expect(result.unresolved.length).toBeGreaterThan(0)
    await packages.initializeExpertPackages()
    const catalog = await packages.readExpertPackages(root)
    expect(catalog.map(item => item.id)).toEqual(operation === 'delete' ? [] : [operation === 'rename' ? 'research' : 'reader'])
    if (operation !== 'delete') {
      expect(await readFile(fixture.target, 'utf8')).toBe(fixture.record.manifest_after)
      expect(await readFile(join(fixture.directory, 'tools/query/report.txt'), 'utf8')).toBe('keep')
      expect(JSON.parse(await readFile(fixture.config, 'utf8'))).toEqual(operation === 'rename' ? withRecoveredLocation(fixture.record.before, 'reader', 'research') : JSON.parse(fixture.record.before))
      const retained = external ? result.repaired.find(item => item.startsWith('External recovery files retained: '))!.slice('External recovery files retained: '.length)
        : join(root, 'experts', (await readdir(join(root, 'experts'))).find(name => name.startsWith('.recovery-'))!)
      expect(await readFile(join(retained, 'previous'), 'utf8')).toBe(damaged)
    }
    const preserved = join(fixture.preservation, external ? 'external-payload' : '', operation === 'delete' ? 'previous/EXPERT.json' : 'previous')
    expect(await readFile(preserved, 'utf8')).toBe(damaged)
  })

it.each([false, true])('retains a damaged published manifest before restoring a valid original, external=%s', async external => {
  const fixture = await publishedExpertRollback(external, 'edit')
  const original = await readFile(fixture.previous, 'utf8')
  await writeFile(fixture.target, '{damaged published definition')
  await expect(packages.initializeExpertPackages()).rejects.toThrow('changed during recovery')
  const result = await packages.repairExpertTransaction(root, fixture.preserve)
  expect(result.readyToRestart).toBe(true)
  expect(await readFile(fixture.target, 'utf8')).toBe(original)
  expect(JSON.parse(await readFile(fixture.config, 'utf8'))).toEqual(JSON.parse(fixture.record.before))
  expect(await packages.findExpertPackage('reader')).toMatchObject({ name: 'reader' })
  const retained = result.repaired.find(item => item.startsWith('Expert manifest retained: '))!.slice('Expert manifest retained: '.length)
  expect(await readFile(retained, 'utf8')).toBe('{damaged published definition')
  if (external) expect(dirname(dirname(retained))).toBe(dirname(fixture.payload))
  expect(await readFile(join(fixture.directory, 'tools/query/report.txt'), 'utf8')).toBe('keep')
})

it.each([false, true])('does not overwrite or discard an independent ID conflict during rollback repair, external=%s', async external => {
  const fixture = await publishedExpertRollback(external, 'edit')
  const independent = join(dirname(fixture.directory), 'other')
  await writeExpertFixture(independent, { ...definition('reader'), name: 'Independent package' })
  const original = await readFile(fixture.previous, 'utf8'), independentManifest = await readFile(join(independent, 'EXPERT.json'), 'utf8')
  await expect(packages.initializeExpertPackages()).rejects.toThrow('Retained Expert ID is duplicated')
  expect(await readFile(fixture.previous, 'utf8')).toBe(original)
  expect(await readFile(fixture.target, 'utf8')).toBe(fixture.record.manifest_after)
  const result = await packages.repairExpertTransaction(root, fixture.preserve)
  expect(result.readyToRestart).toBe(true)
  expect(result.unresolved.join('\n')).toContain('Retained Expert ID is duplicated')
  expect(await readFile(join(independent, 'EXPERT.json'), 'utf8')).toBe(independentManifest)
  expect(await readFile(fixture.target, 'utf8')).toBe(fixture.record.manifest_after)
  expect(JSON.parse(await readFile(fixture.config, 'utf8'))).toEqual(JSON.parse(fixture.record.before))
  await packages.initializeExpertPackages()
})

it.each([false, true])('preserves a linked retained manifest without moving its target during repair, external=%s', async external => {
  const fixture = await publishedExpertRollback(external, 'edit')
  const outside = join(root, 'linked-original.json'), original = await readFile(fixture.previous, 'utf8')
  await rename(fixture.previous, outside)
  await symlink(outside, fixture.previous)
  await expect(packages.initializeExpertPackages()).rejects.toThrow('Invalid Expert package file')
  const result = await packages.repairExpertTransaction(root, fixture.preserve)
  expect(result.readyToRestart).toBe(true)
  expect(await readFile(outside, 'utf8')).toBe(original)
  expect(await readFile(fixture.target, 'utf8')).toBe(fixture.record.manifest_after)
  expect(JSON.parse(await readFile(fixture.config, 'utf8'))).toEqual(JSON.parse(fixture.record.before))
  expect(await packages.findExpertPackage('reader')).toMatchObject({ name: 'uncommitted' })
})

it.each(['retain', 'restore'] as const)('keeps uncommitted manual recovery retryable after %s fails', async failure => {
  const fixture = await publishedExpertRollback(true, 'edit')
  const original = await readFile(fixture.previous, 'utf8')
  await writeFile(fixture.target, '{damaged published definition')
  let failing = true
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, rename: async (from: string, to: string) => {
      if (failing && (failure === 'retain' ? from === fixture.target && basename(to).startsWith('retained-manifest-') : from === fixture.previous && to === fixture.target)) throw new Error('Recovery move failed')
      return actual.rename(from, to)
    } }
  })
  try {
    vi.resetModules(); packages = await import('./expertPackages')
    await expect(packages.repairExpertTransaction(root, fixture.preserve)).rejects.toThrow('Recovery move failed')
    expect(await packages.packageExists(fixture.stage)).toBe(true)
    expect(await readFile(fixture.previous, 'utf8')).toBe(original)
    expect(JSON.parse(await readFile(fixture.config, 'utf8'))).toEqual(JSON.parse(fixture.record.before))
    failing = false
    expect((await packages.repairExpertTransaction(root, fixture.preserve)).readyToRestart).toBe(true)
    expect(await packages.findExpertPackage('reader')).toMatchObject({ name: 'reader' })
    expect(await readFile(fixture.target, 'utf8')).toBe(original)
    const retained = join(dirname(fixture.payload), (await readdir(dirname(fixture.payload))).find(name => name.startsWith('.recovery-'))!)
    expect(await readFile(join(retained, (await readdir(retained)).find(name => name.startsWith('retained-manifest-'))!), 'utf8')).toBe('{damaged published definition')
  } finally { vi.doUnmock('node:fs/promises') }
})

it('keeps a failed original restore retryable and does not report success', async () => {
  const fixture = await interruptOriginalMove(false, false)
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, rename: async (from: string, to: string) => {
      if (from === join(fixture.payload, 'previous') && to === fixture.target) throw new Error('Restore write failed')
      return actual.rename(from, to)
    } }
  })
  try {
    vi.resetModules(); packages = await import('./expertPackages')
    await expect(packages.repairExpertTransaction(root, fixture.preserve)).rejects.toThrow('Restore write failed')
    expect(await packages.packageExists(fixture.stage)).toBe(true)
    expect(await packages.packageExists(fixture.target)).toBe(false)
    expect(await readFile(join(fixture.payload, 'previous'), 'utf8')).toContain('"name": "reader"')
  } finally { vi.doUnmock('node:fs/promises') }
})

it('edits display names independently and renames public IDs with their resources', async () => {
  const draft = definition('custom-expert-1')
  await packages.saveExpertPackage(draft, null, userSource())
  const [created] = await packages.readExpertPackages(root)
  expect(created.id).toBe(draft.id)
  await addResources(created.directory!)
  await packages.saveExpertPackage({ ...created, name: '资料研究' }, created)
  const display = await packages.findExpertPackage(created.id)
  expect(display.directory).toBe(created.directory)
  await packages.saveExpertPackage({ ...display, id: 'research' }, display)
  const renamed = join(root, 'experts/research')
  expect(await packages.findExpertPackage('research')).toMatchObject({ id: 'research', name: '资料研究', directory: renamed })
  await expect(packages.findExpertPackage(created.id)).rejects.toThrow('unavailable')
  expect(await readFile(join(renamed, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await packages.packageExists(created.directory!)).toBe(false)
  await packages.saveExpertPackage(draft, null, userSource())
  expect(await readdir(join(root, 'experts'))).toEqual(['custom-expert-1', 'research'])
})

it('allocates default names around damaged packages and unrelated entries', async () => {
  await text(join(root, 'experts/custom-expert-1/EXPERT.json'), '{broken')
  await text(join(root, 'experts/custom-expert-2/notes.txt'), 'Keep me')
  await text(join(root, 'experts/custom-expert-3'), 'Unrelated file')
  const name = await packages.nextExpertPackageName('user')
  expect(name).toBe('custom-expert-4')
  await packages.saveExpertPackage(definition(name), null, userSource())
  expect(await packages.nextExpertPackageName('user')).toBe('custom-expert-5')
  expect(await readFile(join(root, 'experts/custom-expert-2/notes.txt'), 'utf8')).toBe('Keep me')
})

it('allocates new names around case-insensitive IDs from another source', async () => {
  const library = join(root, 'external')
  await writeExpertFixture(join(library, 'other-folder'), definition('CUSTOM-EXPERT-1'))
  await packages.addExternalExpertDirectory(library)
  const id = await packages.nextExpertPackageName('user')
  expect(id).toBe('custom-expert-2')
  await packages.saveExpertPackage(definition(id), null, userSource())
  expect((await packages.findExpertPackage(id)).directory).toBe(join(root, 'experts', id))
})

it.runIf(process.platform === 'win32')('checks filesystem casing when allocating default names', async () => {
  await writeExpertFixture(join(root, 'experts/CUSTOM-EXPERT-1'), definition('research'))
  expect(await packages.nextExpertPackageName('user')).toBe('custom-expert-2')
})

it.each([false, true])('rejects occupied rename destinations without changing resources or identity, external=%s', async external => {
  const parent = join(root, external ? 'external' : 'experts')
  await writeExpertFixture(join(parent, 'reader'), definition('reader'))
  if (external) await packages.addExternalExpertDirectory(parent)
  const expert = await packages.findExpertPackage('reader')
  await addResources(expert.directory!)
  await text(join(parent, 'research/notes.txt'), 'Unrelated content')
  await expect(packages.saveExpertPackage({ ...expert, id: 'research', name: 'research' }, expert, userSource())).rejects.toThrow('directory already exists')
  expect(await packages.findExpertPackage('reader')).toMatchObject({ name: 'reader', directory: expert.directory })
  expect(await readFile(join(parent, 'research/notes.txt'), 'utf8')).toBe('Unrelated content')
  expect(await readFile(join(expert.directory!, 'tools/query/report.txt'), 'utf8')).toBe('keep')
})

it.each([
  { committed: false, id: 'research' }, { committed: true, id: 'research' },
  { committed: false, id: 'Reader' }, { committed: true, id: 'Reader' }
])('recovers an Expert ID rename to $id according to the durable commit, committed=$committed', async ({ committed, id }) => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const original = join(root, 'experts/reader'), destination = join(root, 'experts', id)
  await addResources(original)
  const stage = join(root, 'experts/.transaction'), config = join(root, 'config/experts.json')
  const before = await readFile(config, 'utf8'), next = JSON.parse(before)
  next.packages.find((item: { relative_path: string }) => item.relative_path === 'reader').relative_path = id
  const after = JSON.stringify({ ...next, revision: 'renamed', order: [expertKey('reader')] })
  await mkdir(join(stage, 'incoming'), { recursive: true })
  await rename(join(original, 'EXPERT.json'), join(stage, 'previous'))
  await writeExpertFixture(original, { ...definition('reader'), id })
  const manifest = await readFile(join(original, 'EXPERT.json'), 'utf8')
  await rename(original, destination)
  await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, original_id: 'reader', directory: 'reader', renamed_directory: id, hadPackage: true, remove: false,
    manifest_only: true, manifest_after: manifest, before, after }))
  if (committed) await writeFile(config, after)
  await packages.initializeExpertPackages()
  const expected = committed ? destination : original
  expect(await packages.findExpertPackage(committed ? id : 'reader')).toMatchObject({ id: committed ? id : 'reader', name: 'reader', directory: expected })
  expect(await readFile(join(expected, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await readdir(join(root, 'experts'))).not.toContain(committed ? 'reader' : id)
  expect(await packages.packageExists(stage)).toBe(false)
})

it.each([false, true])('retains a rename conflict when the old directory is recreated, then repairs without splitting resources, external=%s', async external => {
  const parent = join(root, external ? 'external' : 'experts'), original = join(parent, 'reader'), destination = join(parent, 'research')
  await writeExpertFixture(original, definition('reader'))
  if (external) await packages.addExternalExpertDirectory(parent)
  const expert = await packages.findExpertPackage('reader')
  await addResources(original)
  const config = join(root, 'config/experts.json'), before = await readFile(config, 'utf8'), manifest = await readFile(join(original, 'EXPERT.json'), 'utf8')
  await interceptWrites(async (path, commit) => {
    if (path === config) {
      await text(join(original, 'notes.txt'), 'Concurrent file')
      throw new Error('Commit failed')
    }
    await commit()
  })
  await expect(packages.saveExpertPackage({ ...expert, id: 'research', name: 'research' }, expert, userSource())).rejects.toThrow('Conflicting Expert rename directories')
  vi.doUnmock('./atomicJson'); vi.resetModules(); packages = await import('./expertPackages')
  const stage = join(root, 'experts/.transaction'), record = JSON.parse(await readFile(join(stage, 'transaction.json'), 'utf8'))
  const payload = external ? join(parent, `.anas-expert-${record.stageId}`) : stage
  expect(await readFile(join(payload, 'previous'), 'utf8')).toBe(manifest)
  expect(await packages.packageExists(join(original, 'EXPERT.json'))).toBe(false)
  expect(await readFile(join(destination, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  await expect(packages.initializeExpertPackages()).rejects.toThrow('Conflicting Expert rename directories')
  const result = await packages.repairExpertTransaction(root, async () => {
    const preserved = join(root, 'preserved'); await cp(stage, preserved, { recursive: true })
    if (external) await cp(payload, join(preserved, 'payload'), { recursive: true })
    return preserved
  })
  expect(result.readyToRestart).toBe(true)
  await packages.initializeExpertPackages()
  expect(await packages.readExpertPackages(root)).toMatchObject([{ id: 'research', name: 'research', directory: destination }])
  expect((await packages.listExpertRoots()).flatMap(item => item.errors)).toEqual([])
  expect(JSON.parse(await readFile(config, 'utf8'))).toEqual(withRecoveredLocation(before, 'reader', 'research'))
  expect(await readFile(join(original, 'notes.txt'), 'utf8')).toBe('Concurrent file')
  expect(await packages.packageExists(join(original, 'EXPERT.json'))).toBe(false)
  expect(await readFile(join(destination, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  const retained = external ? result.repaired.find(item => item.startsWith('External recovery files retained: '))!.slice('External recovery files retained: '.length)
    : join(root, 'experts', (await readdir(join(root, 'experts'))).find(name => name.startsWith('.recovery-'))!)
  expect(await readFile(join(retained, 'previous'), 'utf8')).toBe(manifest)
})

async function missingRenamedManifest(external: boolean, committed = true, id = 'research', operation: 'rename' | 'edit' | 'create' = 'rename') {
  const parent = join(root, external ? 'external' : 'experts'), original = join(parent, 'reader'), destination = join(parent, id)
  await writeExpertFixture(original, definition('reader'))
  if (external) await packages.addExternalExpertDirectory(parent)
  await addResources(original); const expert = await packages.findExpertPackage('reader')
  const stage = join(root, 'experts/.transaction'), config = join(root, 'config/experts.json'), before = await readFile(config, 'utf8')
  const next = JSON.parse(before)
  next.packages.find((item: { key: string }) => item.key === expert.key).relative_path = id
  const after = JSON.stringify({ ...next, revision: 'rename-commit', order: [expert.key] }), source = (await packages.readExpertSettings()).external_directories[0]
  const payload = external ? join(parent, '.anas-expert-rename-repair') : stage
  await mkdir(stage); await mkdir(join(payload, 'incoming'), { recursive: true })
  if (operation !== 'create') await rename(join(original, 'EXPERT.json'), join(payload, 'previous'))
  await writeExpertFixture(original, { ...expert, id, name: 'research', description: 'Published description' })
  const manifest = await readFile(join(original, 'EXPERT.json'), 'utf8')
  if (original !== destination) await rename(original, destination)
  await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, original_id: 'reader', directory: 'reader', ...(operation === 'rename' ? { renamed_directory: id } : {}), hadPackage: operation !== 'create',
    remove: false, manifest_only: operation !== 'create', manifest_after: manifest, before, after,
    ...(external ? { externalRootId: source.id, stageId: 'rename-repair' } : {}) }))
  const settings = committed ? after : JSON.stringify({ ...JSON.parse(before), disabled: [expertKey('reader')], revision: 'newer-settings' })
  await writeFile(config, settings)
  const target = join(destination, 'EXPERT.json')
  await rm(target)
  const preserve = async () => {
    const saved = join(root, 'preserved'); await cp(stage, saved, { recursive: true })
    if (external) await cp(payload, join(saved, 'payload'), { recursive: true })
    return saved
  }
  return { original, destination, stage, payload, target, config, settings, manifest, preserve }
}

it.each([
  [false, 'rename'], [true, 'rename'], [false, 'edit'], [true, 'edit'], [false, 'create'], [true, 'create']
] as const)('preserves and repairs a corrupted committed Expert %s / %s without restoring the old ID', async (external, operation) => {
  const id = operation === 'rename' ? 'research' : 'reader'
  const fixture = await missingRenamedManifest(external, true, id, operation)
  await text(fixture.target, '{broken published manifest')
  await expect(packages.initializeExpertPackages()).rejects.toThrow('Committed Expert package is invalid')
  expect(await packages.packageExists(join(fixture.stage, 'transaction.json'))).toBe(true)
  await expect(packages.repairExpertTransaction(root, async () => { throw new Error('Preservation failed') })).rejects.toThrow('Preservation failed')
  expect(await readFile(fixture.target, 'utf8')).toBe('{broken published manifest')
  const result = await packages.repairExpertTransaction(root, fixture.preserve)
  expect(result.readyToRestart).toBe(true)
  expect(result.unresolved).toEqual([])
  const retained = result.repaired.find(item => item.startsWith('Expert manifest retained: '))!.slice('Expert manifest retained: '.length)
  expect(await readFile(retained, 'utf8')).toBe('{broken published manifest')
  if (external) expect(dirname(dirname(retained))).toBe(dirname(fixture.payload))
  await packages.initializeExpertPackages()
  expect((await packages.findExpertPackage(id)).description).toBe('Published description')
  if (operation === 'rename') await expect(packages.findExpertPackage('reader')).rejects.toThrow('unavailable')
  expect(await readFile(fixture.target, 'utf8')).toBe(fixture.manifest)
  expect(await readFile(join(fixture.destination, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await readFile(fixture.config, 'utf8')).toBe(fixture.settings)
  expect(await readFile(retained, 'utf8')).toBe('{broken published manifest')
})

it.each([[false, false], [true, false], [false, true], [true, true]])('retains an independent conflicting Expert package during committed recovery, external=%s, damaged=%s', async (external, damaged) => {
  const fixture = await missingRenamedManifest(external)
  await text(fixture.target, damaged ? '{broken' : fixture.manifest)
  const neighbor = join(dirname(fixture.destination), 'independent')
  await writeExpertFixture(neighbor, { ...definition('research'), name: 'Independent package' })
  const before = await readFile(join(neighbor, 'EXPERT.json'), 'utf8')
  await expect(packages.initializeExpertPackages()).rejects.toThrow(damaged ? 'invalid' : 'duplicated')
  expect(await packages.packageExists(fixture.stage)).toBe(true)
  const result = await packages.repairExpertTransaction(root, fixture.preserve)
  expect(result.readyToRestart).toBe(true)
  expect(result.unresolved.length).toBeGreaterThan(0)
  expect(await readFile(join(neighbor, 'EXPERT.json'), 'utf8')).toBe(before)
  expect(await readFile(fixture.target, 'utf8')).toBe(damaged ? '{broken' : fixture.manifest)
  expect(await readFile(fixture.config, 'utf8')).toBe(fixture.settings)
  await packages.initializeExpertPackages()
  expect((await packages.readExpertPackages(root)).some(expert => expert.id === 'reader')).toBe(false)
  if (external) expect((await packages.readExpertSettings()).external_directories).toHaveLength(1)
})

it.each([false, true])('keeps valid post-publication Expert edits during recovery, external=%s', async external => {
  const fixture = await missingRenamedManifest(external)
  const later = JSON.stringify({ ...JSON.parse(fixture.manifest), name: 'Edited after publication', id: 'independent' })
  await text(fixture.target, later)
  await packages.initializeExpertPackages()
  expect(await readFile(fixture.target, 'utf8')).toBe(later)
  expect(await packages.packageExists(fixture.stage)).toBe(false)
  expect((await packages.findExpertPackage('independent')).name).toBe('Edited after publication')
  expect(await readFile(fixture.config, 'utf8')).toBe(fixture.settings)
})

it.each([
  [false, 'retain'], [true, 'retain'], [false, 'restore'], [true, 'restore'], [false, 'isolate'], [true, 'isolate']
] as const)('keeps committed Expert recovery retryable, external=%s, failure=%s', async (external, failure) => {
  const fixture = await missingRenamedManifest(external)
  await text(fixture.target, '{broken')
  let fail = true
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, rename: async (...args: Parameters<typeof actual.rename>) => {
      if (fail && (failure === 'retain' && args[0] === fixture.target || failure === 'isolate' && args[0] === fixture.stage)) throw new Error('Recovery move failed')
      return actual.rename(...args)
    } }
  })
  await interceptWrites(async (path, commit) => {
    if (fail && failure === 'restore' && path === fixture.target) throw new Error('Recovery write failed')
    await commit()
  })
  await expect(packages.repairExpertTransaction(root, fixture.preserve)).rejects.toThrow('Recovery')
  expect(await packages.packageExists(fixture.stage)).toBe(true)
  expect(await readFile(fixture.config, 'utf8')).toBe(fixture.settings)
  fail = false
  if (external && failure === 'isolate') await packages.initializeExpertPackages()
  else {
    await expect(packages.initializeExpertPackages()).rejects.toThrow()
    const result = await packages.repairExpertTransaction(root, fixture.preserve)
    expect(result.readyToRestart).toBe(true)
  }
  const parent = dirname(fixture.destination)
  const payload = join(parent, (await readdir(parent)).find(name => name.startsWith('.recovery-'))!)
  const retained = (await readdir(payload)).find(name => name.startsWith('retained-manifest-'))!
  expect(await readFile(join(payload, retained), 'utf8')).toBe('{broken')
  await packages.initializeExpertPackages()
  expect(await readFile(fixture.target, 'utf8')).toBe(fixture.manifest)
  expect(await readFile(join(payload, retained), 'utf8')).toBe('{broken')
})

it('keeps a valid external Expert and its source when retained recovery metadata cannot reconstruct the definition', async () => {
  const fixture = await missingRenamedManifest(true)
  await text(fixture.target, fixture.manifest)
  await text(join(fixture.payload, 'retained-manifest-fixture'), '{original damage')
  const recordPath = join(fixture.stage, 'transaction.json'), record = JSON.parse(await readFile(recordPath, 'utf8'))
  await text(recordPath, JSON.stringify({ ...record, manifest_after: '{broken record definition' }))
  await expect(packages.initializeExpertPackages()).rejects.toThrow('Preserved Expert manifests')
  const result = await packages.repairExpertTransaction(root, fixture.preserve)
  expect(result.readyToRestart).toBe(true)
  expect(await readFile(fixture.target, 'utf8')).toBe(fixture.manifest)
  expect(await readFile(fixture.config, 'utf8')).toBe(fixture.settings)
  const retained = result.repaired.find(item => item.startsWith('External recovery files retained: '))!.slice('External recovery files retained: '.length)
  expect(await readFile(join(retained, 'retained-manifest-fixture'), 'utf8')).toBe('{original damage')
  expect((await packages.findExpertPackage('research')).directory).toBe(fixture.destination)
})

it.each(['none', 'mkdir', 'retain', 'restore'] as const)('rebuilds a cleaned external Expert payload safely and allows retry after %s failure', async failure => {
  const fixture = await missingRenamedManifest(true)
  await text(fixture.target, '{broken after cleanup')
  await rm(fixture.payload, { recursive: true })
  const preserve = async () => {
    const retained = join(root, 'preserved'); await cp(fixture.stage, retained, { recursive: true }); return retained
  }
  let fail = failure !== 'none'
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual,
      mkdir: async (...args: Parameters<typeof actual.mkdir>) => {
        if (fail && failure === 'mkdir' && args[0] === fixture.payload) throw new Error('Recovery create failed')
        return actual.mkdir(...args)
      },
      rename: async (...args: Parameters<typeof actual.rename>) => {
        if (fail && failure === 'retain' && args[0] === fixture.target) throw new Error('Recovery move failed')
        return actual.rename(...args)
      }
    }
  })
  await interceptWrites(async (path, commit) => {
    if (fail && failure === 'restore' && path === fixture.target) throw new Error('Recovery write failed')
    await commit()
  })
  await expect(packages.initializeExpertPackages()).rejects.toThrow('invalid')
  if (fail) {
    await expect(packages.repairExpertTransaction(root, preserve)).rejects.toThrow('Recovery')
    expect(await packages.packageExists(fixture.stage)).toBe(true)
    expect(await readFile(fixture.config, 'utf8')).toBe(fixture.settings)
    if (failure !== 'restore') expect(await readFile(fixture.target, 'utf8')).toBe('{broken after cleanup')
    fail = false
  }
  const result = await packages.repairExpertTransaction(root, preserve)
  expect(result.readyToRestart).toBe(true)
  const payload = result.repaired.find(item => item.startsWith('External recovery files retained: '))!.slice('External recovery files retained: '.length)
  expect(dirname(payload)).toBe(dirname(fixture.payload))
  const retained = (await readdir(payload)).find(name => name.startsWith('retained-manifest-'))!
  expect(await readFile(join(payload, retained), 'utf8')).toBe('{broken after cleanup')
  await packages.initializeExpertPackages()
  expect(await readFile(fixture.target, 'utf8')).toBe(fixture.manifest)
  expect(await readFile(fixture.config, 'utf8')).toBe(fixture.settings)
  expect(await readFile(join(fixture.destination, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  expect((await packages.findExpertPackage('research')).id).toBe('research')
  expect(await packages.packageExists(fixture.original)).toBe(false)
})

it.each(['file', 'link'] as const)('does not reuse a cleaned Expert payload replaced with a %s', async replacement => {
  const fixture = await missingRenamedManifest(true)
  await text(fixture.target, '{broken after cleanup')
  await rm(fixture.payload, { recursive: true })
  const outside = join(root, 'unrelated')
  await mkdir(outside); await text(join(outside, 'keep.txt'), 'Unrelated data')
  if (replacement === 'file') await text(fixture.payload, 'Occupied payload')
  else await symlink(outside, fixture.payload, process.platform === 'win32' ? 'junction' : 'dir')
  await expect(packages.repairExpertTransaction(root, async () => {
    const retained = join(root, 'preserved'); await cp(fixture.stage, retained, { recursive: true }); return retained
  })).rejects.toThrow('destination changed')
  expect(await readFile(fixture.target, 'utf8')).toBe('{broken after cleanup')
  expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('Unrelated data')
  expect(await readdir(outside)).toEqual(['keep.txt'])
  expect(await packages.packageExists(fixture.stage)).toBe(true)
  expect(await readFile(fixture.config, 'utf8')).toBe(fixture.settings)
})

it('preserves a linked damaged Expert manifest without changing its external target', async () => {
  const fixture = await missingRenamedManifest(true)
  const outside = join(root, 'outside.json')
  await text(outside, '{outside contents')
  await symlink(outside, fixture.target)
  await expect(packages.initializeExpertPackages()).rejects.toThrow('invalid')
  const result = await packages.repairExpertTransaction(root, fixture.preserve)
  expect(result.readyToRestart).toBe(true)
  expect(await readFile(outside, 'utf8')).toBe('{outside contents')
  const retained = result.repaired.find(item => item.startsWith('Expert manifest retained: '))!.slice('Expert manifest retained: '.length)
  expect(await realpath(retained)).toBe(outside)
  expect(await readFile(fixture.target, 'utf8')).toBe(fixture.manifest)
})

it.each([false, true])('keeps known recovery directories outside Expert load, create and import capacity, external=%s', async external => {
  const fixture = await missingRenamedManifest(external)
  const parent = dirname(fixture.destination)
  await Promise.all(Array.from({ length: 2047 }, (_, index) => text(join(parent, `.ordinary-${index}`), 'count this entry')))
  await text(fixture.target, '{broken')
  await expect(packages.initializeExpertPackages()).rejects.toThrow('invalid')
  await packages.repairExpertTransaction(root, fixture.preserve)
  await packages.initializeExpertPackages()
  const source = (await packages.listExpertRoots()).find(item => item.path === parent)!
  expect(source.available).toBe(true)
  expect(source.expertIds).toContain('research')
  await expect(packages.saveExpertPackage(definition('overflow'), null, source)).rejects.toThrow('2048')
  await rm(join(parent, '.ordinary-0')); await rm(join(parent, '.ordinary-1'))
  await packages.saveExpertPackage(definition('created-after-repair'), null, source)
  const incoming = join(root, 'import-source')
  await writeExpertFixture(incoming, definition('imported-after-repair'))
  await packages.importExpertPackages([incoming], source)
  expect((await packages.listExpertRoots()).find(item => item.id === source.id)?.available).toBe(true)
  expect((await packages.readExpertPackages(root)).map(item => item.id)).toEqual(expect.arrayContaining(['research', 'created-after-repair', 'imported-after-repair']))
})

it('does not replace a missing committed Expert package with a manifest-only shell', async () => {
  const fixture = await missingRenamedManifest(false)
  await rename(fixture.destination, join(root, 'retained-resources'))
  await expect(packages.initializeExpertPackages()).rejects.toThrow('missing')
  const result = await packages.repairExpertTransaction(root, fixture.preserve)
  expect(result.unresolved.length).toBeGreaterThan(0)
  expect(await packages.packageExists(fixture.destination)).toBe(false)
  expect(await packages.packageExists(fixture.original)).toBe(false)
  expect(await readFile(fixture.config, 'utf8')).toBe(fixture.settings)
  expect(await readFile(join(root, 'retained-resources/tools/query/report.txt'), 'utf8')).toBe('keep')
})

it.each([
  [false, true, 'research'], [true, true, 'research'], [false, false, 'research'], [true, false, 'research'],
  [false, true, 'Reader'], [true, true, 'Reader'], [false, false, 'Reader'], [true, false, 'Reader']
] as const)(
  'salvages a missing manifest beside renamed resources, external=%s, committed=%s, id=%s', async (external, committed, id) => {
    const fixture = await missingRenamedManifest(external, committed, id)
    await expect(packages.initializeExpertPackages()).rejects.toThrow()
    await expect(packages.repairExpertTransaction(root, async () => { throw new Error('Preservation failed') })).rejects.toThrow('Preservation failed')
    expect(await packages.packageExists(fixture.target)).toBe(false)
    const result = await packages.repairExpertTransaction(root, fixture.preserve)
    expect(result.unresolved).toEqual([])
    expect(result.repaired).toContain(fixture.target)
    await packages.initializeExpertPackages()
    expect(await packages.findExpertPackage(committed ? id : 'reader')).toMatchObject({ name: committed ? 'research' : 'reader', directory: fixture.destination,
      description: committed ? 'Published description' : 'Private resources', enabled: committed })
    expect(JSON.parse(await readFile(fixture.config, 'utf8'))).toEqual(!committed && id.toLowerCase() !== 'reader' ? withRecoveredLocation(fixture.settings, 'reader', id) : JSON.parse(fixture.settings))
    expect(await readFile(join(fixture.destination, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    expect(await readdir(dirname(fixture.original))).not.toContain('reader')
    expect(await packages.packageExists(fixture.stage)).toBe(false)
    if (committed) expect(await readFile(fixture.target, 'utf8')).toBe(fixture.manifest)
  }
)

it('keeps a failed committed-manifest restore retryable', async () => {
  const fixture = await missingRenamedManifest(false)
  await interceptWrites(async (path, commit) => {
    if (path === fixture.target) throw new Error('Restore write failed')
    await commit()
  })
  await expect(packages.repairExpertTransaction(root, fixture.preserve)).rejects.toThrow('Restore write failed')
  expect(await packages.packageExists(fixture.stage)).toBe(true)
  expect(await packages.packageExists(fixture.target)).toBe(false)
  expect(JSON.parse(await readFile(join(fixture.payload, 'previous'), 'utf8')).id).toBe('reader')
  vi.doUnmock('./atomicJson'); vi.resetModules(); packages = await import('./expertPackages')
  expect((await packages.repairExpertTransaction(root, fixture.preserve)).unresolved).toEqual([])
  expect(await readFile(fixture.target, 'utf8')).toBe(fixture.manifest)
})

it('does not replace a manifest created while a repair write is being prepared', async () => {
  const fixture = await missingRenamedManifest(false)
  const replacement = JSON.stringify({ ...JSON.parse(fixture.manifest), id: 'another-expert', description: 'Concurrent definition' })
  await interceptWrites(async (path, commit) => {
    if (path === fixture.target) await writeFile(path, replacement)
    await commit()
  })
  await expect(packages.repairExpertTransaction(root, fixture.preserve)).rejects.toThrow('Expert recovery destination changed')
  expect(await readFile(fixture.target, 'utf8')).toBe(replacement)
  expect(await packages.packageExists(join(fixture.payload, 'previous'))).toBe(true)
  expect(await packages.packageExists(fixture.stage)).toBe(true)
})

it('discards an unpublished rename even if management settings changed before restart', async () => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const stage = join(root, 'experts/.transaction'), config = join(root, 'config/experts.json')
  const before = await readFile(config, 'utf8')
  await writeExpertFixture(join(stage, 'incoming'), { ...definition('reader'), name: 'research' })
  await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, original_id: 'reader', directory: 'reader', renamed_directory: 'research', hadPackage: true, remove: false,
    manifest_only: true, manifest_after: await readFile(join(stage, 'incoming/EXPERT.json'), 'utf8'), before, after: 'uncommitted marker' }))
  const changed = JSON.stringify({ ...JSON.parse(before), disabled: [expertKey('reader')] })
  await writeFile(config, changed)
  await packages.initializeExpertPackages()
  expect(await packages.findExpertPackage('reader')).toMatchObject({ name: 'reader', enabled: false, directory: join(root, 'experts/reader') })
  expect(await readFile(config, 'utf8')).toBe(changed)
  expect(await packages.packageExists(stage)).toBe(false)
})

it('imports by public ID independently of display name and source directory', async () => {
  const source = join(root, 'source/portable'), occupied = join(root, 'experts/internal-reader')
  await writeExpertFixture(source, { ...definition('internal-reader'), name: 'research' })
  await addResources(source)
  await mkdir(occupied)
  await text(join(occupied, 'keep.txt'), 'Unrelated directory')
  await expect(packages.importExpertPackages([source], userSource())).rejects.toThrow('directory already exists')
  expect(await readFile(join(occupied, 'keep.txt'), 'utf8')).toBe('Unrelated directory')
  await rename(occupied, join(root, 'retained'))
  await packages.importExpertPackages([source], userSource())
  expect(await packages.findExpertPackage('internal-reader')).toMatchObject({ name: 'research', directory: occupied })
  expect(await readFile(join(occupied, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await readdir(join(root, 'experts'))).toEqual(['internal-reader'])
})

it('rolls back a failed creation with a generated identity and supports a fresh retry', async () => {
  const draft = definition('research')
  const before = await readFile(join(root, 'config/experts.json'), 'utf8')
  let fail = true
  await interceptWrites(async (path, commit) => {
    if (fail && path === join(root, 'config/experts.json')) { fail = false; throw new Error('Injected commit failure') }
    await commit()
  })
  await expect(packages.saveExpertPackage(draft, null, userSource())).rejects.toThrow('Injected commit failure')
  expect(await readdir(join(root, 'experts'))).toEqual([])
  expect(await readFile(join(root, 'config/experts.json'), 'utf8')).toBe(before)
  await packages.saveExpertPackage(draft, null, userSource())
  expect(await packages.readExpertPackages(root)).toMatchObject([{ name: 'research', directory: join(root, 'experts/research') }])
})

it('stores definitions and resources separately from host switches and order', async () => {
  await text(join(root, 'config/settings.json'), '{"version":0,"keep":true}')
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  await packages.saveExpertPackage(definition('writer'), null, userSource())
  const expert = await packages.findExpertPackage('reader')
  await addResources(expert.directory!)
  await packages.saveExpertPackage({ ...expert, name: 'research', enabled: false,
    skillDirectories: [directoryReference(join(root, 'extra-skills'))], toolDirectories: [], capabilities: { ...expert.capabilities, customTools: { ...expert.capabilities.customTools } } }, expert, userSource())
  await packages.moveExpertPackage('writer', -1)
  expect((await packages.readExpertPackages(root)).map(item => item.id)).toEqual(['writer', 'reader'])
  expert.directory = (await packages.findExpertPackage('reader')).directory
  const manifest = JSON.parse(await readFile(join(expert.directory!, 'EXPERT.json'), 'utf8'))
  expect(manifest).toMatchObject({ version: 0, id: 'reader', name: 'research' })
  expect(manifest).not.toHaveProperty('skill_directories')
  expect(manifest).not.toHaveProperty('capabilities')
  const configured = await packages.findExpertPackage('reader')
  expect(configured.skillDirectories?.[0].path).toBe(join(root, 'extra-skills'))
  expect(manifest).not.toHaveProperty('enabled'); expect(manifest).not.toHaveProperty('directory'); expect(manifest).not.toHaveProperty('loadId')
  expect(JSON.parse(await readFile(join(root, 'config/experts.json'), 'utf8'))).toMatchObject({ disabled: [expertKey('reader')], order: [expertKey('writer'), expertKey('reader')] })
  expect(await readFile(join(expert.directory!, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  expect(await readFile(join(root, 'config/settings.json'), 'utf8')).toBe('{"version":0,"keep":true}')
  expect(await readdir(join(root, 'experts'))).not.toContain('.transaction')
})

it('enables package resources and freezes the registered sources across a public ID rename', async () => {
  const directory = join(root, 'experts/reader')
  await writeExpertFixture(directory, { ...definition('reader'), capabilities: { ...defaultCapabilities,
    skills: { ...defaultCapabilities.skills },
    customTools: { ...defaultCapabilities.customTools } } })
  await addResources(directory)
  let expert = await packages.findExpertPackage('reader')
  const source = () => ({ id: expert.key!, directories: [], packageSource: expert.packageSkillSource! })
  const before = await skills.listSkillSnapshot({ expertSources: [source()] })
  const owned = before.skills.filter(item => item.source === 'expert')
  expect(owned).toHaveLength(1)
  expect(expert.capabilities.skills).not.toHaveProperty('package')
  expect((await skills.listSkillSnapshot()).skills.some(item => item.source === 'expert')).toBe(false)
  expect(resolveSkillSelection({ ...expert.capabilities.skills, mode: 'off' }, owned, false, false, true).entries[0].model).toBe(true)
  expert = await packages.saveExpertPackage({ ...expert, id: 'renamed' }, expert)
  expect((await skills.listSkillSnapshot({ expertSources: [source()] })).skills.filter(item => item.source === 'expert').map(item => item.id)).toEqual(owned.map(item => item.id))
  const ownTools = (await tools.listToolSnapshot({ expertSources: [await toolSource(expert.id)] })).tools.filter(tool => tool.source === 'expert')
  expect(ownTools).toHaveLength(1)
  expect(expert.capabilities.customTools).not.toHaveProperty('package')
  expect(resolveToolSelection({ ...expert.capabilities.customTools, mode: 'off' }, ownTools, false, true, true).entries).toEqual([ownTools[0].id])
  expect((await tools.listToolSnapshot()).tools.some(item => item.source === 'expert')).toBe(false)
  await expect(tools.withToolPackageDirectory(ownTools[0].definition!, path => Promise.resolve(path))).resolves.toBe(join(expert.directory!, 'tools/query'))
  const frozen = { capabilities: emptyExpertCapabilities(), customTools: [], codingMode: false, expertSkillSources: [source()] }
  const stored = serializeRunConfiguration(frozen)
  expect(stored.expert_skill_sources?.[0]).toMatchObject({ key: expert.key, sources: [], package_source: { key: expert.packageSkillSource!.id } })
  expect(parseRunConfiguration(stored)).toEqual(frozen)
})

it('imports independent copies, preserves identity, and rejects a conflicting batch before publishing', async () => {
  const source = join(root, 'source/reader')
  await writeExpertFixture(source, definition('reader')); await addResources(source)
  await packages.importExpertPackages([source], userSource())
  const imported = await packages.findExpertPackage('reader')
  await text(join(source, 'tools/query/report.txt'), 'changed source')
  expect(await readFile(join(imported.directory!, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  const second = join(root, 'source/other')
  await writeExpertFixture(second, { ...definition('reader'), name: 'Other display name' })
  await expect(packages.importExpertPackages([second], userSource())).rejects.toThrow(/already exists|unique/)
  expect(await readdir(join(root, 'experts'))).toEqual(['reader'])
})

it('copies linked source contents without depending on the original files', async () => {
  const source = join(root, 'source/reader'), linked = join(root, 'actual-skills')
  await writeExpertFixture(source, definition('reader')); await mkdir(linked)
  await text(join(linked, 'guide/SKILL.md'), '---\nname: guide\ndescription: Linked guide\n---\nKeep me\n')
  await symlink(linked, join(source, 'skills'), process.platform === 'win32' ? 'junction' : 'dir')
  await packages.importExpertPackages([source], userSource())
  await rm(linked, { recursive: true })
  expect(await readFile(join(root, 'experts/reader/skills/guide/SKILL.md'), 'utf8')).toContain('Keep me')
})

it('keeps external references removable without deleting packages and retains offline switches', async () => {
  const external = join(root, 'external')
  await writeExpertFixture(join(external, 'reader'), definition('reader'))
  await packages.addExternalExpertDirectory(external)
  const expert = await packages.findExpertPackage('reader')
  await packages.saveExpertPackage({ ...expert, enabled: false }, expert, userSource())
  await rename(external, `${external}-offline`)
  await packages.saveExpertPackage(definition('writer'), null, userSource())
  expect((await packages.readExpertSettings()).disabled).toContain(expert.key)
  await rename(`${external}-offline`, external)
  expect((await packages.findExpertPackage('reader')).enabled).toBe(false)
  const externalRoot = (await packages.listExpertRoots()).find(item => item.kind === 'external')!
  await packages.updateExternalExpertDirectory(externalRoot.id, { remove: true })
  expect(await readFile(join(external, 'reader/EXPERT.json'), 'utf8')).toContain('reader')
  expect((await packages.readExpertPackages(root)).map(item => item.id)).toEqual(['writer'])
})

it('validates names, paths and duplicates before touching the package or host configuration', async () => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const expected = await packages.findExpertPackage('reader')
  const path = join(root, 'experts/reader/EXPERT.json'), before = await readFile(path, 'utf8')
  for (const change of [{ id: 'bad id' }, { skillDirectories: [directoryReference('relative')] }, { toolDirectories: [directoryReference('relative')] }]) {
    await expect(packages.saveExpertPackage({ ...definition('reader'), ...change }, expected, userSource())).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe(before)
  }
  await expect(packages.saveExpertPackage({ ...definition('reader'), name: 'Other display name' }, null, userSource())).rejects.toThrow(/already exists/)
  expect(await readdir(join(root, 'experts'))).toEqual(['reader'])
})

it('checks file revisions and identities and keeps working tools protected during package edits', async () => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const expert = await packages.findExpertPackage('reader'); await addResources(expert.directory!)
  const preview = await files.readExpertFile(expert.id, 'EXPERT.json')
  await expect(files.saveExpertFile(expert.id, 'EXPERT.json', { revision: preview.revision!, resolvedPath: preview.resolvedPath, content: preview.content!.replace('"reader"', '"other"') })).rejects.toThrow(/ID/)
  const tool = (await tools.listToolSnapshot({ expertSources: [await toolSource(expert.id)] })).tools.find(item => item.source === 'expert')!
  await tools.withToolPackageDirectory(tool.definition!, async () => {
    await expect(packages.deleteExpertPackage(expert.id, expert)).rejects.toThrow()
    await expect(packages.saveExpertPackage({ ...expert, name: 'renamed' }, expert, userSource())).rejects.toThrow()
  })
  await packages.deleteExpertPackage(expert.id, expert)
  expect(await readdir(join(root, 'experts'))).toEqual([])
})

it('reports damaged packages without hiding independent valid packages or modifying source files', async () => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const invalid = join(root, 'experts/broken/EXPERT.json'); await text(invalid, '{broken')
  expect((await packages.readExpertPackages(root)).map(item => item.id)).toEqual(['reader'])
  expect((await packages.listExpertRoots())[0].errors).toEqual([expect.objectContaining({ path: dirname(invalid) })])
  expect(await readFile(invalid, 'utf8')).toBe('{broken')
  expect(dataCleanupDisposition('experts/broken/EXPERT.json')).toBe('keep')
  expect(dataCleanupDisposition('config/experts.json')).toBe('keep')
})

it('uses empty defaults for absent management settings without rewriting during read', async () => {
  await rm(join(root, 'config/experts.json'))
  expect(await packages.readExpertSettings()).toMatchObject({ version: 0, order: [], disabled: [], external_directories: [] })
  await expect(readFile(join(root, 'config/experts.json'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rolls a package edit back if the host settings commit fails', async () => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const expected = await packages.findExpertPackage('reader')
  const path = join(root, 'experts/reader/EXPERT.json'), before = await readFile(path, 'utf8')
  vi.doMock('./atomicJson', async () => {
    const actual = await vi.importActual<typeof import('./atomicJson')>('./atomicJson')
    return { ...actual, writeJsonFileAtomic: async (path: string, value: unknown, beforeReplace?: () => Promise<void>) => {
      if (path === join(root, 'config/experts.json')) throw new Error('Injected commit failure')
      return actual.writeJsonFileAtomic(path, value, beforeReplace)
    } }
  })
  vi.resetModules()
  const failing = await import('./expertPackages')
  await expect(failing.saveExpertPackage({ ...definition('reader'), name: 'changed' }, expected, userSource())).rejects.toThrow('Injected commit failure')
  expect(await readFile(path, 'utf8')).toBe(before)
  expect(await readdir(join(root, 'experts'))).toEqual(['reader'])
})

it('recovers an interrupted replacement before returning the catalog', async () => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const stage = join(root, 'experts/.transaction'), target = join(root, 'experts/reader')
  const before = await readFile(join(root, 'config/experts.json'), 'utf8')
  await mkdir(stage)
  await rename(join(target, 'EXPERT.json'), join(stage, 'previous'))
  await mkdir(join(stage, 'incoming'))
  await writeExpertFixture(target, { ...definition('reader'), name: 'uncommitted' })
  await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, original_id: 'reader', directory: 'reader', hadPackage: true, remove: false,
    manifest_only: true, manifest_after: await readFile(join(target, 'EXPERT.json'), 'utf8'), before, after: 'uncommitted marker' }))
  expect((await packages.readExpertPackages(root))[0].name).toBe('reader')
  expect(await readdir(join(root, 'experts'))).toEqual(['reader'])
})

it.each([false, true])('preserves concurrent skill and tool edits when a manifest save fails=%s', async fail => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const expert = await packages.findExpertPackage('reader')
  await addResources(expert.directory!)
  await interceptWrites(async (path, commit) => {
    if (fail && path === join(root, 'config/experts.json')) throw new Error('Injected commit failure')
    await commit()
    if (path === join(root, 'experts/.transaction/incoming/EXPERT.json')) {
      await text(join(expert.directory!, 'skills/local-guide/SKILL.md'), 'Latest skill instructions')
      await text(join(expert.directory!, 'tools/query/report.txt'), 'Latest program output')
    }
  })
  const save = packages.saveExpertPackage({ ...expert, name: 'renamed' }, expert, userSource())
  if (fail) await expect(save).rejects.toThrow('Injected commit failure')
  else await save
  expert.directory = (await packages.findExpertPackage('reader')).directory
  expect((await packages.findExpertPackage('reader')).name).toBe(fail ? 'reader' : 'renamed')
  expect(await readFile(join(expert.directory!, 'skills/local-guide/SKILL.md'), 'utf8')).toBe('Latest skill instructions')
  expect(await readFile(join(expert.directory!, 'tools/query/report.txt'), 'utf8')).toBe('Latest program output')
})

it('rejects stale definitions, stale switches and deleted drafts without overwriting newer state', async () => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const draft = await packages.findExpertPackage('reader')
  await writeExpertFixture(draft.directory!, { ...draft, description: 'Externally updated' })
  await expect(packages.saveExpertPackage({ ...draft, name: 'renamed' }, draft, userSource())).rejects.toThrow(/changed; refresh/)
  expect((await packages.findExpertPackage('reader')).description).toBe('Externally updated')
  const current = await packages.findExpertPackage('reader')
  await packages.saveExpertPackage({ ...current, enabled: false }, current, userSource())
  await expect(packages.saveExpertPackage({ ...current, name: 'renamed' }, current, userSource())).rejects.toThrow(/changed; refresh/)
  await packages.deleteExpertPackage('reader', await packages.findExpertPackage('reader'))
  await expect(packages.saveExpertPackage(draft, draft, userSource())).rejects.toThrow(/changed; refresh/)
  expect(await packages.readExpertPackages(root)).toEqual([])
})

it.each(['prepared', 'replaced'])('repairs an offline external transaction after %s without deleting source files', async phase => {
  await packages.saveExpertPackage(definition('local'), null, userSource())
  const external = join(root, 'external'), source = join(external, 'reader')
  await writeExpertFixture(source, definition('reader')); await addResources(source)
  await packages.addExternalExpertDirectory(external)
  const expert = await packages.findExpertPackage('reader')
  await interceptWrites(async (path, commit) => {
    if (phase === 'replaced' && path === join(root, 'config/experts.json')) {
      await rename(external, `${external}-offline`)
      throw new Error('Volume disconnected')
    }
    await commit()
    if (phase === 'prepared' && path === join(root, 'experts/.transaction/transaction.json')) await rename(external, `${external}-offline`)
  })
  await expect(packages.saveExpertPackage({ ...expert, id: 'changed', name: 'changed' }, expert, userSource())).rejects.toThrow()
  vi.doUnmock('./atomicJson'); vi.resetModules(); packages = await import('./expertPackages')
  await expect(packages.initializeExpertPackages()).rejects.toThrow()
  const stage = join(root, 'experts/.transaction')
  const before = await readFile(join(stage, 'transaction.json'), 'utf8')
  await expect(packages.repairExpertTransaction(root, async () => { throw new Error('Preservation failed') })).rejects.toThrow('Preservation failed')
  expect(await readFile(join(stage, 'transaction.json'), 'utf8')).toBe(before)
  const preservation = join(root, 'preserved')
  const result = await packages.repairExpertTransaction(root, async () => { await cp(stage, preservation, { recursive: true }); return preservation })
  expect(result.readyToRestart).toBe(true)
  expect(result.unresolved.join('\n')).toContain(external)
  expect(await readFile(join(preservation, 'transaction.json'), 'utf8')).toBe(before)
  await packages.initializeExpertPackages()
  expect((await packages.readExpertPackages(root)).map(item => item.id)).toEqual(['local'])
  expect((await packages.readExpertSettings()).external_directories).toEqual([])
  await rename(`${external}-offline`, external)
  expect(await readFile(join(phase === 'replaced' ? join(external, 'changed') : source, 'tools/query/report.txt'), 'utf8')).toBe('keep')
  if (phase === 'replaced') {
    const payload = (await readdir(external)).find(name => name.startsWith('.anas-expert-'))!
    expect(await readFile(join(external, payload, 'previous'), 'utf8')).toContain('"name": "reader"')
  }
})

it('preserves a conflicting manifest and recovery material before allowing startup again', async () => {
  await packages.saveExpertPackage(definition('reader'), null, userSource())
  const expert = await packages.findExpertPackage('reader')
  await interceptWrites(async (path, commit) => {
    if (path === join(root, 'config/experts.json')) {
      const manifest = join(root, 'experts/reader/EXPERT.json')
      await text(manifest, JSON.stringify({ version: 0, ...JSON.parse(await readFile(manifest, 'utf8')), description: 'Concurrent change after replacement' }))
      throw new Error('Commit failed')
    }
    await commit()
  })
  await expect(packages.saveExpertPackage({ ...expert, name: 'changed' }, expert, userSource())).rejects.toThrow(/changed during recovery/)
  vi.doUnmock('./atomicJson'); vi.resetModules(); packages = await import('./expertPackages')
  const result = await packages.repairExpertTransaction(root, async () => 'preserved-fixture')
  expect(result.readyToRestart).toBe(true)
  expect((await packages.findExpertPackage('reader')).description).toBe('Concurrent change after replacement')
  const retained = (await readdir(join(root, 'experts'))).find(name => name.startsWith('.recovery-'))!
  expect(await readFile(join(root, 'experts', retained, 'previous'), 'utf8')).toContain('"name": "reader"')
})

async function toolSource(id: string) {
  const expert = await packages.findExpertPackage(id)
  return { id: expert.key!, directories: expert.toolDirectories ?? [], packageSource: expert.packageToolSource }
}
