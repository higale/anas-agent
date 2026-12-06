import { directoryReference, registeredExpertSource } from '../test/resourceFixtures'
import { defaultCapabilities } from '@shared/agentCapabilities'
import { mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { presentConversationMessage } from './agent/conversationPresentation'

let activeSkills: typeof import('./skillsStore')
let sourceKeys = new Map<string, string>()
const skillIds = new Map<string, string>()
async function skillRoot(kind: string): Promise<string> {
  if (!sourceKeys.has(kind)) { const snapshot = await activeSkills.listSkillSnapshot(); sourceKeys = new Map(snapshot.roots.map(root => [root.kind, root.id])) }
  return sourceKeys.get(kind)!
}
async function skillId(kind: string, name: string): Promise<string> {
  const key = `${kind}:${name}`
  if (skillIds.has(key)) return skillIds.get(key)!
  const snapshot = await activeSkills.listSkillSnapshot()
  const item = snapshot.skills.find(skill => skill.source === kind && (skill.name === name || basename(skill.dirPath) === name))
  const id = item?.id ?? `${await skillRoot(kind)}:000000000000`
  if (item) skillIds.set(key, id)
  return id
}
const tempDirs: string[] = []
const trashItem = vi.hoisted(() => vi.fn<(path: string) => Promise<void>>())
vi.mock('electron', () => ({ shell: { trashItem } }))

function skillText(name: string, description = `${name} description`, body = `Use ${name}.`): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`
}

async function writeText(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content, 'utf8')
}

async function writeSkill(parent: string, name: string): Promise<string> {
  const path = join(parent, name)
  await writeText(join(path, 'SKILL.md'), skillText(name))
  return path
}

async function deletionExpected(store: typeof import('./skillsStore'), id: string) {
  const snapshot = await store.listSkillSnapshot(), skill = snapshot.skills.find(item => item.id === id)
  const root = snapshot.roots.find(item => item.id === skill?.rootId)
  return { ...(skill ?? { dirPath: '', linked: false }), rootPath: root?.resolvedPath ?? root?.path ?? '' }
}

async function loadSkillsStore(externalDirectories: unknown[] = []) {
  vi.resetModules()
  const root = await mkdtemp(join(tmpdir(), 'anas-skills-'))
  tempDirs.push(root)
  trashItem.mockReset().mockImplementation(async path => {
    const trash = join(root, 'trash')
    await mkdir(trash, { recursive: true })
    await rename(path, join(trash, basename(path)))
  })
  const bundledDataDir = join(root, 'bundled-data')
  const bundledConfigDir = join(root, 'bundled-config')
  const configDir = join(root, 'config')
  const skillsDir = join(root, 'skills')
  const systemDir = join(bundledDataDir, 'skills')
  const examplesDir = join(root, 'examples/skills')
  const workspace = join(root, 'workspace')
  const projectCapabilities = structuredClone(defaultCapabilities)
  const projectSettings: { skillDirectories?: import('@shared/resourceIdentity').ResourceDirectory[] } = { }
  await Promise.all([
    mkdir(join(bundledDataDir, 'skills'), { recursive: true }),
    mkdir(join(bundledDataDir, 'examples/skills'), { recursive: true }),
    mkdir(skillsDir, { recursive: true }),
    mkdir(workspace, { recursive: true }),
    writeText(join(bundledConfigDir, 'skills.json'), `${JSON.stringify({ version: 1, sources: externalDirectories.map(value => { const d = value as { id: string; name: string; path: string }; return { key: directoryReference(d.path).id, name: d.name, path: d.path, kind: 'external', entries: [] } }), availability: {} }, null, 2)}\n`)
  ])
  vi.doMock('./config/dataDir', () => ({
    skillsConfigFileName: 'skills.json',
    getBundledConfigFile: (name: string) => join(bundledConfigDir, name),
    getBundledDataDir: () => bundledDataDir,
    getBundledExamplesDir: () => dirname(examplesDir),
    getConfigFile: (name: string) => join(configDir, name),
    getSkillExamplesDir: () => examplesDir,
    getSkillsDir: () => skillsDir,
    getDataDir: () => root,
    getSystemSkillsDir: () => systemDir
  }))
  vi.doMock('./config/appConfig', () => ({ getAppConfigSnapshot: async () => ({ customTools: [] }) }))
  vi.doMock('./projectStore', () => ({
    registerProjectResources: async () => {
      const { discoverResourceDirectories } = await import('./resourceSourceDiscovery')
      projectSettings.skillDirectories = await discoverResourceDirectories(projectSettings.skillDirectories ?? [], 'skill')
      return projectSettings.skillDirectories
    },
    getProject: async (id: string) => ({
 capabilities: projectCapabilities, ...projectSettings, prompt: '', id, name: 'Test', sourceFolders: [workspace] })
  }))
  const loaded = await import('./skillsStore')
  activeSkills = loaded
  skillIds.clear()
  sourceKeys.clear()
  return {
    projectCapabilities,
    projectSettings,
    root,
    bundledSystemDir: join(bundledDataDir, 'skills'),
    bundledExamplesDir: join(bundledDataDir, 'examples/skills'),
    configFile: join(configDir, 'skills.json'),
    examplesDir,
    skillsDir,
    systemDir,
    workspace,
    store: loaded
  }
}

afterEach(async () => {
  vi.doUnmock('node:fs/promises')
  vi.doUnmock('./renameExclusive')
  vi.doUnmock('./atomicJson')
  vi.doUnmock('./config/dataDir')
  vi.doUnmock('./projectStore')
  vi.doUnmock('./config/appConfig')
  vi.resetModules()
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('skillsStore', () => {
  it.each(['rename', 'remove'] as const)('keeps plugin choices independent from a source display edit or removal: %s', async operation => {
    const h = await loadSkillsStore(), external = join(h.root, 'external')
    await writeSkill(external, 'guide')
    const directory = await h.store.addExternalSkillDirectory(external)
    const skill = (await h.store.listSkillSnapshot()).skills.find(item => item.rootId === directory.id)!
    await h.store.updateSkillAvailability(undefined, skill.id, { userAvailable: false })
    const settings = JSON.parse(await readFile(h.configFile, 'utf8'))
    const pluginId = `plugin:${directory.id}:skill:111111111111`
    settings.availability[pluginId] = { model_available: false, user_available: false }
    await writeFile(h.configFile, JSON.stringify(settings))
    if (operation === 'rename') await h.store.updateExternalSkillDirectory(directory.id, { id: directory.id, name: 'Library' })
    else await h.store.removeExternalSkillDirectory(directory.id)
    const saved = JSON.parse(await readFile(h.configFile, 'utf8'))
    expect(saved.availability[pluginId]).toEqual(settings.availability[pluginId])
    expect(saved.availability[skill.id]).toEqual(operation === 'rename' ? settings.availability[skill.id] : undefined)
    if (operation === 'rename') {
      expect((await h.store.listSkillSnapshot()).skills.find(item => item.id === skill.id)?.rootName).toBe('Library')
      await expect(h.store.updateExternalSkillDirectory(directory.id, { id: '222222222222', name: 'Changed' })).rejects.toThrow('cannot be edited')
    }
    expect(await readFile(join(external, 'guide/SKILL.md'), 'utf8')).toBe(skillText('guide'))
  })
  it.each(['add', 'remove', 'move', 'update', 'availability'] as const)('acknowledges committed %s edits without rereading an unrelated catalog', async operation => {
    const h = await loadSkillsStore(), first = join(h.root, 'first'), second = join(h.root, 'second'), third = join(h.root, 'third')
    await mkdir(first); await mkdir(second); await mkdir(third)
    await writeSkill(h.skillsDir, 'guide')
    const id = await skillId('user', 'guide')
    const source = await h.store.addExternalSkillDirectory(first), other = await h.store.addExternalSkillDirectory(second)
    const pluginStore = (await import('./plugins/pluginRuntime')).pluginRuntime().store
    const list = vi.spyOn(pluginStore, 'list').mockRejectedValue(new Error('Plugin catalog temporarily unreadable'))
    if (operation === 'availability') list.mockResolvedValueOnce([])
    const result = await (operation === 'add' ? h.store.addExternalSkillDirectory(third)
      : operation === 'remove' ? h.store.removeExternalSkillDirectory(source.id)
        : operation === 'move' ? h.store.moveExternalSkillDirectory(source.id, 1)
          : operation === 'update' ? h.store.updateExternalSkillDirectory(source.id, { id: source.id, name: 'New name' })
            : h.store.updateSkillAvailability(undefined, id, { modelAvailable: false }))
    const committed = JSON.parse(await readFile(h.configFile, 'utf8'))
    const directories = committed.sources.filter((s: {kind: string}) => s.kind === 'external').map((s: {key: string; name: string; path: string}) => ({id: s.key, name:s.name, path:s.path}))
    if (operation === 'add') expect(result).toEqual(directories[2])
    else if (operation === 'remove') { expect(result).toBeUndefined(); expect(directories).toEqual([other]) }
    else if (operation === 'move') { expect(result).toEqual(directories); expect(directories).toEqual([other, source]) }
    else if (operation === 'update') expect(result).toEqual({ ...source, name: 'New name' })
    else expect(committed.availability[id]).toEqual({ model_available: false, user_available: true })
    expect(list).toHaveBeenCalledTimes(operation === 'availability' ? 1 : 0)
  })

  it.each([false, true])('rolls back a Skill rename in its confirmed source when the root link changes after moving (package link: %s)', async packageLink => {
    const h = await loadSkillsStore()
    const first = join(h.root, 'first'), second = join(h.root, 'second'), link = join(h.root, 'source-link'), shared = join(h.root, 'shared')
    await mkdir(first)
    if (packageLink) { await writeText(join(shared, 'SKILL.md'), skillText('guide')); await symlink(shared, join(first, 'guide'), process.platform === 'win32' ? 'junction' : 'dir') }
    else await writeSkill(first, 'guide')
    await writeSkill(second, 'renamed')
    await symlink(first, link, process.platform === 'win32' ? 'junction' : 'dir')
    await h.store.addExternalSkillDirectory(link)
    const skill = (await h.store.listSkillSnapshot()).skills.find(item => item.source === 'external')!
    const opened = await h.store.readSkillFile(undefined, skill.id, 'SKILL.md')
    vi.doMock('node:fs/promises', async importOriginal => {
      const fs = await importOriginal<typeof import('node:fs/promises')>()
      return { ...fs, rename: async (...args: Parameters<typeof fs.rename>) => {
        await fs.rename(...args)
        if (String(args[0]).endsWith('guide') && String(args[1]).endsWith('renamed')) {
          await fs.unlink(link); await fs.symlink(second, link, process.platform === 'win32' ? 'junction' : 'dir')
        }
      } }
    })
    vi.resetModules(); const store = await import('./skillsStore')
    await expect(store.saveSkillFile(undefined, skill.id, 'SKILL.md', { content: skillText('renamed'), revision: opened.revision!, resolvedPath: opened.resolvedPath, rootPath: opened.rootPath })).rejects.toThrow('directory changed')
    expect(await readdir(first)).toEqual(['guide']); expect(await readdir(second)).toEqual(['renamed'])
    expect((await lstat(join(first, 'guide'))).isSymbolicLink()).toBe(packageLink)
    expect(await readFile(join(first, 'guide/SKILL.md'), 'utf8')).toBe(skillText('guide'))
    expect(await readFile(join(second, 'renamed/SKILL.md'), 'utf8')).toBe(skillText('renamed'))
  })
  it('does not rename a replacement source entry that links to the same Skill target as the opening file', async () => {
    const h = await loadSkillsStore()
    const first = join(h.root, 'first'), second = join(h.root, 'second'), link = join(h.root, 'source-link'), shared = join(h.root, 'shared')
    await mkdir(first); await mkdir(second)
    await writeText(join(shared, 'SKILL.md'), skillText('guide'))
    for (const parent of [first, second]) await symlink(shared, join(parent, 'guide'), process.platform === 'win32' ? 'junction' : 'dir')
    await symlink(first, link, process.platform === 'win32' ? 'junction' : 'dir')
    await h.store.addExternalSkillDirectory(link)
    const skill = (await h.store.listSkillSnapshot()).skills.find(item => item.source === 'external')!
    const opened = await h.store.readSkillFile(undefined, skill.id, 'SKILL.md')
    await unlink(link); await symlink(second, link, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(h.store.saveSkillFile(undefined, skill.id, 'SKILL.md', {
      content: skillText('renamed'), revision: opened.revision!, resolvedPath: opened.resolvedPath, rootPath: await realpath(first)
    })).rejects.toThrow('directory changed')
    expect(await readdir(first)).toEqual(['guide'])
    expect(await readdir(second)).toEqual(['guide'])
    expect(await readFile(join(shared, 'SKILL.md'), 'utf8')).toBe(skillText('guide'))
  })
  it.each([false, true])('deletes only the confirmed physical Skill entry when its root link changes (identical entry links: %s)', async sameTarget => {
    const h = await loadSkillsStore()
    const first = join(h.root, 'first'), second = join(h.root, 'second'), link = join(h.root, 'source-link'), shared = join(h.root, 'shared')
    await mkdir(first); await mkdir(second)
    if (sameTarget) {
      await writeText(join(shared, 'SKILL.md'), skillText('guide'))
      for (const parent of [first, second]) await symlink(shared, join(parent, 'guide'), process.platform === 'win32' ? 'junction' : 'dir')
    } else for (const parent of [first, second]) await writeSkill(parent, 'guide')
    await symlink(first, link, process.platform === 'win32' ? 'junction' : 'dir')
    await h.store.addExternalSkillDirectory(link)
    const snapshot = await h.store.listSkillSnapshot(), opened = snapshot.skills.find(item => item.source === 'external')!
    const expected = { ...opened, rootPath: snapshot.roots.find(item => item.id === opened.rootId)!.resolvedPath! }
    const retarget = async () => { await unlink(link); await symlink(second, link, process.platform === 'win32' ? 'junction' : 'dir') }
    if (sameTarget) await retarget()
    trashItem.mockImplementation(async path => {
      if (!sameTarget) await retarget()
      await rename(path, join(h.root, 'trashed'))
    })
    if (sameTarget) {
      await expect(h.store.deleteSkillPackage(opened.id, expected)).rejects.toThrow('changed before deletion')
      expect(trashItem).not.toHaveBeenCalled()
      expect((await lstat(join(first, 'guide'))).isSymbolicLink()).toBe(true)
      expect(await readFile(join(shared, 'SKILL.md'), 'utf8')).toBe(skillText('guide'))
    } else {
      await h.store.deleteSkillPackage(opened.id, expected)
      expect(trashItem).toHaveBeenCalledOnce()
      expect(dirname(dirname(trashItem.mock.calls[0][0]))).toBe(await realpath(first))
      expect(basename(trashItem.mock.calls[0][0])).toBe('guide')
      await expect(lstat(join(first, 'guide'))).rejects.toMatchObject({ code: 'ENOENT' })
    }
    expect(await lstat(join(second, 'guide'))).toBeDefined()
  })
  it('rejects the unsupported old Skill configuration without rewriting it', async () => {
    const h = await loadSkillsStore()
    const before = JSON.stringify({ version: 0, external_directories: [], availability: {} })
    await writeText(h.configFile, before)
    await expect(h.store.listSkillSnapshot()).rejects.toThrow('Unsupported')
    expect(await readFile(h.configFile, 'utf8')).toBe(before)
  })
  it.each(['user', 'external'] as const)('renames a %s Skill directory with its definition, preserving its registration and references', async source => {
    const h = await loadSkillsStore()
    const directory = source === 'user' ? h.skillsDir : join(h.root, 'library')
    await mkdir(directory, { recursive: true })
    if (source === 'external') await h.store.addExternalSkillDirectory(directory)
    const path = await writeSkill(directory, 'guide')
    await writeText(join(path, 'scripts/run.py'), 'print(1)')
    const script = await lstat(join(path, 'scripts/run.py'))
    const id = (await h.store.listSkillSnapshot()).skills.find(item => item.dirPath === path)!.id
    await h.store.updateSkillAvailability(undefined, id, { userAvailable: false })
    h.projectCapabilities.skills = { mode: 'custom', project: false, entries: [{ id: id, model: true, shortcut: true }] }
    const references = structuredClone(h.projectCapabilities)
    const before = await h.store.readSkillFile(undefined, id, 'SKILL.md')
    const saved = await h.store.saveSkillFile(undefined, id, 'SKILL.md', {
      content: skillText('renamed', 'Updated'), revision: before.revision!, resolvedPath: before.resolvedPath, rootPath: before.rootPath
    })
    expect(saved).toMatchObject({ skillId: id, content: skillText('renamed', 'Updated'), path: join(directory, 'renamed/SKILL.md') })
    expect(await readdir(directory)).toEqual(['renamed'])
    expect((await lstat(join(directory, 'renamed/scripts/run.py'))).ino).toBe(script.ino)
    expect(await readFile(join(directory, 'renamed/scripts/run.py'), 'utf8')).toBe('print(1)')
    expect(JSON.parse(await readFile(h.configFile, 'utf8')).availability).toEqual({ [id]: { model_available: true, user_available: false } })
    expect((await h.store.listSkillSnapshot()).skills).toContainEqual(expect.objectContaining({ id, userAvailable: false, description: 'Updated' }))
    expect(h.projectCapabilities).toEqual(references)
    expect(await h.store.buildSkillsPrompt({ agent: { kind: 'main' }, projectId: 'project', selection: references.skills })).toContain('Updated')
    expect((await h.store.readSkillFile(undefined, id, 'SKILL.md')).content).toBe(skillText('renamed', 'Updated'))
    await h.store.saveSkillFile(undefined, saved.skillId, 'SKILL.md', { content: skillText('renamed', 'Edited again'), revision: saved.revision!, resolvedPath: saved.resolvedPath, rootPath: saved.rootPath })
    expect(await readFile(saved.path, 'utf8')).toBe(skillText('renamed', 'Edited again'))
  })

  it('refuses occupied names, invalid names, and stale edits without changing the package', async () => {
    const h = await loadSkillsStore()
    await writeSkill(h.skillsDir, 'guide')
    const before = await h.store.readSkillFile(undefined, await skillId('user', 'guide'), 'SKILL.md')
    const update = (name: string) => ({ content: skillText(name), revision: before.revision!, resolvedPath: before.resolvedPath, rootPath: before.rootPath })
    await mkdir(join(h.skillsDir, 'occupied'))
    await expect(h.store.saveSkillFile(undefined, await skillId('user', 'guide'), 'SKILL.md', update('occupied'))).rejects.toThrow('already exists')
    for (const name of ['../escape', 'Uppercase', 'x'.repeat(65)]) {
      await expect(h.store.saveSkillFile(undefined, await skillId('user', 'guide'), 'SKILL.md', update(name))).rejects.toThrow('invalid_name')
    }
    expect(await readFile(before.path, 'utf8')).toBe(before.content)
    await writeFile(before.path, skillText('guide', 'Edited outside'))
    await expect(h.store.saveSkillFile(undefined, await skillId('user', 'guide'), 'SKILL.md', update('renamed'))).rejects.toThrow('changed outside')
    expect(await readdir(h.skillsDir)).toEqual(['guide', 'occupied'])
    expect(await readFile(before.path, 'utf8')).toBe(skillText('guide', 'Edited outside'))
  })

  it('rolls back a rename when registration cannot be committed and retains usage configuration', async () => {
    const h = await loadSkillsStore()
    await writeSkill(h.skillsDir, 'guide')
    await h.store.updateSkillAvailability(undefined, await skillId('user', 'guide'), { modelAvailable: false })
    const config = await readFile(h.configFile, 'utf8')
    const before = await h.store.readSkillFile(undefined, await skillId('user', 'guide'), 'SKILL.md')
    vi.doMock('./atomicJson', async () => {
      const actual = await vi.importActual<typeof import('./atomicJson')>('./atomicJson')
      return { ...actual, writeJsonFileAtomic: async (...args: Parameters<typeof actual.writeJsonFileAtomic>) => {
        if (args[0] === h.configFile) throw new Error('Config write failed')
        return actual.writeJsonFileAtomic(...args)
      } }
    })
    vi.resetModules()
    const failing = await import('./skillsStore')
    await expect(failing.saveSkillFile(undefined, await skillId('user', 'guide'), 'SKILL.md', {
      content: skillText('renamed'), revision: before.revision!, resolvedPath: before.resolvedPath, rootPath: before.rootPath
    })).rejects.toThrow('Config write failed')
    expect(await readdir(h.skillsDir)).toEqual(['guide'])
    expect(await readFile(join(h.skillsDir, 'guide/SKILL.md'), 'utf8')).toBe(skillText('guide'))
    expect(await readFile(h.configFile, 'utf8')).toBe(config)
  })

  it.each(['read', 'cleanup', 'external-edit'] as const)('keeps a published Skill rename when a subsequent %s occurs', async fault => {
    const native = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    let target = '', published = false
    vi.doMock('node:fs/promises', () => ({ ...native,
      rename: async (...args: Parameters<typeof native.rename>) => {
        await native.rename(...args)
        if (args[1] !== target) return
        published = true
        if (fault === 'external-edit') {
          await native.writeFile(target, skillText('renamed', 'Edited outside'))
          await native.writeFile(join(dirname(target), 'added.txt'), 'Keep this later file')
        }
      },
      open: async (...args: Parameters<typeof native.open>) => {
        if (published && fault === 'read' && args[0] === target) throw new Error('Published file is temporarily unreadable')
        return native.open(...args)
      },
      rm: async (...args: Parameters<typeof native.rm>) => {
        if (published && fault === 'cleanup' && String(args[0]).endsWith('.tmp')) throw new Error('Temporary cleanup failed')
        return native.rm(...args)
      }
    }))
    const h = await loadSkillsStore()
    await writeSkill(h.skillsDir, 'guide')
    target = join(h.skillsDir, 'renamed/SKILL.md')
    const before = await h.store.readSkillFile(undefined, await skillId('user', 'guide'), 'SKILL.md')
    const saved = await h.store.saveSkillFile(undefined, await skillId('user', 'guide'), 'SKILL.md', {
      content: skillText('renamed'), revision: before.revision!, resolvedPath: before.resolvedPath, rootPath: before.rootPath
    })
    expect(saved).toMatchObject({ skillId: await skillId('user', 'renamed'), content: skillText('renamed'), path: target })
    expect(published).toBe(true)
    published = false
    expect(await readdir(h.skillsDir)).toEqual(['renamed'])
    const current = await h.store.readSkillFile(undefined, await skillId('user', 'renamed'), 'SKILL.md')
    if (fault === 'external-edit') {
      expect(current.content).toBe(skillText('renamed', 'Edited outside'))
      expect(await readFile(join(dirname(target), 'added.txt'), 'utf8')).toBe('Keep this later file')
      await expect(h.store.saveSkillFile(undefined, await skillId('user', 'renamed'), 'SKILL.md', {
        content: skillText('renamed', 'Next edit'), revision: saved.revision!, resolvedPath: saved.resolvedPath, rootPath: saved.rootPath
      })).rejects.toThrow('changed outside')
    } else {
      expect(current.revision).toBe(saved.revision)
      expect(current.content).toBe(saved.content)
    }
    expect((await h.store.listSkillSnapshot()).skills).toContainEqual(expect.objectContaining({ id: await skillId('user', 'renamed'), name: 'renamed' }))
  })

  it.each([false, true])('preserves a Skill and added files when publication fails (original directory recreated: %s)', async recreated => {
    const native = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    let original = '', target = '', fail = true
    vi.doMock('node:fs/promises', () => ({ ...native,
      rename: async (...args: Parameters<typeof native.rename>) => {
        if (args[1] === target && fail) {
          fail = false
          await native.writeFile(join(dirname(target), 'added.txt'), 'Keep this later file')
          if (recreated) {
            await native.mkdir(original)
            await native.writeFile(join(original, 'SKILL.md'), skillText('guide', 'Recreated outside'))
          }
          throw new Error('Publication failed')
        }
        return native.rename(...args)
      }
    }))
    const h = await loadSkillsStore()
    original = await writeSkill(h.skillsDir, 'guide')
    target = join(h.skillsDir, 'renamed/SKILL.md')
    const before = await h.store.readSkillFile(undefined, await skillId('user', 'guide'), 'SKILL.md')
    const update = { content: skillText('renamed'), revision: before.revision!, resolvedPath: before.resolvedPath, rootPath: before.rootPath }
    await expect(h.store.saveSkillFile(undefined, await skillId('user', 'guide'), 'SKILL.md', update)).rejects.toThrow(recreated ? 'Package directory already exists' : 'Publication failed')
    const retained = recreated ? dirname(target) : original
    expect(await readFile(join(retained, 'SKILL.md'), 'utf8')).toBe(skillText('guide'))
    expect(await readFile(join(retained, 'added.txt'), 'utf8')).toBe('Keep this later file')
    if (recreated) {
      expect(await readFile(join(original, 'SKILL.md'), 'utf8')).toBe(skillText('guide', 'Recreated outside'))
      expect(await readdir(h.skillsDir)).toEqual(['guide', 'renamed'])
    } else {
      await expect(h.store.saveSkillFile(undefined, await skillId('user', 'guide'), 'SKILL.md', update)).resolves.toMatchObject({ skillId: await skillId('user', 'renamed') })
      expect(await readFile(join(dirname(target), 'added.txt'), 'utf8')).toBe('Keep this later file')
    }
  })

  it('renames a linked Skill entry without moving its target directory', async () => {
    const h = await loadSkillsStore()
    const target = await writeSkill(join(h.root, 'source'), 'guide')
    await symlink(target, join(h.skillsDir, 'guide'), 'dir')
    const before = await h.store.readSkillFile(undefined, await skillId('user', 'guide'), 'SKILL.md')
    const saved = await h.store.saveSkillFile(undefined, await skillId('user', 'guide'), 'SKILL.md', {
      content: skillText('renamed'), revision: before.revision!, resolvedPath: before.resolvedPath, rootPath: before.rootPath
    })
    expect((await lstat(join(h.skillsDir, 'renamed'))).isSymbolicLink()).toBe(true)
    expect(saved.resolvedPath).toBe(before.resolvedPath)
    expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe(skillText('renamed'))
    expect((await h.store.listSkillSnapshot()).skills).toContainEqual(expect.objectContaining({ id: await skillId('user', 'renamed'), linked: true, name: 'renamed' }))
  })

  it.each(['user', 'external'] as const)('trashes an entire %s Skill package and clears only its usage settings', async source => {
    const h = await loadSkillsStore()
    const directory = source === 'user' ? h.skillsDir : join(h.root, 'library')
    await mkdir(directory, { recursive: true })
    const rootId = source === 'user' ? await skillRoot('user') : (await h.store.addExternalSkillDirectory(directory)).id
    const path = await writeSkill(directory, 'guide')
    await writeText(join(path, 'scripts/run.py'), 'print(1)')
    await writeSkill(directory, 'survivor')
    const skills = (await h.store.listSkillSnapshot()).skills
    const id = skills.find(item => item.rootId === rootId && item.name === 'guide')!.id
    const survivorId = skills.find(item => item.rootId === rootId && item.name === 'survivor')!.id
    await h.store.updateSkillAvailability(undefined, id, { modelAvailable: false })
    await h.store.updateSkillAvailability(undefined, survivorId, { userAvailable: false })
    const before = JSON.parse(await readFile(h.configFile, 'utf8'))
    await h.store.deleteSkillPackage(id, await deletionExpected(h.store, id))
    const snapshot = await h.store.listSkillSnapshot()
    expect(trashItem).toHaveBeenCalledOnce()
    expect(dirname(dirname(trashItem.mock.calls[0][0]))).toBe(directory)
    expect(basename(trashItem.mock.calls[0][0])).toBe('guide')
    expect(snapshot.skills.map(skill => skill.id)).not.toContain(id)
    expect(snapshot.skills).toContainEqual(expect.objectContaining({ id: survivorId, userAvailable: false }))
    expect(await readdir(directory)).toEqual(['survivor'])
    expect(await readFile(join(h.root, 'trash/guide/scripts/run.py'), 'utf8')).toBe('print(1)')
    delete before.availability[id]
    const parent = before.sources.find((item: { key: string }) => item.key === rootId)
    parent.entries = parent.entries.filter((item: { key: string }) => item.key !== id.split(':')[1])
    before.revision = JSON.parse(await readFile(h.configFile, 'utf8')).revision
    expect(JSON.parse(await readFile(h.configFile, 'utf8'))).toEqual(before)
  })

  it('preserves package and usage settings when the recycle bin fails and allows retry', async () => {
    const h = await loadSkillsStore()
    const path = await writeSkill(h.skillsDir, 'guide')
    await h.store.updateSkillAvailability(undefined, await skillId('user', 'guide'), { modelAvailable: false })
    const before = await readFile(h.configFile, 'utf8')
    trashItem.mockRejectedValueOnce(new Error('Recycle bin unavailable'))
    await expect(h.store.deleteSkillPackage(await skillId('user', 'guide'), await deletionExpected(h.store, await skillId('user', 'guide')))).rejects.toThrow('Recycle bin unavailable')
    expect(await readFile(join(path, 'SKILL.md'), 'utf8')).toBe(skillText('guide'))
    expect(await readFile(h.configFile, 'utf8')).toBe(before)
    await h.store.deleteSkillPackage(await skillId('user', 'guide'), await deletionExpected(h.store, await skillId('user', 'guide')))
    expect((await h.store.listSkillSnapshot()).skills).toEqual([])
  })

  it('refuses system Skills, aliases into bundled resources, and unknown IDs', async () => {
    const h = await loadSkillsStore()
    await writeSkill(h.systemDir, 'guide')
    const link = join(h.skillsDir, 'alias')
    await symlink(join(h.systemDir, 'guide'), link, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(h.store.deleteSkillPackage(await skillId('system', 'guide'), await deletionExpected(h.store, await skillId('system', 'guide')))).rejects.toThrow('Only user')
    await expect(h.store.deleteSkillPackage(await skillId('user', 'alias'), await deletionExpected(h.store, await skillId('user', 'alias')))).rejects.toThrow('overlaps bundled resources')
    await expect(h.store.deleteSkillPackage(await skillId('user', 'missing'), await deletionExpected(h.store, await skillId('user', 'missing')))).rejects.toThrow('not found')
    expect(trashItem).not.toHaveBeenCalled()
    expect(await readFile(join(h.systemDir, 'guide/SKILL.md'), 'utf8')).toBe(skillText('guide'))
  })

  it.each([false, true])('trashes only a Skill directory link, including broken links (%s)', async broken => {
    const h = await loadSkillsStore()
    const target = join(h.root, 'target')
    if (!broken) await writeText(join(target, 'SKILL.md'), skillText('guide'))
    const link = join(h.skillsDir, 'guide')
    await symlink(target, link, 'dir')
    await h.store.deleteSkillPackage(await skillId('user', 'guide'), await deletionExpected(h.store, await skillId('user', 'guide')))
    expect((await h.store.listSkillSnapshot()).skills).toEqual([])
    expect(trashItem).toHaveBeenCalledOnce()
    expect(dirname(dirname(trashItem.mock.calls[0][0]))).toBe(dirname(link))
    expect(basename(trashItem.mock.calls[0][0])).toBe(basename(link))
    expect((await lstat(join(h.root, 'trash/guide'))).isSymbolicLink()).toBe(true)
    if (!broken) expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe(skillText('guide'))
  })

  it('deletes malformed packages without requiring a valid Skill definition', async () => {
    const h = await loadSkillsStore()
    await writeText(join(h.skillsDir, 'broken/notes.txt'), 'Keep in recycle bin')
    expect((await h.store.listSkillSnapshot()).skills[0].loadError).toBeDefined()
    await h.store.deleteSkillPackage(await skillId('user', 'broken'), await deletionExpected(h.store, await skillId('user', 'broken')))
    expect((await h.store.listSkillSnapshot()).skills).toEqual([])
    expect(await readFile(join(h.root, 'trash/broken/notes.txt'), 'utf8')).toBe('Keep in recycle bin')
  })

  it('rejects queued usage edits after deletion and serializes recreation of the same package', async () => {
    const h = await loadSkillsStore()
    await writeSkill(h.skillsDir, 'guide')
    await h.store.updateSkillAvailability(undefined, await skillId('user', 'guide'), { userAvailable: false })
    let finishTrash!: () => void
    let startedTrash!: () => void
    const started = new Promise<void>(resolve => { startedTrash = resolve })
    const pending = new Promise<void>(resolve => { finishTrash = resolve })
    const trash = trashItem.getMockImplementation()!
    trashItem.mockImplementation(async path => { startedTrash(); await pending; await trash(path) })
    const deleting = h.store.deleteSkillPackage(await skillId('user', 'guide'), await deletionExpected(h.store, await skillId('user', 'guide')))
    await started
    const update = expect(h.store.updateSkillAvailability(undefined, await skillId('user', 'guide'), { modelAvailable: false })).rejects.toThrow('not found')
    finishTrash()
    await deleting
    await update
    expect(JSON.parse(await readFile(h.configFile, 'utf8')).availability).toEqual({})
    const originalId = await skillId('user', 'guide')
    const recreatedId = await h.store.createSkillPackage(await skillRoot('user'), skillText('guide'), h.skillsDir)
    expect(recreatedId).not.toBe(originalId)
    skillIds.set('user:guide', recreatedId)
    trashItem.mockImplementation(path => rename(path, join(h.root, 'trash/recreated-guide')))
    // A create queued after delete must see the freed directory name.
    await Promise.all([h.store.deleteSkillPackage(await skillId('user', 'guide'), await deletionExpected(h.store, await skillId('user', 'guide'))), h.store.createSkillPackage(await skillRoot('user'), skillText('guide', 'New package'), h.skillsDir)])
    expect(await readFile(join(h.skillsDir, 'guide/SKILL.md'), 'utf8')).toBe(skillText('guide', 'New package'))
  })

  it('rejects creation when the selected source moves after the new-file draft opens', async () => {
    const h = await loadSkillsStore(), sourceA = join(h.root, 'source-a'), sourceB = join(h.root, 'source-b')
    await mkdir(sourceA); await mkdir(sourceB)
    const source = await h.store.addExternalSkillDirectory(sourceA)
    const draft = await h.store.newSkillDraft(source.id)
    const config = JSON.parse(await readFile(h.configFile, 'utf8'))
    config.sources.find((item: { kind: string }) => item.kind === 'external').path = sourceB
    await writeFile(h.configFile, JSON.stringify(config))
    const imported = await writeSkill(join(h.root, 'import-source'), 'imported-guide')
    await expect(h.store.importSkillDirectories([imported], source.id, draft.resolvedPath!)).rejects.toThrow('changed before import')
    await expect(h.store.createSkillPackage(source.id, skillText('new-guide'), draft.resolvedPath!)).rejects.toThrow('changed since the draft was opened')
    expect(await readdir(sourceA)).toEqual([])
    expect(await readdir(sourceB)).toEqual([])
    const reopened = await h.store.newSkillDraft(source.id)
    await h.store.createSkillPackage(source.id, skillText('new-guide'), reopened.resolvedPath!)
    expect(await readFile(join(sourceB, 'new-guide/SKILL.md'), 'utf8')).toBe(skillText('new-guide'))
    expect(await h.store.importSkillDirectories([imported], source.id, reopened.resolvedPath!)).toMatchObject({ names: ['imported-guide'] })
  })
  it('binds Skill imports to the physical directory shown before a source link changes', async () => {
    const h = await loadSkillsStore(), sourceA = join(h.root, 'source-a'), sourceB = join(h.root, 'source-b'), link = join(h.root, 'linked-source')
    await mkdir(sourceA); await mkdir(sourceB)
    await symlink(sourceA, link, process.platform === 'win32' ? 'junction' : 'dir')
    const added = await h.store.addExternalSkillDirectory(link)
    const source = (await h.store.listSkillSnapshot()).roots.find(item => item.id === added.id)!
    expect(source.resolvedPath).toBe(await realpath(sourceA))
    const imported = await writeSkill(join(h.root, 'import-source'), 'guide')
    await unlink(link)
    await symlink(sourceB, link, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(h.store.importSkillDirectories([imported], source.id, source.resolvedPath!)).rejects.toThrow('changed before import')
    expect(await readdir(sourceA)).toEqual([]); expect(await readdir(sourceB)).toEqual([])
  })
  it.each(['source', 'link'] as const)('keeps both Skill packages when the confirmation target changes via %s', async change => {
    const h = await loadSkillsStore(), sourceA = join(h.root, 'source-a'), sourceB = join(h.root, 'source-b')
    const original = await writeSkill(sourceA, 'guide'), replacement = await writeSkill(sourceB, 'guide')
    let id: string
    const link = join(h.skillsDir, 'guide')
    if (change === 'link') {
      await symlink(original, link, process.platform === 'win32' ? 'junction' : 'dir')
      id = await skillId('user', 'guide')
    } else {
      const root = await h.store.addExternalSkillDirectory(sourceA)
      id = (await h.store.listSkillSnapshot()).skills.find(item => item.rootId === root.id)!.id
    }
    const opened = await deletionExpected(h.store, id)
    if (change === 'link') {
      await unlink(link)
      await symlink(replacement, link, process.platform === 'win32' ? 'junction' : 'dir')
    } else {
      const config = JSON.parse(await readFile(h.configFile, 'utf8'))
      config.sources.find((item: { kind: string }) => item.kind === 'external').path = sourceB
      await writeFile(h.configFile, JSON.stringify(config))
    }
    const before = await readFile(h.configFile, 'utf8')
    await expect(h.store.deleteSkillPackage(id, opened)).rejects.toThrow('changed before deletion')
    expect(trashItem).not.toHaveBeenCalled()
    expect(await readFile(join(original, 'SKILL.md'), 'utf8')).toBe(skillText('guide'))
    expect(await readFile(join(replacement, 'SKILL.md'), 'utf8')).toBe(skillText('guide'))
    expect(await readFile(h.configFile, 'utf8')).toBe(before)
    if (change === 'link') {
      await h.store.deleteSkillPackage(id, await deletionExpected(h.store, id))
      expect(trashItem).toHaveBeenCalledOnce()
    expect(dirname(dirname(trashItem.mock.calls[0][0]))).toBe(dirname(link))
    expect(basename(trashItem.mock.calls[0][0])).toBe(basename(link))
      expect(await readFile(join(replacement, 'SKILL.md'), 'utf8')).toBe(skillText('guide'))
    }
  })
  it('prepares without writing and creates or imports only in the selected external root', async () => {
    const { root, skillsDir, store } = await loadSkillsStore()
    const library = join(root, 'library')
    await mkdir(library)
    const source = await store.addExternalSkillDirectory(library)
    const draft = await store.newSkillDraft(source.id)
    expect(draft.content).toContain('name: custom-skill-1')
    expect(await readdir(library)).toEqual([])
    const id = await store.createSkillPackage(source.id, skillText('new-guide'), library)
    expect(id).toMatch(new RegExp(`^${source.id}:[0-9a-f]{12}$`))
    expect(await readFile(join(library, 'new-guide/SKILL.md'), 'utf8')).toBe(skillText('new-guide'))
    expect(await readdir(skillsDir)).not.toContain('new-guide')
    const imported = await writeSkill(join(root, 'import-source'), 'imported-guide')
    expect(await store.importSkillDirectories([imported], source.id, library)).toMatchObject({ names: ['imported-guide'], failures: [] })
    await expect(store.createSkillPackage(source.id, skillText('new-guide', 'Changed'), library)).rejects.toThrow('already exists')
    expect(await readFile(join(library, 'new-guide/SKILL.md'), 'utf8')).toBe(skillText('new-guide'))
    await expect(store.createSkillPackage(source.id, 'invalid', library)).rejects.toThrow('Invalid Skill definition')
    for (const id of ['system', 'plugin:example', 'all', 'removed']) {
      await expect(store.newSkillDraft(id)).rejects.toThrow('Select an editable')
      await expect(store.createSkillPackage(id, skillText('invalid-root'), library)).rejects.toThrow('Select an editable')
    }
    await store.removeExternalSkillDirectory(source.id)
    await expect(store.createSkillPackage(source.id, skillText('removed-root'), library)).rejects.toThrow('Select an editable')
    expect(await readdir(skillsDir)).not.toContain('removed-root')
  })

  it('preserves the selected root and allows retry after a new Skill write fails', async () => {
    const { root, skillsDir, store } = await loadSkillsStore()
    const library = join(root, 'library')
    await mkdir(library)
    const source = await store.addExternalSkillDirectory(library)
    vi.doMock('node:fs/promises', async () => {
      const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
      return { ...actual, writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
        if (String(args[0]).includes('.anas-publish-')) throw new Error('Write failed')
        return actual.writeFile(...args)
      } }
    })
    vi.resetModules()
    const failing = await import('./skillsStore')
    await expect(failing.createSkillPackage(source.id, skillText('retry-guide'), library)).rejects.toThrow('Write failed')
    expect(await readdir(library)).toEqual([])
    expect(await readdir(skillsDir)).not.toContain('retry-guide')
    vi.doUnmock('node:fs/promises'); vi.resetModules()
    const retry = await import('./skillsStore')
    expect(await retry.createSkillPackage(source.id, skillText('retry-guide'), library)).toMatch(new RegExp(`^${source.id}:[0-9a-f]{12}$`))
  })

  it('applies frozen model order without changing shortcut precedence or overriding global availability', async () => {
    const h = await loadSkillsStore()
    const system = await writeSkill(h.systemDir, 'shared'), user = await writeSkill(h.skillsDir, 'shared')
    const snapshot = await h.store.listSkillSnapshot()
    const systemId = snapshot.skills.find(skill => skill.source === 'system')!.id
    const userId = snapshot.skills.find(skill => skill.source === 'user')!.id
    const request = { agent: { kind: 'main' as const }, modelOrder: [systemId, userId] }
    const prompt = await h.store.buildSkillsPrompt(request)
    expect(prompt).toContain(join(system, 'SKILL.md'))
    expect(prompt).not.toContain(join(user, 'SKILL.md'))
    const ordinary = await h.store.listSkillSnapshot()
    expect(ordinary.skills.find(skill => skill.id === userId)).toMatchObject({ shortcut: '/shared' })
    expect(ordinary.skills.find(skill => skill.id === userId)?.modelShadowedBy).toBeUndefined()
    expect(ordinary.skills.find(skill => skill.id === systemId)).toMatchObject({ shortcut: '/shared@2', modelShadowedBy: 'User' })
    await h.store.updateSkillAvailability(undefined, systemId, { modelAvailable: false })
    const disabled = await h.store.buildSkillsPrompt(request)
    expect(disabled).not.toContain(join(system, 'SKILL.md'))
    expect(disabled).toContain(join(user, 'SKILL.md'))
  })

  it('discovers expert directories only in their explicit scope and never contributes shortcuts or global settings', async () => {
    const h = await loadSkillsStore(), directory = join(h.root, 'expert-skills')
    await writeSkill(directory, 'private-guide')
    await h.store.listSkillSnapshot()
    const before = await readFile(h.configFile, 'utf8')
    const source = await registeredExpertSource(h.root, 'reader', [directory])
    const expertSources = [{ ...source, directories: [...source.directories, ...source.directories] }]
    const snapshot = await h.store.listSkillSnapshot({ expertSources })
    const guide = snapshot.skills.find(skill => skill.source === 'expert')!
    expect(snapshot.roots.filter(root => root.kind === 'expert')).toHaveLength(1)
    expect(guide).toMatchObject({ name: 'private-guide', modelAvailable: true, userAvailable: false, dirPath: join(directory, 'private-guide') })
    expect(guide.shortcut).toBeUndefined()
    expect((await h.store.listSkillSnapshot()).skills).not.toContainEqual(expect.objectContaining({ source: 'expert' }))
    const other = await h.store.listSkillSnapshot({ expertSources: [await registeredExpertSource(h.root, 'writer', [directory])] })
    expect(other.skills.find(skill => skill.name === guide.name)?.id).not.toBe(guide.id)
    await expect(h.store.buildSkillsPrompt({ agent: { kind: 'main' } })).resolves.not.toContain('private-guide')
    for (const agent of [{ kind: 'main' }, { kind: 'subagent' }] as const) {
      await expect(h.store.buildSkillsPrompt({ agent, expertSources })).resolves.toContain(join(directory, 'private-guide', 'SKILL.md'))
    }
    expect(await readFile(h.configFile, 'utf8')).toBe(before)
    expect(await readFile(join(directory, 'private-guide', 'SKILL.md'), 'utf8')).toBe(skillText('private-guide'))
    const globalSettings = JSON.parse(before)
    globalSettings.availability[guide.id] = { model_available: false, user_available: true }
    await writeFile(h.configFile, JSON.stringify(globalSettings))
    expect((await h.store.listSkillSnapshot({ expertSources })).skills.find(skill => skill.id === guide.id))
      .toMatchObject({ modelAvailable: true, userAvailable: false })
  })

  it('preserves baseline skill names and resolves overlapping expert directories by explicit source order', async () => {
    const h = await loadSkillsStore(), first = join(h.root, 'first-expert'), second = join(h.root, 'second-expert')
    await writeSkill(h.skillsDir, 'shared')
    await writeSkill(first, 'shared'); await writeSkill(first, 'private')
    await writeSkill(second, 'private')
    const firstSource = await registeredExpertSource(h.root, 'first', [first]), secondSource = await registeredExpertSource(h.root, 'second', [second])
    const snapshot = await h.store.listSkillSnapshot({ expertSources: [firstSource, secondSource] })
    const shared = snapshot.skills.find(skill => skill.name === 'shared' && skill.source === 'expert')!
    expect(shared.modelShadowedBy).toBe('User')
    expect(snapshot.skills.find(skill => skill.name === 'private' && skill.rootName === 'second-expert')?.modelShadowedBy).toBe('first-expert')
    const reversed = await h.store.listSkillSnapshot({ expertSources: [secondSource, firstSource] })
    expect(reversed.skills.find(skill => skill.name === 'private' && skill.rootName === 'first-expert')?.modelShadowedBy).toBe('second-expert')
    const prompt = await h.store.buildSkillsPrompt({ agent: { kind: 'main' }, expertSources: [firstSource, secondSource],
      selection: { mode: 'custom', project: false, entries: [{ id: shared.id, model: true, shortcut: true }] } })
    expect(prompt).toContain(join(first, 'shared', 'SKILL.md'))
    expect(prompt).not.toContain(join(h.skillsDir, 'shared', 'SKILL.md'))
    const off = await h.store.buildSkillsPrompt({ agent: { kind: 'main' }, expertSources: [firstSource],
      selection: { mode: 'off', project: false, entries: [{ id: shared.id, model: true, shortcut: true }] } })
    expect(off).toBe('')
  })

  it('reports missing or malformed expert resources while retaining independent usable skills', async () => {
    const h = await loadSkillsStore(), directory = join(h.root, 'expert-skills'), missing = join(h.root, 'offline')
    await writeSkill(directory, 'valid-guide')
    await writeText(join(directory, 'broken', 'SKILL.md'), 'Invalid skill')
    const expertSources = [await registeredExpertSource(h.root, 'reader', [missing, directory])]
    const snapshot = await h.store.listSkillSnapshot({ expertSources })
    expect(snapshot.roots.find(root => root.path === missing)).toMatchObject({ available: false, issue: 'not_found' })
    expect(snapshot.skills.find(skill => skill.name === 'broken')).toMatchObject({ userAvailable: false, loadError: { code: 'missing_frontmatter' } })
    const prompt = await h.store.buildSkillsPrompt({ agent: { kind: 'main' }, expertSources })
    expect(prompt).toContain('valid-guide')
    expect(prompt).not.toContain('broken')
    await expect(h.store.listSkillSnapshot({ expertSources: [{ id: expertSources[0].id, directories: [directoryReference('relative')] }] })).rejects.toThrow('absolute')
    await expect(h.store.listSkillSnapshot({ expertSources: [expertSources[0], expertSources[0]] })).rejects.toThrow('identity')
  })

  it('keeps bundled project and saved external references unavailable without rewriting configuration', async () => {
    const h = await loadSkillsStore()
    await writeSkill(h.systemDir, 'bundled-guide')
    await writeSkill(h.examplesDir, 'example-guide')
    const alias = join(h.root, 'bundle-alias')
    await symlink(h.systemDir, alias, process.platform === 'win32' ? 'junction' : 'dir')
    await h.store.listSkillSnapshot()
    const config = JSON.parse(await readFile(h.configFile, 'utf8'))
    const saved = JSON.stringify({ ...config, sources: [...config.sources, { key: '111111111111', name: 'Bundle', path: alias, kind: 'external', entries: [] }] })
    await writeFile(h.configFile, saved)
    h.projectSettings.skillDirectories = [directoryReference(h.systemDir), directoryReference(h.examplesDir), directoryReference(alias), directoryReference(dirname(h.systemDir))]
    const snapshot = await h.store.listSkillSnapshot({ projectId: 'project' })
    expect(snapshot.roots.filter(item => item.kind === 'project' || item.kind === 'external').every(item => !item.available)).toBe(true)
    expect(snapshot.skills.map(item => item.id)).toEqual([await skillId('system', 'bundled-guide')])
    expect((await h.store.readSkillFile('project', await skillId('system', 'bundled-guide'), 'SKILL.md')).editable).toBe(false)
    await expect(h.store.saveSkillFile('project', await skillId('system', 'bundled-guide'), 'SKILL.md', {} as never)).rejects.toThrow('read-only')
    await expect(h.store.addExternalSkillDirectory(alias)).rejects.toThrow('already managed')
    await expect(h.store.addExternalSkillDirectory(dirname(h.systemDir))).rejects.toThrow('already managed')
    expect(await readFile(h.configFile, 'utf8')).toBe(saved)
    await h.store.importSkillDirectories([join(h.examplesDir, 'example-guide')], await skillRoot('user'), h.skillsDir)
    const user = (await h.store.listSkillSnapshot()).skills.find(item => item.source === 'user')!
    expect((await h.store.readSkillFile(undefined, user.id, 'SKILL.md')).editable).toBe(true)
  })

  it.each([1024, 1025, 1510])('keeps a %i-character description usable through import, model context, shortcuts, editing, and restore', async length => {
    const h = await loadSkillsStore()
    const description = '长'.repeat(length)
    const source = join(h.root, 'import', 'long-description')
    const content = skillText('long-description', description)
    await writeText(join(source, 'SKILL.md'), content)
    await h.store.importSkillDirectories([source], await skillRoot('user'), h.skillsDir)
    const skill = (await h.store.listSkillSnapshot()).skills.find(item => item.name === 'long-description')!
    expect(skill).toMatchObject({ description, modelAvailable: true, userAvailable: true, shortcut: '/long-description' })
    expect(skill.loadError).toBeUndefined()
    expect(await h.store.buildSkillsPrompt({ agent: { kind: 'main' }, selection: defaultCapabilities.skills })).toContain(description)
    expect((await h.store.buildUserSkillInvocation(undefined, skill.name, undefined, 'Use it')).promptText).toContain(content)
    const before = await h.store.readSkillFile(undefined, skill.id, 'SKILL.md')
    const edited = skillText(skill.name, `${description}更长`)
    await h.store.saveSkillFile(undefined, skill.id, 'SKILL.md', {
      content: edited, revision: before.revision!, resolvedPath: before.resolvedPath, rootPath: before.rootPath
    })
    expect(await readFile(join(skill.dirPath, 'SKILL.md'), 'utf8')).toBe(edited)
    await expect(h.store.validateRestoredSkillsDirectory(h.skillsDir, true)).resolves.toBeUndefined()
    await h.store.updateSkillAvailability(undefined, skill.id, { modelAvailable: false, userAvailable: false })
    const disabled = (await h.store.listSkillSnapshot()).skills.find(item => item.id === skill.id)!
    expect(disabled).toMatchObject({ description: `${description}更长`, modelAvailable: false, userAvailable: false })
    expect(disabled.loadError).toBeUndefined()
    expect(await h.store.buildSkillsPrompt({ agent: { kind: 'main' }, selection: defaultCapabilities.skills })).not.toContain(description)
    expect(await h.store.buildUserSkillInvocation(undefined, skill.name, undefined, '')).toMatchObject({ errorCode: 'user_unavailable' })
  })

  it('discovers project-only custom roots, previews unsaved changes, and preserves local-first precedence and explicit shortcuts', async () => {
    const h = await loadSkillsStore()
    const first = join(h.root, 'custom-one')
    const second = join(h.root, 'custom-two')
    await writeSkill(join(h.workspace, '.agents/skills'), 'shared')
    await writeSkill(first, 'shared')
    await writeSkill(first, 'custom')
    await writeSkill(second, 'custom')
    await writeSkill(h.skillsDir, 'custom')
    expect((await h.store.listSkillSnapshot({ projectId: 'project' })).skills.some(skill => skill.source === 'project')).toBe(false)
    h.projectSettings.skillDirectories = [directoryReference(first), directoryReference(second)]
    const snapshot = await h.store.listSkillSnapshot({ projectId: 'project' })
    const custom = snapshot.skills.find(skill => skill.name === 'custom' && skill.rootName === 'custom-one')!
    expect(custom).toMatchObject({ source: 'project', modelAvailable: true, userAvailable: true, shortcut: '/custom' })
    expect(custom.modelShadowedBy).toBeUndefined()
    expect(snapshot.skills.find(skill => skill.name === 'shared' && skill.rootName === 'custom-one')?.modelShadowedBy).toBeUndefined()
    expect(snapshot.skills.find(skill => skill.name === 'custom' && skill.rootName === 'custom-two')?.modelShadowedBy).toBe('custom-one')
    expect(snapshot.skills.find(skill => skill.name === 'custom' && skill.source === 'user')?.modelShadowedBy).toBe('custom-one')
    expect((await h.store.listSkillSnapshot()).skills.some(skill => skill.source === 'project')).toBe(false)
    expect((await h.store.listSkillSnapshot({ projectId: 'project', skillDirectories: [] })).skills.some(skill => skill.id === custom.id)).toBe(false)
    expect((await h.store.listSkillSnapshot({ projectId: 'project', skillDirectories: [...h.projectSettings.skillDirectories!].reverse() })).skills.find(skill => skill.id === custom.id)?.modelShadowedBy).toBe('custom-two')
    const preview = await h.store.buildSkillsPrompt({ agent: { kind: 'main' }, projectId: 'project', selection: defaultCapabilities.skills, skillDirectories: [directoryReference(second)] })
    expect(preview).toContain(join(second, 'custom', 'SKILL.md'))
    expect(preview).not.toContain(join(first, 'custom', 'SKILL.md'))
    const explicit = await h.store.buildUserSkillInvocation('project', 'shared', '1', 'Use this')
    expect(explicit.promptText).toContain(join(first, 'shared', 'SKILL.md'))
    expect((await h.store.listSkillSnapshot({ projectId: 'project' })).skills.find(skill => skill.id === custom.id)?.modelShadowedBy).toBeUndefined()
  })

  it('retains unavailable roots and preserves each aliased source identity', async () => {
    const h = await loadSkillsStore()
    const root = join(h.root, 'custom')
    await writeSkill(root, 'guide')
    const alias = join(h.root, 'custom-alias')
    await symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const missing = join(h.root, 'offline')
    const snapshot = await h.store.listSkillSnapshot({ projectId: 'project', skillDirectories: [directoryReference(root), directoryReference(alias), directoryReference(missing)] })
    const guides = snapshot.skills.filter(skill => skill.name === 'guide')
    expect(guides).toHaveLength(2)
    expect(new Set(guides.map(skill => skill.id)).size).toBe(2)
    expect(guides.map(skill => skill.dirPath)).toEqual([join(root, 'guide'), join(alias, 'guide')])
    expect(snapshot.roots.find(item => item.path === missing)).toMatchObject({ kind: 'project', removable: true, available: false, issue: 'not_found' })
    expect(snapshot.roots.find(item => item.path === alias)).toMatchObject({ removable: true, available: true })
    await expect(h.store.listSkillSnapshot({ projectId: 'project', skillDirectories: [directoryReference('relative')] })).rejects.toThrow('absolute')
  })

  it.each(['default', 'custom'] as const)('preserves %s user selections and explicit aliases when a project references the same directory', async mode => {
    const h = await loadSkillsStore()
    const directory = await writeSkill(h.skillsDir, 'guide')
    h.projectCapabilities.skills = { mode, project: false, entries: [{ id: await skillId('user', 'guide'), model: true, shortcut: true }] }
    expect((await h.store.buildUserSkillInvocation('project', 'guide', '1', 'check')).promptText).toContain('Use guide.')
    h.projectSettings.skillDirectories = [directoryReference(h.skillsDir)]
    const snapshot = await h.store.listSkillSnapshot({ projectId: 'project' })
    const projectSkill = snapshot.skills.find(skill => skill.name === 'guide' && skill.source === 'project')!
    expect(snapshot.skills.find(skill => skill.source === 'user' && skill.name === 'guide')).toBeDefined()
    expect((await h.store.buildUserSkillInvocation('project', 'guide', '2', 'check')).promptText).toContain('Use guide.')
    expect(await h.store.buildSkillsPrompt({ agent: { kind: 'main' }, projectId: 'project', selection: h.projectCapabilities.skills })).toContain(join(directory, 'SKILL.md'))
    await h.store.updateSkillAvailability(undefined, await skillId('user', 'guide'), { modelAvailable: false, userAvailable: false })
    expect(await h.store.buildUserSkillInvocation('project', 'guide', '2', 'check')).toMatchObject({ errorCode: 'user_unavailable' })
    h.projectCapabilities.skills = { mode: 'custom', project: false, entries: [{ id: projectSkill.id, model: true, shortcut: true }] }
    expect((await h.store.buildUserSkillInvocation('project', 'guide', '1', 'check')).promptText).toContain('Use guide.')
  })

  it('reads bundled skills directly and preserves ignored legacy copies during startup and restore', async () => {
    const h = await loadSkillsStore()
    await writeSkill(h.bundledSystemDir, 'system-guide')
    await writeSkill(h.skillsDir, 'personal-guide')
    await writeText(join(h.skillsDir, '_system/stale/SKILL.md'), skillText('stale'))
    const snapshot = await h.store.listSkillSnapshot()
    expect(snapshot.skills.map(skill => skill.id).sort()).toEqual([await skillId('system', 'system-guide'), await skillId('user', 'personal-guide')].sort())
    expect(snapshot.skills.every(skill => !skill.loadError)).toBe(true)
    expect(await readFile(join(h.skillsDir, '_system/stale/SKILL.md'), 'utf8')).toBe(skillText('stale'))
    await expect(h.store.validateRestoredSkillsDirectory(h.skillsDir, true)).resolves.toBeUndefined()
    await expect(h.store.addExternalSkillDirectory(h.systemDir)).rejects.toThrow('already managed')
    expect(await readFile(join(h.skillsDir, 'personal-guide/SKILL.md'), 'utf8')).toContain('personal-guide')
  })

  it.each(['skill-fixture', 'subagent'])('keeps plugin %s separate from subagent grants across shortcut modes', async id => {
    const h = await loadSkillsStore()
    const source = join(h.root, 'plugin-source')
    await writeText(join(source, 'skills/guide/SKILL.md'), skillText('guide', 'Plugin guide', 'Use plugin instructions.'))
    await writeText(join(source, 'PLUGIN.json'), JSON.stringify({ version: 0, id, name: 'Plugin guide', plugin_version: '1.0.0', api_version: 2,
      skills: [{ id: 'guide', path: 'skills/guide/SKILL.md' }] }))
    const { store: plugins } = (await import('./plugins/pluginRuntime')).pluginRuntime()
    await plugins.install(join(source, 'PLUGIN.json'))
    const pluginSkill = (await h.store.listSkillSnapshot()).skills.find(item => item.source === 'plugin')!
    h.projectCapabilities.plugins = [{ id: (await plugins.list())[0].key!, mode: 'all' }]
    h.projectCapabilities.skills.entries = [
      { id: pluginSkill.id, shortcut: true, model: true },
      { id: 'subagent:missing:skill:guide', shortcut: false, model: true }
    ]
    for (const mode of ['default', 'custom'] as const) {
      h.projectCapabilities.pluginMode = mode
      for (const ordinaryMode of ['default', 'custom', 'off'] as const) {
        h.projectCapabilities.skills.mode = ordinaryMode
        for (const alias of [undefined, '1']) {
          expect((await h.store.buildUserSkillInvocation('project', 'guide', alias, 'check')).promptText).toContain('Use plugin instructions.')
        }
      }
    }
    h.projectCapabilities.pluginMode = 'off'
    expect(await h.store.buildUserSkillInvocation('project', 'guide', '1', '')).toMatchObject({ errorCode: 'user_unavailable' })
  })

  it.each(['plugin', 'tool'] as const)('honors independent skill usage choices while the %s is disabled', async kind => {
    const h = await loadSkillsStore()
    const source = join(h.root, 'plugin-source')
    await writeText(join(source, 'skills/guide/SKILL.md'), skillText('guide'))
    await writeText(join(source, 'backend.cjs'), 'throw new Error("Must not execute plugin code.")')
    await writeText(join(source, 'PLUGIN.json'), JSON.stringify({ version: 0, id: 'skill-fixture', name: 'Skill fixture', plugin_version: '1.0.0', api_version: 2,
      backend: 'backend.cjs', tools: [{ id: 'echo', handler: 'echo', description: 'Echo', input_schema: { type: 'object' }, effect: 'read' }],
      skills: [{ id: 'guide', path: 'skills/guide/SKILL.md', tools: ['echo'] }] }))
    const { store: plugins } = (await import('./plugins/pluginRuntime')).pluginRuntime()
    await plugins.install(join(source, 'PLUGIN.json'))
    if (kind === 'plugin') await plugins.setEnabled('skill-fixture', false)
    else await plugins.setCapabilityEnabled('skill-fixture', 'tool', ['echo'], false)
    const skillId = (await h.store.listSkillSnapshot()).skills.find(item => item.source === 'plugin')!.id
    for (const [field, value] of [['userAvailable', false], ['userAvailable', true], ['modelAvailable', false], ['modelAvailable', true]] as const) {
      const updated = await h.store.updateSkillAvailability(undefined, skillId, { [field]: value })
      const configured = { modelAvailable: true, userAvailable: true, [field]: value }
      expect(updated).toEqual(configured)
      expect((await h.store.listSkillSnapshot()).skills.find(skill => skill.id === skillId)).toMatchObject({
        modelAvailable: kind === 'tool' && configured.modelAvailable, userAvailable: kind === 'tool' && configured.userAvailable, configuredAvailability: configured
      })
      expect(JSON.parse(await readFile(h.configFile, 'utf8')).availability[skillId]).toEqual({
        model_available: configured.modelAvailable, user_available: configured.userAvailable
      })
      expect(Boolean((await h.store.buildUserSkillInvocation('project', 'guide', '1', '')).promptText)).toBe(kind === 'tool' && configured.userAvailable)
      const selection = { mode: 'off' as const, project: false, entries: [{ id: skillId, model: true, shortcut: true }] }
      expect((await h.store.buildSkillsPrompt({ agent: { kind: 'main' }, projectId: 'project', selection })).includes('- guide:')).toBe(kind === 'tool' && configured.modelAvailable)
    }
    if (kind === 'plugin') await plugins.setEnabled('skill-fixture', true)
    else await plugins.setCapabilityEnabled('skill-fixture', 'tool', ['echo'], true)
    expect((await h.store.listSkillSnapshot()).skills.find(skill => skill.id === skillId)).toMatchObject({ modelAvailable: true, userAvailable: true })
    expect((await h.store.buildUserSkillInvocation('project', 'guide', '1', '')).promptText).toContain('Use guide.')
  })

  it('uses existing plugin files in place and keeps skills independent of disabled or unselected tools', async () => {
    const h = await loadSkillsStore()
    const source = join(h.root, 'plugin-source')
    const original = skillText('duplicate', 'Plugin instructions', 'Keep this exact body. Use plugin__skill-fixture__echo for supplied text.')
    await writeText(join(source, 'skills/duplicate/SKILL.md'), original)
    await writeText(join(source, 'skills/duplicate/script.py'), 'print(1)')
    await writeText(join(source, 'backend.cjs'), 'throw new Error("Static discovery must not execute this backend.")')
    await writeText(join(source, 'PLUGIN.json'), JSON.stringify({ version: 0, id: 'skill-fixture', name: 'Skill fixture', plugin_version: '1.0.0', api_version: 2,
      backend: 'backend.cjs', tools: [{ id: 'echo', handler: 'echo', description: 'Echo', input_schema: { type: 'object' }, effect: 'read' }],
      skills: [{ id: 'guide', path: 'skills/duplicate/SKILL.md', tools: ['echo'] }] }))
    const { store: plugins } = (await import('./plugins/pluginRuntime')).pluginRuntime()
    await plugins.install(join(source, 'PLUGIN.json'))
    await writeSkill(h.skillsDir, 'duplicate')
    const catalog = await h.store.listSkillSnapshot({ projectId: 'project' })
    const skill = catalog.skills.find(skill => skill.source === 'plugin')!
    const manifestPath = await plugins.packageFile('skill-fixture', 'PLUGIN.json')
    const manifestBefore = await readFile(manifestPath, 'utf8')
    expect(skill).toMatchObject({ id: expect.stringMatching(/^plugin:[0-9a-f]{12}:skill:[0-9a-f]{12}$/), modelShadowedBy: 'User' })
    expect(skill.dirPath).toBe(await realpath(join(h.root, 'plugins', 'skill-fixture', 'skills', 'duplicate')))
    expect((await h.store.readSkillFile('project', skill.id, 'SKILL.md')).editable).toBe(false)
    await expect(h.store.saveSkillFile('project', skill.id, 'SKILL.md', {} as never)).rejects.toThrow('read-only')
    await expect(h.store.deleteSkillPackage(skill.id, await deletionExpected(h.store, skill.id))).rejects.toThrow('Only user')
    expect(await readFile(join(skill.dirPath, 'SKILL.md'), 'utf8')).toBe(original)
    expect((await h.store.buildUserSkillInvocation('project', 'duplicate', '2', 'check')).promptText).toContain(original)
    for (const kind of ['plugin', 'tool'] as const) {
      if (kind === 'plugin') await plugins.setEnabled('skill-fixture', false)
      else await plugins.setCapabilityEnabled('skill-fixture', 'tool', ['echo'], false)
      const disabled = (await h.store.listSkillSnapshot()).skills.find(item => item.id === skill.id)!
      expect(disabled).toMatchObject({ modelAvailable: kind === 'tool', userAvailable: kind === 'tool' })
      const invocation = await h.store.buildUserSkillInvocation('project', 'duplicate', '2', 'check')
      if (kind === 'plugin') expect(invocation.errorCode).toBe('source_skill_not_found')
      else expect(invocation.promptText).toContain(original)
      if (kind === 'plugin') await plugins.setEnabled('skill-fixture', true)
      else await plugins.setCapabilityEnabled('skill-fixture', 'tool', ['echo'], true)
      expect((await h.store.buildUserSkillInvocation('project', 'duplicate', '2', 'check')).promptText).toContain(original)
    }
    h.projectCapabilities.pluginMode = 'off'
    expect(await h.store.buildUserSkillInvocation('project', 'duplicate', '2', 'check')).toMatchObject({ errorCode: 'user_unavailable' })
    await h.store.updateSkillAvailability(undefined, skill.id, { modelAvailable: true })
    h.projectCapabilities.pluginMode = 'custom'
    h.projectCapabilities.skills = { mode: 'off', project: false, entries: [{ id: skill.id, shortcut: true, model: true }] }
    expect(h.projectCapabilities.pluginTools).toEqual([])
    const invocation = await h.store.buildUserSkillInvocation('project', 'duplicate', '2', 'check')
    expect(invocation.promptText).toContain(original)
    expect(invocation.promptText.endsWith(`\n${original}\n</skill>`)).toBe(true)
    expect(invocation.promptText).not.toContain('skill-fixture:tool:echo')
    const selection = h.projectCapabilities.skills
    const prompt = await h.store.buildSkillsPrompt({ agent: { kind: 'main' }, projectId: 'project', selection })
    expect(await readFile(manifestPath, 'utf8')).toBe(manifestBefore)
    expect(prompt).toContain(`- duplicate: Plugin instructions (file: ${join(skill.dirPath, 'SKILL.md')})`)
    expect(prompt).not.toContain('skill-fixture:tool:echo')
    expect(prompt).not.toContain('plugin__skill-fixture__echo')
    await plugins.setEnabled('skill-fixture', false)
    expect((await h.store.listSkillSnapshot({ projectId: 'project' })).skills.some(skill => skill.source === 'plugin')).toBe(false)
    await plugins.setEnabled('skill-fixture', true)
    expect((await h.store.listSkillSnapshot({ projectId: 'project' })).skills.find(skill => skill.source === 'plugin')?.id).toBe(skill.id)
    await writeText(join(source, 'skills/duplicate/SKILL.md'), skillText('duplicate', 'Updated instructions'))
    const replacement = await plugins.prepareInstall(join(source, 'PLUGIN.json'))
    await plugins.finishInstall(replacement.token, { replace: true })
    expect((await h.store.listSkillSnapshot({ projectId: 'project' })).skills.find(skill => skill.source === 'plugin')).toMatchObject({ id: skill.id, description: 'Updated instructions' })
    await plugins.uninstall('skill-fixture')
    expect((await h.store.listSkillSnapshot({ projectId: 'project' })).skills.some(skill => skill.source === 'plugin')).toBe(false)
  })
  it.each([true, 'retired-value'])('ignores retired script approval settings without rewriting files (%s)', async global => {
    const h = await loadSkillsStore()
    await writeSkill(h.skillsDir, 'query')
    await h.store.listSkillSnapshot()
    const config = JSON.parse(await readFile(h.configFile, 'utf8'))
    config.script_auto_approve = global
    config.script_auto_approve_skills = [await skillId('user', 'query'), false]
    config.availability = { [await skillId('user', 'query')]: { model_available: false, user_available: true } }
    const before = JSON.stringify(config)
    await writeText(h.configFile, before)
    await expect(h.store.validateSkillsConfigFile(h.configFile)).resolves.toBeUndefined()
    const snapshot = await h.store.listSkillSnapshot()
    expect(snapshot.skills[0]).toMatchObject({ id: await skillId('user', 'query'), modelAvailable: false, userAvailable: true })
    expect(snapshot).not.toHaveProperty('scriptAutoApprove')
    expect(snapshot.skills[0]).not.toHaveProperty('scriptAutoApprove')
    expect(await readFile(h.configFile, 'utf8')).toBe(before)
    await h.store.updateSkillAvailability(undefined, await skillId('user', 'query'), { modelAvailable: true })
    const saved = JSON.parse(await readFile(h.configFile, 'utf8'))
    expect(saved).toMatchObject({ version: 1, sources: config.sources,
      availability: { [await skillId('user', 'query')]: { model_available: true, user_available: true } } })
    expect(saved.script_auto_approve).toEqual(global)
    expect(saved.script_auto_approve_skills).toEqual(config.script_auto_approve_skills)
  })

  it('injects instructions with their resource directory and preserves the exact prompt in the UI projection', async () => {
    const fixture = await loadSkillsStore()
    const directory = join(fixture.skillsDir, 'summarize')
    const contents = skillText('summarize', 'Summary', 'Read references/style.md, then run scripts/run.py.')
    await writeText(join(directory, 'SKILL.md'), contents)
    await writeText(join(directory, 'references', 'style.md'), 'RESOURCE_BODY_ONLY_LOADED_ON_DEMAND')

    const invocation = await fixture.store.buildUserSkillInvocation(undefined, 'summarize', undefined, 'the report')
    expect(invocation.promptText).toContain(`<skill>\n<name>summarize</name>\n<path>${join(directory, 'SKILL.md')}</path>\n${contents}\n</skill>`)
    expect(invocation.promptText.startsWith('/summarize the report\n\n')).toBe(true)
    expect(invocation.promptText).not.toContain('RESOURCE_BODY_ONLY_LOADED_ON_DEMAND')
    const message = { kind: 'user' as const, content: invocation.promptText, context: { displayText: invocation.displayText } }
    const projected = presentConversationMessage(message, 'skill-message')
    expect(projected.content).toEqual([{ type: 'text', text: '/summarize the report' }])
    expect(projected.skillInvocation?.promptText).toBe(message.content)
    expect(projected.skillInvocation?.promptText).toBe(invocation.promptText)

    await writeText(join(directory, 'SKILL.md'), skillText('summarize', 'Summary', 'Updated instructions.'))
    const refreshed = await fixture.store.buildUserSkillInvocation(undefined, 'summarize', undefined, 'the report')
    expect(refreshed.promptText).toContain('Updated instructions.')
    expect(refreshed.promptText).not.toContain('Read references/style.md')
  })

  it.each(['\n', '\r\n'])('preserves the entire Skill file and keeps the user request outside it (%j)', async (newline) => {
    const fixture = await loadSkillsStore()
    const contents = '---\nname: arguments\ndescription: Arguments\ncompatibility: Python 3\nmetadata:\n  author: Example\n---\n\n    Keep indentation.\n$ARGUMENTS $0 $1 $ARGUMENTS[0] $HOME <example>\n\n'.replaceAll('\n', newline)
    await writeText(join(fixture.skillsDir, 'arguments', 'SKILL.md'), contents)
    const request = '用户需求  保留空格\n$ARGUMENTS $0 <example>\n/Users/tester/Desktop/报告 '
    const invocation = await fixture.store.buildUserSkillInvocation(undefined, 'arguments', undefined, request)
    expect(invocation.promptText.endsWith(`\n${contents}\n</skill>`)).toBe(true)
    expect(invocation.promptText.startsWith(`/arguments ${request}\n\n`)).toBe(true)
    expect(invocation.displayText).toBe(`/arguments ${request}`)
    const withoutRequest = await fixture.store.buildUserSkillInvocation(undefined, 'arguments', undefined, '')
    expect(withoutRequest.displayText).toBe('/arguments')
    expect(withoutRequest.promptText.endsWith(`\n${contents}\n</skill>`)).toBe(true)
    expect(withoutRequest.promptText).not.toContain('ARGUMENTS:')
  })

  it('rejects empty instructions', async () => {
    const fixture = await loadSkillsStore()
    const path = join(fixture.skillsDir, 'arguments', 'SKILL.md')
    await writeText(path, skillText('arguments', 'Arguments', '   '))
    await expect(fixture.store.buildUserSkillInvocation(undefined, 'arguments', undefined, '')).rejects.toThrow('empty')
  })

  it('exposes absolute file paths for available Skills, without installation configuration', async () => {
    const fixture = await loadSkillsStore()
    await writeSkill(fixture.bundledSystemDir, 'authoring-guide')
    await writeSkill(fixture.skillsDir, 'personal-guide')
    const unusedFolder = join(fixture.root, 'unused-project')
    const prompt = await fixture.store.buildSkillsPrompt({ agent: { kind: 'main' }, selection: defaultCapabilities.skills, skillDirectories: [directoryReference(unusedFolder)] })
    expect(prompt).toContain('<skills_instructions>')
    expect(prompt).toContain(`(file: ${join(fixture.systemDir, 'authoring-guide', 'SKILL.md')})`)
    expect(prompt).toContain(`(file: ${join(fixture.skillsDir, 'personal-guide', 'SKILL.md')})`)
    expect(prompt).not.toContain(fixture.examplesDir)
    expect(prompt).not.toContain(unusedFolder)
    expect(prompt).not.toContain(fixture.workspace)
    expect(prompt).not.toContain('Anas Settings')
  })

  it('previews explicit draft skill directories and preserves skill identity after project creation', async () => {
    const fixture = await loadSkillsStore()
    const directory = join(fixture.workspace, '.agents', 'skills')
    await writeSkill(directory, 'draft-skill')
    expect((await fixture.store.listSkillSnapshot({ projectId: 'new-project' })).skills.some(skill => skill.source === 'project')).toBe(false)
    const preview = await fixture.store.listSkillSnapshot({ skillDirectories: [directoryReference(directory)] })
    const skill = preview.skills.find((item) => item.name === 'draft-skill')!
    expect(skill).toBeDefined()
    fixture.projectSettings.skillDirectories = [{ ...directoryReference(directory), entries: preview.roots.find(root => root.kind === 'project')!.entries }]
    const saved = await fixture.store.listSkillSnapshot({ projectId: 'new-project' })
    expect(saved.skills.find((item) => item.name === 'draft-skill')?.id).toBe(skill.id)
    const selection = { mode: 'custom' as const, project: false, entries: [{ id: skill.id, shortcut: true, model: true }] }
    await expect(fixture.store.buildSkillsPrompt({ agent: { kind: 'main' }, projectId: 'new-project', selection: selection })).resolves.toContain('draft-skill')

    const replacement = join(fixture.root, 'replacement')
    await writeSkill(replacement, 'replacement-skill')
    const edited = await fixture.store.listSkillSnapshot({ projectId: 'new-project', skillDirectories: [directoryReference(replacement)] })
    expect(edited.skills.map((item) => item.name)).toContain('replacement-skill')
    expect(edited.skills.map((item) => item.name)).not.toContain('draft-skill')
    const draftPrompt = await fixture.store.buildSkillsPrompt({ agent: { kind: 'main' }, projectId: 'new-project', selection: defaultCapabilities.skills, skillDirectories: [directoryReference(replacement)] })
    expect(draftPrompt).toContain('replacement-skill')
    expect(draftPrompt).not.toContain('draft-skill')
    const cleared = await fixture.store.listSkillSnapshot({ projectId: 'new-project', skillDirectories: [] })
    expect(cleared.roots.some((root) => root.kind === 'project')).toBe(false)
    await expect(fixture.store.listSkillSnapshot({ skillDirectories: [directoryReference('relative-folder')] })).rejects.toThrow('absolute directory paths')
  })

  it.each([['relative-folder'], [null], null])('rejects invalid resource directory references %j', async directories => {
    const fixture = await loadSkillsStore()
    await expect(fixture.store.listSkillSnapshot({ projectId: 'project', skillDirectories: directories as unknown as import('@shared/resourceIdentity').ResourceDirectory[] })).rejects.toThrow()
  })

  it('supports project shortcut-only overrides and disables both paths with the Skill capability', async () => {
    const fixture = await loadSkillsStore()
    await writeSkill(fixture.skillsDir, 'shortcut-only')
    const skill = (await fixture.store.listSkillSnapshot()).skills.find((item) => item.name === 'shortcut-only')!
    await fixture.store.updateSkillAvailability(undefined, skill.id, { modelAvailable: false, userAvailable: true })
    fixture.projectCapabilities.skills = { mode: 'custom', project: false, entries: [{ id: skill.id, shortcut: true, model: false }] }
    const invocation = await fixture.store.buildUserSkillInvocation('project-1', skill.name, undefined, 'details')
    expect(invocation).toMatchObject({ handled: true, promptText: expect.stringContaining('SKILL.md') })
    expect(invocation.promptText).toContain(`<path>${join(fixture.skillsDir, 'shortcut-only', 'SKILL.md')}</path>`)
    const shortcutPrompt = await fixture.store.buildSkillsPrompt({ agent: { kind: 'main' }, projectId: 'project-1', selection: fixture.projectCapabilities.skills })
    expect(shortcutPrompt).toContain('### How to use skills')
    expect(shortcutPrompt).not.toContain('shortcut-only')
    fixture.projectCapabilities.skills.mode = 'off'
    await expect(fixture.store.buildUserSkillInvocation('project-1', skill.name, undefined, '')).resolves.toMatchObject({ errorCode: 'user_unavailable' })
    await expect(fixture.store.buildSkillsPrompt({ agent: { kind: 'main' }, projectId: 'project-1', selection: fixture.projectCapabilities.skills })).resolves.toBe('')
  })
  it('shares one configuration initialization across simultaneous catalog and prompt reads', async () => {
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    let releaseCopy!: () => void
    const copyAllowed = new Promise<void>((resolve) => { releaseCopy = resolve })
    let notifyCopyStarted!: () => void
    const copyStarted = new Promise<void>((resolve) => { notifyCopyStarted = resolve })
    const copyConfig = vi.fn(async (...args: Parameters<typeof fs.rename>) => {
      if (String(args[1]).endsWith('skills.json') && !copyConfig.mock.calls.slice(0, -1).some(call => String(call[1]).endsWith('skills.json'))) {
        notifyCopyStarted()
        await copyAllowed
      }
      return fs.rename(...args)
    })
    const probe = vi.fn(fs.stat)
    vi.doMock('node:fs/promises', () => ({ ...fs, rename: copyConfig, stat: probe }))
    const fixture = await loadSkillsStore()
    await writeSkill(fixture.bundledSystemDir, 'system-skill')
    const initialization = fixture.store.initializeSkillsStore()
    await copyStarted
    const settled = Promise.allSettled([
      initialization,
      fixture.store.initializeSkillsStore(),
      fixture.store.listSkillSnapshot(),
      fixture.store.listSkillSnapshot({ projectId: 'project-id' }),
      fixture.store.buildSkillsPrompt({ agent: { kind: 'main' } })
    ])
    try {
      releaseCopy()
      const results = await settled
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason
      }
      expect(copyConfig.mock.calls.filter(args => String(args[1]).endsWith('skills.json')).length).toBeGreaterThanOrEqual(1)
      expect(probe.mock.calls.filter(([path]) => path === fixture.configFile)).toHaveLength(2)
      expect(results[4]).toMatchObject({ status: 'fulfilled', value: expect.stringContaining('system-skill') })
      expect(JSON.parse(await readFile(fixture.configFile, 'utf8'))).toMatchObject({ version: 1, availability: {}, sources: expect.arrayContaining([expect.objectContaining({ kind: 'system' }), expect.objectContaining({ kind: 'user' })]) })
    } finally {
      releaseCopy()
      await settled
    }
  })

  it('retries initialization after correcting an invalid bundled skill without changing user files', async () => {
    const fixture = await loadSkillsStore()
    await writeText(join(fixture.systemDir, 'system-skill/SKILL.md'), 'invalid skill')
    await writeSkill(fixture.skillsDir, 'personal')
    await expect(fixture.store.initializeSkillsStore()).rejects.toThrow()
    await writeSkill(fixture.systemDir, 'system-skill')
    await fixture.store.initializeSkillsStore()
    const snapshot = await fixture.store.listSkillSnapshot()
    expect(snapshot.skills.map(skill => skill.name).sort()).toEqual(['personal', 'system-skill'])
    expect((await fixture.store.listSkillSnapshot()).skills.map(skill => skill.id)).toEqual(snapshot.skills.map(skill => skill.id))
    await expect(readFile(join(fixture.skillsDir, '_system/system-skill/SKILL.md'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('discovers system, Anas user, current-project, and configured external roots', async () => {
    const external = join(tmpdir(), `anas-external-${Date.now()}`)
    tempDirs.push(external)
    const fixture = await loadSkillsStore([{ id: 'external', name: 'External', path: external }])
    await Promise.all([
      writeSkill(fixture.bundledSystemDir, 'shared'),
      writeSkill(fixture.bundledExamplesDir, 'sample'),
      writeSkill(fixture.examplesDir, 'stale'),
      writeSkill(join(fixture.skillsDir, '_system'), 'stale-system'),
      writeSkill(fixture.skillsDir, 'user-one'),
      writeSkill(join(fixture.workspace, '.agents', 'skills'), 'project-one'),
      writeSkill(external, 'external-one')
    ])

    fixture.projectSettings.skillDirectories = [directoryReference(join(fixture.workspace, '.agents', 'skills'))]
    const snapshot = await fixture.store.listSkillSnapshot({ projectId: 'project-id' })

    expect(snapshot.roots.map((root) => root.kind)).toEqual(['system', 'user', 'project', 'external'])
    expect(snapshot.skills.map((skill) => [skill.name, skill.source])).toEqual([
      ['project-one', 'project'],
      ['user-one', 'user'],
      ['external-one', 'external'],
      ['shared', 'system']
    ])
    // Example refresh belongs to the application lifecycle, not Skill discovery.
    await expect(readFile(join(fixture.examplesDir, 'sample', 'SKILL.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(fixture.examplesDir, 'stale', 'SKILL.md'), 'utf8')).resolves.toContain('stale description')
    await expect(readFile(join(fixture.skillsDir, '_system/stale-system/SKILL.md'), 'utf8')).resolves.toContain('stale-system description')
  })

  it('treats a symlinked Skill directory as a first-class Skill', async () => {
    const fixture = await loadSkillsStore()
    const target = await writeSkill(join(fixture.root, 'targets'), 'linked-skill')
    await symlink(target, join(fixture.skillsDir, 'linked-skill'), 'dir')

    const snapshot = await fixture.store.listSkillSnapshot()
    const skill = snapshot.skills.find((item) => item.name === 'linked-skill')

    expect(skill).toMatchObject({ source: 'user', linked: true, linkTarget: target, resolvedDirPath: await realpath(target) })
    await expect(fixture.store.listSkillFiles(undefined, skill!.id)).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'SKILL.md', kind: 'text' })
    ]))
  })

  it('accepts nested extension metadata that Anas does not consume', async () => {
    const fixture = await loadSkillsStore()
    await writeText(join(fixture.skillsDir, 'nested-metadata', 'SKILL.md'), `---
name: nested-metadata
description: Uses host-specific extension metadata.
metadata:
  version: "1.0.0"
  requires:
    bins: ["example"]
---
Body
`)

    const skill = (await fixture.store.listSkillSnapshot()).skills.find((item) => item.name === 'nested-metadata')

    expect(skill?.loadError).toBeUndefined()
  })

  it('browses file and directory symlinks even when their targets are outside the Skill root', async () => {
    const fixture = await loadSkillsStore()
    const skillDir = await writeSkill(fixture.skillsDir, 'linked-files')
    const outsideFile = join(fixture.root, 'outside', 'notes.txt')
    const outsideDir = join(fixture.root, 'outside', 'docs')
    await Promise.all([writeText(outsideFile, 'outside content'), writeText(join(outsideDir, 'guide.md'), 'guide')])
    await Promise.all([symlink(outsideFile, join(skillDir, 'notes.txt')), symlink(outsideDir, join(skillDir, 'docs'), 'dir')])
    const skill = (await fixture.store.listSkillSnapshot()).skills.find((item) => item.name === 'linked-files')!

    const files = await fixture.store.listSkillFiles(undefined, skill.id)
    expect(files).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'notes.txt', kind: 'symlink', resolvedPath: await realpath(outsideFile), linkDirectory: false }),
      expect.objectContaining({ name: 'docs', kind: 'symlink', resolvedPath: await realpath(outsideDir), linkDirectory: true })
    ]))
    await expect(fixture.store.readSkillFile(undefined, skill.id, 'notes.txt')).resolves.toMatchObject({ content: 'outside content', linkTarget: outsideFile, resolvedPath: await realpath(outsideFile) })
    await expect(fixture.store.listSkillFiles(undefined, skill.id, 'docs')).resolves.toEqual([expect.objectContaining({ name: 'guide.md' })])
  })

  it('resolves duplicate names separately for model and user availability', async () => {
    const external = join(tmpdir(), `anas-external-${Date.now()}`)
    tempDirs.push(external)
    const fixture = await loadSkillsStore([{ id: 'external', name: 'External', path: external }])
    await Promise.all([writeSkill(fixture.bundledSystemDir, 'duplicate'), writeSkill(fixture.skillsDir, 'duplicate'), writeSkill(external, 'duplicate')])
    let snapshot = await fixture.store.listSkillSnapshot()
    const userSkill = snapshot.skills.find((skill) => skill.source === 'user')!
    expect(await fixture.store.updateSkillAvailability(undefined, userSkill.id, { modelAvailable: false, userAvailable: true }))
      .toEqual({ modelAvailable: false, userAvailable: true })
    snapshot = await fixture.store.listSkillSnapshot()

    expect(snapshot.skills.find((skill) => skill.source === 'user')).toMatchObject({ shortcut: '/duplicate', modelAvailable: false })
    expect(snapshot.skills.find((skill) => skill.source === 'external')).toMatchObject({ userShadowedBy: 'User' })
    expect(snapshot.skills.find((skill) => skill.source === 'external')?.modelShadowedBy).toBeUndefined()
    expect(JSON.parse(await readFile(fixture.configFile, 'utf8')).availability[userSkill.id]).toEqual({ model_available: false, user_available: true })
  })

  it('merges concurrent availability field updates without losing either change', async () => {
    const fixture = await loadSkillsStore()
    await writeSkill(fixture.skillsDir, 'toggle-skill')
    const skill = (await fixture.store.listSkillSnapshot()).skills.find((candidate) => candidate.name === 'toggle-skill')!

    await Promise.all([
      fixture.store.updateSkillAvailability(undefined, skill.id, { modelAvailable: false }),
      fixture.store.updateSkillAvailability(undefined, skill.id, { userAvailable: false })
    ])

    expect((await fixture.store.listSkillSnapshot()).skills.find((candidate) => candidate.id === skill.id)).toMatchObject({
      modelAvailable: false,
      userAvailable: false
    })
  })

  it('removes the shortcut when user availability is disabled', async () => {
    const fixture = await loadSkillsStore()
    await writeSkill(fixture.bundledSystemDir, 'system-only')
    let snapshot = await fixture.store.listSkillSnapshot()
    const skill = snapshot.skills.find((candidate) => candidate.name === 'system-only')!

    expect(await fixture.store.updateSkillAvailability(undefined, skill.id, { modelAvailable: true, userAvailable: false }))
      .toEqual({ modelAvailable: true, userAvailable: false })
    snapshot = await fixture.store.listSkillSnapshot()

    expect(snapshot.skills.find((candidate) => candidate.id === skill.id)?.shortcut).toBeUndefined()
    await expect(fixture.store.buildUserSkillInvocation(undefined, 'system-only', '1', '')).resolves.toMatchObject({
      handled: true,
      errorCode: 'user_unavailable'
    })
  })

  it('keeps globally disabled Skills out of explicit project and subagent selections', async () => {
    const fixture = await loadSkillsStore()
    await writeSkill(fixture.skillsDir, 'subagent-only')
    const skill = (await fixture.store.listSkillSnapshot()).skills.find((candidate) => candidate.name === 'subagent-only')!
    await fixture.store.updateSkillAvailability(undefined, skill.id, {
      modelAvailable: false,
      userAvailable: false
    })

    await expect(fixture.store.buildSkillsPrompt({ agent: { kind: 'main' } })).resolves.not.toContain('subagent-only')
    await expect(fixture.store.buildSkillsPrompt({ agent: { kind: 'main' }, selection: { mode: 'custom', project: false, entries: [{ id: skill.id, model: true, shortcut: false }] } })).resolves.not.toContain(
      `(file: ${join(fixture.skillsDir, 'subagent-only', 'SKILL.md')})`
    )
  })

  it('uses saved project skill choices directly', async () => {
    const fixture = await loadSkillsStore()
    await writeSkill(fixture.skillsDir, 'example')
    fixture.projectCapabilities.skills.mode = 'off'
    await expect(fixture.store.buildUserSkillInvocation('project', 'example', undefined, '')).resolves.toMatchObject({ errorCode: 'user_unavailable' })
    fixture.projectCapabilities.skills.mode = 'default'
    await expect(fixture.store.buildUserSkillInvocation('project', 'example', undefined, '')).resolves.toMatchObject({ promptText: expect.stringContaining('SKILL.md') })
  })

  it('supports qualified shortcuts and keeps an unqualified shortcut on the highest-priority user-visible Skill', async () => {
    const external = join(tmpdir(), `anas-external-${Date.now()}`)
    tempDirs.push(external)
    const fixture = await loadSkillsStore([{ id: 'external', name: 'External', path: external }])
    await Promise.all([
      writeText(join(fixture.skillsDir, 'duplicate', 'SKILL.md'), skillText('duplicate', 'User', 'USER_SOURCE $ARGUMENTS')),
      writeText(join(external, 'duplicate', 'SKILL.md'), skillText('duplicate', 'External', 'EXTERNAL_SOURCE $ARGUMENTS'))
    ])

    const unqualified = await fixture.store.buildUserSkillInvocation(undefined, 'duplicate', undefined, 'one')
    const qualified = await fixture.store.buildUserSkillInvocation(undefined, 'duplicate', '2', 'two')

    expect(unqualified.displayText).toBe('/duplicate one')
    expect(unqualified.promptText).toContain(join(fixture.skillsDir, 'duplicate', 'SKILL.md'))
    expect(unqualified.promptText).toContain('USER_SOURCE $ARGUMENTS')
    expect(unqualified.promptText.startsWith('/duplicate one\n\n')).toBe(true)
    expect(unqualified.promptText).not.toContain('EXTERNAL_SOURCE')
    expect(qualified.displayText).toBe('/duplicate@2 two')
    expect(qualified.promptText).toContain(join(external, 'duplicate', 'SKILL.md'))
    expect(qualified.promptText).toContain('EXTERNAL_SOURCE $ARGUMENTS')
    expect(qualified.promptText.startsWith('/duplicate@2 two\n\n')).toBe(true)
    expect(qualified.promptText).not.toContain('USER_SOURCE')
  })

  it('distinguishes a missing source from a Skill missing within an existing source', async () => {
    const fixture = await loadSkillsStore()
    await writeSkill(fixture.skillsDir, 'user-only')

    await expect(fixture.store.buildUserSkillInvocation(undefined, 'user-only', 'missing', '')).resolves.toMatchObject({
      handled: true,
      errorCode: 'source_not_found'
    })
    await expect(fixture.store.buildUserSkillInvocation(undefined, 'user-only', '2', '')).resolves.toMatchObject({
      handled: true,
      errorCode: 'source_skill_not_found'
    })
  })

  it('rejects oversized SKILL.md content without reading it into the catalog', async () => {
    const fixture = await loadSkillsStore()
    await writeText(join(fixture.skillsDir, 'oversized', 'SKILL.md'), `${skillText('oversized')} ${'x'.repeat(1024 * 1024)}`)

    const skill = (await fixture.store.listSkillSnapshot()).skills.find((candidate) => candidate.name === 'oversized')

    expect(skill?.loadError).toMatchObject({ code: 'unreadable_skill_file' })
  })

  it('adds, reorders, and removes external roots without modifying their contents', async () => {
    const fixture = await loadSkillsStore()
    const first = join(fixture.root, 'first-root')
    const second = join(fixture.root, 'second-root')
    await Promise.all([writeSkill(first, 'first-skill'), writeSkill(second, 'second-skill')])

    await fixture.store.addExternalSkillDirectory(first)
    await fixture.store.addExternalSkillDirectory(second)
    let snapshot = await fixture.store.listSkillSnapshot()
    const externalRoots = snapshot.roots.filter((root) => root.kind === 'external')
    expect(externalRoots.map((root) => root.path)).toEqual([first, second])

    const renamed = await fixture.store.updateExternalSkillDirectory(externalRoots[1].id, { id: externalRoots[1].id, name: 'Personal Skills' })
    expect(renamed).toMatchObject({
      name: 'Personal Skills',

      path: second
    })
    expect(JSON.parse(await readFile(fixture.configFile, 'utf8')).sources.filter((item: { kind: string }) => item.kind === 'external')[1]).toMatchObject({
      name: 'Personal Skills',
      key: externalRoots[1].id,
      path: second
    })
    await expect(fixture.store.buildUserSkillInvocation(undefined, 'second-skill', '1', '')).resolves.toMatchObject({
      displayText: '/second-skill@1',
      promptText: expect.stringContaining(join(second, 'second-skill', 'SKILL.md'))
    })

    const moved = await fixture.store.moveExternalSkillDirectory(externalRoots[1].id, -1)
    expect(moved.map(root => root.path)).toEqual([second, first])

    await fixture.store.removeExternalSkillDirectory(externalRoots[0].id)
    snapshot = await fixture.store.listSkillSnapshot()
    expect(snapshot.roots.filter((root) => root.kind === 'external').map((root) => root.path)).toEqual([second])
    await expect(readFile(join(first, 'first-skill', 'SKILL.md'), 'utf8')).resolves.toContain('first-skill')
  })

  it('imports multiple selected Skill directories into Anas User', async () => {
    const fixture = await loadSkillsStore()
    const first = await writeSkill(join(fixture.root, 'imports'), 'first-import')
    const second = await writeSkill(join(fixture.root, 'imports'), 'second-import')
    await writeText(join(second, 'references', 'guide.md'), 'Imported reference')

    const result = await fixture.store.importSkillDirectories([first, second], await skillRoot('user'), fixture.skillsDir)

    expect(result.names).toEqual(['first-import', 'second-import'])
    expect(result.failures).toEqual([])
    expect((await fixture.store.listSkillSnapshot()).skills.filter((skill) => skill.source === 'user').map((skill) => skill.name)).toEqual([
      'first-import',
      'second-import'
    ])
    await expect(readFile(join(fixture.skillsDir, 'second-import', 'references', 'guide.md'), 'utf8')).resolves.toBe('Imported reference')
    const firstPath = `(file: ${join(fixture.skillsDir, 'first-import', 'SKILL.md')})`
    const secondPath = `(file: ${join(fixture.skillsDir, 'second-import', 'SKILL.md')})`
    const defaultPrompt = await fixture.store.buildSkillsPrompt({ agent: { kind: 'main' } })
    expect(defaultPrompt).toContain(firstPath)
    expect(defaultPrompt).toContain(secondPath)
    const customPrompt = await fixture.store.buildSkillsPrompt({ agent: { kind: 'main' }, selection: {
      mode: 'custom', project: false,
      entries: [{ id: await skillId('user', 'first-import'), model: true, shortcut: true }]
    } })
    expect(customPrompt).toContain(firstPath)
    expect(customPrompt).not.toContain(secondPath)
  })

  it('imports the source manifest, binary files, hidden files and linked folders as independent editable contents', async () => {
    const h = await loadSkillsStore()
    const source = join(h.examplesDir, 'manual'), assets = join(h.root, 'assets')
    await mkdir(source, { recursive: true })
    await writeText(join(assets, 'guide.md'), skillText('manual', 'Original'))
    await writeText(join(h.skillsDir, 'shared', 'guide.md'), skillText('manual', 'Different destination sibling'))
    await symlink(assets, join(h.examplesDir, 'shared'), process.platform === 'win32' ? 'junction' : 'dir')
    await symlink('../shared/guide.md', join(source, 'SKILL.md'), 'file')
    await symlink(assets, join(source, 'guides'), process.platform === 'win32' ? 'junction' : 'dir')
    await mkdir(join(assets, '.empty'))
    await writeFile(join(assets, 'helper.bin'), Buffer.from([0, 255, 1]))
    await chmod(join(assets, 'helper.bin'), 0o555)
    await chmod(join(assets, 'guide.md'), 0o444)
    expect(await h.store.importSkillDirectories([source], await skillRoot('user'), h.skillsDir)).toEqual({ names: ['manual'], failures: [] })
    const installed = join(h.skillsDir, 'manual')
    expect((await lstat(join(installed, 'SKILL.md'))).isFile()).toBe(true)
    expect((await lstat(join(installed, 'guides'))).isDirectory()).toBe(true)
    expect(await readdir(join(installed, 'guides', '.empty'))).toEqual([])
    const helper = join(installed, 'guides', 'helper.bin')
    expect(await readFile(helper)).toEqual(Buffer.from([0, 255, 1]))
    if (process.platform !== 'win32') expect((await lstat(helper)).mode & 0o700).toBe(0o700)
    await rename(assets, join(h.root, 'moved'))
    const preview = await h.store.readSkillFile(undefined, await skillId('user', 'manual'), 'SKILL.md')
    expect(preview).toMatchObject({ content: skillText('manual', 'Original'), editable: true })
    await h.store.saveSkillFile(undefined, await skillId('user', 'manual'), 'SKILL.md', {
      content: skillText('manual', 'Edited'), revision: preview.revision!, resolvedPath: preview.resolvedPath, rootPath: preview.rootPath
    })
    expect(await readFile(join(installed, 'SKILL.md'), 'utf8')).toBe(skillText('manual', 'Edited'))
    expect(await readFile(join(h.root, 'moved', 'guide.md'), 'utf8')).toBe(skillText('manual', 'Original'))
  })

  it.each(['dangling', 'circular', 'destination'])('reports a %s resource and continues with the next complete Skill', async kind => {
    const h = await loadSkillsStore()
    const bad = await writeSkill(h.examplesDir, 'incomplete')
    const good = await writeSkill(h.examplesDir, 'good')
    const target = kind === 'circular' ? bad : kind === 'destination' ? h.skillsDir : join(h.root, 'missing')
    await symlink(target, join(bad, 'resource'), process.platform === 'win32' ? 'junction' : 'dir')
    const result = await h.store.importSkillDirectories([bad, good], await skillRoot('user'), h.skillsDir)
    expect(result).toMatchObject({ names: ['good'], failures: [{ name: 'incomplete', error: { code: 'failed' } }] })
    expect(await readdir(h.skillsDir)).toEqual(['good'])
  })

  it('rejects import into a linked bundled destination and allows retry into linked user storage', async () => {
    const h = await loadSkillsStore()
    const source = await writeSkill(h.examplesDir, 'example-guide')
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    await rmdir(h.skillsDir)
    await symlink(h.bundledSystemDir, h.skillsDir, linkType)
    await expect(h.store.importSkillDirectories([source], await skillRoot('user'), await realpath(h.skillsDir))).rejects.toThrow()
    expect(await readdir(h.bundledSystemDir)).toEqual([])

    await unlink(h.skillsDir)
    await symlink(h.workspace, h.skillsDir, linkType)
    const result = await h.store.importSkillDirectories([source], await skillRoot('user'), await realpath(h.skillsDir))
    expect(result).toEqual({ names: ['example-guide'], failures: [] })
    expect(await readFile(join(h.workspace, 'example-guide/SKILL.md'), 'utf8')).toBe(skillText('example-guide'))
  })

  it('keeps the committed Skill in the original directory when the user link changes', async () => {
    const native = await vi.importActual<typeof import('./renameExclusive')>('./renameExclusive')
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    vi.doMock('./renameExclusive', () => ({ renameExclusive: (from: string, to: string) => {
      native.renameExclusive(from, to)
      if (basename(to) === 'first-import') {
        unlinkSync(h.skillsDir)
        symlinkSync(h.bundledSystemDir, h.skillsDir, linkType)
      }
    } }))
    const h = await loadSkillsStore()
    await rmdir(h.skillsDir)
    await symlink(h.workspace, h.skillsDir, linkType)
    const first = await writeSkill(h.examplesDir, 'first-import')
    const second = await writeSkill(h.examplesDir, 'second-import')
    expect(await h.store.importSkillDirectories([first, second], await skillRoot('user'), await realpath(h.skillsDir))).toMatchObject({
      names: ['first-import'], failures: [{ name: 'second-import', error: { code: 'failed' } }]
    })
    expect(await readdir(h.bundledSystemDir)).toEqual([])
    expect(await readdir(h.workspace)).toEqual(['first-import'])
  })

  it('keeps successful and edited Skills and continues after one publication fails', async () => {
    const native = await vi.importActual<typeof import('./renameExclusive')>('./renameExclusive')
    vi.doMock('./renameExclusive', () => ({ renameExclusive: (from: string, to: string) => {
      if (basename(to) === 'second-import') {
        writeFileSync(join(h.skillsDir, 'first-import', 'guide.bin'), Buffer.from([0, 9, 8, 7]))
        throw new Error('Disk full')
      }
      native.renameExclusive(from, to)
    } }))
    const h = await loadSkillsStore()
    const sources = await Promise.all(['first-import', 'second-import', 'third-import'].map(name => writeSkill(h.examplesDir, name)))
    await writeFile(join(sources[0], 'guide.bin'), Buffer.from([0, 1, 2, 3]))
    expect(await h.store.importSkillDirectories(sources, await skillRoot('user'), h.skillsDir)).toEqual({
      names: ['first-import', 'third-import'], failures: [{ name: 'second-import', error: { code: 'failed', detail: 'Disk full' } }]
    })
    expect(await readdir(h.skillsDir)).toEqual(['first-import', 'third-import'])
    expect(await readFile(join(h.skillsDir, 'first-import', 'guide.bin'))).toEqual(Buffer.from([0, 9, 8, 7]))
    expect(trashItem).toHaveBeenCalledOnce()
  })

  it.each(['destination', 'stage'])('leaves a replaced %s untouched after an interruption', async replaced => {
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    let marker = ''
    vi.doMock('node:fs/promises', () => ({ ...fs, copyFile: async (...args: Parameters<typeof fs.copyFile>) => {
      await fs.copyFile(...args)
      if (!String(args[1]).includes('.import-')) return
      const stage = dirname(String(args[1]))
      const path = replaced === 'destination' ? dirname(stage) : stage
      await fs.rename(path, join(h.root, 'previous'))
      await mkdir(path)
      marker = join(path, 'restored.txt')
      await writeFile(marker, 'user content')
      throw new Error('Copy interrupted')
    } }))
    const h = await loadSkillsStore()
    const source = await writeSkill(h.examplesDir, 'only-skill')
    const result = await h.store.importSkillDirectories([source], await skillRoot('user'), h.skillsDir)
    expect(result).toMatchObject({ names: [], failures: [{ name: 'only-skill', stagingPath: expect.any(String) }] })
    expect(await readFile(marker, 'utf8')).toBe('user content')
    expect(trashItem).not.toHaveBeenCalled()
  })

  it.each([true, false])('preserves incomplete copies when the recycle bin is available: %s', async available => {
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    let stage = ''
    vi.doMock('node:fs/promises', () => ({ ...fs, copyFile: async (...args: Parameters<typeof fs.copyFile>) => {
      await fs.copyFile(...args)
      if (!String(args[1]).includes('.import-')) return
      if (basename(String(args[0])) === 'guide.md') {
        stage = dirname(dirname(String(args[1])))
        await writeFile(join(stage, 'references', 'notes.md'), 'user edit')
        throw new Error('Copy interrupted')
      }
    } }))
    const h = await loadSkillsStore()
    if (!available) trashItem.mockRejectedValue(new Error('Recycle bin unavailable'))
    const source = await writeSkill(h.examplesDir, 'partial')
    await writeText(join(source, 'references', 'guide.md'), 'original')
    const result = await h.store.importSkillDirectories([source], await skillRoot('user'), h.skillsDir)
    expect(result).toEqual({ names: [], failures: [{ name: 'partial', error: { code: 'failed', detail: 'Copy interrupted' },
      ...(!available ? { stagingPath: stage } : {}) }] })
    expect(trashItem).toHaveBeenCalledWith(stage)
    const retained = available ? join(h.root, 'trash', basename(stage)) : stage
    expect(await readFile(join(retained, 'references', 'notes.md'), 'utf8')).toBe('user edit')
    expect(await readdir(h.skillsDir)).toEqual(available ? [] : [basename(stage)])
  })

  it.each([true, false])('keeps a concurrent directory at publication and continues (empty: %s)', async empty => {
    const native = await vi.importActual<typeof import('./renameExclusive')>('./renameExclusive')
    vi.doMock('./renameExclusive', () => ({ renameExclusive: (from: string, to: string) => {
      if (basename(to) === 'occupied') {
        mkdirSync(to)
        if (!empty) writeFileSync(join(to, 'notes.md'), 'existing')
      }
      native.renameExclusive(from, to)
    } }))
    const h = await loadSkillsStore()
    const sources = await Promise.all(['occupied', 'fresh'].map(name => writeSkill(h.examplesDir, name)))
    expect(await h.store.importSkillDirectories(sources, await skillRoot('user'), h.skillsDir)).toEqual({
      names: ['fresh'], failures: [{ name: 'occupied', error: { code: 'already_exists', name: 'occupied' } }]
    })
    expect(await readdir(join(h.skillsDir, 'occupied'))).toEqual(empty ? [] : ['notes.md'])
  })

  it('checks the catalog capacity before committing any Skill and ignores private staging directories', async () => {
    const h = await loadSkillsStore()
    for (let start = 0; start < 2047; start += 64) {
      await Promise.all(Array.from({ length: Math.min(64, 2047 - start) }, (_, i) =>
        writeFile(join(h.skillsDir, `entry-${start + i}`), '')))
    }
    await mkdir(join(h.skillsDir, '.import-previous'))
    const sources = await Promise.all(['first-import', 'second-import'].map(name => writeSkill(h.examplesDir, name)))
    await expect(h.store.importSkillDirectories(sources, await skillRoot('user'), h.skillsDir)).rejects.toThrow('2048')
    expect(await h.store.importSkillDirectories([sources[0]], await skillRoot('user'), h.skillsDir)).toEqual({ names: ['first-import'], failures: [] })
    expect((await h.store.listSkillSnapshot()).skills.map(skill => skill.name)).toContain('first-import')
  })

  it('does not partially import a multi-selection when one Skill already exists', async () => {
    const fixture = await loadSkillsStore()
    await writeSkill(fixture.skillsDir, 'existing')
    const fresh = await writeSkill(join(fixture.root, 'imports'), 'fresh')
    const existing = await writeSkill(join(fixture.root, 'imports'), 'existing')

    const failure = await fixture.store.importSkillDirectories([fresh, existing], await skillRoot('user'), fixture.skillsDir).catch((reason) => reason)

    expect(fixture.store.toSkillImportError(failure)).toEqual({ code: 'already_exists', name: 'existing' })
    await expect(readFile(join(fixture.skillsDir, 'fresh', 'SKILL.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('derives a useful source name for a selected directory named skills and keeps shortcut aliases unique', async () => {
    const fixture = await loadSkillsStore()
    const first = join(fixture.root, 'company', 'skills')
    const second = join(fixture.root, 'personal', 'skills')
    await Promise.all([writeSkill(first, 'first-skill'), writeSkill(second, 'second-skill')])

    await fixture.store.addExternalSkillDirectory(first)
    await fixture.store.addExternalSkillDirectory(second)
    const snapshot = await fixture.store.listSkillSnapshot()
    const externalRoots = snapshot.roots.filter((root) => root.kind === 'external')

    expect(externalRoots.map(root => root.name)).toEqual(['company', 'personal'])
    expect(externalRoots.every(root => /^[0-9a-f]{12}$/.test(root.id))).toBe(true)
    expect(externalRoots[0].id).not.toBe(externalRoots[1].id)
    await expect(fixture.store.updateExternalSkillDirectory(externalRoots[1].id, {
      id: externalRoots[0].id, name: 'Other company',

    })).rejects.toThrow('cannot be edited')
  })

  it('does not add a built-in or current-project Skill root again as an external source', async () => {
    const fixture = await loadSkillsStore()
    const projectSkills = join(fixture.workspace, '.agents', 'skills')
    await writeSkill(projectSkills, 'project-skill')
    fixture.projectSettings.skillDirectories = [directoryReference(projectSkills)]
    await mkdir(fixture.examplesDir, { recursive: true })
    await fixture.store.initializeSkillsStore()

    await expect(fixture.store.addExternalSkillDirectory(fixture.skillsDir, 'project-id')).rejects.toThrow('already managed')
    await expect(fixture.store.addExternalSkillDirectory(fixture.systemDir, 'project-id')).rejects.toThrow('already managed')
    await expect(fixture.store.addExternalSkillDirectory(fixture.examplesDir, 'project-id')).rejects.toThrow('already managed')
    await expect(fixture.store.addExternalSkillDirectory(projectSkills, 'project-id')).rejects.toThrow('already managed')
  })

  it('reports a broken Skill-directory link locally without hiding other Skills', async () => {
    const fixture = await loadSkillsStore()
    await writeSkill(fixture.skillsDir, 'healthy')
    await symlink(join(fixture.root, 'missing-target'), join(fixture.skillsDir, 'broken'), 'dir')

    const snapshot = await fixture.store.listSkillSnapshot()

    expect(snapshot.skills.find((skill) => skill.name === 'healthy')?.loadError).toBeUndefined()
    expect(snapshot.skills.find((skill) => skill.name === 'broken')).toMatchObject({ linked: true, loadError: { code: 'missing_skill_file' } })
  })
})

it('edits user skill files while keeping system files read-only', async () => {
  const fixture = await loadSkillsStore()
  await writeSkill(fixture.bundledSystemDir, 'system-one')
  await writeSkill(fixture.skillsDir, 'user-one')
  const store = await import('./skillsStore')
  await store.initializeSkillsStore()
  const snapshot = await store.listSkillSnapshot()
  const user = snapshot.skills.find(skill => skill.source === 'user')!
  const system = snapshot.skills.find(skill => skill.source === 'system')!
  const before = await store.readSkillFile(undefined, user.id, 'SKILL.md')
  expect(before.editable).toBe(true)
  await store.saveSkillFile(undefined, user.id, 'SKILL.md', { content:skillText('user-one','Updated description'),revision:before.revision!,resolvedPath:before.resolvedPath, rootPath: before.rootPath })
  expect((await store.listSkillSnapshot()).skills.find(skill => skill.id === user.id)?.description).toBe('Updated description')
  const systemFile = await store.readSkillFile(undefined, system.id, 'SKILL.md')
  expect(systemFile.editable).toBe(false)
  await expect(store.saveSkillFile(undefined, system.id, 'SKILL.md', {content:systemFile.content!,revision:systemFile.revision!,resolvedPath:systemFile.resolvedPath, rootPath: systemFile.rootPath})).rejects.toThrow('read-only')
})
