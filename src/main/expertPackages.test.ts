import { readFileSync } from 'node:fs'
import { directoryReference } from '../test/resourceFixtures'
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaultCapabilities, resolveSkillSelection, serializeRunConfiguration, parseRunConfiguration, serializeCapabilities } from '@shared/agentCapabilities'
import { emptyExpertCapabilities, type Expert } from '@shared/expert'
import { customToolDefaults, serializeToolManifest } from '@shared/customTools'
import { resolveToolSelection } from '@shared/toolPackages'
import { dataCleanupDisposition } from './unknownDataCleanup'
import { expertSaveConflict } from '@shared/expertPackages'
import { expertMcpsDocument, validateExpertMcpServers } from '@shared/expertMcp'
import { expertMcpRuntimeServer } from './expertMcpConfiguration'
import { mcpConfigKey } from './config/mcpServerConfigMapper'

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
  await writeFile(join(directory, 'EXPERT.json'), JSON.stringify({ version: 0, id: expert.id, name: expert.name, description: expert.description, additional_prompt: expert.additionalPrompt,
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

it('saves default loading modes in host settings independently of enable and package content', async () => {
  let expert = await packages.saveExpertPackage(definition('reader'), null, userSource())
  const path = join(expert.directory!, 'EXPERT.json'), original = await readFile(path, 'utf8')
  for (const defaultLoadMode of ['always', 'retain', 'release'] as const) {
    expert = await packages.saveExpertPackage({ ...expert, defaultLoadMode, enabled: false }, expert)
    expect(await packages.findExpertPackage('reader')).toMatchObject({ defaultLoadMode, enabled: false })
    expect((await packages.readExpertSettings()).default_modes?.[expert.key!]).toBe(defaultLoadMode)
    expect(await readFile(path, 'utf8')).toBe(original)
  }
  await expect(packages.saveExpertPackage({ ...expert, defaultLoadMode: 'off' as never }, expert)).rejects.toThrow()
})

it.each(['skill', 'tool'] as const)('renames a %s over an obsolete registration while retaining identity and checking actual occupancy', async kind => {
  const resources = await import('./expertPackageResources')
  let expert = await packages.saveExpertPackage(definition('owner'), null, userSource())
  const file = kind === 'skill' ? 'SKILL.md' : 'TOOL.json'
  const content = (name: string) => kind === 'skill' ? `---\nname: ${name}\ndescription: Guide\n---\nHello\n`
    : JSON.stringify(serializeToolManifest({ ...customToolDefaults, id: name, name, description: 'Guide', command: 'node guide.cjs {{args}}', inputSchema: { type: 'object' } }))
  for (const name of ['first', 'second']) await resources.saveExpertResource(expert.id, kind, undefined, content(name))
  expert = await packages.findExpertPackage(expert.id)
  const source = (kind === 'skill' ? expert.packageSkillSource : expert.packageToolSource)!
  const first = source.entries!.find(entry => entry.relativePath === 'first')!, second = source.entries!.find(entry => entry.relativePath === 'second')!
  const ref = (key: string) => `expert:${expert.key}:${kind}:${source.id}:${key}`
  const capabilities = structuredClone(expert.capabilities)
  if (kind === 'skill') capabilities.skills.entries = [first, second].map(entry => ({ id: ref(entry.key), model: true, shortcut: false }))
  else capabilities.customTools.entries = [ref(first.key), ref(second.key)]
  expert = await packages.saveExpertPackage({ ...expert, capabilities }, expert)
  const opening = await files.readExpertFile(expert.id, `${kind}s/first/${file}`)
  const change = { content: content('second'), revision: opening.revision!, resolvedPath: opening.resolvedPath }
  await expect(resources.saveExpertResource(expert.id, kind, 'first', content('second'), change)).rejects.toThrow(/already exists/)
  expect(await readFile(join(expert.directory!, `${kind}s/first/${file}`), 'utf8')).toBe(content('first'))
  await rm(join(expert.directory!, `${kind}s/second`), { recursive: true })
  await packages.readExpertPackages(root)
  await expect(resources.saveExpertResource(expert.id, kind, 'first', content('second'), change)).resolves.toBe(`${kind}s/second/${file}`)
  const renamed = await packages.findExpertPackage(expert.id)
  expect((kind === 'skill' ? renamed.packageSkillSource : renamed.packageToolSource)!.entries).toEqual([{ ...first, relativePath: 'second' }])
  expect(kind === 'skill' ? renamed.capabilities.skills.entries.map(entry => entry.id) : renamed.capabilities.customTools.entries).toEqual([ref(first.key)])
  expect(await readFile(join(expert.directory!, `${kind}s/second/${file}`), 'utf8')).toBe(content('second'))
})

it.each(['skill', 'tool'] as const)('reuses the registration when a manually deleted %s is reimported or created again', async kind => {
  const resources = await import('./expertPackageResources')
  const expert = await packages.saveExpertPackage(definition('owner'), null, userSource())
  const source = join(root, 'incoming', 'guide'), file = kind === 'skill' ? 'SKILL.md' : 'TOOL.json'
  await mkdir(source, { recursive: true })
  const content = kind === 'skill' ? '---\nname: guide\ndescription: Guide\n---\nHello\n'
    : JSON.stringify(serializeToolManifest({ ...customToolDefaults, id: 'guide', name: 'guide', description: 'Guide', command: 'node guide.cjs {{args}}', inputSchema: { type: 'object' } }))
  await writeFile(join(source, file), content)
  await resources.importExpertResources(expert.id, kind, [source], expert.directory!)
  const registered = await packages.findExpertPackage(expert.id)
  const entries = (item: Expert) => (kind === 'skill' ? item.packageSkillSource : item.packageToolSource)!.entries
  const target = join(expert.directory!, `${kind}s`, 'guide')
  await rm(target, { recursive: true })
  await packages.readExpertPackages(root)
  await expect(resources.importExpertResources(expert.id, kind, [source], expert.directory!)).resolves.toMatchObject({ status: 'completed', names: ['guide'] })
  expect(entries(await packages.findExpertPackage(expert.id))).toEqual(entries(registered))
  await expect(resources.importExpertResources(expert.id, kind, [source], expert.directory!)).rejects.toThrow('already exists')
  await rm(target, { recursive: true })
  await expect(resources.saveExpertResource(expert.id, kind, undefined, content)).resolves.toBe(`${kind}s/guide/${file}`)
  expect(entries(await packages.findExpertPackage(expert.id))).toEqual(entries(registered))
})

it('reports a registered package whose manifest disappeared while ignoring unrelated folders and deleted packages', async () => {
  const expert = await packages.saveExpertPackage(definition('owner'), null, userSource())
  await mkdir(join(root, 'experts', 'notes'))
  await rm(join(expert.directory!, 'EXPERT.json'))
  const errors = (await packages.listExpertRoots()).flatMap(root => root.errors)
  expect(errors).toHaveLength(1)
  expect(errors[0]).toMatchObject({ path: expert.directory, message: expect.stringContaining('EXPERT.json') })
  await rm(expert.directory!, { recursive: true })
  expect((await packages.listExpertRoots()).flatMap(root => root.errors)).toEqual([])
})

it('retains tools-root scan diagnostics and treats absent optional resource directories as empty', async () => {
  const { packageResourceErrors } = await import('@shared/packageResources')
  const expert = await packages.saveExpertPackage(definition('owner'), null, userSource())
  const scan = async () => {
    const opened = await packages.findExpertPackage(expert.id)
    return packageResourceErrors(await skills.listExpertSkillSource(opened.key!, opened.packageSkillSource!, true),
      await tools.listExpertToolSource(opened.key!, opened.packageToolSource!, true))
  }
  expect(await scan()).toEqual([])
  await writeFile(join(expert.directory!, 'tools'), 'Not a directory')
  expect(await scan()).toEqual([expect.objectContaining({ path: join(expert.directory!, 'tools'), message: expect.stringContaining('not directory') })])
  await rm(join(expert.directory!, 'tools'))
  expect(await scan()).toEqual([])
})

it('saves discovered MCP tools in the package and preserves them across stale settings drafts', async () => {
  let expert = await packages.saveExpertPackage({ ...definition('mcp-owner'), mcpServers: validateExpertMcpServers([{ id: 'local', command: 'node', args: ['server.js'], startupTimeoutSec: 3 }]) }, null, userSource())
  const server = expert.mcpServers![0], key = server.key
  expect(key).toMatch(/^[a-f0-9]{12}$/)
  expect(JSON.parse(await readFile(join(expert.directory!, 'EXPERT.json'), 'utf8'))).not.toHaveProperty('mcp_servers')
  const manifest = JSON.parse(await readFile(join(expert.directory!, 'mcps/mcps.json'), 'utf8'))
  expect(manifest.mcp_servers[0]).toMatchObject({ id: 'local', command: 'node', startup_timeout_sec: 3 })
  expect(manifest.mcp_servers[0]).not.toHaveProperty('key')
  const catalog = { connection_key: mcpConfigKey(expertMcpRuntimeServer(server, 0, expert.directory)), tools: [{ name: 'mcp__local__ping', description: 'Ping', input_schema: { type: 'object' } }] }
  expect(await packages.saveExpertMcpCatalog(expert.key!, key!, catalog)).toBe(true)
  // Discovery must not conflict with a draft captured before the catalog arrived.
  expert = await packages.saveExpertPackage({ ...expert, name: 'Changed' }, expert)
  expect(expert.mcpServers![0]).toMatchObject({ key, tools: [{ ...catalog.tools[0], name: 'ping' }] })
  expect(JSON.parse(await readFile(join(expert.directory!, 'mcps/mcps.json'), 'utf8')).mcp_servers[0].tools[0].name).toBe('ping')
  expect(JSON.parse(await readFile(join(root, 'config/experts.json'), 'utf8')).packages[0].settings.mcp_servers[0]).toEqual({ key, id: 'local' })
  const renamed = await packages.saveExpertPackage({ ...expert, mcpServers: [{ ...expert.mcpServers![0], id: 'renamed' }] }, expert)
  expect(renamed.mcpServers![0]).toMatchObject({ key, id: 'renamed', startupTimeoutSec: 3 })
  expect(renamed.mcpServers![0].tools).toBeUndefined()
  expect(await packages.saveExpertMcpCatalog(expert.key!, key!, catalog)).toBe(false)
})

it('preserves package MCP tools when editing only another platform', async () => {
  const other = process.platform === 'win32' ? 'darwin' : 'win32'
  const tools = [{ name: 'ping', description: 'Ping', input_schema: {} }]
  const expert = await packages.saveExpertPackage({ ...definition('platform-catalog'), mcpServers: validateExpertMcpServers([
    { id: 'local', command: { $platform: { default: 'node', [other]: 'foreign-node' } }, tools }
  ]) }, null, userSource())
  const saved = await packages.saveExpertPackage({ ...expert, mcpServers: [{ ...expert.mcpServers![0],
    command: { $platform: { default: 'node', [other]: 'changed-foreign-node' } } }] }, expert)
  expect(saved.mcpServers![0].tools).toEqual(tools)
  const changed = await packages.saveExpertPackage({ ...saved, mcpServers: [{ ...saved.mcpServers![0], command: 'changed-local-node' }] }, saved)
  expect(changed.mcpServers![0].tools).toBeUndefined()
})

it('discards a pending MCP catalog if its package becomes unavailable on this platform', async () => {
  const expert = await packages.saveExpertPackage({ ...definition('platform-mcp'), mcpServers: validateExpertMcpServers([{ id: 'local', command: 'node' }]) }, null, userSource())
  const server = expert.mcpServers![0]
  const catalog = { connection_key: mcpConfigKey(expertMcpRuntimeServer(server, 0, expert.directory)), tools: [] }
  const command = { $platform: { [process.platform === 'win32' ? 'darwin' : 'win32']: 'other-node' } }
  await packages.saveExpertPackage({ ...expert, mcpServers: [{ ...server, command }] }, expert)
  const path = join(expert.directory!, 'mcps/mcps.json'), before = await readFile(path, 'utf8')
  expect(await packages.saveExpertMcpCatalog(expert.key!, server.key!, catalog)).toBe(false)
  expect(await readFile(path, 'utf8')).toBe(before)
})

it('imports independent MCP definitions and resolves the working directory against the imported package', async () => {
  const incoming = join(root, 'incoming-mcp')
  await mkdir(incoming)
  await writeFile(join(incoming, 'EXPERT.json'), JSON.stringify({ version: 0, id: 'portable-mcp', name: 'Portable', description: 'Tools' }))
  await mkdir(join(incoming, 'mcps'))
  await writeFile(join(incoming, 'mcps/mcps.json'), JSON.stringify({ version: 0, mcp_servers: [{ id: 'local', command: 'node', args: ['server.js'], working_dir: '', http_headers: { Authorization: 'token' }, key: 'aaaaaaaaaaaa', tools: [{ name: 'ping', description: 'Portable ping', input_schema: { type: 'object' } }] }] }))
  await writeFile(join(incoming, 'server.js'), '// server')
  await packages.importExpertPackages([incoming], userSource())
  const expert = await packages.findExpertPackage('portable-mcp'), server = expert.mcpServers![0]
  expect(server.key).not.toBe('aaaaaaaaaaaa')
  expect(server.tools?.[0].name).toBe('ping')
  expect(expertMcpRuntimeServer(server, 0, expert.directory).toolCatalog?.tools[0].name).toBe('mcp__local__ping')
  expect(expertMcpRuntimeServer(server, 0, expert.directory).workingDir).toBe(expert.directory)
  await rm(incoming, { recursive: true })
  expect(await readFile(join(expert.directory!, 'server.js'), 'utf8')).toBe('// server')
})
it('defaults missing package MCP files to empty and never reads the old manifest field', async () => {
  const directory = join(root, 'experts/no-mcps')
  await mkdir(directory)
  await writeFile(join(directory, 'EXPERT.json'), JSON.stringify({ version: 0, id: 'no-mcps', name: 'No MCP', description: 'Empty', mcp_servers: 'ignored old field' }))
  const expert = await packages.findExpertPackage('no-mcps')
  expect(expert.mcpServers).toEqual([])
  await packages.saveExpertPackage({ ...expert, name: 'Updated' }, expert)
  expect(await packages.packageExists(join(directory, 'mcps'))).toBe(false)
  await mkdir(join(directory, 'mcps'))
  await writeFile(join(directory, 'mcps/mcps.json'), '{broken')
  expect((await packages.listExpertRoots())[0].errors).toEqual([expect.objectContaining({ path: join(directory, 'mcps/mcps.json') })])
})

it('loads valid resources beside invalid references and MCP services without rewriting the package', async () => {
  const directory = join(root, 'experts/partial'), manifestPath = join(directory, 'EXPERT.json')
  await writeExpertFixture(directory, definition('partial'))
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  manifest.capabilities.skills.entries = [{ id: 'system:config', model: true, shortcut: false }, { id: 'guide', model: true, shortcut: false }]
  manifest.capabilities.custom_tools.entries = ['../outside', 'query']
  manifest.external_references = [{ name: 'Bad', kind: 'skill', path: 'relative/path' },
    { name: 'Bailian', kind: 'skill', path: '~/.bailian/skills' }]
  const content = JSON.stringify(manifest)
  await writeFile(manifestPath, content)
  await mkdir(join(directory, 'mcps'))
  const mcpContent = JSON.stringify({ version: 0, mcp_servers: [{ id: 'broken', type: 'invalid' }, { id: 'healthy', command: 'node',
    tools: [null, { name: 'ping', description: 'Ping', input_schema: { type: 'object' } }] }] })
  await writeFile(join(directory, 'mcps/mcps.json'), mcpContent)
  const expert = await packages.findExpertPackage('partial')
  expect(expert.capabilities.memory).toBe(true)
  expect(expert.capabilities.skills.entries).toHaveLength(1)
  expect(expert.capabilities.customTools.entries).toHaveLength(1)
  expect(expert.mcpServers?.map(item => item.id)).toEqual(['healthy'])
  expect(expert.mcpServers?.[0].tools?.map(tool => tool.name)).toEqual(['ping'])
  expect(expert.externalReferences?.map(item => item.name)).toEqual(['Bailian'])
  expect(expert.loadErrors).toHaveLength(5)
  expect(new Set(expert.loadErrors!.map(issue => issue.path))).toEqual(new Set([manifestPath, join(directory, 'mcps/mcps.json')]))
  expect((await packages.listExpertRoots())[0].errors.every(issue => issue.packageId === 'partial')).toBe(true)
  expect(await readFile(manifestPath, 'utf8')).toBe(content)
  expect(await readFile(join(directory, 'mcps/mcps.json'), 'utf8')).toBe(mcpContent)
  expect((await files.readExpertFile('partial', 'EXPERT.json')).content).toBe(content)
  await writeFile(join(directory, 'mcps/mcps.json'), '{broken')
  expect((await packages.findExpertPackage('partial')).mcpServers).toEqual([])
  expect((await files.listExpertFiles('partial')).map(item => item.name)).toContain('EXPERT.json')
})

it.each(['{broken', JSON.stringify({ version: 0, mcp_servers: [{ id: 'bad', type: 'invalid' }] })])('preserves damaged MCP content during unrelated expert edits and deletion: %s', async content => {
  const expert = await packages.saveExpertPackage(definition('partial-save'), null, userSource())
  const path = join(expert.directory!, 'mcps/mcps.json')
  await mkdir(dirname(path)); await writeFile(path, content)
  const opening = await packages.findExpertPackage(expert.id)
  const saved = await packages.saveExpertPackage({ ...opening, description: 'Updated description' }, opening)
  expect(saved.description).toBe('Updated description')
  expect(await readFile(path, 'utf8')).toBe(content)
  expect(saved.loadErrors?.length).toBeGreaterThan(0)
  await packages.deleteExpertPackage(saved.id, saved)
  expect(await packages.packageExists(expert.directory!)).toBe(false)
})

it('updates the exact healthy MCP row and retains damaged siblings during discovery and service edits', async () => {
  const expert = await packages.saveExpertPackage(definition('partial-mcp'), null, userSource()), path = join(expert.directory!, 'mcps/mcps.json')
  const invalid = { id: 'local', type: 'invalid', note: 'Keep this row' }
  await mkdir(dirname(path)); await writeFile(path, JSON.stringify({ version: 0, mcp_servers: [null, invalid,
    { id: 'local', command: 'node', tools: [null, { name: 'ping', description: 'Healthy tool', input_schema: { type: 'object' } }] }] }))
  let opening = await packages.findExpertPackage(expert.id)
  opening = await packages.saveExpertPackage({ ...opening, mcpServers: opening.mcpServers!.map(server => ({ ...server, name: 'Renamed service' })) }, opening)
  expect(JSON.parse(await readFile(path, 'utf8')).mcp_servers[2].tools[0]).toBeNull()
  const server = opening.mcpServers![0]
  expect(await packages.saveExpertMcpCatalog(opening.key!, server.key!, {
    connection_key: mcpConfigKey(expertMcpRuntimeServer(server, 0, opening.directory)),
    tools: [{ name: 'mcp__local__ping', description: 'Healthy tool', input_schema: { type: 'object' } }]
  })).toBe(true)
  const document = JSON.parse(await readFile(path, 'utf8'))
  expect(document.mcp_servers.slice(0, 2)).toEqual([null, invalid])
  expect(document.mcp_servers[2]).toMatchObject({ name: 'Renamed service', tools: [{ name: 'ping' }] })
  const current = await packages.findExpertPackage(expert.id)
  expect(current.loadErrors).toHaveLength(2)
  let fail = true
  await interceptWrites(async (target, commit) => {
    if (fail && target === join(root, 'config/experts.json')) { fail = false; throw new Error('Partial MCP commit failed') }
    await commit()
  })
  const before = await readFile(path, 'utf8')
  await expect(packages.saveExpertPackage({ ...current, mcpServers: current.mcpServers!.map(server => ({ ...server, command: 'changed' })) }, current)).rejects.toThrow('Partial MCP commit failed')
  expect(await readFile(path, 'utf8')).toBe(before)
  expect((await packages.findExpertPackage(expert.id)).mcpServers?.[0].command).toBe('node')
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
})

it.each(['edit', 'rename', 'delete'] as const)('restores a partially invalid expert after a failed %s without blocking the catalog', async operation => {
  const created = await packages.saveExpertPackage(definition('partial-rollback'), null, userSource()), path = join(created.directory!, 'EXPERT.json')
  const raw = JSON.parse(await readFile(path, 'utf8'))
  raw.capabilities.skills.entries.push({ id: 'user:ip-location', model: true, shortcut: false })
  const before = JSON.stringify(raw)
  await writeFile(path, before)
  const expert = await packages.findExpertPackage(created.id)
  let fail = true
  await interceptWrites(async (target, commit) => {
    if (fail && target === join(root, 'config/experts.json')) { fail = false; throw new Error('Partial expert commit failed') }
    await commit()
  })
  await expect(operation === 'delete' ? packages.deleteExpertPackage(expert.id, expert)
    : packages.saveExpertPackage({ ...expert, ...(operation === 'rename' ? { id: 'partial-renamed' } : { description: 'Changed' }) }, expert)).rejects.toThrow('Partial expert commit failed')
  expect(await readFile(path, 'utf8')).toBe(before)
  expect((await packages.findExpertPackage(expert.id)).loadErrors).toHaveLength(1)
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
  const saved = await packages.saveExpertPackage({ ...expert, description: 'Fixed' }, expert)
  expect(saved.loadErrors ?? []).toEqual([])
})

it.each(['create', 'add', 'edit', 'rename'] as const)('rolls back the package MCP file and host registration after a failed %s', async operation => {
  const services = validateExpertMcpServers([{ id: 'local', command: 'node', tools: [] }])
  const expert = operation === 'create' ? null : await packages.saveExpertPackage({ ...definition('mcp-owner'), ...(operation === 'add' ? {} : { mcpServers: services }) }, null, userSource())
  const directory = join(root, 'experts/mcp-owner'), path = join(directory, 'mcps/mcps.json')
  const before = await readFile(path, 'utf8').catch(() => null)
  const manifestBefore = expert && await readFile(join(directory, 'EXPERT.json'), 'utf8')
  const config = join(root, 'config/experts.json'), hostBefore = await readFile(config, 'utf8')
  let fail = true
  await interceptWrites(async (path, commit) => { if (fail && path === config) { fail = false; throw new Error('MCP commit failed') }; await commit() })
  const next = { ...(expert ?? definition('mcp-owner')), ...(operation === 'rename' ? { id: 'renamed-mcp' } : {}),
    mcpServers: (expert?.mcpServers?.length ? expert.mcpServers : services).map(server => ({ ...server, command: 'changed-node' })) }
  await expect(packages.saveExpertPackage(next, expert, expert ? undefined : userSource())).rejects.toThrow('MCP commit failed')
  expect(await readFile(path, 'utf8').catch(() => null)).toBe(before)
  if (expert) expect(await readFile(join(directory, 'EXPERT.json'), 'utf8')).toBe(manifestBefore)
  else expect(await packages.packageExists(directory)).toBe(false)
  expect(await readFile(config, 'utf8')).toBe(hostBefore)
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
  const saved = await packages.saveExpertPackage(next, expert, expert ? undefined : userSource())
  expect(saved.mcpServers?.[0].command).toBe('changed-node')
  if (operation === 'rename') expect(saved.mcpServers?.[0].key).toBe(expert!.mcpServers![0].key)
})

it('validates direct MCP file edits and protects them from a stale settings save', async () => {
  const expert = await packages.saveExpertPackage({ ...definition('mcp-owner'), mcpServers: validateExpertMcpServers([{ id: 'local', command: 'node' }]) }, null, userSource())
  const preview = await files.readExpertFile(expert.id, 'mcps/mcps.json')
  await expect(files.saveExpertFile(expert.id, 'mcps/mcps.json', { revision: preview.revision!, resolvedPath: preview.resolvedPath, content: '{broken' })).rejects.toThrow()
  await files.saveExpertFile(expert.id, 'mcps/mcps.json', { revision: preview.revision!, resolvedPath: preview.resolvedPath,
    content: JSON.stringify(expertMcpsDocument(expert.mcpServers!.map(server => ({ ...server, command: 'edited' })))) })
  await expect(packages.saveExpertPackage({ ...expert, name: 'Stale' }, expert)).rejects.toThrow(expertSaveConflict)
  expect((await packages.findExpertPackage(expert.id)).mcpServers?.[0].command).toBe('edited')
})

async function interruptedExpertMcpEdit({ external = false, committed = true, renamed = false, initiallyEmpty = false } = {}) {
  let source = userSource()
  if (external) {
    const library = join(root, 'mcp-library'); await mkdir(library); await packages.addExternalExpertDirectory(library)
    source = (await packages.listExpertRoots()).find(item => item.path === library)!
  }
  const expert = await packages.saveExpertPackage({ ...definition('mcp-owner'),
    mcpServers: validateExpertMcpServers(initiallyEmpty ? [] : [{ id: 'local', command: 'node' }]) }, null, source)
  const original = expert.directory!, directory = renamed ? join(source.path, 'renamed-mcp') : original
  const config = join(root, 'config/experts.json'), before = await readFile(config, 'utf8')
  const updated = JSON.parse(before)
  const registration = updated.packages.find((item: { key: string }) => item.key === expert.key)
  registration.relative_path = basename(directory)
  if (initiallyEmpty) (registration.settings ??= {}).mcp_servers = [{ id: 'local', key: 'abcdefabcdef' }]
  const after = JSON.stringify({ ...updated, revision: 'mcp-committed' })
  const mcpsBefore = await readFile(join(original, 'mcps/mcps.json'), 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return null })
  const mcpsAfter = JSON.stringify(expertMcpsDocument(validateExpertMcpServers([{ id: 'local', command: 'changed-node' }])))
  const manifestBefore = await readFile(join(original, 'EXPERT.json'), 'utf8')
  const manifestAfter = JSON.stringify({ ...JSON.parse(manifestBefore), id: renamed ? 'renamed-mcp' : expert.id, name: 'Changed' })
  const stage = join(root, 'experts/.transaction'), payload = external ? join(source.path, '.anas-expert-mcp-repair') : stage
  await mkdir(stage); await mkdir(join(payload, 'incoming'), { recursive: true })
  await rename(join(original, 'EXPERT.json'), join(payload, 'previous'))
  await writeFile(join(original, 'EXPERT.json'), manifestAfter)
  await mkdir(join(original, 'mcps'), { recursive: true }); await writeFile(join(original, 'mcps/mcps.json'), mcpsAfter)
  if (renamed) await rename(original, directory)
  await writeFile(join(stage, 'transaction.json'), JSON.stringify({ version: 0, directory: 'mcp-owner', original_id: 'mcp-owner', hadPackage: true, remove: false,
    manifest_only: true, manifest_after: manifestAfter, before, after, mcps: { before: mcpsBefore, after: mcpsAfter },
    ...(renamed ? { renamed_directory: 'renamed-mcp' } : {}), ...(external ? { externalRootId: source.id, stageId: 'mcp-repair' } : {}) }))
  if (committed) await writeFile(config, after)
  let preservation = 0
  const preserve = async () => {
    const saved = join(root, `preserved-mcps-${++preservation}`); await cp(stage, saved, { recursive: true })
    if (external && await packages.packageExists(payload)) await cp(payload, join(saved, 'payload'), { recursive: true })
    return saved
  }
  return { expert, original, directory, config, before, after, stage, payload, preserve,
    manifest: join(directory, 'EXPERT.json'), manifestBefore, manifestAfter, mcps: join(directory, 'mcps/mcps.json'), mcpsBefore, mcpsAfter }
}

it.each(['uncommitted', 'committed', 'missing'] as const)('recovers both expert files from an interrupted MCP edit (%s)', async phase => {
  const f = await interruptedExpertMcpEdit({ committed: phase !== 'uncommitted' })
  if (phase === 'missing') {
    await rm(f.mcps)
    await expect(packages.initializeExpertPackages()).rejects.toThrow(/MCP/)
    expect((await packages.repairExpertTransaction(root, f.preserve)).readyToRestart).toBe(true)
  }
  await packages.initializeExpertPackages()
  expect(await readFile(f.mcps, 'utf8')).toBe(phase === 'uncommitted' ? f.mcpsBefore : f.mcpsAfter)
  expect(await readFile(f.manifest, 'utf8')).toBe(phase === 'uncommitted' ? f.manifestBefore : f.manifestAfter)
  expect((await packages.findExpertPackage(f.expert.id)).mcpServers?.[0].command).toBe(phase === 'uncommitted' ? 'node' : 'changed-node')
})

it.each([false, true].flatMap(external => ['json', 'directory', 'link', 'parent-file', 'parent-link'].map(damage => ({ external, damage }))))(
  'preserves and repairs damaged MCP configuration: $damage, external=$external', async ({ external, damage }) => {
    const f = await interruptedExpertMcpEdit({ external })
    const outside = join(root, 'outside-mcp'), parent = dirname(f.mcps)
    await mkdir(outside); await writeFile(join(outside, 'mcps.json'), 'Outside contents')
    if (damage === 'json') await writeFile(f.mcps, '{broken')
    else if (damage.startsWith('parent-')) {
      await rm(parent, { recursive: true })
      if (damage === 'parent-file') await writeFile(parent, 'Occupied directory')
      else await symlink(outside, parent, process.platform === 'win32' ? 'junction' : 'dir')
    } else {
      await rm(f.mcps)
      if (damage === 'directory') { await mkdir(f.mcps); await writeFile(join(f.mcps, 'keep.txt'), 'Directory contents') }
      else await symlink(join(outside, 'mcps.json'), f.mcps)
    }
    await expect(packages.initializeExpertPackages()).rejects.toThrow(/MCP/)
    await expect(packages.repairExpertTransaction(root, async () => { throw new Error('Preservation failed') })).rejects.toThrow('Preservation failed')
    const result = await packages.repairExpertTransaction(root, f.preserve)
    expect(result.readyToRestart).toBe(true)
    const retained = result.repaired.find(item => item.startsWith('Expert MCP files retained: '))!.slice('Expert MCP files retained: '.length)
    if (damage === 'json') expect(await readFile(retained, 'utf8')).toBe('{broken')
    else if (damage === 'directory') expect(await readFile(join(retained, 'keep.txt'), 'utf8')).toBe('Directory contents')
    else if (damage === 'parent-file') expect(await readFile(retained, 'utf8')).toBe('Occupied directory')
    else {
      expect((await lstat(retained)).isSymbolicLink()).toBe(true)
      expect(await realpath(retained)).toBe(damage === 'link' ? join(outside, 'mcps.json') : outside)
    }
    expect(await readFile(join(outside, 'mcps.json'), 'utf8')).toBe('Outside contents')
    expect(await readFile(f.mcps, 'utf8')).toBe(f.mcpsAfter)
    expect(await readFile(f.config, 'utf8')).toBe(f.after)
    await packages.initializeExpertPackages()
    expect((await packages.findExpertPackage(f.expert.id)).mcpServers?.[0].command).toBe('changed-node')
    expect(await packages.packageExists(f.stage)).toBe(false)
  })

it.each([false, true].flatMap(external => [false, true].map(initiallyEmpty => ({ external, initiallyEmpty }))))(
  'keeps a complete renamed package including MCP when the old directory reappears: $external / $initiallyEmpty', async options => {
    const f = await interruptedExpertMcpEdit({ ...options, committed: false, renamed: true })
    await mkdir(f.original); await writeFile(join(f.original, 'keep.txt'), 'Independent contents')
    await expect(packages.initializeExpertPackages()).rejects.toThrow(/Conflicting/)
    const result = await packages.repairExpertTransaction(root, f.preserve)
    expect(result.readyToRestart).toBe(true)
    expect(await readFile(f.manifest, 'utf8')).toBe(f.manifestAfter)
    expect(await readFile(f.mcps, 'utf8')).toBe(f.mcpsAfter)
    expect(await readFile(join(f.original, 'keep.txt'), 'utf8')).toBe('Independent contents')
    await packages.initializeExpertPackages()
    expect((await packages.findExpertPackage('renamed-mcp')).mcpServers?.[0].command).toBe('changed-node')
  })

it('discards unpublished staging without rolling back independent MCP edits', async () => {
  const expert = await packages.saveExpertPackage({ ...definition('mcp-owner'), mcpServers: validateExpertMcpServers([{ id: 'local', command: 'node' }]) }, null, userSource())
  const path = join(expert.directory!, 'mcps/mcps.json'), manifest = join(expert.directory!, 'EXPERT.json'), original = await readFile(manifest, 'utf8')
  const independent = JSON.stringify(expertMcpsDocument(expert.mcpServers!.map(server => ({ ...server, command: 'external-command' }))))
  await interceptWrites(async (pathToWrite, commit) => {
    if (pathToWrite === join(root, 'experts/.transaction/incoming/EXPERT.json')) { await writeFile(path, independent); throw new Error('Staging failed') }
    await commit()
  })
  await expect(packages.saveExpertPackage({ ...expert, mcpServers: expert.mcpServers!.map(server => ({ ...server, command: 'planned-command' })) }, expert)).rejects.toThrow('Staging failed')
  expect(await readFile(path, 'utf8')).toBe(independent)
  expect(await readFile(manifest, 'utf8')).toBe(original)
  expect(await packages.packageExists(join(root, 'experts/.transaction'))).toBe(false)
  await packages.initializeExpertPackages()
  expect((await packages.findExpertPackage(expert.id)).mcpServers?.[0].command).toBe('external-command')
})

it.each([
  { failure: 'retain', committed: true }, { failure: 'restore', committed: true },
  { failure: 'isolate', committed: true }, { failure: 'isolate', committed: false }
])('keeps failed MCP repair retryable after $failure failure, committed=$committed', async ({ failure, committed }) => {
  const f = await interruptedExpertMcpEdit({ committed, initiallyEmpty: !committed })
  await writeFile(f.mcps, '{broken')
  let fail = true
  vi.doMock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    return { ...actual, rename: async (...args: Parameters<typeof actual.rename>) => {
      if (fail && (failure === 'retain' && args[0] === f.mcps || failure === 'isolate' && args[0] === f.stage)) throw new Error('MCP recovery move failed')
      return actual.rename(...args)
    } }
  })
  vi.doMock('./atomicJson', async () => {
    const actual = await vi.importActual<typeof import('./atomicJson')>('./atomicJson')
    return { ...actual, writeTextFileAtomic: async (...args: Parameters<typeof actual.writeTextFileAtomic>) => {
      if (fail && failure === 'restore' && args[0] === f.mcps) throw new Error('MCP recovery write failed')
      return actual.writeTextFileAtomic(...args)
    } }
  })
  vi.resetModules(); packages = await import('./expertPackages')
  await expect(packages.repairExpertTransaction(root, f.preserve)).rejects.toThrow('MCP recovery')
  expect(await packages.packageExists(f.stage)).toBe(true)
  await expect(packages.initializeExpertPackages()).rejects.toThrow()
  fail = false
  const result = await packages.repairExpertTransaction(root, f.preserve)
  const retained = result.repaired.find(item => item.startsWith('Expert MCP files retained: '))!.slice('Expert MCP files retained: '.length)
  expect(await readFile(retained, 'utf8')).toBe('{broken')
  if (committed) expect(await readFile(f.mcps, 'utf8')).toBe(f.mcpsAfter)
  else await expect(readFile(f.mcps)).rejects.toMatchObject({ code: 'ENOENT' })
  await packages.initializeExpertPackages()
  expect((await packages.findExpertPackage(f.expert.id)).mcpServers?.[0]?.command).toBe(committed ? 'changed-node' : undefined)
})

