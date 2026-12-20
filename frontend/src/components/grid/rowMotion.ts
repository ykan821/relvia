/** Slot-swap slide geometry for the virtual grid's row reorders. Rows
 *  render by slot (the elements never move; content swaps in), so a
 *  reorder cannot FLIP elements — it animates each affected slot from
 *  the offset its new content occupied a moment ago. Fixed row heights
 *  make every offset arithmetic; nothing here measures the layout. */

/** The row slot a drag's pointer is over: the viewport-relative
 *  pointer Y plus the scroll offset, one row per slot, clamped to the
 *  row set. This is the handle drag's drop slot; the reorder verb's own
 *  clamp backs this one up. */
export function targetSlotAt(
  pointerY: number,
  viewportTop: number,
  scrollTop: number,
  rowCount: number,
  rowHeight: number,
): number {
  if (rowCount === 0) return 0
  const slot = Math.floor((pointerY - viewportTop + scrollTop) / rowHeight)
  return Math.max(0, Math.min(rowCount - 1, slot))
}

/** The per-slot displacement of one reorder: new index → old index, for
 *  rows whose slot changed only (rows that kept their slot animate
 *  nothing). */
export function slotMoves<Id>(before: Id[], after: Id[]): Map<number, number> {
  const moves = new Map<number, number>()
  if (before.length !== after.length) return moves
  const oldIndexById = new Map(before.map((id, index) => [id, index]))
  after.forEach((id, index) => {
    const oldIndex = oldIndexById.get(id)
    if (oldIndex !== undefined && oldIndex !== index) moves.set(index, oldIndex)
  })
  return moves
}

/** The extended viewport range (one row of grace at each edge): a row
 *  slides only when both its old and new slots sit inside — a slot
 *  outside means the row is entering or leaving the window, and there
 *  is no point sliding from a position the user never saw. */
export function slotInView(
  index: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
): boolean {
  const top = index * rowHeight
  return top < scrollTop + viewportHeight + rowHeight && top + rowHeight > scrollTop - rowHeight
}

/** Where a row's slide starts: its pre-move offset plus any residual
 *  transform it still carried. The residual is the offset transform of
 *  the slot its content just left — carried over, a rapid swap chain
 *  (the active drag) slides smoothly instead of restarting every 28px
 *  step. */
export function slideFromOffset(
  oldIndex: number,
  newIndex: number,
  residual: number,
  rowHeight: number,
): number {
  return (oldIndex - newIndex) * rowHeight + residual
}

/** The translateY of a computed transform string ('none' → 0). WAAPI
 *  animations report as matrix(...); only the f member matters here. */
export function parseTransformY(transform: string): number {
  if (transform === 'none' || transform === '') return 0
  const match = transform.match(/matrix\(([^)]+)\)/)
  if (!match) return 0
  const members = match[1].split(',')
  const y = Number.parseFloat(members[5] ?? '0')
  return Number.isFinite(y) ? y : 0
}
