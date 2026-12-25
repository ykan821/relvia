<script setup lang="ts">
/**
 * One open table: assembles the filter bar, data grid, cell preview,
 * verb bar (verbs, the result's stats and pager) and the endpoint-jump
 * plumbing around the query lifecycle (useTableQuery) — this component
 * is the composition layer, the pieces own their logic.
 */
import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  CircleStop,
  Columns3,
  Copy,
  FileOutput,
  EyeOff,
  Filter,
  Loader2,
  Pin,
  PinOff,
  Play,
  Plus,
  RefreshCw,
  SquarePen,
  Trash2,
  TriangleAlert,
} from 'lucide-vue-next'
import UiOverlay from '@/components/ui/UiOverlay.vue'
import UiStateBlock from '@/components/ui/UiStateBlock.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiToast from '@/components/ui/UiToast.vue'
import { DropdownMenuItem } from 'reka-ui'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import Grid from '@/components/grid/Grid.vue'
import { applyOrder, orderedDisplayColumns, pinnedFirst, reconcileOrder } from '@/components/grid/columnSizing'
import { cellSet, cellSetAdd } from '@/components/grid/cellSelection'
import { useGridActions, useGridInstance } from '@/components/grid/controller'
import {
  type CellChange,
  type CoordinateRowRef,
  type IdentityRowRef,
} from '@/components/grid/draft/refs'
import {
  useDraftRowDelete,
  type ClearPayload,
  type FillPayload,
  type RowDeletePayload,
  type SelectionIO,
} from '@/components/grid/draft/verbs'
import DraftCellMenu from '@/components/grid/draft/DraftCellMenu.vue'
import type { MenuScope } from '@/components/grid/draft/menu'
import { dataCellMenu } from './dataCellMenu'
import { findGridMatches } from '@/lib/gridFind'
import { errorMessage } from '@/lib/errors'
import { useRiskGuard } from '@/lib/riskGuard'
import { mysqlDateKind } from '@/lib/dateInput'
import { isStringType } from '@/lib/mysqlTypes'
import GridFindStrip from './GridFindStrip.vue'
import { stageInsertText } from '@/lib/insertColumn'
import { fetchColumns, type ColumnMeta } from '@/api/metadata'
import { useWorkspaceStore, type PreviewCell, type TableTab as TableTabInfo } from '@/stores/workspace'
import { useSettingsStore } from '@/stores/settings'
import ColumnPanel from './ColumnPanel.vue'
import FilterBar from './TableFilters.vue'
import { useTableFilters } from './useTableFilters'
import { parseTableSql } from './tableSql'
import type { ApplyResult, QueryParams, SortTerm } from '@/api/query'
import ForeignKeyRowsWindow from './ForeignKeyRowsWindow.vue'
import { useEndpointJump } from './useEndpointJump'
import { showPlannedNotice } from '@/lib/plannedNotice'
import { delayedTrue } from '@/lib/delayedTrue'
import ExportWindow from '@/components/export/ExportWindow.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import UiVerbBar from '@/components/ui/UiVerbBar.vue'
import type { ReadoutEntry } from '@/lib/readout'
import type { EditSessionContract } from '@/components/ui/verbBar'
import { useTableQuery } from './useTableQuery'
import { useTabReadout } from './useTabReadout'
import { useTableEdit, type DataRowRef } from './useTableEdit'
import { insertBlockPasteRow, insertBlockRowAt, partitionRowRefs } from './insertBlock'
import { useHeaderMenu } from './useHeaderMenu'

const props = defineProps<{ tab: TableTabInfo }>()

const { t } = useI18n()
const workspace = useWorkspaceStore()
const settings = useSettingsStore()

const columnsMeta = ref<ColumnMeta[]>([])
const primaryKeys = computed(() =>
  columnsMeta.value.filter((column) => column.is_primary).map((column) => column.name),
)
const primaryKey = computed(() => primaryKeys.value[0])
const whereText = ref('')
const orderTerms = ref<{ column: string; dir: 'asc' | 'desc' }[]>([])
const filters = useTableFilters(columnsMeta, whereText, orderTerms)
const { applied, pending, current, fieldNames, appliedFields } = filters
const metadataReady = ref(false)
const heading = computed(() => props.tab.schema + '.' + props.tab.table)
const resultSummary = computed(() => {
  const value = applied.value
  if (!value || !successful.value) return t('filter.noResult')
  const condition = filters.summary(value)
  const label = value.mode === 'visual' ? t('filter.visual') : t('filter.sql')
  const noFilter = !successful.value.filter && !successful.value.where
  return [label, noFilter && t('filter.noFilter'), condition].filter(Boolean).join(' · ')
})
const validation = ref('')
watch(current, () => { validation.value = '' }, { flush: 'sync' })

const {
  result,
  loading,
  error,
  cancelled,
  elapsedMs,
  pageEpoch,
  scrollEpoch,
  retry,
  successful,
  load,
  gotoPage,
  gotoLastPage,
  cancelLoad,
  refresh,
  patchRows,
  page,
  hasNext,
} = useTableQuery(() => ({
  connectionId: props.tab.connectionId,
  schema: props.tab.schema,
  table: props.tab.table,
  primaryKeys: primaryKeys.value,
}))

/** The busy overlay waits out the grace window — a fast page swap or
 *  refresh repaints in place with no flash; only a load slow enough
 *  to wonder about paints over the tab. The jump to the last page is
 *  one load request (the server's last-page mode), so loading owns
 *  its whole wait like any other flip. */
const loadingPaint = delayedTrue(loading, 250)
const {
  fkColumns,
  jumpTargets,
  dialogTarget,
  openDialog,
  closeDialog,
  dialogOpenInTab,
} = useEndpointJump(() => props.tab)

// The date/time in-cell editor follows the column type: the MySQL
// mapping lives with the host — the grid stays dialect-free and parses.
const dateCellEditor = (column: { type: string }) => mysqlDateKind(column.type)

// --- edit buffer: staged cells overlay the loaded rows; the grid
// renders the merged view and never sees the original set. ---
const columnIndexOf = (name: string): number =>
  result.value?.columns.findIndex((column) => column.name === name) ?? -1

// A table is editable when it carries a primary key — a composite
// key stages a key-values list per row, the wire's own shape.
const editable = computed(() => primaryKeys.value.length > 0)

// Header second line: only commented columns enter the map — the grid
// treats a miss as "type only".
const columnComments = computed(() => {
  const comments: Record<string, string> = {}
  for (const column of columnsMeta.value) {
    if (column.comment) comments[column.name] = column.comment
  }
  return comments
})

const edit = useTableEdit(() => ({
  connectionId: props.tab.connectionId,
  schema: props.tab.schema,
  table: props.tab.table,
  primaryKeys: editable.value ? primaryKeys.value : [],
  pageEpoch: pageEpoch.value,
  original: (row, column) => {
    const index = columnIndexOf(column)
    return index === -1 ? null : (result.value?.rows[row]?.[index] ?? null)
  },
}))

/** The current rows' count — the display array's prefix length; the staged
 *  insert block follows it (id-addressed, survives page swaps). */
const pageRowCount = computed(() => result.value?.rows.length ?? 0)

/** The insert block's membership version. A row joining, leaving, or
 *  moving within the block shifts the display rows at and after the
 *  seam — stale selection and focus coordinates must void the way a
 *  page swap voids them, so the bump is delivered through the grid's
 *  data-epoch input. The watched key is the id sequence:
 *  net-length-neutral membership changes still shift the seam. */
const insertEpoch = ref(0)
watch(
  () => edit.inserts.value.map((row) => row.id).join('|'),
  () => {
    insertEpoch.value += 1
  },
)

/** The staged insert rows projected onto the column array (undefined =
 *  untouched, null = an explicit NULL) — the grid's trailing rows. */
const insertRows = computed(() => {
  const page = result.value
  if (!page || edit.inserts.value.length === 0) return []
  const indexByName = new Map(page.columns.map((column, index) => [column.name, index]))
  return edit.inserts.value.map((row) => {
    const cells: unknown[] = new Array(page.columns.length).fill(undefined)
    for (const [name, value] of row.values) {
      const index = indexByName.get(name)
      if (index !== undefined) cells[index] = value
    }
    return cells
  })
})

/** Rows with staged edits merged in and the insert block appended; the
 *  untouched prefix shares arrays. */
const displayRows = computed(() => {
  const page = result.value
  const merged = (() => {
    if (!page || edit.buffer.value.size === 0) return page?.rows ?? []
    return page.rows.map((row, index) => {
      const cells = edit.buffer.value.get(index)
      if (!cells) return row
      const next = [...row]
      for (const [column, value] of cells) {
        const columnIndex = columnIndexOf(column)
        if (columnIndex >= 0) next[columnIndex] = value
      }
      return next
    })
  })()
  return insertRows.value.length > 0 ? [...merged, ...insertRows.value] : merged
})

