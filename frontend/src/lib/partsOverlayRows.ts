/** The parts popover's shared row geometry: the row height and the
 *  drag-reorder pointer handler that both overlays lay their rows out
 *  with.
 *  The rows are a flat ref array of anything with an `id`; the handler
 *  mutates order in place and the host's FLIP playback (glide) runs
 *  between splices through `onMove`.
 */

import { nextTick } from 'vue'

export const PART_ROW_HEIGHT = 30

/** The row's layout top, transform compensated (a glide in flight
 *  reports the transformed box). */
export function overlayRowTop(el: HTMLElement): number {
  const transform = getComputedStyle(el).transform
  const offset = transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42
  return el.getBoundingClientRect().top - offset
}

/** Each displaced row plays its delta back (FLIP), so an exchange
 *  reads as motion instead of a jump cut. */
export function glideRows<T extends { id: number }>(
  rows: T[],
  rowEls: Map<number, HTMLElement>,
  topsBefore: Map<number, number>,
): void {
  void nextTick(() => {
    for (const row of rows) {
      const el = rowEls.get(row.id)
      const was = topsBefore.get(row.id)
      if (el === undefined || was === undefined) continue
      const delta = was - overlayRowTop(el)
      if (delta === 0) continue
      el.style.transition = 'none'
      el.style.transform = `translateY(${delta}px)`
      el.getBoundingClientRect() // reflow so the transition plays
      el.style.transition = 'transform 150ms ease-out'
      el.style.transform = ''
    }
  })
}

/** The spliced-from tops, captured before a reorder mutates the array —
 *  the capture returns them and the glide consumes them, so every
 *  popover holds its own and none can read another's. */
export function captureRowTops<T extends { id: number }>(
  rows: T[],
  rowEls: Map<number, HTMLElement>,
): Map<number, number> {
  const topsBefore = new Map<number, number>()
  for (const row of rows) {
    const el = rowEls.get(row.id)
    if (el !== undefined) topsBefore.set(row.id, overlayRowTop(el))
  }
  return topsBefore
}

/** The handle's drop index: the pointer's travel in row steps from the
 *  grab index, clamped to the current range. */
export function reorderTargetSlot(
  startY: number,
  currentY: number,
  startIndex: number,
  rowCount: number,
): number {
  return Math.max(0, Math.min(rowCount - 1, Math.round((currentY - startY) / PART_ROW_HEIGHT) + startIndex))
}

/** The handle's pointer handler: the drop index follows the pointer's
 *  travel from the grab position — re-reading the row's current index
 *  would follow its own swaps. The `rows` param is the array itself. */
export function rowReorderPointerDown(
  event: PointerEvent,
  id: number,
  rows: Array<{ id: number }>,
  rowEls: Map<number, HTMLElement>,
  dragId: { value: number | null },
): void {
  if (event.button !== 0) return
  const startY = event.clientY
  const startIndex = rows.findIndex((row) => row.id === id)
  let travelled = false
  const move = (moveEvent: PointerEvent): void => {
    if (!travelled && Math.abs(moveEvent.clientY - startY) < 4) return
    travelled = true
    dragId.value = id
    const index = rows.findIndex((row) => row.id === id)
    const target = reorderTargetSlot(startY, moveEvent.clientY, startIndex, rows.length)
    if (target !== index) {
      const tops = captureRowTops(rows, rowEls)
      const [moved] = rows.splice(index, 1)
      rows.splice(target, 0, moved)
      glideRows(rows, rowEls, tops)
    }
  }
  const up = (): void => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
    dragId.value = null
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
}
