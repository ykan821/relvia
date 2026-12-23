import type { Component } from 'vue'
import type { CellSet } from './cellSelection'

/** The rendered column view: the slot-addressed cell one body row
 *  paints (the Grid body and the canvas body share the shape). */
export interface GridView {
  column: GridColumn
  index: number
  slot: number
  left: number
  width: number
  pinned: boolean
}

/** A cell's icon mark: the glyph a read-only mark cell paints instead
 *  of its text. */
export interface CellIconEntry {
  icon: Component
  class?: string
}

/** One overlay cell above the canvas bitmap: the checkbox control or
 *  the icon glyph — the parts the bitmap cannot draw. `entry` is the
 *  cell's resolved icon (null on a checkbox row), resolved once at
 *  the list build; the template reads it, never re-resolves. */
export interface OverlayCell {
  kind: 'checkbox' | 'icon'
  row: number
  top: number
  left: number
  entry: CellIconEntry | null
  view: GridView
}

/** The engine ⇄ middle-layer decoration mark set
 *  (ARCHITECTURE-FRONTEND.md §1.2). Marks are semantic names; the
 *  engine owns each mark's paint. The set grows by contract
 *  revision, not by call sites. */

/** The grid's local column shape: the name is what cells are
 *  addressed by, the type drives the width and alignment heuristics.
 *  Hosts feed their own column shapes; these two fields are the
 *  engine's entire read. */
export interface GridColumn {
  name: string
  type: string
}

/** Marks a header column can carry. */
export type HeaderMark = 'selected' | 'primary-key'

/** Header decorations: the marks of the column at a raw index. */
export type HeaderDecorations = (index: number) => HeaderMark[]

/** Marks a gutter range can carry. */
export type GutterMark = 'selected'

/** A gutter range's decoration: one inclusive row run. */
export interface GutterRange {
  fromRow: number
  toRow: number
  marks: GutterMark[]
}

/** Marks a body cell can carry. The column-identity marks (primary-key,
 *  foreign-key) are row-independent — columnMarks answers them. */
export type BodyMark =
  | 'selected'
  | 'fill-pending'
  | 'ghost-column'
  | 'primary-key'
  | 'foreign-key'

/** A finished selection handed to the host: every touched row (what
 *  the delete and batch-row verbs act on) and the selected cells as
 *  row + column-name pairs, rows ascending, columns in display order
 *  — a split selection is not an interval, the list is the truth. */
export interface SelectionScope {
  rows: number[]
  cells: Array<{ row: number; column: string }>
}

/** The cell menu's open payload: the clicked cell plus the kept
 *  selection's projection (the TSV for the copy entry, null without a
 *  spanning selection). */
export interface CellMenuPayload {
  x: number
  y: number
  row: number
  column: string
  value: unknown
  selectionText: string | null
  selection: SelectionScope | null
}

/** The row stripe's tone priority, resolved to one tone: deleted > moved >
 *  focused or selected > hovered. The single semantic point the decoration
 *  producer delegates to. */
export function resolveRowTone(
  row: number,
  facts: {
    deleted?: Set<number>
    moved?: Set<number>
    focusedRow: number
    selectedCells: CellSet
    hoveredRow: number
  },
): RowTone | null {
  if (facts.deleted?.has(row)) return 'row-deleted'
  if (facts.moved?.has(row)) return 'row-moved'
  if (facts.focusedRow === row || facts.selectedCells.has(row)) return 'row-focused'
  if (facts.hoveredRow === row) return 'row-hovered'
  return null
}

/** The row stripe's resolved tone — one per the tone priority (deleted > moved
 *  > focused > hovered); the producer merges the sources, the engine
 *  paints. */
export type RowTone = 'row-deleted' | 'row-moved' | 'row-focused' | 'row-hovered'

/** Body decorations: the per-cell mark probe, the column-identity
 *  marks, and the row stripe's resolved tone. Pull per rendered cell —
 *  the visible window only. isMarked answers single-mark queries
 *  without allocating (the hot shadow path runs it five times per
 *  cell). */
export interface BodyDecorations {
  isMarked: (row: number, index: number, mark: BodyMark) => boolean
  /** The column's identity marks (primary-key, foreign-key); the
   *  row-varying marks live in isMarked. */
  columnMarks: (index: number) => BodyMark[]
  rowTone: (row: number) => RowTone | null
}

/** Auto-scroll zone: inside this edge zone the viewport follows the drag,
 *  ramping from rest at the zone's inner edge to full speed at the
 *  viewport edge — deep enough to reach, narrow enough not to fire on
 *  edge-adjacent work. */