const changedCells = computed(() => {
  const changed = cellSet()
  const page = result.value
  if (!page) return changed
  for (const [row, cells] of edit.buffer.value) {
    for (const column of cells.keys()) {
      const columnIndex = columnIndexOf(column)
      if (columnIndex >= 0) cellSetAdd(changed, row, columnIndex)
    }
  }
  // An insert row marks whole — every cell paints the unsaved green,
  // the structure grids' new-row design (not just the typed cells).
  const columnCount = page.columns.length
  edit.inserts.value.forEach((_row, offset) => {
    for (let column = 0; column < columnCount; column += 1) {
      cellSetAdd(changed, pageRowCount.value + offset, column)
    }
  })
  return changed
})

/** The display rows' two identities: current rows by page coordinate, the
 *  trailing block by insert id (insertBlock.ts owns the seam). The one
 *  kind test — every consumer routes through here. */
function resolveDisplayRow(rowIndex: number): DataRowRef | null {
  if (rowIndex < 0) return null
  if (rowIndex < pageRowCount.value) return dataRowRef(rowIndex)
  return insertBlockRowAt(edit.inserts.value, pageRowCount.value, rowIndex)
}

function onCellEdit(payload: { row: number; column: string; text: string }): void {
  const ref = resolveDisplayRow(payload.row)
  if (!ref) return
  if (ref.kind === 'identity') {
    stageInsertText(edit, result.value?.columns ?? [], ref.rowId, payload.column, payload.text)
    return
  }
  edit.stageCell(payload.row, payload.column, emptyValue(payload.text, payload.column))
}

const dataRowRef = (row: number): CoordinateRowRef => ({
  kind: 'coordinate',
  index: row,
  pageEpoch: pageEpoch.value,
})

/** The empty-value rule the selection verbs and the paste share. */
const dataCellFold = (
  _row: CoordinateRowRef,
  _rowIndex: number,
  field: string,
  text: string,
): string | null => emptyValue(text, field)

/** One write entry: the whole walk ends in one stageCells call. */
const dataCellApply = (changes: CellChange<CoordinateRowRef>[]): void =>
  edit.stageCells(
    changes.map((change) => ({ row: change.row.index, column: change.field, value: change.after })),
  )

/** The selection verbs' shared injections: resolve, field, stage and
 *  the one write entry; the clear verb adds its column's empty text.
 *  The field of a data column is its own name (the scope carries
 *  names). */
const dataWalkIO: SelectionIO<CoordinateRowRef> = {
  resolveRow: dataRowRef,
  fieldAt: (column) => column,
  stage: dataCellFold,
  apply: dataCellApply,
}

/** The data grid's wiring bundle: fill and clear walk the current rows
 *  (the primary key drops out of the clear — read-only by contract,
 *  and a whole-row selection always spans it); the paste clamps to
 *  the loaded page (updates cannot grow the table). The row delete
 *  uses Ctrl/Cmd+Delete, one modifier heavier. */
const dataActions = useGridActions<CoordinateRowRef>(
  () => dataTableEl.value,
  () => ({
    walk: dataWalkIO,
    clearAt: (column) => (primaryKeys.value.includes(column) ? null : ''),
    paste: {
      columnCount: displayColumns.value.length,
      resolveRow: (index) => (index < pageRowCount.value ? dataRowRef(index) : null),
      textFieldAt: (slot) => displayColumns.value[slot]?.column.name ?? null,
      stage: dataCellFold,
      apply: dataCellApply,
    },
    slotOf: (column) => displayColumns.value.findIndex((entry) => entry.index === column),
  }),
)

// --- the insert block's own selection verbs: the same walks with the
// insert stage callback (stageInsertText owns the empty-text rule) and
// no PK exclusion — a new row takes its key from the user. ---

const insertWalkIO: SelectionIO<IdentityRowRef<string>> = {
  resolveRow: (rowIndex) => insertBlockRowAt(edit.inserts.value, pageRowCount.value, rowIndex),
  fieldAt: (column) => column,
  stage: (row, _rowIndex, field, text) => stageInsertText(edit, result.value?.columns ?? [], row.rowId, field, text),
}

/** The insert block's bundle: the same walks with the insert stage
 *  callback (stageInsertText owns the empty-text rule), no PK
 *  exclusion — a new row takes its key from the user; the paste grows
 *  the block, one new row per overflow line. */
const insertActions = useGridActions<IdentityRowRef<string>>(
  () => dataTableEl.value,
  () => ({
    walk: insertWalkIO,
    clearAt: () => '',
    paste: {
      columnCount: displayColumns.value.length,
      resolveRow: (index) =>
        insertBlockPasteRow(edit.inserts.value, pageRowCount.value, index, () => edit.addInsert()),
      textFieldAt: (slot) => displayColumns.value[slot]?.column.name ?? null,
      stage: (row, _rowIndex, field, text) =>
        stageInsertText(edit, result.value?.columns ?? [], row.rowId, field, text),
    },
    slotOf: (column) => displayColumns.value.findIndex((entry) => entry.index === column),
  }),
)

/** A selection may span the seam: the cells split by row kind, each
 * side walks its own verbs, one gesture covers both. */
function splitSelection(
  selection: FillPayload['selection'],
): { live: FillPayload['selection']; fresh: FillPayload['selection'] } {
  const live = pageRowCount.value
  const cells = selection.cells
  return {
    live: { ...selection, cells: cells.filter((cell) => cell.row < live) },
    fresh: { ...selection, cells: cells.filter((cell) => cell.row >= live) },
  }
}

function onSelectionFill(payload: FillPayload): void {
  const { live, fresh } = splitSelection(payload.selection)
  edit.runGesture(() => {
    if (live.cells.length > 0) dataActions.onSelectionFill({ ...payload, selection: live })
    if (fresh.cells.length > 0) insertActions.onSelectionFill({ ...payload, selection: fresh })
  })
}

function onSelectionClear(payload: ClearPayload): void {
  const { live, fresh } = splitSelection(payload.selection)
  edit.runGesture(() => {
    if (live.cells.length > 0) dataActions.onSelectionClear({ ...payload, selection: live })
    if (fresh.cells.length > 0) insertActions.onSelectionClear({ ...payload, selection: fresh })
  })
}

// --- paste into the data grid: a TSV block stages cell edits --------

/** The grid's display order (the pinned pane leads) with each column's
 *  raw index — the paste anchor resolves against what the eye sees. */
const displayColumns = computed(() =>
  orderedDisplayColumns(
    result.value?.columns ?? [],
    columnOrder.value,
    hiddenColumns.value,
    pinnedColumns.value,
  ),
)

/** A paste with structure (tab or newline) stages cell by cell from
 *  the anchor — the focused cell, the picked column's first row, or
 *  the grid's top-left. An anchor in the current rows clamps to the
 *  loaded page (updates cannot grow the table); an anchor in the
 *  insert block grows it. A plain single value stays with the input's
 *  native paste. The paste replaced the focused cell's content — the
 *  controller aborts the edit session, the draft is dead text. */
function onGridPaste(event: ClipboardEvent): void {
  if (!dataGrid.view.editable) return
  const anchor = dataTableEl.value?.focusedCell ?? null
  const insertAnchor = anchor !== null && resolveDisplayRow(anchor.row)?.kind === 'identity'
  if (insertAnchor) edit.runGesture(() => insertActions.onPaste(event))
  else dataActions.onPaste(event)
}

// --- new rows: staged inserts render as the grid's trailing block
// (the row-kind router above); the verbs below are its entry points.
// The block exists only while rows are staged — the add verb grows
// it, removing the last row empties it. ---

/** The verb bar's add verb: one fresh row at the block's end, revealed
 *  into view (typing is the staging event; an all-empty row never
 *  enters the change set). The reveal waits a tick — the scroll target
 *  only exists once the new row has rendered its share of the
 *  content height. */
function onAddRow(): void {
  const id = edit.addInsert()
  if (id === '') return // an apply owns the buffer while in flight
  const row = pageRowCount.value + edit.inserts.value.length - 1
  void nextTick(() => dataTableEl.value?.revealRow(row))
}

// The last apply's inserted-row count: inserted rows may not be
// visible (the active WHERE filters them out), so the count needs a
// channel that does not depend on the grid. The window footer keeps
// it as a standing line; the toast is gone — the footer is the record.
const appliedNotice = ref('')

function showAppliedNotice(message: string): void {
  appliedNotice.value = message
}

/** The grid's manual column widths — the controlled map the header
 *  resize writes and the layout order reads. */
const widthOverrides = ref<Record<string, number>>({})

/** Row removal by refs: current rows stage their delete (restorable),
 *  insert rows drop out of the block outright; one gesture covers a
 *  mixed batch. */
function removeRowsByRefs(refs: DataRowRef[]): void {
  edit.runGesture(() => {
    const { currentRows, insertIds } = partitionRowRefs(refs)
    for (const id of insertIds) edit.removeInsert(id)
    if (currentRows.length > 0) edit.stageDeletes(currentRows)
  })
}

/** The rows the grid holds selected — the trash verb's targets. A
 *  picked column spans every loaded row; an empty selection falls
 *  back to the focused row. */
const selectedDataRows = computed(() => {
  const grid = dataTableEl.value
  if (!grid) return []
  const rows = grid.selectedRows ?? []
  if (rows.length === 0 && grid.focusedCell) return [grid.focusedCell.row]
  return [...rows]
})

