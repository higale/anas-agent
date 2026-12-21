import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentActivityDetail, AgentActivityDetailReference } from '@shared/agentTypes'
import { contentServices } from '../panels/contentServices'
import { NoFocusButton } from '../NoFocusButton'
import { DelayedLoading } from '../DelayedLoading'
import { agentActionError } from './agentErrorMessage'

type DetailProps<T> = {
  reference: AgentActivityDetailReference
  children(value: T): ReactNode
}

/** Owned exclusively by the mounted body. No payload is stored in panel state. */
export function ActivityDetail<K extends keyof AgentActivityDetail>(props: DetailProps<AgentActivityDetail[K]> & { field: K }): ReactNode
export function ActivityDetail(props: DetailProps<AgentActivityDetail> & { field?: undefined }): ReactNode
export function ActivityDetail({ reference, field, children }: DetailProps<unknown> & { field?: keyof AgentActivityDetail }) {
  const { t } = useTranslation()
  const [state, setState] = useState<{ value?: AgentActivityDetail; error?: unknown }>({})
  const [attempt, retry] = useState(0)
  const { threadId, runId, kind, id, subagentId } = reference
  useEffect(() => {
    let disposed = false, reading = false, dirty = false
    let awaitingToolResponse = kind === 'tool'
    let sharedImageCallIds: string[] | undefined
    let changedDuringRead: Set<string> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    setState({})
    const refresh = async () => {
      if (reading) { dirty = true; return }
      reading = true
      try {
        const result = await contentServices().agent.activities.detail({ threadId, runId, kind, id, subagentId, field })
        // Publishing an obsolete batch can close the selected image. A retry
        // may also introduce siblings that were unknown when the read began.
        if (field === 'modelInput' && (dirty || result.sharedImageCallIds?.some(callId => changedDuringRead?.has(callId)))) {
          dirty = true
          return
        }
        awaitingToolResponse = kind === 'tool' && (result.toolInputState === 'pending' || result.toolInputState === 'dispatched')
        sharedImageCallIds = result.sharedImageCallIds
        if (!disposed) setState({ value: result })
      } catch (error) {
        if (!disposed && !(field === 'modelInput' && dirty)) setState({ error })
      } finally {
        reading = false
        changedDuringRead = undefined
        if (!disposed && dirty) { dirty = false; schedule() }
      }
    }
    // Only committed, immutable model responses expose a round usage detail.
    if (field === 'usage') {
      void refresh()
      return () => { disposed = true }
    }
    const schedule = () => {
      if (reading && field === 'modelInput') { dirty = true; return }
      timer ??= setTimeout(() => { timer = undefined; void refresh() }, 80)
    }
    const stop = contentServices().agent.onEvent(event => {
      const owner = 'run' in event ? event.run.threadId : event.threadId
      const ownerRun = 'run' in event ? event.run.id : 'runId' in event ? event.runId : undefined
      if (owner !== threadId) return
      // Dispatch targets the original call. Only the receiving response
      // (possibly in a later run) can finalize the pending batch.
      if (awaitingToolResponse && (event.type === 'model_completed' && event.model.subagentId === subagentId
        || event.type === 'run_settled')) schedule()
      if (ownerRun !== runId) return
      if (event.type === 'tool_input_changed' && kind === 'tool' && event.subagentId === subagentId) {
        if (event.callId === id || sharedImageCallIds?.includes(event.callId)) {
          awaitingToolResponse = true
          schedule()
        } else if (reading && field === 'modelInput') {
          changedDuringRead ??= new Set()
          changedDuringRead.add(event.callId)
        }
      }
      if (kind === 'model' && ((event.type === 'model_delta' || event.type === 'model_tool_calls') && event.modelId === id && event.subagentId === subagentId
        || (event.type === 'model_started' || event.type === 'model_completed') && event.model.id === id && event.model.subagentId === subagentId)) schedule()
      else if (kind === 'tool' && (event.type === 'tool_started' || event.type === 'tool_completed' || event.type === 'tool_approval_requested')
        && event.call.id === id && event.subagentId === subagentId) {
        awaitingToolResponse = true
        schedule()
      } else if (kind === 'subagent' && event.type === 'subagent_updated' && event.subagent.id === id) schedule()
      else if (event.type.startsWith('run_') || event.type === 'context_compression_completed') schedule()
    }, refresh, error => { if (!disposed) setState({ error }) }, 'sinceSyncStart')
    return () => { disposed = true; clearTimeout(timer); stop() }
  }, [threadId, runId, kind, id, subagentId, field, attempt])
  // Keep the read-only preview free of spinners and controls. Further deltas
  // refresh it, and opening the full detail exposes its normal retry action.
  if (field === 'reasoningPreview' && !state.value) return null
  if (field === 'usage' && !state.value && !state.error) return null
  if (state.error) return <div role="alert">{agentActionError(t('agent.load_activity_detail_failed'), state.error)} <NoFocusButton onClick={() => retry(value => value + 1)}>{t('common.retry')}</NoFocusButton></div>
  if (!state.value) return <DelayedLoading key={JSON.stringify([threadId, runId, kind, id, subagentId, field, attempt])} />
  return field === undefined ? children(state.value) : children(state.value[field])
}
