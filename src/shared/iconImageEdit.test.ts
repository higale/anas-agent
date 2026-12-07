import { describe, expect, it } from 'vitest'
import { iconImageEditFromRaw, iconImageEditToRaw, requireIconImageEdit } from './iconImageEdit'
import { iconChoiceFromFields, iconFieldsFromChoice } from './iconAppearance'
import { requireIconChoice } from './iconChoice'

const edit = { sourcePath: '/images/source.svg', crop: { x: -50, y: 0, width: 200, height: 100 }, rotation: 90 }
describe('shared image editing information', () => {
  it('round trips padded crops and source paths without accessing the original file', () => {
    expect(iconImageEditFromRaw(iconImageEditToRaw(edit))).toEqual(edit)
    const choice = { type: 'image' as const, data: 'data:image/png;base64,YQ==', edit }
    expect(requireIconChoice(iconChoiceFromFields(iconFieldsFromChoice(choice)))).toEqual(choice)
    expect(iconImageEditToRaw(edit)).toHaveProperty('source_path', edit.sourcePath)
  })
  it.each([{ ...edit, sourcePath: 'relative.png' }, { ...edit, rotation: 45 }, { ...edit, crop: { ...edit.crop, x: Infinity } }, { ...edit, crop: { ...edit.crop, width: 0 } }])('rejects invalid editing information %j', value => {
    expect(() => requireIconImageEdit(value)).toThrow()
  })
  it('accepts missing optional information and clears it when changing image type', () => {
    expect(iconImageEditFromRaw(undefined)).toBeUndefined()
    expect(iconFieldsFromChoice({ type: 'emoji', emoji: '🍍' }).iconImageEdit).toBeUndefined()
  })
})

it('keeps vector transforms independent from optional raster source metadata', () => {
  const svgTransform = { crop: edit.crop, rotation: edit.rotation }
  const choice = { type: 'image' as const, data: 'data:image/svg+xml;base64,PHN2Zy8+', svgTransform }
  expect(requireIconChoice(iconChoiceFromFields(iconFieldsFromChoice(choice)))).toEqual(choice)
  expect(() => requireIconChoice({ ...choice, data: 'data:image/png;base64,YQ==' })).toThrow('requires an SVG')
  expect(() => requireIconChoice({ ...choice, svgTransform: { ...svgTransform, rotation: 45 } })).toThrow('rotation')
  expect(iconFieldsFromChoice({ type: 'emoji', emoji: '🍍' }).iconSvgTransform).toBeUndefined()
})
