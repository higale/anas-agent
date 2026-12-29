import type { AgentModelRetryState } from '@shared/agentTypes'
import {
  Activity,
  AudioLines,
  Bot,
  Braces,
  Check,
  ChevronRight,
  ChevronUp,
  CircleCheck,
  Clock,
  Copy,
  FileText,
  Globe,
  Image as ImageIcon,
  Info,
  LoaderCircle,
  Pencil,
  RotateCcw,
  ShieldAlert,
  Terminal,
  Trash2
} from 'lucide-react'
import { McpStartupLabel } from '../mcp/McpStartupLabel'
import { ToolsIcon } from '../ToolsIcon'
import { ResourceActivityIcon } from './ResourceActivityIcon'
import { ReasoningIcon } from '../ReasoningIcon'
import { ReasoningPreviewText } from './ReasoningPreviewText'
import { tokenCount, tokenUsageDetails } from '../tokenUsage'
import { memo, type ReactNode, type RefObject, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { NoFocusButton } from '../NoFocusButton'
import type {
  AgentContentBlock,
  AgentContextSummary,
  AgentMessage,
  AgentRunActivity,
  AgentServerTokenUsage,
  AgentSkillInvocation,
  ReasoningPreviewLine
} from '@shared/agentTypes'
import { isSearchTool } from '@shared/searchTools'
import { isCommandShellToolName } from '@shared/commandShell'
import { skillShortcutCommand } from '@shared/skillShortcuts'
import {
  delegationToolForSubagent,
  hasVisibleModelText,
  isModelStreamActive,
  subagentDescription,
  toolCallSummary,
  visibleToolsForAgent
} from '@shared/agentActivity'
import { reasoningPreview } from '@shared/activityDisplay'
import {
  projectRunActivityItems,
  projectTurnTimeline,
  type TurnTimelineActivityItem,
  type TurnTimelineActivityRange,
  type TurnTimelineCleanupItem
} from '@shared/agentTimeline'
import type { SelectedAttachment } from '@shared/types'
import { AttachmentGrid } from '../chat/AttachmentGrid'
import { ScrollBoundaryControls, useScrollBoundaryNavigation } from '../chat/ScrollBoundaryNavigation'
import { FollowOutputContext } from '../chat/followOutput'
import { MarkdownText, MarkdownWorkspaceProjectContext } from '../chat/MarkdownText'
import { contentServices, panelApi } from '../panels/contentServices'
import { panelError } from '../panels/panelError'
import { ImageLightbox } from '../chat/ImageLightbox'
import { toolResultImages } from './toolResultImages'
import { CodeReviewResult } from './CodeReviewResult'
import {
  AgentSubagentActivityTrigger,
  AgentSubagentStatusIcon,
  subagentStatusLabel
} from './AgentSubagentActivityDock'
import type { AgentRunView } from './useAgentWorkspace'
import type { AgentSpeechState } from '../speech/useAgentSpeech'
import { notice } from '../notice'
import { agentActionError, localizeAgentError } from './agentErrorMessage'
import { usePanelDisclosure, usePanelRef, usePanelScroll } from './PanelViewState'
import { ActivityDetail } from './ActivityDetail'
import { VirtualTimeline, type TimelineRow } from '../chat/VirtualTimeline'
import { DelayedLoading } from '../DelayedLoading'
import { useActivityDirectories } from './useActivityDirectories'
import { ActivityDirectoryStore, directoryScopeKey, type DirectoryScope } from './activityDirectoryStore'
import { activityAtomsFromItems, ActivityGroupBuilder, compareActivityPositions, type ActivityGroup, type ActivityViewItem } from '@shared/activityView'
import { CodeFileEditor, largeTextThreshold } from '../CodeFileEditor'
import type { AgentActivityDetailReference, AgentActivityDetail } from '@shared/agentTypes'
import { ActivityPreferences } from './ActivityPreferences'
import { scopeIsRunning, useActivityDisclosures, type ActivityDisclosures, type MemberDisclosure } from './useActivityDisclosures'
import { RoundChangesButton, useRoundChangeAvailability } from './RoundChangesButton'
import type { RoundChangeAvailabilityStore } from './roundChangeAvailabilityStore'

interface AgentMessageListProps {
  onOpenChanges?(runId: string): void
  title: string
  navigationKey?: string
  messages: AgentMessage[]
  activities: AgentRunActivity[]
  run?: AgentRunView
  panelRef: RefObject<HTMLElement | null>
  followOutputRef: RefObject<boolean>
  error?: string
  modelRetries?: AgentModelRetryState[]
  onRetryModel?(retry: AgentModelRetryState, withholdToolResults: boolean): Promise<void>
  speech: AgentSpeechState
  earlierMessageCount?: number
  onOpenSubagent?(runId: string, subagentId: string): void
  onDeleteRound?(userMessageId: string): void
  onEditUserMessage?(message: AgentMessage): void
  onRegenerate?(userMessageId: string, action: 'regenerate' | 'resend'): void
  onLoadEarlier?(request: { threadId: string; signal: AbortSignal }): void | Promise<void>
  onLoadEarlierError?(threadId: string, error: string): void
  onSpeak(messageId: string, text: string): void | Promise<void>
}

function textContent(content: AgentContentBlock[]): string {
  return content
    .filter((block): block is Extract<AgentContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('')
}

function formatMessageTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value

  const now = new Date()
  const pad = (part: number): string => String(part).padStart(2, '0')
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()
  if (sameDay) return clock

  const day = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return date.getFullYear() === now.getFullYear()
    ? `${day} ${clock}`
    : `${date.getFullYear()}-${day} ${clock}`
}

export function formatCompactTokens(value: number): string {
  if (value < 1_000) return String(value)
  if (value < 1_000_000) {
    const scaled = value / 1_000
    return `${scaled < 10 ? scaled.toFixed(1).replace(/\.0$/, '') : Math.round(scaled)}k`
  }
  const scaled = value / 1_000_000
  return `${scaled < 10 ? scaled.toFixed(1).replace(/\.0$/, '') : Math.round(scaled)}m`
}

export function messageRetryAction(role: 'assistant' | 'user'): 'regenerate' | 'resend' {
  return role === 'user' ? 'resend' : 'regenerate'
}

function imageAttachments(content: AgentContentBlock[]): SelectedAttachment[] {
  return content.flatMap((block, index) => {
    if (block.type !== 'image') return []
    const mimeType = block.mimeType ?? 'image/png'
    const path = block.path ?? ''
    const name = path.split(/[\\/]/).pop() || `image-${index + 1}`
    return [{
      path,
      name,
      size: block.data ? Math.floor(block.data.length * 0.75) : 0,
      kind: 'image' as const,
      mimeType,
      contextPolicy: 'one_turn' as const,
      dataUri: block.data ? `data:${mimeType};base64,${block.data}` : undefined,
      url: block.url
    }]
  })
}

function ContentBlocks({ message }: { message: AgentMessage }) {
  const { t } = useTranslation()
  const text = textContent(message.content)
  const archivedAttachments: SelectedAttachment[] = (message.attachments ?? []).map(
    (attachment) => ({
      path: attachment.path,
      name: attachment.name,
      sourcePath: attachment.sourcePath,
      size: attachment.size,
      kind: attachment.kind,
      mimeType: attachment.mimeType,
      contextPolicy: attachment.contextPolicy,
      truncated: attachment.textTruncated,
      skippedReason: attachment.available
        ? undefined
        : t('chat.attachment_file_unavailable')
    })
  )
  const attachments = archivedAttachments.length > 0
    ? archivedAttachments
    : imageAttachments(message.content)
  const media = message.content.filter(
    (block) => block.type !== 'text' && block.type !== 'reasoning' && block.type !== 'image'
  )

  return (
    <>
      {message.codeReview ? <CodeReviewResult review={message.codeReview} /> : text && (message.role === 'assistant'
        ? <MarkdownText text={text} />
        : <p data-native-context-menu="text">{text}</p>)}
      <AttachmentGrid attachments={attachments} mode="message" />
      {media.map((block, index) => {
        if (block.type === 'file') {
          return (
            <div className="agent-file" key={index}>
              <FileText size={15} />
              <span>{block.name || t('agent.file')}</span>
            </div>
          )
        }
        return (
          <details className="agent-json" key={index}>
            <summary tabIndex={-1} onMouseDown={(event) => event.preventDefault()}>{t('agent.data')}</summary>
            <div className="native-context-menu-text" data-native-context-menu="text">
              <pre>{JSON.stringify(block.value, null, 2)}</pre>
            </div>
          </details>
        )
      })}
    </>
  )
}

function MessageItem({
  message,
  roundUserMessageId,
  actionsDisabled,
  speech,
  onDeleteRound,
  onEditUserMessage,
  onRegenerate,
  onSpeak,
  onOpenChanges,
  changeAvailability
}: {
  onOpenChanges?(runId: string): void
  changeAvailability?: RoundChangeAvailabilityStore
  message: AgentMessage
  roundUserMessageId?: string
  actionsDisabled: boolean
  speech: AgentSpeechState
  onDeleteRound?(userMessageId: string): void
  onEditUserMessage?(message: AgentMessage): void
  onRegenerate?(userMessageId: string, action: 'regenerate' | 'resend'): void
  onSpeak(messageId: string, text: string): void | Promise<void>
}) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)
  const copyResetRef = useRef<number | undefined>(undefined)
  useEffect(() => () => {
    if (copyResetRef.current !== undefined) window.clearTimeout(copyResetRef.current)
  }, [])
  const copyMessage = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(textContent(message.content))
      setCopied(true)
      notice.success(t('chat.message_copied'))
      if (copyResetRef.current !== undefined) window.clearTimeout(copyResetRef.current)
      copyResetRef.current = window.setTimeout(() => setCopied(false), 1400)
    } catch {
      notice.error(t('chat.failed_copy_message'))
    }
  }
  if (message.role === 'system') return null
  if (message.role === 'tool') return null
  const retryAction = messageRetryAction(message.role)
  const text = textContent(message.content)
  const canEdit = message.role === 'user' && Boolean(text && onEditUserMessage)
  const canRegenerate = Boolean(roundUserMessageId && onRegenerate)
  const canSpeak = message.role === 'assistant' && Boolean(text)
  const canCopy = Boolean(text)
  const canDelete = Boolean(roundUserMessageId && onDeleteRound)
  const canShowChanges = Boolean(message.runId && onOpenChanges)
  const hasActions = canEdit || canRegenerate || canSpeak || canCopy || canDelete || canShowChanges
  const regenerateLabel = message.role === 'user'
    ? t('common.resend')
    : t('common.regenerate')
  const speechActive = speech.messageId === message.id
    && (speech.status === 'generating' || speech.status === 'playing')
  const speechError = speech.messageId === message.id && speech.status === 'error'
  const speechLabel = speechActive
    ? t('agent.stop_speech')
    : speechError
      ? speech.error ?? t('speech.generation_failed')
      : t('agent.read_aloud')
  return (
    <div className={`message-sequence ${message.role}`} data-message-id={message.id}>
      <article className={`message-row ${message.role}`}>
        <div className="bubble ui-surface">
          <ContentBlocks message={message} />
          {(hasActions || message.createdAt) && (
            <div className="message-meta">
              {hasActions && (
                <div className="message-actions">
                  {canShowChanges && <RoundChangesButton runId={message.runId!} store={changeAvailability} onOpen={onOpenChanges!} />}
                  {canEdit && onEditUserMessage && (
                    <NoFocusButton
                      className="ui-tool-button ui-tool-button-muted"
                      type="button"
                      disabled={actionsDisabled}
                      aria-label={t('common.edit')}
                      data-tooltip={t('common.edit')}
                      onClick={() => onEditUserMessage(message)}
                    >
                      <Pencil size={15} />
                    </NoFocusButton>
                  )}
                  {canCopy && (
                    <NoFocusButton
                      className="ui-tool-button ui-tool-button-muted"
                      type="button"
                      aria-label={t('common.copy')}
                      data-tooltip={copied ? t('chat.message_copied') : t('common.copy')}
                      onClick={() => void copyMessage()}
                    >
                      {copied ? <Check size={16} /> : <Copy size={16} />}
                    </NoFocusButton>
                  )}
                  {message.role === 'assistant' && (
                    <NoFocusButton
                      className={[
                        'ui-tool-button ui-tool-button-muted',
                        speechActive ? 'active' : '',
                        speechError ? 'error' : ''
                      ].filter(Boolean).join(' ')}
                      type="button"
                      aria-label={speechLabel}
                      data-tooltip={speechLabel}
                      data-speech-status={speech.messageId === message.id ? speech.status : 'idle'}
                      onClick={() => void onSpeak(message.id, text)}
                    >
                      <AudioLines size={16} />
                    </NoFocusButton>
                  )}
                  {canRegenerate && roundUserMessageId && onRegenerate && (
                    <NoFocusButton
                      className="ui-tool-button ui-tool-button-muted"
                      type="button"
                      disabled={actionsDisabled}
                      aria-label={regenerateLabel}
                      data-tooltip={regenerateLabel}
                      onClick={() => onRegenerate(
                        roundUserMessageId,
                        retryAction
                      )}
                    >
                      <RotateCcw size={16} />
                    </NoFocusButton>
                  )}
                  {canDelete && roundUserMessageId && onDeleteRound && (
                    <NoFocusButton
                      className="ui-tool-button ui-tool-button-muted"
                      type="button"
                      disabled={actionsDisabled}
                      aria-label={t('common.delete')}
                      data-tooltip={t('common.delete')}
                      onClick={() => onDeleteRound(roundUserMessageId)}
                    >
                      <Trash2 size={16} />
                    </NoFocusButton>
                  )}
                </div>
              )}
              {message.createdAt && (
                <time dateTime={message.createdAt}>{formatMessageTime(message.createdAt)}</time>
              )}
            </div>
          )}
        </div>
      </article>
    </div>
  )
}

