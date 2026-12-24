import { highlightSpans } from './whereParser'
import type { ColumnMeta } from '@/api/metadata'
import type { CompareOp, FilterNode, LogicalOp } from '@/api/query'
import { mysqlDateKind, parseDateInput } from '@/lib/dateInput'
import { isStringType } from '@/lib/mysqlTypes'

export interface FilterCondition {
  id: string
  /** 与同层前一项的关系。首项的连接符不参与计算。 */
  join: LogicalOp
  enabled: boolean
  column: string
  type: string
  op: CompareOp | 'between' | 'is_null' | 'is_not_null'
  /** 保留用户的十进制原文。空数组表示尚未输入，[''] 表示明确选择了空字符串。 */
  values: string[]
}

interface Bracket {
  id: string
  join: LogicalOp
  items: FilterCondition[]
}

export interface FilterGroup {
  items: (FilterCondition | Bracket)[]
}

export function emptyGroup(): FilterGroup {
  return { items: [] }
}

export const filterOperators: Record<FilterCondition['op'], string> = {
  eq: '=', ne: '<>', ge: '>=', le: '<=', gt: '>', lt: '<',
  like: 'LIKE', not_like: 'NOT LIKE', between: 'BETWEEN', in: 'IN', not_in: 'NOT IN',
  is_null: 'IS NULL', is_not_null: 'IS NOT NULL',
}

