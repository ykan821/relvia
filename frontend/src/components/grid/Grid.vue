<script setup lang="ts">
/**
 * Virtualized data grid: rows windowed by the viewport, header synced to
 * horizontal scroll. Dense by design (28px rows, mono cells, NULL in
 * italic gray) — the frozen design language for data surfaces. Column
 * widths default to a type heuristic; dragging a header cell's right
 * edge overrides it, double-clicking the edge fits the column to its
 * content.
 *
 * Cell interaction (focus / selection / drag / edit session) is a
 * state machine assembled by the controller and handed over as the
 * `instance` prop; this component renders its view, reads the
 * instance's decoration bundle, and routes gestures to its handlers
 * through the delegation block. It owns no machine and reads no host
 * fact — the capability packages live in the middle layer.
 */
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import type { ComponentPublicInstance } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowDown,
  ArrowUp,
  Braces,
  Calendar,
  Check,
  ChevronDown,
  Grid2x2,
  GripVertical,
  ListOrdered,
  MessageSquare,
  MoreHorizontal,
  Pin,
} from 'lucide-vue-next'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from 'reka-ui'
import { MENU_CARD_CLASS } from '@/components/ui/menuSurface'
import GridOverlayCell from './GridOverlayCell.vue'
import { useVirtualizer } from '@tanstack/vue-virtual'
import { useSettingsStore } from '@/stores/settings'
import { binaryLabel, isBinaryValue } from '@/lib/cellDisplay'
import { isMagnitudeType } from '@/lib/mysqlTypes'
import type { GridColumn } from './contract'
import { cellDisplay, cellMarks, isNull } from '@/lib/cellDisplay'
import { mutedItalicOf } from './paint'
import { cellSetSize, type CellSet } from './cellSelection'
import { DRAG_SPEED_X_PX, dragGate, edgeRamp } from './contract'
import type { GridInstance, CellIconEntry, GridView, OverlayCell, RowTone } from './contract'
import { walkSelectionBounds, type SelectionBounds } from './selectionBounds'
import {
  applyPanelDatePick,
  dateInputPrefixTolerable,
  dateYmd,
  mergePanelTime,
  parseDateInput,
  type DateInputKind,
} from '@/lib/dateInput'
import { dateKindOf, comboOptionsOf, isCheckboxEditor, checkboxDisabledOf, textActionOf, type CellEditorFn } from './interaction/cellEditor'
import { locateComboOption, moveComboHighlight } from './interaction/comboBoxList'
import ComboCellOverlay from './interaction/ComboCellOverlay.vue'
import {
  columnOffsets,
  columnWidth,
  insertionSlot,
  MIN_COLUMN_WIDTH,
  orderedDisplayColumns,
  ROW_HEIGHT,
  scrolledColumnRange,
  visibleColumnRange,
} from './columnSizing'
import { parseTransformY, slotInView, slideFromOffset } from './rowMotion'
import { overlayPosition } from './overlayAnchor'
import DateCellOverlay from './interaction/DateCellOverlay.vue'
import GridCanvas from './GridCanvas.vue'
const { t } = useI18n()

const props = withDefaults(defineProps<{
  /** The assembled machine the controller hands over — the engine
   *  renders its view and routes gestures to its handlers. */
  instance: GridInstance
  columns: GridColumn[]
  rows: unknown[][]
  /** The per-column in-cell editor: the host maps a column onto the
   *  editor its dialect supports (the date/time kinds, a combobox, a
   *  checkbox); null keeps the plain text input. The grid stays
   *  dialect-free — it renders and parses against the returned
   *  descriptor, never the column type. */
  cellEditor?: CellEditorFn
  /** The host's per-column hint for a cell that paints empty — the
   *  focused input carries it as its placeholder; null keeps the
   *  grid's own text. */
  cellHint?: (column: GridColumn) => string | null
  /** The icon a cell paints instead of its text (null keeps text): a
   *  read-only mark column — the structure grid's key marks. The
   *  value stays the text's (the title and the copy payload). */
  cellIcon?: (column: GridColumn, value: unknown) => CellIconEntry | null
  /** The active sort (single column; null = natural order). */
  sort?: { column: string; dir: 'asc' | 'desc' } | null
  /** Column names hidden from view; row data stays full-width. */
  hiddenColumns?: string[]
  /** The user's arranged column order (names), null for table order.
   *  A permutation of the display only — data addressing (selection,
   *  edit buffer, changed cells) works on raw indexes and never moves. */
  columnOrder?: string[] | null
  /** Column names pinned into the left pane, whatever their table
   *  position (a pin pulls its column out to lead the grid — set
   *  semantics, not a prefix freeze). Order inside the pane follows
   *  the table's own. */
  pinnedColumns?: string[]
  /** Bumped only on a requery (new filter/sort): snap the viewport
   *  back to the top-left; a refetch of the same query keeps the
   *  scroll. */
  scrollResetEpoch?: number
  /** Staged cells (rows mapped to data-column indexes) rendered with
   *  the unsaved marker. */
  changedCells?: CellSet
  /** Rows staged for delete, rendered dimmed; the host owns the set. */
  deletedRows?: Set<number>
  /** The trailing block of new rows (staged inserts): the block's rows
   *  carry the `*` gutter mark (the green body is the host's
   *  changed-cells tint, the structure grids' new-row design). */
  newRowCount?: number
  /** Column comments (name → text) for the header's comment line — the
   *  metadata side channel; query-result grids have none. */
  columnComments?: Record<string, string>
  /** Header labels by column name — the host's translated names; a
   *  column without an entry shows its raw name. */
  headerLabels?: Record<string, string>
  /** Manual width overrides per column name — controlled: absent means
   *  the grid keeps its own map (single-grid consumers); a host that
   *  runs two grids over one table passes one map so the geometries
   *  stay identical. */
  widthOverrides?: Record<string, number>
  /** False hides the corner slot's table-options button — the slot
   *  itself stays (column alignment above and below depends on it).
   *  For sub-view grids (a selection strip) whose settings live with
   *  the main grid. True by default: a Boolean prop absent from the
   *  host casts to false, which would unship the button everywhere. */
  cornerMenu?: boolean
  /** Extra scrollable height below the last row (px). For hosts whose
   *  row-verbs strip scrolls with the grid and has a trailing verb row
   *  of its own — the grid's scroll height ends at the last row, so
   *  scrolled to the bottom the strip's tail stays one row out of
   *  sight; the pad buys that row back. Zero (absent) keeps the plain
   *  grid. */
  bottomPad?: number
  /** The gutter's row-move verb tooltip text — presence turns the
   *  gutter button per row into a slim drag handle (the row handle's own
   *  column, outside the scroll). The press emits handlePress; the host
   *  owns the drag. */
  rowHandle?: string
  /** Instance pin for the row-number gutter — absent follows the
   *  global settings store; pinned hosts decouple from its flips. */
  rowNumbers?: boolean
  /** Instance pins for the header's type and comment lines — absent
   *  follows the global settings store; pinned hosts decouple from
   *  its flips. */
  headerTypes?: boolean
  headerComments?: boolean
}>(), {
  cornerMenu: true,
  rowNumbers: undefined,
  headerTypes: undefined,
  headerComments: undefined,
})

const emit = defineEmits<{
  /** A paste received inside the grid surface (the viewport's listener;
   *  the host routes it to its paste bundles). */
  paste: [event: ClipboardEvent]
  /** Right-click on a column header — the host renders the header menu. */
  headerMenu: [payload: { x: number; y: number; column: string }]
  /** The text editor's trailing action button was pressed (the
   *  calendar entry's decoration slot); the host opens its overlay.
   *  The payload carries the CELL's box (the overlay aligns to the
   *  cell — the combobox list's anchoring mind), not the button's.
   *  The edit session stays open — the press never takes focus. */
  cellAction: [
    payload: {
      cell: { left: number; top: number; right: number; bottom: number }
      row: number
      column: string
    },
  ]
  /** A press on the gutter's drag handle — button-filtered,
   *  row-addressed; the drag gesture lives with the host. */
  handlePress: [row: number, event: PointerEvent]
  /** A header drag finished (the drop): the column moves before
   *  `before` (null = the tail) — the same contract the column panel's
   *  drag speaks, so one host handler serves both entries. */
  reorder: [name: string, before: string | null]
  /** The width-override map changed (drag resize, autofit) — the
   *  complete replacement, not a delta; hosts that passed
   *  `widthOverrides` write it back. */
  updateWidthOverrides: [widths: Record<string, number>]
}>()

// NULL rendering follows the user's preference; text and style are one
// contract (an "empty" NULL must not keep the italic gray telling it
// apart from an empty string).
const settings = useSettingsStore()

// The three display toggles: a host pin wins over the global store —
// the structure grids' chrome is not a browsing preference.
const showRowNumbers = computed(() => props.rowNumbers ?? settings.rowNumbers)
const showHeaderTypes = computed(() => props.headerTypes ?? settings.headerTypes)
const showHeaderComments = computed(() => props.headerComments ?? settings.headerComments)

// The header's height uses the same rem units as its line utilities
// (h-5 / h-4) so the chrome zooms with the UI scale — unlike the data
// rows, which are px-locked (ROW_HEIGHT and the data font are px).
const headerHeight = computed(() => {
  if (!showHeaderTypes.value && !showHeaderComments.value) return '1.75rem'
  return `${1.25 + (showHeaderTypes.value ? 1 : 0) + (showHeaderComments.value ? 1 : 0)}rem`
})
const headerLines = computed(() => showHeaderTypes.value || showHeaderComments.value)

function display(value: unknown): string {
  if (isBinaryValue(value)) return binaryLabel(value)
  return cellDisplay(value, settings.nullStyle)
}

/** Focus-mode cell text: NULL drops to empty — the caret must not sit
 *  inside a literal 'NULL' (typing would stage it); the NULL marker
 *  moves to the placeholder instead. */
function focusDisplay(value: unknown): string {
  return isNull(value) ? '' : display(value)
}

const viewport = ref<HTMLElement | null>(null)
const header = ref<HTMLElement | null>(null)
/** The header's overflow-hidden box — programmatically scrolled (an
 *  overflow:hidden element still accepts scrollLeft), so the header
 *  scrolls exactly with the viewport and frozen columns pin by
 *  sticky, no per-frame JS. */
const headerScroll = ref<HTMLElement | null>(null)

/** The row under the pointer, for the hover stripe. Tracked by
 *  coordinates from one viewport mousemove, not per-row listeners:
 *  the body is one bitmap — there are no row elements to hang
 *  listeners on, and the y math stays correct through every window
 *  swap. */
const hoveredRow = ref(-1)

/** Row under a client y; -1 above the first row. */
function rowAtY(clientY: number): number {
  const box = viewport.value
  if (!box) return -1
  const y = clientY - box.getBoundingClientRect().top + box.scrollTop
  return y >= 0 ? Math.floor(y / ROW_HEIGHT) : -1
}

let pointerY = -1

/** A held button means an interaction owns the pointer (selection
 *  drag, edit sweep): its own paint already marks the position, a
 *  hover stripe on top reads as noise, and its re-renders would fight
 *  the interaction's — hover stands down until the button releases. */
function onHoverMove(event: MouseEvent): void {
  if (dragArmed.value && (event.buttons & 1)) onCellMouse(event)
  pointerY = event.clientY
  hoveredRow.value = event.buttons === 0 ? rowAtY(event.clientY) : -1
}

/** Wheel-scrolling moves rows under a still pointer — recompute from
 *  the remembered y so the stripe keeps marking the row under the
 *  pointer. A cleared stripe means the pointer left; it stays left. */
function onHoverScroll(): void {
  if (hoveredRow.value !== -1) hoveredRow.value = rowAtY(pointerY)
}

function displayOrder(): number[] {
  return shownColumns.value.map(({ index }) => index)
}
// The paging keys' stride: the viewport's row budget minus one — a
// page keeps a row of footing on screen after the jump.
function viewportRows(): number {
  return Math.max(1, Math.floor((viewport.value?.clientHeight ?? 0) / ROW_HEIGHT) - 1)
}
function resolveEdit(column: number, text: string): string | null {
  const kind = dateKindOf(props.cellEditor?.(props.columns[column], null))
  if (!kind) return text
  const parsed = parseDateInput(text, kind, new Date())
  return parsed === null ? null : parsed.normalized
}
function editBlurExcused(event: FocusEvent): boolean {
  return onSessionSurface(event.relatedTarget as Node | null)
}
function editBlocked(column: number, row: number | null): boolean {
  return isCheckboxCell(row, column) || isIconCell(row, column)
}

// The instance adapter: the machine lives in the controller (the
// middle layer assembles the capability packages); the engine renders
// the view's state and routes gestures to the handlers. The member
// names are the template's contract.
const view = props.instance.view
const handlers = props.instance.handlers

const focusedCell = computed(() => view.focusedCell)
const editing = computed(() => view.editing)
const composing = computed(() => view.composing)
const editDraft = computed(() => view.editDraft)
const editBaseline = computed(() => view.editBaseline)
const editDiverged = computed(() => view.editDiverged)
const selectionAnchor = computed(() => view.selectionAnchor)
const selectionExtent = computed(() => view.selectionExtent)
const selectedCells = computed(() => view.selectedCells)
const isAllSelected = computed(() => view.isAllSelected)
const selectedColumn = computed(() => view.selectedColumn)
const selectedRows = computed(() => view.selectedRows)
const selectedColumns = computed(() => view.selectedColumns)
const dragArmed = computed(() => view.dragArmed)
const dragStarted = computed(() => view.dragStarted)
const pendingFillText = (row: number, index: number): string | null =>
  view.pendingFillText(row, index)

