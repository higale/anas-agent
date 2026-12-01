import { describe, expect, it } from 'vitest'
import { isResourceId, normalizeResourceDirectories, readResourceDirectories, updateResourceDirectory, renameResourceDirectoryEntries } from './resourceIdentity'
import { normalizeSubagentPackageSettings } from './subagentPackages'
import { normalizeExpertPackageSettings } from './expertPackages'
import { normalizeToolSettings } from './toolPackages'

describe('public resource identities', () => {
  it('rewrites only the edited directory namespace and retains current choices over stale target entries', () => {
    const entries = [
      { id: 'expert:reader:skill:new:guide', model: true, shortcut: true },
      { id: 'expert:reader:skill:old:guide', model: false, shortcut: false },
      { id: 'expert:reader:skill:old:notes', model: true, shortcut: false },
      { id: 'expert:reader:skill:older:guide', model: true, shortcut: true },
      { id: 'expert:other:skill:old:guide', model: false, shortcut: true },
      { id: 'expert:reader:tool:old:guide', model: false, shortcut: false },
      { id: 'expert:reader:skill:new:default-choice', model: true, shortcut: true }
    ]
    const before = structuredClone(entries)
    expect(renameResourceDirectoryEntries(entries, 'expert:reader:skill:old', 'expert:reader:skill:new')).toEqual([
      { ...entries[1], id: 'expert:reader:skill:new:guide' },
      { ...entries[2], id: 'expert:reader:skill:new:notes' }, ...entries.slice(3, 6)
    ])
    expect(entries).toEqual(before)
    expect(renameResourceDirectoryEntries(entries, 'old', 'old')).toEqual(entries)
  })
  it.each(['con', 'x'.repeat(65)])('ignores unsupported stored package references without accepting them in new settings: %s', id => {
    const original = { order: [id, 'reader'], disabled: [id, 'reader'], external_directories: [
      { id, name: 'Old source', path: '/old' }, { id: 'docs', name: 'Documents', path: '/current' }
    ] }
    const before = structuredClone(original)
    for (const [normalize, version] of [[normalizeSubagentPackageSettings, 1], [normalizeExpertPackageSettings, 0]] as const) {
      expect(normalize({ ...original, version }, true)).toEqual({ version, order: ['reader'], disabled: ['reader'], external_directories: [original.external_directories[1]] })
      expect(() => normalize({ ...original, version })).toThrow()
    }
    expect(normalizeToolSettings({ ...original, version: 0 }, true).externalDirectories).toEqual([original.external_directories[1]])
    expect(() => normalizeToolSettings({ ...original, version: 0 })).toThrow()
    expect(original).toEqual(before)
  })
  it('reads only current directory references without interpreting or changing old entries', () => {
    const input = ['D:/old', { path: 'D:/old-object' }, { id: 'docs', name: '文档', path: 'D:/current' }]
    const before = structuredClone(input)
    expect(readResourceDirectories(input)).toEqual([input[2]])
    expect(input).toEqual(before)
    expect(readResourceDirectories(undefined)).toEqual([])
    expect(() => normalizeResourceDirectories(input)).toThrow()
  })
  it('allows duplicate display names but rejects conflicting public directory IDs', () => {
    const roots = [{ id: 'a', name: '共享', path: '/a' }, { id: 'b', name: '共享', path: '/b' }]
    expect(normalizeResourceDirectories(roots)).toEqual(roots)
    expect(() => updateResourceDirectory(roots, '/b', { id: 'A', name: '不同' })).toThrow('Duplicate')
    expect(updateResourceDirectory(roots, '/a', { id: 'new-a', name: '新目录' })[0]).toEqual({ id: 'new-a', name: '新目录', path: '/a' })
    expect(roots[0].id).toBe('a')
  })
  it.each(['', 'bad id', '../outside', 'a:b', 'CON', 'LPT1', 'x'.repeat(65)])('rejects unsafe public ID %s', id => {
    expect(isResourceId(id)).toBe(false)
  })
  it.each(['read-data', 'My_ID', '123abc'])('accepts public ID %s', id => { expect(isResourceId(id)).toBe(true) })
})
