/** Query API and shared wire types (mirror of the Go query service,
 *  spec-api shapes). */

import { RpcError, rpc, type RpcOptions } from '@/api/rpc'

export interface ResultColumn {
  name: string
  type: string
  nullable: boolean
}

export interface Page {
  offset: number
  limit: number
  /** The wire's paging contract (domain/query.go): "last" = the server
   *  counts first, then fetches ceil(total/limit) offset, total riding
   *  the same response. */
  mode?: 'last'
}

export interface QueryResult {
  columns: ResultColumn[]
  rows: unknown[][]
  total?: number
  page: Page
  elapsed_ms: number
  /** The exact statement the server executed. */
  sql?: string
  /** Free-SQL results stop at the row cap; the statement had more. */
  truncated?: boolean
  /** True when another page exists beyond this bounded page (LIMIT+1 probe). */
  has_more?: boolean
}

export interface Cursor {
  columns: string[]
  values: unknown[]
}

/** Structured filter AST — the typed alternative to raw WHERE text.
 *  Discriminated on `kind`, mirroring the Go domain decoder. */
export type FilterValue = string | number | boolean | null

export type LogicalOp = 'and' | 'or'

export type CompareOp =
  | 'eq'
  | 'ne'
  | 'gt'
  | 'ge'
  | 'lt'
  | 'le'
  | 'like'
  | 'not_like'
  | 'in'
  | 'not_in'

export interface LogicalFilter {
  kind: 'logical'
  op: LogicalOp
  parts: FilterNode[]
}

export interface CompareFilter {
  kind: 'compare'
  column: string
  op: CompareOp
  /** Scalar for most operators; array for in / not_in. */
  value: FilterValue | FilterValue[]
}

export interface IsNullFilter {
  kind: 'is_null'
  column: string
  negate: boolean
}

export interface BetweenFilter {
  kind: 'between'
  column: string
  min: FilterValue
  max: FilterValue
}

export type FilterNode = LogicalFilter | CompareFilter | IsNullFilter | BetweenFilter

export interface SortTerm {
  column: string
  dir: 'asc' | 'desc'
}

export interface QueryParams {
  conn_id: string
  schema: string
  table: string
  /** Explicit column projection; omitted = all columns. */
  columns?: string[]
  /** Raw WHERE text, spliced verbatim server-side. */
  where?: string
  filter?: FilterNode
  order?: SortTerm[]
  /** Keyset position: continues after the last delivered row. */
  cursor?: Cursor
  page: Page
  query_id?: string
  include_total?: boolean
}

// ---- Edit buffer submission (spec-api: one transaction per change set) ----

export interface CellChange {
  column: string
  value: unknown
}

export interface RowUpdate {
  key_values: unknown[]
  sets: CellChange[]
}

export interface RowDelete {
  key_values: unknown[]
}

export interface RowInsert {
  values: CellChange[]
}

export interface ApplyResult {
  updated_rows: number
  deleted_rows: number
  inserted_rows: number
  /** Server-assigned key per insert (auto-increment); 0/absent when
   *  the driver could not read one (natural-key inserts). */
  inserted_keys?: unknown[]
  /** Post-commit encoded rows aligned with updates; null if the row vanished. */
  updated_data?: (unknown[] | null)[]
  /** Post-commit encoded rows aligned with inserts; null if key could not be resolved. */
  inserted_data?: (unknown[] | null)[]
}

export interface ApplyChangesParams {
  conn_id: string
  query_id?: string
  schema: string
  table: string
  key_columns: string[]
  batch_id?: string
  updates?: RowUpdate[]
  deletes?: RowDelete[]
  inserts?: RowInsert[]
}

export function executeQuery(params: QueryParams): Promise<QueryResult> {
  // No wall-clock cap: the lease reaper owns orphan reclaim and Stop
  // owns the abort, so a client timer would only kill a query the
  // user is still waiting on.
  return cancelOnTimeout(params.query_id, () =>
    rpc<QueryResult>('query.exec', params, { timeoutMs: null }),
  )
}

/** Commit one edit-buffer change set as a single transaction. */
export function applyChanges(
  params: ApplyChangesParams,
  options?: RpcOptions,
): Promise<ApplyResult> {
  return cancelOnTimeout(params.query_id, () =>
    rpc<ApplyResult>('query.apply_changes', params, options),
  )
}

/** Run one free-form statement (the SQL editor channel); the schema is
 *  the statement's current database. No wall-clock cap — see
 *  executeQuery. */