function ContextSummaryItem({
  summary,
  number
}: {
  summary: AgentContextSummary
  number: number
}) {
  const disclosure = usePanelDisclosure(`summary:${summary.id}`, summary.status === 'running')
  const tokenLabel = summary.inputTokensBefore !== undefined && summary.inputTokensAfter !== undefined
    ? `≈ ${formatCompactTokens(summary.inputTokensBefore)} → ${formatCompactTokens(summary.inputTokensAfter)} tokens`
    : undefined
  return (
    <div className="agent-context-summary-row">
      <details className={`agent-context-summary${summary.status === 'running' ? ' agent-activity-running' : ''}`} {...disclosure}>
        <summary tabIndex={-1} onMouseDown={(event) => event.preventDefault()}>
          {summary.status === 'running'
            ? <Clock size={13} />
            : <Check size={13} />}
          <span>
            {summary.status === 'running'
              ? 'Compressing context'
              : `Context compressed #${number}`}
          </span>
          {tokenLabel && <small>· {tokenLabel}</small>}
          <time dateTime={summary.createdAt}>· {formatMessageTime(summary.createdAt)}</time>
        </summary>
        {disclosure.open && (summary.detail
          ? <ActivityDetail reference={summary.detail} field="text">{value => <MarkdownText text={String(value ?? '')} compact />}</ActivityDetail>
          : summary.summaryText && <MarkdownText text={summary.summaryText} compact />)}
      </details>
    </div>
  )
}

function reasoningTitleSummary(reasoning: string, summary: string | undefined): string | undefined {
  const compactSummary = summary?.replace(/\s+/g, ' ').trim()
  if (!compactSummary) return undefined
  const compactReasoning = reasoning.replace(/\s+/g, ' ').trim()
  return compactSummary === compactReasoning ? '...' : compactSummary
}

function formatTraceValue(value: unknown): string {
  if (value === undefined) return ''
  if (typeof value === 'string') {
    const source = value.trim()
    if (source[0] !== '{' && source[0] !== '[') return value
    try {
      JSON.parse(source)
      // Validate JSON, then change only structural whitespace. Reserializing
      // parsed values would alter large numbers, duplicate keys and escapes.
      const compact = source.replace(/("(?:[^"\\]+|\\.)*")|\s+/g, '$1')
      let depth = 0
      const newline = () => '\n' + '  '.repeat(Math.min(depth, 32))
      return compact.replace(/("(?:[^"\\]+|\\.)*")|[{}[\],:]/g, (token: string, quoted: string | undefined, offset: number) => {
        if (quoted) return token
        if (token === '{' || token === '[') {
          depth++
          return token + (compact[offset + 1] === '}' || compact[offset + 1] === ']' ? '' : newline())
        }
        if (token === '}' || token === ']') {
          depth--
          return (compact[offset - 1] === '{' || compact[offset - 1] === '[' ? '' : newline()) + token
        }
        return token === ',' ? ',' + newline() : ': '
      })
    } catch { return value }
  }
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

