import { describe, expect, it } from 'vitest'
import type { ColumnMeta } from '@/api/metadata'
import { formatTableSql, parseTableSql } from './tableSql'

const columns: ColumnMeta[] = ['id', 'price', '1', 'Order', 'a,b', 'a`b', '创建时间'].map((name) => ({
  name, type: 'int', nullable: false, is_primary: name === 'id', comment: '',
}))

describe('parseTableSql', () => {
  it('distinguishes an empty filter from an incomplete WHERE', () => {
    expect(parseTableSql('\n  ', columns)).toEqual({ where: '' })
    expect(parseTableSql(' WHERE ', columns).error).toEqual({ key: 'filter.sqlIncomplete', position: 2 })
    expect(parseTableSql('order by ID', columns)).toEqual({
      where: '', order: [{ column: 'id', dir: 'asc' }], orderStart: 0,
    })
  })

  it('preserves inner ordering and extracts only the outer column list', () => {
    const body = [
      'id IN (SELECT id FROM items ORDER BY id LIMIT 1)',
      "AND note = 'ORDER BY price' /* ORDER BY id */",
    ].join('\n')
    const text = ' WhErE ' + body + '\noRdeR /* outer */ by PRICE desc, 创建时间'
    expect(parseTableSql(text, columns)).toEqual({
      where: body,
      orderStart: text.indexOf('oRdeR'),
      order: [{ column: 'price', dir: 'desc' }, { column: '创建时间', dir: 'asc' }],
    })
  })

  it('recognizes backtick escapes and punctuation inside column names', () => {
    const text = 'ORDER BY `a``b`, `a,b` ASC, `Order` DESC, `1`'
    expect(parseTableSql(text, columns).order).toEqual([
      { column: 'a`b', dir: 'asc' }, { column: 'a,b', dir: 'asc' },
      { column: 'Order', dir: 'desc' }, { column: '1', dir: 'asc' },
    ])
  })

  it.each([
    "note = 'don''t ORDER BY x' AND id = 3",
    'note = "a\\" ORDER BY id" AND id = 2',
    "note = 'a\\' ORDER BY x; ('",
    'id = 1--2',
    'id = 1 -- ORDER BY price \nAND price > 0',
    'id = 1 # ORDER BY id\nOR id = 2',
    'ROW_NUMBER() OVER (PARTITION BY id ORDER BY price) > 0',
    'JSON_EXTRACT(payload, "$.name") IS NOT NULL',
    "INSERT(name, 1, 3, 'x') = 'abc'",
    'items.order = 2',
  ])('keeps the SQL condition intact for %s', (body) => {
    expect(parseTableSql(body, columns)).toEqual({ where: body })
  })

  it.each([
    'id > 0 ORDER',
    'ORDER BY',
    'ORDER BY price,',
    'ORDER BY id, ID DESC',
    'ORDER BY id, missing',
    'ORDER BY price DOWN',
    'ORDER BY price DESC ORDER BY id',
    'ORDER BY price, COALESCE(id, 0)',
    'ORDER BY (price)',
    'ORDER BY 1',
    'ORDER BY price ASC LIMIT 10',
    'ORDER BY price, id + 1',
  ])('rejects the entire sort without dropping text for %s', (text) => {
    const parsed = parseTableSql(text, columns)
    expect(parsed.where).toBe(text)
    expect(parsed.order).toBeUndefined()
    expect(parsed.error?.key).toBe('filter.sqlOrder')
  })

  it('locates a duplicate column in the original text', () => {
    const text = '  WHERE id = 2\n ORDER BY id, `id` DESC'
    expect(parseTableSql(text, columns).error?.position).toBe(text.indexOf('`id`') + 1)
  })

  it.each([
    'WHERE ORDER BY id', 'WHERE /* empty */', 'WHERE ()', 'id IN ()',
    'id = ORDER BY id', 'price > 1 AND', 'price BETWEEN 1', "name = 'abc",
    'id = 1)', '(id = 2', 'id = 1 /*', 'ORDER BY `id',
  ])('detects an unfinished draft for %s', (text) => {
    expect(parseTableSql(text, columns).error?.key).toBe('filter.sqlIncomplete')
  })

  it.each([
    'SELECT * FROM items', 'id = 1 LIMIT 1', 'id = 1; SELECT 2',
    'id = 1 /*! ORDER BY price */', 'id > 0 GROUP BY id',
  ])('rejects a statement or additional clause for %s', (text) => {
    expect(parseTableSql(text, columns).error?.key).toBe('filter.sqlClause')
  })

  it.each(['id = 1 -- end\n', 'id = 1 # end\nORDER BY price'])(
    'rejects a line comment that could swallow the appended query for %s',
    (text) => {
      expect(parseTableSql(text, columns).error).toEqual({ key: 'filter.sqlComment', position: 8 })
    },
  )
})

describe('formatTableSql', () => {
  it('separates outer predicates while preserving BETWEEN and literal content', () => {
    const text = "WHERE price BETWEEN 1 AND 10 AND (id = 2 OR id = 4) OR note = 'a AND b' ORDER BY id"
    const formatted = "WHERE price BETWEEN 1 AND 10\nAND (id = 2 OR id = 4)\nOR note = 'a AND b'\nORDER BY id"
    expect(formatTableSql(text)).toBe(formatted)
    expect(formatTableSql(formatted)).toBe(formatted)
  })

  it.each([
    'id = 1 -- keep\nAND price > 1',
    'id = 1 /* keep */ AND price > 1',
    'CASE WHEN id = 2 OR id = 3 THEN 1 END AND price > 4',
    "id = 1 AND note = 'unfinished",
  ])('leaves an ambiguous layout unchanged for %s', (text) => {
    expect(formatTableSql(text)).toBe(text)
  })
})
