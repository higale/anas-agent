import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ICON_COLORS, ICON_NAMES, iconChoiceFromFields, iconFieldsFromChoice, sameIconChoice } from './iconAppearance'
import { iconChoiceFromRaw, iconChoiceToRaw, normalizeAvatarRequest, repairIconChoice, requireIconChoice, resourceIconCatalog } from './iconChoice'

describe('shared icon choices', () => {
  it('recognizes unchanged saved choices and preserves edits to the same artwork', () => {
    const edit = { sourcePath: '/icon.png', crop: { x: 0, y: 0, width: 80, height: 80 }, rotation: 0 }
    const image = { type: 'image' as const, data: 'data:image/png;base64,YQ==', edit }
    expect(sameIconChoice(image, iconChoiceFromRaw(iconChoiceToRaw(image)))).toBe(true)
    expect(sameIconChoice(image, { ...image, edit: { ...edit, sourcePath: '/other.png' } })).toBe(false)
    expect(sameIconChoice(image, { ...image, edit: { ...edit, crop: { ...edit.crop, x: 3 } } })).toBe(false)
    expect(sameIconChoice(image, { ...image, edit: { ...edit, rotation: 90 } })).toBe(false)
    expect(sameIconChoice({ type: 'icon', name: 'heart' }, { type: 'icon', name: 'heart', color: 'red' })).toBe(false)
    expect(sameIconChoice({ type: 'emoji', emoji: '🍍' }, { type: 'emoji', emoji: '🍍' })).toBe(true)
  })

  it('projects only registered display choices without external editing paths', () => {
    const image = { type: 'image' as const, data: 'data:image/png;base64,YQ==', edit: { sourcePath: '/original.png', crop: { x: 0, y: 0, width: 100, height: 100 }, rotation: 0 } }
    expect(resourceIconCatalog({ subagents: [{ key: 'agent', iconChoice: image }, { key: 'default' }, { iconChoice: image }],
      experts: [{ key: 'expert', iconChoice: { type: 'icon', name: 'heart' } }] })).toEqual({
      subagents: { agent: { type: 'image', data: image.data } }, experts: { expert: { type: 'icon', name: 'heart' } }
    })
  })
  it.each([
    { type: 'emoji', emoji: '🍍' }, { type: 'icon', name: 'heart', color: 'red' },
    { type: 'image', data: 'data:image/png;base64,YQ==', edit: { source_path: '/original.png', crop: { x: -50, y: 0, width: 200, height: 100 }, rotation: 90 } },
    { type: 'image', data: 'data:image/svg+xml;base64,PHN2Zy8+', svg_transform: { crop: { x: 0, y: 0, width: 100, height: 100 }, rotation: 0 } }
  ])('round trips a persisted $type without losing optional information', raw => {
    expect(iconChoiceToRaw(iconChoiceFromRaw(raw))).toEqual(raw)
  })
  it('defaults only missing choices and salvages optional metadata only during explicit repair', () => {
    expect(iconChoiceFromRaw(undefined)).toBeUndefined()
    for (const invalid of [null, '', {}, { type: 'icon', name: 'heart', color: 'bad' }]) expect(() => iconChoiceFromRaw(invalid)).toThrow()
    const damaged = { type: 'image', data: 'data:image/png;base64,YQ==', edit: { source_path: '/original.png', crop: {}, rotation: 0 } }
    expect(() => iconChoiceFromRaw(damaged)).toThrow()
    expect(repairIconChoice(damaged)).toEqual({ type: 'image', data: damaged.data })
    expect(damaged.edit.crop).toEqual({})
  })
  it.each([{ type: 'emoji', emoji: '👩🏽‍💻' }, { type: 'icon', name: 'pineapple', color: 'green' }, { type: 'image', data: 'data:image/png;base64,YQ==' }] as const)('round trips $type through project/provider fields', choice => {
    expect(iconChoiceFromFields(iconFieldsFromChoice(choice))).toEqual(choice)
  })
  it.each([{ type: 'icon', name: 'missing' }, { type: 'icon', name: 'heart', color: 'auto' }, { type: 'emoji', emoji: '' }, { type: 'image', data: '' }, { type: 'other' }])('rejects invalid choice %j', choice => {
    expect(() => requireIconChoice(choice)).toThrow()
  })
  it('defaults an absent optional avatar request to null and rejects the retired path-only format', () => {
    expect(normalizeAvatarRequest(undefined)).toBeNull()
    expect(normalizeAvatarRequest(null)).toBeNull()
    expect(() => normalizeAvatarRequest('/avatar.png')).toThrow()
    expect(normalizeAvatarRequest({ type: 'default' })).toEqual({ type: 'default' })
  })
  it('keeps automatic-color icons JSON-safe when normalizing choices and avatar requests', () => {
    const choice = { type: 'icon', name: 'heart' }
    expect(requireIconChoice(choice)).toStrictEqual(choice)
    expect(iconChoiceFromRaw(choice)).toStrictEqual(choice)
    expect(normalizeAvatarRequest(choice)).toStrictEqual(choice)
  })
  it('keeps the config Skill catalog complete and free of nonexistent icons', () => {
    const text = readFileSync(join(process.cwd(), 'data/skills/config/references/avatar.md'), 'utf8')
    const rows = [...text.slice(text.indexOf('## Supported icons')).matchAll(/^[|] `([^`]+)` [|]/gm)].map(match => match[1])
    expect(rows).toEqual([...ICON_NAMES])
    const colorLine = text.split('\n').find(line => line.startsWith('Supported colors:'))!
    expect([...colorLine.matchAll(/`([^`]+)`/g)].map(match => match[1])).toEqual([...ICON_COLORS])
  })
})