function cancelEdit(): void {
  handlers.cancelEdit()
}
function replaceDraft(text: string): void {
  handlers.replaceDraft(text)
}
function clearFocus(): void {
  handlers.clearFocus()
}
// A drag can end with a click on the common ancestor of two different cells.
// Remember the original address even after mouseup clears the selection gesture.
let pressedCell: { row: number; column: number } | null = null

function onCellMouse(event: MouseEvent): void {
  const container = viewport.value
  if (!container) return
  const bounds = container.getBoundingClientRect()
  const cell = cellAt(container, event.clientX - bounds.left, event.clientY - bounds.top)
  if (event.type === 'mousedown') pressedCell = event.button === 0 ? cell : null
  if (!cell) return
  const { row, column } = cell
  const sameCell = pressedCell?.row === row && pressedCell.column === column
  switch (event.type) {
    case 'mousedown':
      handlers.pressCell(event, row, column)
      break
    case 'mousemove':
      if (!sameCell || dragStarted.value) handlers.hoverCell(event, row, column)
      break
    case 'click':
      pressedCell = null
      if (sameCell) handlers.clickCell(event, row, column)
      break
    case 'contextmenu':
      event.preventDefault()
      event.stopPropagation()
      handlers.contextMenuCell(
        event,
        props.columns[column].name,
        column,
        props.rows[row]?.[column] ?? null,
        row,
      )
      break
  }
}

function endDrag(event?: MouseEvent): void {
  handlers.endDrag(event)
}
function resetDrag(): void {
  handlers.resetDrag()
}
function selectColumn(index: number): void {
  handlers.selectColumn(index)
}
function toggleSelectAll(): void {
  handlers.toggleSelectAll()
}
function toggleColumn(index: number): void {
  handlers.toggleColumn(index)
}
function pressRowHeader(event: MouseEvent, row: number): void {
  handlers.pressRowHeader(event, row)
}
function hoverRowHeader(event: MouseEvent, row: number): void {
  handlers.hoverRowHeader(event, row)
}
function endRowDrag(event?: MouseEvent): void {
  handlers.endRowDrag(event)
}
function cellKeydown(event: KeyboardEvent): void {
  handlers.cellKeydown(event)
}
function editInput(event: Event): void {
  handlers.editInput(event)
}
function editBeforeinput(event: InputEvent): void {
  handlers.editBeforeinput(event)
}
function editCopy(event: ClipboardEvent): void {
  handlers.editCopy(event)
}
function editCut(event: ClipboardEvent): void {
  handlers.editCut(event)
}
function editBlur(event?: FocusEvent): void {
  handlers.editBlur(event)
}
function compositionStart(event: CompositionEvent): void {
  handlers.compositionStart(event)
}
function compositionEnd(event: CompositionEvent): void {
  handlers.compositionEnd(event)
}
function columnKeydown(event: KeyboardEvent): void {
  handlers.columnKeydown(event)
}

// --- the machine's command channel: every DOM touch lives here ---
const editorEl = ref<HTMLElement | null>(null)
const editorInput = ref<HTMLInputElement | null>(null)

function editInputAt(row: number, column: number): HTMLInputElement | null {
  return isFocusedCell(row, column) ? editorInput.value : null
}

function focusEditInput(row: number, column: number): void {
  const input = editInputAt(row, column)
  if (!input) return
  input.focus({ preventScroll: true })
  input.setSelectionRange(input.value.length, input.value.length)
}

function selectEditValue(row: number, column: number): void {
  editInputAt(row, column)?.select()
}
function stageEditValue(row: number, column: number, text: string, readOnly: boolean): void {
  const input = editInputAt(row, column)
  if (!input) return
  // The draft is raw, the input paints marks — the DOM write goes
  // through the same paint as the :value binding, or the sanitizer
  // would strip the newlines this write carries.
  const marked = cellMarks(text)
  if (input.value !== marked) input.value = marked
  input.readOnly = readOnly
}
// The bottom pixel belongs to the row divider and cannot receive cell events.
const CELL_HEIGHT = ROW_HEIGHT - 1

/** Use live scroll offsets. The virtual column window only updates when a column enters or leaves. */
function scrollCellIntoView(row: number, column: number): void {
  const container = viewport.value
  const slot = slotOfData.value.get(column)
  if (!container || slot === undefined || row < 0 || row >= props.rows.length) return
  const top = row * ROW_HEIGHT
  const bottom = top + CELL_HEIGHT
  if (top < container.scrollTop) container.scrollTop = top
  else if (bottom > container.scrollTop + container.clientHeight) {
    container.scrollTop = bottom - container.clientHeight
  }
  const target = columnScrollTarget(container, slot)
  if (target !== container.scrollLeft) container.scrollLeft = target
}

function columnScrollTarget(container: HTMLElement, slot: number): number {
  const { scrollLeft, clientWidth } = container
  const inset = paneWidth.value
  if (slot < pinnedCount.value || inset >= clientWidth) return scrollLeft
  const left = offsets.value[slot]
  const right = offsets.value[slot + 1]
  if (left < scrollLeft + inset) return left - inset
  if (right > scrollLeft + clientWidth) {
    // An oversized column can only expose one edge. Keep its start clear of the frozen pane.
    return Math.min(left - inset, right - clientWidth)
  }
  return scrollLeft
}

function topRenderedRow(column: number): number | null {
  if (!viewport.value || !gridCells.value.some(view => view.index === column)) return null
  const rows = virtualizer.value.getVirtualItems()
  return rows.find(row => !props.deletedRows?.has(row.index))?.index ?? null
}

function focusViewport(): void {
  viewport.value?.focus({ preventScroll: true })
}
function viewportRect(): { left: number; top: number; right: number; bottom: number } | null {
  const container = viewport.value
  if (!container) return null
  const rect = container.getBoundingClientRect()
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
}
function scrollBy(dx: number, dy: number): void {
  const container = viewport.value
  if (!container) return
  container.scrollLeft += dx
  container.scrollTop += dy
}
/** During drag selection, a pointer outside the scrollport continues selecting at its edge. */
function hitTest(x: number, y: number): { row: number; column: number } | null {
  const container = viewport.value
  if (!container || !container.clientWidth || !container.clientHeight) return null
  const rect = container.getBoundingClientRect()
  const dx = Math.min(Math.max(x - rect.left, 0), container.clientWidth - 1)
  const dy = Math.min(Math.max(y - rect.top, 0), container.clientHeight - 1)
  return cellAt(container, dx, dy)
}

/** Resolve a point relative to the scrollport. Only drag selection clamps outside points. */
function cellAt(container: HTMLElement, dx: number, dy: number) {
  if (dx < 0 || dy < 0 || dx >= container.clientWidth || dy >= container.clientHeight) return null
  const contentY = dy + container.scrollTop
  const row = Math.floor(contentY / ROW_HEIGHT)
  if (row >= props.rows.length || contentY % ROW_HEIGHT >= CELL_HEIGHT) return null

  const contentX = dx < paneWidth.value ? dx : dx + container.scrollLeft
  // A zero-width window starts at the column containing the point.
  const slot = visibleColumnRange(offsets.value, contentX, 0, 0).start
  const view = shownColumns.value[slot]
  return view ? { row, column: view.index } : null
}

/**
 * Whether one cell is a checkbox cell: the column's editor answers
 * for the row itself (row null = the column-level probe; an editor
 * whose rows answer differently still reports the column). Checkbox
 * cells act directly on activation and never open a text session.
 */
function isCheckboxCell(row: number | null, column: number): boolean {
  if (!props.cellEditor) return false
  return isCheckboxEditor(
    props.cellEditor?.(props.columns[column], row === null ? null : props.rows[row] ?? null),
  )
}

/** Whether one cell's checkbox is inert: a locked surface's cells are,
 *  as is the host-declared display (the staged-deleted row's, or a
 *  derived paint the plan merges in anyway). */
function isCheckboxCellDisabled(row: number, column: number): boolean {
  if (!props.instance.view.editable || !props.cellEditor) return true
  return (
    checkboxDisabledOf(props.cellEditor?.(props.columns[column], props.rows[row] ?? null)) ||
    props.deletedRows?.has(row) === true
  )
}

/** Whether one cell paints an icon mark — a read-only cell: it takes
 *  focus and activation (the host decides meaning), but never a text
 *  session, clicked, focused, or typed into. */
function isIconCell(row: number | null, column: number): boolean {
  if (row === null || !props.cellIcon) return false
  return cellIconEntry(props.columns[column], props.rows[row]?.[column] ?? null) !== null
}

/** The first display index of the trailing new-row block. */
const newFromIndex = computed(() => props.rows.length - (props.newRowCount ?? 0))

/** Whether a row belongs to the trailing block of staged inserts — the
 *  uncommitted edge accent and the `*` gutter mark. */
function isNewRow(row: number): boolean {
  return row >= newFromIndex.value
}

function isFocusedCell(row: number, column: number): boolean {
  const cell = focusedCell.value
  return cell !== null && cell.row === row && cell.column === column
}

/** DOM controls match the canvas focusTint for text cells. */
const FOCUS_CELL_TINT = 'bg-primary/25'

/** True when a focus destination lies inside the session's own
 *  surfaces — the viewport or a teleported overlay (the panel, the
 *  chip, later the option list): the caret is still reachable, so a
 *  blur there must not settle the session. Clicking another cell runs
 *  setFocus on mousedown (before the native blur), so a
 *  viewport-bound blur during an active session only happens for the
 *  overlays. */
function onOverlaySurface(node: Node | null): boolean {
  if (!node) return false
  const roots: unknown[] = [chipEl, panelEl?.$el, comboListEl]
  return roots.some((root) => root instanceof Node && root.contains(node))
}

function onSessionSurface(node: Node | null): boolean {
  return node !== null && (viewport.value?.contains(node) === true || onOverlaySurface(node))
}

/** A press anywhere but the editing cell and the session's own
 *  overlays leaves the session — another cell, the blank strip under
 *  the rows, the header, the gutter, anything outside the grid — and
 *  closes the overlays with it. The blur alone misses the controls that
 *  keep focus by preventing the press default (the column header, the
 *  splitters) and the presses on nothing. The viewport's own scrollbars
 *  are the one exception inside the grid: navigation, like the wheel.
 *  Capture phase, so it runs before the pressed control's own
 *  handler, whatever it stops. */
function onOutsidePress(event: PointerEvent): void {
  if (!editing.value) return
  const target = event.target as Element | null
  if (!target || onOverlaySurface(target)) return
  if (editorEl.value?.contains(target)) return
  const viewportEl = viewport.value
  if (
    target === viewportEl &&
    viewportEl !== null &&
    (event.offsetX >= viewportEl.clientWidth || event.offsetY >= viewportEl.clientHeight)
  ) {
    return
  }
  editBlur()
}

/** The focused row's values, for editors whose option set depends on
 *  the row (the Default column's options follow the row's type
 *  family). */
function focusedRowValues(): readonly unknown[] | null {
  const cell = focusedCell.value
  return cell ? (props.rows[cell.row] ?? null) : null
}

/** The active resolution of the focused cell's draft against its editor
 *  kind (null on plain-text columns and on an empty draft — nothing is
 *  wrong yet): the normalized text a commit would send, or 'invalid'
 *  for the red ring. The commit gate itself lives in the interaction
 *  (resolveEdit above); this computed is only the paint. */
const editResolution = computed<{ normalized: string } | 'invalid' | null>(() => {
  if (!editing.value || !focusedCell.value || editDraft.value === '') return null
  const kind = dateKindOf(
    props.cellEditor?.(props.columns[focusedCell.value.column], focusedRowValues()),
  )
  if (!kind) return null
  const parsed = parseDateInput(editDraft.value, kind, new Date())
  if (parsed) return parsed
  // A draft still growing (`2026-`) is not wrong yet — the red ring
  // waits for a complete slot out of range or an unparseable text.
  return dateInputPrefixTolerable(editDraft.value, kind, new Date()) ? null : 'invalid'
})

// The focused column's editor, narrowed: the date kind drives the
// calendar entry and panel (a time column types fast enough that a
// panel buys nothing). Reads only while editing — the decorations
// follow the session.
const dateKind = computed<DateInputKind | null>(() => {
  if (!focusedCell.value || !editing.value) return null
  return dateKindOf(props.cellEditor?.(props.columns[focusedCell.value.column], focusedRowValues()))
})

// The combobox twin of dateKind: the focused cell's option list
// (row-aware — a family's defaults come from its row), null on every
// other editor.
const comboOptions = computed<readonly string[] | null>(() => {
  if (!focusedCell.value || !editing.value) return null
  return comboOptionsOf(props.cellEditor?.(props.columns[focusedCell.value.column], focusedRowValues()))
})

// The text editor's trailing action entry (the calendar button's
// decoration slot on a plain text editor), null on every other editor.
const textAction = computed(() => {
  if (!focusedCell.value || !editing.value) return null
  return textActionOf(props.cellEditor?.(props.columns[focusedCell.value.column], focusedRowValues()))
})

/** The action entry's press: report the cell's box (the host's overlay
 *  aligns to it — the combobox list's anchoring mind) with the cell's
 *  address. */
function onActionClick(): void {
  if (!focusedCell.value) return
  const rect = cellRect(focusedCell.value.row, focusedCell.value.column)
  if (!rect) return
  emit('cellAction', {
    cell: rect,
    row: focusedCell.value.row,
    column: props.columns[focusedCell.value.column].name,
  })
}

// The panel's open state outlives nothing: any session or focus
// change closes it (its anchor cell is gone) — the option list
// follows the same lifecycle.
const editorPanelOpen = ref(false)
const comboOpen = ref(false)
const comboHighlighted = ref(-1)
watch([editing, focusedCell], () => {
  editorPanelOpen.value = false
  closeCombo()
})