export function execSql(params: {
  conn_id: string
  schema?: string
  sql: string
  query_id?: string
}): Promise<QueryResult> {
  return cancelOnTimeout(params.query_id, () =>
    rpc<QueryResult>('query.exec_sql', params, { timeoutMs: null }),
  )
}

/** Abort an in-flight query (no-op when it already finished). A short
 *  cap: a hung cancel must never hold the Stop button for the full
 *  default timeout — the call is idempotent, a failed one can simply
 *  be repeated. */
export function cancelQuery(queryId: string): Promise<unknown> {
  return rpc('query.cancel', { query_id: queryId }, { timeoutMs: 5000 })
}

/** Renew the presence proof of in-flight read queries (query.renew).
 *  Unknown or finished ids renew as a no-op. A short cap: a hung
 *  renewal must never hold the renewal window for a full TTL. */
export function renewQueries(queryIds: string[]): Promise<unknown> {
  return rpc('query.renew', { query_ids: queryIds }, { timeoutMs: 5000 })
}

/** A timed-out call abandons the client, not the query — the server
 *  keeps running it, holding its connection. Calls carrying a query_id
 *  cancel it best-effort on the way out, so the orphan cannot pile up
 *  behind retries. */
async function cancelOnTimeout<T>(
  queryId: string | undefined,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call()
  } catch (error) {
    if (queryId && error instanceof RpcError && error.code === 'rpc.timeout') {
      // best-effort: it may have finished between the timeout and here
      void cancelQuery(queryId).catch(() => {})
    }
    throw error
  }
}

// ---- File export (spec-api: query.export streams the full match set) ----

/** Encoding options of one export; omitted fields mean
 *  the quick-path defaults. `overwrite` is the write-target clause,
 *  not an encoding: true only when the caller already confirmed the
 *  replace (the native save dialog). */
export interface ExportWireOptions {
  delimiter?: ',' | ';' | '\t'
  null_literal?: '\\N' | 'NULL' | 'EMPTY'
  formula_guard?: boolean
  bom?: boolean
  header?: boolean
  /** The CSV file encoding; omitted = the server default (utf-8). */
  encoding?: 'utf-8' | 'gbk'
  indent?: boolean
  /** All-ASCII json output: every rune past ASCII becomes \uXXXX. */
  escape_non_ascii?: boolean
  /** The xlsx cell typing; omitted = the server default (numeric). */
  cell_type?: 'numeric' | 'text'
  /** The sql INSERT semantics; omitted = the server default (insert). */
  insert_verb?: 'insert' | 'insert_ignore' | 'replace'
  /** The sql rows per INSERT statement; omitted = the server default. */
  batch_rows?: number
  /** Open the sql file with the table's CREATE statement. */
  ddl?: boolean
  overwrite?: boolean
}

export interface ExportParams {
  conn_id: string
  schema: string
  table: string
  where?: string
  filter?: FilterNode
  order?: SortTerm[]
  format: 'csv' | 'json' | 'xlsx' | 'sql'
  /** Target path from the desktop save dialog; empty in the browser
   *  channel — the server writes its own temp file instead. */
  path?: string
  /** The attachment name of a temp export (the browser channel). */
  filename?: string
  options?: ExportWireOptions
  query_id?: string
}

export interface ExportResult {
  rows_written: number
  /** The file actually written: a taken target takes a sequence
   *  suffix (the export never overwrites), so the done readout shows
   *  this, not the requested path. */
  path: string
  /** The one-shot attachment URL of a temp export (the browser
   *  channel). */
  download?: string
}

export interface ExportProgress {
  rows_written: number
  running: boolean
}

/** Read how far one in-flight export has written (query.export_progress).
 *  Unknown or finished ids read as {0, false}. A short cap: the poll
 *  cadence is 500ms and a hung read must not pile up behind it. */
export function exportProgress(queryId: string): Promise<ExportProgress> {
  return rpc<ExportProgress>('query.export_progress', { query_id: queryId }, { timeoutMs: 2000 })
}

/** Stream every matching row into a file server-side; the partial file
 *  is removed when the run fails or is cancelled. No wall-clock cap —
 *  the hosting dialog's lease is the reclaim path. */
export function exportRows(params: ExportParams, options?: RpcOptions): Promise<ExportResult> {
  return cancelOnTimeout(params.query_id, () =>
    rpc<ExportResult>('query.export', params, { timeoutMs: null, ...options }),
  )
}

// ---- binary cell marker ----

/** A binary cell crosses the wire as a length marker, never the bytes:
 *  it keeps "has data" visibly apart from NULL in every grid. */
export interface BinaryValue {
  binary: number
}
