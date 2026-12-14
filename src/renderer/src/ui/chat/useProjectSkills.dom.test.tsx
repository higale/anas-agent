import { defaultCapabilities } from '@shared/agentCapabilities'
import { directoryReference } from '../../../../test/resourceFixtures'
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { GaleApi, SkillSnapshot } from '@shared/types'
import { useProjectSkills } from './useProjectSkills'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t }) }))
vi.mock('../notice', () => ({ notice: { error: vi.fn() } }))
const t = (key: string) => key
const project = { id: 'project', capabilities: defaultCapabilities }
const globalSkills: SkillSnapshot = { roots: [], skills: [] }

describe('project skills for the composer', () => {
  it('discards skills from the previous project and ignores late responses', async () => {
    let resolveFirst!: (snapshot: SkillSnapshot) => void
    const first = new Promise<SkillSnapshot>((resolve) => { resolveFirst = resolve })
    const second: SkillSnapshot = { projectId: 'second', roots: [], skills: [] }
    const get = vi.fn().mockReturnValueOnce(first).mockResolvedValue(second)
    Object.defineProperty(window, 'gale', { configurable: true, value: { skills: { getShortcuts: get } } as unknown as GaleApi })
    const { result, rerender } = renderHook(input => useProjectSkills(input, globalSkills), {
      initialProps: { ...project, id: 'first' }
    })
    rerender({ ...project, id: 'second' })
    expect(result.current).toBeUndefined()
    await waitFor(() => expect(result.current).toBe(second))
    await act(async () => { resolveFirst({ projectId: 'first', roots: [], skills: [] }); await first })
    expect(result.current).toBe(second)
    expect(get).toHaveBeenLastCalledWith('second')
    rerender({ ...project, id: 'third' })
    expect(result.current).toBeUndefined()
  })

  it('reloads project shortcuts after the global catalog changes', async () => {
    const get = vi.fn().mockResolvedValue({ projectId: 'project', roots: [], skills: [] })
    Object.defineProperty(window, 'gale', { configurable: true, value: { skills: { getShortcuts: get } } as unknown as GaleApi })
    const { result, rerender } = renderHook(({ catalog }) => useProjectSkills(project, catalog), {
      initialProps: { catalog: globalSkills }
    })
    await waitFor(() => expect(result.current).toBeDefined())
    const refreshed: SkillSnapshot = { projectId: 'project', roots: [], skills: [] }
    get.mockResolvedValue(refreshed)
    rerender({ catalog: { roots: [], skills: [] } })
    expect(result.current).toBeUndefined()
    await waitFor(() => expect(result.current).toBe(refreshed))
  })

  it('reloads changed directory references within the same project and ignores the previous scan', async () => {
    const initial: SkillSnapshot = { projectId: 'project', roots: [], skills: [] }
    const current: SkillSnapshot = { projectId: 'project', roots: [], skills: [] }
    let resolvePrevious!: (snapshot: SkillSnapshot) => void
    const previous = new Promise<SkillSnapshot>((resolve) => { resolvePrevious = resolve })
    const get = vi.fn().mockResolvedValueOnce(initial).mockReturnValueOnce(previous).mockResolvedValue(current)
    Object.defineProperty(window, 'gale', { configurable: true, value: { skills: { getShortcuts: get } } as unknown as GaleApi })
    const { result, rerender } = renderHook(input => useProjectSkills(input, globalSkills), {
      initialProps: { ...project, skillDirectories: [directoryReference('/first')] }
    })
    await waitFor(() => expect(result.current).toBe(initial))
    rerender({ ...project, skillDirectories: [directoryReference('/second')] })
    expect(result.current).toBeUndefined()
    rerender({ ...project, skillDirectories: [directoryReference('/third')] })
    await waitFor(() => expect(result.current).toBe(current))
    expect(get).toHaveBeenLastCalledWith('project')
    await act(async () => { resolvePrevious(initial); await previous })
    expect(result.current).toBe(current)
  })

  it('reloads saved capability changes in the same project', async () => {
    const initial: SkillSnapshot = { roots: [], skills: [] }
    const current: SkillSnapshot = { roots: [], skills: [] }
    const get = vi.fn().mockResolvedValueOnce(initial).mockResolvedValue(current)
    Object.defineProperty(window, 'gale', { configurable: true, value: { skills: { getShortcuts: get } } as unknown as GaleApi })
    const { result, rerender } = renderHook(input => useProjectSkills(input, globalSkills), {
      initialProps: project
    })
    await waitFor(() => expect(result.current).toBe(initial))
    rerender({ ...project, capabilities: { ...defaultCapabilities, pluginMode: 'off' } })
    expect(result.current).toBeUndefined()
    await waitFor(() => expect(result.current).toBe(current))
    expect(get).toHaveBeenLastCalledWith('project')
  })
})