/** The list shows all the options, never filtered: the draft only
 *  LOCATES the highlight (its own entry when it is one, else the nearest
 *  head) and the arrow keys walk from there. */
const comboItems = computed<readonly string[]>(() => comboOptions.value ?? [])
// Every keystroke re-locates: a pick writes the draft after closing, so
// this watch finds the list shut and leaves the reset alone.
watch(editDraft, () => {
  if (comboOpen.value) comboHighlighted.value = locateComboOption(comboItems.value, editDraft.value)
})

function openCombo(): void {
  comboHighlighted.value = locateComboOption(comboItems.value, editDraft.value)
  comboOpen.value = true
}

function closeCombo(): void {
  comboOpen.value = false
  comboHighlighted.value = -1
}

/** A pick writes the draft and closes the list — the session
 *  CONTINUES (the pick suggests, the parameters stay typable; the
 *  caret sits at the text's tail for the `(` edits). */
function onComboPick(option: string): void {
  replaceDraft(option)
  closeCombo()
  // The pick replaced the draft out from under the input's DOM value;
  // re-focus parks the caret at the tail (the input may hold focus
  // already — a keyboard pick — and focus() on the focused element
  // is a no-op that still lets the selection take effect).
  const cell = focusedCell.value
  if (cell) focusEditInput(cell.row, cell.column)
}

/** The edit input's own press closes the open option list (the
 *  key-parts popover's field-input mind); any other press is
 *  untouched — opening happens only through the chevron entry. */
function onEditMousedown(event: MouseEvent): void {
  if (!comboOpen.value) return
  if (document.activeElement !== event.target) return
  event.preventDefault()
  closeCombo()
}

/** The edit input's key router — one key, layered exits, innermost
 *  first: the open option list takes its keys, then the panel's
 *  Escape, then the grid's own. */
function onEditKeydown(event: KeyboardEvent): void {
  if (comboOpen.value) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeCombo()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      comboHighlighted.value = moveComboHighlight(
        comboItems.value.length,
        comboHighlighted.value,
        event.key === 'ArrowDown' ? 1 : -1,
      )
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      event.stopPropagation()
      if (comboItems.value.length > 0) {
        comboHighlighted.value = event.key === 'Home' ? 0 : comboItems.value.length - 1
      }
      return
    }
    // Enter picks the located entry; nothing located (free text) falls
    // through to the ordinary commit.
    if (event.key === 'Enter' && comboHighlighted.value !== -1) {
      event.preventDefault()
      event.stopPropagation()
      onComboPick(comboItems.value[comboHighlighted.value])
      return
    }
    // Tab falls through: commit and step (the session-close watch
    // closes the list). Typing falls through to the input — the
    // highlight follows the draft.
  }
  if (editorPanelOpen.value && event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    editorPanelOpen.value = false
    return
  }
  cellKeydown(event)
}

/** A panel pick replaces the draft's date and keeps its valid time
 *  part (applyPanelDatePick); the diverged flag mirrors what the
 *  typing path maintains. */
function onPanelPick(dateText: string): void {
  const kind = dateKind.value
  if (!kind || kind === 'time') return
  replaceDraft(applyPanelDatePick(editDraft.value, kind, dateText, new Date()))
  editorPanelOpen.value = false
}

/** The panel's time row merges in real time (same rule as a pick, mirrored
 *  diverged flag); a rejecting text merges nothing — the row's own
 *  ring says why. */
function onPanelTimeInput(timeText: string): void {
  const merged = mergePanelTime(editDraft.value, timeText, new Date())
  if (merged === null) return
  replaceDraft(merged)
}

/** Enter/Tab in the time row: the cell input takes the keyboard back
 *  (the session continues, the panel stays open). */
function onPanelTimeDone(): void {
  const cell = focusedCell.value
  if (cell) focusEditInput(cell.row, cell.column)
}

/** Focus left the panel (the time row) — the same settle-or-keep
 *  rule as the cell input's own blur. */
function onPanelTimeFocusout(event: FocusEvent): void {
  editBlur(event)
}

// The panel's anchors: it opens on the draft's month when the draft
// parses, else today's.
const panelAnchor = computed(() => {
  const now = new Date()
  const resolution = editResolution.value
  const dateText =
    resolution && resolution !== 'invalid' ? resolution.normalized.slice(0, 10) : dateYmd(now)
  const [year, month] = dateText.split('-')
  const time =
    resolution && resolution !== 'invalid' ? resolution.normalized.slice(11) : ''
  return { year: Number(year), month: Number(month), selected: dateText, today: dateYmd(now), time }
})

// The viewport clips the editor. Teleport its popups so they can extend beyond the grid.
const overlayAnchor = ref<{ left: number; top: number } | null>(null)
let panelEl: ComponentPublicInstance | null = null
let chipEl: HTMLElement | null = null
let comboListEl: HTMLElement | null = null
function setPanelEl(instance: Element | ComponentPublicInstance | null): void {
  panelEl = instance as ComponentPublicInstance | null
}
function setChipEl(el: Element | ComponentPublicInstance | null): void {
  chipEl = el as HTMLElement | null
}
function setComboListEl(el: Element | ComponentPublicInstance | null): void {
  // A component ref hands over its instance — the root element is
  // what gets measured and containment-tested.
  comboListEl = (el instanceof Element ? el : (el?.$el ?? null)) as HTMLElement | null
}

/** The chip's text (null = no chip): the exact text Enter will send,
 *  shown only while it differs from what is typed. The open panel
 *  takes over the corner — the panel carries the value. */
const chipText = computed(() => {
  if (editorPanelOpen.value) return null
  const resolution = editResolution.value
  if (!resolution || resolution === 'invalid') return null
  return resolution.normalized !== editDraft.value ? resolution.normalized : null
})

/** Return the full anchor box, including any portion clipped by the scrollport or frozen pane. */
function cellRect(row: number, column: number) {
  const container = viewport.value
  const view = gridCells.value.find(view => view.index === column)
  if (!container || !view) return null
  const rows = virtualizer.value.getVirtualItems()
  if (!rows.length || row < rows[0].index || row > rows[rows.length - 1].index) return null
  const rect = container.getBoundingClientRect()
  const left = rect.left + view.left - (view.pinned ? 0 : container.scrollLeft)
  const top = rect.top + row * ROW_HEIGHT - container.scrollTop
  return { left, top, right: left + view.width, bottom: top + CELL_HEIGHT }
}

/** Hidden until placed: the overlay renders unpositioned but sized
 *  (w-max keeps its natural box), gets measured, then anchored — the
 *  jump from the body corner never paints. The stale position stays
 *  up during re-placement (a keystroke, a scroll) so nothing blinks. */
async function placeOverlay(): Promise<void> {
  await nextTick()
  const cell = focusedCell.value
  const el = editorPanelOpen.value
    ? (panelEl?.$el as HTMLElement | undefined)
    : comboOpen.value
      ? comboListEl
      : chipEl
  if (!cell || !el) return
  const rect = cellRect(cell.row, cell.column)
  const container = viewport.value
  if (!rect || !container) {
    overlayAnchor.value = null
    return
  }
  const bounds = container.getBoundingClientRect()
  const inset = editorCell.value?.pinned ? 0 : paneWidth.value
  if (
    rect.bottom <= bounds.top ||
    rect.top >= bounds.top + container.clientHeight ||
    rect.right <= bounds.left + inset ||
    rect.left >= bounds.left + container.clientWidth
  ) {
    overlayAnchor.value = null
    return
  }
  overlayAnchor.value = overlayPosition(
    rect,
    { left: 8, top: 8, right: window.innerWidth - 8, bottom: window.innerHeight - 8 },
    { width: el.offsetWidth, height: el.offsetHeight },
  )
}

const overlayStyle = computed(() =>
  overlayAnchor.value
    ? { left: `${overlayAnchor.value.left}px`, top: `${overlayAnchor.value.top}px` }
    : // Pinned to the body's origin while unplaced: an absolute box at
      // its static position (the body's end) would stretch the
      // document and pop the window's scrollbar for a hidden element.
      { left: '0px', top: '0px', visibility: 'hidden' as const },
)

// Placement is frame-merged: scroll and resize coalesce into one
// placeOverlay per frame instead of one per event.
let overlayFrame = 0
function scheduleOverlay(): void {
  if (overlayFrame) return
  overlayFrame = requestAnimationFrame(() => {
    overlayFrame = 0
    if (overlayOpen.value) void placeOverlay()
  })
}
function cancelOverlayFrame(): void {
  if (overlayFrame) cancelAnimationFrame(overlayFrame)
  overlayFrame = 0
}

watch(editorPanelOpen, (open) => {
  if (open) void placeOverlay()
  else overlayAnchor.value = null
})
watch(comboOpen, (open) => {
  if (open) void placeOverlay()
  else overlayAnchor.value = null
})
watch(chipText, (text) => {
  if (text !== null) scheduleOverlay()
  else if (!editorPanelOpen.value && !comboOpen.value) overlayAnchor.value = null
})

/** The overlay's open state: open re-anchors on window resize (the
 *  anchor is viewport geometry), close drops the listener and any
 *  pending frame. */
const overlayOpen = computed(
  () => editorPanelOpen.value || comboOpen.value || chipText.value !== null,
)
watch(overlayOpen, (open) => {
  if (open) window.addEventListener('resize', scheduleOverlay)
  else {
    window.removeEventListener('resize', scheduleOverlay)
    cancelOverlayFrame()
  }
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', scheduleOverlay)
  cancelOverlayFrame()
})

// Computed options: the row count changes with every page load, and the
// adapter only re-syncs when the options are reactive. Overscan covers
// the mount-after-paint gap: a wheel jump of N px renders N/28px of rows
// BEFORE the browser paints the new position — too small and the edges
// flash white.
const virtualizer = useVirtualizer(
  computed(() => ({
    count: props.rows.length,
    getScrollElement: () => viewport.value,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  })),
)

/** The row window, hoisted once — the gutter, the canvas paint window
 *  and the overlay cells iterate the same list. */
const virtualRows = computed(() => virtualizer.value?.getVirtualItems() ?? [])

/** Force one virtualizer re-sync (fresh mount, KeepAlive re-attach)
 *  through the adapter's own options-change entry point. Upstream
 *  3.x ships no public equivalent (measure() clears dynamic-size
 *  caches; it does not re-attach the scroll element), and the method
 *  is typed — an upgrade that renames it fails vue-tsc right here,
 *  which is this dependency's retirement plan. */
function forceVirtualizerSync(): void {
  virtualizer.value?._willUpdate()
}

// Sometimes the initial window calculation runs before the layout or
// scroll state is final (fresh mount, KeepAlive re-attach), leaving a
// blank strip that only the next scroll fixes — force one recalculation
// once everything has settled. Same entry point the adapter itself uses
// for options changes; a no-op when state was already correct.
onMounted(() => {
  viewportWidth.value = viewport.value?.clientWidth ?? 0
  widthObserver = new ResizeObserver(() => {
    viewportWidth.value = viewport.value?.clientWidth ?? 0
    if (overlayOpen.value) scheduleOverlay()
  })
  if (viewport.value) widthObserver.observe(viewport.value)
  requestAnimationFrame(() => forceVirtualizerSync())
  document.addEventListener('keydown', columnKeydown)
  document.addEventListener('mouseup', endDrags)
  document.addEventListener('pointerdown', onOutsidePress, true)
})
// Deactivated instances stay alive (KeepAlive unmounts nothing), so
// document-level listening is armed only while activated; the repeated
// add is idempotent for the mount path.
onActivated(() => {
  forceVirtualizerSync()
  // The re-attach frame can leave the visible range stale (the blank
  // strip at the return edge). One pixel out and back, a frame apart,
  // fires two real scroll events and re-derives the range through the
  // virtualizer's own listeners — a same-frame write-back dispatches
  // none.
  requestAnimationFrame(() => {
    const el = viewport.value
    if (!el || el.scrollHeight <= el.clientHeight) return
    const top = el.scrollTop
    el.scrollTop = top === 0 ? 1 : top - 1
    requestAnimationFrame(() => {
      el.scrollTop = top
    })
  })
  document.addEventListener('keydown', columnKeydown)
  document.addEventListener('mouseup', endDrags)
  document.addEventListener('pointerdown', onOutsidePress, true)
})
onDeactivated(() => {
  document.removeEventListener('keydown', columnKeydown)
  document.removeEventListener('mouseup', endDrags)
  document.removeEventListener('pointerdown', onOutsidePress, true)
  // Settle the edit session before the freeze: a parked focused input
  // would consume the next press after reactivation (it reads as
  // native caret territory). The draft commits; nothing survives focus.
  clearFocus()
  resetDrag()
  endResize()
  hoveredRow.value = -1 // the pointer is elsewhere; the stripe must not persist
})

/** One release ends whichever drag runs — cell or gutter; only one can
 *  be armed at a time, both end on the document-level release. */
const endDrags = () => {
  if (dragStarted.value) pressedCell = null
  endDrag()
  endRowDrag()
}

/** Manual width overrides per column name, set by header-edge drags
 *  and autofit. Controlled when the host passes its own map (two
 *  grids sharing one geometry); this fallback serves single-grid
 *  consumers. */
const internalWidths = ref<Record<string, number>>({})

function currentWidths(): Record<string, number> {
  return props.widthOverrides ?? internalWidths.value
}

/** One write path for both modes: controlled hosts receive the whole
 *  replacement map, the internal mode mutates in place. */
function setColumnWidth(name: string, width: number): void {
  if (props.widthOverrides) {
    emit('updateWidthOverrides', { ...props.widthOverrides, [name]: width })
    return
  }
  internalWidths.value = { ...internalWidths.value, [name]: width }
}

