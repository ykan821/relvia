/** Tree-model helpers over the metadata types: system-schema handling,
 *  the display sort order, the search hit track, and the virtual
 *  window's scroll geometry. The fetchers themselves live in
 *  @/api/metadata. */

import { isSystemSchema, type Schema, type TableName } from '@/api/metadata'

/** Sort schemas: user schemas first alphabetically, system schemas last. */
export function sortSchemas(schemas: Schema[]): Schema[] {
  return [...schemas].sort((a, b) => {
    const systemA = isSystemSchema(a.name) ? 1 : 0
    const systemB = isSystemSchema(b.name) ? 1 : 0
    if (systemA !== systemB) return systemA - systemB
    return a.name.localeCompare(b.name)
  })
}

/** One rendered schema of the filtered tree: the schema row (a name
 *  match, or the path to matching tables) and the tables that render
 *  under it — only the tables whose own name matches. */
export interface SearchFilterEntry {
  schema: Schema
  tables: TableName[]
}

/** The filtered tree over the loaded names: per connection, only the
 *  schemas that match or carry matching tables, and under each only
 *  the matching tables — a schema-level hit never pulls its whole
 *  table list (typing a common letter must not force-render tens of
 *  thousands of rows). The caller owns the connection scope: the tree
 *  passes only the connections it has opened, which is what makes the
 *  search's scope read true — a miss within them is a miss on the
 *  server. */
export function buildSearchFilter(
  connections: { id: string }[],
  schemasByConnection: Record<string, Schema[]>,
  tablesBySchema: Record<string, TableName[]>,
  pattern: RegExp,
): Map<string, SearchFilterEntry[]> {
  const byConnection = new Map<string, SearchFilterEntry[]>()
  for (const connection of connections) {
    const entries: SearchFilterEntry[] = []
    for (const schema of schemasByConnection[connection.id] ?? []) {
      const tables = (tablesBySchema[`${connection.id}:${schema.name}`] ?? []).filter((table) =>
        pattern.test(table.name),
      )
      if (pattern.test(schema.name) || tables.length > 0) {
        entries.push({ schema, tables })
      }
    }
    if (entries.length > 0) byConnection.set(connection.id, entries)
  }
  return byConnection
}

// --- virtual window geometry ---
// Tree rows are uniform and rem-based, so the window math is plain
// arithmetic on a caller-supplied row height — no measurement, no
// library. Row i occupies [i × rowHeight, (i+1) × rowHeight) counted
// from the first row; a caller whose scroll container insets its
// content (the tree's p-1) subtracts that inset before calling and
// adds it back when assigning scrollTop.

/** Rows rendered beyond the visible window on each side — the buffer
 *  that keeps fast scrolling from exposing bare spacer. */
export const TREE_OVERSCAN = 8

export type ScrollMode = 'nearest' | 'center'

/** The row-index window covering the viewport, padded by `overscan`
 *  rows on each side. `end` is exclusive — pairs with slice. A
 *  viewport taller than the content returns the whole list; the only
 *  empty window is the empty list. The top edge clamps at row 0. */
export function visibleRowRange(
  scrollTop: number,
  viewportHeight: number,
  rowCount: number,
  rowHeight: number,
  overscan: number,
): { start: number; end: number } {
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan)
  const end = Math.min(rowCount, Math.ceil((scrollTop + viewportHeight) / rowHeight) + overscan)
  return { start: Math.min(start, end), end }
}

/** The scrollTop that brings row `index` into view. `nearest` leaves a
 *  fully visible row where it sits and pulls a straddling row just
 *  inside the nearer edge; `center` puts the row's middle at the
 *  viewport's middle. `topInset` is the strip the pinned rows cover:
 *  an upward pull lands the row just below it instead of under it.
 *  Clamped at the top edge; the browser clamps the bottom against the
 *  content. */
export function scrollForIndex(
  index: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  mode: ScrollMode,
  topInset = 0,
  top = index * rowHeight,
): number {
  if (mode === 'center') {
    return Math.max(0, top + rowHeight / 2 - viewportHeight / 2)
  }
  if (top < scrollTop + topInset) return Math.max(0, top - topInset)
  if (top + rowHeight > scrollTop + viewportHeight) return top + rowHeight - viewportHeight
  return scrollTop
}

// --- sticky pinning ---
// Deep in a long tree the connection and schema rows scroll away, and
// the context they carry goes with them. These helpers compute the
// active depth-0/1 ancestor chain at each sticky slot (connection at
// viewTop, schema one row below it). The DOM uses CSS position: sticky
// inside per-section wrappers so the compositor owns per-frame pinning
// and push-out; this layout matches that geometry for keeping scrolled-
// out ancestors mounted, drawing the pin hairline, hit-testing hover,
// and offsetting keyboard reveal.

export interface PinModel {
  /** Row depths, as given. */
  depths: number[]
  /** Nearest row above at depth-1 (the parent); -1 at roots. */
  parentOf: number[]
  /** Next row after i at depth ≤ depths[i] — the row that eventually
   *  pushes a pinned row out; rows.length when none follows. */
  nextShallow: number[]
}

/** One pass over the flat list, run on structure changes only — the
 *  per-scroll layout below reads it with O(1) lookups. */
