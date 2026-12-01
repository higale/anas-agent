import { isResourceId } from './resourceIdentity'
function isValidSkillShortcutName(value: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
}

export function parseSlashSkillInput(value: string): { name: string; sourceId?: string; args: string } | undefined {
  const trimmed = value.trimStart()
  if (!trimmed.startsWith('/') || trimmed.length <= 1) return undefined
  const body = trimmed.slice(1)
  const space = body.search(/\s/)
  const command = (space < 0 ? body : body.slice(0, space)).trim()
  const separator = command.lastIndexOf('@')
  const name = separator < 0 ? command : command.slice(0, separator)
  const sourceId = separator < 0 ? undefined : command.slice(separator + 1)
  if (!isValidSkillShortcutName(name)) return undefined
  if (sourceId !== undefined && !sourceId.split(':').every(isResourceId)) return undefined
  return {
    name,
    ...(sourceId ? { sourceId } : {}),
    args: space < 0 ? '' : body.slice(space + 1).trimStart()
  }
}