interface ActivityDisclosureProps {
  icon: ReactNode
  label: ReactNode
  text?: string
  className?: string
  bodyClassName?: string
  statusIndicator?: ReactNode
  summaryActions?(open: boolean): ReactNode
  collapsedPreview?: ReactNode
  children?: ReactNode | (() => ReactNode)
  disabled?: boolean
  renderWhenEmpty?: boolean
  detail?: AgentActivityDetailReference
  field?: keyof AgentActivityDetail
}

function ActivityDisclosure(props: ActivityDisclosureProps & ({ stateKey: string } | { disclosure: MemberDisclosure })) {
  return 'stateKey' in props ? <PanelDisclosure {...props} /> : <DisclosureView {...props} />
}

function PanelDisclosure({ stateKey, ...props }: ActivityDisclosureProps & { stateKey: string }) {
  const disclosure = usePanelDisclosure(stateKey, false)
  return <DisclosureView {...props} disclosure={disclosure} />
}

function DisclosureView({
  disclosure, icon, label, text = '', className = '', bodyClassName = '', statusIndicator,
  summaryActions, collapsedPreview, children, disabled = false, renderWhenEmpty = false, detail, field = 'text'
}: ActivityDisclosureProps & {
  disclosure: ReturnType<typeof usePanelDisclosure> | MemberDisclosure
}) {
  if (!renderWhenEmpty && !detail && !text.trim() && !children) return null
  const body = !disabled && disclosure.open ? (
    <>
      {detail ? <ActivityDetail reference={detail} field={field}>{value => <ActivityTraceBody value={value} />}</ActivityDetail> : <>
      {text.trim() && (
        <div className="native-context-menu-text" data-native-context-menu="text">
          <pre>{text}</pre>
        </div>
      )}
      {typeof children === 'function' ? children() : children}
      </>}
    </>
  ) : null
  const details = (
    <details
      className={`agent-activity-disclosure ${className}`.trim()}
      onToggle={'onToggle' in disclosure ? disclosure.onToggle : undefined}
      open={disabled ? false : disclosure.open}
    >
      <summary
        tabIndex={-1}
        aria-disabled={disabled || undefined}
        onMouseDown={(event) => event.preventDefault()}
        onClick={event => {
          if (disabled || 'onExpanded' in disclosure) event.preventDefault()
          if (!disabled && 'onExpanded' in disclosure) disclosure.onExpanded(!disclosure.open)
        }}
        onKeyDown={(event) => {
          if (disabled && (event.key === 'Enter' || event.key === ' ')) event.preventDefault()
        }}
      >
        <span className="agent-activity-summary-content">
          <span className="agent-activity-summary-icon">{icon}</span>
          <span className="agent-activity-summary-label">{label}</span>
          {statusIndicator && (
            <span className="agent-activity-summary-status">{statusIndicator}</span>
          )}
        </span>
        {!disabled && <ChevronRight className="agent-activity-disclosure-chevron" size={13} />}
        {summaryActions?.(disclosure.open)}
      </summary>
      {body && (bodyClassName ? <div className={bodyClassName}>{body}</div> : body)}
    </details>
  )
  return <>{details}{!disclosure.open && collapsedPreview}</>
}

function BackgroundCleanupDisclosure({ entry }: { entry: TurnTimelineCleanupItem }) {
  const { t } = useTranslation()
  const { cleanup } = entry
  const label = cleanup.status === 'completed' ? 'agent.background_cleanup_completed'
    : cleanup.status === 'unconfirmed' ? 'agent.background_cleanup_unconfirmed' : 'agent.background_cleanup'
  return (
    <ActivityDisclosure
      stateKey={entry.key}
      className={cleanup.status === 'running' ? 'agent-activity-running' : undefined}
      icon={<Info size={13} />}
      label={<span role={cleanup.status === 'running' ? 'status' : undefined}
        aria-label={cleanup.status === 'running' ? t('agent.background_cleanup_started') : undefined}>{t(label)}</span>}
    >
      {() => <ActivityTraceBody value={localizeAgentError(cleanup.report, t)} />}
    </ActivityDisclosure>
  )
}

function toolActivityIcon(name: string, expertKey?: string) {
  if (isSearchTool(name)) return <Globe size={13} />
  if (isCommandShellToolName(name)) return <Terminal size={13} />
  switch (name.toLowerCase()) {
    case 'load_expert': return <ResourceActivityIcon kind="experts" resourceKey={expertKey} size={13} />
    case 'sleep': return <Clock size={13} />
    case 'http_request': return <Globe size={13} />
    default: return <ToolsIcon size={13} />
  }
}

function ToolTraceText({ text, scrollKey }: { text: string; scrollKey: string }) {
  const ref = useRef<HTMLPreElement>(null)
  const onScroll = usePanelScroll(ref, true, true, scrollKey)
  return <pre ref={ref} data-scroll-follow-inner onScroll={onScroll}>{text}</pre>
}

function ToolTraceEditor({ text, scrollKey }: { text: string; scrollKey: string }) {
  const { t } = useTranslation()
  const scrollTopRef = usePanelRef(`editor:${scrollKey}`, 0)
  return <CodeFileEditor path={t('agent.activity_content')} content={text} scrollTopRef={scrollTopRef} />
}

const ActivityTraceBody = memo(function ActivityTraceBody({ value, copyable = false, plainText = false, scrollKey }: {
  value: unknown; copyable?: boolean; plainText?: boolean; scrollKey?: string
}) {
  const { t } = useTranslation()
  const text = useMemo(() => plainText ? String(value ?? '') : formatTraceValue(value), [value, plainText])
  const large = text.length >= largeTextThreshold
  const ToolContent = large ? ToolTraceEditor : ToolTraceText
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      notice.success(t('chat.message_copied'))
    } catch { notice.error(t('chat.failed_copy_message')) }
  }
  return <div className={copyable ? 'agent-activity-trace-body' : 'native-context-menu-text'} data-native-context-menu="text">
    {scrollKey ? <ToolContent key={scrollKey} scrollKey={scrollKey} text={text} />
      : large ? <CodeFileEditor path={t('agent.activity_content')} content={text} /> : <pre>{text}</pre>}
    {copyable && <NoFocusButton type="button" className="agent-activity-trace-copy ui-icon-button ui-icon-button-xs"
      aria-label={t('common.copy')} data-tooltip={t('common.copy')} disabled={value === undefined}
      onClick={event => { event.stopPropagation(); void copy() }}>
      <Copy size={13} />
    </NoFocusButton>}
  </div>
})

function ToolImages({ output }: { output: unknown }) {
  const { t } = useTranslation()
  const images = useMemo(() => toolResultImages(output), [output])
  const [selected, setSelected] = useState<{ index: number; src: string }>()
  // A retry can omit or restore earlier images in the shared Chat batch.
  const imageIndex = !selected ? -1
    : images[selected.index] === selected.src ? selected.index : images.indexOf(selected.src)
  useEffect(() => {
    if (selected && imageIndex < 0) setSelected(undefined)
  }, [selected, imageIndex])
  const selectImage = (index: number) => {
    if (index !== imageIndex && images[index]) setSelected({ index, src: images[index] })
  }
  const imageLabel = (index: number) => t('agent.view_tool_image', { index: index + 1 })
  if (!images.length) return null
  return <>
    {images.map((_, index) => <button key={index} type="button" className="ui-icon-button ui-icon-button-xs"
      aria-label={imageLabel(index)} data-tooltip={imageLabel(index)}
      onClick={event => { event.preventDefault(); event.stopPropagation(); selectImage(index) }}>
      <ImageIcon size={13} />
    </button>)}
    {imageIndex >= 0 && <ImageLightbox open index={imageIndex}
      slides={images.map((src, index) => ({ src, alt: imageLabel(index) }))}
      onView={selectImage} onClose={() => setSelected(undefined)} />}
  </>
}

function ModelInputButton({ reference, detail }: { reference: AgentActivityDetailReference; detail: AgentActivityDetail }) {
  const { t } = useTranslation()
  const projectId = useContext(MarkdownWorkspaceProjectContext)
  const loadFailed = t('agent.load_activity_detail_failed')
  const { threadId, runId, subagentId, id } = reference
  // Retries can replace an in-flight request. A committed receipt is fixed.
  const dispatch = detail.toolInputState === 'dispatched' ? detail : undefined
  const known = detail.hasModelInput
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    let disposed = false
    setAvailable(false)
    if (known !== undefined) return
    void contentServices().agent.activities.detail({ kind: 'tool', threadId, runId, subagentId, id, field: 'hasModelInput' })
      .then(result => { if (!disposed) setAvailable(Boolean(result.hasModelInput)) })
      .catch(error => { if (!disposed) notice.error(agentActionError(loadFailed, error)) })
    return () => { disposed = true }
  }, [threadId, runId, subagentId, id, dispatch, known, loadFailed])
  if (!(known ?? available) || !projectId) return null
  return <NoFocusButton type="button" className="ui-icon-button ui-icon-button-xs"
    aria-label="model input" data-tooltip="model input" onClick={event => {
      event.preventDefault()
      event.stopPropagation()
      void panelApi().open({ kind: 'modelInput', projectId, threadId, runId, subagentId, callId: id })
        .catch(error => notice.error(panelError(error, t)))
    }}><Bot size={13} /></NoFocusButton>
}