function effectiveWidth(column: GridColumn): number {
  return currentWidths()[column.name] ?? columnWidth(column)
}

// --- column virtualization: only the viewport's slice of columns is in
// the DOM. The window recomputes from scrollLeft/viewportWidth, so the
// render cost stays flat no matter how wide the table is. Hidden
// columns leave the layout entirely; the row array stays untouched and
// every view keeps its index into the full column set. ---
const COLUMN_OVERSCAN = 2
const COLUMN_FLIP_MS = 150
const scrollLeft = ref(0)
const viewportWidth = ref(0)

const shownColumns = computed(() => {
  // User order first (a header drag's active preview stands in for it),
  // pins partition on top of it — the pane leads, keeping the user's
  // relative order inside it.
  return orderedDisplayColumns(
    props.columns,
    headerPreviewOrder.value ?? props.columnOrder ?? null,
    new Set(props.hiddenColumns ?? []),
    pinnedSet.value,
  )
})

const columnWidths = computed(() => shownColumns.value.map(({ column }) => effectiveWidth(column)))
const offsets = computed(() => columnOffsets(columnWidths.value))
const totalWidth = computed(() => offsets.value[offsets.value.length - 1] ?? 0)
/** The content's scroll width: the columns alone — the gutter (the
 *  drag handle's home) lives outside the scroller. */
const contentWidth = computed(() => totalWidth.value)

// --- frozen pane: the pinned columns stay at the left edge while the
// rest scroll. Sticky positioning does the pinning on the compositor —
// no per-frame JS, and the pane costs nothing when idle (the grid's
// standing rule for interaction effects). ---
const pinnedSet = computed(() => new Set(props.pinnedColumns ?? []))
/** How many of the shown columns are pinned — pin names that are
 *  hidden or gone from the table don't render, so they don't count. */
const pinnedCount = computed(
  () => shownColumns.value.filter(({ column }) => pinnedSet.value.has(column.name)).length,
)
const paneWidth = computed(() => offsets.value[pinnedCount.value] ?? 0)
/** The pane's edge draws only while the grid can actually scroll —
 *  on a table that fits its viewport a standing shadow is noise. The
 *  pinning itself is harmless without scroll (sticky no-ops, the
 *  opaque backdrop composites to the same color); the headers' pin
 *  badges carry the state regardless. */
const paneScrolls = computed(() => totalWidth.value > viewportWidth.value)

/** The rendered column set: the pinned pane (always rendered —
 *  virtualization skips only the scrolled side) plus the scrolled
 *  window. Header, canvas and overlay cells iterate this one list; a
 *  frozen cell and a scrolled cell differ only in positioning, never
 *  in content. */
const gridCells = computed(() => {
  const cells: GridView[] = []
  for (let slot = 0; slot < pinnedCount.value; slot++) {
    const { column, index } = shownColumns.value[slot]
    cells.push({
      column,
      index,
      slot,
      left: offsets.value[slot],
      width: columnWidths.value[slot],
      pinned: true,
    })
  }
  const { start, end } = scrolledColumnRange(
    offsets.value,
    scrollLeft.value,
    viewportWidth.value,
    pinnedCount.value,
    COLUMN_OVERSCAN,
  )
  for (let slot = start; slot < end; slot++) {
    const { column, index } = shownColumns.value[slot]
    cells.push({
      column,
      index,
      slot,
      left: offsets.value[slot],
      width: columnWidths.value[slot],
      pinned: false,
    })
  }
  return cells
})

/** The canvas body's component overlays: the visible checkbox and icon
 *  cells stay DOM above the bitmap — the control and the glyph are
 *  components the bitmap cannot draw. An icon beats a checkbox (the
 *  overlay cell renders the checkbox wrapper with the icon glyph
 *  inside), and a ghost-dragged column offsets its overlays by the
 *  same grab base + live dx the bitmap floats. Pinned cells live in
 *  their own layer: the wrapper counter-translates horizontally in
 *  onScroll, so the cells keep content coordinates while staying
 *  viewport-stable. */
function overlayCellList(pinned: boolean): OverlayCell[] {
  const cells: OverlayCell[] = []
  for (const row of virtualRows.value) {
    for (const view of gridCells.value) {
      if (view.pinned !== pinned) continue
      const icon = cellIconEntry(view.column, props.rows[row.index]?.[view.index] ?? null)
      if (!isCheckboxCell(row.index, view.index) && !icon) continue
      cells.push({
        kind: icon ? 'icon' : 'checkbox',
        row: row.index,
        top: row.start,
        entry: icon,
        left:
          headerDragged.value === view.column.name
            ? headerGrabLeft.value + headerGhostDx.value
            : view.left,
        view,
      })
    }
  }
  return cells
}

const pinnedOverlayCells = computed(() => overlayCellList(true))
const scrolledOverlayCells = computed(() => overlayCellList(false))
const overlayPinnedEl = ref<HTMLElement | null>(null)

watch(overlayPinnedEl, (el) => {
  if (el) el.style.transform = `translateX(${viewport.value?.scrollLeft ?? 0}px)`
})

let widthObserver: ResizeObserver | undefined

onBeforeUnmount(() => {
  widthObserver?.disconnect()
  document.removeEventListener('keydown', columnKeydown)
  document.removeEventListener('mouseup', endDrags)
  document.removeEventListener('pointerdown', onOutsidePress, true)
})

// Column resize drag. The body cursor is locked for the drag — see the
// WebView2 cursor workaround in App.vue, which skips flips while locked.
let resizeColumnName = ''
let resizeStartX = 0
let resizeStartWidth = 0

function beginResize(column: GridColumn, event: MouseEvent): void {
  event.preventDefault()
  event.stopPropagation() // the handle's press is a resize, not a header drag
  resizeColumnName = column.name
  resizeStartX = event.clientX
  resizeStartWidth = effectiveWidth(column)
  document.body.dataset.cursorLock = '1'
  document.body.style.cursor = 'col-resize'
  document.addEventListener('mousemove', onResizeMove)
  document.addEventListener('mouseup', endResize)
}

function onResizeMove(event: MouseEvent): void {
  if (!resizeColumnName) return
  setColumnWidth(
    resizeColumnName,
    Math.max(MIN_COLUMN_WIDTH, resizeStartWidth + event.clientX - resizeStartX),
  )
}

function endResize(): void {
  resizeColumnName = ''
  delete document.body.dataset.cursorLock
  document.body.style.cursor = ''
  document.removeEventListener('mousemove', onResizeMove)
  document.removeEventListener('mouseup', endResize)
}

// Double-click the resize handle: fit the column to its content — the
// header label and every loaded cell of the column, measured with the
// canvas (string widths, no layout passes). The scan covers all loaded
// rows capped at 50k; the result clamps into the range the type
// heuristics live in, so a long-text column fits its viewport range
// rather than its longest row.
const AUTOFIT_SCAN_CAP = 50_000
const AUTOFIT_MAX_WIDTH = 400

let measureCtx: CanvasRenderingContext2D | null = null

function textWidth(text: string, font: string): number {
  measureCtx ??= document.createElement('canvas').getContext('2d')
  if (!measureCtx) return 0
  measureCtx.font = font
  return measureCtx.measureText(text).width
}

/** A rendered cell's computed font — the exact typeface/size the column
 *  shows in (user data font, user scale). Empty grids render no cells;
 *  a blank font simply skips the body half of the measurement. */
function cellFont(): string {
  const paintProbe = viewport.value?.querySelector<HTMLElement>('[data-pal="font"]')
  return paintProbe ? getComputedStyle(paintProbe).font : ''
}

function autofitColumn(column: GridColumn): void {
  const index = props.columns.findIndex((entry) => entry.name === column.name)
  if (index < 0) return
  const body = cellFont()
  let widest = 0
  if (body) {
    const cap = Math.min(props.rows.length, AUTOFIT_SCAN_CAP)
    for (let row = 0; row < cap; row++) {
      widest = Math.max(widest, textWidth(display(props.rows[row][index]), body))
    }
  }
  // The header half: label width in the header's own font, plus a flat
  // allowance for the row's trailing marks (PK badge, pin, sort arrow).
  const head = header.value ? getComputedStyle(header.value).font : ''
  const headWidth = (head ? textWidth(column.name, head) : 0) + 24
  setColumnWidth(
    column.name,
    Math.round(
      Math.min(
        AUTOFIT_MAX_WIDTH,
        Math.max(MIN_COLUMN_WIDTH, Math.max(widest, headWidth) + 20),
      ),
    ),
  )
}

onBeforeUnmount(endResize)

// --- header drag: reorder columns by dragging the header, the tab
// strip's own model. The press passes the shared dragGate (contract:
// dead zone + press delay, or a wide swipe) — a sloppy click must
// not jumble columns. Past the threshold the dragged header floats
// under the pointer (a ghost), and each midpoint the pointer crosses
// splices a PREVIEW order: the other columns FLIP aside in real time — body
// cells included — and the release commits the preview through the
// panel's own reorder contract (a seamless switch: the layout
// already shows it). A drag never crosses the pane boundary: pinning
// is membership, not position, and dragging into the pane must not
// read as pinning. ---

let headerPress: { name: string; x: number; y: number; t: number } | null = null
/** The dragged column's name, null while no drag runs. */
const headerDragged = ref<string | null>(null)
/** The active preview order while the drag runs (null = no splice yet) —
 *  shownColumns renders through it and the FLIP watcher animates every
 *  change, so the yield is the ordinary reorder path wearing a
 *  preview. */
const headerPreviewOrder = ref<string[] | null>(null)
/** The ghost's drift off its frozen base (see headerGrabLeft): the
 *  pointer's travel since the grab, plus the scroll since then on the
 *  scrolled range — auto-scroll moves the slot under the pointer, and
 *  the ghost must not lag it. A pinned header never scrolls, so its
 *  drift carries no scroll term (the sticky element does not move
 *  with the content). */
const headerGhostDx = ref(0)
/** The dragged header's frozen base — its content-space left at the
 *  grab. The preview order moves the column's slot on every crossing
 *  and the body cells slide with it, but the floating header must not
 *  jump: it renders here and drifts only by the ghost transform, the
 *  tab-strip model (the dragged one holds still, the others make
 *  way). */
const headerGrabLeft = ref(0)
// A finished drag consumes the click that follows its release — reset
// on a timeout, not in the click handler: released off the header, no
// click ever arrives and a flag reset there would consume the next
// real one.
let headerConsumed = false
let headerScrollRaf = 0
let headerPointerX = 0
let headerGrabX = 0
let headerGrabScroll = 0
let headerGrabPinned = false

function pressHeader(event: MouseEvent, slot: number): void {
  if (event.button !== 0) return
  event.preventDefault() // the press may become a drag — no text selection starts
  headerPress = {
    name: shownColumns.value[slot]?.column.name ?? '',
    x: event.clientX,
    y: event.clientY,
    t: event.timeStamp,
  }
  document.addEventListener('mousemove', trackHeaderDrag)
  document.addEventListener('mouseup', releaseHeaderDrag)
}

function trackHeaderDrag(event: MouseEvent): void {
  const press = headerPress
  if (!press) return
  if (headerDragged.value === null) {
    const dx = event.clientX - press.x
    const dy = event.clientY - press.y
    if (!dragGate(dx * dx + dy * dy, event.timeStamp - press.t)) return
    headerDragged.value = press.name
    headerGrabX = event.clientX
    headerGrabScroll = viewport.value?.scrollLeft ?? 0
    headerGrabPinned = pinnedSet.value.has(press.name)
    const slot = shownColumns.value.findIndex(({ column }) => column.name === press.name)
    headerGrabLeft.value = slot >= 0 ? offsets.value[slot] : 0
  }
  event.preventDefault() // no text selection mid-drag
  headerPointerX = event.clientX
  if (!headerScrollRaf) headerScrollRaf = requestAnimationFrame(headerScrollStep)
  dragHeaderStep()
}

/** One drag frame's work, shared by the pointer move and the
 *  auto-scroll loop — scrolling alone moves the geometry under the
 *  pointer, so both must re-derive the drop. */
function dragHeaderStep(): void {
  const container = viewport.value
  const dragged = headerDragged.value
  if (dragged == null || dragged === '' || !container) return
  const scroll = headerGrabPinned ? 0 : container.scrollLeft - headerGrabScroll
  headerGhostDx.value = headerPointerX - headerGrabX + scroll
  const names = shownColumns.value.map(({ column }) => column.name)
  const slot = names.indexOf(dragged)
  if (slot < 0) return
  const start = slot < pinnedCount.value ? 0 : pinnedCount.value
  const end = slot < pinnedCount.value ? pinnedCount.value : names.length
  // The drop follows the GHOST COLUMN's center, not the raw pointer:
  // the pointer holds the header wherever it grabbed it, and the swap
  // must read as the column itself passing halfway over its neighbor
  // (the classic drag-reorder rule) — judged by the pointer, the swap
  // ends up a grab-offset off and the data reads a slot behind the
  // floating header.
  const width = offsets.value[slot + 1] - offsets.value[slot]
  const ghostCenter = headerGrabLeft.value + headerGhostDx.value + width / 2
  const drop = insertionSlot(offsets.value, ghostCenter, start, end)
  // Hovering the column's own position is a hold, not a move — the
  // preview stays as it is.
  if (drop === slot || drop === slot + 1) return
  const next = [...names]
  const [moved] = next.splice(slot, 1)
  next.splice(drop > slot ? drop - 1 : drop, 0, moved)
  headerPreviewOrder.value = next
}

/** The same edge zone the cell drag's auto-scroll uses, horizontal
 * only — the header cannot scroll vertically. Scrolling the body
 * carries the header along through the standing scroll sync. */
