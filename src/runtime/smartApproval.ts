import { isCommandShellMetadata } from '../shared/commandShell'
import { ToolInputError } from './errors'
import type { ToolDefinition } from './toolDefinition'
import { isCustomToolMetadata } from '../shared/customTools'
import { pluginToolMetadata } from '../shared/pluginTools'

const writes = new Set(['document_to_markdown', 'write_file', 'apply_patch', 'restore_file_edit', 'create_directory', 'move_file', 'delete_file',
  'http_request', 'write_call', 'update_config'])

export function supportsApprovalParameter(tool: Pick<ToolDefinition, 'name' | 'metadata'>): boolean {
  if (isCustomToolMetadata(tool.metadata) || pluginToolMetadata(tool.metadata)) return false
  return writes.has(tool.name) || isCommandShellMetadata(tool.metadata)
}

export const approvalParameterSchema = {
  type: 'boolean', default: true, description: 'Required for this tool. Use true to request approval or false when safe, without quotes.'
}

export class ApprovalParameterTypeError extends ToolInputError {
  constructor() {
    super('needs_approval must be a JSON boolean. Send true or false without quotes.')
  }
}

function approvalBoolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new ApprovalParameterTypeError()
  return value
}

/** Approval metadata belongs to the host, not the business input schema. */
export function withoutApprovalParameter(tool: Pick<ToolDefinition, 'name' | 'metadata'> | undefined, input: unknown): unknown {
  if (!tool || !supportsApprovalParameter(tool) || !input || typeof input !== 'object' || Array.isArray(input)
    || !Object.hasOwn(input, 'needs_approval')) return input
  const { needs_approval, ...args } = input as Record<string, unknown>
  approvalBoolean(needs_approval)
  return args
}

export function modelApprovalDecision(args: Readonly<Record<string, unknown>>): boolean {
  return args.needs_approval === undefined ? true : approvalBoolean(args.needs_approval)
}

export function smartApprovalPrompt(safeFolders: readonly string[]): string {
  return [
    '<smart_approval>',
    'Before your first tool call, read these rules. Check the parameter list of each built-in tool separately.',
    'If the tool does not declare needs_approval, omit the field entirely. Built-in search tools never accept needs_approval.',
    'If the tool declares the smart approval parameter needs_approval, always send the JSON boolean true or false without quotes. Do not rely on the default.',
    'The application first allows verified reads and safe-directory writes, even when you provide true.',
    'For operations not covered by those automatic checks, assess the complete operation: true requests user approval; false allows execution.',
    'Safe directories (including their descendants, after resolving links):',
    ...safeFolders.map(folder => `- ${JSON.stringify(folder)}`),
    'Reads and writes confined to these directories normally need no approval. A command working directory alone does not establish its effects.',
    'For writes elsewhere, use false when they clearly serve the user request, have a limited understood impact, and will not damage existing data. Examples include saving a new download or image, or creating a new task folder.',
    'Use true for overwriting or deleting important data, consequential system/application configuration changes, effects outside the requested scope, or when you cannot confidently assess the targets and impact.',
    'Do not request approval solely because a path is outside the safe directories. Consider the actual operation and existing contents, not just the directory name.',
    'Assess terminal input as an operation that can execute pending commands. Window resizing and read-only previews do not need approval.',
    'Freeform apply_patch has no needs_approval field. Submit the original patch grammar; the application checks its file targets.',
    '</smart_approval>'
  ].join('\n')
}