it('repairs damaged MCP configuration after the committed external payload was cleaned', async () => {
  const f = await interruptedExpertMcpEdit({ external: true })
  await rm(f.payload, { recursive: true })
  await writeFile(f.mcps, '{broken after cleanup')
  await expect(packages.initializeExpertPackages()).rejects.toThrow(/MCP/)
  const result = await packages.repairExpertTransaction(root, f.preserve)
  expect(result.readyToRestart).toBe(true)
  const retained = result.repaired.find(item => item.startsWith('Expert MCP files retained: '))!.slice('Expert MCP files retained: '.length)
  expect(await readFile(retained, 'utf8')).toBe('{broken after cleanup')
  expect(await readFile(f.mcps, 'utf8')).toBe(f.mcpsAfter)
  await packages.initializeExpertPackages()
  expect((await packages.findExpertPackage(f.expert.id)).mcpServers?.[0].command).toBe('changed-node')
})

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

it('saves prompts in the manifest, detects stale edits and preserves text across renames and imports', async () => {
  let expert = await packages.saveExpertPackage(definition('prompted'), null, userSource())
  expect(await packages.packageExists(join(expert.directory!, 'PROMPT.md'))).toBe(false)
  const content = '# Instructions\n\nKeep the original formatting.\n'
  const opening = expert
  expert = await packages.saveExpertPackage({ ...expert, additionalPrompt: content }, expert)
  await expect(packages.saveExpertPackage({ ...opening, description: 'Stale edit' }, opening)).rejects.toThrow('changed')
  expert = await packages.saveExpertPackage({ ...expert, id: 'renamed', description: 'Updated purpose' }, expert)
  expect(expert.additionalPrompt).toBe(content)
  expect(JSON.parse(await readFile(join(expert.directory!, 'EXPERT.json'), 'utf8')).additional_prompt).toBe(content)
  expect(await readFile(join(root, 'config/experts.json'), 'utf8')).not.toContain('additional_prompt')
  const source = join(root, 'import-prompt')
  await writeExpertFixture(source, { ...definition('imported'), additionalPrompt: content })
  await packages.importExpertPackages([source], userSource())
  await writeExpertFixture(source, { ...definition('imported'), additionalPrompt: 'Changed source' })
  expect((await packages.findExpertPackage('imported')).additionalPrompt).toBe(content)
  expert = await packages.saveExpertPackage({ ...expert, additionalPrompt: '' }, expert)
  expect((await packages.findExpertPackage(expert.id)).additionalPrompt).toBe('')
})

