/** Only a successful request may replace the rows and the scope used by paging and export. */
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { errorMessage, isQueryCancelled } from '@/lib/errors'
import { uuid } from '@/lib/id'
import { useQueryLease } from '@/lib/queryLease'
import { useSettingsStore } from '@/stores/settings'
import { cancelQuery, executeQuery, type QueryParams, type QueryResult, type SortTerm } from '@/api/query'

type QueryScope = Pick<QueryParams, 'filter' | 'where' | 'order'>

export interface TableQueryParams extends QueryScope {
  connectionId: string
  schema: string
  table: string
  primaryKey?: string
  primaryKeys?: string[]
}

export function tableOrder(order: SortTerm[], primaryKeys: string[]): SortTerm[] {
  const terms = order.map(term => ({ ...term }))
  for (const column of primaryKeys) {
    if (!terms.some(term => term.column === column)) {
      terms.push({ column, dir: terms[0]?.dir ?? 'asc' })
    }
  }
  return terms
}

export function useTableQuery(params: () => TableQueryParams) {
  // The presence lease of this tab's read queries: the query_id renews
  // while the owning tab lives, and the server reaps the query when
  // renewals stop.
  const lease = useQueryLease()
  // The page size changes with a new query. Paging must retain the original
  // limit or its next offset can skip or repeat rows.
  const settings = useSettingsStore()
  // Shallow on purpose: the result is replaced whole and only read for
  // rendering — deep reactivity would proxy every cell (1000 rows × N
  // columns of interception overhead and GC pressure).
  const result = shallowRef<QueryResult | null>(null)
  const successful = shallowRef<QueryParams>()
  let retryLast: (() => Promise<void>) | undefined
  const loading = ref(false)
  const error = ref('')
  const cancelled = ref(false)
  const elapsedMs = ref(0)
  /** The current page, 1-based. A page is a position window: page N
   *  addresses rows [(N−1)·size, N·size) under the effective order —
   *  that stability is why the PK tiebreaker stays. */
  const page = ref(1)
  /** Forward is possible when the server's LIMIT+1 probe saw another
   *  row (falling back to page-fullness for callers without has_more). */
  const hasNext = computed(() => {
    const current = result.value
    if (!current) return false
    if (typeof current.has_more === 'boolean') return current.has_more
    return current.rows.length >= (successful.value?.page.limit ?? settings.pageSize)
  })
  /** Bumped when a replace completes — coordinates into the old rows
   *  (focus, selection) are stale from there on; appends keep them. */
  const pageEpoch = ref(0)
  // Bumped only by a requery (new filter/sort); the grid snaps back to
  // the top-left on this signal, not on dataEpoch — a refetch keeps
  // the scroll.
  const scrollEpoch = ref(0)
  // The in-flight id lets the stop button abort the exact query
  // (query.cancel); empty while idle.
  const queryId = ref('')
  // Reset at each query leg's start: a past cancel must not disable
  // the next Stop.
  const cancelRequested = ref(false)
  let timerId: ReturnType<typeof setInterval> | undefined

  function startElapsed(): void {
    stopElapsed() // a superseded load leaves the old interval running
    elapsedMs.value = 0
    const startedAt = performance.now()
    timerId = setInterval(() => {
      elapsedMs.value = performance.now() - startedAt
    }, 100)
  }

  function stopElapsed(): void {
    if (timerId !== undefined) clearInterval(timerId)
    timerId = undefined
  }

  onBeforeUnmount(() => {
    void cancelLoad()
    stopElapsed()
    queryId.value = ''
    retryLast = undefined
  })

  async function cancelLoad(): Promise<void> {
    if (cancelRequested.value) return
    if (!queryId.value) return
    cancelRequested.value = true
    // Best effort: the exec call itself resolves the UI either way.
    await cancelQuery(queryId.value).catch(() => {})
  }

  // Keep the exact failed request for retry, even if the user edits the draft later.

  async function run(request: QueryParams, requery: boolean, applied?: () => void, afterWrite = false): Promise<void> {
    const runId = uuid()
    // A load that supersedes an in-flight one abandons its result
    // wholesale — cancel the old id best-effort so the server does not
    // keep running a query nobody will read.
    const supersededId = queryId.value
    if (supersededId) {
      void cancelQuery(supersededId).catch(() => {})
    }
    retryLast = undefined
    loading.value = true
    error.value = ''
    cancelled.value = false
    cancelRequested.value = false
    queryId.value = runId
    startElapsed()
    try {
      const data = await lease.run(runId, () => executeQuery({ ...request, query_id: runId }))
      if (queryId.value !== runId) return
      if (cancelRequested.value) {
        cancelled.value = true
        return
      }
      successful.value = request
      result.value = data
      const offset = request.page.mode === 'last' ? data.page.offset : request.page.offset
      page.value = Math.floor(offset / request.page.limit) + 1
      applied?.()
      pageEpoch.value++
      if (requery) scrollEpoch.value++
    } catch (e) {
      if (queryId.value !== runId) return
      // User-initiated abort is not a failure — a quiet state, not the
      // red error panel. The server-confirmed code covers the aborts
      // the local flag never saw (an external cancel).
      if (cancelRequested.value || isQueryCancelled(e)) {
        cancelled.value = true
      } else {
        error.value = errorMessage(e)
      }
    } finally {
      if (queryId.value === runId) {
        if (cancelled.value || error.value) {
          retryLast = () => run(request, requery, applied, afterWrite)
          // A committed write invalidates the previous rows even if the reload failed.
          if (afterWrite || !result.value) {
            result.value = null
            successful.value = undefined
            pageEpoch.value++
          }
        }
        stopElapsed()
        queryId.value = ''
        loading.value = false
      }
    }
  }

  function load(scope?: QueryScope, applied?: () => void): Promise<void> {
    const spec = params()
    const { where, filter, order } = scope ?? spec
    const keys = spec.primaryKeys ?? (spec.primaryKey ? [spec.primaryKey] : [])
    const terms = tableOrder(order ?? [], keys)
    return run({
      conn_id: spec.connectionId,
      schema: spec.schema,
      table: spec.table,
      ...(filter ? { filter } : where ? { where } : {}),
      order: terms.length ? terms : undefined,
      page: { offset: 0, limit: settings.pageSize },
    }, true, applied)
  }

  async function fetchPage(target: number, last = false, afterWrite = false): Promise<void> {
    const scope = successful.value
    if (loading.value || !scope) return
    const limit = scope.page.limit
    const nextPage: QueryParams['page'] = { offset: (target - 1) * limit, limit }
    if (last) nextPage.mode = 'last'
    await run({ ...scope, page: nextPage }, false, undefined, afterWrite)
  }

  function gotoPage(target: number): void {
    const bounded = Math.max(1, target)
    if (bounded !== page.value) void fetchPage(bounded)
  }

  function gotoLastPage(): void {
    void fetchPage(1, true)
  }

  function refresh(afterWrite = false): Promise<void> {
    return fetchPage(page.value, false, afterWrite)
  }

  function retry(): void {
    if (!loading.value) void retryLast?.()
  }

  /** Replace the current page's rows in place after a committed write
   *  without re-querying the server. Keeps has_more, page, and scroll
   *  position intact; bumpEpoch clears stale row coordinates after deletions. */
  function patchRows(updater: (rows: unknown[][]) => unknown[][], bumpEpoch = false): void {
    const current = result.value
    if (!current) return
    result.value = { ...current, rows: updater(current.rows) }
    if (bumpEpoch) pageEpoch.value++
  }

  return {
    result,
    loading,
    error,
    cancelled,
    elapsedMs,
    page,
    hasNext,
    pageEpoch,
    scrollEpoch,
    successful,
    retry,
    load,
    gotoPage,
    gotoLastPage,
    cancelLoad,
    refresh,
    patchRows,
  }
}
