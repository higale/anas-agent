import { describe, expect, it } from 'vitest'
import { isResourceId, normalizeResourceDirectories, readResourceDirectories, updateResourceDirectory } from './resourceIdentity'
import { normalizeSubagentPackageSettings } from './subagentPackages'
import { normalizeExpertPackageSettings } from './expertPackages'
import { normalizeToolSettings } from './toolPackages'

describe('public resource identities', () => {
  it.each(['con', 'x'.repeat(65)])('ignores unsupported stored package references without accepting them in new settings: %s', id => {
    const original = { order: [id, 'reader'], disabled: [id, 'reader'], external_directories: [
      { id, name: 'Old source', path: '/old' }, { id: '111111111111', name: 'Documents', path: '/current' }
    ] }
    const before = structuredClone(original)
    for (const [normalize, version] of [[normalizeSubagentPackageSettings, 1], [normalizeExpertPackageSettings, 0]] as const) {
      expect(normalize({ ...original, version }, true)).toEqual({ version, order: ['reader'], disabled: ['reader'], external_directories: [original.external_directories[1]], packages: [] })
      expect(() => normalize({ ...original, version })).toThrow()
    }
    expect(() => normalizeToolSettings({ ...original, version: 0 }, true)).toThrow('Unsupported')
    expect(() => normalizeToolSettings({ ...original, version: 0 })).toThrow()
    expect(original).toEqual(before)
  })
  it('reads only current directory references without interpreting or changing old entries', () => {
    const input = ['D:/old', { path: 'D:/old-object' }, { id: '111111111111', name: '文档', path: 'D:/current' }]
    const before = structuredClone(input)
    expect(readResourceDirectories(input)).toEqual([input[2]])
    expect(input).toEqual(before)
    expect(readResourceDirectories(undefined)).toEqual([])
    expect(() => normalizeResourceDirectories(input)).toThrow()
  })
  it('allows duplicate display names but rejects changes to immutable directory keys', () => {
    const roots = [{ id: 'aaaaaaaaaaaa', name: '共享', path: '/a' }, { id: 'bbbbbbbbbbbb', name: '共享', path: '/b' }]
    expect(normalizeResourceDirectories(roots)).toEqual(roots)
    expect(() => updateResourceDirectory(roots, '/b', { id: 'A', name: '不同' })).toThrow('cannot be changed')
    expect(updateResourceDirectory(roots, '/a', { id: 'aaaaaaaaaaaa', name: '新目录' })[0]).toEqual({ id: 'aaaaaaaaaaaa', name: '新目录', path: '/a' })
    expect(roots[0].id).toBe('aaaaaaaaaaaa')
  })
  it.each(['', 'bad id', '../outside', 'a:b', 'CON', 'LPT1', 'x'.repeat(65)])('rejects unsafe public ID %s', id => {
    expect(isResourceId(id)).toBe(false)
  })
  it.each(['read-data', 'My_ID', '123abc'])('accepts public ID %s', id => { expect(isResourceId(id)).toBe(true) })
})
