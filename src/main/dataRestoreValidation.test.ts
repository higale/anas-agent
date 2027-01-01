import { writeProjectFixture } from '../test/projectDirectories'
import Database from 'better-sqlite3'
import type { AgentThreadCreate } from '../shared/agentTypes'
import { defaultCapabilities, serializeCapabilities } from '@shared/agentCapabilities'
import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentStorage } from './agent/agentStorage'
import { configFileNames, getAgentCatalogFile, getAgentConversationDatabaseFile } from './config/dataDir'
import { validateRestoredDataDirectory as validateDirectory } from './dataRestoreValidation'

const temporaryDirectories: string[] = []

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'anas-restore-validation-'))
  temporaryDirectories.push(root)
  await mkdir(join(root, 'config'))
  for (const name of configFileNames) await cp(join(process.cwd(), 'data', 'config', name), join(root, 'config', name))
  return root
}

async function writeText(path: string, value: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, value, 'utf8')
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('restored native data validation', () => {
  const validateRestoredDataDirectory = validateDirectory
  async function seedStorage(root: string, kind: 'empty' | 'default' | 'paired' | 'projects' | 'missing-project') {
    const storage = AgentStorage.openNative(root)
    const options: AgentThreadCreate[] = kind === 'empty' ? [] : kind === 'paired' ? [{}, {}]
      : kind === 'projects' ? [{ projectId: 'project-1', title: 'Project conversation' }, { title: 'Default conversation' }]
        : kind === 'missing-project' ? [{ projectId: 'missing-project' }] : [{}]
    try { return options.map(option => storage.createThread(option)) } finally { storage.close() }
  }
  it('validates Agent packages and rejects the removed array format without converting it', async () => {
    const root = await fixture()
    await expect(validateRestoredDataDirectory(root)).resolves.toBeUndefined()
    const path = join(root, 'config/subagents.json')
    const old = JSON.stringify({ version: 0, subagents: [] })
    await writeFile(path, old)
    await expect(validateRestoredDataDirectory(root)).rejects.toThrow('version')
    expect(await readFile(path, 'utf8')).toBe(old)
  })

  it('accepts nested managed packages while continuing to validate adjacent user packages', async () => {
    const root = await fixture()
    for (const category of ['skills', 'plugins']) {
      await cp(join(process.cwd(), 'data', category), join(root, category, '_system'), { recursive: true })
    }
    await writeText(join(root, 'skills/personal/SKILL.md'), '---\nname: personal\ndescription: Personal skill\n---\nBody\n')
    await cp(join(process.cwd(), 'data/examples/tools/read_text_raw'), join(root, 'tools/read_text_raw'), { recursive: true })
    await expect(validateRestoredDataDirectory(root)).resolves.toBeUndefined()
    await writeText(join(root, 'skills/personal/SKILL.md'), 'invalid skill')
    await expect(validateRestoredDataDirectory(root)).rejects.toThrow('Invalid skill personal')
  })

  it.each([{ type: 'icon', name: 'missing' }, { type: 'icon', name: 'heart', color: 'missing' }, null])('rejects invalid saved avatar %j without changing settings', async choice => {
    const root = await fixture(), path = join(root, 'config/settings.json')
    const document = JSON.parse(await readFile(path, 'utf8'))
    document.profile.assistant.icon_choice = choice
    const before = JSON.stringify(document)
    await writeFile(path, before)
    await expect(validateRestoredDataDirectory(root)).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe(before)
  })

  it('accepts a saved avatar without creating an asset directory and ignores retired files', async () => {
    const root = await fixture(), path = join(root, 'config/settings.json')
    const document = JSON.parse(await readFile(path, 'utf8'))
    document.profile.assistant.icon_choice = { type: 'icon', name: 'heart', color: 'red' }
    const before = JSON.stringify(document)
    await writeFile(path, before)
    await expect(validateRestoredDataDirectory(root)).resolves.toBeUndefined()
    await expect(lstat(join(root, 'config/assets'))).rejects.toMatchObject({ code: 'ENOENT' })
    await writeText(join(root, 'config/assets/avatar.json'), '{retired invalid metadata')
    await expect(validateRestoredDataDirectory(root)).resolves.toBeUndefined()
    expect(await readFile(path, 'utf8')).toBe(before)
    expect(await readFile(join(root, 'config/assets/avatar.json'), 'utf8')).toBe('{retired invalid metadata')
  })

  it.each(['settings', 'models', 'subagents', 'mcps', 'skills', 'tools'])('requires the current explicit version in %s and never rewrites rejected data', async name => {
    const root = await fixture()
    const path = join(root, 'config', `${name}.json`)
    const document = JSON.parse(await readFile(path, 'utf8'))
    for (const version of [undefined, ['subagents', 'skills', 'tools'].includes(name) ? 0 : 1, 99]) {
      const candidate = { ...document, version }
      const raw = JSON.stringify(candidate)
      await writeFile(path, raw)
      await expect(validateRestoredDataDirectory(root)).rejects.toThrow(/version/)
      expect(await readFile(path, 'utf8')).toBe(raw)
    }
  })

  it('accepts formal config, project, input history, Skill, custom tool, SQLite, and attachment state', async () => {
    const root = await fixture()
    await writeProjectFixture(root, {
      version: 0,
      projects: [{
 capabilities: serializeCapabilities(defaultCapabilities), restrict_subagents: false, coding_mode: false, advanced_settings: true, prompt: '',
        id: 'project-1',
        name: 'Project',

        pinned: false,
        collapsed: false,
        sourceFolders: ['D:/workspace'],
        createdAt: '2026-08-10T00:00:00.000Z',
        updatedAt: '2026-08-10T00:00:00.000Z'
      }, {
 capabilities: serializeCapabilities(defaultCapabilities), restrict_subagents: false, coding_mode: false, advanced_settings: true, prompt: '',
        id: 'default-workspace',
        name: 'Default Workspace',

        pinned: false,
        collapsed: false,
        sourceFolders: ['D:/default-workspace'],
        createdAt: '2026-08-10T00:00:00.000Z',
        updatedAt: '2026-08-10T00:00:00.000Z'
      }]
    })
    await writeText(join(root, 'db/input_history.json'), JSON.stringify({
      version: 0,
      maxHistory: 10,
      items: []
    }))
    await writeText(join(root, 'skills', 'sample', 'SKILL.md'), '---\nname: sample\ndescription: Sample skill\n---\nBody\n')
    await cp(join(process.cwd(), 'data/examples/tools/read_text_raw'), join(root, 'tools/read_text_raw'), { recursive: true })
    await writeText(join(root, 'config/tools.json'), JSON.stringify({ version: 1, order: [], sources: [] }))
    await seedStorage(root, 'projects')

    for (const directory of ['db/projects', 'db/projects/default-workspace/conversations', 'db/projects/project-1/conversations']) {
      await writeText(join(root, directory, '.DS_Store'), 'Finder metadata')
    }

    await expect(validateRestoredDataDirectory(root)).resolves.toBeUndefined()
  })

  it('rejects invalid tool settings or a non-directory tools root before restore', async () => {
    const root = await fixture()
    await writeText(join(root, 'config/tools.json'), JSON.stringify({ version: 1, order: [], sources: 'invalid' }))
    await expect(validateRestoredDataDirectory(root)).rejects.toThrow('Invalid resource')
    await writeText(join(root, 'config/tools.json'), JSON.stringify({ version: 1, order: [], sources: [] }))
    await writeText(join(root, 'tools'), 'not a directory')
    await expect(validateRestoredDataDirectory(root)).rejects.toThrow('Restored tools must be a directory')
  })

  it('accepts missing plugin configuration and ignores damaged old host files while validating the new file', async () => {
    const root = await fixture(), path = join(root, 'config/plugins.json')
    await rm(path)
    const old = join(root, 'db/plugins/example/anas-installation.json')
    await writeText(old, '{damaged old installation')
    await writeText(join(root, 'db/plugins/example/state.json'), '{damaged old preference')
    await expect(validateRestoredDataDirectory(root)).resolves.toBeUndefined()
    await expect(lstat(path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(old, 'utf8')).toBe('{damaged old installation')
    const invalid = JSON.stringify({ version: 0, plugins: [{ id: 'example', enabled: 'bad' }] })
    await writeText(path, invalid)
    await expect(validateRestoredDataDirectory(root)).rejects.toThrow('plugin host settings')
    expect(await readFile(path, 'utf8')).toBe(invalid)
    await writeText(path, JSON.stringify({ version: 0 }))
    await expect(validateRestoredDataDirectory(root)).resolves.toBeUndefined()
  })

  it('accepts a missing default model without rewriting the backup settings', async () => {
    const root = await fixture()
    const path = join(root, 'config/settings.json')
    const text = JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), default_model_id: 'missing-model' })
    await writeText(path, text)
    await expect(validateRestoredDataDirectory(root)).resolves.toBeUndefined()
    expect(await readFile(path, 'utf8')).toBe(text)
  })

  it('rejects malformed and semantically invalid configuration', async () => {
    const root = await fixture()
    await writeText(join(root, 'config', 'settings.json'), '{not json')
    await expect(validateRestoredDataDirectory(root)).rejects.toThrow()

    await cp(join(process.cwd(), 'data', 'config', 'settings.json'), join(root, 'config', 'settings.json'), { force: true })
    const parsed = JSON.parse(await readFile(join(root, 'config', 'settings.json'), 'utf8')) as Record<string, unknown>
    parsed.default_model_id = 42
    await writeText(join(root, 'config', 'settings.json'), JSON.stringify(parsed))
    await expect(validateRestoredDataDirectory(root)).rejects.toThrow('default_model_id')

    const skillsRoot = await fixture()
    await writeText(join(skillsRoot, 'config', 'skills.json'), JSON.stringify({ version: 1, order: [], sources: 'invalid', availability: {} }))
    await expect(validateRestoredDataDirectory(skillsRoot)).rejects.toThrow('Invalid resource')
  })

  it('rejects a corrupt catalog instead of activating it', async () => {
    const root = await fixture()
    await writeText(getAgentCatalogFile(root), 'not a sqlite database')
    await expect(validateRestoredDataDirectory(root)).rejects.toThrow()
  })

  it('rejects a corrupt conversation from the otherwise valid catalog', async () => {
    const root = await fixture()
    const [thread] = await seedStorage(root, 'default')
    await writeText(getAgentConversationDatabaseFile(thread.id, root), 'not a sqlite database')

    await expect(validateRestoredDataDirectory(root)).rejects.toThrow()
  })

  it('rejects a missing conversation instead of restoring an incomplete catalog', async () => {
    const root = await fixture()
    const [thread] = await seedStorage(root, 'default')
    await rm(getAgentConversationDatabaseFile(thread.id, root))

    await expect(validateRestoredDataDirectory(root)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects conversation files absent from the catalog', async () => {
    const root = await fixture()
    await seedStorage(root, 'empty')
    await writeText(getAgentConversationDatabaseFile('unlisted', root), 'unlisted content')

    await expect(validateRestoredDataDirectory(root)).rejects.toThrow('Unexpected conversation storage entry: unlisted')
  })

  it('does not inspect record ownership when restoring supported conversation formats', async () => {
    const root = await fixture()
    const [first, second] = await seedStorage(root, 'paired')
    const firstFile = getAgentConversationDatabaseFile(first.id, root)
    const secondFile = getAgentConversationDatabaseFile(second.id, root)
    const temporary = join(root, 'swap.sqlite')
    await rename(firstFile, temporary)
    await rename(secondFile, firstFile)
    await rename(temporary, secondFile)

    await expect(validateRestoredDataDirectory(root)).resolves.toBeUndefined()
  })

  it('does not validate a saved thread project reference during restore', async () => {
    const root = await fixture()
    await seedStorage(root, 'missing-project')

    await expect(validateRestoredDataDirectory(root)).resolves.toBeUndefined()
  })

  it('does not parse memory job records or validate saved catalog values during restore', async () => {
    const root = await fixture()
    await seedStorage(root, 'default')
    const memory = new Database(join(root, 'db/memory.sqlite'))
    memory.exec("INSERT INTO memory_jobs VALUES ('unparsed',0,'pending','{}')"); memory.close()
    const catalog = new Database(getAgentCatalogFile(root))
    catalog.exec("PRAGMA ignore_check_constraints=ON; UPDATE agent_conversations SET access_mode='invalid'"); catalog.close()
    const files = [join(root, 'db/memory.sqlite'), getAgentCatalogFile(root)]
    const before = await Promise.all(files.map(file => readFile(file)))
    await expect(validateRestoredDataDirectory(root)).resolves.toBeUndefined()
    expect(await Promise.all(files.map(file => readFile(file)))).toEqual(before)
  })

  it('rejects invalid project and Skill data', async () => {
    const projectRoot = await fixture()
    await writeProjectFixture(projectRoot, { version: 0, projects: [{ id: 1 }] })
    await expect(validateRestoredDataDirectory(projectRoot)).rejects.toThrow(/Invalid project UI state/)

    const skillRoot = await fixture()
    await writeText(join(skillRoot, 'skills', 'broken', 'SKILL.md'), 'missing front matter')
    await expect(validateRestoredDataDirectory(skillRoot)).rejects.toThrow('Invalid skill broken')
  })
})