/** The row verbs' gate as a boolean: a drag rewrites the row list on
 *  every crossing, and a stable boolean keeps those rewrites from
 *  re-rendering the host template. */
const hasSelectedRows = computed(() => selectedDataRows.value.length > 0)

function onDeleteSelectedRows(): void {
  const refs = selectedDataRows.value
    .map((row) => resolveDisplayRow(row))
    .filter((ref): ref is DataRowRef => ref !== null)
  if (refs.length > 0) removeRowsByRefs(refs)
}

/** Revert drops everything staged. */
function onDiscard(): void {
  if (applyBusy.value) return
  edit.reset()
}

/** After a successful apply, the inserted rows end up where the
 * server's order puts them — reveal the first one found in the
 * reloaded page (scroll into view). The watcher is component-scoped
 * (a once-watch registered inside the async handler would leak past
 * unmount and could fire on the wrong page); arming is the flag, the
 * next loaded page spends it. */
const revealArmed = ref<unknown[] | null>(null)

watch(result, (page) => {
  const keys = revealArmed.value
  if (!keys?.length || !page) return
  revealArmed.value = null
  const keyIndex = primaryKey.value ? columnIndexOf(primaryKey.value) : -1
  if (keyIndex === -1) return
  const wanted = new Set(keys.map(String))
  const row = page.rows.findIndex((cells) => wanted.has(String(cells[keyIndex])))
  if (row >= 0) dataTableEl.value?.revealRow(row)
})

function revealInserted(keys: unknown[] | undefined): void {
  revealArmed.value = keys?.length ? keys : null
}

/** Clearing a cell means '' on string columns (the NOT NULL DEFAULT ''
 *  table convention makes NULL a constraint violation there) and NULL
 *  everywhere else, where '' is not representable. */
function emptyValue(text: string, column: string): string | null {
  if (text !== '') return text
  const type = result.value?.columns.find((c) => c.name === column)?.type ?? ''
  return isStringType(type) ? '' : null
}

/** Past this scale an apply stops being glance-verifiable — the staged
 *  marks turn one homogeneous tint and the counts beside the verbs
 *  become abstract numbers. The commit is the one irreversible step,
 *  so past the threshold it restates the scale once, as a guard
 *  dialog. Below it, zero friction: the staged marks ARE the review. */
const APPLY_CONFIRM_SCALE = 100
const applyGuard = ref(false)

async function onApply(): Promise<void> {
  if (loading.value || applyBusy.value) return
  if (edit.bulkScale.value > APPLY_CONFIRM_SCALE) {
    applyGuard.value = true
    return
  }
  await doApply()
}

function confirmApply(): void {
  applyGuard.value = false
  void doApply()
}

// The apply transaction's full window: the RPC plus its trailing
// refetch. Every lock that reads edit.applying (overlay, toolbar,
// guards, grid editing) reads this instead — the transaction owns the
// tab until its refetch has finished, with one overlay instead of an
// applying→loading flicker in between.
const applyingRefresh = ref(false)
const applyBusy = computed(() => edit.applying.value || applyingRefresh.value)
const applyPaint = delayedTrue(applyBusy, 250)
const applyGrace = computed(() => applyBusy.value && !applyPaint.value)
// Lock immediately. Only show query feedback once the overlay is visible.
// The refresh after a write belongs to the apply overlay for its entire lifetime.
const stopPaint = computed(() => loadingPaint.value && !applyBusy.value)
const loadingGrace = computed(() => loading.value && !loadingPaint.value && !applyBusy.value)

function queryButton(unavailable = false) {
  const disabled = unavailable || applyBusy.value
  return {
    disabled: disabled || loading.value,
    class: { 'loading-grace': !unavailable && (loadingGrace.value || applyGrace.value) },
  }
}

// --- the edit verb bar's contract: the page's query locks merge into
//     the gates; apply keeps the bulk-scale confirm ---
const contract: EditSessionContract = {
  pending: computed(() => edit.pending.value.rows),
  applying: applyPaint,
  canApply: computed(() => !loading.value && !applyPaint.value && edit.pending.value.rows > 0),
  canDiscard: computed(() => !loading.value && !applyPaint.value && edit.pending.value.rows > 0),
  apply: onApply,
  discard: onDiscard,
  stop: () => {
    void edit.cancelApply()
  },
}

function applyLocalPatch(
  applied: ApplyResult,
  updatedRows: number[],
  deletedRows: Set<number>,
  insertCount: number,
): boolean {
  const current = result.value
  if (!current) return false
  const colCount = current.columns.length
  const updatedData = applied.updated_data ?? []
  const insertedData = applied.inserted_data ?? []
  if (updatedRows.length > 0 && updatedData.length !== updatedRows.length) return false
  if (insertCount > 0 && insertedData.length !== insertCount) return false

  for (const row of updatedData) {
    if (row !== null && row.length !== colCount) return false
  }
  const freshInserts: unknown[][] = []
  for (const row of insertedData) {
    if (!row || row.length !== colCount) return false
    freshInserts.push(row)
  }

  const updatesByIndex = new Map<number, unknown[] | null>()
  for (let i = 0; i < updatedRows.length; i++) {
    updatesByIndex.set(updatedRows[i], updatedData[i] ?? null)
  }
  const removedAny = deletedRows.size > 0 || updatedData.some((row) => row === null)

  const next: unknown[][] = []
  for (let i = 0; i < current.rows.length; i++) {
    if (deletedRows.has(i)) continue
    if (updatesByIndex.has(i)) {
      const fresh = updatesByIndex.get(i)
      if (fresh !== null && fresh !== undefined) next.push(fresh)
    } else {
      next.push(current.rows[i])
    }
  }
  if (freshInserts.length > 0) next.push(...freshInserts)
  // Emptying a non-last page leaves stale has_more and skips shifted
  // rows on Next Page — fall back to a full page refresh to refill it.
  if (next.length === 0 && current.has_more) return false

  patchRows(() => next, removedAny)
  return true
}

async function doApply(): Promise<void> {
  // One batch, one transaction: updates, deletes, and insert rows
  // commit together. When the server returns fresh rows for updates
  // and inserts, patch the current page in place without reloading;
  // fall back to a page refresh only when an inserted row's key could
  // not be read back or the column layout changed.
  if (loading.value || applyBusy.value) return
  const updatedRows: number[] = []
  for (const [row, cells] of edit.buffer.value) {
    if (cells.size > 0 && !edit.deletedRows.value.has(row)) updatedRows.push(row)
  }
  const deletedRows = new Set(edit.deletedRows.value)
  const insertCount = edit.inserts.value.length

  const applied = await edit.apply()
  if (!applied) return
  applyingRefresh.value = true
  revealInserted(applied.inserted_keys)
  try {
    if (!applyLocalPatch(applied, updatedRows, deletedRows, insertCount)) {
      await refresh(true)
    }
  } finally {
    if (error.value || cancelled.value) revealArmed.value = null
    edit.reset()
    applyingRefresh.value = false
  }
  const affected = applied.inserted_rows + applied.updated_rows + applied.deleted_rows
  if (affected > 0) {
    showAppliedNotice(t('edit.appliedToast', { rows: affected }))
  }
}

// The toast announces an apply failure; the window footer keeps the
// durable readout after it fades.
const applyToast = ref(false)
watch(
  () => edit.applyError.value,
  (message) => {
    if (message) applyToast.value = true
  },
)

// Confirmation is shared by queries, pagination, quick sorts and relation jumps.
// Inserts have independent identities and survive a reload.
const reloadGuard = ref<{ action: () => void; warning: string } | null>(null)
const lostEdits = computed(() => edit.pending.value.rows - edit.pending.value.inserted)

function guardReload(action: () => void, warning = ''): void {
  if (loading.value || applyBusy.value || reloadGuard.value) return
  if (!lostEdits.value && !warning) action()
  else reloadGuard.value = { action, warning }
}

function proceedReload(): void {
  const job = reloadGuard.value
  reloadGuard.value = null
  if (!job || applyBusy.value) return
  if (lostEdits.value) droppedRows.value = edit.dropEdits()
  job.action()
}

function onFilterRun(quickOrder?: SortTerm[], warning = ''): void {
  if (applyBusy.value || !metadataReady.value) return
  const { scope, issue, accept } = filters.prepare(quickOrder)
  validation.value = issue ? t(issue.key, { position: issue.position }) : ''
  if (issue) return
  guardReload(() => void load(scope, accept), warning)
}

const filterBarEl = useTemplateRef('filterBarEl')


// Tab-strip mirror: this tab's busy/dirty status lives in the store so
// the strip can signal it while another tab is active.
useRiskGuard(
  props.tab.id,
  () => loading.value || applyBusy.value,
  () => edit.pending.value.rows,
)
// Closing the tab (after the discard confirm) kills its in-flight
// work: the load (and its COUNT sidecar) cancels, an applying
// transaction rolls back server-side.
onBeforeUnmount(() => {
  if (edit.applying.value) void edit.cancelApply()
  else if (loading.value) void cancelLoad()
})