export function buildPinModel(depths: number[]): PinModel {
  const parentOf: number[] = new Array(depths.length)
  const nextShallow: number[] = new Array(depths.length)
  const lastAtDepth: number[] = []
  const shallowStack: number[] = []
  for (let i = 0; i < depths.length; i++) {
    const depth = depths[i]
    parentOf[i] = depth > 0 ? (lastAtDepth[depth - 1] ?? -1) : -1
    lastAtDepth[depth] = i
  }
  for (let i = depths.length - 1; i >= 0; i--) {
    while (
      shallowStack.length > 0 &&
      depths[shallowStack[shallowStack.length - 1]] > depths[i]
    ) {
      shallowStack.pop()
    }
    nextShallow[i] = shallowStack.length > 0 ? shallowStack[shallowStack.length - 1] : depths.length
    shallowStack.push(i)
  }
  return { depths, parentOf, nextShallow }
}

export interface PinnedRow {
  /** Absolute row index in the flat list. */
  index: number
  /** Rendered top in content coordinates — the natural slot, or the
   *  displaced one once stuck. */
  top: number
  /** True once the row is lifted off its natural slot: it covers
   *  content and takes the pin chrome. */
  stuck: boolean
}

export interface PinLayout {
  /** Active depth-0/1 rows, root first (connection then schema). Depth ≤ 1
   *  only — a third sticky level would consume too much of the viewport. */
  rows: PinnedRow[]
  /** Height of the viewport top strip currently covered by stuck rows. */
  bandHeight: number
}

/** Walk up from `rowIndex` to the ancestor at `targetDepth`, or -1 when
 *  `rowIndex` is out of range or shallower than `targetDepth`. */
function ancestorAtDepth(model: PinModel, rowIndex: number, targetDepth: number): number {
  if (rowIndex < 0 || rowIndex >= model.depths.length) return -1
  let cursor = rowIndex
  if (model.depths[cursor] < targetDepth) return -1
  while (cursor !== -1 && model.depths[cursor] > targetDepth) {
    cursor = model.parentOf[cursor]
  }
  return cursor
}

/** Compute the pinned chain for `viewTop` (scrollTop minus top padding),
 *  matching CSS `position: sticky` with `top: depth * rowHeight` inside
 *  each section's `[index, nextShallow[index])` bounds. Resolving each
 *  depth at its own sticky slot (`viewTop + depth * rowHeight`) ensures a
 *  schema pins as soon as it reaches the connection's bottom edge rather
 *  than sliding behind the connection first. */
export function pinnedLayout(
  model: PinModel,
  rowHeight: number,
  viewTop: number,
  offsets?: readonly number[],
  rowAt?: (y: number) => number,
): PinLayout {
  const rows: PinnedRow[] = []
  if (model.depths.length === 0 || rowHeight <= 0) return { rows, bandHeight: 0 }
  for (let depth = 0; depth <= 1; depth++) {
    const slotTop = viewTop + depth * rowHeight
    const rowAtSlot = rowAt ? rowAt(slotTop) : Math.floor(slotTop / rowHeight)
    const index = ancestorAtDepth(model, rowAtSlot, depth)
    if (index === -1) continue
    const natural = offsets?.[index] ?? index * rowHeight
    const end = model.nextShallow[index]
    const pushedTo = (offsets?.[end] ?? end * rowHeight) - rowHeight
    const top = Math.min(Math.max(natural, slotTop), pushedTo)
    rows.push({ index, top, stuck: top > natural })
  }
  let bandBottom = viewTop
  for (const row of rows) {
    if (row.stuck && row.top + rowHeight > bandBottom) {
      bandBottom = row.top + rowHeight
    }
  }
  return { rows, bandHeight: Math.max(0, bandBottom - viewTop) }
}

/** Extra tail height appended to the spacer when collapsing a pinned
 *  branch leaves too little content below `scrollTop` to hold the row
 *  under the pointer. Returns 0 when `scrollTop` already fits within
 *  the natural scroll range, or sits inside the top padding (no rows
 *  hidden above). */
export function collapseTailHeight(
  scrollTop: number,
  naturalScrollHeight: number,
  viewportHeight: number,
  padTop: number,
): number {
  if (viewportHeight <= 0 || scrollTop <= padTop) return 0
  const naturalMax = Math.max(0, naturalScrollHeight - viewportHeight)
  if (scrollTop <= naturalMax) return 0
  return scrollTop + viewportHeight - naturalScrollHeight
}

/** Reclaim the collapse tail as the user scrolls back up or the tree
 *  grows (e.g. re-expanding a branch): never grows, and drops to 0 once
 *  `scrollTop` fits within the natural scroll range again. */
export function shrinkCollapseTail(
  currentTail: number,
  scrollTop: number,
  naturalScrollHeight: number,
  viewportHeight: number,
): number {
  if (currentTail <= 0 || viewportHeight <= 0) return 0
  const naturalMax = Math.max(0, naturalScrollHeight - viewportHeight)
  if (scrollTop <= naturalMax) return 0
  return Math.min(currentTail, scrollTop + viewportHeight - naturalScrollHeight)
}
