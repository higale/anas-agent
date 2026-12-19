import { isDeepStrictEqual } from 'node:util'
import { applyToolTextCut, isToolImageBlock } from '../../runtime/conversationHistory'
import type { ConversationMessage, ToolTextCut } from '../../runtime/conversationMessage'
import type { ModelProtocol } from '../../shared/types'
import { presentMessage } from '../../runtime/messagePresentation'
import { contentText } from '../../runtime/inputContent'
import { conversationAnthropicInput, conversationChatInput, conversationContentBlocks, conversationResponsesInput } from '../../providers/conversationInput'

interface ToolInput {
  protocol: ModelProtocol
  change?: string | ToolTextCut | Record<number, string>
  chatBatch?: () => ConversationMessage[]
}

export function toolInputChange(context: ConversationMessage['context'], id?: string): ToolInput['change'] {
  if (!id || !context?.toolInputChanges || !Object.hasOwn(context.toolInputChanges, id)) return
  const change = context.toolInputChanges[id]
  return typeof change === 'string' || Array.isArray(change) ? change : Object.fromEntries(Object.entries(change)
    .map(([position, warning]) => [position, context.imageLimitWarnings![warning]]))
}

export function sentTool(tool: ConversationMessage, change: ToolInput['change']): ConversationMessage {
  if (typeof change === 'string') return { ...tool, content: change }
  if (Array.isArray(change)) return { ...tool, content: applyToolTextCut(tool.content, change) }
  if (change && Array.isArray(tool.content)) {
    return { ...tool, content: tool.content.map((block, index) => Object.hasOwn(change, index)
      ? { type: 'text', text: change[index] } : block) }
  }
  return tool
}

export function toolRequestOutput(tool: ConversationMessage, caller: ConversationMessage | undefined,
  { protocol, change, chatBatch }: ToolInput): unknown {
  tool = sentTool(tool, change)
  if (typeof tool.content === 'string' && tool.resultKind !== 'computer' && !tool.source) return tool.content
  if (protocol === 'anthropic_messages') {
    const content = conversationAnthropicInput([tool]).messages[0].content
    if (Array.isArray(content) && content[0]?.type === 'tool_result') return content[0].content
    throw new Error('Missing Anthropic tool result.')
  }
  if (protocol === 'openai_responses') {
    const history = caller ? [caller, tool] : [tool]
    const result = conversationResponsesInput(history, { model: '', zeroRetention: false }).at(-1)
    if (result && 'output' in result) return result.output
    throw new Error('Missing Responses tool output.')
  }
  if (chatBatch && Array.isArray(tool.content) && tool.content.some(isToolImageBlock)) {
    const batch = chatBatch()
    const index = batch.findIndex(item => item.id === tool.id)
    const messages = conversationChatInput(batch)
    const user = messages.at(-1)
    if (index < 0 || messages[index]?.role !== 'tool' || user?.role !== 'user') throw new Error('Missing Chat tool image batch.')
    return [messages[index], user]
  }
  const messages = conversationChatInput([tool])
  return messages.length > 1 ? messages : messages[0].content
}

function differs(output: unknown, input: unknown): boolean {
  // A Responses function result can be the same array encoded as JSON.
  return !isDeepStrictEqual(output, input)
    && !(Array.isArray(output) && typeof input === 'string' && JSON.stringify(output) === input)
}

/** Use the already loaded result for inexpensive checks. A complex comparison
 * is deferred until the result is expanded, and the batch until the panel opens. */
export function toolInputDetail(field: 'output' | 'hasModelInput' | 'modelInput', output: unknown, tool: ConversationMessage,
  caller: ConversationMessage | undefined, request: ToolInput) {
  const { change, protocol } = request
  if (field !== 'modelInput') {
    if (typeof change === 'string') {
      if (field === 'output' && Array.isArray(output)) return {}
      return { hasModelInput: differs(output, change) }
    }
    if (Array.isArray(change) && output === tool.content) return { hasModelInput: true }
    if (tool.resultKind !== 'computer') {
      // Raw MCP returns and results with artifacts are objects. Ordinary
      // tool inputs can only be strings or arrays, even with media.
      if (output !== null && typeof output === 'object' && !Array.isArray(output)) return { hasModelInput: true }
      if (!change && !tool.source && typeof tool.content === 'string' && !Array.isArray(output)) return { hasModelInput: output !== tool.content }
      if (Array.isArray(tool.content) && output === tool.content) {
        if (change && !Array.isArray(change) && tool.content.some((block, index) => Object.hasOwn(change, index) && isToolImageBlock(block))) {
          return { hasModelInput: true }
        }
        if (!change && protocol === 'openai_responses' && !tool.content.some(isToolImageBlock)) return { hasModelInput: false }
        if (!change && protocol === 'openai_chat_completions' && tool.content.some(isToolImageBlock)) return { hasModelInput: true }
      }
    }
    if (field === 'output') return {}
  }
  const modelInput = toolRequestOutput(tool, caller, request)
  const changed = modelInput !== undefined && differs(output, modelInput)
  return field === 'hasModelInput' ? { hasModelInput: changed } : changed ? { modelInput } : {}
}

/** Keep timeline payloads identical to the existing product presentation. */
export function presentConversationMessage(message: ConversationMessage, fallbackId: string) {
  const blocks = conversationContentBlocks(message), context = message.context
  const presented = presentMessage({ id: message.id, name: message.name,
    role: message.kind === 'user' || message.kind === 'assistant' || message.kind === 'tool' ? message.kind : 'system',
    blocks, text: contentText(blocks), calls: message.calls, resultFor: message.resultFor,
    runId: context?.runId, createdAt: context?.createdAt, displayText: context?.displayText,
    directionAfterToolCallIds: context?.directionAfterCallIds, reviewScope: context?.reviewScope, review: context?.reviewReport
  }, fallbackId)
  return context?.imageLimitWarnings?.length ? { ...presented, imageLimitWarnings: context.imageLimitWarnings } : presented
}