it('treats an absent prompt as empty without creating it on reads or settings saves', async () => {
  const directory = join(root, 'experts/no-prompt')
  await writeExpertFixture(directory, definition('no-prompt'))
  const expert = await packages.findExpertPackage('no-prompt')
  expect(expert.additionalPrompt).toBeUndefined()
  await packages.saveExpertPackage({ ...expert, description: 'Updated' }, expert)
  expect(await packages.packageExists(join(directory, 'PROMPT.md'))).toBe(false)
})

it('ignores and preserves an old prompt file without converting its contents', async () => {
  const expert = await packages.saveExpertPackage(definition('old-prompt'), null, userSource())
  const path = join(expert.directory!, 'PROMPT.md'), content = Buffer.from([0xff, 0xfe])
  await writeFile(path, content)
  expect((await packages.findExpertPackage(expert.id)).additionalPrompt).toBeUndefined()
  const saved = await packages.saveExpertPackage({ ...expert, additionalPrompt: 'Configured instructions' }, expert)
  expect(saved.additionalPrompt).toBe('Configured instructions')
  expect(await readFile(path)).toEqual(content)
})

it.each([null, false, 42, [], 'bad\0text', 'x'.repeat(1024 * 1024 + 1)])('isolates an invalid prompt field and permits correction (case %#)', async additionalPrompt => {
  const directory = join(root, 'experts/invalid-prompt'), path = join(directory, 'EXPERT.json')
  await writeExpertFixture(directory, definition('invalid-prompt'))
  const content = JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), additional_prompt: additionalPrompt })
  await writeFile(path, content)
  const expert = await packages.findExpertPackage('invalid-prompt')
  expect(expert.additionalPrompt).toBeUndefined()
  expect(expert.loadErrors).toEqual([expect.objectContaining({ path, message: expect.stringContaining('additional_prompt') })])
  expect(await readFile(path, 'utf8')).toBe(content)
  await expect(packages.readExpertPackage(directory)).rejects.toThrow('prompt')
  const saved = await packages.saveExpertPackage({ ...expert, additionalPrompt: 'Repaired instructions' }, expert)
  expect(saved.additionalPrompt).toBe('Repaired instructions')
  expect(saved.loadErrors).toBeUndefined()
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
    externalReferences: [{ name: 'Shared', kind: 'skill', path: '~/.bailian/skills' }], capabilities: { ...expert.capabilities, customTools: { ...expert.capabilities.customTools } } }, expert, userSource())
  await packages.moveExpertPackage('writer', -1)
  expect((await packages.readExpertPackages(root)).map(item => item.id)).toEqual(['writer', 'reader'])
  expert.directory = (await packages.findExpertPackage('reader')).directory
  const manifest = JSON.parse(await readFile(join(expert.directory!, 'EXPERT.json'), 'utf8'))
  expect(manifest).toMatchObject({ version: 0, id: 'reader', name: 'research' })
  expect(manifest).not.toHaveProperty('skill_directories')
  expect(manifest.capabilities).toBeDefined()
  const configured = await packages.findExpertPackage('reader')
  expect(configured.externalReferences?.[0].path).toBe('~/.bailian/skills')
  expect(manifest.external_references).toEqual(configured.externalReferences)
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
it('copies portable capability choices into a fresh host without carrying local keys', async () => {
  const resources = await import('./expertPackageResources')
  let expert = await packages.saveExpertPackage(definition('portable'), null, userSource())
  await resources.saveExpertResource(expert.id, 'skill', undefined, '---\nname: selected\ndescription: Selected guide\n---\nUse me.\n')
  await resources.saveExpertResource(expert.id, 'skill', undefined, '---\nname: excluded\ndescription: Excluded guide\n---\nSkip me.\n')
  await resources.saveExpertResource(expert.id, 'tool', undefined, JSON.stringify(serializeToolManifest({ ...customToolDefaults, id: 'probe', name: 'portable_probe', description: 'Probe', inputSchema: { type: 'object' } })))
  expert = await packages.findExpertPackage(expert.id)
  const skillSource = `expert:${expert.key}:skill:${expert.packageSkillSource!.id}`
  const skillKey = expert.packageSkillSource!.entries!.find(item => item.relativePath === 'selected')!.key
  const toolSource = `expert:${expert.key}:tool:${expert.packageToolSource!.id}`
  expert = await packages.saveExpertPackage({ ...expert, capabilities: { ...expert.capabilities, memory: false,
    skills: { ...expert.capabilities.skills, sourceModes: { [skillSource]: 'custom' }, entries: [{ id: `${skillSource}:${skillKey}`, model: true, shortcut: false }] },
    customTools: { ...expert.capabilities.customTools, sourceModes: { [toolSource]: 'off' } } },
    externalReferences: [{ name: 'Bailian', kind: 'skill', path: '~/.bailian/skills' }] }, expert)
  const original = await readFile(join(expert.directory!, 'EXPERT.json'), 'utf8'), manifest = JSON.parse(original)
  expect(original).not.toContain(expert.key)
  expect(manifest.capabilities.skills).toMatchObject({ source_modes: { package: 'custom' }, entries: [{ id: 'selected', model: true }] })
  expect(manifest.capabilities.custom_tools.source_modes).toEqual({ package: 'off' })
  const second = join(root, 'second-computer')
  await cp(expert.directory!, join(second, 'experts/portable'), { recursive: true })
  await text(join(second, 'config/experts.json'), '{"version":0,"order":[],"disabled":[],"external_directories":[],"packages":[]}')
  const copied = (await packages.readExpertPackages(second))[0]
  expect(copied.key).not.toBe(expert.key)
  expect(copied.capabilities.memory).toBe(false)
  expect(copied.capabilities.subagents).toEqual({ mode: 'off', ids: [] })
  expect(copied.capabilities.pluginGroupMode).toBe('off')
  expect(copied.capabilities.mcp.mode).toBe('off')
  const copiedCatalog = await skills.listExpertSkillSource(copied.key!, copied.packageSkillSource!, true)
  const selected = resolveSkillSelection(copied.capabilities.skills, copiedCatalog.skills, true, false, true)
  expect(selected.entries.filter(item => item.model).map(item => copiedCatalog.skills.find(skill => skill.id === item.id)!.name)).toEqual(['selected'])
  expect(copied.externalReferences).toEqual(expert.externalReferences)
  expect(await readFile(join(copied.directory!, 'EXPERT.json'), 'utf8')).toBe(original)
  const host = JSON.parse(await readFile(join(second, 'config/experts.json'), 'utf8'))
  expect(host.packages[0].settings?.capabilities).toBeUndefined()
})

