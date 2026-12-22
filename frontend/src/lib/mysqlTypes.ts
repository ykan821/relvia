/**
 * The MySQL type list and the Type/Value cell pair's grammar: the
 * families ordered by commonness (unsigned lives in its own column,
 * not in the spellings). The list suggests — free text stays, the
 * server's plan is the only validator. Dialect knowledge lives in
 * lib, not in the grid.
 */
export const MYSQL_TYPE_OPTIONS: readonly string[] = [
  'int',
  'bigint',
  'varchar',
  'char',
  'text',
  'longtext',
  'decimal',
  'double',
  'float',
  'date',
  'datetime',
  'timestamp',
  'time',
  'year',
  'json',
  'blob',
  'tinyint',
  'enum',
  'set',
]

/** Only presentation changes. Keep parameters verbatim, including case,
 *  spacing and parentheses inside ENUM and SET members. */
export function formatColumnType(type: string): string {
  const open = type.indexOf('(')
  if (open < 0) return type.toLowerCase()
  const close = type.lastIndexOf(')')
  const end = close > open ? close + 1 : type.length
  return type.slice(0, open).toLowerCase() + type.slice(open, end) + type.slice(end).toLowerCase()
}

/** Whether a column of this type carries magnitude-comparable values
 *  (the grid's right-aligned display convention). Keyword match stays
 *  immune to modifier order ("UNSIGNED BIGINT" vs "BIGINT UNSIGNED" —
 *  the driver reports the former). */
export function isMagnitudeType(type: string): boolean {
  const upper = type.toUpperCase()
  return ['INT', 'DECIMAL', 'NUMERIC', 'FLOAT', 'DOUBLE', 'YEAR'].some((keyword) =>
    upper.includes(keyword),
  )
}

/** Whether the type's values are strings — the empty string is a
 *  representable value (the clear verb's ''-vs-NULL distinction reads
 *  this; JSON and the blob families keep NULL, '' is not valid
 *  there). */
export function isStringType(type: string): boolean {
  const upper = type.toUpperCase()
  return upper.includes('CHAR') || upper.includes('TEXT')
}

/** A type text in two parts: the family with its modifiers (the Type
 *  cell) and the parameters inside the parentheses (the Value cell) —
 *  null when the type carries none. */
export interface TypeParts {
  head: string
  params: string | null
}

/** Quotes hide parentheses inside enum and set members. An unbalanced
 *  text keeps its parameters visible rather than merging them into
 *  the head — the malformed part stays editable in the Value cell. */
export function splitTypeText(text: string): TypeParts {
  const open = firstParen(text)
  if (open === -1) return { head: words(text), params: null }
  let depth = 0
  let quote: string | null = null
  for (let i = open; i < text.length; i++) {
    const ch = text[i]
    if (quote !== null) {
      if (ch === quote) quote = null
    } else if (ch === "'" || ch === '"') quote = ch
    else if (ch === '(') depth++
    else if (ch === ')' && --depth === 0) {
      return { head: words(text.slice(0, open), text.slice(i + 1)), params: text.slice(open + 1, i) }
    }
  }
  return { head: text.slice(0, open).trim(), params: text.slice(open + 1) }
}

/** The parts as one type text: the parameters follow the family word,
 *  ahead of any modifier; empty ones leave no parentheses. */
export function joinTypeText(head: string, params: string | null): string {
  const value = params?.trim() ?? ''
  if (value === '') return head
  const at = head.indexOf(' ')
  return at === -1 ? `${head}(${value})` : `${head.slice(0, at)}(${value})${head.slice(at)}`
}

/** The head's family word — the first token, the unsigned-agnostic
 *  stash key. */
export function familyWordOf(head: string): string {
  return head.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
}

/** The mainstream parameters a bare family head earns on first pick —
 *  the ones a fresh column of the family almost always wants. */
const MAINSTREAM_TYPE_PARAMS: Record<string, string> = {
  varchar: '255',
  char: '1',
  decimal: '10,0',
}

/** The type text after a Type-cell commit: a head carrying its own
 *  parameters (a whole type typed or pasted) keeps them; a bare head
 *  falls to the row's stashed parameters for its family — the swap
 *  that keeps each family's parameters while its column explores
 *  others — then to the family's mainstream fill. */
