/**
 * Cell-interaction state machine for the grid engine: the focused cell, the
 * rectangular selection, the drag that spans it, the column pick and
 * the edit session. Every rule about how these states combine lives
 * here; the component keeps rendering and lifecycle only.
 *
 * Two checkpoints carry the invariants:
 * - setFocus / clearFocus / moveFocus are the only writers of the
 *   focused cell. A focus move settles the edit session first —
 *   commit, or abort mid-IME — and drops the column pick. The blur
 *   path cannot do this: the input unmounts on the change, and a
 *   removed element never fires blur.
 * - setSelection / extendSelection / clearSelection are the only
 *   writers of the selection anchor and extent.
 *
 * Focus ownership: a cell press is always preventDefault'ed (a
 * press inside the focused input is native caret territory). The
 * browser resolves a press's focus from the hit-tested element while
 * our input is not yet mounted — a blank-spot press resolves to the
 * body, takes focus after our own focus() call, and steals the caret.
 * Prevented, the grid is the only focus authority.
 */
import { computed, nextTick, ref, watch } from 'vue'
import { binaryLabel, isBinaryValue, paintCellText } from '@/lib/cellDisplay'
import type { GridColumn } from '../contract'
import { copyText } from '@/lib/clipboard'
import { DRAG_SPEED_X_PX, DRAG_SPEED_Y_PX, dragGate, edgeRamp } from '../contract'
import type { CellMenuPayload, SelectionScope } from '../contract'
import { cellSet, cellSetAdd, cellSetClone, cellSetDelete, cellSetHas, cellSetRows, cellSetSize, cellSetToggle, type CellSet } from '../cellSelection'
import { spreadsheetField } from '../draft/paste'

/** The edit input's readback. The input paints the draft through
 *  cellMarks — a newline or a tab shows as a glyph — so the DOM value
 *  is never the draft, and a single-line input would strip newlines
 *  from it outright. Every input event diffs the painted draft
 *  against the DOM and splices the changed middle back in literally:
 *  a glyph the user typed stays a literal glyph, and only the marks
 *  the paint itself put there turn back into their characters. Two
 *  DOM ambiguities stay unsplit (both silent, both type-preserving):
 *  a literal glyph typed beside an identical mark lands after the
 *  mark run — both insertions paint the same DOM — and replacing a
 *  mark by typing that same glyph over its selection is a no-op. A
 *  root fix would read the change range from beforeinput's
 *  getTargetRanges. */
export function draftFromInput(before: string, dom: string): string {
  const painted = paintCellText(before)
  let start = 0
  const min = Math.min(painted.text.length, dom.length)
  while (start < min && painted.text[start] === dom[start]) start++
  let end = 0
  while (
    end < min - start &&
    painted.text[painted.text.length - 1 - end] === dom[dom.length - 1 - end]
  ) {
    end++
  }
  const middle = dom.slice(start, dom.length - end)
  return (
    before.slice(0, painted.offsets[start]) +
    middle +
    before.slice(painted.offsets[painted.text.length - end])
  )
}

/** The painted selection [start, end) mapped back to the raw draft's
 *  text — what a copy or a cut ships. Null keeps the native no-op
 *  (an empty range). */
export function rawSelection(draft: string, start: number, end: number): string | null {
  if (end <= start) return null
  const painted = paintCellText(draft)
  return draft.slice(painted.offsets[start], painted.offsets[end])
}

/** Active projection of the focused cell for the preview dock: emitted
 *  on focus change and on every value move while editing. */
export interface FocusedProjection {
  row: number
  column: string
  type: string
  editable: boolean
  value: unknown
}

/** The props slice the machine reads (pass the component's props —
 *  reactive access keeps the watches active). */
export interface CellInteractionProps {
  editable?: boolean
  rows: unknown[][]
  columns: GridColumn[]
  /** Every primary-key member — the provable-failure exclusions
   *  (pick fill, Delete clear) drop key columns. */
  primaryKeys?: string[]
  deletedRows?: Set<number>
  hiddenColumns?: string[]
  dataEpoch?: number
}

/** Outbound events; the component wraps its emit. */
export interface CellInteractionEvents {
  cellEdit: (payload: { row: number; column: string; text: string }) => void
  /** A committed edit that began on a spanning selection: the typed
   *  text fills every cell of the selection captured at edit entry
   *  (the spreadsheet rule) — the host stages them as one batch. */
  selectionFill: (payload: { text: string; selection: SelectionScope }) => void
  /** The bare Delete key on a non-editing state: every scope cell
   *  clears to its column's empty value (the host's own rule — '' on
   *  strings, NULL elsewhere). The row delete is Ctrl/Cmd+Delete: one
   *  modifier heavier than the verb it outweighs. */
  selectionClear: (payload: { selection: SelectionScope }) => void
  cellFocus: (cell: FocusedProjection | null) => void
  cellMenu: (payload: CellMenuPayload) => void
  rowDelete: (payload: { row: number; selection: SelectionScope | null }) => void
  /** A plain click or Space on a no-edit column's cell: the host
   *  performs the column's direct action (the checkbox editor's
   *  toggle). */
  cellActivate: (payload: { row: number; column: number }) => void
}

export interface CellInteractionHost {
  props: CellInteractionProps
  events: CellInteractionEvents
  // --- the engine command channel: the machine never touches the DOM ---

  /** Focus the editor input hosted by the cell at the address, caret
   *  at the tail; a checkbox editor hosts the keyboard without a text
   *  selection. */
  focusEditInput: (row: number, column: number) => void
  /** Select the editing input's whole value (the replace entry). */
  selectEditValue: (row: number, column: number) => void
  /** Pre-render sync of the cell's editor input: the typing entry's
   *  first keystroke arrives before Vue re-renders. */
  stageEditValue: (row: number, column: number, text: string, readOnly: boolean) => void
  /** Scroll a cell into view, clearing the sticky pane. */
  scrollCellIntoView: (row: number, column: number) => void
  /** The first rendered, non-deleted row of a column — the virtual
   *  window read. */
  topRenderedRow: (column: number) => number | null
  /** Focus the scrolling viewport itself (the keyboard's entry). */
  focusViewport: () => void
  /** The scrolling viewport's client rect (the drag ramps read it). */
  viewportRect: () => { left: number; top: number; right: number; bottom: number } | null
  /** Scroll the viewport by a delta (the drag's edge ramp). */
  scrollBy: (dx: number, dy: number) => void
  /** The cell under a client point, scrollbar-aware, null past the
   *  grid. */
  hitTest: (x: number, y: number) => { row: number; column: number } | null
  /** Data-column indexes in display order (pins pull columns to the
   *  front, hides remove them): keyboard column walking follows the
   *  eye, not the table's declaration order. Absent = table order. */
  displayOrder?: () => number[]
  /** Whether a display slot is visible to the eye at expansion time —
   *  the pane's own columns and the unoccluded scrolled range. The
   *  drag never sweeps columns it cannot see (the ones hidden under
   *  the pinned pane). Absent = everything visible. */
  slotVisible?: (slot: number) => boolean
  /** Focus-mode cell text: NULL drops to empty — the caret must not
   *  sit inside a literal 'NULL' (typing would stage it). */
  focusDisplay: (value: unknown) => string
  /** The per-column editor's commit resolver (e.g. the date input):
   *  returns the text to commit (possibly normalized) or null to
   *  reject the draft. Absent — or a plain-text column returning the
   *  input unchanged — commits verbatim. */
  resolveEdit?: (column: number, text: string) => string | null
  /** True when a blur out of the edit input moves focus into the
   *  session's own surfaces (the grid viewport or one of its
   *  teleported overlays — a panel's time row, an option list): the
   *  caret is still reachable, so the session survives. Absent — every
   *  blur settles the session (the edit spec's default). */
  editBlurExcused?: (event: FocusEvent) => boolean
  /** True when the column never opens the edit session — its cells
   *  act directly (the checkbox editor toggles on click and Space).
   *  Absent — every editable column edits. */
  /** Whether one cell acts directly on activation (the checkbox
   *  editor's cells) and never opens a text session; row null = the
   *  column-level probe (a row-unaware host answers the same either
   *  way). */
  editBlocked?: (column: number, row: number | null) => boolean
  /** Rows visible in the viewport at once — the paging keys' stride
   *  (a page keeps a row of footing on screen). Absent — PageUp and
   *  PageDown fall through native. */
  viewportRows?: () => number
}