// A replacing load invalidates the focused-cell mirror in the bottom
// dock — the projected cell belongs to a result set about to disappear.
let preview: PreviewCell | null = null
watch(loading, (busy) => {
  if (busy && workspace.activeTabId === props.tab.id) workspace.previewCell = null
})

// The outgoing grid may still emit a blur while both tabs change state.
onActivated(async () => {
  await nextTick()
  if (workspace.activeTabId !== props.tab.id || loading.value) return
  workspace.previewCell = preview
  // The tab activates on pointerdown, before the browser focuses its button.
  requestAnimationFrame(() => {
    if (workspace.activeTabId !== props.tab.id || loading.value) return
    if (document.activeElement?.closest('[data-tab-id]')?.getAttribute('data-tab-id') !== props.tab.id) return
    const grid = dataTableEl.value
    const cell = grid?.focusedCell
    if (cell) grid.focusEditInput(cell.row, cell.column)
  })
})

// Preview-panel wiring: the grid's current projection reaches the dock
// tagged with this tab; a focused insert-row cell carries the insert
// origin (the value is the staged projection, dock-side edits route
// back into the insert channel); edits made in the dock come back
// through the store channel and stage into the same buffer as grid
// edits (spec: both ends write one buffer, committing on blur).
function onCellFocus(
  cell: { row: number; column: string; type: string; value: unknown; editable?: boolean } | null,
): void {
  preview = cell
    ? {
        ...cell,
        tabId: props.tab.id,
        ...(resolveDisplayRow(cell.row)?.kind === 'identity' ? { origin: 'insert' as const } : {}),
      }
    : null
  if (workspace.activeTabId === props.tab.id && !loading.value) workspace.previewCell = preview
}

watch(
  () => workspace.previewEdit,
  (request) => {
    if (!request || request.tabId !== props.tab.id) return
    workspace.previewEdit = null
    if (loading.value || applyBusy.value) return
    if (request.origin === 'insert') {
      const id = edit.inserts.value[request.row - pageRowCount.value]?.id
      if (id) stageInsertText(edit, result.value?.columns ?? [], id, request.column, request.text)
      return
    }
    edit.stageCell(request.row, request.column, emptyValue(request.text, request.column))
  },
)

function consumeJump(): boolean {
  const text = workspace.tabFilters[props.tab.id]
  if (!text || !metadataReady.value || loading.value || applyBusy.value || reloadGuard.value) return false
  workspace.clearTabFilter(props.tab.id)
  const previous = filters.summary(filters.sql.value)
  // Reject an invalid jump before asking to discard edits or replace the SQL draft.
  if (previous || lostEdits.value) {
    const { error } = parseTableSql(text, columnsMeta.value)
    if (error) {
      validation.value = t(error.key, { position: error.position }) + ' · ' + text
      return true
    }
  }
  const warning = previous
    ? [heading.value, t('filter.replaceSql'), previous, '→ ' + text].join('\n')
    : ''
  guardReload(() => {
    filters.inject(text)
    onFilterRun()
  }, warning)
  return true
}

watch([() => workspace.tabFilters[props.tab.id], loading, applyBusy, reloadGuard], () => {
  if (metadataReady.value) consumeJump()
})

const sortTerms = computed(() => applied.value?.order ?? [])
const sort = computed(() => sortTerms.value[0] ?? null)

function quickSort(next: SortTerm[], replace = false): void {
  if (!applied.value || !successful.value || loading.value) return
  const crossMode = applied.value.mode !== filters.mode.value
  const warning = replace || crossMode
    ? [replace ? t('filter.replaceSort') : t('filter.runSort'), resultSummary.value,
        '→ ' + (next.map(term => term.column + ' ' + term.dir.toUpperCase()).join(', ') || t('headerMenu.sortNone'))].join('\n')
    : ''
  onFilterRun(next, warning)
}

function onSortToggle(column: string, dir: 'asc' | 'desc'): void {
  quickSort([{ column, dir }], sortTerms.value.length > 1)
}

function clearSort(column: string): void {
  if (sortDirOf(column)) quickSort(sortTerms.value.filter(term => term.column !== column))
}


/** The column panel's sort cycle — the header's three states in one
 *  click: none → asc → desc → none. */
function onPanelSort(column: string): void {
  const current = sortDirOf(column)
  if (current === null) onSortToggle(column, 'asc')
  else if (current === 'asc') onSortToggle(column, 'desc')
  else clearSort(column)
}

/** A panel-row click jumps to the column; a hidden one reappears on
 *  the way (un-hiding has no edit guard — only hiding discards). */
function onPanelLocate(name: string): void {
  if (hiddenColumns.value.has(name)) {
    const next = new Set(hiddenColumns.value)
    next.delete(name)
    hiddenColumns.value = next
  }
  void nextTick(() => dataTableEl.value?.revealColumn(name))
}

// --- the locate strip: find a value in the loaded rows (Ctrl+F while
// the grid area holds the keyboard) — a jump, not a filter. Every row
// stays; a match scrolls into view and highlights. ---
const findOpen = ref(false)
const findQuery = ref('')
const findIndex = ref(0)

/** The columns in the order the eye sees them (the pinned pane
 *  leading), hidden columns appended in table order — their matches
 *  jump and unhide on the way. */
const findColumnOrder = computed(() => {
  const columns = result.value?.columns ?? []
  const visible = pinnedFirst(
    applyOrder(columns, columnOrder.value),
    hiddenColumns.value,
    pinnedColumns.value,
  )
  const visibleNames = new Set(visible.map((column) => column.name))
  const indexByName = new Map(columns.map((column, index) => [column.name, index]))
  return [...visible, ...columns.filter((column) => !visibleNames.has(column.name))]
    .map((column) => indexByName.get(column.name) ?? 0)
})

const findMatches = computed(() =>
  findGridMatches(displayRows.value, findColumnOrder.value, findQuery.value, settings.nullStyle),
)

// Typing jumps to the first match immediately (the browser-find behavior);
// every keystroke restarts the walk.
watch(findQuery, () => {
  findIndex.value = 0
  if (findMatches.value.length > 0) jumpToFind(0)
})

// A replacing load invalidates the matches — the readout must not
// point past the new result set.
watch(pageEpoch, () => {
  findIndex.value = 0
})

function jumpToFind(index: number): void {
  const match = findMatches.value[index]
  const name = match ? result.value?.columns[match.column]?.name : undefined
  if (!match || !name) return
  if (hiddenColumns.value.has(name)) {
    const next = new Set(hiddenColumns.value)
    next.delete(name)
    hiddenColumns.value = next
  }
  dataTableEl.value?.revealColumn(name)
  dataTableEl.value?.revealRow(match.row)
}

function stepFind(delta: 1 | -1): void {
  const total = findMatches.value.length
  if (total === 0) return
  findIndex.value = (findIndex.value + delta + total) % total
  jumpToFind(findIndex.value)
}

function closeFind(): void {
  findOpen.value = false
  dataTableEl.value?.viewport?.focus() // the keyboard goes back to the grid
}

/** Ctrl+F arms the strip while any child of the grid area holds the
 *  keyboard; F3 steps while it is open (the strip's own input handles
 *  Enter and Escape). */
function onGridAreaKeydown(event: KeyboardEvent): void {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    findOpen.value = true
    return
  }
  if (findOpen.value && event.key === 'F3') {
    event.preventDefault()
    stepFind(event.shiftKey ? -1 : 1)
  }
}

// The header's type and comment lines are grid-wide view preferences;
// their entry lives in the grid's corner menu.

// --- toolbar action group (placement grammar: panel-level actions
// live at the row's end — refresh, export, column visibility). ---
const hiddenColumns = ref<Set<string>>(new Set())

/** Pinned column names — a set, wherever the column sits in the table
 *  (a pin pulls its column to the pane, it never freezes a prefix).
 *  View state like the widths, owned here and handed to the grid. */
const pinnedColumns = ref<Set<string>>(new Set())
/** Prop-ready arrays — the computed identity changes only when the set
 *  changes; a template spread would hand children a fresh array per
 *  patch and invalidate their derivations on every parent render. */
const hiddenColumnsList = computed(() => [...hiddenColumns.value])

/** The data grid's machine instance. The props literal is built whole
 *  on every machine read and the machine reads at assembly (its watch
 *  sources evaluate immediately) — the block sits below every const
 *  the literal names. */
const dataGrid = useGridInstance({
  engine: () => dataTableEl.value,
  props: () => ({
    rows: displayRows.value,
    columns: result.value?.columns ?? [],
    editable: editable.value,
    primaryKeys: primaryKeys.value,
    fkColumns: fkColumns.value,
    deletedRows: edit.deletedRows.value,
    hiddenColumns: hiddenColumnsList.value,
    dataEpoch: pageEpoch.value + insertEpoch.value,
  }),
  busy: () => loading.value || applyBusy.value,
  events: {
    cellEdit: onCellEdit,
    cellFocus: onCellFocus,
    cellMenu: (payload) => onDataMenu(payload),
    rowDelete: onRowDelete,
    selectionFill: onSelectionFill,
    selectionClear: onSelectionClear,
    // The data grid hosts no checkbox columns today.
    cellActivate: () => {},
  },
})
const pinnedColumnsList = computed(() => [...pinnedColumns.value])

