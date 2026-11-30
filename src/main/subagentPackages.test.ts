import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultCapabilities, parseCapabilities, resolvePluginCapabilities, resolveSkillSelection, serializeCapabilities } from '@shared/agentCapabilities'
import { customToolDefaults, serializeCustomTool } from '@shared/customTools'
import { resolveToolSelection } from '@shared/toolPackages'
import type { RawSubagentConfig } from './config/rawAppConfig'

vi.mock('electron', () => ({ shell: { trashItem: vi.fn() } }))
vi.mock('./projectStore', () => ({ getProject: vi.fn() }))
let root: string
let bundled: string
let packages: typeof import('./subagentPackages')
let files: typeof import('./subagentPackageFiles')
let tools: typeof import('./toolsStore')
let skills: typeof import('./skillsStore')
async function text(path: string, value: string) { await mkdir(dirname(path), { recursive: true }); await writeFile(path, value) }
const agentDefinition = (name: string): RawSubagentConfig => ({ id: name, name, description: 'Own resources.', enabled: true,
  system_prompt: 'Complete work.', capabilities: serializeCapabilities(defaultCapabilities) })
async function addAgent(name: string) {
  await packages.writeSubagentPackages([...(await packages.readSubagentPackages(root)), agentDefinition(name)], undefined, 'user')
  return (await packages.findSubagentPackage(name)).directory!
}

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
  await expect(packages.writeSubagentPackages([...existing, agentDefinition('new-agent')], existing, source.id)).rejects.toThrow('unavailable')
  await expect(packages.importSubagentPackages([join(root, 'incoming')], source.id)).rejects.toThrow('unavailable')
  expect(await readdir(destination)).toEqual([])
  expect(await readdir(join(root, 'subagents'))).toEqual([])
  expect(await readFile(join(root, 'config/subagents.json'), 'utf8')).toBe(before)
  await expect(packages.readSubagentPackages(root)).resolves.toEqual(existing)
  await rename(redirected, `${redirected}-link`)
  await rename(`${redirected}-original`, redirected)
  await packages.initializeSubagentPackages()
  await packages.writeSubagentPackages([...existing, agentDefinition('new-agent')], existing, source.id)
  expect((await packages.findSubagentPackage('new-agent')).directory).toBe(join(library, 'new-agent'))
})

it('does not make a full external Agent directory unavailable by creating one more package', async () => {
  const library = join(root, 'full-library')
  await mkdir(library)
  await packages.addExternalSubagentDirectory(library)
  const source = (await packages.listSubagentRoots()).find(item => item.path === library)!
  const existing = await packages.readSubagentPackages(root)
  await Promise.all(Array.from({ length: 2048 }, (_, index) => writeFile(join(library, `entry-${index}`), '')))
  await expect(packages.writeSubagentPackages([...existing, agentDefinition('overflow')], existing, source.id)).rejects.toThrow('2048')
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
  await packages.writeSubagentPackages([...current, agentDefinition('external-new')], current, source.id)
  expect((await packages.findSubagentPackage('external-new')).directory).toBe(join(library, 'external-new'))
  expect(await packages.packageExists(join(root, 'subagents/external-new'))).toBe(false)
  await packages.writeSubagentDefinition(join(root, 'import-source'), agentDefinition('imported-new'))
  await packages.importSubagentPackages([join(root, 'import-source')], source.id)
  expect((await packages.findSubagentPackage('imported-new')).directory).toBe(join(library, 'imported-new'))
  const next = [...await packages.readSubagentPackages(root), agentDefinition('missing-target')]
  await expect(packages.writeSubagentPackages(next)).rejects.toThrow('Select an editable')
  await expect(packages.writeSubagentPackages(next, undefined, 'system')).rejects.toThrow('Select an editable')
  await packages.updateExternalSubagentDirectory(source.id, { remove: true })
  await expect(packages.writeSubagentPackages([...await packages.readSubagentPackages(root), agentDefinition('removed-target')], undefined, source.id)).rejects.toThrow('Select an editable')
})