/** One press-drag machine: the arm state, the shared gate (contract's
 *  dragGate), and the edge auto-scroll loop over one axis set — the
 *  cell rectangle and the gutter span are two instances. The two
 *  never run at once (a press is either on a cell or on the gutter)
 *  but each ends itself on its own release. The press seeds the
 *  pointer before any move arrives — the auto-scroll reads it from
 *  the drag's first frame on; a document-level mousemove keeps it
 *  current, because cell hovers are too discrete a source (a fast
 *  fling's last hover fires far from the edge, or the pointer leaves
 *  the grid entirely, and the edge zone then never arms). */
function createAxisDrag(
  host: CellInteractionHost,
  io: {
    /** The horizontal ramp's speed; null = the drag never scrolls sideways. */
    speedX: number | null
    speedY: number
    /** The auto-scroll frame's extension verb (the hover extends itself). */
    extend: (cell: { row: number; column: number }) => void
  },
) {
  const armed = ref(false)
  const started = ref(false)
  const start = { x: 0, y: 0, t: 0 }
  const pointer = { x: 0, y: 0 }
  let raf = 0

  function press(event: MouseEvent): void {
    pointer.x = event.clientX
    pointer.y = event.clientY
    armed.value = true
    started.value = false
    start.x = event.clientX
    start.y = event.clientY
    start.t = event.timeStamp
  }

  /** The move-side gate: false while still gated; true once the drag
   *  runs (the caller extends on true). */
  function admit(event: MouseEvent): boolean {
    if (started.value) return true
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (!dragGate(dx * dx + dy * dy, event.timeStamp - start.t)) return false
    started.value = true
    document.addEventListener('mousemove', trackPointer)
    if (!raf) raf = requestAnimationFrame(step)
    return true
  }

  function trackPointer(event: MouseEvent): void {
    pointer.x = event.clientX
    pointer.y = event.clientY
  }

  /** One auto-scroll frame: scroll by the edge ramp, then extend
   *  through a hit-test — the pointer never moves during the scroll,
   *  so no hover ever arrives to do it. */
  function step(): void {
    const rect = host.viewportRect()
    if (!started.value || !rect) {
      raf = 0
      return
    }
    let dx = 0
    if (io.speedX !== null) {
      const xDepth = pointer.x - rect.left
      const xFromRight = rect.right - pointer.x
      dx = xDepth < xFromRight ? -edgeRamp(io.speedX, xDepth) : edgeRamp(io.speedX, xFromRight)
    }
    const yDepth = pointer.y - rect.top
    const yFromBottom = rect.bottom - pointer.y
    const dy = yDepth < yFromBottom ? -edgeRamp(io.speedY, yDepth) : edgeRamp(io.speedY, yFromBottom)
    host.scrollBy(dx, dy)
    const cell = host.hitTest(pointer.x, pointer.y)
    if (cell) io.extend(cell)
    raf = requestAnimationFrame(step)
  }

  function end(): void {
    armed.value = false
    started.value = false
    document.removeEventListener('mousemove', trackPointer)
    if (raf) {
      cancelAnimationFrame(raf)
      raf = 0
    }
  }

  return { armed, started, press, admit, end }
}