function headerScrollStep(): void {
  headerScrollRaf = 0
  const container = viewport.value
  if (headerDragged.value === null || !container) return
  const rect = container.getBoundingClientRect()
  const depth = Math.min(headerPointerX - rect.left, rect.right - headerPointerX)
  const speed = edgeRamp(DRAG_SPEED_X_PX, depth)
  container.scrollLeft += headerPointerX - rect.left < rect.right - headerPointerX ? -speed : speed
  dragHeaderStep()
  headerScrollRaf = requestAnimationFrame(headerScrollStep)
}

function endHeaderDrag(): void {
  document.removeEventListener('mousemove', trackHeaderDrag)
  document.removeEventListener('mouseup', releaseHeaderDrag)
  headerPress = null
  headerDragged.value = null
  headerPreviewOrder.value = null
  headerGhostDx.value = 0
  if (headerScrollRaf) {
    cancelAnimationFrame(headerScrollRaf)
    headerScrollRaf = 0
  }
}

function releaseHeaderDrag(): void {
  const dragged = headerDragged.value
  if (dragged == null || dragged === '') {
    endHeaderDrag()
    return
  }
  // The preview already shows the final order; the emit commits it
  // through the panel's contract. Both take effect in one tick — and
  // the floating column eases into its slot with the same FLIP the
  // yield used (capture where it floats, then flip from there).
  const order = headerPreviewOrder.value ?? shownColumns.value.map(({ column }) => column.name)
  const slot = order.indexOf(dragged)
  const before = slot >= 0 ? (order[slot + 1] ?? null) : null
  const draggedIndex = props.columns.findIndex((column) => column.name === dragged)
  const settleKey = draggedIndex >= 0 ? String(draggedIndex) : null
  const settle =
    settleKey != null
      ? [
          header.value?.querySelector<HTMLElement>(`[data-col="${settleKey}"]`),
          editorCell.value?.index === draggedIndex ? editorEl.value : null,
        ].filter((el): el is HTMLElement => !!el)
      : []
  const floated = new Map(settle.map((el) => [el, el.getBoundingClientRect().left]))
  headerConsumed = true
  setTimeout(() => (headerConsumed = false), 0)
  endHeaderDrag()
  if (slot >= 0 && before !== dragged) emit('reorder', dragged, before)
  void nextTick(() => {
    for (const el of settle) {
      const was = floated.get(el)
      if (was === undefined) continue
      const dx = was - el.getBoundingClientRect().left
      if (dx) flipElement(el, dx)
    }
  })
}

onDeactivated(endHeaderDrag)
onBeforeUnmount(endHeaderDrag)

/** One element's FLIP step: arrive from where the eye last saw it. */
function flipElement(el: HTMLElement, dx: number): void {
  el.animate(
    [{ transform: `translateX(${dx}px)` }, { transform: 'translateX(0)' }],
    { duration: COLUMN_FLIP_MS, easing: 'ease' },
  )
}

/** The grid's answer to a column reorder: a FLIP — the columns slide
 *  from where the eye last saw them. The header element is its
 *  column's position probe (raw-index keyed, stable across the
 *  permutation); the open editor then shares its column's dx, one
 *  compositor transform each (the bitmap repaints in place). A header
 *  drag's preview changes go through the same watcher (the yield IS
 *  the FLIP); the floating column sits out — it follows the ghost
 *  transform 1:1 with the pointer, and an easing under it would fight
 *  the hand. */
watch(
  () => headerPreviewOrder.value ?? props.columnOrder,
  async () => {
    const headerEl = header.value
    if (!headerEl) return
    const headers = [...headerEl.querySelectorAll<HTMLElement>('[data-col]')]
    const was = new Map<string, number>()
    for (const el of headers) {
      if (el.dataset.col != null) was.set(el.dataset.col, el.getBoundingClientRect().left)
    }
    await nextTick()
    const draggedIndex = headerDragged.value
      ? props.columns.findIndex((column) => column.name === headerDragged.value)
      : -1
    const draggedKey = draggedIndex >= 0 ? String(draggedIndex) : null
    const dxByIndex = new Map<string, number>()
    for (const el of headers) {
      const key = el.dataset.col
      if (key == null || !was.has(key)) continue
      const dx = was.get(key)! - el.getBoundingClientRect().left
      if (dx) dxByIndex.set(key, dx)
    }
    if (!dxByIndex.size) return
    for (const el of headers) {
      if (el.dataset.col === draggedKey) continue // the ghost follows its own transform
      const dx = el.dataset.col != null ? dxByIndex.get(el.dataset.col) : undefined
      if (dx !== undefined) flipElement(el, dx)
    }
    const editor = editorCell.value
    if (editor && editorEl.value && String(editor.index) !== draggedKey) {
      const dx = dxByIndex.get(String(editor.index))
      if (dx !== undefined) flipElement(editorEl.value, dx)
    }
  },
)

/** The column window the ref last rendered — the gate that keeps
 *  horizontal scrolling off the render path (see onScroll). */
let renderedRange = { start: 0, end: 0 }

function onScroll(): void {
  const element = viewport.value
  if (!element) return
  // The render window is this ref's only reactive consumer, and it
  // moves in column grains — write the position only when the window
  // actually shifts, so the between-grain frames stay pure compositor
  // scrolling (the vertical axis has always worked this way).
  const range = scrolledColumnRange(
    offsets.value,
    element.scrollLeft,
    viewportWidth.value,
    pinnedCount.value,
    COLUMN_OVERSCAN,
  )
  if (range.start !== renderedRange.start || range.end !== renderedRange.end) {
    renderedRange = range
    scrollLeft.value = element.scrollLeft
  }
  // The header mirrors the body's horizontal scroll by scrolling its
  // own (clipped) box — same write count as the old transform sync.
  if (headerScroll.value) headerScroll.value.scrollLeft = element.scrollLeft
  // The row gutter follows the vertical axis the same direct-DOM way.
  if (gutterInner.value) {
    gutterInner.value.style.transform = `translateY(${-element.scrollTop}px)`
  }
  // The pane twin follows the horizontal axis the same direct-DOM way —
  // the box's own stick (see stickPaneBox); the scrollLeft ref updates
  // in column-window grains, the box tracks every pixel.
  stickPaneBox()
  // The pinned overlay layer counter-translates the same way — sticky
  // pinning is out of reach for an absolute overlay layer.
  if (overlayPinnedEl.value)
    overlayPinnedEl.value.style.transform = `translateX(${element.scrollLeft}px)`
  // A teleported overlay must follow its cell across scrolls.
  scheduleOverlay()
}

/** Right-click on a header: select the column and hand the menu to
 *  the host (sorting lives there, a three-state segment). */
/** A header right-click only opens the column menu — it must not pick
 *  the column (a right-click never taxes the standing selection). */
function onHeaderContext(event: MouseEvent, column: string): void {
  emit('headerMenu', { x: event.clientX, y: event.clientY, column })
}

/** The gutter drag handle's press: button-filtered, row-addressed; the
 *  drag gesture lives with the host. The default is cancelled —
 *  the press must not start a text selection (the drag follows the
 *  pointer stream, not the mouse one). */
function onHandleDown(event: PointerEvent, row: number): void {
  if (event.button !== 0) return
  event.preventDefault()
  emit('handlePress', row, event)
}

// The column panel's locate: bring one column fully into view and
// flash its header, so the eye settles on it after the jump.
const revealedColumn = ref('')
let revealTimer = 0

function revealColumn(name: string): void {
  const slot = shownColumns.value.findIndex(({ column }) => column.name === name)
  const element = viewport.value
  if (slot === -1 || !element) return
  // A pinned column is always in view — the follow would have nowhere
  // to go; only the arrival flash applies.
  if (slot < pinnedCount.value) {
    flashColumn(name)
    return
  }
  const target = columnScrollTarget(element, slot)
  // The flash starts when the travel ends — starting it with the
  // follow would leave it half over before the eye arrives.
  if (target !== element.scrollLeft) animateScroll(element, target, () => flashColumn(name))
  else flashColumn(name)
}

function flashColumn(name: string): void {
  revealedColumn.value = name
  clearTimeout(revealTimer)
  revealTimer = window.setTimeout(() => (revealedColumn.value = ''), 800)
}

let revealRaf = 0

/** The reveal jump becomes a short exponential follow (the selection
 *  box's own language): the eye keeps the travel's direction and
 *  distance instead of teleporting. User input cancels — their scroll
 *  wins, and a cancelled follow flashes nothing. */
let revealAbort: AbortController | null = null

function animateScroll(element: HTMLElement, target: number, onArrive: () => void): void {
  cancelAnimationFrame(revealRaf)
  revealAbort?.abort()
  const abort = new AbortController()
  revealAbort = abort
  let last = performance.now()
  const step = (now: number): void => {
    const k = 1 - Math.exp(-(now - last) / 100)
    last = now
    const before = element.scrollLeft
    element.scrollLeft = before + (target - before) * k
    // scrollLeft snaps to device pixels: a sub-pixel tail makes no
    // progress and would follow forever — snap the last stretch; it is
    // invisible.
    const stalled = Math.abs(element.scrollLeft - before) < 0.5
    if (stalled || Math.abs(target - element.scrollLeft) < 1) {
      element.scrollLeft = target
      onArrive()
      return
    }
    revealRaf = requestAnimationFrame(step)
  }
  const cancel = (): void => cancelAnimationFrame(revealRaf)
  element.addEventListener('pointerdown', cancel, { once: true, signal: abort.signal })
  element.addEventListener('wheel', cancel, { once: true, passive: true, signal: abort.signal })
  revealRaf = requestAnimationFrame(step)
}

onBeforeUnmount(() => {
  clearTimeout(revealTimer)
  cancelAnimationFrame(revealRaf)
})

/** The row stripe's paint: one class per resolved tone — the focused
 *  stripe marks the current row at the selection tint's strength but,
 *  borderless and full width, never reads as a selection extent. The
 *  zebra stripe is the fallback (a view tint, not a state — odd rows
 *  only, so the first row keeps the card's own). */
const ROW_TONE_CLASS: Record<RowTone, string> = {
  'row-deleted': 'bg-error/12',
  'row-moved': 'bg-muted/50',
  'row-focused': 'bg-primary/10',
  'row-hovered': 'bg-muted/40',
}

function rowTint(row: number): string {
  const tone = bodyDecorations.value.rowTone(row)
  if (tone) return ROW_TONE_CLASS[tone]
  return settings.rowStripe && row % 2 === 1 ? 'bg-muted/30' : ''
}

/** Reveal one data row after an apply: scroll it to mid-viewport and
 *  breathe the row once (the column reveal's language). */
const flashedRow = ref(-1)
let rowFlashTimer = 0

function revealRow(row: number): void {
  const el = viewport.value
  if (!el) return
  el.scrollTop = Math.max(0, row * ROW_HEIGHT - el.clientHeight / 2 + ROW_HEIGHT / 2)
  breatheRow(row)
}

/** The same breath without the scroll — the settle cue for hosts that
 *  reorder rows without moving the viewport. */
function breatheRow(row: number): void {
  flashedRow.value = row
  clearTimeout(rowFlashTimer)
  rowFlashTimer = window.setTimeout(() => (flashedRow.value = -1), 900)
}

// --- the slot-swap slide (the drag-motion model's settle for virtual
// grids): the gutter renders by slot, elements never move, so a reorder
// FLIPs slots — each affected slot animates from the offset its new
// content occupied. Fixed row heights keep the offsets arithmetic; only
// the residual (a still-running flight's transform) is read off the
// DOM. ---
const ROW_SLIDE_MS = 150

function gutterRowEl(index: number): HTMLElement | null {
  const el = gutterInner.value?.querySelector(`button[data-index="${index}"]`)
  return el instanceof HTMLElement ? el : null
}

/** One flight. The flying element stays above its siblings for the
 *  duration: a transformed element opens a stacking context, and
 *  without the lift it would slip under the siblings it crosses. */
function slideElement(target: HTMLElement | null, from: number): void {
  if (!target || from === 0) return
  target.style.zIndex = '20'
  const flight = target.animate(
    [{ transform: `translateY(${from}px)` }, { transform: 'translateY(0)' }],
    { duration: ROW_SLIDE_MS, easing: 'ease' },
  )
  // A cancelled flight must not clear the lift a newer flight on the
  // same element just took — only the last one standing lowers it.
  const land = (): void => {
    if (target.getAnimations().length === 0) target.style.zIndex = ''
  }
  flight.onfinish = land
  flight.oncancel = land
}

/** An in-place reorder's slide. The host captures its row order before
 *  the move verb, mutates, then hands the per-slot displacement
 *  (new index → old index, from rowMotion.slotMoves) here — same tick
 *  as the mutation, before the re-render: the gutter button at the old
 *  slot still shows its previous content, and that mid-flight
 *  transform belongs to the row now leaving it, so it is sampled as
 *  the incoming row's residual. The bitmap body repaints in place;
 *  the slide belongs to the gutter buttons and the open editor. */
function slideRows(moves: Map<number, number>): void {
  if (moves.size === 0) return
  const el = viewport.value
  if (!el) return
  const residual = new Map<number, number>()
  for (const oldIndex of new Set(moves.values())) {
    const row = gutterRowEl(oldIndex)
    if (row) residual.set(oldIndex, parseTransformY(getComputedStyle(row).transform))
  }
  void nextTick().then(() => {
    for (const [newIndex, oldIndex] of moves) {
      if (!slotInView(newIndex, el.scrollTop, el.clientHeight, ROW_HEIGHT)) continue
      if (!slotInView(oldIndex, el.scrollTop, el.clientHeight, ROW_HEIGHT)) continue
      const from = slideFromOffset(oldIndex, newIndex, residual.get(oldIndex) ?? 0, ROW_HEIGHT)
      slideElement(gutterRowEl(newIndex), from)
      if (editorCell.value?.row === newIndex) {
        slideElement(editorEl.value?.parentElement ?? null, from)
      }
    }
  })
}