function toolScrollKey(tool: AgentRunActivity['tools'][number], field: 'arguments' | 'result') {
  return `tool-scroll:${JSON.stringify([tool.detail?.runId, tool.subagentId, tool.call.id, field])}`
}

function ToolResultDisclosure({ tool, detail }: { tool: AgentRunActivity['tools'][number]; detail: AgentActivityDetail }) {
  const { t } = useTranslation()
  const state = detail.toolInputState
  return <ActivityDisclosure stateKey={`result:${tool.call.id}`} className="agent-activity-result"
    icon={<CircleCheck size={13} />}
    label={<>result{state && <small> · {t(`agent.tool_input_${state}`)}</small>}</>}
    summaryActions={open => <span className="ui-toolbar">
      {open && tool.detail && (!state || state === 'dispatched') && <ModelInputButton reference={tool.detail} detail={detail} />}
      <ToolImages output={detail.output} />
    </span>}>
    {() => <ActivityTraceBody value={detail.output} copyable scrollKey={toolScrollKey(tool, 'result')} />}
  </ActivityDisclosure>
}

export function ModelInputPanel({ reference }: { reference: AgentActivityDetailReference }) {
  const { t } = useTranslation()
  return <ActivityDetail reference={reference} field="modelInput">{value => value === undefined
    ? <p className="ui-detail-panel-empty">{t('agent.panel_unavailable')}</p>
    : <section className="ui-document-reader agent-model-input-panel" aria-label="model input">
        <div className="ui-document-toolbar ui-toolbar"><ToolImages output={value} /></div>
        <div className="ui-document-panel"><ActivityTraceBody value={value} copyable /></div>
      </section>}
  </ActivityDetail>
}

function waitDeadline(tool: AgentRunActivity['tools'][number]): number | undefined {
  if (!['sleep', 'wait_call'].includes(tool.call.name) || !tool.startedAt || tool.completedAt || tool.approval?.status === 'pending_approval') return undefined
  const args = tool.call.args
  if (!args || typeof args !== 'object' || Array.isArray(args)) return undefined
  const waitingForCall = tool.call.name === 'wait_call'
  const seconds = waitingForCall ? ('timeout' in args && args.timeout !== undefined ? args.timeout : 30)
    : 'seconds' in args ? args.seconds : undefined
  const startedAt = Date.parse(tool.startedAt)
  if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < (waitingForCall ? 10 : 1) || seconds > 300 || !Number.isFinite(startedAt)) return undefined
  return startedAt + seconds * 1000
}

function WaitCountdown({ deadline }: { deadline: number }) {
  const { t } = useTranslation()
  const [remaining, setRemaining] = useState(() => Math.max(0, Math.ceil((deadline - Date.now()) / 1000)))
  useEffect(() => {
    const update = () => {
      const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
      setRemaining(seconds)
      if (seconds === 0) window.clearInterval(timer)
    }
    const timer = window.setInterval(update, 1000)
    update()
    return () => window.clearInterval(timer)
  }, [deadline])
  return <small className="agent-wait-countdown" role="timer" aria-live="off">
    {remaining > 0 ? t('agent.sleep_remaining', { seconds: remaining }) : t('agent.sleep_finishing')}
  </small>
}

interface ToolDisclosureInput {
  disclosure?: MemberDisclosure
  tool: AgentRunActivity['tools'][number]
  progress?: import('@shared/agentTypes').AgentToolCallProgress
  active: boolean
}

function ToolActivityLabel({ tool, progress, active }: Pick<ToolDisclosureInput, 'tool' | 'progress' | 'active'>) {
  const { t } = useTranslation()
  const args = tool.call.args
  const freeform = tool.freeform ?? (tool.call.name === 'apply_patch' && args !== null && typeof args === 'object'
    && !Array.isArray(args) && Object.keys(args).length === 1 && 'input' in args && typeof args.input === 'string'
  )
  const summary = toolCallSummary(tool.call)
  return <>
    {tool.call.name ? <code>{tool.call.name}</code> : <span>{t('agent.tool_call')}</span>}
    {freeform && <span className="ui-badge ui-badge-inline" data-tooltip={t('agent.tool_call_freeform_hint')}>{t('agent.tool_call_freeform')}</span>}
    {summary && <span className="agent-activity-argument">{summary}</span>}
    {active && !progress && tool.approval?.status !== 'pending_approval' && tool.call.name.startsWith('mcp__') && <McpStartupLabel toolName={tool.call.name} />}
    {progress && <small>· {t(progress.complete ? 'agent.tool_arguments_ready' : 'agent.tool_arguments_generating', { count: progress.characterCount })}</small>}
  </>
}

function ToolActivityDisclosure({ tool, progress, active, disclosure }: ToolDisclosureInput) {
  const waitingForApproval = tool.approval?.status === 'pending_approval'
  const executing = active && tool.status === 'running' && !tool.completedAt && !progress && !waitingForApproval
  const shimmer = active && tool.status === 'running' && !tool.completedAt && !waitingForApproval && tool.call.name !== 'request_user_input'
  const deadline = executing ? waitDeadline(tool) : undefined
  const duration = activityDuration(tool.startedAt, tool.completedAt)
  return (
    <ActivityDisclosure
      {...(disclosure ? { disclosure } : { stateKey: `tool:${tool.call.id}` })}
      className={`agent-activity-tool${shimmer ? ' agent-activity-running' : ''}`}
      bodyClassName="agent-activity-tool-body"
      disabled={Boolean(progress)}
      icon={toolActivityIcon(tool.call.name, tool.expertKey)}
      statusIndicator={waitingForApproval
        ? <ShieldAlert size={13} />
        : deadline !== undefined ? <WaitCountdown key={`${tool.call.id}:${deadline}`} deadline={deadline} />
        : duration && <small>· {duration}</small>}
      label={<ToolActivityLabel tool={tool} progress={progress} active={executing} />}
      renderWhenEmpty
    >
      {() => tool.detail
        ? <ActivityDetail reference={tool.detail}>{detail => <ToolActivityBody tool={tool} detail={detail} />}</ActivityDetail>
        : <ToolActivityBody tool={tool} detail={{ args: tool.call.args, output: tool.output }} />}
    </ActivityDisclosure>
  )
}

function ToolActivityBody({ tool, detail }: { tool: AgentRunActivity['tools'][number]; detail: AgentActivityDetail }) {
  return <>
    {detail.args !== undefined && (
      <ActivityDisclosure
        stateKey={`arguments:${tool.call.id}`}
        className="agent-activity-arguments"
        icon={<Braces size={13} />}
        label="arguments"
      >
        {() => <ActivityTraceBody value={detail.args} copyable scrollKey={toolScrollKey(tool, 'arguments')} />}
      </ActivityDisclosure>
    )}
    {tool.status === 'completed' && <ToolResultDisclosure tool={tool} detail={detail} />}
  </>
}

type ModelItem = Extract<TurnTimelineActivityItem, { type: 'model' }>

function toolIsActive(run: AgentRunActivity, tool: AgentRunActivity['tools'][number]) {
  return (run.status === 'running' || run.status === 'interrupted') && (!tool.subagentId || run.subagents.some(child =>
    child.id === tool.subagentId && (child.status === 'running' || child.status === 'interrupted')))
}

function ReasoningActivityLabel({ model }: { model: ModelItem['model'] }) {
  const summary = reasoningTitleSummary(model.reasoning, model.reasoningSummary)
  return <><span>reasoning</span>{summary && <span className="agent-activity-argument">{summary}</span>}</>
}

function ReasoningPreview({ model }: { model: ModelItem['model'] }) {
  // Recovery clears the failed attempt's output. Its status can remain on the new stream.
  if (hasVisibleModelText(model) || model.hasToolCalls || model.toolCallIds.length || model.toolCallProgress?.length) return null
  const preview = (lines?: ReasoningPreviewLine[]) => lines?.length
    ? <ReasoningPreviewText key={model.id} lines={lines} reference={model.detail} reasoning={model.reasoning} /> : null
  return model.detail
    ? <ActivityDetail key={model.id} reference={model.detail} field="reasoningPreview">{preview}</ActivityDetail>
    : preview(reasoningPreview(model.reasoning))
}

