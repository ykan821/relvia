import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { ColumnMeta } from '@/api/metadata'
import type { SortTerm } from '@/api/query'
import { useTableFilters } from './useTableFilters'
import type { FilterGroup } from './visualFilter'

vi.mock('@/lib/errors', () => ({ errorMessage: String, isQueryCancelled: () => false }))
vi.mock('@/api/query', () => ({ cancelQuery: vi.fn(), executeQuery: vi.fn() }))

const columns: ColumnMeta[] = ['total', 'id'].map(name => ({
  name, type: 'bigint', nullable: false, comment: '', is_primary: name === 'id',
}))
const range: FilterGroup = {
  items: [
    { id: 'a', column: 'total', type: 'bigint', op: 'ge', values: ['100'], enabled: true, join: 'and' },
    { id: 'b', column: 'total', type: 'bigint', op: 'lt', values: ['500'], enabled: false, join: 'and' },
  ],
}
const order: SortTerm[] = [{ column: 'id', dir: 'asc' }]

function open() {
  return useTableFilters(ref(columns), ref(''), ref<SortTerm[]>([]))
}

describe('table filter drafts', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    let stored = ''
    vi.stubGlobal('localStorage', {
      getItem: () => stored,
      setItem: (_key: string, value: string) => { stored = value },
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('remembers manual mode changes across restarts without changing other tabs or persisting inputs', () => {
    const a = open()
    const b = open()
    a.switchMode('sql')
    a.whereText.value = 'id = 391'
    a.prepare().accept()
    b.setGroup(range)
    expect(b.mode.value).toBe('visual')
    expect(open().mode.value).toBe('sql')
    setActivePinia(createPinia())
    const reopened = open()
    expect(reopened.mode.value).toBe('sql')
    expect(reopened.whereText.value).toBe('')
    expect(reopened.recent.value).toEqual([])
    expect(localStorage.getItem('relvia.settings')).not.toContain('391')
    reopened.switchMode('visual')
    b.inject('id = 3')
    expect(open().mode.value).toBe('visual')
  })

  it('keeps both sorts, excludes disabled conditions and restores them when reverting a visual draft', () => {
    const filters = open()
    filters.setGroup(range)
    filters.setOrder(order)
    const request = filters.prepare()
    expect(request.scope).toEqual({ filter: { kind: 'compare', op: 'ge', column: 'total', value: '100' }, order })
    request.accept()
    filters.setGroup({ items: [] })
    filters.switchMode('sql')
    filters.whereText.value = 'WHERE id = 7 ORDER BY total DESC'
    const sql = filters.prepare()
    expect(sql.scope).toEqual({ where: 'id = 7', order: [{ column: 'total', dir: 'desc' }] })
    expect(filters.recent.value).toEqual([])
    sql.accept()
    expect(filters.whereText.value).toBe('id = 7')
    expect(filters.appliedFields.value).toEqual([])
    filters.switchMode('visual')
    filters.reset()
    expect(filters.visual.value).toMatchObject({ group: range, order })
    expect(filters.pending.value).toBe(true)
    expect(filters.recent.value).toEqual(['id = 7'])
    expect(filters.applied.value?.mode).toBe('sql')
  })

  it('edits inline order as a draft without changing the current result or the visual order', () => {
    const filters = open()
    filters.setOrder(order)
    filters.switchMode('sql')
    filters.whereText.value = 'id = 7 ORDER BY total DESC, id'
    filters.prepare().accept()
    filters.whereText.value = 'id = 8 ORDER BY id DESC, total'
    const terms = filters.current.value.draft.order
    filters.setOrder([terms[1], { ...terms[0], dir: 'asc' }])
    expect(filters.whereText.value).toBe('id = 8')
    expect(filters.sql.value.order).toEqual([{ column: 'total', dir: 'asc' }, ...order])
    expect(filters.applied.value).toMatchObject({ text: 'id = 7', order: [{ column: 'total', dir: 'desc' }, ...order] })
    expect(filters.visual.value.order).toEqual(order)
    filters.reset()
    expect(filters.sql.value).toEqual(filters.applied.value)
  })

  it('does not resurrect inline sorting after a shortcut or overwrite a later draft', () => {
    const filters = open()
    filters.switchMode('sql')
    filters.whereText.value = 'id = 7 ORDER BY total DESC'
    filters.prepare().accept()
    filters.prepare(order).accept()
    expect(filters.prepare().scope).toEqual({ where: 'id = 7', order })
    filters.whereText.value = 'id = 8 ORDER BY total DESC'
    const quick = filters.prepare([])
    expect(quick.scope).toEqual({ where: 'id = 7', order: [] })
    quick.accept()
    expect(filters.whereText.value).toBe('id = 8 ORDER BY total DESC')
    filters.reset()
    expect(filters.prepare().scope).toEqual({ where: 'id = 7', order: [] })
    expect(filters.recent.value).toEqual(['id = 7'])
  })

  it('does not let a slow query replace newer text or change the active mode', () => {
    const filters = open()
    filters.switchMode('sql')
    filters.whereText.value = 'id = 1'
    const slow = filters.prepare()
    filters.whereText.value = 'id = 2'
    filters.switchMode('visual')
    slow.accept()
    expect(filters.whereText.value).toBe('id = 2')
    expect(filters.mode.value).toBe('visual')
    expect(filters.recent.value).toEqual(['id = 1'])
  })

  it('keeps the last ten distinct successful SQL conditions, ignoring empty filters', () => {
    const filters = open()
    filters.switchMode('sql')
    for (let i = 0; i < 11; i++) {
      filters.whereText.value = 'id = ' + i
      filters.prepare().accept()
    }
    filters.whereText.value = 'id = 4 ORDER BY total'
    filters.prepare().accept()
    filters.whereText.value = 'ORDER BY id'
    filters.prepare().accept()
    expect(filters.recent.value).toHaveLength(10)
    expect(filters.recent.value.slice(0, 2)).toEqual(['id = 4', 'id = 10'])
    expect(filters.recent.value).not.toContain('id = 0')
  })
})
