/** Cell search over loaded rows — the find-in-results matcher. A
 *  jump, not a filter: the caller keeps every row and scrolls to
 *  matches. Matching runs on the canvas's display contract — the same
 *  cellDisplay pass with the user's NULL style, binary values as their
 *  label — so a counted match is a match the grid paints. */

import { binaryLabel, cellDisplay, cellMarks, isBinaryValue } from './cellDisplay'
import type { NullStyle } from '@/stores/settings'

export interface GridFindMatch {
  row: number
  /** Raw index into the columns array (not the display slot). */
  column: number
}

function cellText(value: unknown, nullStyle: NullStyle): string {
  const cell = value ?? null
  if (isBinaryValue(cell)) return binaryLabel(cell)
  return cellMarks(cellDisplay(cell, nullStyle))
}

/** Case-insensitive substring matches, in the given column order — the
 *  caller hands over the visual order, so next/previous walks what the
 *  eye sees. An empty query matches nothing. */
export function findGridMatches(
  rows: unknown[][],
  columnOrder: number[],
  query: string,
  nullStyle: NullStyle,
): GridFindMatch[] {
  const needle = query.toLowerCase()
  if (needle === '') return []
  const matches: GridFindMatch[] = []
  rows.forEach((row, rowIndex) => {
    for (const column of columnOrder) {
      if (cellText(row[column], nullStyle).toLowerCase().includes(needle)) {
        matches.push({ row: rowIndex, column })
      }
    }
  })
  return matches
}