it('renames and removes owned resources with their portable selection and retains registered identity', async () => {
  const resources = await import('./expertPackageResources')
  let expert = await packages.saveExpertPackage(definition('owned'), null, userSource())
  const draft = await resources.newExpertSkillDraft(expert.id)
  await expect(lstat(join(expert.directory!, 'skills'))).rejects.toMatchObject({ code: 'ENOENT' })
  await resources.saveExpertResource(expert.id, 'skill', undefined, draft.content!)
  expert = await packages.findExpertPackage(expert.id)
  const source = expert.packageSkillSource!, entry = source.entries![0], prefix = `expert:${expert.key}:skill:${source.id}`
  expert = await packages.saveExpertPackage({ ...expert, capabilities: { ...expert.capabilities,
    skills: { ...expert.capabilities.skills, sourceModes: { [prefix]: 'custom' }, entries: [{ id: `${prefix}:${entry.key}`, model: true, shortcut: false }] } } }, expert)
  const file = await files.readExpertFile(expert.id, `skills/${entry.relativePath}/SKILL.md`)
  const content = file.content!.replace(`name: ${entry.relativePath}`, 'name: renamed-guide')
  await resources.saveExpertResource(expert.id, 'skill', entry.relativePath, content, { content, revision: file.revision!, resolvedPath: file.resolvedPath })
  const renamed = await packages.findExpertPackage(expert.id)
  expect(renamed.packageSkillSource!.entries).toEqual([{ key: entry.key, relativePath: 'renamed-guide' }])
  expect(renamed.capabilities.skills.entries).toEqual(expert.capabilities.skills.entries)
  expect(JSON.parse(await readFile(join(expert.directory!, 'EXPERT.json'), 'utf8')).capabilities.skills.entries[0].id).toBe('renamed-guide')
  await packages.saveExpertPackage({ ...expert, name: 'Updated' }, expert)
  expect(JSON.parse(await readFile(join(expert.directory!, 'EXPERT.json'), 'utf8')).capabilities.skills.entries[0].id).toBe('renamed-guide')
  const preview = await files.readExpertFile(expert.id, 'skills/renamed-guide/SKILL.md')
  const { shell } = await import('electron'); vi.mocked(shell.trashItem).mockImplementationOnce(path => rm(path, { recursive: true }))
  await resources.deleteExpertResource(expert.id, 'skill', 'renamed-guide', { content: preview.content!, revision: preview.revision!, resolvedPath: preview.resolvedPath })
  const deleted = await packages.findExpertPackage(expert.id)
  expect(deleted.capabilities.skills.entries).toEqual([])
  expect(deleted.packageSkillSource!.entries).toEqual([])
})

