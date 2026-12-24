import { describe, expect, it } from 'vitest'
import type { ColumnMeta } from '@/api/metadata'
import {
  buildFilter, filterText, groupConditions, parseFilterValues, removeCondition,
  ungroupConditions, validateFilter, type FilterCondition,
} from './visualFilter'

const paid: FilterCondition = {
  id: 'a', column: 'status', type: 'varchar(24)', op: 'eq', values: ['paid'], join: 'and', enabled: true,
}
const low: FilterCondition = {
  ...paid, id: 'b', column: 'total', type: 'decimal(24,2)', op: 'lt', values: ['100'],
}
const high: FilterCondition = { ...low, id: 'c', op: 'ge', values: ['500'], join: 'or' }

describe('Visual filter expressions', () => {
  it('applies AND before OR until the user groups the two comparisons on total', () => {
    const original = { items: [paid, low, high] }
    const grouped = groupConditions(original, new Set(['b', 'c']), 'g')
    expect(filterText(original)).toBe("(`status` = 'paid' AND `total` < '100') OR `total` >= '500'")
    expect(filterText(grouped)).toBe("`status` = 'paid' AND (`total` < '100' OR `total` >= '500')")
    expect(filterText(removeCondition(original, 'b'))).toBe("`status` = 'paid' OR `total` >= '500'")
    expect(filterText(removeCondition(grouped, 'b'))).toBe("`status` = 'paid' AND `total` >= '500'")
    expect(buildFilter(grouped)).toEqual({
      kind: 'logical', op: 'and', parts: [
        { kind: 'compare', column: 'status', op: 'eq', value: 'paid' },
        { kind: 'logical', op: 'or', parts: [
          { kind: 'compare', column: 'total', op: 'lt', value: '100' },
          { kind: 'compare', column: 'total', op: 'ge', value: '500' },
        ] },
      ],
    })
    expect(ungroupConditions(grouped, 'g')).toEqual(original)
  })

  it('keeps the OR branch when removing its first term unless explicit grouping changes the scope', () => {
    const right: FilterCondition = { ...low, join: 'or' }
    const last: FilterCondition = { ...high, join: 'and' }
    const original = { items: [paid, right, last] }
    const disabled = { items: [paid, { ...right, enabled: false }, last] }
    const grouped = groupConditions(original, new Set(['a', 'b']), 'g')
    expect(filterText(disabled)).toBe("`status` = 'paid' OR `total` >= '500'")
    expect(buildFilter(removeCondition(original, 'b'))).toEqual(buildFilter(disabled))
    expect(removeCondition(grouped, 'b')).toEqual({ items: [paid, last] })
    expect(buildFilter(groupConditions(disabled, new Set(['a', 'b']), 'g'))).toEqual(buildFilter({ items: [paid, last] }))
    const atEnd = groupConditions(original, new Set(['b', 'c']), 'h')
    expect(ungroupConditions(atEnd, 'h')).toEqual(original)
  })

  it('rejects nested groups and selections that skip a disabled condition', () => {
    const original = { items: [paid, { ...low, enabled: false }, high] }
    expect(groupConditions(original, new Set(['a', 'c']), 'g')).toBe(original)
    const grouped = groupConditions(original, new Set(['b', 'c']), 'g')
    expect(groupConditions(grouped, new Set(['a', 'g']), 'h')).toBe(grouped)
    expect(groupConditions(grouped, new Set(['a', 'b']), 'h')).toBe(grouped)
  })

  it('drops empty groups from the request and leaves disabled draft rows intact', () => {
    const inactive = [low, high].map((item) => ({ ...item, enabled: false }))
    const grouped = groupConditions({ items: [paid, ...inactive] }, new Set(['b', 'c']), 'g')
    expect(buildFilter(grouped)).toEqual(buildFilter({ items: [paid] }))
    const remaining = removeCondition(grouped, 'a')
    expect(filterText(remaining)).toBe('')
    expect(buildFilter(remaining)).toBeUndefined()
    expect(ungroupConditions(remaining, 'g').items).toEqual(inactive)
  })

  it('uses row identities to delete just one of two identical conditions', () => {
    const copy = { ...paid, id: 'copy' }
    expect(removeCondition({ items: [paid, copy] }, 'a').items).toEqual([copy])
  })
})

function valid(item: FilterCondition, type = item.type): boolean {
  const column: ColumnMeta = { name: item.column, type, nullable: true, is_primary: false, comment: '' }
  return validateFilter({ items: [item] }, [column])
}

describe('Visual filter values', () => {
  it('keeps exact decimal bounds and large unsigned integers as strings', () => {
    const bounds = ['00000000000000000001.00', '9007199254740993.20']
    const range: FilterCondition = { ...low, op: 'between', values: bounds }
    expect(valid(range)).toBe(true)
    expect(buildFilter({ items: [range] })).toEqual({ kind: 'between', column: 'total', min: bounds[0], max: bounds[1] })
    expect(valid({ ...range, values: ['0'] })).toBe(false)
    expect(valid({ ...range, values: ['', '0'] })).toBe(false)
    const big = { ...low, type: 'bigint unsigned', values: ['18446744073709551615'] }
    expect(valid(big)).toBe(true)
    expect(buildFilter({ items: [big] })).toMatchObject({ value: '18446744073709551615' })
    expect(valid({ ...big, values: ['-1'] })).toBe(false)
    expect(valid({ ...big, values: ['1.5'] })).toBe(false)
  })

  it('distinguishes missing input, an empty string, and a null predicate', () => {
    expect(valid({ ...paid, values: [] })).toBe(false)
    expect(valid({ ...paid, values: [''] })).toBe(true)
    const present: FilterCondition = { ...paid, op: 'is_not_null', values: [] }
    expect(valid(present)).toBe(true)
    expect(valid({ ...present, values: ['paid'] })).toBe(false)
    expect(buildFilter({ items: [present] })).toEqual({ kind: 'is_null', column: 'status', negate: true })
  })

  it('blocks execution after a column disappears or changes type, even for an inactive condition', () => {
    expect(validateFilter({ items: [paid] }, [])).toBe(false)
    expect(valid({ ...paid, enabled: false }, 'int')).toBe(false)
    expect(valid({ ...paid, type: 'date', values: ['2025-02-29'] })).toBe(false)
  })

  it('parses pasted lists without splitting quoted values or dropping missing entries', () => {
    const values = parseFilterValues("'O''Brien',\"a,b\"\t\"line\nbreak\"，\"a\"\"b\"\r\n''\r\n")
    expect(values).toEqual(["O'Brien", 'a,b', 'line\nbreak', 'a"b', ''])
    for (const input of ['a,', 'a,,b', '"open', '"a"b', 'a,   ']) expect(parseFilterValues(input)).toBeNull()
    const item: FilterCondition = { ...paid, op: 'not_in', values: values ?? [] }
    expect(valid(item)).toBe(true)
    expect(valid({ ...item, values: [] })).toBe(false)
    expect(buildFilter({ items: [item] })).toMatchObject({ op: 'not_in', value: values })
  })

  it('escapes identifiers and patterns only in the preview', () => {
    const item: FilterCondition = { ...paid, column: 'order` by', op: 'like', values: ["O'Brien\\_%"] }
    expect(filterText({ items: [item] })).toBe("`order`` by` LIKE 'O''Brien\\\\_%'")
    expect(buildFilter({ items: [item] })).toMatchObject({ column: 'order` by', value: "O'Brien\\_%" })
  })
})