/** The user's arranged column order (names), null for the table's
 *  own — dragged in the column panel. View state like the pins:
 *  owned here, applied as a display permutation on the grid. */
const columnOrder = ref<string[] | null>(null)

// A metadata turn (refresh, schema change) reconciles the stored
// order: dropped names leave, new columns join in table order.
watch(columnsMeta, (columns) => {
  columnOrder.value = reconcileOrder(columnOrder.value, columns)
})

/** A dragged panel row was dropped: splice into a fresh array — the
 *  replace must change the reference, or downstream watchers (the
 *  grid's move animation) see the same value and stay quiet. */
function onPanelReorder(name: string, before: string | null): void {
  const base = [...(columnOrder.value ?? columnsMeta.value.map((column) => column.name))]
  const from = base.indexOf(name)
  if (from < 0) return
  base.splice(from, 1)
  const to = before != null ? base.indexOf(before) : base.length
  if (to < 0) base.push(name)
  else base.splice(to, 0, name)
  columnOrder.value = base
}

// Wide-table work loses the primary key first: every table starts with
// its PK pinned, position irrelevant (pinning extracts the column).
// One explicit choice per tab wins for its lifetime over this default.
let pinChosen = false
watch(
  () => result.value?.columns,
  (columns) => {
    if (pinChosen || !columns?.length || primaryKeys.value.length === 0) return
    const members = primaryKeys.value.filter((name) =>
      columns.some((column) => column.name === name),
    )
    if (members.length > 0) pinnedColumns.value = new Set(members)
  },
)

/** Pin one column in or out — the one verb behind every entry point
 *  (menu item, panel button). */
function togglePin(name: string): void {
  pinChosen = true
  const next = new Set(pinnedColumns.value)
  if (next.has(name)) next.delete(name)
  else next.add(name)
  pinnedColumns.value = next
}

// --- header menu (the column panel's right-click reuses it): the
// sort-segment projection and the column verbs live in useHeaderMenu;
// the sort, pin, and hide verbs themselves stay above. ---
const {
  headerMenu,
  onHeaderMenu,
  onPanelMenu,
  hideColumn,
  copyColumnName,
  sortDirOf,
  sortOptions,
  pickSort,
  menuColumnPinned,
} = useHeaderMenu(() => ({
  sortTerms: sortTerms.value,
  pinnedColumns: pinnedColumns.value,
  setSort: onSortToggle,
  clearSort,
  requestHide,
  togglePin,
}))

// --- export: the window opens straight from the toolbar button; the
// filter/order snapshot is taken at open time — tab edits under an
// open window never drift into its run. ---
const exportWizard = ref(false)
const exportSnapshot = ref<Pick<QueryParams, 'where' | 'filter' | 'order'>>({})
function openExportWizard(): void {
  if (!successful.value || loading.value) return
  const { where, filter, order } = successful.value
  exportSnapshot.value = { where, filter, order }
  exportWizard.value = true
}

// Column visibility lives in a right-edge panel at the table's full
// height (ColumnPanel); changes are seen at once on the grid next to it.
const columnsPanel = ref(false)
const dataTableEl = useTemplateRef<InstanceType<typeof Grid>>('dataTableEl')
const cellPosition = computed(() => {
  const cell = dataTableEl.value?.focusedCell
  if (!cell || !displayRows.value[cell.row]) return null
  const name = result.value?.columns[cell.column]?.name
  if (!name || hiddenColumns.value.has(name)) return null
  return { name, row: cell.row + 1, inserted: cell.row >= pageRowCount.value }
})

function onColumnsClick(): void {
  columnsPanel.value = !columnsPanel.value
}

/** Eye toggle from the panel: showing is direct; hiding goes through
 *  the staged-edit guard (same path as the header menu's hide). */
function onPanelToggle(name: string): void {
  if (hiddenColumns.value.has(name)) {
    const next = new Set(hiddenColumns.value)
    next.delete(name)
    hiddenColumns.value = next
    return
  }
  requestHide(name)
}

/** Every column back — the reset the per-column eyes make frequent. */
function onPanelShowAll(): void {
  hiddenColumns.value = new Set()
}

/** Hide every column; ones carrying staged edits stay visible —
 *  hiding them would discard the edits invisibly. */
function onPanelHideAll(): void {
  const names = result.value?.columns.map((column) => column.name) ?? []
  const next = new Set<string>()
  for (const name of names) {
    if (edit.columnPending(name) === 0) next.add(name)
  }
  hiddenColumns.value = next
}

/** The panel's one set-level button, both directions. */
function onPanelToggleAll(): void {
  const anyVisible = (result.value?.columns ?? []).some(
    (column) => !hiddenColumns.value.has(column.name),
  )
  if (anyVisible) onPanelHideAll()
  else onPanelShowAll()
}

// --- hide guard: staged edits on a hidden column would apply
// invisibly — hide discards them, after a confirm. ---
const hideGuard = ref<string | null>(null)

function requestHide(name: string): void {
  if (edit.columnPending(name) > 0) {
    hideGuard.value = name
    return
  }
  doHideColumn(name)
}

function doHideColumn(name: string): void {
  hideGuard.value = null
  edit.unstageColumn(name)
  const next = new Set(hiddenColumns.value)
  next.add(name)
  hiddenColumns.value = next
}

// --- cell context menu: the factory owns the entries and their
// section order (dataCellMenu.ts); the page owns the seam — the verbs
// route by the row kind the snapshot addressed. Row identity is the
// display row's kind — current rows by page coordinate + the epoch it
// was captured under (a pick after a page swap is stale and voids
// itself), insert rows by id. ---
const dataStageGate = computed(() => dataGrid.view.editable)

/** The renderer's staleness test: a page swap between open and pick
 *  voids the snapshot (insert rows are id-addressed — no epoch to
 *  drift). */
const dataMenuStale = (scope: MenuScope<DataRowRef>): boolean =>
  loading.value || applyBusy.value ||
  (scope.rowId.kind === 'coordinate' && scope.rowId.pageEpoch !== pageEpoch.value)

/** The current coordinate of a ref — insert rows never carry one (the
 *  menu suppresses their revert targets). */
function currentIndexOf(ref: DataRowRef): number | null {
  return ref.kind === 'coordinate' ? ref.index : null
}

/** Set-NULL by cell: current rows stage through the page channel, insert
 *  cells through the insert channel — one gesture covers a mixed
 *  selection. */
function stageNullsByCell(cells: Array<{ row: number; column: string }>): void {
  edit.runGesture(() => {
    const live = cells.filter((cell) => resolveDisplayRow(cell.row)?.kind === 'coordinate')
    if (live.length > 0) edit.stageNulls(live)
    for (const cell of cells) {
      const ref = resolveDisplayRow(cell.row)
      if (ref?.kind === 'identity') edit.stageInsertCell(ref.rowId, cell.column, null)
    }
  })
}

/** The menu's paste walk at the anchor cell — the same seam routing
 *  the keyboard paste takes (an insert anchor grows the block, a
 *  current anchor clamps to the loaded page). */
function pasteMatrixAt(matrix: string[][], scope: MenuScope<DataRowRef>): void {
  const slot = displayColumns.value.findIndex((entry) => entry.column.name === scope.column)
  const anchor = { row: scope.rowIndex, slot: Math.max(0, slot) }
  if (resolveDisplayRow(scope.rowIndex)?.kind === 'identity') {
    edit.runGesture(() => insertActions.onPasteMatrix(matrix, anchor))
  } else {
    dataActions.onPasteMatrix(matrix, anchor)
  }
}

const { scope: dataMenuScope, open: onDataMenu, entries: dataMenuEntries } = dataCellMenu({
  t,
  stageable: () => dataStageGate.value,
  stale: dataMenuStale,
  rowAt: (rowIndex) => {
    const ref = resolveDisplayRow(rowIndex)
    if (!ref) return null
    return {
      id: ref,
      deleted: ref.kind === 'coordinate' && edit.deletedRows.value.has(ref.index),
      isNew: ref.kind === 'identity',
    }
  },
  revert: {
    fieldOf: (column) => column,
    stagedFieldsOf: (rowRef) =>
      rowRef.kind === 'identity'
        ? new Set(edit.inserts.value.find((row) => row.id === rowRef.rowId)?.values.keys() ?? [])
        : new Set(edit.buffer.value.get(rowRef.index)?.keys() ?? []),
  },
  primaryKeys: () => primaryKeys.value,
  stagedDeletedRows: () => edit.deletedRows.value,
  jumpTargets,
  openDialog,
  removeRows: removeRowsByRefs,
  unstageCellAt: (ref, field) => {
    const row = currentIndexOf(ref)
    if (row !== null) edit.unstageCell(row, field)
  },
  unstageCellsByTargets: (targets) => {
    // Current rows revert through the page channel, insert cells through
    // the insert channel — one gesture covers a mixed selection.
    edit.runGesture(() => {
      const live = targets
        .map((target) => ({ row: currentIndexOf(target.rowId), column: target.field }))
        .filter((target): target is { row: number; column: string } => target.row !== null)
      if (live.length > 0) edit.unstageCells(live)
      for (const target of targets) {
        if (target.rowId.kind === 'identity') edit.unstageInsertCell(target.rowId.rowId, target.field)
      }
    })
  },
  unstageDeletes: (indexes) => edit.unstageDeletes(indexes),
  unstageDeleteAt: (ref) => {
    const row = currentIndexOf(ref)
    if (row !== null) edit.unstageDelete(row)
  },
  stageNulls: stageNullsByCell,
  clipboardText: async () => {
    try {
      return await navigator.clipboard.readText()
    } catch {
      return '' // a refused clipboard read pastes nothing
    }
  },
  pasteMatrixAt,
  insertRow: onAddRow,
  showPlannedNotice,
})