export const DRAG_EDGE_PX = 48

/** The press-to-drag upgrade gate's constants, one home for every drag
 *  machine (the cell rectangle, the gutter span, the header reorder):
 *  past the dead zone, and past the delay window unless the move is a
 *  wide swipe. A quick click twitches 5–15px well within 120ms, and
 *  with 28px rows that crosses into a neighboring cell — reading it as
 *  a drag left selections the user never made. */
export const DRAG_DEAD_ZONE_PX = 4
export const DRAG_SWIPE_PX = 16
export const DRAG_DELAY_MS = 120

/** The press-to-drag upgrade gate: distance squared against the dead
 *  zone, then the wide swipe or the held window. */
export function dragGate(distSq: number, elapsedMs: number): boolean {
  if (distSq < DRAG_DEAD_ZONE_PX * DRAG_DEAD_ZONE_PX) return false
  return distSq >= DRAG_SWIPE_PX * DRAG_SWIPE_PX || elapsedMs >= DRAG_DELAY_MS
}
/** Full-speed auto-scroll per frame, per axis: horizontal follows wide
 *  tables (a sweep covers dozens of columns), vertical only 28px rows
 *  — the axes earned different speeds, the horizontal one user-tuned
 *  twice. The horizontal pair serves the header drag's scroll too. */
export const DRAG_SPEED_X_PX = 36
export const DRAG_SPEED_Y_PX = 24

/** The zone's speed ramp: full at the viewport edge and beyond it, at
 *  rest at the zone's inner edge — a flung pointer leaves the viewport,
 *  and distance past the edge must not outrun full speed. The one
 *  formula all three edge scrollers (cell drag, gutter drag, header
 *  drag) speak. */
export function edgeRamp(full: number, depth: number): number {
  return full * Math.min(1, Math.max(0, 1 - depth / DRAG_EDGE_PX))
}

/** The instance's decoration bundle: accessor functions over the
 *  controller's decoration projections. The engine reads them per
 *  rendered cell; the producers live in the controller. */
export interface GridDecorations {
  header: () => HeaderDecorations
  body: () => BodyDecorations
  gutter: () => GutterRange[]
}

/** The grid instance: the assembled machine the controller hands the
 *  engine. The engine renders the view's state and routes gestures to
 *  the handlers; it owns no machine of its own. */
export interface GridInstance {
  view: {
    /** The staging gate as one combined flag: the host's capability
     *  AND not busy. The machine, the engine's paint, and the menu
     *  gates read the one projection. */
    editable: boolean
    focusedCell: { row: number; column: number } | null
    editing: boolean
    composing: boolean
    editDraft: string
    editBaseline: string
    editDiverged: boolean
    selectionAnchor: { row: number; column: number } | null
    selectionExtent: { row: number; column: number } | null
    selectedCells: CellSet
    isAllSelected: boolean
    selectedColumn: number | null
    selectedRows: number[]
    selectedColumns: Set<number>
    dragArmed: boolean
    dragStarted: boolean
    pendingFillText(row: number, index: number): string | null
  }
  decorations: GridDecorations
  handlers: {
    cancelEdit(): void
    /** The widget picks replace the draft directly; the diverged
     *  flag recomputes inside the machine. */
    replaceDraft(text: string): void
    clearFocus(): void
    pressCell(event: MouseEvent, row: number, column: number): void
    hoverCell(event: MouseEvent, row: number, column: number): void
    clickCell(event: MouseEvent, row: number, column: number): void
    doubleClickCell(): void
    contextMenuCell(
      event: MouseEvent,
      column: string,
      index: number,
      value: unknown,
      row: number,
    ): void
    endDrag(event?: MouseEvent): void
    resetDrag(): void
    selectColumn(index: number): void
    toggleSelectAll(): void
    toggleColumn(index: number): void
    pressRowHeader(event: MouseEvent, row: number): void
    hoverRowHeader(event: MouseEvent, row: number): void
    endRowDrag(event?: MouseEvent): void
    cellKeydown(event: KeyboardEvent): void
    editInput(event: Event): void
    editBeforeinput(event: InputEvent): void
    editCopy(event: ClipboardEvent): void
    editCut(event: ClipboardEvent): void
    editBlur(event?: FocusEvent): void
    compositionStart(event: CompositionEvent): void
    compositionEnd(event: CompositionEvent): void
    columnKeydown(event: KeyboardEvent): void
  }
}
