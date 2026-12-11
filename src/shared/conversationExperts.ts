import type { ExpertLoadMode } from './expert'
import type { IconChoice } from './iconAppearance'

export interface LoadedExpertInfo {
  key: string
  id: string
  name: string
  iconChoice?: IconChoice
  mode: ExpertLoadMode | 'off'
  errors: string[]
}
export interface ConversationExpertsApi {
  list(input: { threadId: string }): Promise<{ busy: boolean; experts: LoadedExpertInfo[] }>
  clear(input: { threadId: string; key?: string }): Promise<void>
}
