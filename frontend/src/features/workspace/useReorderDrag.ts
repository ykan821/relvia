/**
 * Pointer drag-to-reorder for a strip of DOM siblings — the one
 * mechanism behind the tab strip (horizontal) and the column panel's
 * row list (vertical). The grabbed item lifts out as a fixed ghost
 * following the pointer (a ghost overlapping siblings reads as
 * "picked up", not as a layout bug), the slot it left renders as a
 * placeholder, and the siblings reflow around the placeholder via
 * flex order — browser layout, siblings can never overlap; the
 * reflow animates as a FLIP slide. The slot rule is the consumer's
 * own; release splices the model once and settles the ghost into the
 * slot. Near the container's edges it auto-scrolls; Esc cancels; a
 * finished drag consumes the synthesized click so the drop does not
 * fire the item's own click verb.
 */
import { nextTick, onBeforeUnmount, onDeactivated, ref, watch, type Ref } from 'vue'

/** The press-to-drag threshold (the tab strip and the panel list share
 *  it): a click's twitch never lifts the ghost. */
const DRAG_THRESHOLD_PX = 4

/** The edge zone's width (the tab strip and the panel list share it). */
const EDGE_PX = 28
/** The FLIP reflow's and the settle slide's duration (one grammar). */
const SLIDE_MS = 150

export interface ReorderDragIO {
  /** The drag's container — the element source and the auto-scroll surface. */
  container: Ref<HTMLElement | null>
  /** The dragged element's data attribute (`data-tab-id`, …). */
  itemAttribute: string
  /** The axis the drag moves on. */
  axis: 'x' | 'y'
  /** Edge auto-scroll per frame (px) — the axes earned different speeds. */
  scrollStep: number
  /** A press on one of these elements is the element's own action,
   *  not a drag start. */
  ignoreSelector: string
  /** The drop slot from the ghost's position — the consumer's own
   *  rule. Null parks the placeholder past the end. */
  insertionOf: (ghost: { pointer: number; center: number }) => number | null
  /** The drop: splice the model into the placeholder's layout. */
  onDrop: (id: string, insertBeforeIndex: number | null) => void
}

