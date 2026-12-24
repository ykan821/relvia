/**
 * Shared export plumbing for every host (the export window is the one
 * entry). Both shells stream server-side: the desktop writes into the
 * caller's assembled path; the browser writes a server temp file and
 * opens the one-shot download it returns.
 */
import { uuid } from '@/lib/id'
import type { QueryLease } from '@/lib/queryLease'
import { exportRows, type ExportWireOptions, type FilterNode, type SortTerm } from '@/api/query'
import { type CsvOptions, type ExportFormat, type JsonOptions, type SqlOptions, type XlsxOptions } from '@/lib/exportData'

/** The full match set of one target. */
export interface ExportTarget {
  conn_id: string
  schema: string
  table: string
  where?: string
  filter?: FilterNode
  order?: SortTerm[]
  filename: string
}

function toWireOptions(
  format: ExportFormat,
  options: { csv?: CsvOptions; json?: JsonOptions; xlsx?: XlsxOptions; sql?: SqlOptions },
): ExportWireOptions {
  if (format === 'json') {
    const wire: ExportWireOptions = { indent: options.json?.indent }
    if (options.json?.escapeNonAscii) wire.escape_non_ascii = true
    return wire
  }
  if (format === 'xlsx') {
    // Only the non-default typing crosses the wire; the server
    // default is numeric.
    const wire: ExportWireOptions = {}
    if (options.xlsx?.cellType === 'text') wire.cell_type = 'text'
    return wire
  }
  if (format === 'sql') {
    // Only the non-default choices cross the wire; the server
    // defaults are insert / its own batch size / no DDL.
    const sql = options.sql ?? {}
    const wire: ExportWireOptions = {}
    if (sql.insertVerb && sql.insertVerb !== 'insert') wire.insert_verb = sql.insertVerb
    if (sql.batchRows !== undefined) wire.batch_rows = sql.batchRows
    if (sql.ddl) wire.ddl = true
    return wire
  }
  const csv = options.csv ?? {}
  const wire: ExportWireOptions = {}
  if (csv.delimiter) wire.delimiter = csv.delimiter as ',' | ';' | '\t'
  if (csv.nullLiteral) wire.null_literal = csv.nullLiteral
  if (csv.formulaGuard !== undefined) wire.formula_guard = csv.formulaGuard
  if (csv.bom !== undefined) wire.bom = csv.bom
  if (csv.header !== undefined) wire.header = csv.header
  if (csv.encoding) wire.encoding = csv.encoding
  return wire
}

/** Hand the finished temp export to the browser's download manager:
 *  a same-origin attachment navigation, no bytes through JavaScript. */
export function openDownload(download: string): void {
  const anchor = document.createElement('a')
  anchor.href = download
  anchor.click()
}

/** The export target path from the window's directory and file name;
 *  the desktop shell is Windows-first, so the separator is fixed. */
export function assemblePath(dir: string, fileName: string): string {
  return `${dir.replace(/[\\/]+$/, '')}\\${fileName}`
}

/** Run the server-side stream — the desktop path into an assembled
 *  path, the browser path into a server temp file (the empty path
 *  asks the server for one). Resolves with the row count, the path
 *  actually written — a taken target takes a sequence suffix — and
 *  the browser channel's one-shot download. The stream has no
 *  wall-clock cap: the caller's lease is the reclaim path. The caller
 *  owns exportId (the Stop verb cancels it) and may override the wire
 *  options. */
export async function exportToPath(
  lease: QueryLease,
  target: Omit<ExportTarget, 'filename'> & { path?: string; filename?: string },
  format: ExportFormat,
  options: { csv?: CsvOptions; json?: JsonOptions; xlsx?: XlsxOptions; sql?: SqlOptions } = {},
  overrides: { exportId?: string; wire?: ExportWireOptions } = {},
): Promise<{ count: number; path: string; download?: string }> {
  const exportId = overrides.exportId ?? uuid()
  const done = await lease.run(exportId, () =>
    exportRows({
      conn_id: target.conn_id,
      schema: target.schema,
      table: target.table,
      ...(target.filter ? { filter: target.filter } : { where: target.where }),
      order: target.order,
      format,
      path: target.path ?? '',
      filename: target.filename,
      options: overrides.wire ?? toWireOptions(format, options),
      query_id: exportId,
    }),
  )
  return { count: done.rows_written, path: done.path, download: done.download }
}
