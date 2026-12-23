/** The grid capability wiring — one bundle per grid region: the
 *  selection verbs (fill, clear) and the paste entry with the engine
 *  anchor and the post-paste edit abort. The verbs stay with the host
 *  (the io); the wiring shape is the controller's. The data grid's
 *  current/insert seam router stays with the host too, as do the menu and
 *  the row delete (single-instance wirings, not per-region bundles). */
import { computed, reactive } from 'vue'
import { cellSetHas, cellSetRows } from './cellSelection'
import { focusedAnchor, pasteMatrix, useDraftPaste, type PasteAnchor, type PasteIO } from './draft/paste'
import {
  useDraftClear,
  useDraftFill,
  type ClearPayload,
  type FillPayload,
  type SelectionIO,
} from './draft/verbs'
import { useCellInteraction, type CellInteractionEvents } from './interaction/useCellInteraction'
import type { RowRef } from './draft/refs'
import {
  resolveRowTone,
  type BodyDecorations,
  type BodyMark,
  type GridInstance,
  type GutterRange,
  type HeaderDecorations,
  type HeaderMark,
} from './contract'
import type { GridColumn } from './contract'

/** The engine surface the wiring reads (Grid.vue's expose): the
 *  projections, the verbs, and the command/query channel the machine
 *  bridges through. */
export interface GridEngineSurface {
  focusedCell?: { row: number; column: number } | null
  selectedColumn?: number | null
  cancelEdit: () => void
  focusEditInput: (row: number, column: number) => void
  selectEditValue: (row: number, column: number) => void
  stageEditValue: (row: number, column: number, text: string, readOnly: boolean) => void
  scrollCellIntoView: (row: number, column: number) => void
  topRenderedRow: (column: number) => number | null
  focusViewport: () => void
  viewportRect: () => { left: number; top: number; right: number; bottom: number } | null
  scrollBy: (dx: number, dy: number) => void
  hitTest: (x: number, y: number) => { row: number; column: number } | null
  displayOrder: () => number[]
  slotVisible: (slot: number) => boolean
  viewportRows: () => number
  focusDisplay: (value: unknown) => string
  resolveEdit: (column: number, text: string) => string | null
  editBlurExcused: (event: FocusEvent) => boolean
  editBlocked: (column: number, row: number | null) => boolean
  /** The engine's own transients the decoration producers merge in:
   *  the header drag's ghost column and the pointer's hover stripe. */
  ghostColumn: () => string | null
  hoveredRow: () => number | null
}

/** The data props the machine reads (a subset of the engine's props,
 *  supplied by the host). */
export interface GridInstanceProps {
  rows: unknown[][]
  columns: GridColumn[]
  editable?: boolean
  primaryKeys?: string[]
  /** The relation endpoints (the FK-style cells). */
  fkColumns?: string[]
  /** Rows whose position moved from the source order (the handle verb's
   *  standing mark on the row tint). */
  movedRows?: Set<number>
  deletedRows?: Set<number>
  hiddenColumns?: string[]
  dataEpoch?: number
}

/** The grid instance assembly: the machine lives here (the middle
 *  layer), the engine renders its view and routes gestures back. The
 *  engine surface bridges late — the commands run only after mount.
 *  The props getter's object literal is built whole on every machine
 *  read and the machine reads props during assembly (watch sources
 *  evaluate immediately), so every identifier the literal names must
 *  be declared above the useGridInstance call. */