export function withTypeHeadStashed(
  head: string,
  stashOf: (family: string) => string | null | undefined,
): string {
  const typed = splitTypeText(head)
  let params = typed.params
  if (params === null) {
    const family = familyWordOf(typed.head)
    const stashed = stashOf(family)
    if (stashed !== undefined) params = stashed
    else params = MAINSTREAM_TYPE_PARAMS[family] ?? null
  }
  const value =
    params !== null && isMemberList(typed.head) ? memberListStorage(params) : params
  return joinTypeText(typed.head, value)
}

export function unsignedInHead(head: string): boolean {
  return head.trim().split(/\s+/).some((word) => word.toLowerCase() === 'unsigned')
}

/** The head with its unsigned token set — the attribute form's toggle
 *  writes the family word's modifier, other tokens untouched. */
export function withUnsignedInHead(head: string, on: boolean): string {
  const words = head.trim().split(/\s+/).filter((word) => word.toLowerCase() !== 'unsigned')
  if (on) words.push('unsigned')
  return words.join(' ')
}

/** The type text after its Value cell changed. */
export function withTypeParams(current: string, params: string): string {
  const head = splitTypeText(current).head
  const value = isMemberList(head) ? memberListStorage(params) : params
  return joinTypeText(head, value)
}

/** The Value cell's text for a type: the parameters as typed, except
 *  an enum/set member list that reads bare — plain members drop their
 *  quotes; anything special (a comma, a quote, a parenthesis, an
 *  empty member) keeps the quoted form, the one that can say it. */
export function typeValueText(type: string): string {
  const { head, params } = splitTypeText(type)
  if (params === null || !isMemberList(head)) return params ?? ''
  const members = splitTopLevel(params).map(unquoteToken)
  if (members.some((member) => member === null || !isPlainMember(member))) return params
  return (members as string[]).join(',')
}

// --- enum and set member lists ----------------------------------------

/** The families whose parameters are a member list — the one grammar
 *  where bare, quoted, and backtick-quoted cell text all mean the
 *  same. */
function isMemberList(head: string): boolean {
  const word = head.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
  return word === 'enum' || word === 'set'
}

/** A comma separates members; quotes protect one — the pair doubled
 *  inside keeps its literal meaning. */
function splitTopLevel(text: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: string | null = null
  for (const ch of text) {
    if (quote !== null) {
      current += ch
      if (ch === quote) quote = null
    } else if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      current += ch
    } else if (ch === ',') {
      tokens.push(current)
      current = ''
    } else current += ch
  }
  tokens.push(current)
  return tokens
}

/** A token's member: a quote-wrapped token loses its wrapper and its
 *  doubled quotes collapse back to one; a bare token is not one here
 *  (null). */
function unquoteToken(token: string): string | null {
  const trimmed = token.trim()
  const first = trimmed[0]
  if (
    trimmed.length >= 2 &&
    (first === "'" || first === '"' || first === '`') &&
    trimmed.at(-1) === first
  ) {
    return trimmed.slice(1, -1).replaceAll(first + first, first)
  }
  return null
}

/** A member paints bare only when quoting it back changes nothing —
 *  a comma, a parenthesis, a quote, a backtick, or emptiness needs
 *  the wrapper to survive the round trip. */
function isPlainMember(member: string): boolean {
  return member !== '' && !/[,()'"`]/.test(member)
}

/** The storage form of a member list: every member single-quoted,
 *  whatever wrapper (or none) the cell text used. */
function memberListStorage(text: string): string {
  const tokens = splitTopLevel(text.trim())
  if (tokens.length === 1 && tokens[0].trim() === '') return ''
  return tokens
    .map((token) => {
      const member = unquoteToken(token)
      const bare = member ?? token.trim()
      return `'${bare.replaceAll("'", "''")}'`
    })
    .join(',')
}

function firstParen(text: string): number {
  let quote: string | null = null
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote !== null) {
      if (ch === quote) quote = null
    } else if (ch === "'" || ch === '"') quote = ch
    else if (ch === '(') return i
  }
  return -1
}

function words(...parts: string[]): string {
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}
