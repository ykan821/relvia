/**
 * Pointer drag-to-reorder for the column panel's rows — the tab
 * strip's vertical sibling (useTabDrag, over the same reorder
 * factory). The slot follows the ghost's center against the row
 * midlines in viewport coordinates — the halfway rule the grid's
 * header drag states outright (the swap reads as the row itself
 * passing halfway over its neighbor), wherever inside the row the
 * grab took; a pointer-read rule would shift the swap by the grab
 * offset. The list's own scrollTop never enters the comparison.
 */
import { watch, type Ref } from 'vue'
import { useReorderDrag } from './useReorderDrag'

export function usePanelRowDrag(
  listEl: Ref<HTMLElement | null>,
  onReorder: (name: string, beforeIndex: number | null) => void,
): {
  /** The row under drag; null while armed-only and after release. */
  draggingName: Ref<string | null>
  /** The placeholder's slot in rendered-row index space (before that
   *  row, the end when null). Null while no drag runs. */
  insertBeforeIndex: Ref<number | null>
  /** The lifted row's height — the placeholder keeps the slot open. */
  placeholderHeight: Ref<number>
  onRowPointerDown: (event: PointerEvent, name: string) => void
} {
  /** The row's midline in viewport coordinates — the comparison line
   *  the slot rule walks the ghost's center against. */
  function midlineOf(row: HTMLElement): number {
    const rect = row.getBoundingClientRect()
    return rect.top + rect.height / 2
  }

  // The slot rule runs on every pointer event; querying the list and
  // walking it from the top costs time proportional to the row count
  // — steady per-event work a wide table pays through the whole
  // gesture. The drag instead pins the row nodes and the dragged
  // row's place in them: keyed reuse keeps the nodes stable for the
  // whole gesture, and the container's child count is the cheap
  // sentinel that rebuilds the cache when a host-side column change
  // moves the count (a same-count rename mid-gesture escapes it — a
  // window too narrow to guard).
  let pinned: { rows: HTMLElement[]; firstMovable: number; draggedIndex: number; childCount: number } | null = null

  const drag = useReorderDrag({
    container: listEl,
    itemAttribute: 'data-col-name',
    axis: 'y',
    scrollStep: 8,
    ignoreSelector: '[data-row-action]',
    insertionOf: ({ center }) => {
      const list = listEl.value
      const dragged = drag.draggingId.value
      if (!list || !dragged) return null
      if (!pinned || pinned.childCount !== list.childElementCount) {
        const rows = [...list.querySelectorAll<HTMLElement>('[data-col-name]')]
        pinned = {
          rows,
          firstMovable: rows.findIndex((row) => !row.hasAttribute('data-pinned')),
          draggedIndex: rows.findIndex((row) => row.dataset.colName === dragged),
          childCount: list.childElementCount,
        }
      }
      // The dragged row is fixed — not in the layout; the rows on
      // either side of its place form two runs of rising midlines, so
      // a bisection finds the first row whose midline lies below the
      // ghost's center (the run before the dragged row first: its
      // last midline rules whether the answer lives there at all).
      const { rows, draggedIndex } = pinned
      // A host-side turn can reshape the list mid-drag without moving
      // the child count (a rename reuses the node count) — the dragged
      // row then has no place in the cached list; park the placeholder
      // past the end rather than index off the array's front.
      if (draggedIndex < 0) return null
      let lo = Math.max(0, pinned.firstMovable)
      let hi = draggedIndex
      if (draggedIndex === 0 || center >= midlineOf(rows[draggedIndex - 1])) {
        lo = draggedIndex + 1
        hi = rows.length
      }
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (center < midlineOf(rows[mid])) hi = mid
        else lo = mid + 1
      }
      return lo < rows.length ? lo : null
    },
    onDrop: (name, insertBeforeIndex) => onReorder(name, insertBeforeIndex),
  })

  // The cache empties when the drag ends — it holds the gesture's
  // row nodes.
  watch(
    () => drag.draggingId.value,
    (id) => {
      if (!id) pinned = null
    },
  )

  return {
    draggingName: drag.draggingId,
    insertBeforeIndex: drag.insertBeforeIndex,
    placeholderHeight: drag.placeholderSize,
    onRowPointerDown: drag.onPointerDown,
  }
}