export function useReorderDrag(io: ReorderDragIO): {
  /** The item under drag; null while armed-only and after release. */
  draggingId: Ref<string | null>
  /** The placeholder's slot in rendered-item index space (before that
   *  item; null parks it past the end). */
  insertBeforeIndex: Ref<number | null>
  /** The lifted item's width or height — the placeholder keeps the
   *  slot open. */
  placeholderSize: Ref<number>
  onPointerDown: (event: PointerEvent, id: string) => void
} {
  const horizontal = io.axis === 'x'
  const draggingId = ref<string | null>(null)
  const insertBeforeIndex = ref<number | null>(null)
  const placeholderSize = ref(0)

  let armedId = ''
  let armedPointer = 0
  let pointer = 0
  let grabOffset = 0
  let ghostLength = 0
  let liftedEl: HTMLElement | null = null
  let scrollDir = 0
  let scrollFrame = 0
  // Armed at the drag's start only when the grab's slot is a real
  // index, and consumed by the flip watcher: the grab's own slot
  // change carries no shift to animate. A grab that parks past the
  // end (the list's last item) fires no watcher — the slot stays null
  // — and the skip must not linger to eat that drag's first real
  // flip.
  let skipFirstFlip = false

  function itemElements(): HTMLElement[] {
    const container = io.container.value
    if (!container) return []
    return [...container.querySelectorAll<HTMLElement>(`[${io.itemAttribute}]`)]
  }

  /** `data-tab-id` reads back as `tabId` on the dataset. */
  function toCamel(attribute: string): string {
    const name = attribute.replace(/^data-/, '')
    return name.replace(/-([a-z])/g, (_, char: string) => char.toUpperCase())
  }

  /** The lifted item's base position — the drift rides a transform: a
   *  transform write moves the fixed ghost on the compositor and leaves
   *  the layout tree clean, while a top/left write dirties layout every
   *  pointer frame and turns the frame's later geometry reads into
   *  forced reflows of the whole list. */
  let ghostBase = 0

  function trackGhost(): void {
    if (liftedEl) {
      liftedEl.style.transform = `translate${horizontal ? 'X' : 'Y'}(${pointer - grabOffset - ghostBase}px)`
    }
  }

  /** The lifted item's anchors from the intact layout: the grab
   *  offset, the ghost's length, the ghost's base. Read before any
   *  style write — the lift takes the item out of the flow, and the
   *  drag's first slot rule needs the geometry of where it sat. */
  function measureGhost(el: HTMLElement): void {
    const rect = el.getBoundingClientRect()
    grabOffset = pointer - (horizontal ? rect.left : rect.top)
    ghostLength = horizontal ? rect.width : rect.height
    ghostBase = horizontal ? rect.left : rect.top
    placeholderSize.value = ghostLength
  }

  function liftGhost(el: HTMLElement): void {
    const rect = el.getBoundingClientRect()
    el.style.position = 'fixed'
    el.style.top = rect.top + 'px'
    el.style.left = rect.left + 'px'
    // Both dimensions pin: fixed items leave the flex layout, and a
    // stretched strip would collapse the ghost to its text line.
    el.style.width = rect.width + 'px'
    el.style.height = rect.height + 'px'
    el.style.zIndex = '50'
    el.style.pointerEvents = 'none'
    liftedEl = el
    trackGhost()
  }

  function unlift(): void {
    const el = liftedEl
    if (!el) return
    el.style.position = ''
    el.style.top = ''
    el.style.left = ''
    el.style.transform = ''
    el.style.width = ''
    el.style.height = ''
    el.style.zIndex = ''
    el.style.pointerEvents = ''
    liftedEl = null
  }

  /** Slot changes reflow siblings via flex order (instant) — animate
   *  the shift with a FLIP. Only the items between the old and the new
   *  slot reflow, each trading places with the placeholder by the same
   *  step, so one of them measures the step for the whole range —
   *  reading every item's rect on both sides of the flip taxes lists
   *  running to hundreds of rows, where flips land every frame. WAAPI
   *  replaces any in-flight animation, so rapid slot flips chain
   *  cleanly with no cleanup to race. */
  watch(insertBeforeIndex, async (to, from) => {
    const dragId = draggingId.value
    if (!dragId) return
    // The drag's first slot is the grab: the placeholder replaces the
    // lifted item exactly, so no sibling moved — and the neighbors'
    // shift into the lifted item's place (which renders before the
    // placeholder does) never reached the screen; replaying it as a
    // flip would displace the neighbors at the grab.
    if (skipFirstFlip) {
      skipFirstFlip = false
      return
    }
    const items = itemElements()
    const key = toCamel(io.itemAttribute)
    // A null slot parks past the end — the slot the tail item would
    // hold, so the range math reads it as items.length. The previous
    // slot can sit past the live list when the item count shrinks
    // mid-drag; clamping both ends keeps the loops in bounds.
    const lo = Math.max(0, Math.min(from ?? items.length, to ?? items.length))
    const hi = Math.min(Math.max(from ?? items.length, to ?? items.length), items.length)
    // The dragged item is fixed and shifts nothing; any other item in
    // the range stands in for measuring the step.
    let measure = -1
    for (let i = lo; i < hi; i++) {
      if (items[i].dataset[key] !== dragId) {
        measure = i
        break
      }
    }
    if (measure < 0) return
    const was = horizontal ? items[measure].getBoundingClientRect().left : items[measure].getBoundingClientRect().top
    await nextTick()
    // The drag may have ended (Esc, release) while the render was
    // pending — the restored layout is no shift to animate.
    if (!draggingId.value) return
    const d = was - (horizontal ? items[measure].getBoundingClientRect().left : items[measure].getBoundingClientRect().top)
    if (!d) return
    for (let i = lo; i < hi; i++) {
      const el = items[i]
      if (el.dataset[key] === dragId) continue // fixed — not in the layout
      el.animate(
        [{ transform: `translate${horizontal ? 'X' : 'Y'}(${d}px)` }, { transform: 'translate(0)' }],
        { duration: SLIDE_MS, easing: 'ease' },
      )
    }
  })

  function autoScrollStep(): void {
    const container = io.container.value
    if (!scrollDir || !draggingId.value || !container) {
      scrollFrame = 0
      return
    }
    if (horizontal) container.scrollLeft += scrollDir * io.scrollStep
    else container.scrollTop += scrollDir * io.scrollStep
    updateInsertion()
    scrollFrame = requestAnimationFrame(autoScrollStep)
  }

  function updateAutoScroll(): void {
    const container = io.container.value
    if (!container) return
    const rect = container.getBoundingClientRect()
    const pos = pointer
    const dir =
      pos < (horizontal ? rect.left : rect.top) + EDGE_PX
        ? -1
        : pos > (horizontal ? rect.right : rect.bottom) - EDGE_PX
          ? 1
          : 0
    if (dir === scrollDir) return
    scrollDir = dir
    if (dir && !scrollFrame) scrollFrame = requestAnimationFrame(autoScrollStep)
  }

  function updateInsertion(): void {
    insertBeforeIndex.value = io.insertionOf({
      pointer,
      center: pointer - grabOffset + ghostLength / 2,
    })
  }

  /** Splice once; the item order equals the placeholder layout, so
   *  only the ghost moves — sliding from its fixed position into the
   *  slot. */
  function settle(): void {
    const el = liftedEl
    const id = draggingId.value
    if (!el || !id) return
    const rect = el.getBoundingClientRect()
    const start = horizontal ? rect.left : rect.top
    io.onDrop(id, insertBeforeIndex.value)
    draggingId.value = null
    insertBeforeIndex.value = null
    unlift()
    void nextTick(() => {
      const d = start - (horizontal ? el.getBoundingClientRect().left : el.getBoundingClientRect().top)
      if (!d) return
      el.style.transition = `transform ${SLIDE_MS}ms ease`
      el.style.transform = `translate${horizontal ? 'X' : 'Y'}(${d}px)`
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          el.style.transform = ''
          el.addEventListener(
            'transitionend',
            () => {
              el.style.transition = ''
            },
            { once: true },
          )
        }),
      )
    })
  }

  function release(): void {
    document.removeEventListener('pointermove', onPointerMove)
    document.removeEventListener('pointerup', release)
    document.removeEventListener('keydown', onKeyDown)
    const dragged = draggingId.value !== null
    if (dragged) {
      // The item's click verb must not fire after a real drag — consume
      // the synthesized click before it reaches the item. The guard
      // lasts exactly this input turn: the browser delivers the
      // synthesized click (when there is one) right after the mouseup
      // that ran this release, before any timer. A guard that outlived
      // the turn would eat the user's next click.
      const swallow = (click: Event): void => click.stopPropagation()
      document.addEventListener('click', swallow, { capture: true })
      setTimeout(() => document.removeEventListener('click', swallow, true), 0)
      settle()
    }
    // The cleanup runs on every release path (a settled drop, an Esc
    // that disarmed before the drop, an armed-only release): a cursor
    // lock or an edge-scroll frame outliving the drag gates the
    // shell's cursor logic for the whole app.
    delete document.body.dataset.cursorLock
    document.body.style.cursor = ''
    scrollDir = 0
    if (scrollFrame) cancelAnimationFrame(scrollFrame)
    scrollFrame = 0
    armedId = ''
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return
    draggingId.value = null
    insertBeforeIndex.value = null
    unlift()
    release()
  }

  function onPointerMove(event: PointerEvent): void {
    pointer = horizontal ? event.clientX : event.clientY
    if (!draggingId.value) {
      if (Math.abs(pointer - armedPointer) < DRAG_THRESHOLD_PX) return
      // The armed item may have vanished between the press and the
      // threshold crossing (a verb closed it mid-gesture) — disarm
      // instead of lifting a ghost with no anchor.
      const el = itemElements().find((item) => item.dataset[toCamel(io.itemAttribute)] === armedId)
      if (!el) {
        release()
        return
      }
      draggingId.value = armedId
      document.body.dataset.cursorLock = '1'
      document.body.style.cursor = 'grabbing'
      // The drag's first slot reads the intact layout and precedes the
      // lift: lifting first takes the item out of the flow, and the
      // neighbors shift into its place before the placeholder
      // renders — a slot read against that shifted layout lands a
      // place off, displacing the neighbors the moment the drag starts.
      // This event stops before the common recompute below; the next
      // one reads the placeholder's layout, the settled geometry.
      measureGhost(el)
      updateInsertion()
      updateAutoScroll()
      liftGhost(el)
      skipFirstFlip = insertBeforeIndex.value !== null
      trackGhost()
      event.preventDefault()
      return
    }
    // The geometry reads run before the ghost's style write: a read
    // behind a fresh write forces a synchronous layout of the whole
    // list every pointer frame, and the list's row count is what makes
    // wide tables lag here.
    event.preventDefault()
    updateInsertion()
    updateAutoScroll()
    trackGhost()
  }

  function onPointerDown(event: PointerEvent, id: string): void {
    if (event.button !== 0) return
    if ((event.target as HTMLElement).closest(io.ignoreSelector)) return
    armedId = id
    armedPointer = horizontal ? event.clientX : event.clientY
    pointer = armedPointer
    document.addEventListener('pointermove', onPointerMove)
    document.addEventListener('pointerup', release)
    document.addEventListener('keydown', onKeyDown)
  }

  // The drag cannot survive a deactivation (KeepAlive tab switch).
  onDeactivated(release)
  onBeforeUnmount(release)

  return { draggingId, insertBeforeIndex, placeholderSize, onPointerDown }
}