/** Active preview for a captured fill: while the session runs, a pending
 *  cell renders the draft itself, and both its text and its NULL
 *  styling read the draft — an empty original must not paint its
 *  placeholder classes under incoming text. Every other cell falls
 *  back to its own value. */
function previewText(row: number, index: number, value: unknown): unknown {
  const draft = pendingFillText(row, index)
  return draft === null ? value : draft
}

/** The frozen header cell's backdrop: the header tint (bg-muted/75)
 *  pre-composited over the card, one opaque value instead of a
 *  translucent class over scrolled cells sliding underneath. */
const FROZEN_HEADER_BG = 'color-mix(in oklab, var(--muted) 75%, var(--card))'

/** The row-number gutter: the whole-row selection's entry — a press
 *  materializes the row as a cell rectangle inside the existing
 *  selection, so no third state exists here. It sits OUTSIDE the
 *  scrolling viewport: the content coordinate system (offsets, FLIP,
 *  the header drag) never sees it; the inner slab translates with the
 *  body's scrollTop, the same direct-DOM sync the header uses. The
 *  width breathes with its content: 40px carries the row count, the
 *  blank handle state takes a slim 24px — the corner button fills
 *  whatever slot it gets, so it never binds the width. */
const gutterWidth = computed(() => (showRowNumbers.value ? 40 : 24))
const gutterInner = ref<HTMLElement | null>(null)
/** The corner menu (top-left slot, beside the header): the table's own
 *  controls — select all (its own toggle: whole table, then nothing),
 *  and display options that live on the table, not in a settings
 *  page. The corner button toggles it; every item keeps it open —
 *  several flips in one visit, states updating in place. */
const tableMenu = ref(false)

function toggleRowNumbers(): void {
  settings.setRowNumbers(!settings.rowNumbers)
}
function toggleHeaderTypes(): void {
  settings.setHeaderTypes(!settings.headerTypes)
}
function toggleHeaderComments(): void {
  settings.setHeaderComments(!settings.headerComments)
}
/** A wheel over the gutter must not die there — the viewport is a
 *  sibling, not an ancestor, so the delta is forwarded by hand (line
 *  and page delta modes normalized first). */
function onGutterWheel(event: WheelEvent): void {
  const element = viewport.value
  if (!element) return
  const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? ROW_HEIGHT : 1
  element.scrollTop += event.deltaY * scale
  element.scrollLeft += event.deltaX * scale
  if (event.cancelable) event.preventDefault()
}

/** A plain header click picks the column alone; Ctrl/Cmd+click toggles
 *  it into the pick — multi-column selection for the batch verbs. A
 *  finished header drag consumes its own release click (the drag was
 *  the gesture, not a pick). */
function headerClick(event: MouseEvent, index: number): void {
  if (headerConsumed) return
  if (event.ctrlKey || event.metaKey) toggleColumn(index)
  else selectColumn(index)
}

/** A slot the eye can see: the pane's own columns, plus scrolled
 *  columns past the pane's occlusion boundary. The gate serves the
 *  pointer drag's sweep alone — the rectangle the machine materializes;
 *  interval spans keep their run, and the drawn bounds derive from the
 *  materialized set, not from this gate. The boundary is the live
 *  scrollLeft + paneWidth in content coordinates: without the scroll
 *  term a column slid under the pane still reads visible and a drag
 *  across the pane sweeps it in. The live element wins — the ref
 *  advances only in window grains and can trail a parked scroll by
 *  whole columns (clamped at either end of the range, it freezes
 *  outright) — and the read happens at a hover, so pixel truth is
 *  what the sweep needs. The ref answers only where no viewport
 *  element exists (unit harnesses). */
function slotVisible(slot: number): boolean {
  const grain = scrollLeft.value
  const scrolled = viewport.value?.scrollLeft ?? grain
  return slot < pinnedCount.value || (offsets.value[slot + 1] ?? 0) > paneWidth.value + scrolled
}

/** The data index of each shown column's slot. */
const slotOfData = computed(() => new Map(shownColumns.value.map(({ index }, slot) => [index, slot])))

// The editor survives virtual row and column eviction. Its position is relative to the
// scroll content so native scrolling moves it without a Vue update on every pixel.
const editorCell = computed(() => {
  const cell = focusedCell.value
  if (!cell || !props.rows[cell.row]) return null
  const { row, column: index } = cell
  const slot = slotOfData.value.get(index)
  if (slot === undefined || isCheckboxCell(row, index)) return null
  const column = props.columns[index]
  const value = props.rows[row][index]
  if (cellIconEntry(column, value ?? null)) return null
  return {
    row,
    index,
    column,
    value,
    pinned: slot < pinnedCount.value,
    left: column.name === headerDragged.value
      ? headerGrabLeft.value + headerGhostDx.value
      : offsets.value[slot],
    width: columnWidths.value[slot],
  }
})

// A plain click opens an edit session immediately. Keep its original
// ink on the bitmap until the draft needs native rendering (IME or
// edits): the pristine draft equals the display, so the bitmap's
// glyphs stand in for the input's — one rasterizer for every state.
// The input's own box never gates this: a column sized to its content
// overflows the input (the entry button's pr-6 steals from it) while
// the bitmap still paints the string, ellipsized short of the button.
const bitmapDraft = ref(false)
watch(
  [editorCell, editing, editDiverged, composing, editDraft, dateKind, comboOptions, textAction],
  () => {
    const cell = editorCell.value
    bitmapDraft.value = !!(
      editorInput.value &&
      cell &&
      editing.value &&
      !composing.value &&
      !editDiverged.value &&
      editDraft.value === focusDisplay(cell.value) &&
      !(isMagnitudeType(cell.column.type) && (dateKind.value || comboOptions.value !== null || textAction.value))
    )
  },
  { flush: 'post' },
)

/** The entry button's reservation for the focused cell's bitmap ink —
 *  the canvas fits the pristine draft short of the button the way the
 *  input's pr-6 keeps its native glyphs clear of it. */
const focusRightPad = computed(
  () =>
    (dateKind.value && dateKind.value !== 'time') || comboOptions.value !== null || textAction.value
      ? 24
      : 0,
)

watch(editorCell, () => {
  if (overlayOpen.value) scheduleOverlay()
})

/** The selection's bounding row/slot range within a slot range — the
 *  one derivation all three box projections speak. `slotIn` picks the
 *  range (scrolled slots, pane slots, or every slot for the gutter's
 *  row-only view); a pick widens to full columns when no cells joined;
 *  the full-rectangle guard (optional — the gutter's box means "rows
 *  touched", which a split selection still has) keeps a box honest
 *  for the shapes a box cannot be. The set is the only source: the eye
 *  gate reads the scroll of its own moment, so the endpoints cannot be
 *  re-derived later — a moved boundary would name a rectangle the set
 *  never held (the skipped columns painted back in). */
function selectionBounds(
  slotIn: (slot: number) => boolean,
  requireRectangle = true,
): SelectionBounds | null {
  return walkSelectionBounds(
    selectedCells.value,
    selectedColumns.value,
    props.rows.length,
    slotOfData.value,
    slotIn,
    requireRectangle,
  )
}

/** A slot range's bounds drawn as one content-space rectangle — the
 *  shared body of the box twins; only the slot predicate differs. */
function boxFrom(slotIn: (slot: number) => boolean) {
  const bounds = selectionBounds(slotIn)
  if (!bounds) return null
  const [r1, r2] = bounds.rows
  const [s1, s2] = bounds.slots
  const left = offsets.value[s1]
  const right = offsets.value[s2 + 1] ?? totalWidth.value
  return {
    left,
    top: r1 * ROW_HEIGHT,
    width: right - left,
    height: (r2 - r1 + 1) * ROW_HEIGHT,
  }
}

/** The selection's scrolled range as one box — the follow's home turf.
 *  Derived from the set (occluded slots never joined, so the range is
 *  contiguous by construction); the full-rectangle guard falls back to
 *  per-cell painting for the shapes a box cannot be (the
 *  discontiguous future). A picked column follows the same convention
 *  through the same box. The box's left sliver slides under the pane
 *  naturally — pane cells are opaque and above it. */
const selectionBox = computed(() => boxFrom((slot) => slot >= pinnedCount.value))

/** Whether the box owns the scrolled range — when it does, scrolled
 *  cells leave selection painting to it (one moving element, the
 *  frame budget's old friend). */
const boxPaintsScrolled = computed(() => selectionBox.value !== null)

/** The pane's own segment of the same selection — the range box's twin,
 *  so a selection crossing the pane edge moves as one body on both
 *  sides (the pane cells used to light up instantly while the box was
 *  still gliding). Same derivation with the slot range capped below
 *  the pinned count, same full-rectangle guard. */
const selectionPaneBox = computed(() => boxFrom((slot) => slot < pinnedCount.value))

/** Same handoff for the pane's cells. */
const boxPaintsPane = computed(() => selectionPaneBox.value !== null)

// ---- decorations: the contract surface the render reads. The
// producers live in the controller; the aliases unwrap the instance's
// bundle for the render (the template names stay untouched).

const headerDecorations = computed(() => props.instance.decorations.header())

const gutterDecorations = computed(() => props.instance.decorations.gutter())

const bodyDecorations = computed(() => props.instance.decorations.body())

const selectionGutterBox = computed(() => {
  if (gutterDecorations.value.length !== 1) return null
  const { fromRow, toRow } = gutterDecorations.value[0]
  return {
    left: 0,
    top: fromRow * ROW_HEIGHT,
    width: gutterWidth.value,
    height: (toRow - fromRow + 1) * ROW_HEIGHT,
  }
})

/** The split selection's gutter segments — static siblings of the
 *  followed box, painted instantly like the body's per-cell fallback for
 *  the shapes a box cannot be. */
const splitGutterRuns = computed(() =>
  gutterDecorations.value.length > 1
    ? gutterDecorations.value.map(({ fromRow, toRow }) => ({
        top: fromRow * ROW_HEIGHT,
        height: (toRow - fromRow + 1) * ROW_HEIGHT,
      }))
    : [],
)

/** The box follows its target every frame instead of via a CSS
 *  transition. A transition retarget mid-flight restarts its curve —
 *  sprint out of the old target, settle into the new one — so chained
 *  cell crossings pulse, which reads as dropped frames. Per-frame
 *  exponential decay keeps velocity continuous and lag bounded.
 *
 *  Snappy vs animated share one millisecond budget on a single time
 *  constant — a tight τ kills the visible glide, a loose τ trails the
 *  pointer. But the two percepts never coexist: tracking matters only
 *  while the target hops, animation only once it goes quiet. So two
 *  modes switched by target quiet-time: fast drags never pause long
 *  enough to release and hug the pointer; slow drags release between
 *  crossings and every hop becomes a short glide; the drag stop and
 *  programmatic extents (shift+click, shift+arrows) close their
 *  remaining gap visibly. */
const BOX_TRACK_TAU = 50 // ms — target hopping: hug it
const BOX_SETTLE_TAU = 160 // ms — target quiet: glide the gap shut
const BOX_QUIET_MS = 100 // hop silence that switches the mode
/** One followed rectangle. The scrolled range's box and the pane's twin
 *  are two instances sharing one rAF and one mode clock — the two
 *  segments of a single selection move as one body. */
interface BoxFollow {
  anim: { left: number; top: number; width: number; height: number }
  target: () => { left: number; top: number; width: number; height: number } | null
  el: () => HTMLElement | null
}

const boxEl = ref<HTMLElement | null>(null)
const paneBoxEl = ref<HTMLElement | null>(null)
const gutterBoxEl = ref<HTMLElement | null>(null)
const boxFollows: BoxFollow[] = [
  {
    anim: { left: 0, top: 0, width: 0, height: 0 },
    target: () => selectionBox.value,
    el: () => boxEl.value,
  },
  {
    anim: { left: 0, top: 0, width: 0, height: 0 },
    target: () => selectionPaneBox.value,
    el: () => paneBoxEl.value,
  },
  {
    anim: { left: 0, top: 0, width: 0, height: 0 },
    target: () => selectionGutterBox.value,
    el: () => gutterBoxEl.value,
  },
]
let boxRaf = 0
let boxLast = 0
let boxTargetAt = 0

function writeBox(follow: BoxFollow): void {
  const el = follow.el()
  if (!el) return
  el.style.left = `${follow.anim.left}px`
  el.style.top = `${follow.anim.top}px`
  el.style.width = `${follow.anim.width}px`
  el.style.height = `${follow.anim.height}px`
}

/** The pane twin's horizontal counter-shift: its coordinates are pane
 *  slots' content offsets, but it hangs in the scrolled content where
 *  the viewport's scrollLeft translates everything by -scrollLeft —
 *  so it would slide away from the pinned cells it belongs to. The
 *  pinned cells stick (sticky), the box does not; this transform is
 *  the box's own stick. Read off the element every frame — the
 *  scrollLeft ref updates in column-window grains, the box must track
 *  every pixel. */
function stickPaneBox(): void {
  const el = paneBoxEl.value
  if (!el) return
  const shift = viewport.value?.scrollLeft ?? 0
  el.style.transform = `translateX(${shift}px)`
}

