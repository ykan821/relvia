<script setup lang="ts">
/**
 * A table's structure tab: the column-level structure editor's host.
 * The fields tab is the working grid (the draft staged from the current
 * columns — edits go into the buffer, the changed cells carry the
 * unsaved mark), the right panel stages the selected row's rare
 * attributes (same buffer), and the preview bar renders the server's
 * plan for the draft. Commit applies the reviewed statements; while it
 * runs the apply verb holds its loading state beside the stop verb — a
 * stop leaves what executed in effect.
 *
 * The three tabs' grids assemble through useStructureGrid (one call
 * per tab over the edit session's ledger instances) and their cell
 * menus through structureCellMenu; the tabs keep their own
 * projections and hooks (the fields tab's type compose and key marks,
 * the overlays' opening).
 */
import { computed, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import type { Component, ComputedRef, Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowDown,
  ArrowUp,
  CircleOff,
  Fingerprint,
  Key,
  Layers,
  ListTree,
  Plus,
  Quote,
  SquarePen,
  Trash2,
  TriangleAlert,
  Undo2,
} from 'lucide-vue-next'
import Grid from '@/components/grid/Grid.vue'
import DraftCellMenu from '@/components/grid/draft/DraftCellMenu.vue'
import type { MenuItem, MenuScope } from '@/components/grid/draft/menu'
import type { CellEditorFn } from '@/components/grid/interaction/cellEditor'
import type { GridColumn } from '@/components/grid/contract'
import { cellSet, cellSetAdd, type CellSet } from '@/components/grid/cellSelection'
import { slotMoves, targetSlotAt } from '@/components/grid/rowMotion'
import UiStateBlock from '@/components/ui/UiStateBlock.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiOverlay from '@/components/ui/UiOverlay.vue'
import { TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import StructurePlanPanel from './StructurePlanPanel.vue'
import UiToast from '@/components/ui/UiToast.vue'
import UiVerbBar from '@/components/ui/UiVerbBar.vue'
import type { ReadoutEntry } from '@/lib/readout'
import type { EditSessionContract } from '@/components/ui/verbBar'
import { errorMessage, structurePlanErrorMessage, structurePlanErrorTab } from '@/lib/errors'
import { useRiskGuard } from '@/lib/riskGuard'
import { delayedTrue } from '@/lib/delayedTrue'
import IndexPartsOverlay from './IndexPartsOverlay.vue'
import ForeignKeyPartsOverlay from './ForeignKeyPartsOverlay.vue'
import StructureAttributeForm from './StructureAttributeForm.vue'
import StructureOptionsForm, { type TableOptionStageField } from './StructureOptionsForm.vue'
import { densityRowHeight } from '@/lib/appearance'
import {
  INDEX_COLUMN_SPEC,
  INDEX_FIELD_COLUMNS,
  INDEX_SELECTION_CLEAR_TEXT,
  INDEX_TEXT_COLUMNS,
  indexRowValues,
} from '@/lib/indexGridColumns'
import {
  FOREIGN_KEY_COLUMN_SPEC,
  FOREIGN_KEY_FIELD_COLUMNS,
  FOREIGN_KEY_SELECTION_CLEAR_TEXT,
  FOREIGN_KEY_TEXT_COLUMNS,
  foreignKeyRowValues,
} from '@/lib/foreignKeyGridColumns'
import {
  CHECK_COLUMN_SPEC,
  CHECK_FIELD_COLUMNS,
  CHECK_SELECTION_CLEAR_TEXT,
  CHECK_TEXT_COLUMNS,
  checkRowValues,
} from '@/lib/checkGridColumns'
import {
  TRIGGER_COLUMN_SPEC,
  TRIGGER_FIELD_COLUMNS,
  TRIGGER_SELECTION_CLEAR_TEXT,
  TRIGGER_TEXT_COLUMNS,
  triggerRowValues,
} from '@/lib/triggerGridColumns'
import { FK_ACTION_DDL_WORDS } from '@/lib/foreignKeyActions'
import { formatColumnType, MYSQL_TYPE_OPTIONS, joinTypeText, splitTypeText, typeValueText } from '@/lib/mysqlTypes'
import { defaultCellText, defaultFromCellText } from '@/lib/mysqlDefaults'
import { unsignedInHead, withUnsignedInHead } from '@/lib/mysqlTypes'
import type { ForeignKeyMeta } from '@/api/metadata'
import type { StructureApplyResult } from '@/api/structure'
import { RpcError } from '@/api/rpc'
import type { StructureField } from '@/lib/structureDiff'
import type { StructureTab } from '@/stores/workspace'
import { useWorkspaceStore } from '@/stores/workspace'
import { useStructureEdit } from './useStructureEdit'
import { useTabReadout } from './useTabReadout'
import { useStructureGrid, usePartsOpen } from './useStructureGrid'
import { structureCellMenu } from './structureCellMenu'

const props = defineProps<{ tab: StructureTab }>()

const { t } = useI18n()

const edit = useStructureEdit(props.tab)
const workspace = useWorkspaceStore()

/** A reload keeps the grid mounted over its stale draft; the busy
 *  layer paints only when the load outlives the grace window — a
 *  fast reload swaps data with no loading flash at all. */
const loadingPaint = delayedTrue(edit.loading, 250)

onMounted(() => {
  void edit.load()
})

// Tab-strip mirror: the staged count feeds the close confirm, the
// apply flag is carried on the busy marker — the data tab's contract.
useRiskGuard(
  props.tab.id,
  () => edit.applying.value,
  () => edit.dirtyCount.value,
)
// Closing the tab stops its in-flight apply query; statements already
// executed stay executed (DDL commits implicitly). A drag cannot
// survive a KeepAlive switch either (the hidden strip measures zero).
onBeforeUnmount(() => {
  clearMirror()
  if (edit.applying.value) void edit.cancelApply()
  endGripDrag?.()
})
onDeactivated(() => endGripDrag?.())

// --- tabs: the editor's sub-tab strip -----------

const tabs = ['fields', 'indexes', 'foreignKeys', 'checks', 'triggers', 'options'] as const
type TabKey = (typeof tabs)[number]

const activeTab = ref<TabKey>('fields')

// --- the locks: loading and error hold the editing verbs (after a
// failed load the draft is empty, and an add staged against it would
// plan dropping every current column); a running apply gates the rest --

/** Loading and error states hold the editing verbs. */
const surfaceLocked = computed(() => edit.loading.value || edit.error.value !== '')

/** Every staging verb's gate: a locked surface or a running apply —
 *  edits staged during either are silently discarded by the trailing
 *  reload/rebuild. The grids' own stageGate projections combine the
 *  same two locks (editable minus busy), so the menus and the verbs
 *  share this one gate. */
const editLocked = computed(() => surfaceLocked.value || edit.applying.value)

// --- the loop grids' shared derivations -------------------------------
// The four loop grids (indexes / foreign keys / checks / triggers)
// keep their own words and special cells; the marks and the staging
// below read their diff and their spec tables — written once here.

/** The cell menu's row snapshot: the draft row at the grid index,
 *  one shape over the five drafts. */
function menuRowAt<R extends { id: number; deleted?: boolean; origin: string | null }>(
  draft: Ref<R[]>,
): (rowIndex: number) => { id: number; deleted: boolean; isNew: boolean } | null {
  return (rowIndex) => {
    const row = draft.value[rowIndex]
    return row ? { id: row.id, deleted: row.deleted === true, isNew: row.origin === null } : null
  }
}

/** The cell menu's batch revert: the cells restage as one gesture. */
function menuUnstageCells(
  log: Parameters<typeof edit.runGesture>[0],
  unstageField: (rowId: number, field: string) => void,
): (cells: Array<{ rowId: number; field: string }>) => void {
  return (cells) => {
    edit.runGesture(log, () => {
      for (const cell of cells) unstageField(cell.rowId, cell.field)
    })
  }
}

/** The row's staged-away fields from the section's diff — a rename
 *  stages the name cell alone, a redefine its changed fields. */
function stagedFieldsFrom<C extends { kind: string }>(
  changes: ComputedRef<C[]>,
  rowIdOf: (change: C) => number | undefined,
  fieldsOf: (change: C) => readonly string[] | null,
): (rowId: number) => Set<string> {
  return (rowId) => {
    for (const change of changes.value) {
      if (rowIdOf(change) !== rowId) continue
      const fields = fieldsOf(change)
      if (fields !== null) return new Set(fields)
    }
    return new Set()
  }
}

/** The changed slots from the section's diff: a brand-new row marks
 *  everything, a rename its own cell, a redefine its changed fields'
 *  columns. */
function changedSlotsFrom<C extends { kind: string }>(
  changes: ComputedRef<C[]>,
  rowIdOf: (change: C) => number | undefined,
  fieldsOf: (change: C) => readonly string[] | null,
  fieldColumns: Record<string, number | undefined>,
  renameColumn?: number,
): (row: { id: number }) => number[] | 'all' {
  return (row) => {
    const change = changes.value.find((candidate) => rowIdOf(candidate) === row.id)
    if (!change) return []
    if (change.kind === 'add') return 'all'
    if (change.kind === 'rename') {
      const column = renameColumn ?? fieldColumns.name
      return column === undefined ? [] : [column]
    }
    if (change.kind === 'redefine') {
      return (fieldsOf(change) ?? [])
        .map((field) => fieldColumns[field])
        .filter((column): column is number => column !== undefined)
    }
    return []
  }
}

/** The spanning-selection's text verb for one grid: the column's
 *  field word stages by row id — a paste that grew the draft stages
 *  the row it grew, not the walked index. The value type follows the
 *  tab's own staging verb (the fk's columns list stages an array). */
function textCellStager<R extends { id: number; deleted?: boolean }, V>(
  draft: Ref<R[]>,
  textColumns: Partial<Record<string, string>>,
  stageField: (rowId: number, field: string, value: V) => void,
  valueOf: (field: string, text: string) => V = (_field, text) => text as V,
) {
  return (rowId: number, column: string, text: string): void => {
    const field = textColumns[column]
    const row = draft.value.find((candidate) => candidate.id === rowId)
    if (!field || !row || row.deleted) return
    stageField(rowId, field, valueOf(field, text))
  }
}

// --- the fields tab: the draft as an editable grid ------------------

/** Attributes keeping the server's own words (the structure domain's
 * terms, not translated — same convention as the inspector's raw
 * values). Type reads as two columns — the family and its parameters
 * (Value); the unsigned modifier lives in the right panel's form.
 * Key sits after Default, Indexes after Key — the key toggle and the
 * index marks are different concepts and keep different columns. */
const structureColumns: GridColumn[] = [
  { name: 'Field', type: 'text' },
  { name: 'Type', type: 'text' },
  { name: 'Value', type: 'text' },
  { name: 'Null', type: 'text' },
  { name: 'Default', type: 'text' },
  { name: 'Key', type: 'text' },
  { name: 'Indexes', type: 'text' },
  { name: 'Comment', type: 'text' },
]

/** The columns each editable field paints — the type field owns two
 *  (the Key column paints the primary field's toggle; the Indexes
 *  column paints the UNI/MUL marks read-only). Position has no cell —
 *  its moved mark lives on the drag handle, the verb's own home. */
const fieldColumns: Partial<Record<StructureField, readonly number[]>> = {
  name: [0],
  type: [1, 2],
  nullable: [3],
  default: [4],
  primary: [5],
  comment: [7],
}
const columnToField: Record<string, StructureField> = {
  Field: 'name',
  Type: 'type',
  Value: 'type',
  Null: 'nullable',
  Default: 'default',
  Comment: 'comment',
}

/** Header labels by column name — the same keys the strip's form
 *  labels use, so the two places read as one set of terms. */
const structureHeaderLabels = computed<Record<string, string>>(() => ({
  Field: t('structure.fields.name'),
  Type: t('structure.fields.type'),
  Value: t('structure.fields.value'),
  Null: t('structure.fields.notNull'),
  Default: t('structure.fields.default'),
  Key: t('structure.fields.key'),
  Indexes: t('structure.fields.indexes'),
  Comment: t('structure.fields.comment'),
}))

/** The per-cell in-cell editors (both grids share one mapping):
 *  the Type column suggests the dialect's families, the Default
 *  column its state words and the row's type family's common
 *  defaults — free text stays; the Null column toggles directly on
 *  its always-on checkbox. */
const structureCellEditor: CellEditorFn = (column, row) => {
  if (column.name === 'Type') return { kind: 'combobox', options: MYSQL_TYPE_OPTIONS }
  if (column.name === 'Null') {
    // A primary member's Null cell paints the derived state (NOT
    // NULL whatever the draft flag says) — a display, not a verb; the
    // Key cell's value carries the membership boolean.
    return { kind: 'checkbox', disabled: row?.[5] === true }
  }
  // The Key cell is the membership toggle on every row — the index
  // marks live in their own column now.
  if (column.name === 'Key') return { kind: 'checkbox' }
  // The Default cell edits as plain text: a typed text is the literal,
  // an empty commit clears the default, the null and empty-string
  // states stage from the cell menu.
  return null
}

/** The key marks' icons: the Key column's toggle paint (checked/ghost)
 *  and the Indexes column's current projections (UNI/MUL), one glyph
 *  each — primary in the PK warning color — the word under the title. */
const KEY_MARK_ICONS: Record<string, { icon: Component; class: string }> = {
  PRI: { icon: Key, class: 'text-warning-text' },
  UNI: { icon: Fingerprint, class: 'text-foreground' },
  MUL: { icon: Layers, class: 'text-muted-foreground' },
}

/** The primary toggle's unchecked paint: the cell reads empty. The
 *  entry stays (a null would fall back to a bare checkbox control);
 *  invisibility keeps the icon branch and its whole-cell click. */
const KEY_TOGGLE_OFF_ICON = { icon: Key, class: 'invisible' }

function structureCellIcon(column: GridColumn, value: unknown) {
  if (column.name === 'Key') {
    // The toggle's own paint: the key glyph checked, a ghost unchecked —
    // an empty cell would hide the affordance.
    return typeof value === 'boolean'
      ? value
        ? KEY_MARK_ICONS.PRI
        : KEY_TOGGLE_OFF_ICON
      : null
  }
  if (column.name === 'Indexes') return KEY_MARK_ICONS[String(value ?? '')] ?? null
  return null
}

function rowOf(row: typeof edit.draft.value[number]): unknown[] {
  const type = splitTypeText(row.type)
  // The Indexes column paints the current mark minus the PRI word (the
  // key column owns it) — a current-row projection, new rows read empty.
  const mark = row.origin ? (edit.keyMarkByRow.value.get(row.id) ?? '') : ''
  return [
    row.name,
    withUnsignedInHead(type.head, false),
    typeValueText(row.type),
    // The Null column paints the rendered nullability — checked = the
    // constraint on; a primary member renders NOT NULL whatever its
    // draft flag says (the primary-derived state).
    !(row.nullable && !row.primary),
    // The Default cell paints the state's SQL text: the NULL marker
    // for no default, the two-quote literal for the empty string,
    // anything else as itself — no state shares another's text.
    defaultCellText(row.default),
    row.primary,
    mark === 'PRI' ? '' : mark,
    row.comment,
  ]
}

/** The type field's marks go on the cells that actually changed
 *  display: the family word (Type), the parameters (Value) — the
 *  unsigned modifier has no cell of its own (the right panel's
 *  checkbox), so it marks the family word. */
function addTypeMarks(changed: CellSet, row: number, row2: typeof edit.draft.value[number]): void {
  const live = edit.original.value.find((column) => column.name === row2.origin)
  if (!live) return
  const currentParts = splitTypeText(live.type)
  const rowParts = splitTypeText(row2.type)
  if (withUnsignedInHead(rowParts.head, false) !== withUnsignedInHead(currentParts.head, false)) {
    cellSetAdd(changed, row, 1)
  }
  if (typeValueText(row2.type) !== typeValueText(live.type)) {
    cellSetAdd(changed, row, 2)
  }
  if (unsignedInHead(rowParts.head) !== unsignedInHead(currentParts.head)) {
    cellSetAdd(changed, row, 1)
  }
}

/** The fields grid's unsaved mark (the type marks included); a new
 *  row marks all five fields. Mid-drag the set is empty: the active
 *  reordering's intermediate states are not intent, marks appear
 *  where the row settles. */
function fieldsChangedCellsOf(): CellSet {
  if (dragRowId.value !== null) return cellSet()
  const changed = cellSet()
  edit.draft.value.forEach((row, rowIndex) => {
    const fields = row.origin === null
      ? ['name', 'type', 'nullable', 'default', 'comment'] as StructureField[]
      : [...(edit.changedFieldsByRow.value.get(row.id) ?? [])]
    for (const field of fields) {
      if (field === 'type' && row.origin !== null) {
        addTypeMarks(changed, rowIndex, row)
        continue
      }
      for (const column of fieldColumns[field] ?? []) cellSetAdd(changed, rowIndex, column)
    }
  })
  return changed
}

// --- the fields grid's staging: two grids, one buffer ------------------

/** The Type and Value columns edit the one type field — a Type-cell
 *  text goes through the stash compose (families swap, parameters
 *  park and restore), a Value-cell text applies to the current head. */
function stageFieldCell(rowId: number, column: string, text: string): void {
  const row = edit.draft.value.find((candidate) => candidate.id === rowId)
  if (!row) return
  if (column === 'Type') {
    edit.stageField(row.id, 'type', text)
  } else if (column === 'Value') {
    edit.stageTypeParams(row.id, text)
  } else if (column === 'Default') {
    // The cell's reserved words map to their states; literals pass.
    edit.stageField(row.id, 'default', defaultFromCellText(text))
  } else {
    const field = columnToField[column]
    if (field) edit.stageField(row.id, field, text) // Key: read-only or checkbox
  }
}

/** A direct toggle from a checkbox column — Null flips the
 *  constraint (the only column that emits this; the editor mapping
 *  says so). */
function onGridToggle(payload: { row: number; column: string }): void {
  if (editLocked.value) return
  const row = edit.draft.value[payload.row]
  if (!row) return
  edit.selectedRowId.value = row.id
  if (payload.column === 'Null') {
    // A primary member's Null cell is the disabled display (the plan
    // derives NOT NULL from membership); the activation still arrives
    // here, so the verb filters it the way the Key column's
    // read-only marks do.
    if (!row.primary) edit.stageField(row.id, 'nullable', !row.nullable)
  } else if (payload.column === 'Key') {
    edit.stageField(row.id, 'primary', !row.primary)
  }
}

// --- the bottom-dock mirror: the text-semantic cells project into
// the preview panel (the data tab's contract); the Type column
// mirrors read-only (its combobox and the stash compose have no
// dock-side spelling), Null and Key carry no text. ---

const DOCK_MIRROR_COLUMNS = new Set(['Field', 'Type', 'Value', 'Default', 'Comment'])

/** The draft row the dock mirror points at — the strip's row 0 maps
 * to the selection's row, so dock-side edits need the draft index,
 * not the grid-local one. */
const mirrorDraftRow = ref<number | null>(null)

function mirrorCell(
  rowIndex: number,
  column: string,
  editable: boolean,
  value: unknown,
): void {
  const row = edit.draft.value[rowIndex]
  if (!row) return
  edit.selectedRowId.value = row.id
  mirrorDraftRow.value = rowIndex
  workspace.previewCell = DOCK_MIRROR_COLUMNS.has(column)
    ? {
        row: rowIndex,
        column,
        type: 'text',
        value: column === 'Type' && typeof value === 'string' ? formatColumnType(value) : value,
        tabId: props.tab.id,
        editable: editable && column !== 'Type' && !editLocked.value,
      }
    : null
}

function clearMirror(): void {
  mirrorDraftRow.value = null
  if (workspace.previewCell?.tabId === props.tab.id) workspace.previewCell = null
}

/** The grid's focus — the mirror's row is the addressed draft row. */
function onGridFocus(
  cell: { row: number; column: string; editable?: boolean; value?: unknown } | null,
): void {
  if (cell === null) {
    clearMirror()
    return
  }
  mirrorCell(cell.row, cell.column, cell.editable === true, cell.value ?? null)
}

// A replacing load invalidates the focused-cell mirror — the
// projected cell belongs to a draft about to disappear.
watch(edit.loading, (busy) => {
  if (busy) clearMirror()
})

// Dock-side edits route back through the store channel into the same
// staging every grid edit takes (the Default mapping included); the
// mirror's draft row, not the payload's grid row, addresses it.
watch(
  () => workspace.previewEdit,
  (request) => {
    if (!request || request.tabId !== props.tab.id) return
    workspace.previewEdit = null
    const rowIndex = mirrorDraftRow.value
    if (request.column === 'Type' || rowIndex === null || editLocked.value) return // the read-only mirror
    const row = edit.draft.value[rowIndex]
    if (row) stageFieldCell(row.id, request.column, request.text)
  },
)

// --- the fields grid's row drag: the grid's trailing handle column
// reports the press; the draft is the running preview — the grid reflows
// on every move, so the row itself is the drag ghost. A press without
// travel only selects the row. ---

const dragRowId = ref<number | null>(null)
let endGripDrag: (() => void) | null = null

// --- the row-verbs strip: a narrow column floating over the grid's
// left edge (the insert editor's convention — the eye goes there),
// following the grid's vertical scroll. ---

/** Run one order-changing verb with the settle slide: the pre-move ids
 *  are captured, the verb mutates, and the grid slides the displaced
 *  rows' gutter buttons — and the open editor — from the position each
 *  just left (rowMotion.slotMoves handed to the grid in the same tick
 *  as the mutation — that tick is where a still-running animation's
 *  transform is sampled). */
function withSlotSlide(verb: () => void): void {
  const before = edit.draft.value.map((row) => row.id)
  verb()
  fieldsGridEl.value?.slideRows(slotMoves(before, edit.draft.value.map((row) => row.id)))
}

/** Rows whose position moved from the server's ordinal, by grid
 *  index — the handle verb's standing mark on the row tint. */
const movedRows = computed(() => {
  const moved = new Set<number>()
  edit.draft.value.forEach((row, index) => {
    if (edit.changedFieldsByRow.value.get(row.id)?.has('position')) moved.add(index)
  })
  return moved
})

function onGripPointerDown(event: PointerEvent, rowId: number): void {
  if (event.button !== 0) return
  // A reload swaps the draft and its row ids mid-gesture; an in-flight
  // apply replays the same hazard through its trailing reload.
  if (edit.loading.value || edit.applying.value) return
  const row = edit.draft.value.find((candidate) => candidate.id === rowId)
  if (!row || row.deleted) return
  edit.selectedRowId.value = rowId
  dragRowId.value = rowId
  edit.holdPlan() // the SQL regenerates once on release, not per swap
  edit.beginGesture('draft') // the whole drag is recorded as one action
  const startY = event.clientY
  let travelled = false
  const move = (e: PointerEvent): void => {
    if (!travelled && Math.abs(e.clientY - startY) < 3) return
    travelled = true
    const viewport = fieldsGridEl.value?.viewport
    if (!viewport) return
    // the viewport's top is row zero's unscrolled top; the scroll
    // offset carries the slot math back onto the content
    const target = targetSlotAt(
      e.clientY,
      viewport.getBoundingClientRect().top,
      viewport.scrollTop,
      edit.draft.value.length,
      densityRowHeight.value,
    )
    withSlotSlide(() => edit.moveRowTo(rowId, target))
  }
  const up = (): void => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
    dragRowId.value = null
    endGripDrag = null
    edit.endGesture('draft') // the drag's one action is committed here
    edit.releasePlan() // the gesture's one replan
  }
  endGripDrag = up
  window.addEventListener('pointermove', move)
  // pointercancel (the OS/browser revoking the pointer stream) carries
  // no pointerup after it — without this arm, a cancelled drag would
  // leave the plan hold stuck for the tab's lifetime.
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
}

/** The trailing handle column's press, grid-row addressed → draft row. */
function onHandlePress(row: number, event: PointerEvent): void {
  const rowId = edit.draft.value[row]?.id
  if (rowId !== undefined) onGripPointerDown(event, rowId)
}

// --- the cell menu verbs the fields tab owns: the default states and
// the move verbs go through the shared factory's prepend/append
// slots ----

/** A null default needs a column the plan renders nullable — a
 *  primary member renders NOT NULL whatever its flag says. */
function defaultCellWritable(scope: MenuScope): boolean {
  const row = edit.draft.value[scope.rowIndex]
  return !!row && row.nullable && !row.primary
}

/** Stage a default state from the cell menu — null and the empty
 *  string are the two states plain text cannot spell. */
function menuStageDefault(rowIndex: number, value: string | null): void {
  const row = edit.draft.value[rowIndex]
  if (row) edit.stageField(row.id, 'default', value)
}

const fieldsMenuPrepend: MenuItem[] = [
  {
    verb: 'structure.menu.setDefaultNull',
    icon: CircleOff,
    visible: (scope) =>
      !editLocked.value && scope.column === 'Default' && defaultCellWritable(scope) && !scope.rowDeleted,
    label: () => t('cellMenu.setNull'),
    run: (scope) => menuStageDefault(scope.rowIndex, null),
  },
  {
    verb: 'structure.menu.setDefaultEmpty',
    icon: Quote,
    visible: (scope) => !editLocked.value && scope.column === 'Default' && !scope.rowDeleted,
    label: () => t('cellMenu.setEmptyString'),
    run: (scope) => menuStageDefault(scope.rowIndex, ''),
  },
]

let lastOrderRestore: { action: object; rowId: number; from: number } | null = null

function revertFieldOrder(rowId: number): void {
  const rows = edit.draft.value
  const from = rows.findIndex((row) => row.id === rowId)
  if (editLocked.value || !movedRows.value.has(from)) return
  const order = new Map(edit.original.value.map((column, index) => [column.name, index]))
  const origin = rows[from].origin
  if (origin === null) return
  const rank = order.get(origin)
  if (rank === undefined) return

  // Restore relative to the unchanged columns used by the plan. Other
  // pending moves, additions and deletions must keep their mutual order.
  let target = from
  rows.forEach((row, index) => {
    if (row.deleted || row.origin === null || movedRows.value.has(index)) return
    const other = order.get(row.origin)
    if (other === undefined) return
    if (other < rank && index > from) target = index
    if (other > rank && index < from) target = Math.min(target, index)
  })
  if (target === from) return
  withSlotSlide(() => edit.moveRowTo(rowId, target))
  const action = edit.fieldsLedger.actions.value.at(-1)
  if (action) lastOrderRestore = { action, rowId, from }
  // The closing menu first returns focus to its trigger.
  requestAnimationFrame(() => fieldsGridEl.value?.focusViewport())
}

function undoOrderRestore(event: KeyboardEvent): void {
  const restore = lastOrderRestore
  if (!restore || editLocked.value || event.defaultPrevented || event.isComposing ||
    event.target !== fieldsGridEl.value?.viewport || edit.fieldsLedger.gesture.value ||
    edit.fieldsLedger.actions.value.at(-1) !== restore.action) return
  event.preventDefault()
  lastOrderRestore = null
  withSlotSlide(() => edit.moveRowTo(restore.rowId, restore.from))
}

const fieldsMenuAppend: MenuItem[] = [
  {
    verb: 'structure.menu.moveUp',
    icon: ArrowUp,
    visible: () => !editLocked.value,
    label: () => t('structure.menu.moveUp'),
    disabled: (scope) => !(scope.rowIndex > 0 && !scope.rowDeleted),
    run: (scope) => withSlotSlide(() => edit.moveRow(scope.rowId, -1)),
  },
  {
    verb: 'structure.menu.moveDown',
    icon: ArrowDown,
    visible: () => !editLocked.value,
    label: () => t('structure.menu.moveDown'),
    disabled: (scope) => !(scope.rowIndex < edit.draft.value.length - 1 && !scope.rowDeleted),
    run: (scope) => withSlotSlide(() => edit.moveRow(scope.rowId, 1)),
  },
  {
    verb: 'structure.menu.revertFieldOrder',
    icon: Undo2,
    visible: (scope) => !editLocked.value && movedRows.value.has(scope.rowIndex),
    label: () => t('structure.menu.revertFieldOrder'),
    run: (scope) => revertFieldOrder(scope.rowId),
  },
]

// --- the cell menus (one factory per tab) -----------------------------

const fieldsMenu = structureCellMenu({
  t,
  locked: () => surfaceLocked.value,
  stageable: () => !editLocked.value,
  stamp: () => edit.fieldsLedger.epoch.value,
  rowAt: menuRowAt(edit.draft),
  fieldOf: (column) => columnToField[column] ?? null,
  stagedFieldsOf: (rowId) => edit.changedFieldsByRow.value.get(rowId) ?? new Set(),
  add: () => {
    edit.addColumn()
  },
  insertBefore: (rowId) => edit.insertColumnBefore(rowId),
  removeOne: (rowId) => edit.stageDelete(rowId),
  removeMany: (ids) => edit.stageDeletes(ids),
  restoreOne: (rowId) => edit.unstageDelete(rowId),
  restoreMany: (ids) => edit.unstageDeletes(ids),
  unstageCell: (rowId, field) => edit.unstageField(rowId, field),
  unstageCells: menuUnstageCells('draft', edit.unstageField),
  pasteIntoCell: (scope) => fieldsPasteIntoCell(scope),
  words: {
    add: 'structure.menu.addField',
    insert: 'structure.menu.insertField',
    remove: 'structure.menu.removeField',
    removeMany: 'structure.menu.removeFields',
    restoreMany: 'structure.menu.restoreFields',
    undelete: 'structure.undeleteField',
  },
  prepend: fieldsMenuPrepend,
  append: fieldsMenuAppend,
})
const { open: openFieldsMenu } = fieldsMenu

// --- apply: the standing preview is the review; submit runs it -----

/** A data-loss plan holds the apply behind one confirm — the dialog
 *  stays up until answered (a stray backdrop press must not dismiss
 *  it). The confirm names the plan it answered: a draft that moved
 *  while the dialog stood (the dialog locks the pointer, not the
 *  keyboard) is a new plan, so the proceed verb checks the hash and
 *  refuses rather than running a plan the user never saw. */
const confirmLoss = ref(false)
/** The hash of the plan the dialog answered to. */
const confirmLossHash = ref('')

/** The last apply run's outcome — the window footer's standing line:
 *  a clean run reads the applied count, failure and stop read their
 *  own words; before the first run the line reads the not-yet word. */
const applyOutcome = ref<{ text: string; failed: boolean }>({ text: '', failed: false })
// The toast's own visibility: closing it hides the announcement, the
// footer line keeps the outcome until the next attempt replaces it.
const applyToast = ref(false)

// Readout: one standing line in the window footer, the last run's
// outcome — empty until the first run (the plan bar above reviews
// ahead, this line keeps the run's result).
const readoutEntries = computed<ReadoutEntry[]>(() => [
  {
    text: applyOutcome.value.text,
    tone: applyOutcome.value.failed ? 'error' : undefined,
  },
])

useTabReadout(props.tab.id, readoutEntries)

/** The inspector panels on this table are stale the moment a run
 *  changed anything — signal them alongside the editor's own refetch. */
function bumpApplied(): void {
  workspace.bumpStructureApplied({
    connectionId: props.tab.connectionId,
    schema: props.tab.schema,
    table: props.tab.table,
  })
}

/** Submit: apply the current plan (the server reconciles its hash). A
 *  data-loss plan stops here once behind the confirm dialog; the
 *  confirm re-enters as the run itself. A clean run reloads silently
 *  (the footer keeps the applied count); a failed or stopped one
 *  announces through the toast — the reload then shows what actually
 *  took effect. A refused submit (the draft moved after the plan) is
 *  not a failure: it replans and announces through a neutral toast. */
async function applyDraft(): Promise<void> {
  const plan = edit.plan.value
  if (!plan || edit.planning.value || edit.applying.value) return
  if (edit.planHasDrop.value && !confirmLoss.value) {
    confirmLossHash.value = plan.confirm_hash
    confirmLoss.value = true
    return
  }
  if (confirmLoss.value && plan.confirm_hash !== confirmLossHash.value) {
    // The draft moved while the dialog stood (the dialog locks the
    // pointer, not the keyboard — an undo shortcut still works), so
    // the plan under the confirm is a new one. The user's answer
    // names the old plan, so the run never happens; the draft's own
    // watch already replanned, the notice says the same as any
    // refused submit.
    confirmLoss.value = false
    applyOutcome.value = { text: t('structure.planStale'), failed: false }
    applyToast.value = true
    return
  }
  confirmLoss.value = false
  applyOutcome.value = { text: '', failed: false } // a stale outcome never outlives the retry
  applyToast.value = false
  let result: StructureApplyResult | null = null
  let reason = ''
  let cancelled = false
  try {
    result = await edit.applyPlan(plan)
  } catch (cause) {
    // Drift, cancellation, transport — the run never reported.
    cancelled = cause instanceof RpcError && cause.code === 'query.cancelled'
    reason = errorMessage(cause)
  }
  if (result === null && reason === '') {
    // The refusal replanned; the fresh plan answers for itself — no
    // error readout, only the notice.
    applyOutcome.value = { text: t('structure.planStale'), failed: false }
    applyToast.value = true
    return
  }
  // Reload only when the current shape moved: an applied step changed it,
  // and a stopped run's steps may have taken effect despite the kill.
  // A failed run with nothing applied left the table as it was — the
  // draft survives for the fix-and-retry.
  if (cancelled || (result !== null && result.applied > 0)) {
    bumpApplied()
    void edit.reload()
  }
  const failed = result?.statuses.find((status) => status.status !== 'applied')
  if (reason === '' && !failed) {
    applyOutcome.value = {
      text: t('structure.applied'),
      failed: false,
    }
    return
  }
  const detail = String(
    failed?.error?.params?.reason ?? failed?.error?.detail ?? failed?.error?.code ?? '',
  )
  applyOutcome.value = {
    text: cancelled
      ? t('structure.applyCancelled')
      : reason !== ''
        ? reason
        : detail,
    failed: !cancelled,
  }
  applyToast.value = true
}

// --- the edit verb bar's contract: one contract serves every tab;
//     the page's locks merge into the gates ---
const editContract: EditSessionContract = {
  pending: edit.dirtyCount,
  applying: edit.applying,
  canApply: computed(
    () =>
      !surfaceLocked.value &&
      edit.dirtyCount.value > 0 &&
      edit.plan.value !== null &&
      !edit.planning.value &&
      !edit.applying.value,
  ),
  canDiscard: computed(() => !surfaceLocked.value && edit.dirtyCount.value > 0),
  apply: applyDraft,
  discard: () => edit.resetAll(),
  stop: () => {
    void edit.cancelApply()
  },
}

const onGridTab = computed(
  () =>
    activeTab.value === 'fields' ||
    activeTab.value === 'indexes' ||
    activeTab.value === 'foreignKeys' ||
    activeTab.value === 'checks' ||
    activeTab.value === 'triggers',
)

/** The fields grid's assembly: the machine instance, the marks, the
 *  walks, and the row verbs over the fields ledger. */
const fieldsSession = useStructureGrid({
  ledger: edit.fieldsLedger,
  columns: structureColumns,
  rowsOf: rowOf,
  changedCells: fieldsChangedCellsOf,
  editor: structureCellEditor,
  cellIcon: structureCellIcon,
  headerLabels: structureHeaderLabels,
  widthOverrides: { Type: 140, Value: 80, Key: 60, Indexes: 96, Default: 150 },
  movedRows: () => movedRows.value,
  textColumns: columnToField,
  clearText: {
    Value: '',
    Default: '',
    Comment: '',
  },
  editable: () => !surfaceLocked.value,
  busy: () => edit.applying.value,
  editLocked: () => editLocked.value,
  events: {
    cellFocus: onGridFocus,
    cellActivate: ({ row, column }) => {
      const col = structureColumns[column]
      if (col) onGridToggle({ row, column: col.name })
    },
    cellMenu: (payload) => openFieldsMenu(payload),
  },
  stageCell: stageFieldCell,
})
const {
  gridEl: fieldsGridEl,
  grid: fieldsGrid,
  deletedRows: fieldsDeletedRows,
  changedCells: fieldsChangedCells,
  widthOverrides: fieldsWidthOverrides,
  pasteIntoCell: fieldsPasteIntoCell,
  onPaste: onFieldsGridPaste,
} = fieldsSession

// Measure independently of the virtualized header so zoom and locale changes
// also update the minimum while the column is off screen.
const notNullLabel = ref<HTMLElement | null>(null)
const notNullMinWidth = ref(104)
watch(notNullLabel, (label, _, onCleanup) => {
  if (!label) return
  const observer = new ResizeObserver(() => {
    const width = label.getBoundingClientRect().width
    if (width > 0) notNullMinWidth.value = Math.ceil(width)
  })
  observer.observe(label)
  onCleanup(() => observer.disconnect())
})
const fieldWidths = computed(() => ({
  ...fieldsWidthOverrides.value,
  Null: Math.max(notNullMinWidth.value, fieldsWidthOverrides.value.Null ?? 0),
}))

// Keep the controller's original values for editing and clipboard operations.
const fieldsRows = computed(() => fieldsSession.rows.value.map((row) => {
  const type = row[1]
  if (typeof type !== 'string') return row
  const label = formatColumnType(type)
  return label === type ? row : [row[0], label, ...row.slice(2)]
}))

/** The selected row's current column — the attribute form's untouched
 *  baseline (fallback values and staged marks read it). */
function currentColumnOf(row: { origin: string | null }): {
  type?: string
  charset?: string
  collation?: string
  extra?: string
} | null {
  if (row.origin === null) return null
  return edit.original.value.find((column) => column.name === row.origin) ?? null
}

/** The attribute form's stage: the same buffer every grid edit takes —
 *  the plan channel's watch picks it up with the rest. The unsigned
 *  flag is not a draft field of its own: it flips the type head's
 *  modifier (the head carries its parameters through, no mainstream
 *  refill). */
function onAttributeStage(
  field: 'auto_increment' | 'invisible' | 'on_update' | 'charset' | 'unsigned',
  value: string,
): void {
  if (editLocked.value) return
  const row = edit.selectedRow.value
  if (!row || row.deleted) return
  if (field === 'unsigned') {
    const parts = splitTypeText(row.type)
    const head = withUnsignedInHead(parts.head, value === 'on')
    edit.stageField(row.id, 'type', joinTypeText(head, parts.params))
    return
  }
  edit.stageField(row.id, field, value)
}

// --- the options form: table-level attributes through the same buffer
// the grids stage into (the comment's ledger path included) ---

const optionValues = computed(() => ({
  engine: edit.tableEngine.value,
  charset: edit.tableCharset.value,
  collation: edit.tableCollation.value,
  rowFormat: edit.tableRowFormat.value,
  autoIncrement: edit.tableAutoIncrement.value,
  comment: edit.tableComment.value,
}))
const optionOriginals = computed(() => ({
  ...edit.originalTableOptions.value,
  comment: edit.originalTableComment.value,
}))

function onOptionStage(field: TableOptionStageField, value: string): void {
  if (editLocked.value) return
  if (field === 'tableComment') {
    edit.tableComment.value = value
    return
  }
  edit.stageTableOption(field, value)
}

// --- the indexes tab: the secondary indexes as an editable grid -----
// The grid's columns, slot maps, and the text verbs' mappings derive
// from the spec in lib/indexGridColumns — one entry per column.

const indexColumns: GridColumn[] = INDEX_COLUMN_SPEC.map(
  ({ name }): GridColumn => ({ name, type: 'text' }),
)

const INDEX_KIND_OPTIONS: readonly string[] = ['BTREE', 'HASH', 'FULLTEXT', 'SPATIAL']

/** Header labels — the index grid's siblings of the structure.fields
 *  terms. */
const indexHeaderLabels = computed<Record<string, string>>(() => ({
  Name: t('structure.indexes.name'),
  Kind: t('structure.indexes.kind'),
  Unique: t('structure.indexes.unique'),
  Columns: t('structure.indexes.columns'),
  Comment: t('structure.fields.comment'),
}))

function indexRowOf(row: typeof edit.indexDraft.value[number]): unknown[] {
  const live = edit.originalIndexes.value.find((index) => index.name === row.origin)
  return indexRowValues(row, live)
}

const indexCellEditor: CellEditorFn = (column) => {
  if (column.name === 'Kind') return { kind: 'combobox', options: INDEX_KIND_OPTIONS }
  if (column.name === 'Unique') return { kind: 'checkbox' }
  // The parts cell: a plain text editor with the key-parts popover's
  // action entry (the calendar button's decoration pattern).
  if (column.name === 'Columns') {
    return { kind: 'text', action: { icon: ListTree, title: t('structure.indexes.editParts') } }
  }
  return null
}

function onIndexToggle(payload: { row: number; column: string }): void {
  if (editLocked.value) return
  const row = edit.indexDraft.value[payload.row]
  if (!row) return
  if (payload.column === 'Unique') {
    const live = edit.originalIndexes.value.find((index) => index.name === row.origin)
    const current = row.unique ?? live?.unique ?? false
    edit.stageIndexField(row.id, 'unique', !current)
  }
}

/** The spanning-selection's text verb — the generic stager over the
 *  index spec's text columns. */
const stageIndexCell = textCellStager(edit.indexDraft, INDEX_TEXT_COLUMNS, edit.stageIndexField)

/** The row's staged-away index fields, from the index diff (a rename
 *  stages the name cell alone). */
const stagedIndexFields = stagedFieldsFrom(
  edit.indexChanges,
  (change) => (change.kind === 'redefine' || change.kind === 'rename' ? change.index.id : undefined),
  (change) => (change.kind === 'rename' ? ['name'] : change.kind === 'redefine' ? change.fields : null),
)

const indexChangedSlots = changedSlotsFrom(
  edit.indexChanges,
  (change) =>
    change.kind === 'add' || change.kind === 'redefine' || change.kind === 'rename'
      ? change.index.id
      : undefined,
  (change) => (change.kind === 'redefine' ? change.fields : null),
  INDEX_FIELD_COLUMNS,
  INDEX_FIELD_COLUMNS.name,
)

const indexMenu = structureCellMenu({
  t,
  locked: () => surfaceLocked.value,
  stageable: () => !editLocked.value,
  stamp: () => edit.indexLedger.epoch.value,
  rowAt: menuRowAt(edit.indexDraft),
  fieldOf: (column) => INDEX_TEXT_COLUMNS[column] ?? null,
  stagedFieldsOf: stagedIndexFields,
  add: () => {
    edit.addIndex()
  },
  insertBefore: (rowId) => edit.insertIndexBefore(rowId),
  removeOne: (rowId) => edit.stageIndexDelete(rowId),
  removeMany: (ids) => edit.stageIndexDeletes(ids),
  restoreOne: (rowId) => edit.unstageIndexDelete(rowId),
  restoreMany: (ids) => edit.unstageIndexDeletes(ids),
  unstageCell: (rowId, field) => edit.unstageIndexField(rowId, field),
  unstageCells: menuUnstageCells('index', edit.unstageIndexField),
  pasteIntoCell: (scope) => indexSession.pasteIntoCell(scope),
  words: {
    add: 'structure.menu.addIndex',
    insert: 'structure.menu.insertIndex',
    remove: 'structure.menu.removeIndex',
    removeMany: 'structure.menu.removeIndexes',
    restoreMany: 'structure.menu.restoreIndexes',
    undelete: 'structure.undeleteIndex',
  },
})
const { open: openIndexMenu } = indexMenu

/** The key-parts popover's opening state machine (the columns cell's
 *  action entry); every compose stages into the draft. */
const partsOpen = usePartsOpen({
  column: 'Columns',
  rowAt: (rowIndex) => edit.indexDraft.value[rowIndex],
  textOf: (rowId) => edit.indexDraft.value.find((row) => row.id === rowId)?.partsText ?? '',
  compose: (rowId, text) => edit.stageIndexField(rowId, 'parts', text),
})
const {
  open: partsPopover,
  toggle: onIndexAction,
  compose: onPartsCompose,
  close: onPartsClose,
} = partsOpen

/** The indexes grid's assembly — the engine ref mounts through the
 *  section descriptor's :ref writer. */
const indexSession = useStructureGrid({
  ledger: edit.indexLedger,
  columns: indexColumns,
  rowsOf: indexRowOf,
  changedSlotsOf: indexChangedSlots,
  editor: indexCellEditor,
  headerLabels: indexHeaderLabels,
  widthOverrides: { Kind: 90, Unique: 70, Columns: 220 },
  pasteAdd: () => edit.addIndex(),
  textColumns: INDEX_TEXT_COLUMNS,
  clearText: INDEX_SELECTION_CLEAR_TEXT,
  editable: () => !surfaceLocked.value,
  busy: () => edit.applying.value,
  editLocked: () => editLocked.value,
  events: {
    cellActivate: ({ row, column }) => {
      const col = indexColumns[column]
      if (col) onIndexToggle({ row, column: col.name })
    },
    cellMenu: (payload) => openIndexMenu(payload),
  },
  stageCell: stageIndexCell,
})
const indexGrid = indexSession.grid

// --- the foreign keys tab: the constraint aggregates as an
// editable grid — the index grid's verbs with foreign key words ---
// The grid's columns and mappings derive from the spec in
// lib/foreignKeyGridColumns — one entry per column.

const fkColumns: GridColumn[] = FOREIGN_KEY_COLUMN_SPEC.map(
  ({ name }): GridColumn => ({ name, type: 'text' }),
)

const FK_ACTION_OPTIONS: readonly string[] = FK_ACTION_DDL_WORDS

/** Header labels — the foreign keys grid's own terms. */
const fkHeaderLabels = computed<Record<string, string>>(() => ({
  Name: t('structure.foreignKeys.name'),
  Columns: t('structure.foreignKeys.columns'),
  Reference: t('structure.foreignKeys.reference'),
  'On Update': t('structure.foreignKeys.onUpdate'),
  'On Delete': t('structure.foreignKeys.onDelete'),
}))

function foreignKeyLiveOf(row: { origin: string | null }): ForeignKeyMeta | undefined {
  if (row.origin === null) return undefined
  return edit.originalForeignKeys.value.find((constraint) => constraint.name === row.origin)
}

/** The draft row's cell values via the column spec's single
 *  projection — the staged actions render in their DDL spellings, the
 *  untouched ones carry the current values. */
function fkRowOf(row: typeof edit.fkDraft.value[number]): unknown[] {
  return foreignKeyRowValues(
    {
      name: row.name,
      columnsText: row.columns.join(', '),
      referenceText: row.referenceText,
      onUpdate: row.onUpdate,
      onDelete: row.onDelete,
    },
    foreignKeyLiveOf(row),
  )
}

const fkCellEditor: CellEditorFn = (column) => {
  if (column.name === 'On Update' || column.name === 'On Delete') {
    return { kind: 'combobox', options: FK_ACTION_OPTIONS }
  }
  // The columns cell: a combobox over this table's columns (a single
  // pick per edit — composite keys edit through repeat picks or the
  // paste path).
  if (column.name === 'Columns') {
    return { kind: 'combobox', options: fkColumnOptions.value }
  }
  // The reference cell: a plain text editor with the popover's action
  // entry (the parts cell's decoration pattern).
  if (column.name === 'Reference') {
    return { kind: 'text', action: { icon: ListTree, title: t('structure.foreignKeys.reference') } }
  }
  return null
}

/** The columns cell's word list: this table's own columns. */
const fkColumnOptions = computed(() => edit.original.value.map((column) => column.name))

/** The columns cell's text splits back into the draft's column list —
 *  top-level commas only; an unparsable token keeps its raw text (the
 *  plan judges). */
function splitColumnList(text: string): string[] {
  return text
    .split(',')
    .map((column) => column.trim())
    .filter((column) => column !== '')
}

/** The spanning-selection's text verb — the generic stager, the
 *  columns cell's text splitting into the list first. */
const stageFkCell = textCellStager(
  edit.fkDraft,
  FOREIGN_KEY_TEXT_COLUMNS,
  edit.stageForeignKeyField,
  (field, text) => (field === 'columns' ? splitColumnList(text) : text),
)

/** The staged-away fk fields, from the fk diff. */
const stagedFkFields = stagedFieldsFrom(
  edit.fkChanges,
  (change) => (change.kind === 'redefine' ? change.fk.id : undefined),
  (change) => (change.kind === 'redefine' ? change.fields : null),
)

const fkChangedSlots = changedSlotsFrom(
  edit.fkChanges,
  (change) => (change.kind === 'add' || change.kind === 'redefine' ? change.fk.id : undefined),
  (change) => (change.kind === 'redefine' ? change.fields : null),
  FOREIGN_KEY_FIELD_COLUMNS,
)

const fkMenu = structureCellMenu({
  t,
  locked: () => surfaceLocked.value,
  stageable: () => !editLocked.value,
  stamp: () => edit.fkLedger.epoch.value,
  rowAt: menuRowAt(edit.fkDraft),
  fieldOf: (column) => FOREIGN_KEY_TEXT_COLUMNS[column] ?? null,
  stagedFieldsOf: stagedFkFields,
  add: () => {
    edit.addForeignKey()
  },
  insertBefore: (rowId) => edit.insertForeignKeyBefore(rowId),
  removeOne: (rowId) => edit.stageForeignKeyDelete(rowId),
  removeMany: (ids) => edit.stageForeignKeyDeletes(ids),
  restoreOne: (rowId) => edit.unstageForeignKeyDelete(rowId),
  restoreMany: (ids) => edit.unstageForeignKeyDeletes(ids),
  unstageCell: (rowId, field) => edit.unstageForeignKeyField(rowId, field),
  unstageCells: menuUnstageCells('fk', edit.unstageForeignKeyField),
  pasteIntoCell: (scope) => fkSession.pasteIntoCell(scope),
  words: {
    add: 'structure.menu.addForeignKey',
    insert: 'structure.menu.insertForeignKey',
    remove: 'structure.menu.removeForeignKey',
    removeMany: 'structure.menu.removeForeignKeys',
    restoreMany: 'structure.menu.restoreForeignKeys',
    undelete: 'structure.undeleteForeignKey',
  },
})
const { open: openFkMenu } = fkMenu

/** The reference popover's opening state machine (the reference cell's
 *  action entry); every compose stages into the draft. */
const fkOpen = usePartsOpen({
  column: 'Reference',
  rowAt: (rowIndex) => edit.fkDraft.value[rowIndex],
  textOf: (rowId) => edit.fkDraft.value.find((row) => row.id === rowId)?.referenceText ?? '',
  compose: (rowId, text) => edit.stageForeignKeyField(rowId, 'reference', text),
})
const {
  open: fkPopover,
  toggle: onFkAction,
  compose: onFkCompose,
  close: onFkPopoverClose,
} = fkOpen

/** The foreign keys grid's assembly — the engine ref mounts through
 *  the section descriptor's :ref writer. */
const fkSession = useStructureGrid({
  ledger: edit.fkLedger,
  columns: fkColumns,
  rowsOf: fkRowOf,
  changedSlotsOf: fkChangedSlots,
  editor: fkCellEditor,
  headerLabels: fkHeaderLabels,
  pasteAdd: () => edit.addForeignKey(),
  textColumns: FOREIGN_KEY_TEXT_COLUMNS,
  clearText: FOREIGN_KEY_SELECTION_CLEAR_TEXT,
  editable: () => !surfaceLocked.value,
  busy: () => edit.applying.value,
  editLocked: () => editLocked.value,
  events: {
    cellMenu: (payload) => openFkMenu(payload),
  },
  stageCell: stageFkCell,
})
const fkGrid = fkSession.grid

// --- the checks tab: the check constraints as an editable grid -------
// The foreign keys grid's verbs with check words — MySQL renders any
// definition change as a drop+add pair (the narrow ALTER CHECK runs
// for the isolated enforcement flip, the plan bar's business). The
// grid's columns and mappings derive from the spec in
// lib/checkGridColumns — one entry per column.

const checkColumns: GridColumn[] = CHECK_COLUMN_SPEC.map(
  ({ name }): GridColumn => ({ name, type: 'text' }),
)

/** Header labels — the checks grid's own terms. */
const checkHeaderLabels = computed<Record<string, string>>(() => ({
  Name: t('structure.checks.name'),
  Expression: t('structure.checks.expression'),
  Enforced: t('structure.checks.enforced'),
}))

/** The draft row's cell values via the column spec's single
 *  projection — the untouched enforced carries the current flag, a
 *  brand-new row reads the server default (enforced). */
function checkRowOf(row: typeof edit.checkDraft.value[number]): unknown[] {
  const live = edit.originalChecks.value.find((check) => check.name === row.origin)
  return checkRowValues(row, live)
}

const checkCellEditor: CellEditorFn = (column) => {
  if (column.name === 'Enforced') return { kind: 'checkbox' }
  // Name and Expression edit as plain text — the condition is opaque,
  // no popover (the plan and the database judge it).
  return null
}

/** A direct toggle from the checkbox column — Enforced flips the
 *  flag (the only column that emits this; the editor mapping says
 *  so). The cell's value reads the draft's stage over the current value; a
 *  brand-new row reads the server default. */
function onCheckToggle(payload: { row: number; column: string }): void {
  if (editLocked.value) return
  const row = edit.checkDraft.value[payload.row]
  if (!row) return
  if (payload.column === 'Enforced') {
    const live = edit.originalChecks.value.find((check) => check.name === row.origin)
    const current = row.enforced ?? live?.enforced ?? true
    edit.stageCheckField(row.id, 'enforced', !current)
  }
}

/** The spanning-selection's text verb — the generic stager over the
 *  check spec's text columns. */
const stageCheckCell = textCellStager(edit.checkDraft, CHECK_TEXT_COLUMNS, edit.stageCheckField)

/** The staged-away check fields, from the check diff. */
const stagedCheckFields = stagedFieldsFrom(
  edit.checkChanges,
  (change) => (change.kind === 'redefine' ? change.check.id : undefined),
  (change) => (change.kind === 'redefine' ? change.fields : null),
)

const checkChangedSlots = changedSlotsFrom(
  edit.checkChanges,
  (change) => (change.kind === 'add' || change.kind === 'redefine' ? change.check.id : undefined),
  (change) => (change.kind === 'redefine' ? change.fields : null),
  CHECK_FIELD_COLUMNS,
)

const checkMenu = structureCellMenu({
  t,
  locked: () => surfaceLocked.value,
  stageable: () => !editLocked.value,
  stamp: () => edit.checksLedger.epoch.value,
  rowAt: menuRowAt(edit.checkDraft),
  fieldOf: (column) => CHECK_TEXT_COLUMNS[column] ?? null,
  stagedFieldsOf: stagedCheckFields,
  add: () => {
    edit.addCheck()
  },
  insertBefore: (rowId) => edit.insertCheckBefore(rowId),
  removeOne: (rowId) => edit.stageCheckDelete(rowId),
  removeMany: (ids) => edit.stageCheckDeletes(ids),
  restoreOne: (rowId) => edit.unstageCheckDelete(rowId),
  restoreMany: (ids) => edit.unstageCheckDeletes(ids),
  unstageCell: (rowId, field) => edit.unstageCheckField(rowId, field),
  unstageCells: menuUnstageCells('check', edit.unstageCheckField),
  pasteIntoCell: (scope) => checkSession.pasteIntoCell(scope),
  words: {
    add: 'structure.menu.addCheck',
    insert: 'structure.menu.insertCheck',
    remove: 'structure.menu.removeCheck',
    removeMany: 'structure.menu.removeChecks',
    restoreMany: 'structure.menu.restoreChecks',
    undelete: 'structure.undeleteCheck',
  },
})
const { open: openCheckMenu } = checkMenu

/** The checks grid's assembly — the engine ref mounts through the
 *  section descriptor's :ref writer. */
const checkSession = useStructureGrid({
  ledger: edit.checksLedger,
  columns: checkColumns,
  rowsOf: checkRowOf,
  changedSlotsOf: checkChangedSlots,
  editor: checkCellEditor,
  headerLabels: checkHeaderLabels,
  widthOverrides: { Expression: 320, Enforced: 80 },
  pasteAdd: () => edit.addCheck(),
  textColumns: CHECK_TEXT_COLUMNS,
  clearText: CHECK_SELECTION_CLEAR_TEXT,
  editable: () => !surfaceLocked.value,
  busy: () => edit.applying.value,
  editLocked: () => editLocked.value,
  events: {
    cellActivate: ({ row, column }) => {
      const col = checkColumns[column]
      if (col) onCheckToggle({ row, column: col.name })
    },
    cellMenu: (payload) => openCheckMenu(payload),
  },
  stageCell: stageCheckCell,
})
const checkGrid = checkSession.grid

// --- the triggers tab: the triggers as an editable grid ----------------
// The checks grid's verbs with trigger words — MySQL renders any
// change as a standalone DROP+CREATE pair of statements (the slot
// restore pins the recreated trigger's execution order, the plan
// bar's business). The grid's columns and mappings derive from the
// spec in lib/triggerGridColumns — one entry per column.

const triggerColumns: GridColumn[] = TRIGGER_COLUMN_SPEC.map(
  ({ name }): GridColumn => ({ name, type: 'text' }),
)

/** Header labels — the triggers grid's own terms. */
const triggerHeaderLabels = computed<Record<string, string>>(() => ({
  Name: t('structure.triggers.name'),
  Timing: t('structure.triggers.timing'),
  Event: t('structure.triggers.event'),
  Definition: t('structure.triggers.definition'),
}))

/** The draft row's cell values via the column spec's single
 *  projection — every field stages what it shows (no untouched
 *  stand-in, unlike the checks grid's enforced). */
function triggerRowOf(row: typeof edit.triggerDraft.value[number]): unknown[] {
  return triggerRowValues(row)
}

const triggerCellEditor: CellEditorFn = () => {
  // All four columns edit as plain text — the body is opaque, no
  // popover (the plan and the database judge it).
  return null
}

/** The spanning-selection's text verb — the generic stager over the
 *  trigger spec's text columns. */
const stageTriggerCell = textCellStager(edit.triggerDraft, TRIGGER_TEXT_COLUMNS, edit.stageTriggerField)

/** The staged-away trigger fields, from the trigger diff. */
const stagedTriggerFields = stagedFieldsFrom(
  edit.triggerChanges,
  (change) => (change.kind === 'redefine' ? change.trigger.id : undefined),
  (change) => (change.kind === 'redefine' ? change.fields : null),
)

const triggerChangedSlots = changedSlotsFrom(
  edit.triggerChanges,
  (change) => (change.kind === 'add' || change.kind === 'redefine' ? change.trigger.id : undefined),
  (change) => (change.kind === 'redefine' ? change.fields : null),
  TRIGGER_FIELD_COLUMNS,
)

const triggerMenu = structureCellMenu({
  t,
  locked: () => surfaceLocked.value,
  stageable: () => !editLocked.value,
  stamp: () => edit.triggersLedger.epoch.value,
  rowAt: menuRowAt(edit.triggerDraft),
  fieldOf: (column) => TRIGGER_TEXT_COLUMNS[column] ?? null,
  stagedFieldsOf: stagedTriggerFields,
  add: () => {
    edit.addTrigger()
  },
  insertBefore: (rowId) => edit.insertTriggerBefore(rowId),
  removeOne: (rowId) => edit.stageTriggerDelete(rowId),
  removeMany: (ids) => edit.stageTriggerDeletes(ids),
  restoreOne: (rowId) => edit.unstageTriggerDelete(rowId),
  restoreMany: (ids) => edit.unstageTriggerDeletes(ids),
  unstageCell: (rowId, field) => edit.unstageTriggerField(rowId, field),
  unstageCells: menuUnstageCells('trigger', edit.unstageTriggerField),
  pasteIntoCell: (scope) => triggerSession.pasteIntoCell(scope),
  words: {
    add: 'structure.menu.addTrigger',
    insert: 'structure.menu.insertTrigger',
    remove: 'structure.menu.removeTrigger',
    removeMany: 'structure.menu.removeTriggers',
    restoreMany: 'structure.menu.restoreTriggers',
    undelete: 'structure.undeleteTrigger',
  },
})
const { open: openTriggerMenu } = triggerMenu

/** The triggers grid's assembly — the engine ref mounts through the
 *  section descriptor's :ref writer. */
const triggerSession = useStructureGrid({
  ledger: edit.triggersLedger,
  columns: triggerColumns,
  rowsOf: triggerRowOf,
  changedSlotsOf: triggerChangedSlots,
  editor: triggerCellEditor,
  headerLabels: triggerHeaderLabels,
  widthOverrides: { Definition: 320 },
  pasteAdd: () => edit.addTrigger(),
  textColumns: TRIGGER_TEXT_COLUMNS,
  clearText: TRIGGER_SELECTION_CLEAR_TEXT,
  editable: () => !surfaceLocked.value,
  busy: () => edit.applying.value,
  editLocked: () => editLocked.value,
  events: {
    cellMenu: (payload) => openTriggerMenu(payload),
  },
  stageCell: stageTriggerCell,
})
const triggerGrid = triggerSession.grid

// --- the loop template's views: one descriptor per grid tab, three
// projections over it — the generic grid block, the verb bar's row
// verbs, and the cell menus. The fields grid keeps its dedicated
// block (its attribute panel and drag handle share nothing here);
// the projections hand the template plain values, so the menu
// entries and their icons stay plain objects. ---

type StructureAssembly = ReturnType<typeof useStructureGrid>

/** The session surface the loop views read — the five sessions'
 *  row types differ, the views read only the row-agnostic side. */
type SectionAssembly = Pick<
  StructureAssembly,
  | 'grid'
  | 'rows'
  | 'deletedRows'
  | 'changedCells'
  | 'widthOverrides'
  | 'hasSelectedRows'
  | 'deleteSelected'
  | 'onPaste'
  | 'gridEl'
>

/** One grid tab's assembled surface. */
interface GridSection {
  key: TabKey
  columns: GridColumn[]
  /** The grid instance (the machine the block binds). */
  instance: StructureAssembly['grid']
  /** The session the views read their marks and verbs from. */
  assembly: SectionAssembly
  editor: CellEditorFn
  headerLabels: ComputedRef<Record<string, string>>
  menu: ReturnType<typeof structureCellMenu>
  /** The verb bar's add button word. */
  addLabel: string
  /** The gated add — the new tail row reveals into view (the bar
   *  sits fixed, the row may sit outside the visible viewport). */
  addRow: () => void
  /** The verb bar's remove button word. */
  removeLabel: string
  /** The cell-action opener (the parts popovers); absent where no
   *  cell carries an action entry. */
  onCellAction?: (payload: {
    cell: { left: number; top: number; right: number; bottom: number }
    row: number
    column: string
  }) => void
  /** The template's :ref writer — the assembly's engine ref; the
   *  fields grid's block binds its ref by name instead. */
  mountGrid?: (el: unknown) => void
}

/** The loop grid's :ref writer over one assembly's engine ref. */
function gridElWriter(target: Ref<InstanceType<typeof Grid> | null>): (el: unknown) => void {
  return (el) => {
    target.value = (el as InstanceType<typeof Grid> | null) ?? null
  }
}

/** The grid tabs' descriptors, in the strip's order. */
const gridSections: GridSection[] = [
  {
    key: 'fields',
    columns: structureColumns,
    instance: fieldsGrid,
    assembly: fieldsSession,
    editor: structureCellEditor,
    headerLabels: structureHeaderLabels,
    menu: fieldsMenu,
    addLabel: 'structure.addColumn',
    addRow: () => fieldsSession.addWithReveal(() => edit.addColumn()),
    removeLabel: 'structure.menu.removeField',
  },
  {
    key: 'indexes',
    columns: indexColumns,
    instance: indexGrid,
    assembly: indexSession,
    editor: indexCellEditor,
    headerLabels: indexHeaderLabels,
    menu: indexMenu,
    addLabel: 'structure.addIndex',
    addRow: () => indexSession.addWithReveal(() => edit.addIndex()),
    removeLabel: 'structure.menu.removeIndex',
    onCellAction: onIndexAction,
    mountGrid: gridElWriter(indexSession.gridEl),
  },
  {
    key: 'foreignKeys',
    columns: fkColumns,
    instance: fkGrid,
    assembly: fkSession,
    editor: fkCellEditor,
    headerLabels: fkHeaderLabels,
    menu: fkMenu,
    addLabel: 'structure.addForeignKey',
    addRow: () => fkSession.addWithReveal(() => edit.addForeignKey()),
    removeLabel: 'structure.menu.removeForeignKey',
    onCellAction: onFkAction,
    mountGrid: gridElWriter(fkSession.gridEl),
  },
  {
    key: 'checks',
    columns: checkColumns,
    instance: checkGrid,
    assembly: checkSession,
    editor: checkCellEditor,
    headerLabels: checkHeaderLabels,
    menu: checkMenu,
    addLabel: 'structure.addCheck',
    addRow: () => checkSession.addWithReveal(() => edit.addCheck()),
    removeLabel: 'structure.menu.removeCheck',
    mountGrid: gridElWriter(checkSession.gridEl),
  },
  {
    key: 'triggers',
    columns: triggerColumns,
    instance: triggerGrid,
    assembly: triggerSession,
    editor: triggerCellEditor,
    headerLabels: triggerHeaderLabels,
    menu: triggerMenu,
    addLabel: 'structure.addTrigger',
    addRow: () => triggerSession.addWithReveal(() => edit.addTrigger()),
    removeLabel: 'structure.menu.removeTrigger',
    mountGrid: gridElWriter(triggerSession.gridEl),
  },
]

/** The active loop tab's generic grid block — plain values, no
 *  reactive proxy over the descriptors. */
const activeLoopGrid = computed(() => {
  if (activeTab.value === 'fields' || activeTab.value === 'options') return null
  const section = gridSections.find((candidate) => candidate.key === activeTab.value)
  if (!section) return null
  return {
    // The key remounts the Grid per tab: the component captures its
    // instance's machine once at setup, so a patched-over instance
    // would keep the first tab's machine captive.
    key: section.key,
    instance: section.instance,
    columns: section.columns,
    editor: section.editor,
    headerLabels: section.headerLabels.value,
    rows: section.assembly.rows.value,
    deletedRows: section.assembly.deletedRows.value,
    changedCells: section.assembly.changedCells.value,
    widthOverrides: section.assembly.widthOverrides.value,
    onCellAction: section.onCellAction,
    onPaste: section.assembly.onPaste,
    mountGrid: section.mountGrid,
  }
})

/** The loop grid's width-override write-back — the active section's
 *  ref. */
function onLoopGridWidths(widths: Record<string, number>): void {
  const section = gridSections.find((candidate) => candidate.key === activeTab.value)
  if (section) section.assembly.widthOverrides.value = widths
}

/** The verb bar's row verbs for the active grid tab (the add and
 *  remove buttons; the options tab has none). */
const activeRowVerbs = computed(() => {
  const section = gridSections.find((candidate) => candidate.key === activeTab.value)
  if (!section) return null
  return {
    addLabel: section.addLabel,
    addRow: section.addRow,
    removeLabel: section.removeLabel,
    hasSelectedRows: section.assembly.hasSelectedRows.value,
    deleteSelected: section.assembly.deleteSelected,
  }
})

/** The five grids' cell menus — the loop renders one DraftCellMenu
 *  per section. */
const sectionMenus = computed(() =>
  gridSections.map((section) => ({
    key: section.key,
    entries: section.menu.items,
    scope: section.menu.scope.value,
    stale: section.menu.stale,
    close: () => {
      section.menu.scope.value = null
    },
  })),
)

// --- the staged plan and its dock mirror -----------------------------

/** The whole plan as one runnable script — the dock's plan-view
 *  document and the copy-all payload, same text. */
const previewSql = computed(() =>
  (edit.plan.value?.statements ?? []).map((statement) => statement.sql).join('\n'),
)

const planErrorMessage = computed(() =>
  edit.planError.value ? structurePlanErrorMessage(edit.planError.value) : '',
)
// The refused draft's home tab: the tab strip dots it, so a refusal
// staged on a tab the reader has since left still names its owner.
const planErrorTab = computed(() =>
  edit.planError.value ? structurePlanErrorTab(edit.planError.value) : null,
)
</script>

<template>
  <div
    class="flex min-h-0 min-w-0 flex-1 flex-col bg-card"
    :class="edit.applying.value ? 'cursor-progress' : ''"
  >
    <div class="flex min-h-0 flex-1 flex-col">
      <!-- tab strip: the inspector's sub-view pattern (quiet
           pills, accent on the active one); a running apply pins the
           panel below inert (pointer-events off, the cursor carries
           the progress word). The row verbs and the commit verbs share
           the verb bar at the grid's foot (the data tab's), the row
           drag handle lives in the grid's gutter. The strip is built
           on the reka Tabs primitives (roving focus, arrows with
           loop, Home/End, tablist aria; manual activation — Enter
           switches, arrows only move the cursor); the content switch
           stays the activeTab v-if chain below, the one panel whose
           contents swap -->
      <TabsRoot v-model="activeTab" activation-mode="manual">
        <TabsList
          class="flex h-(--chrome-row) shrink-0 items-center gap-1 border-b border-border bg-(--head) px-2"
          :class="edit.applying.value ? 'pointer-events-none' : ''"
        >
          <TabsTrigger
            v-for="tab in tabs"
            :key="tab"
            :value="tab"
            class="relative flex h-(--chrome-control) cursor-pointer items-center rounded px-2 text-2xs text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50 data-[state=active]:bg-accent data-[state=active]:text-foreground"
          >
            <span
              v-if="planErrorTab === tab"
              class="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-error"
            />
            {{ t(`structure.tabs.${tab}`) }}
          </TabsTrigger>
        </TabsList>
      </TabsRoot>

      <!-- upper region: the grid's main content (the working list) — the
           body of the tab, always open; grid tabs reserve the value
           editor's strip so the grid's scrollbar rides the panel's top
           edge (non-grid tabs have no mirror cell and keep their height).
           One tabpanel whose contents swap, named by the active tab -->
      <div
        role="tabpanel"
        :aria-label="t(`structure.tabs.${activeTab}`)"
        class="relative flex min-h-0 flex-1 flex-col"
        :class="edit.applying.value ? 'pointer-events-none' : ''"
        :style="onGridTab && workspace.valueEditorOpen ? { marginBottom: workspace.valueEditorHeight + 'px' } : undefined"
      >
        <UiStateBlock
          v-if="edit.error.value"
          :message="edit.error.value"
          tone="error"
          mono
          :action-label="t('workspace.refresh')"
          @action="void edit.load()"
        />
        <!-- The grid stays mounted across a reload (its stale draft
             holds the layout in place — no unmount/remount flash); the
             slow load paints over it, the fast one swaps data in
             place. The selected field's rare attributes live in the
             right panel, the grid's own header line continued (same
             muted bar, the selected field's name in its place); the
             row verbs live in the verb bar below, the row drag handle
             in the grid's gutter. -->
        <div v-else-if="activeTab === 'fields'" class="flex min-h-0 flex-1" @keydown.ctrl.z.exact="undoOrderRestore">
          <div class="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <span
              ref="notNullLabel"
              aria-hidden="true"
              class="invisible absolute w-max whitespace-nowrap border-r px-2 text-tree font-semibold"
            >{{ structureHeaderLabels.Null }}</span>
            <Grid
              ref="fieldsGridEl"
              :instance="fieldsGrid"
              :columns="structureColumns"
              :rows="fieldsRows"
              :cell-editor="structureCellEditor"
              :cell-icon="structureCellIcon"
              :header-labels="structureHeaderLabels"
              :corner-menu="false"
              :row-numbers="false"
              :header-types="false"
              :header-comments="false"
              :changed-cells="fieldsChangedCells"
              :deleted-rows="fieldsDeletedRows"
              :width-overrides="fieldWidths"
              :row-handle="t('structure.dragRow')"
              @update-width-overrides="fieldsWidthOverrides = $event"
              @handle-press="onHandlePress"
              @paste="onFieldsGridPaste"
            />
          </div>
          <!-- the attributes panel: a resident shell — the empty state
               is a caption, not an absence (the grid's width never
               jumps on selection). The header line continues the grid
               header's own presentation: the height comes from the grid
               instance's exposed headerHeight (one source, no drift);
               the muted bar, the mono semibold label, and the bottom
               rule are the header row's presentation in Grid.vue's template —
               a change there is a change here. -->
          <aside class="flex w-72 shrink-0 flex-col border-l border-seam">
            <div
              class="flex shrink-0 items-center border-b border-border bg-muted/75 px-2"
              :style="{ height: fieldsGridEl?.headerHeight ?? '1.75rem' }"
            >
              <span class="truncate font-mono text-xs font-semibold text-foreground">
                {{ edit.selectedRow.value?.name ?? t('structure.shared.attributes') }}
              </span>
            </div>
            <div class="flex min-h-0 flex-1 flex-col overflow-auto">
              <StructureAttributeForm
                v-if="edit.selectedRow.value"
                :row="edit.selectedRow.value"
                :live="currentColumnOf(edit.selectedRow.value)"
                :disabled="editLocked || edit.selectedRow.value.deleted"
                @stage="onAttributeStage"
              />
              <p v-else class="m-auto px-3 text-center text-3xs text-muted-foreground">
                {{ t('structure.shared.attributesEmpty') }}
              </p>
            </div>
          </aside>
        </div>
        <!-- the options form: table-level attributes as a vertical
             form (the attribute panel's row grammar); every value
             stages through the one buffer the plan channel reads -->
        <div v-else-if="activeTab === 'options'" class="flex flex-1 flex-col overflow-auto">
          <StructureOptionsForm
            :values="optionValues"
            :originals="optionOriginals"
            :disabled="editLocked"
            @stage="onOptionStage"
          />
        </div>
        <!-- the four loop grids (indexes / foreign keys / checks /
             triggers): one generic block over the active tab's
             section descriptor — the grids' own verbs with each tab's
             words (the verb bar's add/remove, the cell menu).
             PRIMARY is not an index row here (the fields grid's key
             marks carry it); the fk reference popover opens from the
             reference cell's action entry; checks and triggers edit
             as plain text (opaque to the page) -->
        <div v-else-if="activeLoopGrid" class="relative flex min-h-0 flex-1 flex-col">
          <Grid
            :key="activeLoopGrid.key"
            :ref="activeLoopGrid.mountGrid"
            :instance="activeLoopGrid.instance"
            :columns="activeLoopGrid.columns"
            :rows="activeLoopGrid.rows"
            :cell-editor="activeLoopGrid.editor"
            :header-labels="activeLoopGrid.headerLabels"
            :corner-menu="false"
            :row-numbers="false"
            :header-types="false"
            :header-comments="false"
            :changed-cells="activeLoopGrid.changedCells"
            :deleted-rows="activeLoopGrid.deletedRows"
            :width-overrides="activeLoopGrid.widthOverrides"
            @update-width-overrides="onLoopGridWidths"
            @cell-action="activeLoopGrid.onCellAction?.($event)"
            @paste="activeLoopGrid.onPaste"
          />
        </div>
        <UiOverlay v-if="loadingPaint" class="text-xs text-muted-foreground">
          {{ t('workspace.loading') }}
        </UiOverlay>
      </div>

      <!-- plan bar: the staged DDL's review surface, resident between
           the grid and the verb bar — open whatever the draft holds
           (an empty draft reads a blank card), a resize eats the
           grid's space, never the buttons' -->
      <StructurePlanPanel
        :sql="previewSql"
        :error="planErrorMessage"
        :drop-warn="edit.planHasDrop.value"
      />

      <!-- the write verb bar: the row verbs and the commit group at
           the grid's foot (the data tab's verb bar — one grammar); the
           row verbs use the active grid's words, the staged count sits
           beside the commit group -->
      <UiVerbBar :contract="editContract">
        <template v-if="onGridTab && activeRowVerbs" #row-verbs>
          <UiButton
            variant="ghost"
            size="sm"
            class="h-(--chrome-control)"
            :disabled="editLocked"
            @click="activeRowVerbs.addRow"
          >
            <Plus class="size-3" />
            {{ t(activeRowVerbs.addLabel) }}
          </UiButton>
          <UiButton
            variant="ghost"
            size="sm"
            class="h-(--chrome-control)"
            :title="t('edit.deleteSelected')"
            :disabled="editLocked || !activeRowVerbs.hasSelectedRows"
            @click="activeRowVerbs.deleteSelected"
          >
            <Trash2 class="size-3" />
            {{ t(activeRowVerbs.removeLabel) }}
          </UiButton>
        </template>
        <template v-if="onGridTab" #append>
          <!-- The value editor's persistent button: the data tab's
               verb, the same spot past the commit group. The button
               reads the panel's state (accent while open) and the
               press toggles it. Grid tabs only — the form tab has no
               focused cell to mirror. -->
          <div class="h-4 w-px shrink-0 bg-border" />
          <UiButton
            variant="ghost"
            size="sm"
            class="h-(--chrome-control)"
            :pressed="workspace.valueEditorOpen"
            :disabled="editLocked"
            @click="workspace.pressValueEditor()"
          >
            <SquarePen class="size-3" />
            {{ t('workspace.valueTab') }}
          </UiButton>
        </template>
      </UiVerbBar>
    </div>

    <!-- the five grids' cell verbs: the shared actions with each
         tab's own words -->
    <DraftCellMenu
      v-for="menu in sectionMenus"
      :key="menu.key"
      :entries="menu.entries"
      :scope="menu.scope"
      :stale="menu.stale"
      @close="menu.close"
    />

    <!-- the key-parts popover: composes straight into the draft (the
         plan follows); closed by an outside press or Escape -->
    <IndexPartsOverlay
      v-if="partsPopover"
      :text="partsPopover.text"
      :columns="edit.original.value.map((candidate) => candidate.name)"
      :anchor="partsPopover.cell"
      @compose="onPartsCompose"
      @close="onPartsClose"
    />

    <!-- the reference popover: the same compose-through mind over the
         reference cell's text; the table word list reads this schema's
         tables, the column word list follows the referenced table -->
    <ForeignKeyPartsOverlay
      v-if="fkPopover"
      :text="fkPopover.text"
      :connection-id="props.tab.connectionId"
      :schema="props.tab.schema"
      :table="props.tab.table"
      :own-columns="edit.original.value.map((candidate) => candidate.name)"
      :anchor="fkPopover.cell"
      @compose="onFkCompose"
      @close="onFkPopoverClose"
    />

    <!-- the data-loss confirm: up until answered (a stray backdrop
         press must not run DDL), Esc cancels; the plan bar above
         already shows every statement's SQL. The proceed verb reads
         as the ordinary apply it is — the danger lives in the body's
         words, not in a red button -->
    <UiDialog
      v-if="confirmLoss"
      :title="t('structure.dataLossTitle')"
      :dismissable="false"
      @close="confirmLoss = false"
    >
      <p class="flex items-start gap-2 text-sm text-muted-foreground">
        <TriangleAlert class="mt-0.5 size-4 shrink-0 text-warning-text" />
        {{ t('structure.dataLossBody') }}
      </p>
      <template #footer>
        <UiButton variant="ghost" size="sm" @click="confirmLoss = false">
          {{ t('structure.dataLossCancel') }}
        </UiButton>
        <UiButton variant="primary" size="sm" @click="void applyDraft()">
          {{ t('structure.dataLossProceed') }}
        </UiButton>
      </template>
    </UiDialog>

    <!-- apply failure: transient announcement; the reload keeps the
         grid on what actually took effect -->
    <UiToast v-if="applyToast" :message="applyOutcome.text" @close="applyToast = false" />
  </div>
</template>
