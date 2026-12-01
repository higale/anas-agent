/** Literal argv tokens shared by custom-tool commands and MCP arguments. */
export function literalCommandTokens(command: string): { value: string; start: number; end: number }[] {
  if (command.length > 16384 || Array.from(command).some(character => character < ' ' && !'\t\r\n'.includes(character))) {
    throw new Error('Command arguments must contain at most 16384 characters and no control characters.')
  }
  // This is literal argv syntax, not Shell syntax. One lexer both validates and
  // splits it: quotes group text, backslashes never escape, and adjacent quoted
  // and unquoted fragments form one argument. Shell parsers use different rules.
  const lexeme = /(\s+)|'([^']*)'|"([^"]*)"|([^\s'"]+)/y
  const tokens: { value: string; start: number; end: number }[] = []
  let word: string | undefined
  let start = 0
  let end = 0
  let offset = 0
  while (offset < command.length) {
    lexeme.lastIndex = offset
    const match = lexeme.exec(command)
    if (!match) throw new Error('Command contains an unclosed quote.')
    offset = lexeme.lastIndex
    if (match[1] !== undefined) {
      if (word !== undefined) tokens.push({ value: word, start, end })
      word = undefined
    } else {
      if (match[4] !== undefined && /[|&;()<>#$`]/.test(match[4])) {
        throw new Error('Shell operators, variables and comments are not supported. Quote special characters to pass them literally.')
      }
      if (word === undefined) start = match.index
      end = offset
      word = (word ?? '') + (match[2] ?? match[3] ?? match[4])
    }
  }
  if (word !== undefined) tokens.push({ value: word, start, end })
  return tokens
}

export function formatCommandArguments(args: string[]): string {
  return args.map(arg => {
    if (arg && !/[\s'"|&;()<>#$`]/.test(arg)) return arg
    return "'" + arg.replaceAll("'", "'\"'\"'") + "'"
  }).join(' ')
}
