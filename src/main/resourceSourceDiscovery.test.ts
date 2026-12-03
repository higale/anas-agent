import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverResourceDirectories, mergeResourceRegistrations } from './resourceSourceDiscovery'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'anas-source-discovery-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })
const source = (path: string) => ({ id: '111111111111', name: 'Library', path })

describe('resource discovery and draft registration', () => {
  it('registers external copies independently without modifying shared package files', async () => {
    await mkdir(join(root, 'original'))
    const content = '---\nname: example\ndescription: Example\n---\nBody'
    await writeFile(join(root, 'original/SKILL.md'), content)
    const [before] = await discoverResourceDirectories([source(root)], 'skill')
    await cp(join(root, 'original'), join(root, 'copy'), { recursive: true })
    const [after] = await discoverResourceDirectories([before], 'skill')
    expect(after.entries?.find(entry => entry.relativePath === 'original')).toEqual(before.entries![0])
    expect(after.entries).toHaveLength(2)
    expect(new Set(after.entries!.map(entry => entry.key)).size).toBe(2)
    const { readdir, readFile } = await import('node:fs/promises')
    for (const path of ['original', 'copy']) {
      expect(await readdir(join(root, path))).toEqual(['SKILL.md'])
      expect(await readFile(join(root, path, 'SKILL.md'), 'utf8')).toBe(content)
    }
  })

  it('retains missing and malformed registrations so reconnecting or fixing a file preserves identity', async () => {
    await mkdir(join(root, 'broken')); await writeFile(join(root, 'broken/TOOL.json'), '{')
    const [registered] = await discoverResourceDirectories([source(root)], 'tool')
    await rm(join(root, 'broken'), { recursive: true })
    const [missing] = await discoverResourceDirectories([registered], 'tool')
    expect(missing.entries).toEqual(registered.entries)
    await mkdir(join(root, 'broken')); await writeFile(join(root, 'broken/TOOL.json'), '{}')
    expect((await discoverResourceDirectories([missing], 'tool'))[0].entries).toEqual(registered.entries)
    expect(registered.entries).toHaveLength(1)
  })

  it('merges a stale preview into authoritative discoveries and remaps only provisional references', () => {
    const saved = { ...source(root), entries: [{ key: '222222222222', relativePath: 'first' }, { key: '333333333333', relativePath: 'later' }] }
    const draft = { ...source(root), name: 'Renamed display', entries: [{ key: '444444444444', relativePath: 'first' }, { key: '555555555555', relativePath: 'draft' }] }
    const merged = mergeResourceRegistrations([saved], [draft], key => `project:${key}`)
    expect(merged.directories[0]).toEqual({ ...draft, entries: [...saved.entries, draft.entries[1]] })
    expect(merged.reference('project:111111111111:444444444444')).toBe('project:111111111111:222222222222')
    expect(merged.reference('project:111111111111:333333333333')).toBe('project:111111111111:333333333333')
    expect(draft.entries[0].key).toBe('444444444444')
  })

  it('rejects conflicting locators and keys without mutating the current registration', () => {
    const saved = { ...source(root), entries: [{ key: '222222222222', relativePath: 'first' }] }
    const before = structuredClone(saved)
    expect(() => mergeResourceRegistrations([saved], [{ ...saved, path: join(root, 'other') }], key => key)).toThrow('location changed')
    expect(() => mergeResourceRegistrations([saved], [{ ...saved, entries: [{ key: '222222222222', relativePath: 'other' }] }], key => key)).toThrow('Conflicting')
    expect(saved).toEqual(before)
  })
})