export function useCellInteraction(host: CellInteractionHost) {
  const { props } = host

  const focusedCell = ref<{ row: number; column: number } | null>(null)
  // Selection = a SET of cells, rows mapped to data-column indexes.
  // The set is MATERIALIZED at production time, not derived: a later
  // pin or hide repositions columns, and re-projecting a rectangle
  // through the new order would silently reinterpret the selection.
  // The anchor and extent (data coordinates) drive today's only
  // producer — a drag/shift rectangle — expanded through the display
  // order AT PRODUCTION TIME.
  const selectionAnchor = ref<{ row: number; column: number } | null>(null)
  const selectionExtent = ref<{ row: number; column: number } | null>(null)
  /** Whether the standing rectangle follows the eye. The two rectangle
   *  grammars disagree over what lies hidden between the endpoints: a
   *  pointer drag sweeps what the eye crossed, so the slots under the
   *  pinned pane stay out (the host's slotVisible gate); shift spans,
   *  keyboard extends, and the row/table spans keep their interval —
   *  every slot between the endpoints, seen or not. The flag rides the
   *  producing gesture; the toggle/fill merges and the engine's drawn
   *  bounds read it so they reproduce the gesture's rectangle, not the
   *  other grammar's. */
  const rectangleFollowsEye = ref(false)
  /** The accumulated cells under a split selection (Ctrl+click): the
   *  active rectangle draws on top of this base, so extending or
   *  shrinking never disturbs cells picked individually. */
  const selectionBase = ref<CellSet>(cellSet())
  const selectedCells = ref<CellSet>(cellSet())
  // Column and cell selection are mutually exclusive (Excel parity):
  // the last pick wins.
  const selectedColumns = ref<Set<number>>(new Set())
  /** The first pick (insertion order) — the single-column projection
   *  paste anchors and the dev probe still speak. */
  const selectedColumn = computed(() => {
    const first = selectedColumns.value.values().next().value
    return first === undefined ? null : first
  })

  const editing = ref(false)
  const composing = ref(false)
  // The edit session's draft is the single source the input is bound
  // to while editing — binding the cell's stored value instead would
  // re-apply it on every mid-typing re-render and wipe the keystroke
  // that caused the render (the "first char vanishes" trap of
  // controlled inputs). Divergence is measured against the baseline:
  // the changed-state ring tracks "actually edited", not "edit mode
  // entered" (F2 alone alters nothing).
  const editDraft = ref('')
  const editBaseline = ref('')
  // Derived, never stored: the changed-state ring tracks "actually
  // edited", not "edit mode entered" (F2 alone alters nothing). The
  // session exits leave the pair untouched, so the flag only reads
  // while editing — exactly where the ring lives.
  const editDiverged = computed(() => editDraft.value !== editBaseline.value)
  // The last draft the publication policy sent out; the dedupe guard
  // for the per-keystroke publication (null = nothing published yet).
  let publishedDraft: string | null = null
  // The session's own draft history. The input's native undo would
  // walk painted DOM states — a glyph in a restored state reads as a
  // literal character the readback cannot trust — so beforeinput
  // hands historyUndo/historyRedo over before the browser mutates,
  // and these raw-draft stacks answer instead. A cell session is
  // short; the cap bounds the IME composition ticks.
  const draftUndoStack: string[] = []
  const draftRedoStack: string[] = []

  /** The typing path's one writer of the draft during a session: it
   *  keeps the history and the value in step. Equal writes stay out
   *  of the history. */
  function setDraft(text: string): void {
    if (text === editDraft.value) return
    draftUndoStack.push(editDraft.value)
    if (draftUndoStack.length > 100) draftUndoStack.shift()
    draftRedoStack.length = 0
    editDraft.value = text
  }

  function undoDraft(): void {
    const previous = draftUndoStack.pop()
    if (previous === undefined) return
    draftRedoStack.push(editDraft.value)
    editDraft.value = previous
    publishDraft()
  }

  function redoDraft(): void {
    const next = draftRedoStack.pop()
    if (next === undefined) return
    draftUndoStack.push(editDraft.value)
    editDraft.value = next
    publishDraft()
  }
  /** The selection the edit session was opened on, captured before
   *  the visual spend (the tint would fight the editor ring): a
   *  commit fills every cell of it, an abort drops it. The capture is
   *  numeric (the machine's address space); the named payload derives
   *  from it at commit, the paint keys are carried along as the set. */
  const editFill = ref<SelectionScope | null>(null)
  /** The captured fill as identity keys, alive only while the session
   *  runs (commit and cancel both clear the capture). The paint's
   *  "these cells will receive the value" signal during typing — the
   *  selection itself was spent at entry, and without this the batch
   *  intent is invisible until the commit applies it. */
  const fillPendingKeys = ref<CellSet>(cellSet())

  // --- the two press-drag machines: the cell rectangle and the gutter
  // span — one axis factory, two instances. The two never run at once
  // (a press is either on a cell or on the gutter) but each ends
  // itself on its own release. ---
  const cellDrag = createAxisDrag(host, {
    speedX: DRAG_SPEED_X_PX,
    speedY: DRAG_SPEED_Y_PX,
    extend: (cell) => extendSelection(cell, true),
  })
  const rowDragAnchor = ref<number | null>(null)
  const rowDrag = createAxisDrag(host, {
    speedX: null,
    speedY: DRAG_SPEED_Y_PX,
    extend: (cell) => spanRows(rowDragAnchor.value ?? cell.row, cell.row),
  })

  /** Data-column indexes in display order — identity when the host
   *  provides none (no pins, no hides: table order). */
  function displayOrder(): number[] {
    return host.displayOrder?.() ?? props.columns.map((_, index) => index)
  }

  /** The anchor–extent rectangle expanded through the CURRENT display
   *  order into cell keys. The drag follows the eye: the span is the
   *  display run between the endpoints, whatever their declaration
   *  distance — but columns the eye cannot see (occluded under the
   *  pinned pane) are skipped, never swept in by the rectangle. A
   *  single cell is no selection (empty set). */
  function rectangleCells(
    anchor: { row: number; column: number },
    extent: { row: number; column: number },
    followsEye = rectangleFollowsEye.value,
  ): CellSet {
    const cells = cellSet()
    if (anchor.row === extent.row && anchor.column === extent.column) return cells
    const order = displayOrder()
    const from = Math.min(order.indexOf(anchor.column), order.indexOf(extent.column))
    const to = Math.max(order.indexOf(anchor.column), order.indexOf(extent.column))
    for (let row = Math.min(anchor.row, extent.row); row <= Math.max(anchor.row, extent.row); row++) {
      for (let slot = from; slot <= to; slot++) {
        if (followsEye && host.slotVisible && !host.slotVisible(slot)) continue
        cellSetAdd(cells, row, order[slot])
      }
    }
    return cells
  }

  /** Materialize the base plus the active rectangle into the set. */
  function expandSelection(
    anchor: { row: number; column: number },
    extent: { row: number; column: number },
    base: CellSet = cellSet(),
    followsEye = rectangleFollowsEye.value,
  ): void {
    const cells = cellSetClone(base)
    for (const [row, columns] of rectangleCells(anchor, extent, followsEye)) {
      for (const column of columns) cellSetAdd(cells, row, column)
    }
    selectedCells.value = cells
  }

  /** The numeric cells named: an index without a column yields no cell
   *  (the set and the columns array share the address space — a miss
   *  is a stale index, never an anonymous cell). */
  const namedCells = (
    cells: Array<{ row: number; column: number }>,
  ): Array<{ row: number; column: string }> =>
    cells.flatMap(({ row, column }) => {
      const name = props.columns[column]?.name
      return name === undefined ? [] : [{ row, column: name }]
    })

  /** The scope's cells named: the raw numeric capture becomes the
   *  host-facing shape once, here. */
  const namedScope = (raw: {
    rows: number[]
    cells: Array<{ row: number; column: number }>
  }): SelectionScope => ({
    rows: raw.rows,
    cells: namedCells(raw.cells),
  })

  /** The selection as rows + data-index cells, derived from the set or
   *  the pick — numeric, the machine's own address space. */
  function selectionScopeCells(): {
    rows: number[]
    cells: Array<{ row: number; column: number }>
  } | null {
    const cells = selectedCells.value
    if (cells.size === 0) {
      const picks = displayOrder().filter((index) => selectedColumns.value.has(index))
      if (picks.length === 0 || props.rows.length === 0) return null
      const rows = props.rows.map((_, row) => row)
      return { rows, cells: rows.flatMap((row) => picks.map((column) => ({ row, column }))) }
    }
    const order = displayOrder()
    const slotOfData = new Map(order.map((index, slot) => [index, slot]))
    const rows = new Set<number>()
    const listed: Array<{ row: number; column: number; slot: number }> = []
    for (const [row, rowColumns] of cells) {
      for (const column of rowColumns) {
        rows.add(row)
        listed.push({ row, column, slot: slotOfData.get(column) ?? order.length })
      }
    }
    listed.sort((a, b) => a.row - b.row || a.slot - b.slot)
    return { rows: [...rows].sort((a, b) => a - b), cells: listed }
  }

  /** The set as the host consumes it: every touched row plus the
   *  cells as row + column-name pairs, rows ascending, columns in
   *  display order within each row. A picked column IS a selection —
   *  every loaded row of it — derived here rather than materialized
   *  into the set: the paint stays the pick's own tint, and the scope
   *  can never go stale against the rows. */
  function selectionScope(): SelectionScope | null {
    const raw = selectionScopeCells()
    return raw ? namedScope(raw) : null
  }

  /** The selection's covered rows: a cell selection spans its own
   *  rows, a picked column spans every loaded row, nothing picked
   *  yields none — hosts fall back to the focused row. Row verbs read
   *  this projection, the same source the keyboard path walks. Rows
   *  alone; the cell listing stays with the scope derivation
   *  (selectionScope). */
  const selectedRows = computed(() => {
    const cells = selectedCells.value
    if (cells.size > 0) return cellSetRows(cells)
    if (selectedColumns.value.size === 0 || props.rows.length === 0) return []
    return props.rows.map((_, row) => row)
  })

  // --- selection checkpoint: the only writers of anchor, extent and
  // the set ---

  /** Anchor and restart the selection on a single cell (a fresh
   *  press). The accumulated base resets — a plain press discards a
   *  split selection wholesale (Excel's rule). */
  function setSelection(cell: { row: number; column: number }): void {
    selectionAnchor.value = { ...cell }
    selectionExtent.value = { ...cell }
    // A fresh press arms a pointer drag — until proven otherwise the
    // rectangle that grows from here follows the eye. The interval
    // extenders re-state the flag as false on their own next call.
    rectangleFollowsEye.value = true
    selectionBase.value = cellSet()
    selectedCells.value = cellSet()
  }

  /** The standing rectangle folded into a base copy — the shared first
   *  step of both toggle entries (a cell toggle and a row toggle read
   *  the selection as the eye sees it before flipping their keys). */
  function baseWithRectangle(): CellSet {
    const base = cellSetClone(selectionBase.value)
    const anchor = selectionAnchor.value
    const extent = selectionExtent.value
    if (anchor && extent) {
      for (const [row, columns] of rectangleCells(anchor, extent)) {
        for (const column of columns) cellSetAdd(base, row, column)
      }
    }
    return base
  }

  /** Ctrl+click: toggle one cell in or out of the accumulated base —
   *  the split selection's entry. A finished rectangle is merged into
   *  the base first: the toggle's starting point is the selection as
   *  the eye sees it (base plus the rectangle still drawn on top), or
   *  first toggle after a drag would discard the rectangle. The cell
   *  becomes the anchor too, so a later shift+extend draws its
   *  rectangle from here. */
  function toggleCell(cell: { row: number; column: number }): void {
    const base = baseWithRectangle()
    cellSetToggle(base, cell.row, cell.column)
    selectionBase.value = base
    selectionAnchor.value = { ...cell }
    selectionExtent.value = { ...cell }
    selectedCells.value = base
  }

  /** Move the extent alone (a started drag, a shift extend) and
   *  re-materialize the set: the base plus the active rectangle. Only
   *  the pointer drag sweeps by eye — the shift/keyboard/row spans
   *  keep their interval (default false). An unchanged extent leaves
   *  the set wholesale — the drag loop and the hover path both restate
   *  the standing cell, and downstream derivations key on the set's
   *  identity. */
  function extendSelection(
    cell: { row: number; column: number },
    followsEye = false,
  ): void {
    rectangleFollowsEye.value = followsEye
    const standing = selectionExtent.value
    if (standing?.row === cell.row && standing?.column === cell.column) return
    const anchor = selectionAnchor.value
    selectionExtent.value = { ...cell }
    if (!anchor) return
    expandSelection(anchor, { ...cell }, selectionBase.value, followsEye)
  }

  /** Keyboard extension: the anchor is ensured from the pre-move
   *  focus, the extent moves to the post-move focus. */
  function ensureSelectionAnchor(): void {
    if (!selectionAnchor.value && focusedCell.value) {
      selectionAnchor.value = { ...focusedCell.value }
    }
  }

  // The mutex invariants (SPEC-grid-layers.md §6.3): editing excludes
  // the selection and the pick; a pick excludes the focus and the
  // selection. Every gesture entry restores them — the invariant
  // battery in the spec suite goes red when a gesture forgets one.
  function clearSelection(): void {
    selectionAnchor.value = null
    selectionExtent.value = null
    selectionBase.value = cellSet()
    selectedCells.value = cellSet()
  }

  // --- edit session ---

  /** A key-column member — the provable-failure exclusions read this. */
  const isKeyColumn = (index: number): boolean =>
    props.primaryKeys?.includes(props.columns[index]?.name ?? '') === true

  /** An edit-fill capture in the machine's numeric address space. */
  interface FillCapture {
    rows: number[]
    cells: Array<{ row: number; column: number }>
  }

  const captureAsCellSet = (capture: FillCapture): CellSet => {
    const set = cellSet()
    for (const { row, column } of capture.cells) cellSetAdd(set, row, column)
    return set
  }

  function beginEdit(replace = false, fill?: FillCapture | null): void {
    if (!props.editable) return
    const cell = focusedCell.value
    if (cell && props.deletedRows?.has(cell.row)) return
    // The one choke point for every entry (click, F2/Enter, the typing
    // arm, double-click, the pick's fill): a no-edit column's cells
    // act directly and never open a text session.
    if (cell && host.editBlocked?.(cell.column, cell.row)) return
    const raw = cell ? (props.rows[cell.row]?.[cell.column] ?? null) : null
    // Entering edit is a focus act — focus outranks the selection, so
    // the selection is spent (its tint would fight the editor ring).
    // A spanning selection is captured first: committing the edit
    // fills every selected cell, one value — a picked column is the
    // same contract (its scope is every loaded row of the column).
    // The typing entry replaces (the spreadsheet convention — one
    // value for the whole selection, not the focused cell's original
    // plus keystrokes); the caret entries (F2, Enter, double-click)
    // edit the focused original, and their commit broadcasts it —
    // edit one, apply to all. An explicit fill (the pick's typing
    // entry) wins: setFocus spends the pick before this runs, so the
    // scope cannot be re-derived here.
    const capture = fill !== undefined ? fill : selectionScopeCells()
    editFill.value = capture ? namedScope(capture) : null
    fillPendingKeys.value = capture ? captureAsCellSet(capture) : cellSet()
    // A NULL cell edits from empty: appending to the 'NULL' placeholder
    // would stage its literal text.
    const initial = replace && editFill.value ? '' : host.focusDisplay(raw)
    clearSelection()
    selectedColumns.value = new Set()
    editing.value = true
    editDraft.value = initial
    editBaseline.value = initial
    publishedDraft = null
    draftUndoStack.length = 0
    draftRedoStack.length = 0
    // Sync the input before returning: the typing entry's first
    // keystroke arrives before Vue re-renders, so both the stale value
    // and the selected-state readonly must go now, or that keystroke
    // is lost.
    if (cell) host.stageEditValue(cell.row, cell.column, initial, false)
    // The caret keeps the position its entry left: navigation and a
    // click on a fresh cell leave it at the tail (the input mounts after
    // the click, so the native caret placement never happens); a click
    // on the already-selected cell parks it at the insertion spot; a
    // dblclick selects the whole value.
  }

  /** The widget picks (the combo, the calendar, the time merge)
   *  replace the draft directly; the publication policy is the
   *  typing path's — one funnel, the commit normalizes. */
  function replaceDraft(text: string): void {
    setDraft(text)
    publishDraft()
  }

  /** Commit the session. False = the draft was rejected (an editor's
   *  red state) and the session SURVIVES — Enter keeps the user in the
   *  cell to fix the value; the focus-leaving callers cancel instead,
   *  a rejected draft never leaves the grid through a blur. */
  function commitEdit(): boolean {
    const cell = focusedCell.value
    if (!editing.value || !cell) return true
    const column = props.columns[cell.column]
    let text = editDraft.value
    if (column && host.resolveEdit) {
      const resolved = host.resolveEdit(cell.column, editDraft.value)
      if (resolved === null) return false
      text = resolved
    }
    editing.value = false
    publishedDraft = null
    // Entering edit without a keystroke changes nothing (a NULL cell's
    // empty draft would otherwise stage '' on a plain F2 + Enter).
    if (column && editDraft.value !== editBaseline.value) {
      const fill = editFill.value
      if (fill) host.events.selectionFill({ text, selection: fill })
      else host.events.cellEdit({ row: cell.row, column: column.name, text })
    }
    editFill.value = null
    fillPendingKeys.value = cellSet()
    return true
  }

  function cancelEdit(): void {
    // Removing the input can interrupt composition without a compositionend event.
    composing.value = false
    editing.value = false
    editFill.value = null
    fillPendingKeys.value = cellSet()
    publishedDraft = null
  }

  /** The publication policy in one address: every draft change reaches
   *  the staging hosts in real time, so the toolbar surfaces and the cell tints
   *  follow while typing. The raw draft goes out (an editor's
   *  normalization belongs to the commit); a fill session holds its
   *  broadcast for the commit, and IME composition text never leaves. */
  function publishDraft(): void {
    if (!editing.value || editFill.value || composing.value) return
    if (editDraft.value === publishedDraft) return
    const cell = focusedCell.value
    const column = cell ? props.columns[cell.column] : undefined
    if (!cell || !column) return
    publishedDraft = editDraft.value
    host.events.cellEdit({ row: cell.row, column: column.name, text: editDraft.value })
  }

  /** Kill the session and withdraw its keystroke trail: staging the
   *  baseline back relies on the staging engine dropping equal values,
   *  so the hosts end up back where the session found them. Every
   *  user-facing exit that a rejected draft can take routes here; the
   *  epoch abort takes cancelEdit directly — the buffer is already
   *  gone and the coordinates are stale. */
  function abandonEdit(): void {
    const cell = focusedCell.value
    const column = cell ? props.columns[cell.column] : undefined
    if (cell && column && !editFill.value && publishedDraft !== null) {
      host.events.cellEdit({
        row: cell.row,
        column: column.name,
        text: editBaseline.value,
      })
    }
    cancelEdit()
  }

  /** The draft mirrored into every captured cell while the session runs,
   *  keystroke by keystroke — the batch effect is the gesture's whole
   *  point, and deferring the sibling cells' paint to the commit reads as
   *  "only the focused cell changed". Null outside an active pending cell
   *  (the caller falls back to the cell's own value). */
  function pendingFillText(row: number, column: number): string | null {
    if (!editing.value) return null
    if (!cellSetHas(fillPendingKeys.value, row, column)) return null
    return editDraft.value
  }

  // --- focus checkpoint: the only writers of the focused cell ---

  function setFocus(row: number, column: number): void {
    // A cell focus supersedes the column pick: the finer-grained pick
    // wins, same as the spreadsheet convention.
    selectedColumns.value = new Set()
    const current = focusedCell.value
    // Re-pressing the focused cell keeps the user's caret/selection —
    // the swap-in would otherwise re-select and wipe it. Deliberately
    // before the edit settle: pressing the cell being edited keeps
    // the session.
    if (current && current.row === row && current.column === column) return
    // Moving the shared input to another cell need not trigger blur. Settle the
    // previous edit first and discard any unfinished IME composition.
    if (editing.value) {
      if (composing.value || !commitEdit()) abandonEdit()
    }
    focusedCell.value = { row, column }
  }

  /** Dropping the focus entirely (a column pick, Escape from a bare
   *  focus). Commits a dangling edit first — the coordinates are
   *  still valid here, unlike a data refresh, which aborts. */
  function clearFocus(): void {
    if (editing.value) {
      if (composing.value || !commitEdit()) abandonEdit()
    }
    focusedCell.value = null
  }

  function moveFocus(rowDelta: number, columnDelta: number): void {
    const cell = focusedCell.value
    if (!cell) return
    const row = Math.min(props.rows.length - 1, Math.max(0, cell.row + rowDelta))
    // Columns walk the display order (pins pull columns to the front):
    // the arrow key's "next" must be whatever sits next to the eye,
    // not the table's declaration neighbor.
    const order = displayOrder()
    const position = order.indexOf(cell.column)
    const column = order[Math.min(order.length - 1, Math.max(0, position + columnDelta))]
    setFocus(row, column)
    // Scroll even when clamped to the same cell: the focus can sit
    // outside the viewport after a scroll, and the boundary stroke is
    // the user's way back.
    void nextTick(() => host.scrollCellIntoView(row, column))
  }

  // --- pointer actions ---

  /** A press anchors a potential drag (the release-side click that
   *  follows a no-drag press drops it again) and takes the focus
   *  (Excel's active cell); Shift+press spans from the current
   *  anchor. A started drag moves the extent alone — the focus stays
   *  put on the press origin, so the drag never disturbs the caret or
   *  the preview dock. */
  function pressCell(event: MouseEvent, row: number, column: number): void {
    if (event.button !== 0) return
    // A press inside the focused input is native caret/text-selection
    // territory — dragging from there never starts a cell selection.
    if ((event.target as HTMLElement).closest('input')) {
      // A bare press is still a focus act: the selection spends on the
      // press, not on the click that follows (Shift keeps extending).
      if (!event.shiftKey) clearSelection()
      return
    }
    // The press default is ours to skip (see focus ownership above).
    event.preventDefault()
    // Ctrl+press toggles one cell into the split selection — no drag
    // arms from it (a rectangle producer starting on a toggle would
    // read as the toggle leaking).
    if (event.ctrlKey || event.metaKey) {
      toggleCell({ row, column })
      setFocus(row, column)
      return
    }
    if (event.shiftKey) {
      ensureSelectionAnchor()
      extendSelection({ row, column })
      setFocus(row, column)
      return
    }
    cellDrag.press(event)
    setSelection({ row, column })
    setFocus(row, column)
  }

  function hoverCell(event: MouseEvent, row: number, column: number): void {
    if (!cellDrag.armed.value || !(event.buttons & 1)) return
    if (cellDrag.admit(event)) extendSelection({ row, column }, true)
  }

  function clickCell(event: MouseEvent, row: number, column: number): void {
    const toggle = event.ctrlKey || event.metaKey
    if (!event.shiftKey && !toggle) clearSelection()
    // Re-clicking the cell being edited keeps the session (setFocus
    // early-returns; re-entering would reset the draft to baseline).
    const sameCell =
      focusedCell.value?.row === row && focusedCell.value?.column === column
    setFocus(row, column)
    // Single click goes straight to edit (Navicat/DataGrip model): a
    // cell you point at is a cell you can type into. Drag-select never
    // reaches here (no click on a moved press), Shift+click extends the
    // selection instead, Ctrl+click toggles a cell — neither enters
    // edit — and keyboard navigation keeps the bare selected state;
    // typing there still enters edit.
    if (!toggle && !event.shiftKey && (!editing.value || !sameCell)) {
      // A no-edit column takes the plain click as its activation (the
      // checkbox toggle): the whole cell is the target, the control
      // inside is display only. A deleted row stays inert.
      if (host.editBlocked?.(column, row)) {
        if (!props.deletedRows?.has(row)) host.events.cellActivate({ row, column })
        return
      }
      beginEdit()
    }
  }

  /** Double-click enters edit with the whole value selected — the
   *  replace entry, where plain typing appends. */
  function doubleClickCell(): void {
    beginEdit()
    const cell = focusedCell.value
    if (editing.value && cell) host.selectEditValue(cell.row, cell.column)
  }

  /** Any release ends the drag — including one outside the grid,
   *  which is why the component mounts this on the document, not on
   *  a cell. A press that never crossed the dead zone was a click:
   *  its anchor goes back (the release-side click may not fire — the
   *  twitch moved the up-target to a neighboring cell). */
  function endDrag(): void {
    if (cellDrag.armed.value && !cellDrag.started.value) clearSelection()
    cellDrag.end()
  }

  /** The drag cannot survive a deactivation (KeepAlive tab switch):
   *  the release will never come. */
  function resetDrag(): void {
    cellDrag.end()
    rowDrag.end()
  }

  /** The right-clicked cell is also the anchor: once the menu closes,
   *  keyboard nav and the preview panel continue from it. */
  function contextMenuCell(
    event: MouseEvent,
    column: string,
    columnIndex: number,
    value: unknown,
    rowIndex: number,
  ): void {
    // Windows rule: a right-click inside the spanning selection keeps
    // it — the menu then acts on the selection, whose bounds and TSV
    // travel in the payload. The containment test is a set lookup (the
    // set's own basis); a picked column counts too — every cell of it
    // is inside the pick. An inspection click must not tax finished
    // work; outside the selection the click re-anchors as before.
    if (
      cellSetHas(selectedCells.value, rowIndex, columnIndex) ||
      selectedColumns.value.has(columnIndex)
    ) {
      host.events.cellMenu({
        x: event.clientX,
        y: event.clientY,
        row: rowIndex,
        column,
        value,
        selectionText: selectionText(),
        selection: selectionScope(),
      })
      return
    }
    clearSelection()
    setFocus(rowIndex, columnIndex)
    host.events.cellMenu({
      x: event.clientX,
      y: event.clientY,
      row: rowIndex,
      column,
      value,
      selectionText: null,
      selection: null,
    })
  }

  /** Clicking a header picks the whole column — the editing convention
   *  (select, then act) that batch column edits build on. A plain
   *  click replaces the pick; Ctrl/Cmd+click toggles the column into
   *  it (multi-column selection — the same convention as Ctrl+click in
   *  the cell grid). Clearing the cell focus on pick is what routes
   *  typing to the column channel instead of the cell editor. The pick
   *  also strands DOM focus on the body (the focused cell's input
   *  unmounts) — parking it on the viewport keeps clipboard and key
   *  events bubbling from inside the grid. */
  function pickColumn(columnIndex: number, toggle: boolean): void {
    const next = new Set<number>(toggle ? selectedColumns.value : [])
    if (next.has(columnIndex)) next.delete(columnIndex)
    else next.add(columnIndex)
    selectedColumns.value = next
    clearFocus()
    clearSelection()
    host.focusViewport()
  }

  function selectColumn(columnIndex: number): void {
    pickColumn(columnIndex, false)
  }

  function toggleColumn(columnIndex: number): void {
    pickColumn(columnIndex, true)
  }

  /** The visible-row rectangle between two rows — the row selection's
   *  one shape, shared by the shift entry and the gutter drag. */
  function spanRows(anchorRow: number, row: number): void {
    const order = displayOrder()
    if (order.length === 0) return
    selectionAnchor.value = { row: Math.min(anchorRow, row), column: order[0] }
    extendSelection({ row: Math.max(anchorRow, row), column: order[order.length - 1] })
  }

  /** A press on the row gutter: the whole visible row becomes the
   *  selection — a rectangle spanning the display order, so the row
   *  runs on the cell selection's own machinery (copy, clear, fill, the
   *  menu scope) with no third state to govern. Ctrl toggles the row
   *  into the accumulated base; Shift spans rows from the anchor (the
   *  anchor projects to its row — the gutter speaks rows, not cells).
   *  A plain press also arms a drag: moving down the gutter extends
   *  the span. The focus moves onto the row so the keyboard stays
   *  active. */
  function pressRowHeader(event: MouseEvent, row: number): void {
    if (event.button !== 0) return
    event.preventDefault()
    const order = displayOrder()
    if (order.length === 0) return
    const first = order[0]
    const last = order[order.length - 1]
    if (event.ctrlKey || event.metaKey) {
      // Row-level toggle: merge the current rectangle into the base first,
      // then the row's keys go in or out as one unit.
      const base = baseWithRectangle()
      const allIn = order.every((column) => cellSetHas(base, row, column))
      for (const column of order) {
        if (allIn) cellSetDelete(base, row, column)
        else cellSetAdd(base, row, column)
      }
      selectionBase.value = base
      selectionAnchor.value = { row, column: first }
      selectionExtent.value = { row, column: last }
      selectedCells.value = base
    } else if (event.shiftKey) {
      spanRows(selectionAnchor.value?.row ?? focusedCell.value?.row ?? row, row)
    } else {
      setSelection({ row, column: first })
      extendSelection({ row, column: last })
      // Unlike the cell drag, a row press is already a selection — a
      // no-drag release keeps it; the arm only serves the span drag.
      rowDragAnchor.value = row
      rowDrag.press(event)
    }
    const column = focusedCell.value?.column
    setFocus(row, column !== undefined && order.includes(column) ? column : first)
  }

  /** The whole table as one rectangle — the corner menu's item and
   *  Ctrl+A's verb, completing the span grammar (a header press picks
   *  a column, the gutter a row, this everything). */
  function selectTable(): void {
    const order = displayOrder()
    if (order.length === 0 || props.rows.length === 0) return
    setSelection({ row: 0, column: order[0] })
    extendSelection({ row: props.rows.length - 1, column: order[order.length - 1] })
  }

  /** Whether every displayed cell is selected — the toggle's read
   *  side, so the corner menu can name its next step. */
  const isAllSelected = computed(() => {
    const order = displayOrder()
    if (order.length === 0 || props.rows.length === 0) return false
    return cellSetSize(selectedCells.value) === props.rows.length * order.length
  })

  /** The toggle's other half: a whole-table selection collapses to
   *  nothing. */
  function toggleSelectAll(): void {
    if (isAllSelected.value) clearSelection()
    else selectTable()
  }

  /** Hover over a gutter row while the row drag runs — the row-shaped
   *  sibling of hoverCell: the shared gate (contract's dragGate), so a
   *  click's twitch never spans a second row. The span follows the
   *  pointer wherever it goes over the grid — the gutter is where the
   *  drag starts, not where it must stay (the auto-scroll frame's
   *  hit-test reads the row from any column). */
  function hoverRowHeader(event: MouseEvent, row: number): void {
    if (!rowDrag.armed.value || !(event.buttons & 1)) return
    if (rowDrag.admit(event)) spanRows(rowDragAnchor.value ?? row, row)
  }

  /** Any release ends the gutter drag — mounted on the document by the
   *  host, like endDrag: the release may happen outside the gutter. The
   *  standing selection stays (the press already made it). */
  function endRowDrag(): void {
    rowDrag.end()
  }

  // --- keyboard ---

  /** Modifier combos (word jumps, selection extend) keep native caret
   *  behavior — only bare arrows hand over to the grid. */
  function hasModifier(event: KeyboardEvent): boolean {
    return event.shiftKey || event.ctrlKey || event.metaKey || event.altKey
  }

  /** Ctrl/Cmd/Alt combos have no cell meaning in the selected state
   *  (they stay native); in edit they keep the native word-jump
   *  behavior. Shift alone spans the selection. */
  function hasWordModifier(event: KeyboardEvent): boolean {
    return event.ctrlKey || event.metaKey || event.altKey
  }

  /** The selection object as TSV: the set's bounding rectangle,
   *  display-ordered columns, gaps reading as empty cells (Excel's
   *  clipboard rule for split selections — the block stays
   *  paste-friendly), else the focused cell alone. NULL reads as
   *  empty — the clipboard carries paste-friendly semantics, not the
   *  grid's display convention. A value carrying a tab, a newline or
   *  a quote travels quoted (spreadsheetField — parsePasteMatrix's
   *  own grammar), so the frame holds and a paste restores the value
   *  whole. */
  function selectionText(): string | null {
    const cells = selectedCells.value
    const field = (value: unknown): string =>
      value === null || value === undefined
        ? ''
        : isBinaryValue(value)
          ? binaryLabel(value)
          : spreadsheetField(String(value))
    if (cells.size === 0) {
      // Picked columns copy as their own TSV block, display-ordered —
      // the pick is a selection for every clipboard consumer.
      const picks = displayOrder().filter((index) => selectedColumns.value.has(index))
      if (picks.length > 0 && props.rows.length > 0) {
        return props.rows.map((row) => picks.map((column) => field(row?.[column])).join('\t')).join('\n')
      }
      const focus = focusedCell.value
      return focus ? field(props.rows[focus.row]?.[focus.column]) : null
    }
    const order = displayOrder()
    const slotOfData = new Map(order.map((index, slot) => [index, slot]))
    let r1 = Infinity
    let r2 = -1
    let s1 = Infinity
    let s2 = -1
    for (const [row, rowColumns] of cells) {
      for (const column of rowColumns) {
        r1 = Math.min(r1, row)
        r2 = Math.max(r2, row)
        const slot = slotOfData.get(column) ?? order.length
        s1 = Math.min(s1, slot)
        s2 = Math.max(s2, slot)
      }
    }
    // The bounding range, not just the selected columns: a gap reads
    // as an empty cell — the block keeps its shape (Excel's rule).
    const cols = order.filter((_, slot) => slot >= s1 && slot <= s2)
    const lines: string[] = []
    for (let row = r1; row <= r2; row++) {
      const parts = cols.map((column) =>
        cellSetHas(cells, row, column) ? field(props.rows[row]?.[column]) : '',
      )
      lines.push(parts.join('\t'))
    }
    return lines.join('\n')
  }

  /** Keydown on the focused cell's input. */
  function cellKeydown(event: KeyboardEvent): void {
    if (!focusedCell.value) return
    // While composing, Enter/Esc/Tab belong to the IME (confirm or
    // cancel the composition), not to the grid — treating them as
    // commit/cancel/reply would rip the edit out mid-composition.
    if (composing.value && ['Enter', 'Escape', 'Tab'].includes(event.key)) return
    if (event.key === 'Escape') {
      event.preventDefault()
      if (editing.value) abandonEdit()
      else {
        clearFocus()
        clearSelection()
      }
      return
    }
    if (event.key === 'F2' || (event.key === 'Enter' && !editing.value)) {
      event.preventDefault()
      beginEdit()
      return
    }
    // Space on a no-edit column activates its cell directly (the
    // checkbox toggle). The prevent also suppresses the native
    // checkbox toggle — without it a focused native box would flip
    // twice, once natively and once through the host.
    if (
      !editing.value &&
      event.key === ' ' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      host.editBlocked?.(focusedCell.value.column, focusedCell.value.row)
    ) {
      event.preventDefault()
      host.events.cellActivate({
        row: focusedCell.value.row,
        column: focusedCell.value.column,
      })
      return
    }
    if (event.key === 'Enter' && editing.value) {
      event.preventDefault()
      // A rejected draft (an editor's red state) keeps the session —
      // moving down is not a way out of a bad value; Escape is.
      if (!commitEdit()) return
      clearSelection()
      moveFocus(1, 0)
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault() // grid navigation, not focus-chain walking
      if (editing.value && !commitEdit()) abandonEdit()
      clearSelection()
      moveFocus(0, event.shiftKey ? -1 : 1)
      return
    }
    // Ctrl/Cmd+C copies the selection object (range, or the focused
    // cell) as TSV. While editing the caret owns the stroke — native
    // text copy inside the input. Shift/Alt variants stay native.
    if (
      !editing.value &&
      !composing.value &&
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      !event.altKey &&
      (event.key === 'c' || event.key === 'C')
    ) {
      const text = selectionText()
      if (text !== null) {
        event.preventDefault()
        copyText(text)
      }
      return
    }
    // Ctrl/Cmd+A selects the whole table — the corner menu's item on
    // the keyboard. While editing the caret owns the stroke (native
    // select-text), the same rule copy follows.
    if (
      !editing.value &&
      !composing.value &&
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      !event.altKey &&
      (event.key === 'a' || event.key === 'A')
    ) {
      event.preventDefault()
      selectTable()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      // Vertical arrows never move a single-line input's caret, so they
      // walk the grid in both modes — except mid-IME, where they drive
      // the candidate list. Leaving edit commits first (Tab/Enter rule).
      if (editing.value && (composing.value || hasModifier(event))) return
      event.preventDefault()
      if (editing.value && !commitEdit()) abandonEdit()
      if (event.shiftKey) {
        ensureSelectionAnchor()
      } else {
        clearSelection()
      }
      moveFocus(event.key === 'ArrowDown' ? 1 : -1, 0)
      const moved = focusedCell.value
      if (event.shiftKey && moved) extendSelection(moved)
      return
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      // In edit the horizontal arrows belong to the caret alone (the
      // vertical strokes still walk the grid; leaving edit is
      // Enter/Esc/Tab/click).
      if (editing.value) return
      // Selected state: arrows walk the grid, same as the vertical
      // ones (the caret belongs to the edit state now — moving it
      // invisibly here read as a dead key); Shift spans the
      // selection instead. Word-jump modifiers have no cell meaning
      // in this state and stay native.
      if (hasWordModifier(event)) return
      event.preventDefault()
      const columnDelta = event.key === 'ArrowLeft' ? -1 : 1
      if (event.shiftKey) {
        ensureSelectionAnchor()
        moveFocus(0, columnDelta)
        const moved = focusedCell.value
        if (moved) extendSelection(moved)
      } else {
        clearSelection()
        moveFocus(0, columnDelta)
      }
    }
    // PageUp/PageDown stride by the viewport's row budget — the
    // vertical arrows' big sibling, under the arrows' edit rule (a
    // single-line input has no page of its own; IME and modifier
    // guards mirror the vertical pair). Absent budget: native.
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      const page = host.viewportRows?.() ?? 0
      if (page <= 0) return
      if (editing.value && (composing.value || hasModifier(event))) return
      event.preventDefault()
      if (editing.value && !commitEdit()) abandonEdit()
      if (event.shiftKey) ensureSelectionAnchor()
      else clearSelection()
      moveFocus(event.key === 'PageDown' ? page : -page, 0)
      const moved = focusedCell.value
      if (event.shiftKey && moved) extendSelection(moved)
      return
    }
    // Home/End move to the row's edges, Ctrl/Cmd spans to the table's
    // corners; Shift extends to wherever the focus ended up, like the
    // arrows. In edit the caret owns the pair (line-home/-end), so
    // they act only outside a session; Alt combos stay native.
    if (
      !editing.value &&
      !composing.value &&
      !event.altKey &&
      (event.key === 'Home' || event.key === 'End')
    ) {
      event.preventDefault()
      const order = displayOrder()
      const home = event.key === 'Home'
      const vertical = event.ctrlKey || event.metaKey
      if (event.shiftKey) ensureSelectionAnchor()
      else clearSelection()
      moveFocus(
        vertical ? (home ? -props.rows.length : props.rows.length) : 0,
        home ? -order.length : order.length,
      )
      const moved = focusedCell.value
      if (event.shiftKey && moved) extendSelection(moved)
      return
    }
    // Delete (and Backspace under a spanning selection — the
    // spreadsheet treats the pair as one clear verb) clears every
    // scope cell: the cell-sized verb for the selection's own
    // granularity. On a BARE focus Backspace is not this verb — it
    // falls past to the typing entry (trim the focused original's
    // last char; a whole-value clear is Ctrl+A + Delete territory).
    // Ctrl/Cmd+Delete stages the row delete, one modifier heavier
    // than the verb it outweighs; Ctrl/Cmd+Backspace stays native
    // (the editor's word-delete muscle memory, not a row verb).
    // Shift/Alt variants have no cell meaning; the host owns both
    // state machines.
    if (
      !editing.value &&
      (event.key === 'Delete' || (event.key === 'Backspace' && selectionScope() !== null))
    ) {
      if (!props.editable || event.altKey || event.shiftKey) return
      if ((event.ctrlKey || event.metaKey) && event.key === 'Delete') {
        event.preventDefault()
        const focus = focusedCell.value
        if (focus) host.events.rowDelete({ row: focus.row, selection: selectionScope() })
        return
      }
      if (event.ctrlKey || event.metaKey) return
      event.preventDefault()
      const focus = focusedCell.value
      // A bare focus (no spanning selection, no pick) is the single-cell
      // scope — the selection degrades to the focus, same as copy does.
      const scope = selectionScope() ?? (focus ? { rows: [focus.row], cells: namedCells([focus]) } : null)
      if (!scope || !focus) return
      host.events.selectionClear({ selection: scope })
      return
    }
    // Printable keys, Backspace, and the Windows IME's Process keydown
    // (IMEs report every composed stroke as key='Process' — without
    // this arm the session never opens and the composition text ends
    // up in a readonly input) start an edit at the caret, which
    // navigation left at the tail (append/trim; a spanning selection
    // replaces — see beginEdit). Clearing a whole value is Ctrl+A +
    // Delete territory, not one stroke.
    if (
      !editing.value &&
      ((event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) ||
        event.key === 'Backspace' ||
        event.key === 'Process')
    ) {
      beginEdit(true)
    }
  }

  /** Active draft sync from the edit input: the DOM paints marks, the
   *  draft stays raw (see draftFromInput). */
  function editInput(event: Event): void {
    setDraft(draftFromInput(editDraft.value, (event.target as HTMLInputElement).value))
    publishDraft()
  }

  /** The input's mutation gate: readonly stays inert, and the native
   *  undo/redo never applies — the draft's own stacks answer it (the
   *  caret parks at the tail after a restore; the input re-renders
   *  from the restored draft). */
  function editBeforeinput(event: InputEvent): void {
    if (!editing.value) {
      event.preventDefault()
      return
    }
    if (event.inputType === 'historyUndo') {
      event.preventDefault()
      undoDraft()
    } else if (event.inputType === 'historyRedo') {
      event.preventDefault()
      redoDraft()
    }
  }

  /** Copy and cut inside the focused input ship raw text: the DOM
   *  paints marks, so the native clipboard text would carry literal
   *  glyphs. The painted selection maps back to raw — the draft while
   *  editing, the cell's stored value otherwise (a leftover session
   *  draft must never answer a selected-state copy). A cut removes
   *  the range itself — preventDefault cancels the native delete
   *  along with the copy, and the splice re-renders the input from
   *  the draft; a readonly field has no session, so the cut ships
   *  only. */
  function editCopy(event: ClipboardEvent): void {
    const raw = focusedSelectionRaw(event.target as HTMLInputElement)
    if (raw === null) return
    event.clipboardData?.setData('text/plain', raw)
    event.preventDefault()
  }

  function editCut(event: ClipboardEvent): void {
    const input = event.target as HTMLInputElement
    const raw = focusedSelectionRaw(input)
    if (raw === null) return
    event.clipboardData?.setData('text/plain', raw)
    event.preventDefault()
    if (!editing.value) return
    const painted = paintCellText(editDraft.value)
    setDraft(
      editDraft.value.slice(0, painted.offsets[input.selectionStart ?? 0]) +
        editDraft.value.slice(painted.offsets[input.selectionEnd ?? 0]),
    )
    publishDraft()
  }

  /** The focused input's painted selection mapped back to raw text. */
  function focusedSelectionRaw(input: HTMLInputElement): string | null {
    const start = input.selectionStart ?? 0
    const end = input.selectionEnd ?? 0
    if (end <= start) return null
    if (editing.value) return rawSelection(editDraft.value, start, end)
    const cell = focusedCell.value
    if (!cell) return null
    const stored = props.rows[cell.row]?.[cell.column] ?? null
    return rawSelection(host.focusDisplay(stored), start, end)
  }

  function editBlur(event?: FocusEvent): void {
    // The edit spec's default: leaving the cell commits it. Esc already
    // dropped out of edit mode; IME composition aborts half-typed input.
    // A rejected draft cannot survive a blur — the caret is gone — so
    // it cancels back to the cell's stored value. A blur into the
    // session's own surfaces (an overlay input) keeps the session.
    if (event && host.editBlurExcused?.(event)) return
    if (editing.value && !composing.value && !commitEdit()) abandonEdit()
  }

  function compositionStart(): void {
    composing.value = true
  }

  function compositionEnd(): void {
    composing.value = false
    publishDraft()
  }

  /** Document-level keys while a column is picked — the pick cleared
   *  the cell focus, so nothing else owns the keyboard: Escape drops
   *  the pick (its only keyboard exit); a typing stroke (printable,
   *  Backspace, the IME's Process) opens the fill session IN the grid,
   *  the pick itself as the captured scope — the same session a cell
   *  selection's typing gets, mirrored in real time down the picked columns.
   *  Strokes aimed at some control's own input — filter bar, menus,
   *  dialogs — are that control's. */
  function columnKeydown(event: KeyboardEvent): void {
    if (selectedColumns.value.size === 0 || editing.value) return
    const target = event.target as HTMLElement | null
    if (target?.closest?.('button, [role="dialog"], [role="menu"], [role="listbox"]')) return
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
    ) {
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      selectedColumns.value = new Set()
      return
    }
    // Ctrl/Cmd+C copies the picked column — the same selectionText the
    // cell grid's copy speaks (the pick is a selection). Under a pick
    // the focused cell's input is unmounted, so cellKeydown cannot
    // serve this stroke; Shift/Alt variants stay native.
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      !event.altKey &&
      (event.key === 'c' || event.key === 'C')
    ) {
      const text = selectionText()
      if (text !== null) {
        event.preventDefault()
        copyText(text)
      }
      return
    }
    // Delete (or Backspace — same clear verb) clears the picked
    // columns' cells; the Ctrl/Cmd modifier deletes the rows they
    // touch — the same verb pair the cell selection's keyboard
    // speaks, so one model serves every selection shape. Key columns
    // drop out: one pasted value across a key member, or a nulled
    // one, is a provable failure.
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (!props.editable || event.altKey || event.shiftKey) return
      event.preventDefault()
      const picks = displayOrder().filter(
        (index) => selectedColumns.value.has(index) && !isKeyColumn(index),
      )
      if (picks.length === 0 || props.rows.length === 0) return
      const rows = props.rows.map((_, row) => row)
      const scope = {
        rows,
        cells: namedCells(rows.flatMap((row) => picks.map((column) => ({ row, column })))),
      }
      if (event.ctrlKey || event.metaKey) {
        host.events.rowDelete({ row: rows[0], selection: scope })
      } else {
        host.events.selectionClear({ selection: scope })
      }
      return
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return
    if (event.key.length !== 1 && event.key !== 'Backspace' && event.key !== 'Process') return
    if (!props.editable) return
    // The fill covers every picked, writable column (key columns
    // drop out — one value across a key member is duplicate keys);
    // the editor anchors in the first of them, display order.
    const picks = displayOrder().filter(
      (index) => selectedColumns.value.has(index) && !isKeyColumn(index),
    )
    if (picks.length === 0) return
    event.preventDefault()
    // The session needs a rendered host cell for its input — a
    // virtualized offscreen row cannot mount one. The topmost rendered
    // cell of the anchor column hosts it; the scope is captured before
    // setFocus spends the pick (focus outranks it) and is carried into
    // beginEdit as the explicit fill.
    const anchorColumn = picks[0]
    const anchor = topRenderedRow(anchorColumn)
    if (anchor === null) return
    const rows = props.rows.map((_, row) => row)
    const capture = { rows, cells: rows.flatMap((row) => picks.map((column) => ({ row, column }))) }
    setFocus(anchor, anchorColumn)
    beginEdit(true, capture)
    // The opening stroke cannot reach its target through the default
    // path — the target is the viewport, not the input this session
    // just mounted — so a printable key is carried into the draft by
    // hand. The IME's Process is left to its own devices: a
    // composition is bound to the element it started in and cannot be
    // moved.
    if (event.key.length === 1) {
      setDraft(event.key)
    }
  }

  /** The engine's virtual-window read (the command channel). */
  function topRenderedRow(column: number): number | null {
    return host.topRenderedRow(column)
  }

  // --- projections and environment rules ---

  // Active projection of the focused cell — the draft while editing,
  // the merged value otherwise — so the preview dock follows
  // keystroke by keystroke, not only on focus arrival. An undefined
  // passes through: an insert row's untouched cell has no value yet
  // and reads blank dock-side; only an explicit null is the NULL
  // mirror (current pages carry string|null, never undefined).
  const focusedProjection = computed<FocusedProjection | null>(() => {
    const cell = focusedCell.value
    if (!cell) return null
    const column = props.columns[cell.column]
    return {
      row: cell.row,
      column: column?.name ?? '',
      type: column?.type ?? '',
      editable: !!props.editable && !props.deletedRows?.has(cell.row),
      value: editing.value ? editDraft.value : props.rows[cell.row]?.[cell.column],
    }
  })

  watch(focusedProjection, (projection) => {
    host.events.cellFocus(projection)
  })

  // Wait for the editor to display the new cell before placing the caret.
  watch(focusedCell, (cell) => {
    if (!cell) return
    void nextTick(() => host.focusEditInput(cell.row, cell.column))
  })

  // Rows replaced (new page / refresh): the stored coordinates no
  // longer point at what the user clicked, so everything goes — and
  // a dangling edit aborts rather than committing into stale
  // coordinates. The signal is an explicit epoch, not the rows
  // reference: appends keep the prefix (and the state), a refetch of
  // the same query swaps values in place.
  watch(
    () => props.dataEpoch,
    () => {
      cancelEdit()
      focusedCell.value = null
      selectedColumns.value = new Set()
      clearSelection()
      resetDrag()
    },
  )

  // Hiding a column prunes it from the pick (the highlight would point
  // at nothing) and from the set — a selected cell that no longer
  // renders must not be carried along silently in copies and batch actions.
  watch(
    () => props.hiddenColumns,
    (hidden) => {
      if (hidden && selectedColumns.value.size > 0) {
        const hiddenPicks = [...selectedColumns.value].filter((pick) =>
          hidden.includes(props.columns[pick]?.name),
        )
        if (hiddenPicks.length > 0) {
          const next = new Set(selectedColumns.value)
          for (const pick of hiddenPicks) next.delete(pick)
          selectedColumns.value = next
        }
      }
      if (hidden && selectedCells.value.size > 0) {
        const hiddenIndexes = new Set(
          props.columns.flatMap((column, index) => (hidden.includes(column.name) ? [index] : [])),
        )
        if (hiddenIndexes.size === 0) return
        const kept = cellSet()
        for (const [row, columns] of selectedCells.value) {
          for (const column of columns) {
            if (!hiddenIndexes.has(column)) cellSetAdd(kept, row, column)
          }
        }
        // The base follows the prune: a stale base would restore a
        // hidden column on the next extension, and the set would stop
        // matching the current rectangle.
        selectionBase.value = kept
        selectedCells.value = kept
      }
    },
  )

  return {
    // state (rendering and the dev probe read these)
    focusedCell,
    editing,
    composing,
    editDraft,
    editBaseline,
    editDiverged,
    selectionAnchor,
    selectionExtent,
    selectedCells,
    isAllSelected,
    selectedColumn,
    selectedRows,
    selectedColumns,
    fillPendingKeys,
    pendingFillText,
    dragArmed: cellDrag.armed,
    dragStarted: cellDrag.started,
    // abort the open edit without committing — for hosts that
    // programmatically replace the focused cell's content (the staged
    // paste); the draft is stale the moment the buffer is written
    // under it.
    cancelEdit,
    replaceDraft,
    // commit a dangling edit and drop the focus — the deactivation verb
    // (a KeepAlive freeze must not park a focused editor input)
    clearFocus,
    // pointer / keyboard actions (template bindings)
    pressCell,
    hoverCell,
    clickCell,
    doubleClickCell,
    contextMenuCell,
    endDrag,
    resetDrag,
    selectColumn,
    toggleColumn,
    pressRowHeader,
    toggleSelectAll,
    hoverRowHeader,
    endRowDrag,
    cellKeydown,
    columnKeydown,
    editInput,
    editBeforeinput,
    editCopy,
    editCut,
    editBlur,
    compositionStart,
    compositionEnd,
  }
}