function modelIsActive(run: AgentRunActivity, model: ModelItem['model']): boolean {
  const child = model.subagentId ? run.subagents.find(item => item.id === model.subagentId) : undefined
  return isModelStreamActive(run.status, model, child?.status)
}

function activeProcessItem(group: ActivityGroup, run: AgentRunActivity) {
  const candidate = group.attention ?? group.active
  return candidate?.type === 'tool' ? toolIsActive(run, candidate.tool) ? candidate : undefined
    : candidate?.type === 'model' && modelIsActive(run, candidate.model) ? candidate : undefined
}

function RoundTokenUsage({ usage }: { usage: AgentServerTokenUsage }) {
  const { t } = useTranslation()
  const { inputTokens, outputTokens, totalTokens } = usage
  const { rows, hitRate } = tokenUsageDetails(t, usage)
  rows.push([t('chat.context_total_tokens'), totalTokens])
  const details = rows.flatMap(([label, value]) => value === undefined ? [] : [`${label}  ${tokenCount(value)}`]).join('\n')
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard focus exposes the same usage breakdown as hover.
    <small className="agent-round-usage" tabIndex={0} data-tooltip={details} aria-description={details}>
      <span>· ↑{tokenCount(inputTokens)} ↓{tokenCount(outputTokens)}</span>
      {hitRate && <span>· {t('agent.round_cache')} {hitRate}</span>}
    </small>
  )
}

function ModelRound({ model, run }: { model: ModelItem['model']; run: AgentRunActivity }) {
  const { t } = useTranslation()
  const duration = activityDuration(model.startedAt, model.completedAt)
  const active = modelIsActive(run, model) && !hasVisibleModelText(model)
  const recovery = active && model.recovery
  const waiting = active && !recovery && !model.hasText && !model.text && !model.hasReasoning && !model.reasoning
    && !model.hasToolCalls && !model.toolCallIds.length && !model.toolCallProgress?.length
  return <div className={`agent-activity-model${waiting ? ' agent-activity-running' : ''}`}>
    <header>
      <span>{model.round === undefined ? 'round' : `round ${model.round}`}</span>
      {waiting && <small>· {t('agent.process_waiting')}</small>}
      {recovery && model.id === run.models.at(-1)?.id && (
        <small role="status">{t(`agent.model_recovery_${recovery.reason}`, { count: recovery.attempts })}</small>
      )}
      {duration && <small>· {duration}</small>}
      {model.status === 'completed' && model.messageId && model.detail && (
        <ActivityDetail key={model.messageId} reference={model.detail} field="usage">
          {usage => usage && <RoundTokenUsage usage={usage} />}
        </ActivityDetail>
      )}
    </header>
  </div>
}

function ModelActivityDetails({ item, run, disclosure }: {
  item: ModelItem; run: AgentRunActivity; disclosure: MemberDisclosure
}) {
  const { t } = useTranslation()
  const active = modelIsActive(run, item.model) && !hasVisibleModelText(item.model)
  return (
    <section className="agent-activity-model">
      {(item.model.hasImageLimitWarnings || item.model.imageLimitWarnings?.length) && <ActivityDisclosure
        stateKey={`image-limits:${item.model.id}`} icon={<Activity size={13} />} label={t('agent.image_limits_omitted')}>
        {() => item.model.detail
          ? <ActivityDetail reference={item.model.detail} field="imageLimitWarnings">{value => <ActivityTraceBody value={value} copyable />}</ActivityDetail>
          : <ActivityTraceBody value={item.model.imageLimitWarnings} copyable />}
      </ActivityDisclosure>}
      {(item.model.reasoning || item.model.hasReasoning) && (
        <ActivityDisclosure
          disclosure={disclosure}
          className="agent-activity-reasoning"
          collapsedPreview={active && <ReasoningPreview model={item.model} />}
          icon={<ReasoningIcon size={13} />}
          label={<ReasoningActivityLabel model={item.model} />}
        >
          {() => item.model.detail
            ? <ActivityDetail reference={item.model.detail} field="reasoning">{value => <ActivityTraceBody value={value} plainText copyable />}</ActivityDetail>
            : <ActivityTraceBody value={item.model.reasoning} plainText copyable />}
        </ActivityDisclosure>
      )}
    </section>
  )
}

function ProcessGroup({ group, run, expanded, onExpanded }: { group: ActivityGroup; run: AgentRunActivity; expanded: boolean; onExpanded(open: boolean): void }) {
  const { t } = useTranslation()
  const active = activeProcessItem(group, run)
  const thinking = active?.type === 'model' && (active.model.hasReasoning || Boolean(active.model.reasoning))
  let label: ReactNode = group.hasThought ? t(group.hasTools ? 'agent.process_thought_tools' : 'agent.process_thought')
    : t(group.hasTools ? 'agent.process_tools' : 'agent.process_model')
  if (active?.type === 'tool') label = <ToolActivityLabel tool={active.tool} progress={active.progress} active={toolIsActive(run, active.tool)} />
  else if (active?.type === 'model') label = thinking ? <ReasoningActivityLabel model={active.model} /> : t('agent.process_waiting')
  const recovery = active?.type === 'model' ? active.model.recovery : undefined
  const deadline = !expanded && active?.type === 'tool' && !active.progress ? waitDeadline(active.tool) : undefined
  let icon: ReactNode = <Activity size={13} />
  if (recovery) icon = <RotateCcw size={13} />
  else if (active?.type === 'tool') icon = active.tool.approval ? <ShieldAlert size={13} /> : toolActivityIcon(active.tool.call.name, active.tool.expertKey)
  else if (active?.type === 'model') icon = thinking ? <ReasoningIcon size={13} /> : <Clock size={13} />
  return <ActivityDisclosure disclosure={{ open: expanded, onExpanded }} className="agent-activity-process" renderWhenEmpty icon={icon}
    label={recovery ? <span role="status">{t(`agent.model_recovery_${recovery.reason}`, { count: recovery.attempts })}</span> : label}
    statusIndicator={deadline !== undefined ? <WaitCountdown deadline={deadline} /> : active && <LoaderCircle className="agent-spin" size={13} />}
    collapsedPreview={thinking && <ReasoningPreview model={active.model} />} />
}

function SkillDisclosure({ stateKey, invocation }: { stateKey: string; invocation: AgentSkillInvocation }) {
  const { name, sourceId, includeDisabled, args } = invocation
  const command = skillShortcutCommand(name, sourceId, includeDisabled)
  return <ActivityDisclosure stateKey={stateKey} className="agent-activity-input agent-activity-skill-input" icon={<FileText size={13} />}
    label={args ? `${command} ${args}` : command} text={invocation.promptText} detail={invocation.detail} />
}

function DirectionMessage({ message }: { message: AgentMessage }) {
  return <>
    <div className="message-sequence user agent-activity-direction-message" data-message-id={message.id}>
      <article className="message-row user"><div className="bubble ui-surface"><ContentBlocks message={message} /></div></article>
    </div>
    {message.skillInvocation && <SkillDisclosure stateKey={`skill:${message.id}`} invocation={message.skillInvocation} />}
  </>
}

function ActivityViewNode({ node, run, disclosure, onOpenSubagent }: {
  node: Exclude<ActivityViewItem, ActivityGroup>; run: AgentRunActivity; disclosure?: MemberDisclosure
  onOpenSubagent?(runId: string, subagentId: string): void
}) {
  if (node.type === 'reply') return <div className="message-sequence assistant agent-activity-model-message">
    <article className="message-row assistant"><div className="bubble ui-surface">
      {node.model.detail ? <ActivityDetail reference={node.model.detail} field="text">{value => <MarkdownText text={String(value ?? '')} />}</ActivityDetail>
        : <MarkdownText text={node.model.text} />}
    </div></article>
  </div>
  const item = node.item
  if (item.type === 'model') return <ModelActivityDetails item={item} run={run} disclosure={disclosure!} />
  if (item.type === 'tool') return <ToolActivityDisclosure tool={item.tool} progress={item.progress} active={toolIsActive(run, item.tool)} disclosure={disclosure} />
  if (item.type === 'direction') return item.detail
    ? <ActivityDetail reference={item.detail}>{value => value.message && <DirectionMessage message={value.message} />}</ActivityDetail>
    : <DirectionMessage message={item.message} />
  if (item.type === 'subagent') return <div className="agent-activity-subagent-group">
    <AgentSubagentActivityTrigger run={{ ...run, subagents: [...run.subagents.filter(child => child.id !== item.subagent.id), item.subagent] }}
      subagentId={item.subagent.id} variant="labeled" onOpenSubagent={(runId, id) => onOpenSubagent?.(runId, id)} />
  </div>
  if (item.type === 'summary') return <ContextSummaryItem summary={item.summary} number={item.number} />
  return <SkillDisclosure stateKey={item.key} invocation={item.invocation} />
}

