import { describe, expect, it } from 'vitest'
import { registerResourceEntries, relocateResourceEntry } from './resourceRegistration'
import { parseResourceSources, serializeResourcePackages, serializeResourceSources } from '@shared/resourceTree'

describe('host resource registrations', () => {
  it('assigns separate keys to filesystem copies and retains missing entries through discovery', () => {
    const first = registerResourceEntries([], ['reader'])
    const second = registerResourceEntries(first.entries, ['reader', 'reader-copy'])
    expect(new Set(second.found.map(item => item.key)).size).toBe(2)
    expect(second.found[0]).toEqual(first.found[0])
    expect(registerResourceEntries(second.entries, []).entries).toEqual(second.entries)
    expect(registerResourceEntries(second.entries, ['reader']).changed).toBe(false)
    expect(first.entries).toHaveLength(1)
  })

  it('keeps identity during an explicit rename without changing the original draft', () => {
    const original = registerResourceEntries([], ['reader']).entries
    const changed = relocateResourceEntry(original, original[0].key, 'reader-copy')
    expect(changed[0].key).toBe(original[0].key)
    expect(original[0].relativePath).toBe('reader')
    expect(registerResourceEntries(changed, ['reader-copy']).changed).toBe(false)
    expect(registerResourceEntries(changed, ['reader']).found[0].key).not.toBe(original[0].key)
  })

  it('checks location collisions according to the current filesystem boundary', () => {
    const original = registerResourceEntries([], ['Reader'], true).entries
    expect(registerResourceEntries(original, ['reader'], true).found[0].key).toBe(original[0].key)
    expect(registerResourceEntries(original, ['reader'], false).found[0].key).not.toBe(original[0].key)
    expect(() => registerResourceEntries([], ['reader', 'Reader'], true)).toThrow('Duplicate')
    const two = registerResourceEntries(original, ['other'], true).entries
    expect(() => relocateResourceEntry(two, two[1].key, 'reader', true)).toThrow('already registered')
  })

  it('allows local keys to repeat under different owners and rejects sibling duplicates', () => {
    const source = { key: '111111111111', name: 'Shared', path: 'D:/skills', entries: [{ key: '222222222222', relativePath: 'reader' }] }
    expect(parseResourceSources(serializeResourceSources([source]))).toEqual([source])
    expect(() => serializeResourceSources([source, source])).toThrow('Duplicate')
    const packages = ['aaaaaaaaaaaa', 'bbbbbbbbbbbb'].map(key => ({ key, sourceId: 'user', relativePath: key, skillSources: [source], toolSources: [] }))
    expect(serializeResourcePackages(packages).map(item => item.skill_sources[0].entries[0].key)).toEqual(['222222222222', '222222222222'])
  })

  it.each(['../reader', '/reader', 'a/../b', 'a\\b', 'C:/reader', ''])('rejects a nonlocal resource location: %s', path => {
    expect(() => registerResourceEntries([], [path])).toThrow()
  })
})
