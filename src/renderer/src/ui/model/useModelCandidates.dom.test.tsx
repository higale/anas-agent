import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { t } from 'i18next'
import { notice } from '../notice'
import { emptyModelDraft } from './modelDraft'
import { useModelCandidates } from './useModelCandidates'

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('cached model candidates', () => {
  it('changes Agent Plan cache identity with credentials and only passes these credentials for the plan', async () => {
    const getCachedModels = vi.fn().mockResolvedValue(null).mockResolvedValueOnce({ models: ['cached'] })
    const fetchModels = vi.fn().mockRejectedValue(new Error('Error invoking remote method: Error: volcengine_config'))
    vi.stubGlobal('gale', { config: { getCachedModels, fetchModels } })
    const error = vi.spyOn(notice, 'error').mockReturnValue(1)
    const draft = { ...emptyModelDraft(), modelListUrl: 'https://example.com/catalog', apiKey: 'model-key' }
    const translate = ((key: string) => key) as typeof t
    const plan = 'https://ark.cn-beijing.volces.com/api/plan/v3'
    const { result, rerender } = renderHook(({ baseUrl, secret }) => useModelCandidates({
      ...draft, baseUrl, usage: { ...draft.usage, enabled: false, volcengineAccessKeyId: 'id', volcengineSecretAccessKey: secret }
    }, true, translate), { initialProps: { baseUrl: plan, secret: 'secret' } })
    await waitFor(() => expect(result.current.modelCandidates).toEqual(['cached']))
    const request = getCachedModels.mock.calls[0][0]
    expect(request.volcengineCredentials).toEqual({ volcengineAccessKeyId: 'id', volcengineSecretAccessKey: 'secret' })
    expect(request).not.toHaveProperty('apiKey')
    expect(request).not.toHaveProperty('modelListUrl')
    await act(async () => rerender({ baseUrl: plan, secret: '' }))
    expect(result.current.modelCandidates).toEqual([])
    await act(async () => result.current.refreshModelCandidates())
    expect(error).toHaveBeenLastCalledWith('settings.model_list_volcengine_config')
    for (const [code, key] of [
      ['volcengine_auth', 'settings.model_list_volcengine_auth'],
      ['volcengine_clock', 'settings.model_list_volcengine_clock'],
      ['private response', 'settings.failed_fetch_model_list']
    ]) {
      fetchModels.mockRejectedValueOnce(new Error(code))
      await act(async () => result.current.refreshModelCandidates())
      expect(error).toHaveBeenLastCalledWith(key)
    }
    await act(async () => rerender({ baseUrl: 'https://example.com/v1', secret: 'secret' }))
    const ordinary = getCachedModels.mock.calls.at(-1)![0]
    expect(ordinary).not.toHaveProperty('volcengineCredentials')
    expect(ordinary).toMatchObject({ apiKey: draft.apiKey, modelListUrl: draft.modelListUrl })
  })

  it('does not reuse old options on a cache miss or when reopening the same provider', async () => {
    const getCachedModels = vi.fn().mockResolvedValue(null).mockResolvedValueOnce({ models: ['old'] })
    vi.stubGlobal('gale', { config: { getCachedModels } })
    const draft = { ...emptyModelDraft(), baseUrl: 'https://example.com/v1' }
    const { result, rerender } = renderHook(({ enabled }) => useModelCandidates(draft, enabled, t),
      { initialProps: { enabled: true } })
    await waitFor(() => expect(result.current.modelCandidates).toEqual(['old']))
    rerender({ enabled: false })
    expect(result.current.modelCandidates).toEqual([])
    await act(async () => rerender({ enabled: true }))
    expect(getCachedModels).toHaveBeenCalledTimes(2)
    expect(result.current.modelCandidates).toEqual([])
  })

  it('clears and reloads candidates when model list URL changes', async () => {
    let resolveAnthropic: ((value: { models: string[] }) => void) | undefined
    const getCachedModels = vi.fn()
      .mockResolvedValueOnce({ models: ['bearer-model'] })
      .mockImplementationOnce(() => new Promise<{ models: string[] }>((resolve) => {
        resolveAnthropic = resolve
      }))
    vi.stubGlobal('gale', { config: { getCachedModels } })
    const initialDraft = {
      ...emptyModelDraft(),
      baseUrl: 'https://example.com/v1'
    }
    const { result, rerender } = renderHook(
      ({ modelListUrl }: { modelListUrl: string }) => useModelCandidates({ ...initialDraft, modelListUrl }, true, t),
      { initialProps: { modelListUrl: 'https://example.com/v1/models' } }
    )

    await waitFor(() => expect(result.current.modelCandidates).toEqual(['bearer-model']))
    rerender({ modelListUrl: 'https://api.anthropic.com/v1/models' })

    await waitFor(() => expect(result.current.modelCandidates).toEqual([]))
    expect(getCachedModels).toHaveBeenLastCalledWith(expect.objectContaining({
      modelListUrl: 'https://api.anthropic.com/v1/models'
    }))

    await act(async () => resolveAnthropic?.({ models: ['claude-model'] }))
    await waitFor(() => expect(result.current.modelCandidates).toEqual(['claude-model']))
  })

  it.each(['success', 'failure'])('ignores a late %s from a previously selected provider', async outcome => {
    const success = vi.spyOn(notice, 'success').mockReturnValue(1)
    const error = vi.spyOn(notice, 'error').mockReturnValue(1)
    let finishOld!: () => void, finishCurrent!: () => void
    const old = new Promise<{ models: string[] }>((resolve, reject) => {
      finishOld = () => outcome === 'success' ? resolve({ models: ['stale'] }) : reject(new Error('old'))
    })
    const current = new Promise<{ models: string[] }>(resolve => { finishCurrent = () => resolve({ models: ['fresh'] }) })
    vi.stubGlobal('gale', { config: { fetchModels: vi.fn().mockReturnValueOnce(old).mockReturnValueOnce(current),
      getCachedModels: async ({ providerId }: { providerId: string }) => ({ models: [providerId] }) } })
    const { result, rerender } = renderHook(({ providerId }) => useModelCandidates({
      ...emptyModelDraft(), baseUrl: 'https://example.com/v1', providerId
    }, true, t), { initialProps: { providerId: 'a' } })
    await waitFor(() => expect(result.current.modelCandidates).toEqual(['a']))
    act(() => { void result.current.refreshModelCandidates() })
    rerender({ providerId: 'b' })
    await waitFor(() => expect(result.current.modelCandidates).toEqual(['b']))
    act(() => { void result.current.refreshModelCandidates() })
    await act(async () => finishOld())
    expect(result.current.modelCandidates).toEqual(['b'])
    expect(result.current.modelListLoading).toBe(true)
    expect(success).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    await act(async () => finishCurrent())
    expect(result.current.modelCandidates).toEqual(['fresh'])
    expect(result.current.modelListLoading).toBe(false)
  })
})