function DirectoryStatus({ store, scope }: { store: ActivityDirectoryStore; scope: DirectoryScope }) {
  const { t } = useTranslation(), view = store.view(scope)
  if (view.error) return <div className="agent-activity-error" role="alert">{t('agent.load_activities_failed')}
    <NoFocusButton onClick={() => store.retry(scope)}>{t('common.retry')}</NoFocusButton></div>
  return view.loading && !view.initialized ? <DelayedLoading /> : null
}

const activityRowKey = (scope: DirectoryScope, key: string) => `${scope.runId}:${scope.subagentId ?? 'root'}:${key}`
const messageRowKey = (message: AgentMessage) => message.activityModelId && message.runId
  ? activityRowKey({ runId: message.runId }, `text:model:root:${message.activityModelId}`) : `message:${message.id}`

function firstMember(group: ActivityGroup): Exclude<ActivityViewItem, ActivityGroup> {
  return { type: 'entry', item: group.first, position: group.start, key: group.first.key, start: group.start, end: group.start }
}

function activitySource(scope: DirectoryScope, run: AgentRunActivity, store?: ActivityDirectoryStore, messages: AgentMessage[] = []) {
  // Optimistic previews without a persisted conversation use the same grouping
  // contract. All persisted activity comes exclusively from the directory API.
  const atoms = store ? [] : activityAtomsFromItems(projectRunActivityItems(run, new Map(), messages, scope.subagentId))
  const builder = new ActivityGroupBuilder()
  const atomIndex = new Map(atoms.map((atom, index) => [atom.position.key, index]))
  const nodes = store ? store.view(scope).items : [...atoms.flatMap(atom => builder.push(atom)), ...builder.finish()]
  // Reply boundaries are already in the outline. No member or body reads.
  const lastReply = nodes.filter(node => node.type === 'reply').at(-1)?.start
  const running = scopeIsRunning(run, scope)
  const groups = nodes.flatMap(node => node.type === 'process' ? [{
    scope, key: node.key, active: running && (!lastReply || compareActivityPositions(node.end, lastReply) > 0)
  }] : [])
  return { scope, run, store, nodes, groups, atoms, atomIndex }
}

function hasModelDetails(model: ModelItem['model']) {
  return Boolean(model.hasReasoning || model.reasoning || model.hasImageLimitWarnings || model.imageLimitWarnings?.length)
}

/** Expansion projects a complete directory into flat rows. Every row in a
 * panel shares one virtualizer and one scroll intent owner. */
function activityRows({ source, scopes, disclosures, runningProcessDisplay, showModelRounds, parentKey, omitted, onOpenSubagent }: {
  source: ReturnType<typeof activitySource>; scopes: DirectoryScope[]
  disclosures: ActivityDisclosures; runningProcessDisplay: 'expanded' | 'collapsed'; showModelRounds: boolean
  parentKey?: string; omitted?: ReadonlySet<string>; onOpenSubagent?(runId: string, id: string): void
}): TimelineRow[] {
  const rows: TimelineRow[] = []
  const { scope, run, store, nodes, groups, atoms, atomIndex } = source
  const processes = new Map(groups.map(group => [group.key, group]))
  const addRound = (model: ModelItem['model'], parent: string | undefined, member: boolean) => {
    rows.push({ key: activityRowKey(scope, `round:${model.id}`), parentKey: parent,
      className: member ? 'agent-timeline-member' : undefined,
      content: <ModelRound model={model} run={run} /> })
  }
  if (store) { scopes.push(scope); rows.push({ key: `directory:${directoryScopeKey(scope)}`, content: <DirectoryStatus store={store} scope={scope} />, estimatedHeight: 0, parentKey }) }
  const add = (node: Exclude<ActivityViewItem, ActivityGroup>, parent: string | undefined, group?: ActivityGroup) => {
    const key = activityRowKey(scope, node.key)
    if (omitted?.has(key)) return
    // Keep the detail's reading offset independent of the optional round header.
    if (node.type === 'entry' && node.item.type === 'model') {
      if (showModelRounds) addRound(node.item.model, parent, Boolean(group))
      if (!hasModelDetails(node.item.model)) return
    }
    const disclosure = group && disclosures.member(scope, group.key, node.key,
      node.type === 'entry' && node.item.type === 'model' && node.item.model.status === 'running')
    rows.push({ key, activityKey: node.key, parentKey: parent, estimatedHeight: node.type === 'reply' ? 120 : 40,
      className: group ? 'agent-timeline-member' : undefined,
      content: <div onClickCapture={event => {
        const target = event.target instanceof Element ? event.target.closest('summary') : null
        if (group && target && target.getAttribute('aria-disabled') !== 'true') disclosures.set(scope, group.key, true)
      }}><ActivityViewNode node={node} run={run} disclosure={disclosure} onOpenSubagent={onOpenSubagent} /></div> })
  }
  // A text-only reply loses its temporary process entry at completion.
  // The outline and the member list may observe that change in either order.
  const replyRound = (node?: ActivityViewItem) => showModelRounds && node?.type === 'reply'
    && node.model.round !== undefined ? node.model : undefined
  for (const [index, node] of nodes.entries()) {
    if (node.type !== 'process') {
      const reply = replyRound(node)
      if (reply?.status === 'completed' && nodes[index - 1]?.type !== 'process') addRound(reply, parentKey, false)
      add(node, parentKey)
      continue
    }
    // The outline already describes content and live status. Omit empty groups
    // before selecting member scopes, without reading their members or bodies.
    if (!showModelRounds && !node.hasThought && !node.hasTools && !activeProcessItem(node, run)
      && !(node.first.type === 'model' && (node.first.model.hasImageLimitWarnings || node.first.model.imageLimitWarnings?.length))) continue
    const key = activityRowKey(scope, node.key)
    const { active } = processes.get(node.key)!
    const open = disclosures.open(scope, node.key, active && (runningProcessDisplay === 'expanded' || Boolean(node.attention)))
    rows.push({ key, activityKey: node.key, parentKey, content: <ProcessGroup group={node} run={run} expanded={open}
      onExpanded={value => disclosures.set(scope, node.key, value)} /> })
    if (!open) continue

    // The outline already carries the first member. Keep it mounted while
    // fetching a growing group and skip the read if it covers the whole group.
    let members: ActivityViewItem[]
    if (node.start.key === node.end.key) members = [firstMember(node)]
    else if (store) {
      const childScope = { ...scope, parentId: node.key }
      scopes.push(childScope)
      rows.push({ key: `directory:${directoryScopeKey(childScope)}`, content: <DirectoryStatus store={store} scope={childScope} />, estimatedHeight: 0, parentKey: key })
      const view = store.view(childScope)
      if (!view.initialized) { add(firstMember(node), key, node); continue }
      members = view.items
    } else {
      members = atoms.slice(atomIndex.get(node.start.key), atomIndex.get(node.end.key)! + 1)
        .map(atom => ({ ...atom, key: atom.position.key, start: atom.position, end: atom.position }))
    }

    // Match the reply against the actual members being rendered.
    let trailing = replyRound(nodes[index + 1])
    for (const member of members) {
      if (member.type !== 'entry') continue
      if (member.item.type === 'model' && trailing?.id === member.item.model.id) {
        const { model } = member.item
        // Keep a temporary text-only round in the reply's stable row.
        if (model.status === 'running' && !hasModelDetails(model)) continue
        trailing = undefined
      }
      add(member, key, node)
    }
    if (trailing) addRound(trailing, key, true)
  }
  return rows
}