it('omits externally deleted skill and tool directories from scans without treating their retained registration as a resource', async () => {
  const expert = await packages.saveExpertPackage(definition('scanned'), null, userSource())
  await addResources(expert.directory!)
  const before = await packages.findExpertPackage(expert.id), manifest = await readFile(join(expert.directory!, 'EXPERT.json'), 'utf8')
  await rm(join(expert.directory!, 'skills/local-guide'), { recursive: true })
  await rm(join(expert.directory!, 'tools/query'), { recursive: true })
  const current = await packages.findExpertPackage(expert.id)
  expect(current.packageSkillSource!.entries).toEqual(before.packageSkillSource!.entries)
  expect(current.packageToolSource!.entries).toEqual(before.packageToolSource!.entries)
  expect((await skills.listExpertSkillSource(current.key!, current.packageSkillSource!, true)).skills).toEqual([])
  expect((await tools.listExpertToolSource(current.key!, current.packageToolSource!, true)).tools).toEqual([])
  expect((await packages.listExpertRoots())[0].errors).toEqual([])
  expect(await readFile(join(expert.directory!, 'EXPERT.json'), 'utf8')).toBe(manifest)
})

it.each(['skill', 'tool'] as const)('recycles a %s directory whose definition is missing, including an unregistered damaged folder', async kind => {
  const resources = await import('./expertPackageResources')
  const expert = await packages.saveExpertPackage(definition('broken'), null, userSource())
  await addResources(expert.directory!)
  const entry = kind === 'skill' ? 'local-guide' : 'query', file = kind === 'skill' ? 'SKILL.md' : 'TOOL.json'
  const directory = join(expert.directory!, `${kind}s`, entry)
  await rm(join(directory, file))
  const { shell } = await import('electron')
  vi.mocked(shell.trashItem).mockImplementation(path => rm(path, { recursive: true }))
  await resources.deleteExpertResource(expert.id, kind, entry, { unreadable: true })
  await expect(lstat(directory)).rejects.toMatchObject({ code: 'ENOENT' })
  const remaining = await packages.findExpertPackage(expert.id)
  expect((kind === 'skill' ? remaining.packageSkillSource : remaining.packageToolSource)!.entries).toEqual([])
  const unregistered = join(expert.directory!, `${kind}s/unregistered`)
  await text(join(unregistered, 'notes.txt'), 'Retain with the removed folder in the recycle bin.')
  await resources.deleteExpertResource(expert.id, kind, 'unregistered', { unreadable: true })
  await expect(lstat(unregistered)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(vi.mocked(shell.trashItem)).toHaveBeenCalledTimes(2)
  await expect(lstat(join(root, 'config/experts.json.edit'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rejects deleting a formerly unreadable resource that has become readable and keeps an already removed directory absent', async () => {
  const resources = await import('./expertPackageResources')
  const expert = await packages.saveExpertPackage(definition('changed'), null, userSource())
  await addResources(expert.directory!)
  const directory = join(expert.directory!, 'skills/local-guide'), file = join(directory, 'SKILL.md'), original = await readFile(file, 'utf8')
  await expect(resources.deleteExpertResource(expert.id, 'skill', 'local-guide', { unreadable: true })).rejects.toThrow('changed since it was selected')
  expect(await readFile(file, 'utf8')).toBe(original)
  await rm(directory, { recursive: true })
  await resources.deleteExpertResource(expert.id, 'skill', 'local-guide', { unreadable: true })
  await expect(lstat(directory)).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await packages.listExpertRoots())[0].errors).toEqual([])
})

it.each(['create', 'edit', 'import'] as const)('rejects duplicate public tool names during %s without changing the package', async operation => {
  const resources = await import('./expertPackageResources')
  const expert = await packages.saveExpertPackage(definition('owned'), null, userSource())
  await addResources(expert.directory!)
  const toolDocument = (name: string) => JSON.stringify(serializeToolManifest({ ...customToolDefaults, id: name, name, description: 'Probe', inputSchema: { type: 'object' } }))
  await text(join(expert.directory!, 'tools/editable/TOOL.json'), toolDocument('original_probe'))
  await packages.findExpertPackage(expert.id)
  const configPath = join(root, 'config/experts.json'), manifestPath = join(expert.directory!, 'EXPERT.json')
  const configBefore = await readFile(configPath, 'utf8'), manifestBefore = await readFile(manifestPath, 'utf8')
  const content = toolDocument('QUERY_LOCAL')
  if (operation === 'import') {
    const incoming = [join(root, 'incoming/first'), join(root, 'incoming/conflict')]
    await text(join(incoming[0], 'TOOL.json'), toolDocument('new_probe'))
    await text(join(incoming[1], 'TOOL.json'), content)
    await expect(resources.importExpertResources(expert.id, 'tool', incoming, expert.directory!)).rejects.toThrow('already exists')
  } else {
    const opening = operation === 'edit' ? await files.readExpertFile(expert.id, 'tools/editable/TOOL.json') : undefined
    await expect(resources.saveExpertResource(expert.id, 'tool', opening ? 'editable' : undefined, content,
      opening ? { content, revision: opening.revision!, resolvedPath: opening.resolvedPath } : undefined)).rejects.toThrow('already exists')
  }
  expect((await readdir(join(expert.directory!, 'tools'))).sort()).toEqual(['editable', 'query'])
  expect(await readFile(join(expert.directory!, 'tools/editable/TOOL.json'), 'utf8')).toBe(toolDocument('original_probe'))
  expect(await readFile(configPath, 'utf8')).toBe(configBefore)
  expect(await readFile(manifestPath, 'utf8')).toBe(manifestBefore)
  const catalog = await tools.listToolSnapshot({ expertSources: [await toolSource(expert.id)] })
  expect(catalog.tools.filter(tool => tool.source === 'expert').map(tool => [tool.name, tool.error])).toEqual([
    ['original_probe', undefined], ['query_local', undefined]
  ])
})

it('allows an owned tool to retain its own public name while preserving its registration', async () => {
  const resources = await import('./expertPackageResources')
  const expert = await packages.saveExpertPackage(definition('owned'), null, userSource())
  await addResources(expert.directory!)
  const before = await packages.findExpertPackage(expert.id), key = before.packageToolSource!.entries![0].key
  const preview = await files.readExpertFile(expert.id, 'tools/query/TOOL.json')
  const content = JSON.stringify({ ...JSON.parse(preview.content!), description: 'Updated probe' })
  await resources.saveExpertResource(expert.id, 'tool', 'query', content, { content, revision: preview.revision!, resolvedPath: preview.resolvedPath })
  const after = await packages.findExpertPackage(expert.id)
  expect(after.packageToolSource!.entries).toEqual([{ key, relativePath: 'query_local' }])
  expect(await readFile(join(expert.directory!, 'tools/query_local/TOOL.json'), 'utf8')).toBe(content)
})

it.each(['skill', 'tool'] as const)('rejects invalid portable %s references before saving the Expert file', async kind => {
  const expert = await packages.saveExpertPackage(definition('owned'), null, userSource())
  const preview = await files.readExpertFile(expert.id, 'EXPERT.json')
  const configBefore = await readFile(join(root, 'config/experts.json'), 'utf8')
  for (const id of ['../outside', '/absolute', 'nested\\entry', 'expert:aaaaaaaaaaaa:skill:bbbbbbbbbbbb:cccccccccccc']) {
    const manifest = JSON.parse(preview.content!)
    if (kind === 'skill') manifest.capabilities.skills.entries = [{ id, model: true, shortcut: false }]
    else manifest.capabilities.custom_tools.entries = [id]
    await expect(files.saveExpertFile(expert.id, 'EXPERT.json', { content: JSON.stringify(manifest), revision: preview.revision!, resolvedPath: preview.resolvedPath }))
      .rejects.toThrow('Invalid relative resource location')
    expect(await readFile(preview.path, 'utf8')).toBe(preview.content)
    expect(await packages.findExpertPackage(expert.id)).toEqual(expert)
    expect(await readFile(join(root, 'config/experts.json'), 'utf8')).toBe(configBefore)
  }
})

it('accepts portable references to absent resources through the Expert file editor', async () => {
  const expert = await packages.saveExpertPackage(definition('owned'), null, userSource())
  const preview = await files.readExpertFile(expert.id, 'EXPERT.json'), manifest = JSON.parse(preview.content!)
  manifest.capabilities.skills.entries = [{ id: 'future-guide', model: true, shortcut: false }]
  manifest.capabilities.custom_tools.entries = ['future-probe']
  await files.saveExpertFile(expert.id, 'EXPERT.json', { content: JSON.stringify(manifest), revision: preview.revision!, resolvedPath: preview.resolvedPath })
  const saved = await packages.findExpertPackage(expert.id)
  expect(saved.packageSkillSource!.entries?.map(entry => entry.relativePath)).toEqual(['future-guide'])
  expect(saved.packageToolSource!.entries?.map(entry => entry.relativePath)).toEqual(['future-probe'])
  expect(saved.capabilities.skills.entries).toHaveLength(1)
  expect(saved.capabilities.customTools.entries).toHaveLength(1)
})

it('discovers external resources only when loaded, freezes the result and reports independent errors', async () => {
  const { discoverExpertExternalResources, loadExpertExternalResources, resolveExpertExternalSources } = await import('./expertExternalResources')
  const { serializeExpertResourceDiscoveries, expertResourceDiscoveries } = await import('@shared/expertDiscoveries')
  const skillRoot = join(root, 'external-skills'), toolRoot = join(root, 'external-tools')
  const references = [{ name: 'Guides', kind: 'skill' as const, path: skillRoot }]
  const expert = await packages.saveExpertPackage({ ...definition('external'), externalReferences: references }, null, userSource())
  expect(expert.externalReferences).toEqual(references)
  // The absent source did not prevent saving or listing the expert. Discover the current contents on load.
  await text(join(skillRoot, 'guide/SKILL.md'), '---\nname: guide\ndescription: A guide\n---\nInstructions.\n')
  await text(join(skillRoot, 'broken/SKILL.md'), 'broken metadata')
  await text(join(toolRoot, 'probe/TOOL.json'), JSON.stringify(serializeToolManifest({ ...customToolDefaults, id: 'probe', name: 'external_probe', description: 'Probe', inputSchema: { type: 'object' } })))
  const duplicateRoot = join(root, 'duplicate-tools'); await cp(toolRoot, duplicateRoot, { recursive: true })
  const snapshot = { key: expert.key, id: expert.id, name: expert.name, description: expert.description,
    configuration: { capabilities: emptyExpertCapabilities(), customTools: [], codingMode: false },
    externalSources: [{ name: 'Guides', kind: 'skill' as const, path: skillRoot }, { name: 'Tools', kind: 'tool' as const, path: toolRoot }, { name: 'Duplicate', kind: 'tool' as const, path: duplicateRoot }, { name: 'Missing', kind: 'skill' as const, path: '' },
      { name: 'Invalid', kind: 'skill' as const, path: process.platform === 'win32' ? '/Users/another/skills' : 'C:\\skills' }] }
  const found = await discoverExpertExternalResources(snapshot)
  expect(found.configuration.customTools.map(tool => tool.name)).toEqual(['external_probe'])
  expect(found.configuration.capabilities.skills.entries).toHaveLength(1)
  expect(found.errors.map(item => item.name)).toEqual(['Guides/broken', 'Duplicate/external_probe', 'Missing', 'Invalid'])
  expect(found.errors.find(item => item.name === 'Missing')?.error).toBe('No resource directory configured.')
  expect(found.errors.find(item => item.name === 'Invalid')?.error).toBe('Resource directory must be an absolute path on this system.')
  const persisted = expertResourceDiscoveries(serializeExpertResourceDiscoveries([found]), true)
  await text(join(skillRoot, 'later/SKILL.md'), '---\nname: later\ndescription: Later\n---\nLater.\n')
  await rm(toolRoot, { recursive: true })
  expect(await loadExpertExternalResources([snapshot], persisted, new AbortController().signal)).toEqual([found])
  const fresh = await discoverExpertExternalResources(snapshot)
  expect(fresh.configuration.capabilities.skills.entries).toHaveLength(2)
  expect(fresh.errors.some(item => item.name === 'Tools')).toBe(true)
  expect((await packages.findExpertPackage(expert.id)).skillDirectories).toEqual([])
  const homeRefs = [{ name: 'Bailian', kind: 'skill' as const, path: '~/.bailian/skills' }]
  for (const path of ['~\\.bailian\\skills', '~/.bailian/skills', '~\\.bailian/skills', '~/.bailian\\skills']) {
    expect(resolveExpertExternalSources([{ ...homeRefs[0], path }], 'win32', 'C:\\Users\\Another')[0].path).toBe('C:\\Users\\Another\\.bailian\\skills')
  }
  expect(resolveExpertExternalSources(homeRefs, 'darwin', '/Users/another')[0].path).toBe('/Users/another/.bailian/skills')
  const portable = { ...homeRefs[0], path: { $platform: { darwin: '~/folder\\name/skills', win32: '~\\.bailian\\skills' } } }
  expect(resolveExpertExternalSources([portable], 'darwin', '/Users/another', 'arm64')[0].path).toBe('/Users/another/folder\\name/skills')
  expect(resolveExpertExternalSources([portable], 'win32', 'C:\\Users\\Another', 'arm64')[0].path).toBe('C:\\Users\\Another\\.bailian\\skills')
  const unsupported = resolveExpertExternalSources([{ ...homeRefs[0], path: { $platform: { 'darwin-x64': '~/mac-only' } } }], 'win32', 'C:\\Users\\Another', 'arm64')[0]
  expect(unsupported.error).toContain('win32-arm64: path')
  expect(resolveExpertExternalSources([{ ...homeRefs[0], path: '~/folder\\name/skills' }], 'darwin', '/Users/another')[0].path).toBe('/Users/another/folder\\name/skills')
  expect(resolveExpertExternalSources([{ ...homeRefs[0], path: '/Users/another/folder\\name/skills' }], 'darwin', '/Users/another')[0].path).toBe('/Users/another/folder\\name/skills')
  expect(resolveExpertExternalSources([{ ...homeRefs[0], path: '' }], 'win32')[0].path).toBe('')
  for (const path of ['C:\\shared/skills', '\\\\server\\share/skills', '//server/share/skills']) {
    expect(resolveExpertExternalSources([{ ...homeRefs[0], path }], 'win32')[0].path).toBe(path)
  }
})

it('preflights all imported skills, keeps successes after one copy fails, and reports each outcome', async () => {
  const resources = await import('./expertPackageResources')
  const expert = await packages.saveExpertPackage(definition('imports'), null, userSource())
  const sources = ['one', 'broken', 'three'].map(name => join(root, 'incoming', name))
  for (let index = 0; index < sources.length; index++) await text(join(sources[index], 'SKILL.md'), `---\nname: ${['one', 'broken', 'three'][index]}\ndescription: Guide\n---\nInstructions.\n`)
  await symlink(sources[1], join(sources[1], 'cycle'), process.platform === 'win32' ? 'junction' : 'dir')
  const { shell } = await import('electron'); vi.mocked(shell.trashItem).mockImplementationOnce(path => rm(path, { recursive: true }))
  const result = await resources.importExpertResources(expert.id, 'skill', sources, expert.directory!)
  expect(result).toMatchObject({ status: 'completed', names: ['one', 'three'], failures: [{ name: 'broken' }] })
  await rm(join(root, 'incoming'), { recursive: true })
  expect(await readFile(join(expert.directory!, 'skills/one/SKILL.md'), 'utf8')).toContain('Instructions.')
  expect((await packages.findExpertPackage(expert.id)).packageSkillSource!.entries!.map(item => item.relativePath).sort()).toEqual(['one', 'three'])
})
