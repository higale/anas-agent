import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const trashItem = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ shell: { trashItem } }))
vi.mock('./runtimeLogger', () => ({ runtimeLog: vi.fn() }))
vi.mock('./plugins/pluginRuntime', () => ({ pluginRuntime: () => ({ store: { exclusive: (operation: () => unknown) => operation(), list: async () => [] } }) }))
let root: string
let store: typeof import('./skillsStore')
const configPath = () => join(root, 'config/skills.json')
const text = (name: string) => `---\nname: ${name}\ndescription: Use ${name}.\n---\nInstructions.\n`
async function writeSkill(path: string, name: string) { await mkdir(path, { recursive: true }); await writeFile(join(path, 'SKILL.md'), text(name)) }

beforeEach(async () => {
  vi.resetModules()
  root = await mkdtemp(join(tmpdir(), 'anas-skill-registration-'))
  await mkdir(join(root, 'bundled/skills'), { recursive: true })
  await mkdir(join(root, 'config'), { recursive: true })
  await writeFile(configPath(), JSON.stringify({ version: 1, sources: [], availability: {} }))
  vi.doMock('./config/dataDir', () => ({
    skillsConfigFileName: 'skills.json', getDataDir: () => root, getSkillsDir: () => join(root, 'skills'),
    getSystemSkillsDir: () => join(root, 'bundled/skills'), getBundledDataDir: () => join(root, 'bundled'),
    getBundledExamplesDir: () => join(root, 'examples'), getConfigFile: (name: string) => join(root, 'config', name),
    getBundledConfigFile: (name: string) => join(root, 'templates', name)
  }))
  trashItem.mockReset().mockImplementation(path => rename(path, join(root, 'trash')))
  store = await import('./skillsStore')
})
afterEach(async () => { vi.doUnmock('./config/dataDir'); await rm(root, { recursive: true, force: true }) })

describe('skill host registrations', () => {
  it('registers direct copies once without touching shared skill files', async () => {
    const original = join(root, 'skills/reader'), copy = join(root, 'skills/reader-copy')
    await writeSkill(original, 'reader')
    const first = (await store.listSkillSnapshot()).skills[0]
    await cp(original, copy, { recursive: true })
    await writeSkill(copy, 'reader-copy')
    const [a, b] = await Promise.all([store.listSkillSnapshot(), store.listSkillSnapshot()])
    expect(a.skills.map(skill => skill.id)).toEqual(b.skills.map(skill => skill.id))
    expect(a.skills.find(skill => skill.name === 'reader')?.id).toBe(first.id)
    expect(new Set(a.skills.map(skill => skill.id)).size).toBe(2)
    expect(a.skills.every(skill => /^[a-f0-9]{12}:[a-f0-9]{12}$/.test(skill.id))).toBe(true)
    expect(await readFile(join(original, 'SKILL.md'), 'utf8')).toBe(text('reader'))
    expect(await readFile(join(copy, 'SKILL.md'), 'utf8')).toBe(text('reader-copy'))
  })

  it('preserves selection and usage when a skill is renamed through the editor', async () => {
    await writeSkill(join(root, 'skills/reader'), 'reader')
    const skill = (await store.listSkillSnapshot()).skills[0]
    await store.updateSkillAvailability(undefined, skill.id, { modelAvailable: false, userAvailable: false })
    const original = await store.readSkillFile(undefined, skill.id, 'SKILL.md')
    const saved = await store.saveSkillFile(undefined, skill.id, 'SKILL.md', { ...original, content: text('renamed'), revision: original.revision! })
    expect(saved.skillId).toBe(skill.id)
    expect((await store.listSkillSnapshot()).skills).toContainEqual(expect.objectContaining({ id: skill.id, name: 'renamed', modelAvailable: false, userAvailable: false }))
    expect(await readFile(join(root, 'skills/renamed/SKILL.md'), 'utf8')).toBe(text('renamed'))
  })

  it('returns a committed key from creation and does not reuse it after explicit deletion', async () => {
    const snapshot = await store.listSkillSnapshot(), source = snapshot.roots.find(source => source.kind === 'user')!
    const id = await store.createSkillPackage(source.id, text('created'), source.resolvedPath ?? source.path)
    const skill = (await store.listSkillSnapshot()).skills.find(skill => skill.id === id)!
    expect(skill.name).toBe('created')
    await store.deleteSkillPackage(id, { ...skill, rootPath: source.resolvedPath ?? source.path })
    await writeSkill(join(root, 'skills/created'), 'created')
    expect((await store.listSkillSnapshot()).skills[0].id).not.toBe(id)
  })

  it('keeps registered identity when the source disappears or a definition becomes invalid', async () => {
    await writeSkill(join(root, 'skills/reader'), 'reader')
    const original = (await store.listSkillSnapshot()).skills[0]
    await writeFile(join(root, 'skills/reader/SKILL.md'), 'invalid')
    expect((await store.listSkillSnapshot()).skills[0]).toMatchObject({ id: original.id, loadError: expect.any(Object) })
    const before = await readFile(configPath(), 'utf8')
    await rename(join(root, 'skills/reader'), join(root, 'offline'))
    expect((await store.listSkillSnapshot()).skills).toEqual([])
    expect(await readFile(configPath(), 'utf8')).toBe(before)
  })
})