function boxStep(now: number): void {
  const dt = boxLast ? Math.min(now - boxLast, 100) : 16
  boxLast = now
  const tau = now - boxTargetAt > BOX_QUIET_MS ? BOX_SETTLE_TAU : BOX_TRACK_TAU
  const k = 1 - Math.exp(-dt / tau)
  let moving = false
  let active = false
  for (const follow of boxFollows) {
    const target = follow.target()
    if (!target) continue
    active = true
    let settled = true
    for (const key of ['left', 'top', 'width', 'height'] as const) {
      const delta = target[key] - follow.anim[key]
      if (Math.abs(delta) > 0.5) settled = false
      follow.anim[key] += delta * k
    }
    if (settled) {
      // τ never reaches the target exactly — snap the last half-pixel
      Object.assign(follow.anim, target)
    }
    writeBox(follow)
    if (!settled) moving = true
  }
  stickPaneBox()
  if (!active) {
    boxRaf = 0
    boxLast = 0
    return
  }
  boxRaf = moving ? requestAnimationFrame(boxStep) : 0
  if (!boxRaf) boxLast = 0
}

watch(
  [selectionBox, selectionPaneBox, selectionGutterBox],
  ([box, pane, gutter], [prevBox, prevPane, prevGutter]) => {
    if (!box && !pane && !gutter) return
    boxTargetAt = performance.now()
    // A fresh box starts ON its target (no fly-in from a stale spot);
    // later hops always glide from wherever the box stands — even
    // after the follow had fully settled in between.
    for (const [follow, target, prev] of [
      [boxFollows[0], box, prevBox],
      [boxFollows[1], pane, prevPane],
      [boxFollows[2], gutter, prevGutter],
    ] as const) {
      if (target && !prev) {
        Object.assign(follow.anim, target)
        writeBox(follow)
      }
    }
    stickPaneBox()
    if (!boxRaf) {
      boxLast = 0
      boxRaf = requestAnimationFrame(boxStep)
    }
  },
  { flush: 'post' },
)

onBeforeUnmount(() => cancelAnimationFrame(boxRaf))
onDeactivated(() => {
  // The handle must zero with the cancel: a stale non-zero boxRaf keeps
  // every restart guard (`!boxRaf`) false, freezing the follow at its
  // last geometry across the KeepAlive boundary.
  cancelAnimationFrame(boxRaf)
  boxRaf = 0
  boxLast = 0
})
onActivated(() => {
  if ((selectionBox.value || selectionPaneBox.value || selectionGutterBox.value) && !boxRaf) {
    boxRaf = requestAnimationFrame(boxStep)
  }
})

/** The cell's icon entry — null keeps the text paint. */
function cellIconEntry(column: GridColumn, value: unknown): CellIconEntry | null {
  return props.cellIcon ? (props.cellIcon(column, value) ?? null) : null
}

/** Style shared by the plain cell and its focused input — the NULL
 *  treatment and PK/FK decoration must read identically in both. */
function cellClasses(index: number, value: unknown): string[] {
  const marks = bodyDecorations.value.columnMarks(index)
  return [
    mutedItalicOf(value, settings.nullStyle) ? 'text-muted-foreground/60 italic' : '',
    // Bold only: the primary key has no navigation, so an underline
    // would read as a link (or worse, strikethrough). The FK marks
    // identity (which column is a relation endpoint), not a clickable
    // affordance — jumps live in the cell menu.
    marks.includes('primary-key') ? 'font-semibold text-foreground' : '',
    marks.includes('foreign-key')
      ? 'text-primary underline decoration-dashed underline-offset-2'
      : '',
  ]
}

// A requery (new filter/sort): the result set is different, so the
// viewport goes back to the top-left. Both axes write the DOM — the
// browser dispatches real scroll events and the whole follow chain
// (the column window, the header mirror, the pane stick) re-derives
// through the one funnel. Writing the scrollLeft ref alone would
// desync it from the element: the rendered window would point at
// column zero while the element still sits scrolled — the blank page
// a flip from a scrolled position used to paint.
watch(
  () => props.scrollResetEpoch,
  () => {
    const element = viewport.value
    if (!element) return
    element.scrollTop = 0
    element.scrollLeft = 0
  },
)