function validValue(type: string, value: string): boolean {
  const base = type.split('(')[0].toLowerCase()
  if (isStringType(base) || /\b(enum|set)\b/.test(base)) return true
  if (!value.trim()) return false
  if (/\bunsigned\b/i.test(type) && value.startsWith('-')) return false
  if (/\b(tinyint|smallint|mediumint|int|integer|bigint|year|bit)\b/.test(base))
    return /^[+-]?\d+$/.test(value)
  if (/\b(decimal|numeric|dec|fixed)\b/.test(base))
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)
  if (/\b(float|double|real)\b/.test(base))
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value))
  const date = mysqlDateKind(type)
  if (date) {
    if (date === 'time') return /^-?(?:[0-7]?\d?\d|8[0-2]\d|83[0-8]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/.test(value)
    return /^\d{4}-\d{1,2}-\d{1,2}(?:[ T]\d{1,2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?)?$/.test(value) &&
      parseDateInput(value, date, new Date()) !== null
  }
  return true
}

function validCondition(condition: FilterCondition, columns: Map<string, string>): boolean {
  const { column, type, op, values } = condition
  if (!column || columns.get(column) !== type || !Object.hasOwn(filterOperators, op)) return false
  if (op === 'is_null' || op === 'is_not_null') return values.length === 0
  if (op === 'in' || op === 'not_in') {
    if (!values.length) return false
  } else if (values.length !== (op === 'between' ? 2 : 1)) return false
  return values.every((value) =>
    typeof value === 'string' && (op === 'like' || op === 'not_like' || validValue(type, value)),
  )
}

export function validateFilter(group: FilterGroup, columns: ColumnMeta[]): boolean {
  const types = new Map(columns.map((column) => [column.name, column.type]))
  return group.items.every((item) =>
    'items' in item
      ? item.items.length >= 2 && item.items.every((child) => validCondition(child, types))
      : validCondition(item, types),
  )
}

// 先用 OR 划分同层的 AND 分支，再排除停用项。否则 A OR B AND C 停用 B 会变成 A AND C。
function fold<T>(
  group: FilterGroup,
  leaf: (condition: FilterCondition) => T,
  combine: (op: LogicalOp, parts: T[]) => T,
): T | undefined {
  const branches: T[] = []
  let terms: T[] = []
  function finishBranch() {
    if (terms.length) branches.push(terms.length === 1 ? terms[0] : combine('and', terms))
    terms = []
  }
  for (const item of group.items) {
    if (item.join === 'or') finishBranch()
    const term = 'items' in item
      ? fold(item, leaf, combine)
      : item.enabled ? leaf(item) : undefined
    if (term !== undefined) terms.push(term)
  }
  finishBranch()
  return branches.length > 1 ? combine('or', branches) : branches[0]
}

function conditionNode({ column, op, values }: FilterCondition): FilterNode {
  if (op === 'is_null' || op === 'is_not_null')
    return { kind: 'is_null', column, negate: op === 'is_not_null' }
  if (op === 'between') return { kind: 'between', column, min: values[0], max: values[1] }
  return { kind: 'compare', column, op, value: op === 'in' || op === 'not_in' ? [...values] : values[0] }
}

export function buildFilter(group: FilterGroup): FilterNode | undefined {
  return fold<FilterNode>(group, conditionNode, (op, parts) => ({ kind: 'logical', op, parts }))
}

// 只用于展示。执行时始终通过 FilterNode 传值，不能把预览文本提交为 WHERE。
export function conditionText({ column, type, op, values }: FilterCondition, compact = false): string {
  const field = compact && /^[a-z_]\w*$/i.test(column) ? column : '`' + column.replaceAll('`', '``') + '`'
  const prefix = field + ' ' + filterOperators[op]
  if (op === 'is_null' || op === 'is_not_null') return prefix
  const numeric = compact && /^(?:tinyint|smallint|mediumint|int|integer|bigint|decimal|numeric|float|double|real)\b/i.test(type)
  const args = values.map((v) => numeric && /^[+-]?\d+(?:\.\d+)?$/.test(v) ? v : "'" + v.replaceAll('\\', '\\\\').replaceAll("'", "''")
    .replaceAll('\n', '\\n').replaceAll('\r', '\\r').replaceAll('\t', '\\t') + "'")
  if (op === 'between') return prefix + ' ' + args.join(' AND ')
  if (op === 'in' || op === 'not_in') return prefix + ' (' + args.join(', ') + ')'
  return prefix + ' ' + args[0]
}

export function conditionSpans(condition: FilterCondition) {
  const text = conditionText(condition, true)
  if (!condition.enabled) return [{ text, color: '' }]
  return highlightSpans(text).map(({ text, kind }, index) => ({
    text,
    color: !index ? '' : kind === 'string' ? 'text-success-text'
      : kind === 'number' ? 'text-warning-text'
      : kind === 'keyword' ? 'text-[var(--syntax-keyword)]'
      : kind === 'op' ? 'text-muted-foreground' : '',
  }))
}

export function filterText(group: FilterGroup): string {
  const expression = fold(group, conditionText, (op, parts) => '(' + parts.join(' ' + op.toUpperCase() + ' ') + ')')
  return expression?.startsWith('(') ? expression.slice(1, -1) : expression ?? ''
}

function without<T extends { join: LogicalOp }>(items: T[], index: number): T[] {
  const next = items.slice()
  const [removed] = next.splice(index, 1)
  // 删除后，原来属于不同 OR 分支的相邻项仍分属两侧。
  if (next[index] && (index === 0 || removed.join === 'or'))
    next[index] = { ...next[index], join: index === 0 ? 'and' : 'or' }
  return next
}

export function removeCondition(group: FilterGroup, id: string): FilterGroup {
  const index = group.items.findIndex((item) => !('items' in item) && item.id === id)
  if (index >= 0) return { items: without(group.items, index) }
  const items = group.items.map((item) => {
    if (!('items' in item)) return item
    const member = item.items.findIndex((child) => child.id === id)
    if (member < 0) return item
    const rest = without(item.items, member)
    return rest.length === 1 ? { ...rest[0], join: item.join } : { ...item, items: rest }
  })
  return { items }
}

export function groupConditions(group: FilterGroup, selected: Set<string>, id: string): FilterGroup {
  if (selected.size < 2) return group
  const start = group.items.findIndex((item) => selected.has(item.id))
  if (start < 0) return group
  const items: FilterCondition[] = []
  for (const item of group.items.slice(start, start + selected.size)) {
    if ('items' in item || !selected.has(item.id)) return group
    items.push(item)
  }
  if (items.length !== selected.size) return group
  const join = items[0].join
  items[0] = { ...items[0], join: 'and' }
  const result = group.items.slice()
  result.splice(start, items.length, { id, join, items })
  return { items: result }
}

export function ungroupConditions(group: FilterGroup, id: string): FilterGroup {
  return {
    items: group.items.flatMap((item) => {
      if (item.id !== id || !('items' in item)) return [item]
      return [{ ...item.items[0], join: item.join }, ...item.items.slice(1)]
    }),
  }
}

/** 双引号或单引号包住的值可以包含分隔符，成对引号表示引号本身。 */
export function parseFilterValues(text: string): string[] | null {
  const values: string[] = []
  const delimiter = /[,，\t\r\n]/
  let i = 0
  while (i < text.length) {
    while (text[i] === ' ') i++
    let value = ''
    if (text[i] === '"' || text[i] === "'") {
      const quote = text[i++]
      for (;;) {
        if (i === text.length) return null
        const char = text[i++]
        if (char === quote) {
          if (text[i] !== quote) break
          i++
        }
        value += char
      }
      while (text[i] === ' ') i++
      if (i < text.length && !delimiter.test(text[i])) return null
    } else {
      const start = i
      while (i < text.length && !delimiter.test(text[i])) i++
      value = text.slice(start, i).trim()
      if (!value) return null
    }
    values.push(value)
    const separator = text[i++]
    if (separator === '\r' && text[i] === '\n') i++
    if (i === text.length && separator !== '\n' && separator !== '\r') return null
  }
  return values
}