it('rolls back a new external subagent if the catalog commit fails and allows retry', async () => {
  const library = join(root, 'create-library')
  await mkdir(library)
  await packages.addExternalSubagentDirectory(library)
  const source = (await packages.listSubagentRoots()).find(item => item.path === library)!
  const current = await packages.readSubagentPackages(root)
  const atomic = await import('./atomicJson')
  vi.doMock('./atomicJson', () => ({ ...atomic, writeJsonFileAtomic: async (...args: Parameters<typeof atomic.writeJsonFileAtomic>) => {
    if (args[0] === join(root, 'config/subagents.json')) throw new Error('Commit failed')
    await atomic.writeJsonFileAtomic(...args)
  } }))
  vi.resetModules(); packages = await import('./subagentPackages')
  await expect(packages.writeSubagentPackages([...current, agentDefinition('external-new')], current, source.id)).rejects.toThrow('Commit failed')
  expect(await readdir(library)).toEqual([])
  expect(await packages.packageExists(join(root, 'subagents/external-new'))).toBe(false)
  vi.doUnmock('./atomicJson'); vi.resetModules(); packages = await import('./subagentPackages')
  await packages.writeSubagentPackages([...current, agentDefinition('external-new')], current, source.id)
  expect((await packages.findSubagentPackage('external-new')).directory).toBe(join(library, 'external-new'))
})
async function addResources(directory: string) {
  await text(join(directory, 'skills/local-guide/SKILL.md'), '---\nname: local-guide\ndescription: Private guide.\n---\nRead the local report.\n')
  await text(join(directory, 'tools/query/TOOL.json'), JSON.stringify(serializeCustomTool({ ...customToolDefaults,
    id: 'query', name: 'query_local', description: 'Query local reports.', inputSchema: { type: 'object' } })))
  await text(join(directory, 'tools/query/report.txt'), 'keep')
}