// The dev grid probe (#/dev/grid) mirrors debugState; product hosts
// read the projections and call the verbs.
defineExpose({
  /** The scrolling viewport — hosts running a second grid over the
   *  same table use it for scroll lockstep (read/write scrollLeft,
   *  listen for scroll). */
  viewport,
  /** The header's height (rem string) — overlaid affordances start
   *  below it. */
  headerHeight,
  /** Scroll one row to mid-viewport and breathe it (post-apply
   *  reveal). */
  revealRow,
  /** The row breath alone, viewport untouched — the settle cue for
   *  in-place reorders. */
  breatheRow,
  /** The slot-swap slide for an in-place reorder: call in the same
   *  tick as the mutation, with rowMotion.slotMoves(before, after). */
  slideRows,
  /** The focused cell, read-only. */
  focusedCell: computed(() => focusedCell.value),
  /** Abort the open edit without committing — for hosts that replace
   *  the focused cell's content programmatically (the staged paste);
   *  an active draft would otherwise clobber the new value on blur. */
  cancelEdit,
  /** The first picked column, read-only — the paste anchor's
   *  fallback. */
  selectedColumn: computed(() => selectedColumn.value),
  /** The selection's covered rows, read-only: a picked column spans
   *  every loaded row; empty when nothing is picked — hosts fall back
   *  to the focused row. */
  selectedRows: computed(() => selectedRows.value),
  /** The dev grid probe's mirror: the interaction state the public
   *  API no longer carries. Product code does not read it. */
  debugState: computed(() => ({
    editing: editing.value,
    composing: composing.value,
    editDraft: editDraft.value,
    editBaseline: editBaseline.value,
    selectionAnchor: selectionAnchor.value,
    selectionExtent: selectionExtent.value,
    selectedCellsSize: cellSetSize(selectedCells.value),
    selectedColumns: [...selectedColumns.value],
    dragArmed: dragArmed.value,
    dragStarted: dragStarted.value,
  })),
  revealColumn,
  // The engine's transients the controller's decoration producers
  // merge in (the surface query channel).
  revealedColumn: () => revealedColumn.value || null,
  ghostColumn: () => headerDragged.value,
  hoveredRow: () => hoveredRow.value,
  // The machine's command and query channel: the controller bridges
  // the capability packages through these.
  focusEditInput,
  selectEditValue,
  stageEditValue,
  scrollCellIntoView,
  topRenderedRow,
  focusViewport,
  viewportRect,
  scrollBy,
  hitTest,
  displayOrder,
  slotVisible,
  viewportRows,
  focusDisplay,
  resolveEdit,
  editBlurExcused,
  editBlocked,
})
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
  <DropdownMenuRoot :open="tableMenu" @update:open="tableMenu = $event">
    <!-- header row: the corner slot (the table's own options menu)
         sits left of the clipped header box, in line with the gutter
         below. The header scrolls its own clipped box in lockstep with
         the viewport (overflow:hidden still accepts programmatic
         scrollLeft), so frozen cells pin by the same sticky rule the
         editor cell follows. -->
    <div class="flex">
      <div
        class="flex shrink-0 items-center justify-center border-b border-r border-border bg-muted/75"
        :style="{ width: gutterWidth + 'px' }"
      >
        <DropdownMenuTrigger v-if="cornerMenu !== false" as-child>
          <button
            type="button"
            class="flex h-full w-full cursor-pointer items-center justify-center text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
            :title="t('gridMenu.settings')"
          >
            <MoreHorizontal class="size-3" />
          </button>
        </DropdownMenuTrigger>
      </div>
      <div
        ref="headerScroll"
        class="min-w-0 flex-1 overflow-hidden border-b border-border bg-muted/75"
      >
      <div
        ref="header"
        class="relative flex font-mono text-xs text-foreground"
        :class="headerDragged !== null ? 'select-none' : ''"
        :style="{ width: contentWidth + 'px', height: headerHeight }"
      >
        <!-- double-click fits a column to its content — the whole
             header is the target (the 1.5px resize handle was a needle
             to thread); the two leading single clicks pick the column,
             idempotent under the replace rule -->
        <div
          v-for="view in gridCells"
          :key="view.column.name"
          class="flex cursor-pointer flex-col px-2 font-semibold transition-colors"
          :class="[
            view.pinned ? 'sticky z-10 shrink-0' : 'absolute top-0',
            headerDecorations(view.index).includes('selected') ? 'text-primary' : '',
            headerDecorations(view.index).includes('arrival-flash') ? 'column-flash' : '',
            view.pinned && view.slot === pinnedCount - 1 && paneScrolls ? 'pane-edge' : '',
            headerDragged === view.column.name
              ? 'cursor-grabbing z-20 bg-muted shadow-2'
              : '',
          ]"
          :style="{
            left: (headerDragged === view.column.name ? headerGrabLeft : view.left) + 'px',
            width: view.width + 'px',
            height: headerHeight,
            ...(headerDragged === view.column.name
              ? { transform: `translateX(${headerGhostDx}px)` }
              : {}),
            ...(view.pinned ? { background: FROZEN_HEADER_BG } : {}),
          }"
          :data-col="view.index"
          @mousedown="pressHeader($event, view.slot)"
          @click="headerClick($event, view.index)"
          @dblclick="autofitColumn(view.column)"
          @contextmenu.prevent.stop="onHeaderContext($event, view.column.name)"
        >
          <div class="truncate" :class="headerLines ? 'h-5 leading-5' : 'h-7 leading-7'">
            {{ headerLabels?.[view.column.name] ?? view.column.name }}
            <!-- pinned marker: state the eye can find without scrolling —
                 the pane's shadow only draws while the grid scrolls -->
            <Pin
              v-if="view.pinned"
              class="ml-0.5 inline size-2.5 text-muted-foreground/70"
              :title="t('headerMenu.unfreeze')"
            />
            <span
              v-if="headerDecorations(view.index).includes('primary-key')"
              class="ml-0.5 rounded bg-warning/12 px-1 text-4xs font-semibold text-warning-text"
            >
              PK
            </span>
            <!-- active sort indicator (the menu segment shows the full state) -->
            <ArrowUp
              v-if="sort && sort.column === view.column.name && sort.dir === 'asc'"
              class="ml-0.5 inline size-2.5 text-muted-foreground"
            />
            <ArrowDown
              v-else-if="sort && sort.column === view.column.name && sort.dir === 'desc'"
              class="ml-0.5 inline size-2.5 text-muted-foreground"
            />
          </div>
          <!-- extra lines in quiet small text: the type (data
               terms, mono) and the comment (human language, sans —
               the mono stack has no CJK glyphs to fall back on) -->
          <div
            v-if="showHeaderTypes"
            class="h-4 truncate font-normal text-3xs leading-4 text-muted-foreground"
          >
            {{ view.column.type }}
          </div>
          <div
            v-if="showHeaderComments"
            class="h-4 truncate font-sans text-3xs font-normal leading-4 text-muted-foreground"
          >
            {{ columnComments?.[view.column.name] ?? '' }}
          </div>
          <!-- resize handle: drag to resize (double-click anywhere on
               the header fits the column — see the header's own binding) -->
          <span
            class="absolute inset-y-0 right-0 z-10 w-1.5 cursor-col-resize hover:bg-muted-foreground/60"
            @click.stop
            @mousedown="beginResize(view.column, $event)"
          />
        </div>
      </div>
      </div>
    </div>

    <!-- body row: the gutter (whole-row selection's entry) sits on the
         viewport's left edge, outside the scroller itself -->
    <div class="flex min-h-0 flex-1">
      <div
        class="relative shrink-0 overflow-hidden border-r border-border bg-card"
        :style="{ width: gutterWidth + 'px' }"
        @wheel="onGutterWheel"
      >
        <div
          ref="gutterInner"
          class="relative font-mono text-2xs"
          :style="{ height: virtualizer.getTotalSize() + 'px' }"
        >
          <template
            v-for="virtualRow in virtualRows"
            :key="virtualRow.index"
          >
            <!-- the drag-handle gutter: the host's row-move verb starts
                 here; a staged-deleted row's handle goes inert. The row
                 tint keeps its projection — the gutter stays the row's
                 own column, only the verb changes. -->
            <button
              v-if="rowHandle !== undefined"
              type="button"
              tabindex="-1"
              :data-index="virtualRow.index"
              class="absolute left-0 flex w-full cursor-grab select-none items-center justify-center border-b border-(--grid-line) text-muted-foreground/60 hover:bg-foreground/5 hover:text-foreground active:bg-foreground/15 active:text-foreground"
              :class="[
                rowTint(virtualRow.index),
                deletedRows?.has(virtualRow.index) ? 'pointer-events-none opacity-30' : '',
              ]"
              :style="{
                top: virtualRow.start + 'px',
                height: ROW_HEIGHT + 'px',
                lineHeight: ROW_HEIGHT + 'px',
              }"
              :title="rowHandle"
              @pointerdown="onHandleDown($event, virtualRow.index)"
            >
              <GripVertical class="size-3" />
            </button>
            <button
              v-else
              type="button"
              tabindex="-1"
              :data-index="virtualRow.index"
              class="absolute left-0 w-full cursor-default select-none border-b border-(--grid-line) pr-1.5 text-right text-muted-foreground/60"
              :class="[rowTint(virtualRow.index)]"
              :style="{
                top: virtualRow.start + 'px',
                height: ROW_HEIGHT + 'px',
                lineHeight: ROW_HEIGHT + 'px',
              }"
              @mousedown="pressRowHeader($event, virtualRow.index)"
              @mouseover="hoverRowHeader($event, virtualRow.index)"
            >
              <!-- numbers only when asked for: the gutter's real job is
                   the whole-row handle; the count is an option. New rows
                   carry the * identity mark with or without the counts. -->
              <span v-if="isNewRow(virtualRow.index)">*</span>
              <span v-else-if="showRowNumbers">{{ virtualRow.index + 1 }}</span>
            </button>
          </template>
          <!-- the row selection's gutter segment — the follow's third
               projection, above the row-number tints like its siblings
               sit above the cells -->
          <div
            v-if="selectionGutterBox"
            ref="gutterBoxEl"
            class="pointer-events-none absolute border border-primary bg-primary/10"
          ></div>
          <!-- split selections: the touched rows' own segments, the
               contiguous case handled by the followed box above -->
          <div
            v-for="(run, index) in splitGutterRuns"
            :key="index"
            class="pointer-events-none absolute border border-primary bg-primary/10"
            :style="{ top: run.top + 'px', width: gutterWidth + 'px', height: run.height + 'px' }"
          ></div>
        </div>
      </div>
      <!-- body: focusable so a column pick can park DOM focus inside
           the grid (clipboard and key events keep bubbling from it) -->
      <div
        ref="viewport"
        tabindex="-1"
        class="min-w-0 flex-1 overflow-auto select-text [scrollbar-gutter:stable] focus:outline-none"
        @scroll.passive="onScroll(); onHoverScroll()"
        @mousedown="onCellMouse"
        @mousemove="onHoverMove"
        @click="onCellMouse"
        @contextmenu="onCellMouse"
        @mouseleave="hoveredRow = -1"
        @paste="emit('paste', $event)"
      >
      <!-- explicit empty state: loaded-and-empty must read differently
           from still-loading (spinner) and from real NULL cells -->
      <div
        v-if="rows.length === 0"
        class="flex h-full items-center justify-center text-2xs text-muted-foreground"
      >
        {{ t('workspace.noRows') }}
      </div>
      <div
        v-else
        :style="{ height: virtualizer.getTotalSize() + (bottomPad ?? 0) + 'px', width: contentWidth + 'px', position: 'relative' }"
      >
        <!-- The canvas bitmap is the content's first child: the overlay
             layers below it (controls, selection boxes, the editor)
             paint above it by DOM order. -->
        <GridCanvas
          :viewport="viewport"
          :rows="rows"
          :grid-cells="gridCells"
          :virtual-rows="virtualRows"
          :content-width="contentWidth"
          :focused-cell="focusedCell"
          :editing="editing"
          :bitmap-draft="bitmapDraft"
          :focus-right-pad="focusRightPad"
          :decorations="bodyDecorations"
          :preview-text="previewText"
          :fill-draft="editDraft"
          :is-checkbox-cell="isCheckboxCell"
          :is-icon-cell="isIconCell"
          :box-paints-pane="boxPaintsPane"
          :box-paints-scrolled="boxPaintsScrolled"
          :pane-scrolls="paneScrolls"
          :ghost="
            headerDragged !== null
              ? { name: headerDragged, left: headerGrabLeft + headerGhostDx }
              : null
          "
          :flashed-row="flashedRow"
          :flashed-column="revealedColumn"
          :changed-cells="changedCells"
        />
        <!-- Icon and checkbox cells ride the DOM above the bitmap: the
             control and the glyph stay components, the bitmap paints
             nothing under them. The pinned layer counter-translates
             horizontally in onScroll — sticky positioning is out of
             reach for an absolute overlay layer. Both layers
             render the one overlay-cell component; they differ only
             in positioning, never in content. -->
        <div
          v-if="pinnedOverlayCells.length"
          ref="overlayPinnedEl"
          class="pointer-events-none absolute inset-0"
        >
          <GridOverlayCell
            v-for="cell in pinnedOverlayCells"
            :key="'p' + cell.kind + ',' + cell.row + ',' + cell.view.index"
            :cell="cell"
            :value="rows[cell.row]?.[cell.view.index]"
            :disabled="isCheckboxCellDisabled"
            :focused="isFocusedCell"
            :display="display"
            :focus-tint="FOCUS_CELL_TINT"
          />
        </div>
        <div
          v-if="scrolledOverlayCells.length"
          class="pointer-events-none absolute inset-0"
        >
          <GridOverlayCell
            v-for="cell in scrolledOverlayCells"
            :key="cell.kind + ',' + cell.row + ',' + cell.view.index"
            :cell="cell"
            :value="rows[cell.row]?.[cell.view.index]"
            :disabled="isCheckboxCellDisabled"
            :focused="isFocusedCell"
            :display="display"
            :focus-tint="FOCUS_CELL_TINT"
          />
        </div>
        <!-- Keep the first press and release on the original cell until the drag ends.
             Later presses inside the input use the browser's native text selection. -->
        <div
          v-if="editorCell"
          class="pointer-events-none absolute left-0 flex w-full font-mono text-data"
          :style="{
            top: editorCell.row * ROW_HEIGHT + 'px',
            height: CELL_HEIGHT + 'px',
            lineHeight: ROW_HEIGHT + 'px',
          }"
        >
          <div
            ref="editorEl"
            data-grid-editor
            class="h-full shrink-0 truncate"
            :class="[
              editorCell.pinned ? 'sticky z-10' : 'absolute top-0',
              headerDragged === editorCell.column.name ? 'z-10' : '',
              editorCell.left > 0 ? 'border-l border-transparent' : '',
              !dragArmed ? 'pointer-events-auto' : '',
              ...cellClasses(editorCell.index, editorCell.value),
            ]"
            :style="{ left: editorCell.left + 'px', width: editorCell.width + 'px' }"
          >
            <input
              ref="editorInput"
              :value="editing ? cellMarks(editDraft) : cellMarks(focusDisplay(editorCell.value))"
              :placeholder="
                editing
                  ? ''
                  : (cellHint?.(editorCell.column) ?? display(editorCell.value))
              "
              :readonly="!editing"
              class="absolute inset-0 h-full w-full cursor-text font-mono text-data not-italic outline-none"
              :class="[
                // The wrapper's left border already consumes one pixel.
                editorCell.left > 0 ? 'pl-[7px]' : 'pl-2',
                // Keep the idle input interactive for caret placement.
                // A pristine draft keeps the bitmap ink under the native caret.
                editing
                  ? (bitmapDraft
                      ? 'bg-transparent text-transparent caret-foreground selection:bg-primary selection:text-primary-foreground '
                      : 'bg-background text-foreground ') +
                    'ring-1 ring-inset ' +
                    (editResolution === 'invalid'
                      ? 'ring-error'
                      : editDiverged
                        ? 'ring-success'
                        : 'ring-primary')
                  : 'opacity-0',
                // the focused cell must not shift the glyphs: numeric
                // columns keep the plain cell's right alignment; the
                // calendar and chevron entries reserve the right edge
                isMagnitudeType(editorCell.column.type) ? 'text-right' : '',
                editing &&
                  ((dateKind && dateKind !== 'time') || comboOptions !== null || textAction)
                  ? 'pr-6'
                  : 'pr-2',
              ]"
              spellcheck="false"
              @beforeinput="editBeforeinput"
              @copy="editCopy"
              @cut="editCut"
              @input="editInput"
              @keydown="onEditKeydown"
              @mousedown="onEditMousedown"
              @blur="editBlur"
              @dblclick="handlers.doubleClickCell()"
              @compositionstart="compositionStart"
              @compositionend="compositionEnd"
            />
            <!-- the calendar entry: toggles the month panel below; the
                 press never takes focus — the edit session owns it.
                 The dblclick stops here too — the cell's own dblclick
                 handler resets the draft. -->
            <button
              v-if="editing && dateKind && dateKind !== 'time'"
              type="button"
              tabindex="-1"
              class="absolute inset-y-0 right-0 flex w-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
              :class="editorPanelOpen ? 'bg-foreground/5 text-foreground' : ''"
              @mousedown.stop.prevent
              @click.stop="editorPanelOpen = !editorPanelOpen"
              @dblclick.stop.prevent
            >
              <Calendar class="size-2.5" />
            </button>
            <!-- the combobox entry: toggles the option list below; the
                 press never takes focus — the edit session owns it.
                 Reopening after an Escape goes through this button too —
                 hijacking the Down key would break the grid's arrow
                 navigation. -->
            <button
              v-if="editing && comboOptions !== null"
              type="button"
              tabindex="-1"
              class="absolute inset-y-0 right-0 flex w-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
              :class="comboOpen ? 'bg-foreground/5 text-foreground' : ''"
              @mousedown.stop.prevent
              @click.stop="comboOpen ? closeCombo() : openCombo()"
              @dblclick.stop.prevent
            >
              <ChevronDown class="size-2.5" />
            </button>
            <!-- the text editor's action entry: the host's declared
                 button (the decoration slot the calendar entry uses); the
                 press never takes focus — the edit session owns it —
                 and reports cell-action with the button's coordinates
                 (the host's overlay anchors there). -->
            <button
              v-if="editing && textAction"
              type="button"
              tabindex="-1"
              class="absolute inset-y-0 right-0 flex w-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
              :title="textAction.title"
              @mousedown.stop.prevent
              @click.stop="onActionClick"
              @dblclick.stop.prevent
            >
              <component :is="textAction.icon" class="size-2.5" />
            </button>
            <!-- the editor's normalization chip: the exact text Enter
                 will send, shown only while it differs from what is
                 typed — a keyword expanding, a pad or a default date
                 filling in. Silent when the draft already matches,
                 and hidden behind the open panel (same corner, the
                 panel carries the value). Teleported with the panel:
                 the cell is an overflow-hidden clipper, and an
                 in-cell overlay below its box never paints. -->
            <Teleport to="body">
              <div
                v-if="chipText !== null"
                :ref="setChipEl"
                class="pointer-events-none absolute z-40 whitespace-nowrap rounded-md border border-border bg-popover/90 px-1.5 py-0.5 font-mono text-3xs text-foreground shadow-2 backdrop-blur-md"
                :style="overlayStyle"
              >
                → {{ chipText }}
              </div>
              <DateCellOverlay
                v-if="editorPanelOpen && editing && dateKind && dateKind !== 'time'"
                :ref="setPanelEl"
                :style="overlayStyle"
                :selected="panelAnchor.selected"
                :initial-year="panelAnchor.year"
                :initial-month="panelAnchor.month"
                :today="panelAnchor.today"
                :with-time="dateKind === 'datetime'"
                :initial-time="panelAnchor.time"
                @pick="onPanelPick"
                @time-input="onPanelTimeInput"
                @time-done="onPanelTimeDone"
                @time-focusout="onPanelTimeFocusout"
              />
              <ComboCellOverlay
                v-if="comboOpen && comboItems.length > 0"
                :ref="setComboListEl"
                :style="[overlayStyle, { width: editorCell.width + 'px' }]"
                :options="comboItems"
                :highlighted="comboHighlighted"
                @pick="onComboPick"
              />
            </Teleport>
          </div>
        </div>
        <!-- The scrolled range's selection: ONE box object (fill and
             border live on the same div, so they cannot desync), followed
             per frame; its left sliver slides under the pane's opaque
             pinned cells. The pane's twin below is the same follow's
             second projection — one selection, one motion, on both
             sides of the pane edge. -->
        <div
          v-if="selectionBox"
          ref="boxEl"
          class="pointer-events-none absolute border border-primary bg-primary/10"
        ></div>
        <div
          v-if="selectionPaneBox"
          ref="paneBoxEl"
          class="pointer-events-none absolute z-10 border border-primary bg-primary/10"
        ></div>
        </div>
      </div>
    </div>
    <!-- the corner menu: select all's own toggle, then the table's own
         display options — every item keeps the menu open (the select
         is prevented from closing; the corner button toggles) -->
    <DropdownMenuPortal>
      <DropdownMenuContent as-child align="start">
        <div :class="MENU_CARD_CLASS">
          <DropdownMenuItem as-child @select.prevent="toggleSelectAll">
            <UiPopoverItem>
              <Grid2x2 class="size-2.5 shrink-0 text-muted-foreground" />
              <!-- both labels stacked, one invisible: the slot holds the wider
                   of the two, so the flip never resizes the card -->
              <span class="relative">
                <span :class="isAllSelected ? 'invisible' : ''">{{ t('gridMenu.selectAll') }}</span>
                <span class="absolute left-0 top-0" :class="isAllSelected ? '' : 'invisible'">{{
                  t('gridMenu.deselectAll')
                }}</span>
              </span>
            </UiPopoverItem>
          </DropdownMenuItem>
          <div class="mx-2 my-1 h-px bg-border" />
          <!-- every check's slot stays reserved — a popping check would
               resize the card mid-visit -->
          <DropdownMenuItem as-child @select.prevent="toggleRowNumbers">
            <UiPopoverItem>
              <ListOrdered class="size-2.5 shrink-0 text-muted-foreground" />
              {{ t('gridMenu.rowNumbers') }}
              <Check
                class="ml-auto size-2.5 shrink-0 text-muted-foreground"
                :class="settings.rowNumbers ? '' : 'invisible'"
              />
            </UiPopoverItem>
          </DropdownMenuItem>
          <DropdownMenuItem as-child @select.prevent="toggleHeaderTypes">
            <UiPopoverItem>
              <Braces class="size-2.5 shrink-0 text-muted-foreground" />
              {{ t('headerMenu.showTypes') }}
              <Check
                class="ml-auto size-2.5 shrink-0 text-muted-foreground"
                :class="settings.headerTypes ? '' : 'invisible'"
              />
            </UiPopoverItem>
          </DropdownMenuItem>
          <DropdownMenuItem as-child @select.prevent="toggleHeaderComments">
            <UiPopoverItem>
              <MessageSquare class="size-2.5 shrink-0 text-muted-foreground" />
              {{ t('headerMenu.showComments') }}
              <Check
                class="ml-auto size-2.5 shrink-0 text-muted-foreground"
                :class="settings.headerComments ? '' : 'invisible'"
              />
            </UiPopoverItem>
          </DropdownMenuItem>
        </div>
      </DropdownMenuContent>
    </DropdownMenuPortal>
    </DropdownMenuRoot>
  </div>
</template>