export function AgentSubagentPanel({
  run,
  subagentId,
  onOpenSubagent,
  threadId
}: {
  run?: AgentRunActivity
  subagentId?: string
  onOpenSubagent?(runId: string, subagentId: string): void
  threadId?: string
}) {
  const { t } = useTranslation()
  const directories = useActivityDirectories(threadId)
  const { runningProcessDisplay, showModelRounds } = useContext(ActivityPreferences)
  const source = run && subagentId ? activitySource({ runId: run.runId, subagentId }, run, threadId ? directories : undefined) : undefined
  const disclosures = useActivityDisclosures(`subagent:${threadId}:${subagentId}`, run ? [run] : [], source?.groups ?? [])
  const panelRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const followOutputRef = usePanelRef('followOutput', run?.subagents.some(child => child.id === subagentId && (child.status === 'running' || child.status === 'interrupted')) ?? false)
  const onScroll = usePanelScroll(panelRef, Boolean(run))
  const subagent = run?.subagents.find((item) => item.id === subagentId)
  const open = Boolean(run && subagent)
  const navigation = useScrollBoundaryNavigation({
    contentRef,
    contentVersion: run,
    enabled: open,
    followOutputRef,
    panelRef,
    resetKey: subagentId, virtualized: true
  })


  const scopes: DirectoryScope[] = []
  const rows = source && subagent ? activityRows({ source,
    scopes, disclosures, runningProcessDisplay, showModelRounds, onOpenSubagent }) : []
  const scopeKey = JSON.stringify(scopes)
  useEffect(() => { directories.sync(JSON.parse(scopeKey) as DirectoryScope[]) }, [directories, scopeKey])
  if (!run || !subagent) return null
  const delegationTool = delegationToolForSubagent(run, subagent)
  const summary = activitySummaryLabel(run, subagent.id, t)
  const description = subagentDescription(run, subagent)
  const resultText = formatTraceValue(subagent.result)
  const errorText = subagent.error ? localizeAgentError(subagent.error, t) : ''
  const recoveryError = Boolean(
    errorText
    && (subagent.status === 'running' || subagent.status === 'interrupted')
  )
  const displayedStatus = recoveryError
    ? 'Recovery error'
    : subagentStatusLabel(subagent.status)

  return (
    <FollowOutputContext value={followOutputRef}><section className="ui-detail-panel agent-subagent-panel">
          <header className="agent-subagent-panel-header">
            <div className="agent-subagent-panel-title">
              <AgentSubagentStatusIcon
                status={recoveryError ? 'failed' : subagent.status}
                size={14}
              />
              <ResourceActivityIcon kind="subagents" resourceKey={subagent.resourceKey} size={16} />
              <h2 className="ui-dialog-title">{subagent.name}</h2>
              <small>· {displayedStatus} · {summary}</small>
            </div>
              <p className={description
                ? 'agent-subagent-panel-description'
                : 'ui-visually-hidden'}>
                {description ?? summary}
              </p>
          </header>
          <div className="scroll-boundary-frame agent-subagent-scroll-frame">
            <div
              className="agent-subagent-panel-body"
              role="region"
              aria-label={subagent.name}
              tabIndex={-1}
              ref={panelRef}
              style={{ overflowAnchor: 'none' }}
              onClickCapture={navigation.onClickCapture}
              onPointerDown={navigation.onPointerDown}
              onScroll={() => { navigation.onScroll(); onScroll() }}
              onTouchMove={navigation.onTouchMove}
              onTouchStart={navigation.onTouchStart}
              onWheel={navigation.onWheel}
            >
              <div ref={contentRef}>
                <VirtualTimeline rows={[
                  ...(delegationTool ? [{ key: 'delegation', content: <ToolActivityDisclosure tool={delegationTool} active={run.status === 'running' || run.status === 'interrupted'} /> }] : []),
                  ...rows,
                  { key: 'result', content: <>
                {subagent.detailsDeferred && !subagent.detail && <LoaderCircle className="agent-spin" size={14} aria-label={t('common.loading')} />}
                {subagent.status === 'completed' && (!subagent.detailsDeferred || subagent.detail) && (
                  <ActivityDisclosure
                    stateKey="subagent-result"
                    className="agent-subagent-result"
                    icon={<CircleCheck size={13} />}
                    label="subagent result"
                    text={resultText}
                    detail={subagent.detail}
                    field="result"
                  />
                )}
                {errorText && (
                  <ActivityDisclosure
                    stateKey="subagent-error"
                    className="agent-subagent-result agent-subagent-error"
                    icon={<AgentSubagentStatusIcon status="failed" size={13} />}
                    label={recoveryError ? 'recovery error' : 'error'}
                    text={errorText}
                    detail={subagent.detail}
                    field="error"
                    renderWhenEmpty
                  />
                )}
                  </> }
                ]} panelRef={panelRef} followOutput={followOutputRef} resetKey={subagentId} />
              </div>
            </div>
            <ScrollBoundaryControls
              atBottom={navigation.boundaries.atBottom}
              atTop={navigation.boundaries.atTop}
              visible={navigation.showControls}
              onScrollToBottom={navigation.scrollToBottom}
              onScrollToTop={navigation.scrollToTop}
            />
          </div>
    </section></FollowOutputContext>
  )
}

function activityCountLabel(
  count: number,
  singular: string
): string {
  return `${count} ${singular}${count === 1 ? '' : 's'}`
}

function activitySummaryLabel(
  run: AgentRunActivity,
  agentId: string | undefined,
  t: ReturnType<typeof useTranslation>['t']
): string {
  const counts = agentId ? run.subagents.find(item => item.id === agentId)?.activityCounts : run.display
  const modelCount = counts?.modelCount ?? (agentId
    ? run.models.filter((model) => model.subagentId === agentId).length
    : run.models.length)
  const toolCount = counts?.toolCount ?? visibleToolsForAgent(run, agentId).length
  const subagentCount = counts?.subagentCount ?? (agentId
    ? run.subagents.filter((subagent) => subagent.parentSubagentId === agentId).length
    : run.subagents.length)
  const summary = [
    activityCountLabel(modelCount, 'model round'),
    activityCountLabel(toolCount, 'tool call'),
    ...(subagentCount > 0
      ? [activityCountLabel(subagentCount, 'subagent')]
      : [])
  ].join(' · ')
  return !counts && run.activityWindow?.hasEarlier
    ? t('agent.loaded_activity_summary', { summary })
    : summary
}

function rangeLabel(
  range: TurnTimelineActivityRange,
  t: ReturnType<typeof useTranslation>['t']
): string {
  if (range.run.status === 'failed') return t('agent.run_failed')
  if (range.run.status === 'cancelled') return t('agent.run_cancelled')
  if (range.run.status === 'interrupted') return t('agent.run_waiting_for_approval')
  if (range.run.status === 'completed' && !range.finalMessageId) {
    return t('agent.run_completed_without_reply')
  }
  return t('agent.process_model')
}

function activityDuration(startedAt?: string, completedAt?: string): string | undefined {
  if (!startedAt || !completedAt) return undefined
  const milliseconds = Date.parse(completedAt) - Date.parse(startedAt)
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return undefined
  if (milliseconds < 1_000) return `${milliseconds} ms`
  return `${(milliseconds / 1_000).toFixed(milliseconds < 10_000 ? 1 : 0)} s`
}

function RunElapsed({ run }: { run: AgentRunActivity }) {
  const { t, i18n } = useTranslation()
  const active = run.status === 'running' || run.status === 'interrupted'
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active) return
    const update = () => setNow(Date.now())
    update()
    const timer = window.setInterval(update, 1000)
    return () => window.clearInterval(timer)
  }, [active, run.runId])
  const elapsed = Math.max(0, Math.floor(((active ? now : Date.parse(run.updatedAt)) - Date.parse(run.createdAt)) / 1_000))
  const duration = Number.isFinite(elapsed) ? [
    [Math.floor(elapsed / 3600), 'hour'], [Math.floor(elapsed % 3600 / 60), 'minute'], [elapsed % 60, 'second']
  ].filter(([value, unit]) => value || unit === 'second' && elapsed === 0)
    .map(([value, unit]) => new Intl.NumberFormat(i18n.resolvedLanguage ?? 'en', { style: 'unit', unit: String(unit), unitDisplay: 'narrow' }).format(Number(value))).join(' ') : undefined
  return <span className="agent-run-elapsed">{duration ? t(active ? 'agent.run_elapsed_active' : 'agent.run_elapsed', { duration }) : t('agent.process_model')}</span>
}

function ActivityRangeHeader({ range, expanded, onExpanded }: {
  range: TurnTimelineActivityRange; expanded: boolean; onExpanded(open: boolean): void
}) {
  const { t } = useTranslation()
  const canCollapse = range.run.status !== 'running' && range.run.status !== 'interrupted'
  return <section className={`agent-activity-range ${expanded ? 'expanded' : 'collapsed'}`}>
    <div className="agent-activity-range-boundary agent-activity-range-boundary-top">
      {canCollapse ? <NoFocusButton className="agent-activity-range-toggle" type="button" aria-expanded={expanded}
        data-scroll-follow-toggle onClick={() => onExpanded(!expanded)}>
        <RunElapsed run={range.run} />
        {(range.run.status !== 'completed' || !range.finalMessageId) && <small>{rangeLabel(range, t)}</small>}
        <ChevronRight className="agent-activity-range-chevron" size={13} />
      </NoFocusButton> : <div className="agent-activity-range-status">
        <RunElapsed run={range.run} />
        {range.run.status === 'interrupted' && <small>{rangeLabel(range, t)}</small>}
      </div>}
    </div>
  </section>
}