beforeEach(async () => {
  vi.resetModules()
  root = await realpath(await mkdtemp(join(tmpdir(), 'anas-agent-packages-')))
  bundled = join(root, 'bundled')
  await cp(resolve('data/config'), join(bundled, 'config'), { recursive: true })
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

  it.each([false, true])('rejects occupied rename destinations and preserves both packages, external=%s', async external => {
    const parent = join(root, external ? 'external' : 'subagents')
    await packages.writeSubagentDefinition(join(parent, 'reporter'), agentDefinition('reporter'))
    if (external) await packages.addExternalSubagentDirectory(parent)
    await addResources(join(parent, 'reporter'))
    if (!external) await packages.writeSubagentDefinition(join(parent, 'research'), agentDefinition('other'))
    await text(join(parent, 'research/notes.txt'), 'Unrelated content')
    const values = await packages.readSubagentPackages(root)
    await expect(packages.writeSubagentPackages(values.map(agent => agent.id === 'reporter' ? { ...agent, name: 'research' } : agent), values, 'user')).rejects.toThrow('directory already exists')
    expect(await packages.findSubagentPackage('reporter')).toMatchObject({ name: 'reporter', directory: join(parent, 'reporter') })
    expect(await readFile(join(parent, 'research/notes.txt'), 'utf8')).toBe('Unrelated content')
    expect(await readFile(join(parent, 'reporter/tools/query/report.txt'), 'utf8')).toBe('keep')
  })

  it('rolls back a renamed package when its configuration commit fails and supports retry', async () => {
    const original = await addAgent('reporter')
    await addResources(original)
    const values = await packages.readSubagentPackages(root)
    const next = values.map(agent => agent.id === 'reporter' ? { ...agent, name: 'research' } : agent)
    const atomic = await import('./atomicJson')
    vi.doMock('./atomicJson', () => ({ ...atomic, writeJsonFileAtomic: async (...args: Parameters<typeof atomic.writeJsonFileAtomic>) => {
      if (args[0] === join(root, 'config/subagents.json')) throw new Error('Commit failed')
      await atomic.writeJsonFileAtomic(...args)
    } }))
    vi.resetModules(); packages = await import('./subagentPackages')
    await expect(packages.writeSubagentPackages(next, values, 'user')).rejects.toThrow('Commit failed')
    expect(await packages.findSubagentPackage('reporter')).toMatchObject({ name: 'reporter', directory: original })
    expect(await readFile(join(original, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    expect(await packages.packageExists(join(root, 'subagents/research'))).toBe(false)
    vi.doUnmock('./atomicJson'); vi.resetModules(); packages = await import('./subagentPackages')
    await packages.writeSubagentPackages(next, values, 'user')
    expect(await packages.findSubagentPackage('reporter')).toMatchObject({ name: 'research', directory: join(root, 'subagents/research') })
  })

  it.each([false, true])('recovers a renamed Agent package according to the durable commit, committed=%s', async committed => {
    const original = await addAgent('reporter')
    await addResources(original)
    const target = join(root, 'subagents/research'), stage = join(root, 'subagents/.transaction'), config = join(root, 'config/subagents.json')
    const before = await readFile(config, 'utf8'), after = JSON.stringify({ ...JSON.parse(before), revision: 'renamed' })
    await mkdir(stage)
    await cp(original, join(stage, 'incoming'), { recursive: true })
    await packages.writeSubagentDefinition(join(stage, 'incoming'), { ...agentDefinition('reporter'), name: 'research' })
    await rename(original, join(stage, 'previous'))
    await rename(join(stage, 'incoming'), target)
    await text(join(stage, 'transaction.json'), JSON.stringify({ version: 0, directory: 'research', previous_directory: 'reporter', hadPackage: true, remove: false, before, after }))
    if (committed) await writeFile(config, after)
    await packages.initializeSubagentPackages()
    const expected = committed ? target : original
    expect(await packages.findSubagentPackage('reporter')).toMatchObject({ name: committed ? 'research' : 'reporter', directory: expected })
    expect(await readFile(join(expected, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    expect(await packages.packageExists(committed ? original : target)).toBe(false)
    expect(await packages.packageExists(stage)).toBe(false)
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
    agent.capabilities = serializeCapabilities({ ...defaultCapabilities, customTools: { ...defaultCapabilities.customTools, package: { query: false } } })
    agent.enabled = false
    await packages.writeSubagentPackages([agent, ...values.filter(a => a.id !== agent.id)], undefined, 'user')
    await packages.initializeSubagentPackages()
    const renamed = join(root, 'subagents/renamed')
    expect(await packages.packageExists(directory)).toBe(false)
    expect((await packages.readSubagentPackages(root))[0]).toMatchObject({ id: 'reporter', name: 'renamed', enabled: false, directory: renamed,
      capabilities: { custom_tools: { package: { query: false } } }, system_prompt: 'Updated instructions.' })
    expect(await readFile(join(renamed, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    const saved = JSON.parse(await readFile(join(renamed, 'AGENT.json'), 'utf8'))
    expect(saved).not.toHaveProperty('enabled')
    expect(saved.capabilities.custom_tools.package).toEqual({ query: false })
    const hostSettings = JSON.parse(await readFile(join(root, 'config/subagents.json'), 'utf8'))
    expect(Object.keys(hostSettings).sort()).toEqual(['disabled', 'external_directories', 'order', 'revision', 'version'])
    expect(await readdir(join(root, 'subagents'))).not.toContain('.transaction')
  })

  it('allows only the enabled switch for built-in Agents and rejects definition edits without writing', async () => {
    const original = await packages.findSubagentPackage('general-purpose')
    const config = await readFile(join(root, 'config/subagents.json'), 'utf8')
    const changes: Partial<RawSubagentConfig>[] = [
      { name: 'renamed' }, { description: 'Changed' }, { system_prompt: 'Changed' },
      { model_config_id: 'chosen-model' }, { model_parameter_preset_id: null }, { preset: undefined },
      { capabilities: serializeCapabilities({ ...defaultCapabilities, memory: false }) }
    ]
    for (const change of changes) {
      await expect(packages.writeSubagentPackages([{ ...original, ...change }], undefined, 'user')).rejects.toThrow('read-only')
      expect(await readFile(join(root, 'config/subagents.json'), 'utf8')).toBe(config)
      expect(await packages.findSubagentPackage(original.id!)).toEqual(original)
    }
    await packages.writeSubagentPackages([{ ...original, enabled: false }], undefined, 'user')
    expect(await packages.findSubagentPackage(original.id!)).toEqual({ ...original, enabled: false })
    expect(await packages.readSubagentSettings()).toEqual({ version: 1, order: [original.id], disabled: [original.id], external_directories: [] })
    await expect(packages.writeSubagentPackages([], undefined, 'user')).rejects.toThrow('cannot be deleted')
    await expect(packages.importSubagentPackages([original.directory!], 'user')).rejects.toThrow('built-in')
    await packages.writeSubagentPackages([original], undefined, 'user')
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
    await packages.writeSubagentPackages(values, undefined, 'user')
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
    await packages.importSubagentPackages([resolve('data/examples/subagents', id)], 'user')
    const agent = await packages.findSubagentPackage(id)
    expect(agent.preset).toBeUndefined()
    expect(agent.directory).toBe(join(root, 'subagents', id))
    const preview = await files.readSubagentFile(id, 'PROMPT.md')
    expect(preview.editable).toBe(true)
    await files.saveSubagentFile(id, 'PROMPT.md', { content: 'My example prompt', revision: preview.revision!, resolvedPath: preview.resolvedPath })
    expect((await packages.findSubagentPackage(id)).system_prompt).toBe('My example prompt')
    await packages.writeSubagentPackages((await packages.readSubagentPackages(root)).filter(item => item.id !== id), undefined, 'user')
    await expect(packages.findSubagentPackage(id)).rejects.toThrow('unavailable')
    expect(await packages.packageExists(agent.directory!)).toBe(false)
  })

  it('keeps local resources out of global catalogs and resolves only the owning Agent resources', async () => {
    const directory = await addAgent('reporter')
    await addResources(directory)
    await addAgent('other')
    const ownSkills = await skills.listSubagentSkills(['reporter'])
    const ownTools = await tools.listSubagentTools(['reporter'])
    expect((await skills.listSkillSnapshot()).skills.some(s => s.source === 'subagent')).toBe(false)
    expect((await tools.listToolSnapshot()).tools).toEqual([])
    expect((await skills.listSubagentSkills(['other'])).skills).toEqual([])
    expect(await tools.listSubagentTools(['other'])).toEqual([])
    const capability = resolvePluginCapabilities({ ...structuredClone(defaultCapabilities), skills: { mode: 'custom', project: false,
      entries: [{ id: ownSkills.skills[0].id, model: true, shortcut: false }] } }, [])
    expect(capability.skills.entries).toHaveLength(1) // Agent namespaces are not plugin namespaces.
    const selection = resolveSkillSelection({ mode: 'custom', project: false, entries: [] }, ownSkills.skills, true, true)
    expect(selection.entries).toEqual([{ id: 'subagent:reporter:skill:local-guide', model: true, shortcut: false }])
    expect(await skills.buildSkillsPrompt({ agent: { kind: 'subagent', id: 'reporter' }, selection: selection, skillDirectories: [] })).toContain(join(directory, 'skills/local-guide/SKILL.md'))
    expect(resolveToolSelection({ mode: 'custom', project: false, entries: [] }, ownTools, true).entries).toEqual(['subagent:reporter:tool:query'])
    expect(resolveToolSelection({ mode: 'off', project: false, entries: [] }, ownTools, true).entries).toEqual([])
    expect(resolveSkillSelection({ ...selection, mode: 'off' }, ownSkills.skills, true, true).entries.every(s => !s.model)).toBe(true)
    const agents = await packages.readSubagentPackages(root)
    agents.find(a => a.id === 'reporter')!.capabilities = serializeCapabilities({ ...defaultCapabilities,
      skills: { ...defaultCapabilities.skills, package: { 'local-guide': false } }, customTools: { ...defaultCapabilities.customTools, package: { query: false } } })
    await packages.writeSubagentPackages(agents, undefined, 'user')
    expect(resolveToolSelection({ mode: 'all', project: true, entries: [] }, await tools.listSubagentTools(['reporter']), true).entries).toEqual([])
    expect(resolveSkillSelection(selection, (await skills.listSubagentSkills(['reporter'])).skills, true, true).entries.every(s => !s.model)).toBe(true)
    await expect(tools.withToolPackageDirectory(ownTools[0].definition!, async () => 'executed')).rejects.toThrow('unavailable')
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
    const ownSkills = await skills.listSubagentSkills(['reporter'])
    const catalog = await skills.listSkillSnapshot({ skillDirectories: [join(workspace, '.agents/skills')] })
    const local = catalog.skills.find(skill => skill.source === 'project')!
    const capabilities = structuredClone(defaultCapabilities)
    capabilities.skills = { mode: 'custom', project: false, entries: [
      { id: 'user:local-guide', shortcut: true, model: true },
      { id: local.id, shortcut: true, model: false },
      { id: ownSkills.skills[0].id, shortcut: false, model: true }
    ] }
    const { getProject } = await import('./projectStore')
    vi.mocked(getProject, { partial: true }).mockResolvedValue({ id: 'project', sourceFolders: [workspace], skillDirectories: [join(workspace, '.agents/skills')], capabilities })
    const savedSelection = structuredClone(capabilities.skills)
    const ownSelection = resolveSkillSelection(defaultCapabilities.skills, ownSkills.skills, true, true)
    expect(await skills.buildSkillsPrompt({ agent: { kind: 'subagent', id: 'reporter' }, selection: ownSelection, skillDirectories: [] })).toContain(join(directory, 'skills/local-guide/SKILL.md'))

    for (const deleted of [false, true]) {
      if (deleted) await packages.writeSubagentPackages((await packages.readSubagentPackages(root)).filter(agent => agent.id !== 'reporter'), undefined, 'user')
      for (const alias of [undefined, 'user']) {
        const invocation = await skills.buildUserSkillInvocation('project', 'local-guide', alias, 'check')
        expect(invocation.promptText).toContain(userSkill)
        expect(invocation.promptText).toContain('Use the user guide.')
        expect(invocation.promptText).not.toContain(directory)
      }
      expect((await skills.buildUserSkillInvocation('project', 'project-guide', local.shortcutAlias, 'check')).promptText).toContain(projectSkill)
      const main = { agent: { kind: 'main' as const }, projectId: 'project', selection: capabilities.skills }
      const prompt = await skills.buildSkillsPrompt(main)
      expect(prompt).toContain(userSkill)
      expect(prompt).not.toContain(directory)
      expect(capabilities.skills).toEqual(savedSelection)
    }
    await expect(packages.findSubagentPackage('reporter')).rejects.toThrow('unavailable')
    capabilities.skills.mode = 'off'
    await expect(skills.buildUserSkillInvocation('project', 'local-guide', 'user', '')).resolves.toMatchObject({ errorCode: 'user_unavailable' })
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
      { id: 'subagent:reporter:skill:local-guide', shortcut: false, model: true },
      { id: 'subagent:other:skill:local-guide', shortcut: false, model: true }
    ] }
    const main = { agent: { kind: 'main' as const }, selection, skillDirectories: [] }
    const child = { ...main, agent: { kind: 'subagent' as const, id: 'reporter' } }
    expect(await skills.buildSkillsPrompt({ ...child, selection: defaultCapabilities.skills })).toContain(join(owner, 'skills/local-guide/SKILL.md'))
    expect(await skills.buildSkillsPrompt(main)).not.toContain(owner)
    for (const deleted of [false, true]) {
      if (deleted) await packages.writeSubagentPackages((await packages.readSubagentPackages(root)).filter(agent => agent.id !== 'other'), undefined, 'user')
      const prompt = await skills.buildSkillsPrompt(child)
      expect(prompt).toContain(join(owner, 'skills/local-guide/SKILL.md'))
      expect(prompt).not.toContain(other)
    }
    const denied = { ...child, selection: { ...selection, entries: selection.entries.map(entry => ({ ...entry, model: false })) } }
    expect(await skills.buildSkillsPrompt(denied)).toBe('')
    await packages.writeSubagentPackages((await packages.readSubagentPackages(root)).filter(agent => agent.id !== 'reporter'), undefined, 'user')
    await expect(skills.buildSkillsPrompt(child)).rejects.toThrow('Agent package is unavailable: reporter')
    await expect(skills.buildSkillsPrompt({ ...child, selection: defaultCapabilities.skills })).rejects.toThrow('Agent package is unavailable: reporter')
  })

  it.each([false, true])('keeps unused deleted packages out of frozen skill dependencies (ordinary skill %s)', async useGlobal => {
    const owner = await addAgent('reporter')
    await addResources(owner)
    const file = join(root, 'skills/global-guide/SKILL.md')
    const script = join(root, 'skills/global-guide/query.py')
    await text(file, '---\nname: global-guide\ndescription: Global instructions.\n---\nUse global instructions.\n')
    await text(script, 'print(1)')
    const selection = { mode: 'custom' as const, project: false, entries: [
      ...(useGlobal ? [{ id: 'user:global-guide', shortcut: false, model: true }] : []),
      { id: 'subagent:reporter:skill:local-guide', shortcut: false, model: false },
      { id: 'subagent:reporter-other:skill:local-guide', shortcut: false, model: true },
      { id: 'subagent:skill:guide', shortcut: true, model: true }
    ] }
    const scope = { agent: { kind: 'subagent' as const, id: 'reporter' }, selection, skillDirectories: [] }
    const before = await skills.buildSkillsPrompt(scope)
    expect(before.includes(file)).toBe(useGlobal)
    await packages.writeSubagentPackages((await packages.readSubagentPackages(root)).filter(agent => agent.id !== 'reporter'), undefined, 'user')
    await expect(skills.buildSkillsPrompt(scope)).resolves.toBe(before)
    const disabled = { ...scope, selection: { ...selection, mode: 'off' as const,
      entries: [{ id: 'subagent:reporter:skill:local-guide', shortcut: false, model: true }] } }
    expect(await skills.buildSkillsPrompt(disabled)).toBe('')
  })

  it('rejects a stale settings save after a file edit or a newly imported package', async () => {
    await addAgent('reporter')
    const before = await packages.readSubagentPackages(root)
    const changed = structuredClone(before)
    changed.find(a => a.id === 'reporter')!.description = 'New description'
    const prompt = await files.readSubagentFile('reporter', 'PROMPT.md')
    await files.saveSubagentFile('reporter', 'PROMPT.md', { content: 'External edit', revision: prompt.revision!, resolvedPath: prompt.resolvedPath })
    await expect(packages.writeSubagentPackages(changed, before, 'user')).rejects.toThrow('changed')
    expect((await packages.findSubagentPackage('reporter')).system_prompt).toBe('External edit')
    const current = await packages.readSubagentPackages(root)
    await addAgent('newcomer')
    await expect(packages.writeSubagentPackages(current, current, 'user')).rejects.toThrow('changed')
    expect((await packages.findSubagentPackage('newcomer')).id).toBe('newcomer')
  })

  it('blocks replacing or deleting a package while its tool directory is in use', async () => {
    const directory = await addAgent('reporter')
    await addResources(directory)
    const [tool] = await tools.listSubagentTools(['reporter'])
    await tools.withToolPackageDirectory(tool.definition!, async pinned => {
      expect(pinned).toBe(join(directory, 'tools/query'))
      const agents = await packages.readSubagentPackages(root)
      agents.find(a => a.id === 'reporter')!.description = 'Changed'
      await expect(packages.writeSubagentPackages(agents, undefined, 'user')).rejects.toThrow('running')
      await expect(packages.writeSubagentPackages(agents.filter(a => a.id !== 'reporter'), undefined, 'user')).rejects.toThrow('running')
      expect(await readFile(join(pinned, 'report.txt'), 'utf8')).toBe('keep')
    })
    await packages.writeSubagentPackages((await packages.readSubagentPackages(root)).filter(a => a.id !== 'reporter'), undefined, 'user')
    await expect(packages.findSubagentPackage('reporter')).rejects.toThrow('unavailable')
  })

  it('validates canonical files, rejects stale edits, and preserves directory identity', async () => {
    const directory = await addAgent('reporter')
    const prompt = await files.readSubagentFile('reporter', 'PROMPT.md')
    await files.saveSubagentFile('reporter', './PROMPT.md', { content: 'Changed prompt', revision: prompt.revision!, resolvedPath: prompt.resolvedPath })
    await expect(files.saveSubagentFile('reporter', 'PROMPT.md', { content: 'Stale prompt', revision: prompt.revision!, resolvedPath: prompt.resolvedPath })).rejects.toThrow('changed outside')
    const manifest = await files.readSubagentFile('reporter', 'AGENT.json')
    const changed = { ...JSON.parse(manifest.content!), id: 'wrong' }
    await expect(files.saveSubagentFile('reporter', './AGENT.json', { content: JSON.stringify(changed), revision: manifest.revision!, resolvedPath: manifest.resolvedPath })).rejects.toThrow('identity')
    await symlink('AGENT.json', join(directory, 'alias.json'))
    await expect(files.saveSubagentFile('reporter', 'alias.json', { content: JSON.stringify(changed), revision: manifest.revision!, resolvedPath: manifest.resolvedPath })).rejects.toThrow('identity')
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
    await packages.writeSubagentPackages(agents.map(agent => agent.id === 'reporter' ? { ...agent, enabled: false } : agent), undefined, 'user')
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
      skills: { ...defaultCapabilities.skills, package: { 'local-guide': false } }, customTools: { ...defaultCapabilities.customTools, package: { query: false } } }) })
    await addResources(source)
    await packages.importSubagentPackages([source], 'user')
    const directory = (await packages.findSubagentPackage('imported')).directory!
    expect(await readFile(join(directory, 'tools/query/report.txt'), 'utf8')).toBe('keep')
    expect(parseCapabilities((await packages.findSubagentPackage('imported')).capabilities)).toMatchObject({
      skills: { package: { 'local-guide': false } }, customTools: { package: { query: false } } })
    expect((await tools.listSubagentTools(['imported']))[0].enabled).toBe(false)
    expect((await skills.listSubagentSkills(['imported'])).skills[0].modelAvailable).toBe(false)
    await expect(packages.importSubagentPackages([source], 'user')).rejects.toThrow('already exists')
    const imported = await packages.findSubagentPackage('imported')
    await packages.writeSubagentDefinition(source, { ...imported, id: 'copied', name: 'copied' })
    await packages.importSubagentPackages([source], 'user')
    expect((await tools.listSubagentTools(['copied']))[0]).toMatchObject({ id: 'subagent:copied:tool:query', enabled: false })
    expect((await skills.listSubagentSkills(['copied'])).skills[0]).toMatchObject({ id: 'subagent:copied:skill:local-guide', modelAvailable: false })
    await packages.writeSubagentDefinition(source, agentDefinition('linked'))
    await symlink('PROMPT.md', join(source, 'alias'))
    await rename(join(source, 'PROMPT.md'), join(source, 'source-prompt.md'))
    await symlink('source-prompt.md', join(source, 'PROMPT.md'), 'file')
    await packages.importSubagentPackages([source], 'user')
    const copy = (await packages.findSubagentPackage('linked')).directory!
    expect((await lstat(join(copy, 'PROMPT.md'))).isFile()).toBe(true)
    expect((await lstat(join(copy, 'alias'))).isFile()).toBe(true)
    await rename(source, join(root, 'moved-source'))
    await writeFile(join(copy, 'alias'), 'Edited')
    expect(await readFile(join(copy, 'PROMPT.md'), 'utf8')).toBe(await readFile(join(root, 'moved-source/source-prompt.md'), 'utf8'))
    await expect(packages.importSubagentPackages([root], 'user')).rejects.toThrow('ancestor')
    expect((await readdir(join(root, 'subagents'))).some(name => name.startsWith('.import'))).toBe(false)
  })

  it('imports multiple complete packages in one selection', async () => {
    const sources = ['first', 'second'].map(name => join(root, 'incoming', name))
    for (const [index, source] of sources.entries()) {
      await packages.writeSubagentDefinition(source, agentDefinition(index === 0 ? 'first' : 'second'))
      await addResources(source)
    }
    await packages.importSubagentPackages(sources, 'user')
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
    await expect(packages.importSubagentPackages([fresh, collision], 'user')).rejects.toThrow('already exists')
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
    await expect(packages.importSubagentPackages([first, second], 'user')).rejects.toThrow('limit of 2048')
    expect((await readdir(destination)).sort()).toEqual(before)
    expect((await packages.readSubagentPackages(root)).map(agent => agent.id)).toEqual(['general-purpose'])
    await packages.importSubagentPackages([first], 'user')
    expect((await packages.readSubagentPackages(root)).map(agent => agent.id)).toEqual(['general-purpose', 'first'])
  })

  it.each(['id', 'name'] as const)('rejects duplicate %s values within a multi-selection', async key => {
    const first = join(root, 'incoming/first'), second = join(root, 'incoming/second')
    await packages.writeSubagentDefinition(first, agentDefinition('first'))
    await packages.writeSubagentDefinition(second, { ...agentDefinition('second'), [key]: 'first' })
    await expect(packages.importSubagentPackages([first, second], 'user')).rejects.toThrow('already exists')
    expect((await packages.readSubagentPackages(root)).map(a => a.id)).toEqual(['general-purpose'])
  })

  it('keeps valid packages unpublished if a later package fails while copying', async () => {
    const first = join(root, 'incoming/first'), second = join(root, 'incoming/second')
    await packages.writeSubagentDefinition(first, agentDefinition('first'))
    await packages.writeSubagentDefinition(second, agentDefinition('second'))
    await symlink('missing.md', join(second, 'alias'), 'file')
    await expect(packages.importSubagentPackages([first, second], 'user')).rejects.toThrow(/ENOENT|missing/)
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
    await expect(packages.importSubagentPackages([first, second], 'user')).rejects.toThrow('Disk write failed')
    expect(await readdir(join(root, 'subagents'))).toEqual([])
  })

  it('rejects the old array format without migrating, overwriting, or deleting it', async () => {
    const before = JSON.stringify({ version: 0, subagents: [agentDefinition('old')] })
    await writeFile(join(root, 'config/subagents.json'), before)
    await expect(packages.readSubagentPackages(root)).rejects.toThrow('Unsupported')
    await expect(packages.writeSubagentPackages([], undefined, 'user')).rejects.toThrow('Unsupported')
    expect(await readFile(join(root, 'config/subagents.json'), 'utf8')).toBe(before)
  })
})

describe('external Agent directories', () => {
  it('preserves existing bundled-example references as unavailable instead of exposing editable package files', async () => {
    const source = resolve('data/examples/subagents')
    const path = join(root, 'config/subagents.json')
    const saved = JSON.stringify({ ...await packages.readSubagentSettings(),
      external_directories: [{ id: 'bundled-examples', name: 'Examples', path: source }] })
    await writeFile(path, saved)
    const external = (await packages.listSubagentRoots()).find(item => item.id === 'bundled-examples')!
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
    await packages.importSubagentPackages([join(source, 'project-analyst')], 'user')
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
    const value = { version: 1, disabled: ['general-purpose'] }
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
    expect((await tools.listSubagentTools(['reporter']))[0].directory).toBe(join(directory, 'tools/query'))
    expect((await skills.listSubagentSkills(['reporter'])).skills[0].dirPath).toBe(join(directory, 'skills/local-guide'))
    const before = await packages.readSubagentPackages(root)
    await packages.writeSubagentPackages(before.map(item => item.id === 'reporter' ? { ...item, system_prompt: 'Updated external prompt', enabled: false } : item), before, 'user')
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
    await packages.updateExternalSubagentDirectory(entry.id, { name: 'Shared agents' })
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
    await packages.writeSubagentPackages(before.map(item => item.id === 'reporter' ? { ...item, enabled: false } : item), undefined, 'user')
    await rename(source, `${source}-offline`)
    expect((await packages.listSubagentRoots()).find(item => item.id === entry.id)).toMatchObject({ available: false, issue: 'not_found', agentIds: [] })
    const available = await packages.readSubagentPackages(root)
    available[0].enabled = false
    await packages.writeSubagentPackages(available, undefined, 'user')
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
    await packages.writeSubagentPackages(before.filter(agent => agent.id !== 'reporter'), before, 'user')
    expect(await packages.packageExists(directory)).toBe(false)
    expect((await packages.listSubagentRoots()).find(item => item.id === entry.id)?.agentIds).toEqual([])
  })
})
