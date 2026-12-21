/** Cell search over loaded rows — the find-in-results matcher. A
 *  jump, not a filter: the caller keeps every row and scrolls to
 *  matches. Matching runs on the display text (null reads as its NULL
 *  mirror, objects as their JSON) so what matches is what the grid
 *  shows. */

export interface GridFindMatch {
  row: number
  /** Raw index into the columns array (not the display slot). */
  column: number
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value) ?? String(value)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

/** Case-insensitive substring matches, in the given column order — the
 *  caller hands over the visual order, so next/previous walks what the
 *  eye sees. An empty query matches nothing. */
export function findGridMatches(
  rows: unknown[][],
  columnOrder: number[],
  query: string,
): GridFindMatch[] {
  const needle = query.toLowerCase()
  if (needle === '') return []
  const matches: GridFindMatch[] = []
  rows.forEach((row, rowIndex) => {
    for (const column of columnOrder) {
      if (cellText(row[column]).toLowerCase().includes(needle)) {
        matches.push({ row: rowIndex, column })
      }
    }
  })
  return matches
}
