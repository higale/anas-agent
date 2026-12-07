import { assistantNewAvatarKey, clearNewAvatarRequest, getAppConfigSnapshot } from './config/appConfig'
import { clearAvatarImage, setAvatarImageFromSource, setAvatarSelection } from './attachments'
import type { AvatarRequest } from '@shared/iconChoice'

let tail: Promise<void> = Promise.resolve()
let last: { fingerprint: string; result?: PendingAvatarUpdateResult; error?: unknown; failed: boolean } | undefined
export interface PendingAvatarUpdateResult { applied: boolean; key: typeof assistantNewAvatarKey }

export function consumePendingAvatarUpdate(expected?: AvatarRequest): Promise<PendingAvatarUpdateResult> {
  const action = async (): Promise<PendingAvatarUpdateResult> => {
    const request = (await getAppConfigSnapshot()).settings.profile.assistant.newAvatar
    const fingerprint = JSON.stringify(request)
    if (!request) {
      if (expected && last?.fingerprint === JSON.stringify(expected)) {
        if (last.failed) throw last.error
        return last.result!
      }
      return { applied: false, key: assistantNewAvatarKey }
    }
    if (expected && fingerprint !== JSON.stringify(expected)) throw new Error('Avatar update was superseded by a newer request.')
    let failure: unknown, failed = false
    try {
      if (request.type === 'default') await clearAvatarImage()
      else if (request.type === 'image') await setAvatarImageFromSource(request.path)
      else await setAvatarSelection(request)
    } catch (error) { failure = error; failed = true }
    try { await clearNewAvatarRequest(request) } catch (error) {
      throw failed ? new AggregateError([failure,error], 'Avatar update failed and its request could not be cleared.') : error
    }
    if (failed) { last = { fingerprint, failed, error: failure }; throw failure }
    const result: PendingAvatarUpdateResult = { applied: true, key: assistantNewAvatarKey }
    last = { fingerprint, failed: false, result }
    return result
  }
  const result = tail.then(action, action)
  tail = result.then(() => undefined, () => undefined)
  return result
}
