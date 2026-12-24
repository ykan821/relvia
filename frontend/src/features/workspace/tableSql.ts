import type { ColumnMeta } from '@/api/metadata'
import type { SortTerm } from '@/api/query'

interface Token {
  start: number
  end: number
  kind: 'word' | 'name' | 'value' | 'symbol' | 'group' | 'line' | 'block'
  word: string
}

interface TableSql {
  where: string
  order?: SortTerm[]
  orderStart?: number
  error?: { key: string; position: number }
}

function failure(text: string, at: number, key = 'filter.sqlIncomplete'): TableSql {
  const position = Array.from(text.slice(0, at)).length + 1
  return { where: text, error: { key, position } }
}

function quotedEnd(text: string, start: number): number {
  const quote = text[start]
  for (let i = start + 1; i < text.length; i++) {
    if (quote !== '`' && text[i] === '\\') {
      i++
    } else if (text[i] === quote) {
      if (text[i + 1] !== quote) return i + 1
      i++
    }
  }
  return -1
}

// Parenthesized expressions are opaque. Only the outer query can supply
// the table's ordering, even if a subquery contains its own ORDER BY.
function scan(text: string): Token[] | TableSql {
  const tokens: Token[] = []
  let depth = 0
  let groupStart = 0
  let i = 0
  while (i < text.length) {
    const start = i
    const ch = text[i++]
    if (/\s/.test(ch)) continue
    let kind: Token['kind'] = 'symbol'
    if (ch === "'" || ch === '"' || ch === '`') {
      i = quotedEnd(text, start)
      if (i < 0) return failure(text, start)
      kind = ch === '`' ? 'name' : 'value'
    } else if (ch === '#' || (ch === '-' && text[i] === '-' && (text[i + 1] ?? ' ') <= ' ')) {
      const newline = text.indexOf('\n', i)
      i = newline < 0 ? text.length : newline
      kind = 'line'
    } else if (ch === '/' && text[i] === '*') {
      // MySQL executes the contents of version comments. We cannot treat
      // them as whitespace when deciding which clauses belong to the table.
      if (text[i + 1] === '!') return failure(text, start, 'filter.sqlClause')
      const end = text.indexOf('*/', i + 1)
      if (end < 0) return failure(text, start)
      i = end + 2
      kind = 'block'
    } else if (ch === ';') {
      return failure(text, start, 'filter.sqlClause')
    } else if (ch === '(') {
      if (depth++ === 0) groupStart = start
      continue
    } else if (ch === ')') {
      if (!depth) return failure(text, start)
      if (--depth === 0) tokens.push({ start: groupStart, end: i, kind: 'group', word: '' })
      continue
    } else if (/[\w$\u0080-\uFFFF]/.test(ch)) {
      while (i < text.length && /[\w$\u0080-\uFFFF]/.test(text[i])) i++
      kind = 'word'
    }
    if (!depth) {
      const word = kind === 'word' || kind === 'symbol' ? text.slice(start, i).toUpperCase() : ''
      tokens.push({ start, end: i, kind, word })
    }
  }
  return depth ? failure(text, groupStart) : tokens
}

function isCode(token: Token): boolean {
  return token.kind !== 'line' && token.kind !== 'block'
}

function sortColumn(text: string, token: Token, columns: ColumnMeta[]): string | undefined {
  const raw = text.slice(token.start, token.end)
  const quoted = token.kind === 'name'
  if (!quoted && (
    token.kind !== 'word' || /^\d+(?:e\d+)?$/i.test(raw) ||
    /^(ORDER|BY|ASC|DESC|NULL)$/.test(token.word) || extraClause.test(token.word)
  )) return
  const name = quoted ? raw.slice(1, -1).replaceAll('``', '`') : raw
  const exact = columns.find((column) => column.name === name)
  if (exact) return exact.name
  const matches = columns.filter((column) => column.name.toLowerCase() === name.toLowerCase())
  if (matches.length === 1) return matches[0].name
}

function readOrder(text: string, tokens: Token[], columns: ColumnMeta[], where: string): TableSql {
  const invalid = (i: number) => failure(text, tokens[i]?.start ?? text.length, 'filter.sqlOrder')
  if (tokens[1]?.word !== 'BY') return invalid(1)
  const order: SortTerm[] = []
  let index = 2
  for (;;) {
    const token = tokens[index]
    const column = token && sortColumn(text, token, columns)
    if (!column || order.some((term) => term.column === column)) return invalid(index)
    const direction = tokens[++index]?.word
    order.push({ column, dir: direction === 'DESC' ? 'desc' : 'asc' })
    if (direction === 'ASC' || direction === 'DESC') index++
    if (index === tokens.length) break
    if (tokens[index].word !== ',') return invalid(index)
    index++
  }
  return { where, order, orderStart: tokens[0].start }
}

