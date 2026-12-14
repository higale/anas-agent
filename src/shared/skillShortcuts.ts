import { isResourceId } from './resourceIdentity'

/** Menu choices have a registration ID. History records the expanded Skill file path. */
export type SkillShortcutSource = { id: string } | { path: string }

export interface SkillShortcut {
  name: string
  sourceId?: string
  args: string
  includeDisabled?: boolean
}

export function skillShortcutCommand(name: string, sourceId?: string, includeDisabled = false): string {
  return `${includeDisabled ? '/!' : '/'}${name}${sourceId ? `@${sourceId}` : ''}`
}

/** Completion accepts an unfinished name or ordinal. Sending still requires a complete command. */
export function skillShortcutQuery(input: string): string | undefined {
  const query = input.trim().toLowerCase()
  return /^\/!?[a-z0-9-]*(?:@\d*)?$/.test(query) ? query : undefined
}

export function skillPromptHeader(displayText: string, name: string): string {
  return `${displayText}\n\n<skill>\n<name>${name}</name>\n<path>`
}

export const skillSourceChanged = 'The skill source has changed. Select the skill again.'

/** Anchor the path after the complete command so markup in user arguments stays literal. */
export function recordedSkillPath(original: SkillShortcut & { promptText: string }): string {
  const { name, sourceId, includeDisabled, args, promptText } = original
  const command = skillShortcutCommand(name, sourceId, includeDisabled)
  const header = skillPromptHeader(args ? `${command} ${args}` : command, name)
  const end = '</path>\n'
  const position = promptText.indexOf(end, header.length)
  if (!promptText.startsWith(header) || position <= header.length) throw new Error(skillSourceChanged)
  return promptText.slice(header.length, position)
}

function isValidSkillShortcutName(value: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
}

export function parseSlashSkillInput(value: string): SkillShortcut | undefined {
  const trimmed = value.trimStart()
  if (!trimmed.startsWith('/') || trimmed.length <= 1) return undefined
  const includeDisabled = trimmed.startsWith('/!')
  const body = trimmed.slice(includeDisabled ? 2 : 1)
  if (!body) return undefined
  const space = body.search(/\s/)
  const command = (space < 0 ? body : body.slice(0, space)).trim()
  const separator = command.lastIndexOf('@')
  // Match completion and catalog lookup. Arguments and source identifiers are literal.
  const name = (separator < 0 ? command : command.slice(0, separator)).toLowerCase()
  const sourceId = separator < 0 ? undefined : command.slice(separator + 1)
  if (!isValidSkillShortcutName(name)) return undefined
  if (sourceId !== undefined && !sourceId.split(':').every(isResourceId)) return undefined
  return {
    name,
    ...(sourceId ? { sourceId } : {}),
    ...(includeDisabled ? { includeDisabled: true } : {}),
    args: space < 0 ? '' : body.slice(space + 1).trimStart()
  }
}
