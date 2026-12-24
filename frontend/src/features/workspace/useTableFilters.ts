import { computed, shallowRef, ref, type Ref } from 'vue'
import type { ColumnMeta } from '@/api/metadata'
import type { QueryParams, SortTerm } from '@/api/query'
import { useSettingsStore, type FilterMode } from '@/stores/settings'
import { buildFilter, emptyGroup, filterText, validateFilter, type FilterGroup } from './visualFilter'
import { parseTableSql } from './tableSql'
import { tableOrder } from './useTableQuery'

type VisualDraft = { mode: 'visual'; group: FilterGroup; order: SortTerm[] }
type SqlDraft = { mode: 'sql'; text: string; order: SortTerm[] }
type FilterDraft = VisualDraft | SqlDraft
type Scope = Pick<QueryParams, 'where' | 'filter' | 'order'>
type Issue = { key: string; position?: number }

function equal(a: FilterDraft, b: FilterDraft): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function identifier(name: string): string {
  return '`' + name.replaceAll('`', '``') + '`'
}

function orderText(terms: SortTerm[]): string {
  return terms.map(({ column, dir }) => identifier(column) + ' ' + dir.toUpperCase()).join(', ')
}

/** The input can keep an inline order until the user commits the panel or a query succeeds. */
function resolve(draft: FilterDraft, columns: ColumnMeta[]): {
  draft: FilterDraft
  scope: Scope
  issue?: Issue
} {
  let scope: Scope
  if (draft.mode === 'sql') {
    const parsed = parseTableSql(draft.text, columns)
    if (parsed.error) return { draft, scope: {}, issue: parsed.error }
    if (parsed.order) draft = { mode: 'sql', text: parsed.where, order: parsed.order }
    scope = { where: parsed.where, order: draft.order }
  } else {
    if (!validateFilter(draft.group, columns)) {
      return { draft, scope: {}, issue: { key: 'filter.checkValues' } }
    }
    scope = { filter: buildFilter(draft.group), order: draft.order }
  }
  const names = new Set(columns.map(column => column.name))
  for (const term of draft.order) {
    if (!names.delete(term.column)) return { draft, scope, issue: { key: 'filter.checkSort' } }
  }
  return { draft, scope }
}

export function useTableFilters(
  columns: Ref<ColumnMeta[]>,
  whereText: Ref<string>,
  orderTerms: Ref<SortTerm[]>,
) {
  const settings = useSettingsStore()
  const mode = ref<FilterMode>(settings.filterMode)
  const visual = shallowRef<VisualDraft>({ mode: 'visual', group: emptyGroup(), order: [] })
  const sql = computed<SqlDraft>(() => ({ mode: 'sql', text: whereText.value, order: orderTerms.value }))
  const draft = computed(() => mode.value === 'visual' ? visual.value : sql.value)
  const recent = shallowRef<string[]>([])
  const applied = shallowRef<FilterDraft>()
  const saved = shallowRef({ visual: visual.value, sql: sql.value })
  const current = computed(() => resolve(draft.value, columns.value))
  const dirty = computed(() => !equal(draft.value, saved.value[mode.value]))
  const pending = computed(() => dirty.value || (applied.value && applied.value.mode !== mode.value))
  const fieldNames = computed(() => [...new Set(visual.value.group.items.flatMap(item =>
    'items' in item ? item.items.map(child => child.column) : item.column))])
  const appliedFields = computed(() => {
    const active = applied.value
    if (active?.mode !== 'visual') return []
    const items = active.group.items.flatMap(item => 'items' in item ? item.items : [item])
    return [...new Set(items.filter(item => item.enabled).map(item => item.column))]
  })

  function switchMode(value: string): void {
    if (value !== 'sql' && value !== 'visual') return
    mode.value = value
    settings.setFilterMode(value)
  }

  function replace(next: FilterDraft): void {
    if (next.mode === 'visual') visual.value = next
    else {
      whereText.value = next.text
      orderTerms.value = next.order
    }
  }

  function setGroup(group: FilterGroup): void {
    visual.value = { ...visual.value, group }
    mode.value = 'visual'
  }

  function setOrder(order: SortTerm[]): void {
    replace({ ...current.value.draft, order })
  }

  function inject(text: string): void {
    mode.value = 'sql'
    replace({ mode: 'sql', text, order: [] })
  }

  function reset(): void {
    replace(saved.value[mode.value])
  }

  // Success belongs to the submitting mode, even after navigation or a later edit.
  // A quick sort reuses the grid's filters and never submits the input under the caret.
  function prepare(quickOrder?: SortTerm[]) {
    const source: FilterDraft = quickOrder && applied.value
      ? { ...applied.value, order: quickOrder }
      : draft.value
    const { scope, issue, draft: normalized } = resolve(source, columns.value)
    const previous = quickOrder ? saved.value[source.mode] : source
    function accept(): void {
      const live = source.mode === 'sql' ? sql.value : visual.value
      if (equal(live, previous)) replace(normalized)
      if (!quickOrder && normalized.mode === 'sql' && scope.where) {
        recent.value = [scope.where, ...recent.value.filter(item => item !== scope.where)].slice(0, 10)
      }
      saved.value = { ...saved.value, [source.mode]: normalized }
      applied.value = normalized
    }
    return { scope, issue, accept }
  }

  function summary(value: FilterDraft): string {
    const condition = value.mode === 'visual' ? filterText(value.group) : value.text
    const order = orderText(value.order)
    return [condition, order ? 'ORDER BY ' + order : ''].filter(Boolean).join('\n')
  }

  function preview(value: FilterDraft, schema: string, table: string, unfiltered: string): string | Issue {
    const resolved = resolve(value, columns.value)
    if (resolved.issue) return resolved.issue
    const { scope } = resolved
    const condition = value.mode === 'visual' ? filterText(value.group) : scope.where
    const keys = columns.value.filter(column => column.is_primary).map(column => column.name)
    const order = orderText(tableOrder(scope.order ?? [], keys))
    return [
      !condition ? unfiltered : '',
      'SELECT * FROM ' + identifier(schema) + '.' + identifier(table),
      condition ? 'WHERE ' + condition : '',
      order ? 'ORDER BY ' + order : '',
      'LIMIT ' + settings.pageSize,
    ].filter(Boolean).join('\n')
  }

  return {
    mode, visual, sql, whereText, recent, applied, current, dirty, pending, fieldNames,
    appliedFields, switchMode, setGroup, setOrder, inject, reset, prepare, preview, summary,
  }
}
