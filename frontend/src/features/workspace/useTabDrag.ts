/**
 * Pointer drag-to-reorder for the tab strip, browser style — the
 * reorder factory (useReorderDrag) over the strip's own slot rule:
 * the slot follows the ghost's center crossing sibling centers —
 * the geometric halfway, the rule the grid's header drag states
 * outright (the swap reads as the tab itself passing halfway over
 * its neighbor), wherever inside the tab the grab took. Release
 * moves the tab and persists the order.
 */
import type { Ref } from 'vue'
import { useWorkspaceStore } from '@/stores/workspace'
import { useReorderDrag } from './useReorderDrag'

export function useTabDrag(tabStrip: Ref<HTMLElement | null>): {
  draggingTabId: Ref<string | null>
  /** Placeholder slot, in insert-before index space. */
  insertBefore: Ref<number | null>
  placeholderWidth: Ref<number>
  onTabPointerDown: (event: PointerEvent, tabId: string) => void
} {
  const workspace = useWorkspaceStore()

  const drag = useReorderDrag({
    container: tabStrip,
    itemAttribute: 'data-tab-id',
    axis: 'x',
    scrollStep: 16,
    ignoreSelector: '[data-tab-close]',
    insertionOf: ({ center }) => {
      const strip = tabStrip.value
      const id = drag.draggingId.value
      if (!strip || !id) return null
      const ghost = strip.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)
      if (!ghost) return null
      const tabs = [...strip.querySelectorAll<HTMLElement>('[data-tab-id]')]
      const base = strip.getBoundingClientRect().left - strip.scrollLeft
      let before = tabs.length
      for (let i = 0; i < tabs.length; i++) {
        if (tabs[i] === ghost) continue // fixed — not in the layout
        if (center < base + tabs[i].offsetLeft + tabs[i].offsetWidth / 2) {
          before = i
          break
        }
      }
      return before
    },
    onDrop: (id, insertBeforeIndex) => {
      // A null slot parks past the end (the strip's tail), never the
      // front — the placeholder and the sibling order read the same
      // fallthrough.
      workspace.moveTab(id, insertBeforeIndex ?? workspace.tabs.length)
      workspace.persist()
    },
  })

  return {
    draggingTabId: drag.draggingId,
    insertBefore: drag.insertBeforeIndex,
    placeholderWidth: drag.placeholderSize,
    onTabPointerDown: drag.onPointerDown,
  }
}