export function useGridInstance(options: {
  engine: () => GridEngineSurface | null
  props: () => GridInstanceProps
  /** The host's busy flag (a running apply) merged into the editable
   *  gate — the controller owns the merge, the consumers read one
   *  projection. */
  busy?: () => boolean
  events: Partial<CellInteractionEvents>
}): GridInstance {
  const machineEvents: CellInteractionEvents = {
    cellEdit: (payload) => options.events.cellEdit?.(payload),
    cellActivate: (payload) => options.events.cellActivate?.(payload),
    selectionFill: (payload) => options.events.selectionFill?.(payload),
    selectionClear: (payload) => options.events.selectionClear?.(payload),
    cellFocus: (cell) => options.events.cellFocus?.(cell),
    cellMenu: (payload) => options.events.cellMenu?.(payload),
    rowDelete: (payload) => options.events.rowDelete?.(payload),
  }
  /** The staging gate: the host's capability minus its busy window.
   *  The machine props, the engine's paint, and the menu gates read
   *  this one projection. */
  const editable = computed(
    () => options.props().editable === true && !(options.busy?.() ?? false),
  )
  const machineProps = {
    get rows() {
      return options.props().rows
    },
    get columns() {
      return options.props().columns
    },
    get editable() {
      return editable.value
    },
    get primaryKeys() {
      return options.props().primaryKeys
    },
    get deletedRows() {
      return options.props().deletedRows
    },
    get hiddenColumns() {
      return options.props().hiddenColumns
    },
    get dataEpoch() {
      return options.props().dataEpoch
    },
  }
  const machine = useCellInteraction({
    props: machineProps,
    events: machineEvents,
    displayOrder: () => options.engine()?.displayOrder() ?? [],
    slotVisible: (slot) => options.engine()?.slotVisible(slot) ?? true,
    viewportRows: () => options.engine()?.viewportRows() ?? 0,
    focusDisplay: (value) => options.engine()?.focusDisplay(value) ?? String(value ?? ''),
    resolveEdit: (column, text) => options.engine()?.resolveEdit(column, text) ?? text,
    editBlurExcused: (event) => options.engine()?.editBlurExcused(event) ?? false,
    editBlocked: (column, row) => options.engine()?.editBlocked(column, row) ?? false,
    focusEditInput: (row, column) => options.engine()?.focusEditInput(row, column),
    selectEditValue: (row, column) => options.engine()?.selectEditValue(row, column),
    stageEditValue: (row, column, text, readOnly) =>
      options.engine()?.stageEditValue(row, column, text, readOnly),
    scrollCellIntoView: (row, column) => options.engine()?.scrollCellIntoView(row, column),
    topRenderedRow: (column) => options.engine()?.topRenderedRow(column) ?? null,
    focusViewport: () => options.engine()?.focusViewport(),
    viewportRect: () => options.engine()?.viewportRect() ?? null,
    scrollBy: (dx, dy) => options.engine()?.scrollBy(dx, dy),
    hitTest: (x, y) => options.engine()?.hitTest(x, y) ?? null,
  })

  // ---- the decoration producers: the contract's pull surface. The
  // machine state and the host facts merge here; the engine's own
  // transients arrive through the surface queries. The engine paints
  // each mark; it reads no fact directly.

  /** Header marks: the column pick and the primary-key identity, both
   *  matched by column name. */
  const headerDecorations = computed<HeaderDecorations>(() => {
    const picked = machine.selectedColumns.value
    const pkNames = new Set(options.props().primaryKeys ?? [])
    const columns = options.props().columns
    return (index: number) => {
      const marks: HeaderMark[] = []
      if (picked.has(index)) marks.push('selected')
      if (pkNames.has(columns[index]?.name)) marks.push('primary-key')
      return marks
    }
  })

  /** Body marks: the cell selection, the picked columns, the captured
   *  fill, the drag's ghost column, and the column identity (primary
   *  key, foreign key). The row stripe's tone priority resolves at the single
   *  merge point: deleted > moved > focused > hovered. Pull per
   *  rendered cell. */
  const bodyDecorations = computed<BodyDecorations>(() => {
    const cells = machine.selectedCells.value
    const picked = machine.selectedColumns.value
    const pending = machine.fillPendingKeys.value
    const ghostName = options.engine()?.ghostColumn() ?? null
    const deleted = options.props().deletedRows
    const moved = options.props().movedRows
    const focusedRow = machine.focusedCell.value?.row ?? -1
    const hovered = options.engine()?.hoveredRow() ?? -1
    const columns = options.props().columns
    const pkNames = new Set(options.props().primaryKeys ?? [])
    const fkNames = new Set(options.props().fkColumns ?? [])
    return {
      isMarked: (row, index, mark) => {
        if (mark === 'selected') return cellSetHas(cells, row, index) || picked.has(index)
        if (mark === 'fill-pending') return cellSetHas(pending, row, index)
        if (mark === 'ghost-column') {
          return ghostName != null && columns[index]?.name === ghostName
        }
        return false
      },
      columnMarks: (index) => {
        const name = columns[index]?.name
        const marks: BodyMark[] = []
        if (name != null && pkNames.has(name)) marks.push('primary-key')
        if (name != null && fkNames.has(name)) marks.push('foreign-key')
        return marks
      },
      rowTone: (row) =>
        resolveRowTone(row, { deleted, moved, focusedRow, selectedCells: cells, hoveredRow: hovered }),
    }
  })

  /** The gutter's segment: the selection's touched rows, one box while
   *  they run contiguous — the third projection of the one follow. A
   *  split selection (Ctrl) falls to static per-run segments: the span
   *  covers rows nobody picked. A picked column tints every row —
   *  the union is one full run, no per-row walk. */
  const gutterDecorations = computed<GutterRange[]>(() => {
    if (machine.selectedColumns.value.size > 0 && options.props().rows.length > 0) {
      return [{ fromRow: 0, toRow: options.props().rows.length - 1, marks: ['selected'] }]
    }
    const touched = new Set<number>(cellSetRows(machine.selectedCells.value))
    if (touched.size === 0) return []
    const sorted = [...touched].sort((a, b) => a - b)
    const runs: GutterRange[] = []
    let start = sorted[0]
    let prev = sorted[0]
    for (const row of sorted.slice(1)) {
      if (row === prev + 1) {
        prev = row
        continue
      }
      runs.push({ fromRow: start, toRow: prev, marks: ['selected'] })
      start = prev = row
    }
    runs.push({ fromRow: start, toRow: prev, marks: ['selected'] })
    return runs
  })

  const view = reactive({
    editable,
    focusedCell: machine.focusedCell,
    editing: machine.editing,
    composing: machine.composing,
    editDraft: machine.editDraft,
    editBaseline: machine.editBaseline,
    editDiverged: machine.editDiverged,
    selectionAnchor: machine.selectionAnchor,
    selectionExtent: machine.selectionExtent,
    selectedCells: machine.selectedCells,
    isAllSelected: machine.isAllSelected,
    selectedColumn: machine.selectedColumn,
    selectedRows: machine.selectedRows,
    selectedColumns: machine.selectedColumns,
    dragArmed: machine.dragArmed,
    dragStarted: machine.dragStarted,
    pendingFillText: machine.pendingFillText,
  })
  return {
    view,
    handlers: machine,
    decorations: {
      header: () => headerDecorations.value,
      body: () => bodyDecorations.value,
      gutter: () => gutterDecorations.value,
    },
  }
}