const statement = /^(ALTER|CALL|CREATE|DESC|DESCRIBE|DROP|EXPLAIN|GRANT|LOAD|RENAME|REPLACE|REVOKE|SET|SHOW|TRUNCATE|USE)$/
const extraClause = /^(SELECT|INSERT|UPDATE|DELETE|UNION|INTERSECT|EXCEPT|LIMIT|HAVING|INTO|FROM|FOR|GROUP|WHERE|WITH|LOCK|WINDOW)$/
const unfinished = /^(AND|OR|XOR|NOT|IS|LIKE|IN|BETWEEN|REGEXP|RLIKE|DIV|MOD|WHEN|THEN|ELSE|CASE|[=<>!+*/%&|^~,-])$/

function qualified(tokens: Token[], index: number): boolean {
  const previous = tokens[index - 1]?.word
  return previous === '@' || (previous === '.' && !/^\d+$/.test(tokens[index - 2]?.word))
}

/** Extract a complete column list or keep the whole draft with an error.
 * The server still validates the condition's expression grammar. */
export function parseTableSql(text: string, columns: ColumnMeta[]): TableSql {
  if (!text.trim()) return { where: '' }
  const scanned = scan(text)
  if (!Array.isArray(scanned)) return scanned
  const tokens = scanned.filter(isCode)
  const prefix = tokens[0]?.word === 'WHERE' ? tokens.shift() : undefined
  if (tokens[0] && statement.test(tokens[0].word) && tokens[1]?.kind !== 'group') {
    return failure(text, tokens[0].start, 'filter.sqlClause')
  }
  let orderIndex = tokens.length
  let between: Token | undefined
  for (const [index, token] of tokens.entries()) {
    // A reserved word after a qualifier can be an unquoted column name.
    if (qualified(tokens, index)) continue
    if (token.word === 'ORDER') {
      orderIndex = index
      break
    }
    if (token.word === 'INSERT' && tokens[index + 1]?.kind === 'group') continue
    if (extraClause.test(token.word)) return failure(text, token.start, 'filter.sqlClause')
    if (token.word === 'BETWEEN') between = token
    if (token.word === 'AND') between = undefined
    if (
      token.kind === 'group' && (!index || tokens[index - 1].word === 'IN') &&
      !text.slice(token.start + 1, token.end - 1).trim()
    ) return failure(text, token.start)
  }
  if (between) return failure(text, between.start)
  const order = tokens[orderIndex]
  const end = order?.start ?? text.length
  const last = scanned[(order ? scanned.indexOf(order) : scanned.length) - 1]
  // The driver trims the condition before appending ORDER BY and LIMIT.
  // A final line comment would also swallow those appended clauses.
  if (last?.kind === 'line') return failure(text, last.start, 'filter.sqlComment')
  if (!orderIndex && last) return failure(text, prefix?.start ?? last.start)
  const final = tokens[orderIndex - 1]
  if (final && !qualified(tokens, orderIndex - 1) && unfinished.test(final.word)) {
    return failure(text, final.start)
  }
  const where = prefix
    ? (text.slice(0, prefix.start) + text.slice(prefix.end, end)).trim()
    : text.slice(0, end).trim()
  if (orderIndex === tokens.length) return { where }
  return readOrder(text, tokens.slice(orderIndex), columns, where)
}

/** Reflow only outer predicates. Quoted values and nested expressions
 * keep their original bytes. Ambiguous layouts stay as the user typed. */
export function formatTableSql(text: string): string {
  const tokens = scan(text)
  if (!Array.isArray(tokens) || tokens.some((token) => !isCode(token) || token.word === 'CASE')) {
    return text
  }
  let between = false
  let start = 0
  const lines: string[] = []
  for (const [index, token] of tokens.entries()) {
    if (qualified(tokens, index)) continue
    if (token.word === 'BETWEEN') {
      if (between) return text
      between = true
    } else if (between && token.word === 'AND') {
      between = false
    } else if (
      token.word === 'OR' || token.word === 'AND' ||
      (token.word === 'ORDER' && tokens[index + 1]?.word === 'BY')
    ) {
      if (between || !index) return text
      lines.push(text.slice(start, token.start).trim())
      start = token.start
    }
  }
  if (between || !lines.length) return text
  lines.push(text.slice(start).trim())
  return lines.join('\n')
}