/** Ctrl/Cmd+Delete shares the menu's staging primitives; the key is
 *  immediate — no snapshot, no staleness. Current rows keep the single-row
 *  toggle; a lone listed insert row removes itself (the listed row, not
 *  the focus row the single path would take). */
const runRowDelete = useDraftRowDelete<DataRowRef>(() => ({
  rowIdAt: (rowIndex) => resolveDisplayRow(rowIndex),
  deleteOne: (ref) => removeRowsByRefs([ref]),
  restoreOne: (ref) => {
    const row = currentIndexOf(ref)
    if (row !== null) edit.unstageDelete(row)
  },
  deletedOf: (ref) => {
    const row = currentIndexOf(ref)
    return row !== null && edit.deletedRows.value.has(row)
  },
  deleteMany: (refs) => removeRowsByRefs(refs),
}))

function onRowDelete(payload: RowDeletePayload): void {
  const listed = payload.selection?.rows ?? []
  if (listed.length === 1) {
    const ref = resolveDisplayRow(listed[0]!)
    if (ref?.kind === 'identity') {
      removeRowsByRefs([ref])
      return
    }
  }
  runRowDelete(payload)
}

// Rows dropped by a replacing load, for the footer notice; a fresh
// stage clears it (the watch below).
const droppedRows = ref(0)

// Column metadata failed at mount: no primary key, the grid is
// read-only — the footer keeps the reason visible.
const metadataReadonly = ref(false)
const metadataError = ref('')

const resultLabel = computed(() => t('filter.current') + ' · ' + resultSummary.value)
const filterStatus = computed(() => {
  if (validation.value) return validation.value
  if (result.value && (error.value || cancelled.value)) {
    return [error.value || t('workspace.cancelled'), resultLabel.value].join(' · ')
  }
  if (!pending.value) return ''
  const { issue, scope } = current.value
  const unfiltered = !issue && !scope.filter && !scope.where
  return [t('filter.pending'), unfiltered && t('filter.unfiltered'), resultLabel.value].filter(Boolean).join(' · ')
})
// Draft changes use the resident readout so editing never moves the grid.
const readoutEntries = computed<ReadoutEntry[]>(() => [
  { text: validation.value || (error.value && filterStatus.value), tone: 'error' },
  { text: edit.applyError.value ?? '', tone: 'error' },
  {
    text: droppedRows.value
      ? t('edit.droppedByReload', { rows: droppedRows.value.toLocaleString() })
      : '',
  },
  { text: edit.applyCancelled.value ? t('edit.applyCancelled') : '' },
  {
    text: metadataReadonly.value
      ? t('edit.metadataReadonly', { reason: metadataError.value })
      : '',
  },
  { text: filterStatus.value },
  { text: appliedNotice.value },
  { text: result.value?.sql ?? '' },
])

useTabReadout(props.tab.id, readoutEntries)

// Pending rows, not buffer size: a staged delete must also clear the
// dropped-rows notice.
watch(
  () => edit.pending.value.rows,
  (rows) => {
    if (rows > 0) droppedRows.value = 0
  },
)

// A replacing load swaps the row array under row-index-keyed edits:
// staged indices would merge onto (and apply against) the new rows,
// so the edits channel drops — with the notice above when something
// was lost. Insert rows are id-addressed and survive the swap (one
// channel's reload must not eat the other's staged work). An apply's
// own trailing refetch is exempt: its buffer is committed work the
// apply flow clears itself, not a loss to announce.
watch(pageEpoch, () => {
  if (applyingRefresh.value) return
  // The confirmed-reload path already dropped and counted; a second
  // drop finding nothing must not erase its notice.
  const dropped = edit.dropEdits()
  if (dropped > 0) droppedRows.value = dropped
})

// A page flip replaces the rows under the edits channel — the same
// confirm the reload path uses. The query hook knows nothing about
// the buffer.
function goPage(target: number): void {
  if (loading.value || !successful.value || target === page.value || target < 1 ||
    !Number.isSafeInteger((target - 1) * successful.value.page.limit)) return
  guardReload(() => gotoPage(target))
}

function goLastPage(): void {
  guardReload(() => void gotoLastPage())
}

// The page box's draft: synced from the loaded page, edited by the
// user, committed on Enter. A commit during a load reverts (the flip
// is refused there) — the box always reads the truth afterwards.
const pageInput = ref(String(page.value))
watch(page, (value) => {
  pageInput.value = String(value)
})

function commitPageJump(): void {
  const target = Number(pageInput.value.trim())
  pageInput.value = String(page.value)
  if (Number.isSafeInteger(target)) goPage(target)
}

// The value editor overlays the shell's lower edge; how much bottom
// strip it clears is derived per active tab in the store — for this
// page that strip is the verb bar alone (the run's result reads in
// the window footer), and the grid's own scrollbar rides the panel's
// top edge.

let disposed = false
onBeforeUnmount(() => { disposed = true })

onMounted(async () => {
  // A slow metadata request must never run the text typed while it was pending.
  const initial = filters.prepare()
  try {
    const columns = await fetchColumns(
      props.tab.connectionId,
      props.tab.schema,
      props.tab.table,
    )
    if (disposed) return
    columnsMeta.value = columns
  } catch (error) {
    if (disposed) return
    // No metadata means no primary key: the grid is read-only for this
    // tab's life (editable gates on primaryKey). The query result still
    // carries the authoritative column list; the footer names the loss.
    metadataReadonly.value = true
    metadataError.value =
      errorMessage(error)
  }
  metadataReady.value = true
  if (!consumeJump()) await load(initial.scope, initial.accept)
})
</script>