export interface GridActionsIO<R extends RowRef> {
  walk: SelectionIO<R>
  /** The clear verb's per-column empty value. */
  clearAt: (column: string) => string | null
  paste: PasteIO<R>
  /** The anchor's raw-column → display-slot mapping (identity when no
   *  display reorder exists). */
  slotOf?: (column: number) => number
}

export function useGridActions<R extends RowRef>(
  engine: () => GridEngineSurface | null,
  io: () => GridActionsIO<R>,
): {
  onSelectionFill: (payload: FillPayload) => void
  onSelectionClear: (payload: ClearPayload) => void
  onPaste: (event: ClipboardEvent) => { handled: boolean; staged: number }
  /** The matrix-level paste (the cell menu's paste verb): the caller
   *  reads the clipboard and addresses the anchor. */
  onPasteMatrix: (matrix: string[][], anchor: PasteAnchor) => number
} {
  const onSelectionFill = useDraftFill<R>(() => io().walk)
  const onSelectionClear = useDraftClear<R>(() => ({ ...io().walk, clearAt: io().clearAt }))
  const runPaste = useDraftPaste<R>(
    () => io().paste,
    () => focusedAnchor(engine(), io().slotOf),
  )
  /** The paste entry: a paste that staged anywhere aborts the focused
   *  edit session — its draft is dead text on blur and would overwrite
   *  the staged value at the focused cell. */
  function onPaste(event: ClipboardEvent): { handled: boolean; staged: number } {
    const result = runPaste(event)
    if (result.staged > 0) engine()?.cancelEdit()
    return result
  }
  function onPasteMatrix(matrix: string[][], anchor: PasteAnchor): number {
    const staged = pasteMatrix(matrix, anchor, io().paste)
    if (staged > 0) engine()?.cancelEdit()
    return staged
  }
  return { onSelectionFill, onSelectionClear, onPaste, onPasteMatrix }
}
