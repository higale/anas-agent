import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import i18next, { initializeI18n } from '@renderer/i18n'
import { parseSlashSkillInput } from '@shared/skillShortcuts'
import { presentMessage } from '../../../../runtime/messagePresentation'
import { invokeSkillShortcut } from './invokeSkillShortcut'

beforeAll(async () => { await initializeI18n(true) })
afterEach(() => vi.unstubAllGlobals())

it.each(['en', 'zh-CN'])('keeps the qualified manual command through an unavailable hint and resend (%s)', async lng => {
  const t = i18next.getFixedT(lng)
  const invoke = vi.fn().mockResolvedValueOnce({ handled: true, errorCode: 'user_unavailable', promptText: '', displayText: '/guide@2' })
    .mockResolvedValueOnce({ handled: true, promptText: 'Updated instructions', displayText: '/!guide@2 check' })
  vi.stubGlobal('gale', { skills: { invoke } })
  const hint = await invokeSkillShortcut('project', parseSlashSkillInput('/guide@2 check')!, t)
  expect(hint).toEqual({ error: expect.stringContaining('/!guide@2') })

  const saved = presentMessage({ role: 'user', blocks: [], text: 'Original instructions', displayText: '/!guide@2 check' }, 'message')
  const retry = await invokeSkillShortcut('project', saved.skillInvocation!, t)
  expect(invoke).toHaveBeenLastCalledWith('project', 'guide', '2', 'check', true, undefined)
  expect(retry).toMatchObject({ promptText: 'Updated instructions' })
})

it.each(['en', 'zh-CN'])('forwards the selected source and explains stale manual commands (%s)', async lng => {
  const t = i18next.getFixedT(lng)
  const invoke = vi.fn()
  vi.stubGlobal('gale', { skills: { invoke } })
  const command = parseSlashSkillInput('/!guide edit')!
  for (const [errorCode, label] of [
    ['source_changed', 'chat.skill_source_changed'],
    ['skill_invalid', 'chat.skill_invalid'],
    ['manual_unavailable', 'chat.skill_manual_unavailable'],
    ['skill_not_found', 'settings.skill_not_found']
  ] as const) {
    invoke.mockResolvedValueOnce({ handled: true, errorCode, promptText: '' })
    const result = await invokeSkillShortcut('project', command, t, { id: 'user:guide' })
    expect(invoke).toHaveBeenLastCalledWith('project', 'guide', undefined, 'edit', true, { id: 'user:guide' })
    expect(result).toEqual({ error: t(label, { name: 'guide' }) })
  }
})