<template>
  <div class="@container relative flex min-h-0 min-w-0 flex-1 flex-col bg-card">
    <!-- Wrap the page actions together when the side panels leave little room. -->
    <div
      class="flex min-h-(--chrome-row) shrink-0 items-center gap-1.5 border-b border-border bg-(--head) px-2 @max-[28rem]:gap-1 @max-[28rem]:px-1 @max-[25rem]:flex-wrap @max-[25rem]:py-1"
    >
      <FilterBar
        ref="filterBarEl"
        class="@max-[25rem]:basis-full"
        :inert="loading || applyBusy || !metadataReady"
        :filters="filters"
        :columns="columnsMeta"
        :relation-columns="fkColumns"
        :metadata-error="metadataReady ? metadataError : undefined"
        :schema="tab.schema"
        :table="tab.table"
        :rows="result?.rows.length ?? 0"
        @run="onFilterRun()"
      />

      <!-- A second click before Stop appears must neither cancel nor restart the query. -->
      <UiButton
        variant="primary"
        size="sm"
        class="relative h-(--chrome-control)"
        :class="{ 'z-30': stopPaint, 'loading-grace': metadataReady && applyGrace }"
        :title="stopPaint ? t('workspace.stop') : filterStatus || resultLabel"
        :disabled="!metadataReady || applyBusy"
        :aria-busy="loading"
        :aria-disabled="loadingGrace || !metadataReady || applyBusy"
        @click="stopPaint ? cancelLoad() : !loading && filterBarEl?.run()"
      >
        <span v-if="pending && !stopPaint" class="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-warning ring-1 ring-card" />
        <component :is="stopPaint ? CircleStop : Play" class="size-3" />
        <span class="grid">
          <span class="col-start-1 row-start-1" :class="{ invisible: stopPaint }">{{ t('filter.run') }}</span>
          <span class="col-start-1 row-start-1" :class="{ invisible: !stopPaint }">{{ t('workspace.stop') }}</span>
        </span>
      </UiButton>

      <div class="h-4 w-px shrink-0 bg-border" />

      <!-- view and export actions: every button holds its size so nothing
           shifts on demand -->
      <div class="flex shrink-0 items-center gap-1">
        <!-- columns: always present, disabled without a result —
             appearing on demand would shift the row. Open state shows
             on the button -->
        <UiButton
          variant="ghost"
          size="sm"
          class="h-(--chrome-control)"
          :pressed="columnsPanel"
          :aria-pressed="columnsPanel"
          :title="t('toolbar.columns')"
          :aria-label="t('toolbar.columns')"
          v-bind="queryButton(!result)"
          @click="onColumnsClick"
        >
          <Columns3 class="size-3" />
          <span class="@max-[36rem]:hidden">{{ t('toolbar.columns') }}</span>
        </UiButton>

        <!-- export: data leaving the app, not a view toggle on the
             result set. The button opens the export window directly —
             format and options live in the window, not in a menu. -->
        <UiButton
          variant="ghost"
          size="sm"
          class="h-(--chrome-control)"
          v-bind="queryButton(!successful)"
          :title="t('export.menuTitle')"
          :aria-label="t('export.menuTitle')"
          @click="openExportWizard"
        >
          <FileOutput class="size-3" />
          <span class="@max-[36rem]:hidden">{{ t('export.menuTitle') }}</span>
        </UiButton>
      </div>
    </div>

    <span role="status" class="sr-only">{{ filterStatus }}</span>

    <div
      class="flex min-h-0 flex-1"
      :style="workspace.valueEditorOpen ? { marginBottom: workspace.valueEditorHeight + 'px' } : undefined"
    >
      <!-- column visibility panel: left edge, full table height —
           stays open while adjusting, never covers the grid -->
      <ColumnPanel
        v-if="columnsPanel && result"
        :inert="loading || applyBusy"
        :columns="columnsMeta"
        :hidden-columns="hiddenColumnsList"
        :pinned-columns="pinnedColumnsList"
        :column-order="columnOrder"
        :relation-columns="fkColumns"
        :sort="sort"
        :sort-terms="sortTerms"
        :filtered-columns="fieldNames"
        @filter="filterBarEl?.openField($event)"
        @locate="onPanelLocate"
        @sort="onPanelSort"
        @toggle="onPanelToggle"
        @toggle-all="onPanelToggleAll"
        @pin="togglePin"
        @reorder="onPanelReorder"
        @reset-order="columnOrder = null"
        @menu="onPanelMenu"
      />

      <div class="relative flex min-h-0 min-w-0 flex-1 flex-col" @keydown="onGridAreaKeydown">

        <!-- find-in-results bar: docks above the grid while open (the
             prototype findbar's form) — transient chrome that takes a
             chrome row; Esc hands the keyboard back to the grid -->
        <GridFindStrip
          :open="findOpen"
          :query="findQuery"
          :position="findIndex"
          :count="findMatches.length"
          @query="findQuery = $event"
          @step="stepFind"
          @close="closeFind"
        />
        <Grid
          v-if="result"
          ref="dataTableEl"
          :instance="dataGrid"
          header-type-icons
          preserve-position-on-deactivate
          :columns="result.columns"
          :rows="displayRows"
          :cell-editor="dateCellEditor"
          :sort="sort"
          :sort-terms="sortTerms"
          :filtered-columns="appliedFields"
          :hidden-columns="hiddenColumnsList"
          :pinned-columns="pinnedColumnsList"
          :column-order="columnOrder"
          :scroll-reset-epoch="scrollEpoch"
          :changed-cells="changedCells"
          :deleted-rows="edit.deletedRows.value"
          :new-row-count="edit.inserts.value.length"
          :find-query="findOpen ? findQuery : ''"
          :active-find-cell="findOpen ? (findMatches[findIndex] ?? null) : null"
          :column-comments="columnComments"
          :width-overrides="widthOverrides"
          @update-width-overrides="widthOverrides = $event"
          @header-menu="onHeaderMenu"
          @reorder="onPanelReorder"
          @paste="onGridPaste"
        />
        <!-- user aborted: quiet state, not the red error panel -->
        <UiStateBlock
          v-else-if="cancelled"
          :message="t('workspace.cancelled')"
          :action-label="t('workspace.retry')"
          @action="guardReload(retry)"
        />
        <!-- query failed: the grid's "why is there no content" state -->
        <UiStateBlock
          v-else-if="error"
          :icon="TriangleAlert"
          :message="error"
          tone="error"
          mono
          :action-label="t('workspace.retry')"
          @action="guardReload(retry)"
        />
      </div>
    </div>

    <!-- the data verb bar: every verb that acts on this table's data,
         one place, at the grid's foot — add and remove rows, commit
         the edits channel, drop everything staged. Shares the query
         strip's chrome rhythm and control height (grouping: row verbs |
         commit verbs); the staged counts sit beside their verbs, and the
         result's stats and pager sit at the right — a read-only table's
         bar carries the view line alone. -->
    <!-- the write verb bar: the row verbs and the commit group live
         on the shared bar (the structure tab's bar — one grammar); the
         counts' breakdown and the view line (stats, pager) are this
         page's slots -->
    <UiVerbBar
      v-if="result"
      :contract="editable ? contract : undefined"
      class="min-w-0 overflow-x-auto py-0.5"
      :class="stopPaint ? 'relative z-30' : ''"
    >
      <template v-if="editable" #row-verbs>
        <UiButton
          variant="ghost"
          size="sm"
          class="h-(--chrome-control)"
          v-bind="queryButton()"
          :title="t('edit.addRow')"
          :aria-label="t('edit.addRow')"
          @click="onAddRow"
        >
          <Plus class="size-3" />
          <span class="@max-[52rem]:hidden">{{ t('edit.addRow') }}</span>
        </UiButton>
        <UiButton
          variant="ghost"
          size="sm"
          class="h-(--chrome-control)"
          :title="t('edit.deleteSelected')"
          :aria-label="t('edit.deleteSelected')"
          v-bind="queryButton(!editable || !hasSelectedRows)"
          @click="onDeleteSelectedRows"
        >
          <Trash2 class="size-3" />
          <span class="@max-[52rem]:hidden">{{ t('cellMenu.deleteRow') }}</span>
        </UiButton>
      </template>

      <template #append>
        <!-- The value editor's persistent button: a surface verb on
             the read side — its own group past the commit verbs, never
             inside the row verbs. The button reads the panel's state
             (accent while open) and the press toggles it. -->
        <div v-if="editable" class="h-4 w-px shrink-0 bg-border" />
        <UiButton
          variant="ghost"
          size="sm"
          class="h-(--chrome-control)"
          :pressed="workspace.valueEditorOpen"
          :title="t('workspace.valueTab')"
          :aria-label="t('workspace.valueTab')"
          v-bind="queryButton()"
          @click="workspace.pressValueEditor()"
        >
          <SquarePen class="size-3" />
          <span class="@max-[52rem]:hidden">{{ t('workspace.valueTab') }}</span>
        </UiButton>
        <span
          v-if="cellPosition"
          class="flex min-w-0 items-center gap-1 overflow-hidden text-2xs text-muted-foreground"
          :title="`${cellPosition.name} · ${t('gridMenu.rowNumbers')} ${cellPosition.row}`"
        >
          <span class="shrink-0 tabular-nums">{{ cellPosition.inserted ? '*' : '#' }}{{ cellPosition.row }}</span>
          <span class="max-w-48 truncate">{{ cellPosition.name }}</span>
        </span>
        <span
          v-if="editable && contract.pending.value > 0"
          class="shrink-0 rounded bg-warning/10 px-1.5 py-0.5 text-2xs font-medium whitespace-nowrap text-warning-text tabular-nums"
        >
          {{ t('edit.pendingRows', contract.pending.value) }}
        </span>
      <!-- the result's view line: the stats and the pager sit to the
           verbs' right; the footer below keeps the pure readouts -->
      <div
        class="ml-auto flex shrink-0 items-center gap-3 font-mono text-2xs text-muted-foreground"
      >
        <div class="grid items-center justify-items-end">
          <span class="col-start-1 row-start-1" :class="{ invisible: error || cancelled }" :title="resultLabel">
            {{ t('workspace.loaded', { count: result.rows.length.toLocaleString() }) }}
            · {{ result.elapsed_ms }}ms
          </span>
          <button
            v-if="error || cancelled"
            type="button"
            class="col-start-1 row-start-1 inline-flex cursor-pointer items-center gap-1 rounded px-1 font-sans hover:bg-foreground/5"
            :class="error ? 'text-error-text' : 'text-foreground'"
            :title="filterStatus"
            :disabled="applyBusy"
            @click="guardReload(retry)"
          >
            <component :is="error ? TriangleAlert : RefreshCw" class="size-3" />
            {{ t('workspace.retry') }}
          </button>
        </div>
        <nav class="flex shrink-0 items-center gap-1">
          <UiIconButton
            :icon="RefreshCw"
            :title="t('workspace.refresh')"
            v-bind="queryButton()"
            @click="guardReload(() => refresh())"
          />
          <button
            type="button"
            class="rounded p-0.5 hover:bg-foreground/5 hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
            v-bind="queryButton(page <= 1)"
            :title="t('workspace.firstPage')"
            @click="goPage(1)"
          >
            <ChevronsLeft class="size-3" />
          </button>
          <button
            type="button"
            class="rounded p-0.5 hover:bg-foreground/5 hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
            v-bind="queryButton(page <= 1)"
            :title="t('workspace.prevPage')"
            @click="goPage(page - 1)"
          >
            <ChevronLeft class="size-3" />
          </button>
          <!-- the page box: type a number, Enter jumps; blur and
               Escape restore the current page. Fixed width — the
               pager's buttons never move for it -->
          <input
            v-model="pageInput"
            class="w-10 rounded border border-border/60 bg-transparent px-1 text-center text-foreground tabular-nums outline-none focus:border-foreground/40"
            inputmode="numeric"
            :title="t('workspace.pageSingle', { page })"
            @keydown.enter="commitPageJump"
            @keydown.escape="pageInput = String(page)"
            @blur="pageInput = String(page)"
          >
          <button
            type="button"
            class="rounded p-0.5 hover:bg-foreground/5 hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
            v-bind="queryButton(!hasNext)"
            :title="t('workspace.nextPage')"
            @click="goPage(page + 1)"
          >
            <ChevronRight class="size-3" />
          </button>
          <button
            type="button"
            class="rounded p-0.5 hover:bg-foreground/5 hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
            v-bind="queryButton()"
            :title="t('workspace.lastPage')"
            @click="goLastPage"
          >
            <ChevronsRight class="size-3" />
          </button>
        </nav>
      </div>
      </template>
    </UiVerbBar>

    <!-- busy overlay: covers the whole tab (filter bar included — no
         re-running mid-query), not just the grid — any long task in
         this tab can raise it. Only the Run/Stop button in the query
         strip lifts above it (z-30); every other query verb stays behind
         the overlay while loading. The apply overlay below covers the
         strip too — a transaction owns the tab exclusively -->
    <UiOverlay v-if="stopPaint">
      <Loader2 class="size-4 animate-spin text-muted-foreground" />
      <span class="ml-2 text-xs text-muted-foreground">
        {{ t('workspace.loading') }} · {{ (elapsedMs / 1000).toFixed(1) }}s
      </span>
    </UiOverlay>

    <!-- apply overlay: the transaction owns the tab exclusively — no
         edits mid-commit; Stop rolls the transaction back, the buffer
         survives. Never coexists with the loading overlay: onApply
         awaits the apply before reloading -->
    <UiOverlay v-if="applyPaint">
      <Loader2 class="size-4 animate-spin text-muted-foreground" />
      <span class="ml-2 text-xs text-muted-foreground">{{ t('edit.applying') }}</span>
      <button
        class="ml-3 flex h-6 cursor-pointer items-center gap-1 rounded border border-border px-2 text-xs text-muted-foreground hover:border-error/50 hover:bg-error/10 hover:text-error-text"
        @click="edit.cancelApply"
      >
        <CircleStop class="size-3" />
        <span>{{ t('workspace.stop') }}</span>
      </button>
    </UiOverlay>

    <!-- cell context menu: the factory's entries in the grammar's
         section order; the filter group sits in a submenu. A pick
         after a page swap voids itself — the renderer's epoch test,
         and the paste re-tests across its clipboard read. -->
    <DraftCellMenu
      :entries="dataMenuEntries"
      :scope="dataMenuScope"
      :stale="dataMenuStale"
      @close="dataMenuScope = null"
    />

    <!-- header menu (right-clicked column): the sort segment first —
         one row, three states, the active one highlighted -->
    <UiPopoverMenu
      :open="!!headerMenu"
      :x="headerMenu?.x ?? 0"
      :y="headerMenu?.y ?? 0"
      @close="headerMenu = null"
    >
      <div class="mb-1 grid grid-cols-3 gap-0.5">
        <button
          v-for="option in sortOptions"
          :key="option.label"
          :title="option.label"
          :aria-pressed="sortDirOf(headerMenu?.column) === option.dir"
          class="flex h-6 cursor-pointer items-center justify-center gap-1 rounded px-1 text-muted-foreground hover:bg-foreground/5"
          :class="sortDirOf(headerMenu?.column) === option.dir ? 'bg-primary/10 text-primary' : ''"
          @click="pickSort(option.dir)"
        >
          <component :is="option.icon" class="size-3" />
          <span>{{ option.short }}</span>
        </button>
      </div>
      <div class="mx-1.5 my-0.5 border-t border-border" />
      <DropdownMenuItem as-child @select="copyColumnName(headerMenu?.column ?? '')">
        <UiPopoverItem>
          <Copy class="size-2.5 shrink-0" />
          {{ t('headerMenu.copyName') }}
        </UiPopoverItem>
      </DropdownMenuItem>
      <DropdownMenuItem as-child @select="hideColumn(headerMenu?.column ?? '')">
        <UiPopoverItem>
          <EyeOff class="size-2.5 shrink-0" />
          {{ t('headerMenu.hide') }}
        </UiPopoverItem>
      </DropdownMenuItem>
      <DropdownMenuItem as-child @select="togglePin(headerMenu?.column ?? '')">
        <UiPopoverItem>
          <component :is="menuColumnPinned ? PinOff : Pin" class="size-2.5 shrink-0" />
          {{ menuColumnPinned ? t('headerMenu.unfreeze') : t('headerMenu.freeze') }}
        </UiPopoverItem>
      </DropdownMenuItem>
      <div class="mx-1.5 my-0.5 border-t border-border" />
      <DropdownMenuItem v-if="!headerMenu?.fromPanel" as-child @select="showPlannedNotice()">
        <UiPopoverItem muted>
          <Filter class="size-2.5 shrink-0" />
          {{ t('headerMenu.filter') }}
          <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">
            {{ t('editorMenu.planned') }}
          </span>
        </UiPopoverItem>
      </DropdownMenuItem>
    </UiPopoverMenu>

    <!-- relation cell preview: target table filtered to the cell value -->
    <ForeignKeyRowsWindow
      v-if="dialogTarget"
      :connection-id="dialogTarget.connectionId"
      :schema="dialogTarget.schema"
      :table="dialogTarget.table"
      :column="dialogTarget.column"
      :value="dialogTarget.value"
      :open-in-tab="dialogOpenInTab"
      @close="closeDialog"
    />

    <!-- reload guard: the pending reload waits for the discard answer -->
    <UiDialog
      v-if="reloadGuard"
      :title="t('edit.reloadConfirmTitle')"
      :dismissable="false"
      @close="reloadGuard = null"
    >
      <div class="max-h-72 max-w-96 space-y-3 overflow-auto text-xs">
        <p v-if="reloadGuard.warning" class="whitespace-pre-wrap wrap-anywhere">{{ reloadGuard.warning }}</p>
        <p v-if="lostEdits">{{ t('edit.reloadConfirmBody', { rows: lostEdits }) }}</p>
      </div>
      <template #footer>
        <UiButton variant="default" @click="reloadGuard = null">
          {{ t('edit.cancel') }}
        </UiButton>
        <UiButton :variant="lostEdits ? 'danger' : 'primary'" @click="proceedReload">
          {{ lostEdits ? t('edit.reloadConfirmDiscard') : t('filter.run') }}
        </UiButton>
      </template>
    </UiDialog>

    <!-- apply guard: a bulk commit restates its scale once — the only
         irreversible step. The confirm keeps the apply verb's own
         color: red is the discard family, and the guard warns through
         its copy, not by painting the goal. -->
    <UiDialog
      v-if="applyGuard"
      :title="t('edit.applyConfirmTitle')"
      :dismissable="false"
      @close="applyGuard = false"
    >
      <div class="space-y-3">
        <p class="text-xs">
          {{ t('edit.applyConfirmBody', { count: edit.bulkScale.value.toLocaleString() }) }}
        </p>
      </div>
      <template #footer>
        <UiButton variant="default" @click="applyGuard = false">
          {{ t('edit.cancel') }}
        </UiButton>
        <UiButton variant="primary" @click="confirmApply">
          {{ t('edit.applyConfirmGo') }}
        </UiButton>
      </template>
    </UiDialog>

    <!-- hide guard: edits on a hidden column would apply invisibly -->
    <UiDialog
      v-if="hideGuard"
      :title="t('edit.hideConfirmTitle')"
      :dismissable="false"
      @close="hideGuard = null"
    >
      <div class="space-y-3">
        <p class="text-xs">
          {{ t('edit.hideConfirmBody', { column: hideGuard, n: edit.columnPending(hideGuard) }) }}
        </p>
      </div>
      <template #footer>
        <UiButton variant="default" @click="hideGuard = null">
          {{ t('edit.cancel') }}
        </UiButton>
        <UiButton variant="danger" @click="doHideColumn(hideGuard)">
          {{ t('edit.hideConfirmDiscard') }}
        </UiButton>
      </template>
    </UiDialog>

    <!-- apply failure: transient announcement (footer keeps the record) -->
    <UiToast v-if="applyToast" :message="edit.applyError.value" @close="applyToast = false" />

    <!-- export: format, encoding options, and the destination over a
         fixed footer stage -->
    <ExportWindow
      v-if="exportWizard"
      :connection-id="tab.connectionId"
      :schema="tab.schema"
      :table="tab.table"
      :where="exportSnapshot.where"
      :filter="exportSnapshot.filter"
      :order="exportSnapshot.order"
      :tab-id="tab.id"
      @close="exportWizard = false"
    />
  </div>
</template>

<style scoped>
/* Keep the native lock without dimming buttons that were available before the request. */
.loading-grace:disabled {
  opacity: 1;
}
</style>