function ActivityRangeFooter({ collapse }: { collapse(): void }) {
  const { t } = useTranslation()
  return <div className="agent-activity-range-boundary agent-activity-range-boundary-bottom">
    <NoFocusButton className="agent-activity-range-toggle agent-activity-range-collapse-button" type="button"
      aria-label={t('agent.collapse_activity')} data-scroll-follow-toggle data-tooltip={t('agent.collapse_activity')} onClick={collapse}>
      <ChevronUp size={14} />
    </NoFocusButton>
  </div>
}

function ModelRetryActions({ retry, onRetry }: { retry: AgentModelRetryState; onRetry(withhold: boolean): Promise<void> }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const submit = async (withhold: boolean) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    try { await onRetry(withhold) }
    catch { notice.error(t('agent.model_retry_failed')) }
    finally { pending.current = false; setBusy(false) }
  }
  return <div className="agent-model-retry-actions">
    <NoFocusButton type="button" className="ui-button" disabled={busy} onClick={() => void submit(false)}>{t('common.retry')}</NoFocusButton>
    {retry.canWithholdToolResults && <NoFocusButton type="button" className="ui-button" disabled={busy}
      title={t('agent.retry_without_tool_results_hint')}
      onClick={() => void submit(true)}>{t('agent.retry_without_tool_results')}</NoFocusButton>}
  </div>
}

export function AgentMessageList({
  onOpenChanges,
  title,
  navigationKey,
  messages,
  activities,
  run,
  panelRef,
  followOutputRef,
  error,
  modelRetries,
  onRetryModel,
  speech,
  earlierMessageCount = 0,
  onDeleteRound,
  onEditUserMessage,
  onRegenerate,
  onLoadEarlier,
  onLoadEarlierError,
  onOpenSubagent,
  onSpeak
}: AgentMessageListProps) {
  const { t } = useTranslation()
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const paginationRef = useRef<AbortController | undefined>(undefined)
  const directories = useActivityDirectories(navigationKey)
  const changeAvailability = useRoundChangeAvailability(navigationKey, Boolean(onOpenChanges))
  const { runningProcessDisplay, showModelRounds } = useContext(ActivityPreferences)
  const navigationKeyRef = useRef(navigationKey)
  navigationKeyRef.current = navigationKey
  const navigation = useScrollBoundaryNavigation({
    contentRef,
    followOutputRef,
    followThreshold: 96,
    panelRef,
    resetKey: navigationKey, virtualized: true
  })
  const timeline = projectTurnTimeline(messages, activities, run)
  const previewMessages = [...messages.filter(message => message.role === 'user'), ...timeline.entries.flatMap(entry => entry.type === 'message' && entry.message.role === 'assistant' ? [entry.message] : [])]
  const sources = new Map(timeline.entries.flatMap(entry => entry.type === 'activity-range'
    ? [[entry.key, activitySource({ runId: entry.run.runId }, entry.run, navigationKey ? directories : undefined, previewMessages)] as const] : []))
  const disclosures = useActivityDisclosures(`timeline:${navigationKey}`, [...sources.values()].map(source => source.run),
    [...sources.values()].flatMap(source => source.groups))
  const errorRenderedInTimeline = Boolean(error && timeline.entries.some((entry) =>
    entry.type === 'error' && entry.message === error
  ))

  useEffect(() => {
    paginationRef.current?.abort(); paginationRef.current = undefined
    setLoadingEarlier(false)
    return () => paginationRef.current?.abort()
  }, [navigationKey])

  const loadEarlier = async (): Promise<void> => {
    const threadId = navigationKey
    if (!onLoadEarlier || paginationRef.current || !threadId) return
    const request = new AbortController(); paginationRef.current = request; setLoadingEarlier(true)
    try { await onLoadEarlier({ threadId, signal: request.signal }) }
    catch {
      if (!request.signal.aborted && navigationKeyRef.current === threadId) onLoadEarlierError?.(threadId, t('agent.load_earlier_failed'))
    } finally {
      if (paginationRef.current === request) { paginationRef.current = undefined; setLoadingEarlier(false) }
    }
  }
  const scopes: DirectoryScope[] = []
  const omitted = new Set(timeline.entries.flatMap(entry => entry.type === 'message' ? [messageRowKey(entry.message)] : []))
  const rows: TimelineRow[] = timeline.entries.flatMap((entry): TimelineRow[] => {
    if (entry.type === 'error') {
      const retry = modelRetries?.find(item => item.runId === entry.runId)
      return [{ key: entry.key, content: <div className="agent-activity-error" role="alert" data-native-context-menu="text">
        <div>{localizeAgentError(entry.message, t)}</div>
        {retry && onRetryModel && !run && <ModelRetryActions key={retry.revisionId} retry={retry} onRetry={withhold => onRetryModel(retry, withhold)} />}
      </div> }]
    }
    if (entry.type === 'cleanup') return [{ key: entry.key, content: <BackgroundCleanupDisclosure entry={entry} /> }]
    if (entry.type === 'summary') return [{ key: entry.key, content: <ContextSummaryItem summary={entry.summary} number={entry.number} /> }]
    if (entry.type === 'activity-range') {
      const active = entry.run.status === 'running' || entry.run.status === 'interrupted'
      const scope = { runId: entry.run.runId }
      const open = active || disclosures.open(scope, entry.key, entry.startsExpanded)
      return [
        { key: entry.key, content: <ActivityRangeHeader range={entry} expanded={open} onExpanded={value => disclosures.set(scope, entry.key, value)} /> },
        ...(open ? activityRows({ source: sources.get(entry.key)!,
          scopes, disclosures, runningProcessDisplay, showModelRounds, parentKey: entry.key, omitted, onOpenSubagent }) : []),
        ...(open && !active ? [{ key: `${entry.key}:collapse`, parentKey: entry.key, content: <ActivityRangeFooter collapse={() => disclosures.set(scope, entry.key, false)} /> }] : [])
      ]
    }
    return [{ key: messageRowKey(entry.message), estimatedHeight: 120, content: <MessageItem
      message={entry.message} roundUserMessageId={entry.roundUserMessageId} actionsDisabled={Boolean(run)} speech={speech} changeAvailability={changeAvailability}
      onDeleteRound={onDeleteRound} onEditUserMessage={onEditUserMessage} onRegenerate={onRegenerate} onSpeak={onSpeak} onOpenChanges={onOpenChanges} /> }]
  })
  const scopeKey = JSON.stringify(scopes)
  useEffect(() => { directories.sync(JSON.parse(scopeKey) as DirectoryScope[]) }, [directories, scopeKey])
  return (
    <FollowOutputContext value={followOutputRef}><div className="scroll-boundary-frame agent-message-scroll-frame">
      <section
        className="agent-message-panel workspace-content-scroll"
        aria-label={title}
        tabIndex={-1}
        ref={panelRef}
        style={{ overflowAnchor: 'none' }}
        onClickCapture={navigation.onClickCapture}
        onPointerDown={navigation.onPointerDown}
        onScroll={navigation.onScroll}
        onTouchMove={navigation.onTouchMove}
        onTouchStart={navigation.onTouchStart}
        onWheel={navigation.onWheel}
      >
        <div className="agent-message-content" ref={contentRef}>
          {earlierMessageCount > 0 && onLoadEarlier && (
            <NoFocusButton
              className="agent-load-earlier"
              type="button"
              disabled={loadingEarlier}
              onClick={() => void loadEarlier()}
            >
              {loadingEarlier
                ? <LoaderCircle className="agent-spin" size={13} />
                : <ChevronUp size={13} />}
              {t('agent.load_earlier_messages', { count: earlierMessageCount })}
            </NoFocusButton>
          )}
          <VirtualTimeline rows={rows} panelRef={panelRef} followOutput={followOutputRef} resetKey={navigationKey} />
          {error && !errorRenderedInTimeline && (
            <div className="thread-title error" data-native-context-menu="text">
              {localizeAgentError(error, t)}
            </div>
          )}
        </div>
      </section>
      <ScrollBoundaryControls
        atBottom={navigation.boundaries.atBottom}
        atTop={navigation.boundaries.atTop}
        visible={navigation.showControls}
        onScrollToBottom={navigation.scrollToBottom}
        onScrollToTop={navigation.scrollToTop}
      />
    </div></FollowOutputContext>
  )
}
