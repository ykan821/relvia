<script setup lang="ts">
/**
 * The schema tree: connections as roots (desktop convention — Navicat
 * style). Opening a connection is the one fetch gesture — the schema
 * list and the instance-wide table-name list load together — and
 * expanding or collapsing afterwards only shows or hides what is
 * already in hand. One gesture grammar on every level: a single click
 * selects and the chevron expands; a double-click expands connection
 * and schema rows and opens a table's data view. The keyboard rides
 * the same grammar: the selection is the cursor, the arrows walk and
 * branch the tree, Enter acts like the double-click.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { isDesktop, RpcError } from '@/api/rpc'
import {
  ChevronRight,
  Ellipsis,
  KeyRound,
  Columns3,
  Link2,
  ListOrdered,
  Star,
  CodeXml,
  SquareFunction,
  CalendarClock,
  ShieldCheck,
  Zap,
  Copy,
  Database,
  Eye,
  FileOutput,
  Loader2,
  Pencil,
  PencilRuler,
  Plug,
  PlugZap,
  RotateCw,
  ScanEye,
  FileText,
  SquareCode,
  LayoutGrid,
  Table as TableIcon,
  Trash2,
  Unplug,
} from 'lucide-vue-next'
import UiDetailsPopover from '@/components/ui/UiDetailsPopover.vue'
import UiColumnDetails from '@/components/ui/UiColumnDetails.vue'
import UiDriverIcon from '@/components/ui/UiDriverIcon.vue'
import UiColumnTypeIcon from '@/components/ui/UiColumnTypeIcon.vue'
import SchemaTreeToolbar from './SchemaTreeToolbar.vue'
import {
  closeConnection,
  deleteConnection,
  listConnections,
  type ConnConfig,
} from '@/api/connection'
import { errorMessage } from '@/lib/errors'
import { pendingProbe, probeConnection, probePillTone, type ProbePill } from '@/lib/probeConnection'
import { copyText } from '@/lib/clipboard'
import { setColumnDragPayload, setTableDragPayload } from '@/lib/dragPayload'
import { highlightRegExp, nameParts, patternRegExp } from '@/lib/searchCore'
import ExportWindow from '@/components/export/ExportWindow.vue'
import TabCloseDetails from '@/features/workspace/TabCloseDetails.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import { DropdownMenuItem } from 'reka-ui'
import UiToast from '@/components/ui/UiToast.vue'
import { queryContextOf, tableContextOf, useWorkspaceStore } from '@/stores/workspace'
import { useRelationsStore } from '@/stores/relations'
import { useCatalogStore } from '@/stores/catalog'
import { densityRowHeight, SCALE_BASE_PX, useUiScale } from '@/lib/appearance'
import { tableRefKey } from '@/lib/relationModel'
import {
  clearMetadataCache,
  fetchColumns,
  fetchForeignKeys,
  fetchTables,
  fetchTableInfo,
  invalidateColumns,
  invalidateConnectionMetadata,
  invalidateForeignKeys,
  isSystemSchema,
  type ColumnMeta,
  type FK,
  type Schema,
  type TableMeta,
  type TableName,
} from '@/api/metadata'
import {
  buildPinModel,
  buildSearchFilter,
  collapseTailHeight,
  pinnedLayout,
  scrollForIndex,
  shrinkCollapseTail,
  sortSchemas,
  TREE_OVERSCAN,
  visibleRowRange,
  type ScrollMode,
  type SearchFilterEntry,
} from './schemaTree'

const emit = defineEmits<{
  'create-connection': []
  'edit-connection': [config: ConnConfig]
  'inspect-table': [target: { connectionId: string; schema: string; table: string }]
}>()

// Relations mode adapts row affordances: table rows become draggable
// onto the ER canvas and carry an on-canvas marker. Workspace behavior
// (select on click, open data on dblclick) is unchanged.
const props = defineProps<{ relationsMode?: boolean }>()

const { t } = useI18n()
// The zoom the row geometry follows (chrome is rem-based): the tree
// derives its px numbers from the root font size this scale drives.
const { scale: uiScale } = useUiScale()
const workspace = useWorkspaceStore()
const relationsStore = useRelationsStore()
const catalog = useCatalogStore()
const { connectedColumnSets, pinnedColumnSets } = storeToRefs(relationsStore)

const connections = ref<ConnConfig[]>([])
const connectionNames = computed(
  () => new Map(connections.value.map(({ id, name }) => [id, name])),
)
const loadingConnections = ref(true)
const loadError = ref('')

/** Per-connection probe state; an absent entry means never probed.
 *  Schemas loaded = reachable ("online"), so the dot and the row-level
 *  status share one source of truth. */
interface ConnectionState {
  status: 'loading' | 'online' | 'error'
  message?: string
}
const connectionStates = ref<Record<string, ConnectionState>>({})

/** A per-node fetch failure announced as a toast — a transient
 *  operation result. Connection-level failures surface inline under
 *  the connection row instead (they persist until retried). */
const loadToast = ref('')

const expandedConnections = ref(new Set<string>())
const expandedSchemas = ref(new Set<string>())
const expandedTables = ref(new Set<string>())

const category = ref(new Map<string, Set<TableName['kind']>>())

function expandedCategories(key: string): Set<TableName['kind']> {
  const saved = category.value.get(key)
  const tables = catalog.tablesBySchema[key]
  // Old sessions could store "table" even for a schema containing only views.
  if (saved && (!saved.size || !tables?.length || tables.some((item) => saved.has(item.kind)))) return saved
  return new Set([tables?.length && tables.every((item) => item.kind === 'view') ? 'view' : 'table'])
}

function revealCategory(key: string, kind: TableName['kind']): void {
  category.value.set(key, expandedCategories(key).add(kind))
}
const planned = [
  { icon: CodeXml, label: 'schemaTree.procedures' },
  { icon: SquareFunction, label: 'schemaTree.functions' },
  { icon: Zap, label: 'structure.tabs.triggers' },
  { icon: CalendarClock, label: 'schemaTree.events' },
] as const
const categories = [
  { kind: 'table', icon: LayoutGrid, label: 'search.tables' },
  { kind: 'view', icon: Eye, label: 'schemaTree.views' },
] as const

function iconTone(icon: typeof LayoutGrid, section?: Section): string {
  if (section === 'fields') return 'text-(--icon-table)'
  if (section === 'indexes') return 'text-(--icon-view)'
  if (section === 'checks') return 'text-info-text'
  if (icon === LayoutGrid || icon === CodeXml) return 'text-(--icon-table)'
  if (icon === Eye || icon === SquareFunction) return 'text-(--icon-view)'
  if (icon === CalendarClock || icon === Link2) return 'text-primary'
  if (icon === Zap) return 'text-(--icon-db) fill-current'
  return 'text-muted-foreground'
}

// Browser refresh continues the same tab session, so the expansion
// state persists in sessionStorage — per-tab by platform semantics: a
// fresh tab and the desktop shell's launch start clean, which keeps
// the no-startup-restore rule intact where a session really begins.
// Restoring refetches the restored branches; failures stay silent
// like any other load.
const EXPANSION_STORAGE_KEY = 'schema-tree.expansion.v1'

interface StoredExpansion {
  connections: { id: string }[]
  schemas: { connectionId: string; schema: string; category: TableName['kind'][] }[]
  tables: { connectionId: string; schema: string; table: string; sections?: Section[] }[]
}

/** Same degradation contract as the settings store: an entry with any
 *  field outside the contract drops that entry; a blob that fails to
 *  parse or fails the shape check drops the whole restore. */
function parseStoredExpansion(raw: string | null): StoredExpansion | null {
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const candidate = parsed as Record<string, unknown>
  const stringEntries = (value: unknown, keys: string[]): Record<string, string>[] => {
    if (!Array.isArray(value)) return []
    return value.filter(
      (entry): entry is Record<string, string> =>
        typeof entry === 'object' &&
        entry !== null &&
        keys.every((key) => typeof (entry as Record<string, unknown>)[key] === 'string'),
    )
  }
  return {
    connections: stringEntries(candidate.connections, ['id']) as StoredExpansion['connections'],
    schemas: stringEntries(candidate.schemas, ['connectionId', 'schema']).map((entry) => ({
      connectionId: entry.connectionId,
      schema: entry.schema,
      category: Array.isArray(entry.category) &&
        (!entry.category.length || entry.category.some((kind) => kind === 'table' || kind === 'view'))
        ? entry.category.filter((kind) => kind === 'table' || kind === 'view')
        : [(entry.category ?? candidate.category) === 'view' ? 'view' : 'table'],
    })),
    tables: stringEntries(candidate.tables, ['connectionId', 'schema', 'table']).map((entry) => ({
      connectionId: entry.connectionId,
      schema: entry.schema,
      table: entry.table,
      sections: Array.isArray(entry.sections)
        ? entry.sections.filter((key) => sections.some((section) => section.key === key))
        : undefined,
    })),
  }
}

let restoringExpansion = false
function persistExpansion(): void {
  if (isDesktop() || restoringExpansion) return
  // The connection id ends at the key's first ':' and carries no ':'
  // itself; a table key past that point is ambiguous to split — the
  // separators are legal inside a name — so its names come back by
  // matching against the loaded lists instead.
  const splitKey = (key: string): { connectionId: string; rest: string } => {
    const i = key.indexOf(':')
    return { connectionId: key.slice(0, i), rest: key.slice(i + 1) }
  }
  const tableEntryOf = (key: string): StoredExpansion['tables'][number] | null => {
    const { connectionId } = splitKey(key)
    for (const schema of catalog.schemasByConnection[connectionId] ?? []) {
      for (const table of catalog.tablesBySchema[schemaKey(connectionId, schema.name)] ?? []) {
        if (tableKey(connectionId, schema.name, table.name) === key) {
          const state = sectionsByTable.value.get(sectionKey(connectionId, schema.name, table.name))
          return {
            connectionId, schema: schema.name, table: table.name,
            sections: state ? [...state.expanded] : undefined,
          }
        }
      }
    }
    return null
  }
  const saved: StoredExpansion = {
    connections: [...expandedConnections.value].map((id) => ({ id })),
    schemas: [...expandedSchemas.value].map((key) => {
      const { connectionId, rest } = splitKey(key)
      return { connectionId, schema: rest, category: [...expandedCategories(key)] }
    }),
    tables: [...expandedTables.value].flatMap((key) => {
      const entry = tableEntryOf(key)
      return entry ? [entry] : []
    }),
  }
  try {
    sessionStorage.setItem(EXPANSION_STORAGE_KEY, JSON.stringify(saved))
  } catch {
    // storage unavailable — refresh simply won't restore
  }
}

watch(
  [expandedConnections, expandedSchemas, expandedTables, category],
  persistExpansion,
  { deep: true },
)

const columnsByTable = ref<Record<string, ColumnMeta[]>>({})
const foreignKeysByTable = ref<Record<string, FK[]>>({})

const sections = [
  { key: 'fields', icon: Columns3 },
  { key: 'indexes', icon: ListOrdered },
  { key: 'foreignKeys', icon: Link2 },
  { key: 'triggers', icon: Zap },
  { key: 'checks', icon: ShieldCheck },
] as const
type Section = typeof sections[number]['key']
type SectionState = {
  connectionId: string
  schema: string
  expanded: Set<Section>
  loading: boolean
  error: string
  denied: boolean
  memberDetails?: Record<Exclude<Section, 'fields'>, { name: string; detail: () => string }[]>
}
const sectionsByTable = ref(new Map<string, SectionState>())

function sectionKey(connectionId: string, schema: string, table: string): string {
  return JSON.stringify([connectionId, schema, table])
}

function clearSections(connectionId: string, schema?: string): void {
  for (const [key, state] of sectionsByTable.value) {
    if (state.connectionId === connectionId && (schema === undefined || state.schema === schema)) {
      sectionsByTable.value.delete(key)
    }
  }
}

watch(() => workspace.structureApplied, (change) => {
  if (change) sectionsByTable.value.delete(sectionKey(change.connectionId, change.schema, change.table))
})

function sectionDisabled(state: SectionState | undefined, key: Section): boolean {
  return key !== 'fields' && !state?.memberDetails?.[key].length
}

function chooseSection(row: Extract<TreeRow, { level: 'category' | 'sections' }>): void {
  if (row.disabled || queryActive.value) return
  selectNode(row)
  if (row.open) anchorCollapsedBranch(row.level, row.key)
  if (row.level === 'sections') {
    const state = sectionState(row.connectionId, row.schema, row.table)
    if (row.open) state.expanded.delete(row.kind)
    else state.expanded.add(row.kind)
    persistExpansion()
    return
  }
  if (!row.kind) return
  const key = schemaKey(row.connectionId, row.schema)
  const opened = expandedCategories(key)
  if (row.open) opened.delete(row.kind)
  else opened.add(row.kind)
  category.value.set(key, opened)
}

function sectionState(connectionId: string, schema: string, table: string): SectionState {
  const key = sectionKey(connectionId, schema, table)
  if (!sectionsByTable.value.has(key)) {
    sectionsByTable.value.set(key, { connectionId, schema, expanded: new Set<Section>(['fields']), loading: false, error: '', denied: false })
  }
  return sectionsByTable.value.get(key)!
}

async function loadSections(connectionId: string, schema: string, table: string): Promise<void> {
  const key = sectionKey(connectionId, schema, table)
  const state = sectionState(connectionId, schema, table)
  if (state.loading || state.memberDetails || state.denied) return
  state.loading = true
  const epoch = currentConnectionEpoch(connectionId)
  try {
    const info = await fetchTableInfo(connectionId, schema, table)
    if (currentConnectionEpoch(connectionId) !== epoch || sectionsByTable.value.get(key) !== state) return
    state.error = ''
    state.memberDetails = {
      indexes: (info.indexes ?? []).map((index) => ({
        name: index.name,
        detail: () => {
          const columns = index.parts?.length
            ? index.parts.map((part) => {
                const field = part.expression || part.column
                return [field, part.prefix ? `(${part.prefix})` : '', part.desc ? ' DESC' : ''].join('')
              })
            : index.columns
          const kind = [index.unique && 'UNIQUE', index.kind, index.invisible && 'INVISIBLE'].filter(Boolean).join(' ')
          return [kind, columns.join(', '), index.comment].filter(Boolean).join('\n')
        },
      })),
      foreignKeys: (info.foreign_key_constraints ?? []).map((fk) => ({
        name: fk.name,
        detail: () => {
          // The column-level references load independently and carry the target schema.
          const references = foreignKeysByTable.value[tableKey(connectionId, schema, table)]
          const target = references?.find((ref) => ref.name === fk.name && ref.ref_table === fk.ref_table)
          const qualified = [target?.ref_schema, fk.ref_table].filter(Boolean).join('.')
          return [
            `(${fk.columns.join(', ')}) → ${qualified} (${fk.ref_columns.join(', ')})`,
            fk.on_update && `ON UPDATE ${fk.on_update}`,
            fk.on_delete && `ON DELETE ${fk.on_delete}`,
          ].filter(Boolean).join('\n')
        },
      })),
      triggers: (info.triggers ?? []).map(({ name, timing, event, body }) => ({
        name, detail: () => `${timing} ${event}\n${body}`,
      })),
      checks: (info.check_constraints ?? []).map(({ name, expression, enforced }) => ({
        name, detail: () => `CHECK (${expression}) ${enforced ? 'ENFORCED' : 'NOT ENFORCED'}`,
      })),
    }
  } catch (error) {
    if (currentConnectionEpoch(connectionId) !== epoch || sectionsByTable.value.get(key) !== state) return
    state.error = errorMessage(error)
    state.denied = error instanceof RpcError && (error.code === 'rpc.forbidden' ||
      /\b(?:1044|1045|1142|1143|1227)\b.*(?:denied|privilege)/i.test(error.detail ?? ''))
  } finally {
    state.loading = false
  }
}

/** Drop the connection's per-table caches — the columns and foreign
 *  keys entries whose key carries its id prefix. */
function dropConnectionCaches(connectionId: string): void {
  const prefix = `${connectionId}:`
  for (const key of Object.keys(columnsByTable.value)) {
    if (key.startsWith(prefix)) delete columnsByTable.value[key]
  }
  for (const key of Object.keys(foreignKeysByTable.value)) {
    if (key.startsWith(prefix)) delete foreignKeysByTable.value[key]
  }
}

/** Row-sized feedback around the child fetches: an in-flight fetch
 *  spins the row's icon slot. A failed fetch announces through the
 *  toast and the branch closes again — the failure is transient and
 *  synchronous with the click, so the standing red icon stays a
 *  connection-level signal only. Re-expanding is the retry: the cache
 *  only fills on success, so the next expand refetches. */
const loadingNodes = ref(new Set<string>())

/** The row a single click or right-click selected — one selection for
 *  the whole tree, tagged by level so the per-level key formats cannot
 *  collide. Anchor for future row actions (context menu). */
type TreeLevel = TreeRow['level']

/** The selection carries the structured names beside the key: the key
 *  formats collide when an identifier contains a separator (schema
 *  "a.b" re-parses as table "a" + "b"), so reveal must never recover
 *  the path from the key. */
type SelectedNode =
  | { level: 'category' | 'sections'; key: string; connectionId: string; schema: string }
  | { level: 'member'; key: string; connectionId: string; schema: string; table: string }
  | { level: 'connection'; key: string }
  | { level: 'schema'; key: string; connectionId: string; schema: string }
  | { level: 'table'; key: string; connectionId: string; schema: string; table: string }
  | { level: 'column'; key: string; connectionId: string; schema: string; table: string }

const selectedNode = ref<SelectedNode | null>(null)

/** Set when the selection changes under an active query — the search
 *  picked something, so clearing the query owes it a reveal. */
let pickedDuringSearch = false

function selectNode(selection: SelectedNode | TreeRow): void {
  if (selection.level === 'status') {
    const { connectionId, schema, table } = selection
    selection = { level: 'table', key: tableKey(connectionId, schema, table), connectionId, schema, table }
  }
  if (queryActive.value) pickedDuringSearch = true
  selectedNode.value = selection
}

function isSelectedNode(level: TreeLevel, key: string): boolean {
  const selected = selectedNode.value
  return selected?.level === level && selected.key === key
}

/** The table open in the workspace (its data or its structure editor)
 *  follows the active tab. */
const activeTableKey = computed(() => {
  const context = tableContextOf(workspace.activeTab)
  return context ? tableKey(context.connectionId, context.schema, context.table) : ''
})

const treeScroll = ref<HTMLElement | null>(null)
const keyboardFocus = ref(true)

/** Error detail for the row's hover title (empty unless failed). */
function connectionError(connectionId: string): string {
  const state = connectionStates.value[connectionId]
  return state?.status === 'error' ? (state.message ?? '') : ''
}

function driverIconState(connectionId: string): 'brand' | 'muted' | 'error' {
  const status = connectionStates.value[connectionId]?.status
  if (status === 'online') return 'brand'
  if (status === 'error') return 'error'
  return 'muted'
}

function connectionTitle(connection: ConnConfig): string {
  const base = `${connection.name} · ${connection.driver} · ${connection.host}:${connection.port}`
  const error = connectionError(connection.id)
  return error ? `${base} · ${error}` : base
}

// Search temporarily reveals matching paths without changing expandedSchemas.
// Index all tabs once so rendering each database only needs two lookups.
const schemaIconTone = computed(() => {
  const inTabs = new Set<string>()
  for (const tab of workspace.tabs) {
    const context = tableContextOf(tab) ?? queryContextOf(tab)
    if (context?.schema) inTabs.add(schemaKey(context.connectionId, context.schema))
  }
  return (key: string) => expandedSchemas.value.has(key) || inTabs.has(key)
    ? 'text-(--icon-db)'
    : 'text-muted-foreground/60'
})

/** Relations affordances apply to every connection (global canvas). */
function isRelationsScope(): boolean {
  return !!props.relationsMode
}

/** Drag a table onto the ER canvas (relations mode's add gesture), or a
 *  single column to pin it onto its card (working set). The payload
 *  protocol lives in lib/dragPayload. */
function onDragStart(connectionId: string, schemaName: string, tableName: string, event: DragEvent): void {
  setTableDragPayload(event, { connectionId, schema: schemaName, table: tableName })
}

function onColumnDragStart(
  connectionId: string,
  schemaName: string,
  tableName: string,
  columnName: string,
  event: DragEvent,
): void {
  setColumnDragPayload(event, {
    connectionId,
    schema: schemaName,
    table: tableName,
    column: columnName,
  })
}

function isTableShown(connectionId: string, schemaName: string, tableName: string): boolean {
  return (
    isRelationsScope() &&
    relationsStore.shownKeySet.has(
      tableRefKey({ connectionId, schema: schemaName, table: tableName }),
    )
  )
}

/** Working-set membership: pinned or a relation endpoint (PK columns and
 *  inspect-mode rows render on cards structurally — deliberately NOT
 *  marked; the dot answers "did I put this column in play?"). */
function isColumnInWorkingSet(connectionId: string, schemaName: string, tableName: string, columnName: string): boolean {
  if (!isTableShown(connectionId, schemaName, tableName)) return false
  const key = tableRefKey({ connectionId, schema: schemaName, table: tableName })
  return (
    pinnedColumnSets.value[key]?.has(columnName) === true ||
    connectedColumnSets.value[key]?.has(columnName) === true
  )
}

// Search is a filter and purely local: it matches over the name lists
// the opened connections already hold, and while a query is active the
// tree renders only the hits plus their ancestor paths — rendered
// reveal, without touching the expansion state, so clearing the query
// brings back the exact tree from before. Typing never scrolls,
// selects, or steals focus; ↑/↓ walk the visible hits and Enter opens
// the current one. The persistent bar is the typing surface — typing
// from the tree hands focus to it, ↓ hands it back to the walk.
const query = ref('')
const toolbar = ref<InstanceType<typeof SchemaTreeToolbar> | null>(null)

// While an IME composition runs, keydown only reports interim state;
// the committed text arrives once, in compositionend.
let composing = false

function onCompositionStart(): void {
  composing = true
}

function onCompositionEnd(event: CompositionEvent): void {
  composing = false
  if (!event.data) return
  query.value += event.data
}

// An explicit pick takes precedence over the pre-search scroll position.
let beforeSearch = 0
watch(query, async (value, previous) => {
  if (!previous.trim()) beforeSearch = treeScroll.value?.scrollTop ?? 0
  if (value.trim()) return
  if (pickedDuringSearch) {
    pickedDuringSearch = false
    await revealSelected()
  } else {
    await nextTick()
    if (treeScroll.value && !queryActive.value) {
      treeScroll.value.scrollTop = beforeSearch
      scrollTopPx.value = treeScroll.value.scrollTop
    }
  }
})

/** Reveal the search-time selection: expand its path and scroll the
 *  row into view — the same "take me there" a tab reveal performs.
 *  The path comes from the selection's structured names; the row
 *  itself may not render after the tree is restored. */
async function revealSelected(): Promise<void> {
  const selected = selectedNode.value
  if (!selected || selected.level === 'column' || selected.level === 'member' ||
    selected.level === 'sections' || selected.level === 'category') return
  if (selected.level === 'connection') {
    // The connection row always renders after the restore — it only
    // needs to be brought on screen.
    await nextTick()
    revealRow('connection', selected.key, 'center')
    return
  }
  expandedConnections.value.add(selected.connectionId)
  if (selected.level === 'schema') {
    expandedSchemas.value.add(selected.key)
  } else {
    expandedSchemas.value.add(schemaKey(selected.connectionId, selected.schema))
    if (selected.level === 'table') {
      const picked = catalog.tablesBySchema[
        schemaKey(selected.connectionId, selected.schema)
      ]?.find((table) => table.name === selected.table)
      if (picked) revealCategory(schemaKey(selected.connectionId, selected.schema), picked.kind)
    }
  }
  await nextTick()
  revealRow(selected.level, selected.key, 'center')
}

function onTreeKeydown(event: KeyboardEvent): void {
  keyboardFocus.value = true
  hoveredRowIndex = -1
  cancelPrefetch()
  hideColumnDetails()
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    focusSearchInput()
    return
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (composing || event.isComposing) return
  if (event.key.startsWith('Arrow')) {
    void nextTick(() => showColumnDetails(cursorRow()))
  }
  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault()
      moveCursor(1)
      return
    case 'ArrowUp':
      event.preventDefault()
      moveCursor(-1)
      return
    case 'ArrowRight':
      event.preventDefault()
      expandCursorRow()
      return
    case 'ArrowLeft':
      event.preventDefault()
      collapseCursorRow()
      return
    case 'Enter':
      // Enter carries the row's double-click meaning
      event.preventDefault()
      activateCursorRow()
      return
    case 'Escape':
      query.value = ''
      return
    case 'Backspace':
      // nothing to delete — keep the focus where it is
      if (!query.value) return
      query.value = query.value.slice(0, -1)
      focusSearchInput()
      return
  }
  if (event.key.length === 1) {
    event.preventDefault()
    query.value += event.key
    focusSearchInput()
  }
}

function focusSearchInput(): void {
  toolbar.value?.focusSearchInput()
}

function onSearchKeydown(event: KeyboardEvent): void {
  // IME composition owns these keys: ↓/↑ pick candidates and Enter
  // commits the composition text — none of them may walk the tree or
  // open a row.
  if (event.isComposing) return
  if (event.key === 'Escape') {
    query.value = ''
    treeScroll.value?.focus()
    return
  }
  // While the box owns the keyboard, ↑/↓ hop the matches and Enter
  // opens the current one — the first, when nothing is selected yet.
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    moveCursor(1)
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    moveCursor(-1)
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    if (queryActive.value && walkRows.value.length === 0) return
    if (queryActive.value && walkIndex.value === 0) moveCursor(1)
    activateCursorRow()
  }
}

function onSearchClear(): void {
  query.value = ''
  // the X button unmounts on clear (v-if="query"); without this the
  // focus would drop to the body. It returns to the tree — clearing is
  // not an intent to edit the query, and the arrows and type-ahead
  // stay live there.
  treeScroll.value?.focus()
}

/** Whether this session's tree holds searchable names for the
 *  connection: it was opened here (any recorded status) and its
 *  catalog entry is in hand — a failed refresh keeps the stale entry,
 *  so its names stay searchable under a query. */
function treeOpened(connectionId: string): boolean {
  return (
    connectionStates.value[connectionId] !== undefined &&
    catalog.schemasByConnection[connectionId] !== undefined
  )
}

/** Searching touches no server: the scope is the opened connections'
 *  name lists, read from the caches. Under a query an opened
 *  connection with no hits vanishes (searched, genuinely absent) while
 *  an unopened one stays as a muted row — the visible scope boundary:
 *  it was never searched, so its silence says nothing. */
function connectionOutsideScope(connectionId: string): boolean {
  return queryActive.value && !connectionHasHits(connectionId)
}

const visibleConnections = computed(() =>
  queryActive.value
    ? connections.value.filter(
        (connection) => connectionHasHits(connection.id) || !treeOpened(connection.id),
      )
    : connections.value,
)

function schemaKey(connectionId: string, schemaName: string): string {
  return `${connectionId}:${schemaName}`
}

function tableKey(connectionId: string, schemaName: string, tableName: string): string {
  return `${connectionId}:${schemaName}.${tableName}`
}

function columnKey(
  connectionId: string,
  schemaName: string,
  tableName: string,
  columnName: string,
): string {
  return `${tableKey(connectionId, schemaName, tableName)}::${columnName}`
}

/** The query reads through the shared segmented wildcard reader — the
 *  syntax contract lives in lib/searchCore. */
const namePattern = computed(() => patternRegExp(query.value))

const highlightPattern = computed(() => highlightRegExp(query.value))

/** The display order (user schemas first, system schemas last) is a
 *  read-side concern: catalog entries hold whatever order the shared
 *  load brought, and every reader normalizes through this view. */
const sortedSchemasByConnection = computed<Record<string, Schema[]>>(() => {
  const map: Record<string, Schema[]> = {}
  for (const [connectionId, schemas] of Object.entries(catalog.schemasByConnection)) {
    map[connectionId] = sortSchemas(schemas)
  }
  return map
})

function schemasOf(connectionId: string): Schema[] {
  return sortedSchemasByConnection.value[connectionId] ?? []
}

function tablesOf(connectionId: string, schemaName: string): TableName[] {
  return catalog.tablesBySchema[schemaKey(connectionId, schemaName)] ?? []
}

/** The filtered render: under a query only the name hits and their
 *  ancestor paths render — a schema hit shows the schema row itself,
 *  never its whole table list. Rendering reveals a hit's branch
 *  without touching the expansion state, so clearing the query brings
 *  back the tree from before (a search-time selection adds its own
 *  reveal). The whole filter is one computed: the template reads its
 *  cached result per row instead of rescanning the loaded names on
 *  every render — one keystroke, one scan. The input is the
 *  tree-opened connections only: a connection the tree never opened
 *  has no entry, so its names cannot enter the hits, the counter, or
 *  the walk. */
const filterModel = computed(() => {
  const pattern = namePattern.value
  if (!pattern) return null
  const inScope = connections.value.filter((connection) => treeOpened(connection.id))
  return buildSearchFilter(inScope, sortedSchemasByConnection.value, catalog.tablesBySchema, pattern)
})

const queryActive = computed(() => filterModel.value !== null)

function schemaRenderOpen(connectionId: string, schemaName: string): boolean {
  if (expandedSchemas.value.has(schemaKey(connectionId, schemaName))) return schemaHasChildren(connectionId, schemaName)
  return (
    filterModel.value
      ?.get(connectionId)
      ?.some((entry: SearchFilterEntry) => entry.schema.name === schemaName) ?? false
  )
}

function connectionHasHits(connectionId: string): boolean {
  return filterModel.value?.has(connectionId) ?? false
}

function visibleSchemas(connectionId: string): Schema[] {
  const filtered = filterModel.value?.get(connectionId)
  if (!filtered) return schemasOf(connectionId)
  return filtered.map((entry) => entry.schema)
}

function visibleTables(connectionId: string, schemaName: string): TableName[] {
  const filtered = filterModel.value?.get(connectionId)
  if (!filtered) return tablesOf(connectionId, schemaName)
  return filtered.find((entry) => entry.schema.name === schemaName)?.tables ?? []
}

// --- keyboard navigation (container-held focus) ---
// The selection doubles as the cursor: DOM focus lives on the tree
// container and aria-activedescendant names the cursor row, so a row
// retiring from the DOM (the virtual window swaps rows on every
// scroll) can never strand the keyboard. Focus visibility rides the
// selection highlight — the cursor row is always the selected row, so
// no separate focus ring is drawn. visibleRows below is the single
// render source and the track the arrows walk against.

type TreeRow =
  | { level: 'sections'; key: string; connectionId: string; schema: string; table: string; depth: number; state?: SectionState; kind: Section; label: string; icon: typeof Columns3; open: boolean; disabled: boolean }
  | { level: 'status'; key: string; connectionId: string; schema: string; table: string; depth: number; state: SectionState }
  | { level: 'member'; key: string; connectionId: string; schema: string; table: string; depth: number; name: string; detail: () => string; icon: typeof ListOrdered }
  | { level: 'connection'; key: string; connectionId: string; depth: number; meta: ConnConfig }
  | { level: 'schema'; key: string; connectionId: string; schema: string; depth: number }
  | { level: 'category'; key: string; connectionId: string; schema: string; depth: number; kind?: TableName['kind']; label: string; icon: typeof LayoutGrid; open: boolean; disabled: boolean }
  | { level: 'table'; key: string; connectionId: string; schema: string; table: string; depth: number; meta: TableName }
  | { level: 'column'; key: string; connectionId: string; schema: string; table: string; depth: number; meta: ColumnMeta }

const visibleRows = computed<TreeRow[]>(() => {
  const rows: TreeRow[] = []
  for (const connection of visibleConnections.value) {
    rows.push({
      level: 'connection',
      key: connection.id,
      connectionId: connection.id,
      depth: 0,
      meta: connection,
    })
    if (!expandedConnections.value.has(connection.id) && !connectionHasHits(connection.id)) continue
    for (const schema of visibleSchemas(connection.id)) {
      const schemaRowKey = schemaKey(connection.id, schema.name)
      const header: Extract<TreeRow, { level: 'schema' }> = {
        level: 'schema',
        key: schemaRowKey,
        connectionId: connection.id,
        schema: schema.name,
        depth: 1,
      }
      rows.push(header)
      if (!schemaRenderOpen(connection.id, schema.name)) continue
      const tables = visibleTables(connection.id, schema.name)
      const opened = expandedCategories(schemaRowKey)
      for (const { kind, icon, label } of categories) {
        const items = tables.filter((table) => table.kind === kind)
        if (!items.length && queryActive.value) continue
        const open = items.length > 0 && (queryActive.value || opened.has(kind))
        rows.push({
          ...header, level: 'category', key: JSON.stringify([schemaRowKey, kind]),
          depth: 2, kind, icon, label, open, disabled: !items.length,
        })
        if (!open) continue
        for (const table of items) {
          const tableRowKey = tableKey(connection.id, schema.name, table.name)
          rows.push({
            level: 'table',
            key: tableRowKey,
            connectionId: connection.id,
            schema: schema.name,
            table: table.name,
            meta: table,
            depth: 3,
          })
          // Columns are neither hits nor paths — they hide under a query
          // and return with the expansion state on clear.
          if (queryActive.value || !expandedTables.value.has(tableRowKey)) continue
          const columns = columnsByTable.value[tableRowKey]
          if (!columns) continue
          const path = { connectionId: connection.id, schema: schema.name, table: table.name }
          const grouped = table.kind === 'table' && connection.driver === 'mysql'
          const key = sectionKey(connection.id, schema.name, table.name)
          const state = grouped ? sectionsByTable.value.get(key) : undefined
          for (const section of sections) {
            if (!grouped && section.key !== 'fields') break
            const disabled = sectionDisabled(state, section.key)
            const open = !disabled && (state?.expanded.has(section.key) ?? section.key === 'fields')
            if (grouped) {
              rows.push({
                ...path, level: 'sections', depth: 4, key: JSON.stringify([key, section.key]),
                kind: section.key, icon: section.icon, label: `structure.tabs.${section.key}`,
                state, open, disabled,
              })
            }
            if (!open) continue
            if (section.key === 'fields') {
              for (const column of columns) {
                rows.push({
                  ...path, level: 'column', depth: grouped ? 5 : 4,
                  key: columnKey(connection.id, schema.name, table.name, column.name), meta: column,
                })
              }
            } else {
              for (const { name, detail } of state?.memberDetails?.[section.key] ?? []) {
                rows.push({
                  ...path, level: 'member', depth: 5, key: JSON.stringify([key, section.key, name]),
                  name, detail, icon: section.icon,
                })
              }
            }
          }
          if (state?.error) rows.push({ ...path, level: 'status', depth: 4, key, state })
        }
      }
      if (!queryActive.value && connection.driver === 'mysql') {
        for (const { label, icon } of planned) {
          rows.push({
            ...header, level: 'category', key: JSON.stringify([schemaRowKey, label]),
            depth: 2, icon, label, open: false, disabled: true,
          })
        }
      }
    }
  }
  return rows
})

// --- virtual window ---
const TREE_GAP_REM = 5 / SCALE_BASE_PX

const rootFontSizePx = computed(() => (Number(uiScale.value) / 100) * SCALE_BASE_PX)
const rowHeightPx = computed(() => (densityRowHeight.value - 2) * rootFontSizePx.value / SCALE_BASE_PX)
const padTopPx = computed(() => TREE_GAP_REM * rootFontSizePx.value)
const contentHeightPx = computed(() => visibleRows.value.length * rowHeightPx.value)

function rowAt(y: number): number {
  return Math.floor(y / rowHeightPx.value)
}

// Temporary tail appended when collapsing a pinned branch near the
// bottom so the row stays under the pointer instead of dropping to
// the viewport floor; reclaimed as the user scrolls up or expands.
const collapseTailPx = ref(0)
const totalSizePx = computed(() => contentHeightPx.value + collapseTailPx.value)

const scrollTopPx = ref(0)
const viewportHeightPx = ref(0)

// Preserve the position within the top row when all slots scale together.
watch(rowHeightPx, (size, previous) => {
  const el = treeScroll.value
  if (!el || !previous) return
  collapseTailPx.value = 0
  el.scrollTop *= size / previous
  scrollTopPx.value = el.scrollTop
}, { flush: 'post' })

watch([scrollTopPx, contentHeightPx, viewportHeightPx], () => {
  if (collapseTailPx.value <= 0) return
  if (visibleRows.value.length === 0) {
    collapseTailPx.value = 0
    return
  }
  collapseTailPx.value = shrinkCollapseTail(
    collapseTailPx.value,
    scrollTopPx.value,
    contentHeightPx.value + 2 * padTopPx.value,
    viewportHeightPx.value,
  )
})

watch(queryActive, () => {
  collapseTailPx.value = 0
})

const windowRange = computed<{ start: number; end: number }>((prev) => {
  const top = scrollTopPx.value - padTopPx.value
  const next = visibleRowRange(top, viewportHeightPx.value, visibleRows.value.length, rowHeightPx.value, TREE_OVERSCAN)
  return prev && prev.start === next.start && prev.end === next.end ? prev : next
})

// --- sticky pinning ---
// Connection, schema and table rows render inside wrappers that
// span `[index, nextShallow[index])`, with CSS `position: sticky` on
// the row itself. The compositor owns per-frame pinning and push-out so
// fast scrolling never jitters; `pinLayout` mirrors that geometry to
// keep scrolled-out ancestors mounted, draw the pin hairline, hit-test
// hover, and offset keyboard reveal.

const pinModel = computed(() => buildPinModel(visibleRows.value.map((row) => row.depth)))

const pinLayout = computed(() =>
  pinnedLayout(pinModel.value, rowHeightPx.value, scrollTopPx.value - padTopPx.value),
)

interface PinEntry {
  index: number
  stuck: boolean
}

/** Structural projection of `pinLayout` without the per-pixel `top`:
 *  returning the previous array when indices and stuck flags are
 *  unchanged keeps `mountedRows` idle during within-row scrolling. */
const pinnedEntries = computed<PinEntry[]>((prev) => {
  const next = pinLayout.value.rows.map(({ index, stuck }) => ({ index, stuck }))
  if (
    prev &&
    prev.length === next.length &&
    prev.every((entry, i) => entry.index === next[i].index && entry.stuck === next[i].stuck)
  ) {
    return prev
  }
  return next
})

interface MountedRow {
  row: TreeRow
  index: number
  stuck: boolean
}

/** The window's rows plus any scrolled-out pinned ancestors, strictly
 *  in ascending index order so crossing the window boundary never
 *  reorders a pinned DOM node. Pinned ancestors always have index < end
 *  (end extends TREE_OVERSCAN rows past the top slots). */
const mountedRows = computed<MountedRow[]>(() => {
  const rows = visibleRows.value
  const { start, end } = windowRange.value
  const stuckSet = new Set<number>()
  const mounted: MountedRow[] = []
  for (const entry of pinnedEntries.value) {
    if (entry.stuck) stuckSet.add(entry.index)
    if (entry.index < start) {
      mounted.push({ row: rows[entry.index], index: entry.index, stuck: entry.stuck })
    }
  }
  for (let i = start; i < end; i++) {
    mounted.push({ row: rows[i], index: i, stuck: stuckSet.has(i) })
  }
  return mounted
})

// Refresh and structure changes can invalidate an already expanded table.
watch(mountedRows, (rows) => {
  // Return focus before virtualization removes the focused control.
  const focused = document.activeElement
  if (focused instanceof HTMLButtonElement && treeScroll.value?.contains(focused)) {
    const parent = focused.closest('[role="status"]')
    if (parent &&
        !rows.some(({ row }) => {
          return dataRowKey(row.level, row.key) === parent.id
        })) {
      treeScroll.value.focus({ preventScroll: true })
    }
  }
  for (const { row } of rows) {
    if (row.level === 'sections' && !row.state?.memberDetails && !row.state?.loading && !row.state?.error) {
      void loadSections(row.connectionId, row.schema, row.table)
    }
  }
})

function onTreeScroll(): void {
  if (columnDetails.value) hideColumnDetails()
  const el = treeScroll.value
  if (el) scrollTopPx.value = el.scrollTop
  onTreeHoverScroll()
}

/** Bound each sticky node to its subtree. Shallower nodes paint above
 *  their descendants as the next branch pushes them out. */
function pinWrapperStyle(row: TreeRow, index: number): Record<string, string> {
  const end = pinModel.value.nextShallow[index] ?? index + 1
  return {
    top: `${index * rowHeightPx.value}px`,
    '--row-indent': `calc(${row.depth} * var(--tree-indent))`,
    left: 'var(--row-indent)',
    right: '0',
    height: `${(end - index) * rowHeightPx.value}px`,
    zIndex: String(4 - row.depth),
  }
}

/** Only node rows occupy sticky slots. Group nodes scroll with the list. */
function stickyRowStyle(row: TreeRow): Record<string, string> {
  return {
    top: `${Math.min(row.depth, 2) * rowHeightPx.value}px`,
    height: `${rowHeightPx.value}px`,
  }
}

function rowStyle(index: number): Record<string, string> {
  return {
    top: `${index * rowHeightPx.value}px`,
    '--row-indent': `calc(${visibleRows.value[index].depth} * var(--tree-indent))`,
    left: 'var(--row-indent)',
    right: '0',
    height: `${rowHeightPx.value}px`,
  }
}

/** Visual chrome for a pinned row: square corners and a bottom hairline
 *  while stuck, standard rounded corners otherwise. */
function rowPinClass(stuck: boolean): string {
  return stuck ? 'border-b border-border' : 'rounded'
}

let heightObserver: ResizeObserver | undefined

onMounted(() => {
  const el = treeScroll.value
  if (!el) return
  viewportHeightPx.value = el.clientHeight
  // First paint can beat layout: re-read once framed, and let the
  // observer own every later resize (the grid fights the same
  // early-estimate race).
  requestAnimationFrame(() => {
    viewportHeightPx.value = treeScroll.value?.clientHeight ?? 0
  })
  heightObserver = new ResizeObserver(() => {
    viewportHeightPx.value = treeScroll.value?.clientHeight ?? 0
  })
  heightObserver.observe(el)
})

onBeforeUnmount(() => heightObserver?.disconnect())

// Search keeps parent rows visible for context. Only matching names
// count as results and participate in keyboard navigation.
const walkRows = computed<TreeRow[]>(() => {
  const pattern = namePattern.value
  if (!pattern) {
    return visibleRows.value.filter((row) => {
      if (row.level === 'category' || row.level === 'sections') return !row.disabled
      return row.level !== 'status'
    })
  }
  return visibleRows.value.filter((row) => {
    if (!connectionHasHits(row.connectionId)) return false
    return row.level === 'table' || (row.level === 'schema' && pattern.test(row.schema))
  })
})

/** 1-based position of the selection on the walk track, 0 when nothing
 *  is selected — the counter's left number. Reads the selection only;
 *  a hidden selection (collapsed branch, filtered out) counts as 0. */
const walkIndex = computed(() => {
  const selected = selectedNode.value
  if (!selected) return 0
  return walkRows.value.findIndex((row) => row.level === selected.level && row.key === selected.key) + 1
})

/** The row aria-activedescendant points at: the selected row while it
 *  is mounted (in the window, or pinned above it), else the first
 *  mounted row — nothing selected, the selection hidden inside a
 *  collapsed branch, or scrolled outside the window. The id must name
 *  a mounted row; one that left the DOM strands the announcement. */
const activeRow = computed<TreeRow | null>(() => {
  const index = cursorIndex()
  if (index !== -1 && mountedRows.value.some((entry) => entry.index === index)) {
    return visibleRows.value[index]
  }
  return mountedRows.value[0]?.row ?? null
})

const activeRowId = computed<string | undefined>(() => {
  const row = activeRow.value
  return row ? dataRowKey(row.level, row.key) : undefined
})

/** The row's DOM id — aria-activedescendant references it. The level
 *  prefix keeps the four per-level key formats from colliding. */
function dataRowKey(level: TreeLevel, key: string): string {
  return `${level}:${key}`
}

/** The selection's index within `track`; -1 when nothing on it is
 *  selected — including a selection hidden inside a collapsed branch
 *  or filtered out of the render. The old roving-tabindex model fell
 *  back to the DOM-focused row here; focus lives on the container now,
 *  so the selection alone decides (a Tab-landed ↓ with a hidden
 *  selection walks from the top, not from the hidden row's neighbor). */
function selectedRowIndex(track: TreeRow[]): number {
  const selected = selectedNode.value
  if (!selected) return -1
  return track.findIndex((row) => row.level === selected.level && row.key === selected.key)
}

function cursorIndex(): number {
  return selectedRowIndex(visibleRows.value)
}

/** The selection's index in the rendered list — the scroll target.
 *  Distinct from the walk index: under a query walkRows drops
 *  connection rows, so its indices and visibleRows' diverge. */
function renderIndexOf(level: TreeLevel, key: string): number {
  return visibleRows.value.findIndex((row) => row.level === level && row.key === key)
}

/** Bring the row's render slot into view; the caller has already moved
 *  the selection. The row need not be mounted — the geometry decides
 *  the scroll and the row mounts inside the window it lands in. */
function revealRow(level: TreeLevel, key: string, mode: ScrollMode = 'nearest'): void {
  const index = renderIndexOf(level, key)
  const el = treeScroll.value
  if (index === -1 || !el) return
  // A row can only sit beneath shallower pinned ancestors: cap topInset by
  // its own depth so revealing a connection or schema does not overshoot
  // upward into the preceding branch.
  const depth = visibleRows.value[index].depth
  const slots = depth > 3 ? 3 : Math.min(depth, 2)
  const topInset = Math.min(pinLayout.value.bandHeight, slots * rowHeightPx.value)
  const next =
    scrollForIndex(
      index,
      scrollTopPx.value - padTopPx.value,
      viewportHeightPx.value,
      rowHeightPx.value,
      mode,
      topInset,
    ) + padTopPx.value
  el.scrollTop = Math.max(0, next)
  // The assignment clamps against the content; read the real value back
  // so the window math tracks the actual position.
  scrollTopPx.value = el.scrollTop
}

/** Rows are not focusable; put DOM focus on the container so the
 *  keyboard stays live after a plain click (kernels that don't
 *  delegate click focus to a tabindex ancestor need this). */
function onTreeMousedown(): void {
  hideColumnDetails()
  treeScroll.value?.focus({ preventScroll: true })
  keyboardFocus.value = false
}

/** The connection row's toggle. The row carries its config (the flat
 *  render rebuilds with the list), so there is nothing to look up. */
function toggleConnectionRow(row: TreeRow): void {
  if (row.level === 'connection') void toggleConnection(row.meta)
}

/** Right-click selects the row it targets, then opens its menu. */
function onRowContext(row: TreeRow, event: MouseEvent): void {
  // Only record-setting rows license the menu; blank areas and the
  // keyboard Menu key never reach a row handler, and the scroller's
  // bubble listener prevents them outright.
  rowMenuSeen = event.type === 'contextmenu'
  treeMenuPoint.value = { x: event.clientX, y: event.clientY }
  if (row.level === 'connection') {
    onConnectionContext(row.meta)
    return
  }
  if (row.level === 'schema') {
    onSchemaContext(row.connectionId, row.schema)
    return
  }
  if (row.level === 'table') {
    onTableContext(row.connectionId, row.schema, row.table)
    return
  }
  if (row.level === 'column') onColumnContext(row.connectionId, row.schema, row.table, row.meta.name)
}

// The scroller's bubble listener runs after the row handlers: a right
// click no row handler claimed offers nothing, so it is prevented and
// nothing opens.
let rowMenuSeen = false
function onTreeContext(event: MouseEvent): void {
  const seen = rowMenuSeen
  rowMenuSeen = false
  if (!seen) event.preventDefault()
}

// Dismissal without a pick clears the record: a later right-click must
// never resurrect the previous menu (its entries act on stale state —
// remove included).
function closeTreeMenu(): void {
  treeMenuPoint.value = null
  schemaMenu.value = null
  connectionMenu.value = null
  tableMenu.value = null
  columnMenu.value = null
}

function onRowDragStart(event: DragEvent, row: TreeRow): void {
  if (row.level === 'table') onDragStart(row.connectionId, row.schema, row.table, event)
  else if (row.level === 'column') {
    onColumnDragStart(row.connectionId, row.schema, row.table, row.meta.name, event)
  }
}

/** The selected row as a visible-rows entry, so the per-level actions
 *  read its identifiers instead of parsing the key. Null when the
 *  selection is unset or filtered out of the render. */
function cursorRow(): TreeRow | null {
  const index = cursorIndex()
  return index === -1 ? null : visibleRows.value[index]
}

/** ↑/↓ walk the track and take the selection with them — the keyboard
 *  equivalent of a click. With no selection on the track, ↓ starts at the
 *  first row and ↑ at the last; both ends clamp. Under a query the
 *  whole track is rendered (the filtered tree), so a walk is a plain
 *  select-reveal. */
function moveCursor(delta: number): void {
  const track = walkRows.value
  if (track.length === 0) return
  const index = selectedRowIndex(track)
  const next =
    index === -1
      ? delta > 0
        ? 0
        : track.length - 1
      : Math.max(0, Math.min(track.length - 1, index + delta))
  const row = track[next]
  selectNode(row)
  revealRow(row.level, row.key)
}

/** →: expand a collapsed branch (the loaders fetch what is missing), or
 *  step into the first child of an expanded one. Leaf rows stay put. */
function expandCursorRow(): void {
  const row = cursorRow()
  if (!row) return
  if (row.level === 'category' || row.level === 'sections') {
    if (!row.open) chooseSection(row)
    else if (!queryActive.value) moveCursor(1)
    return
  }
  if (row.level !== 'connection' && row.level !== 'schema' && row.level !== 'table') return
  const expanded =
    row.level === 'connection'
      ? expandedConnections.value.has(row.key)
      : row.level === 'schema'
        ? expandedSchemas.value.has(row.key)
        : expandedTables.value.has(row.key)
  if (!expanded) {
    if (row.level === 'connection') {
      toggleConnectionRow(row)
    } else if (row.level === 'schema') {
      void toggleSchema(row.connectionId, row.schema)
    } else {
      void toggleTable(row.connectionId, row.schema, row.table)
    }
    return
  }
  // Expanded: step in only when a child follows on the walk track —
  // the same track moveCursor walks. During a query that track is
  // hits only; judging against the full render instead would step
  // toward rows moveCursor cannot reach.
  const index = selectedRowIndex(walkRows.value)
  const next = index === -1 ? undefined : walkRows.value[index + 1]
  if (next && next.depth > row.depth) moveCursor(1)
}

/** ←: collapse an expanded branch, or jump to the parent of a collapsed
 *  one (a connection row has no parent and stays put). */
function collapseCursorRow(): void {
  const row = cursorRow()
  if (!row || row.level === 'connection' || queryActive.value) return
  if ((row.level === 'category' || row.level === 'sections') && row.open) {
    chooseSection(row)
    return
  }
  if (row.level === 'schema' && schemaRenderOpen(row.connectionId, row.schema)) {
    void toggleSchema(row.connectionId, row.schema)
    return
  }
  if (row.level === 'table' && expandedTables.value.has(row.key)) {
    void toggleTable(row.connectionId, row.schema, row.table)
    return
  }
  // Collapsed, or a column leaf: back to the parent row.
  const depth = row.depth
  const rows = visibleRows.value
  for (let i = cursorIndex() - 1; i >= 0; i--) {
    if (rows[i].depth < depth) {
      selectNode(rows[i])
      revealRow(rows[i].level, rows[i].key)
      return
    }
  }
}

/** Enter mirrors the row's double-click: connection and schema
 *  rows toggle, a table row opens its data. Column rows have no
 *  double-click action — their copy lives in the right-click menu —
 *  so Enter only selects. The selection moves first, matching the
 *  click pair that precedes a double-click. */
function activateCursorRow(): void {
  const row = cursorRow()
  if (!row) return
  selectNode(row)
  revealRow(row.level, row.key)
  if (row.level === 'connection') {
    toggleConnectionRow(row)
  } else if (row.level === 'schema') {
    void toggleSchema(row.connectionId, row.schema)
  } else if (row.level === 'category' || row.level === 'sections') {
    chooseSection(row)
  } else if (row.level === 'table') {
    openTableFromTree(row.connectionId, row.schema, row.table)
  }
}

// Keep the search results available for opening another match.
function openTableFromTree(
  connectionId: string,
  schemaName: string,
  tableName: string,
): void {
  if (queryActive.value) {
    selectNode({ level: 'table', key: tableKey(connectionId, schemaName, tableName), connectionId, schema: schemaName, table: tableName })
  }
  workspace.openTable(connectionId, schemaName, tableName)
}

/** FK edges indexed by table key. */
function foreignKeyOf(key: string, column: string): FK | undefined {
  return (foreignKeysByTable.value[key] ?? []).find((fk) => fk.column === column)
}

// The tree owns focus and virtualizes rows. Anchor one panel to a mounted
// row and read its metadata from the same cache as the tree.
const detailsId = useId()
const columnDetails = shallowRef<{
  row: Extract<TreeRow, { level: 'column' | 'member' }>
  anchor: HTMLElement
} | null>(null)
const columnReferences = computed(() => {
  const row = columnDetails.value?.row
  if (row?.level !== 'column') return []
  const key = tableKey(row.connectionId, row.schema, row.table)
  return (foreignKeysByTable.value[key] ?? []).filter((fk) => fk.column === row.meta.name)
})
let detailsTimer = 0

function cancelDetailsTimer(): void {
  clearTimeout(detailsTimer)
}

function hideColumnDetails(): void {
  cancelDetailsTimer()
  columnDetails.value = null
}

function showColumnDetails(row: TreeRow | null | undefined): void {
  hideColumnDetails()
  if (row?.level !== 'column' && row?.level !== 'member') return
  detailsTimer = window.setTimeout(() => {
    const anchor = document.getElementById(dataRowKey(row.level, row.key))
    if (anchor && treeScroll.value?.contains(anchor) && anchor.getClientRects().length) {
      columnDetails.value = { row, anchor }
    }
  }, 300)
}

watch([visibleRows, () => workspace.sidebarOpen], () => {
  hoveredRowIndex = -1
  hideColumnDetails()
})
onBeforeUnmount(hideColumnDetails)

async function loadConnections(): Promise<void> {
  loadingConnections.value = true
  loadError.value = ''
  clearMetadataCache()
  try {
    connections.value = await listConnections()
  } catch (error) {
    loadError.value = errorMessage(error)
  } finally {
    loadingConnections.value = false
  }
}

// Hover prefetch (desktop-tool convention): dwelling on a table row for
// a moment warms the column/FK cache so expanding or opening is instant.
// The fetchers memoize and dedupe, so this shares one RPC with the later
// real call. The hovered row is tracked by coordinates from one
// container mousemove — virtualized rows enter and leave the DOM under
// a still pointer, which never fires enter events (the grid's pattern).
const HOVER_PREFETCH_MS = 200
let prefetchTimer = 0
let pointerY = -1
let hoveredRowIndex = -1

/** The row index under a client y; -1 above the first row. The pinned
 *  band covers the top strip: a pointer there is over the pinned row,
 *  not the content row sliding beneath it. */
function rowAtY(clientY: number): number {
  const el = treeScroll.value
  if (!el) return -1
  const screenY = clientY - el.getBoundingClientRect().top
  const y = screenY + el.scrollTop - padTopPx.value
  // Check stuck rows first in paint order (connection above schema) so
  // hovering a pinned header never prefetches the row sliding beneath it.
  for (const entry of pinLayout.value.rows) {
    if (entry.stuck && y >= entry.top && y < entry.top + rowHeightPx.value) {
      return entry.index
    }
  }
  return rowAt(y)
}

/** The hovered row changed: the dwell timer restarts from zero, so
 *  sliding across rows never prefetches any of them. */
function setHoveredRow(index: number): void {
  if (index === hoveredRowIndex) return
  hoveredRowIndex = index
  cancelPrefetch()
  const row = visibleRows.value[index]
  showColumnDetails(row)
  if (row?.level === 'table') schedulePrefetch(row.connectionId, row.schema, row.table)
}

function onTreeHoverMove(event: MouseEvent): void {
  pointerY = event.clientY
  // A held button owns the pointer (drag, selection gesture); hover
  // stands down until it releases.
  setHoveredRow(event.buttons === 0 ? rowAtY(event.clientY) : -1)
}

/** Scrolling moves rows under a still pointer — recompute from the
 *  remembered y so the dwell targets what is actually under it. */
function onTreeHoverScroll(): void {
  if (hoveredRowIndex === -1) return
  setHoveredRow(rowAtY(pointerY))
}

function onTreeHoverLeave(): void {
  pointerY = -1
  hoveredRowIndex = -1
  cancelPrefetch()
  cancelDetailsTimer()
  if (columnDetails.value) detailsTimer = window.setTimeout(hideColumnDetails, 150)
}

function schedulePrefetch(connectionId: string, schemaName: string, tableName: string): void {
  clearTimeout(prefetchTimer)
  prefetchTimer = window.setTimeout(() => {
    void fetchColumns(connectionId, schemaName, tableName)
    void fetchForeignKeys(connectionId, schemaName, tableName)
  }, HOVER_PREFETCH_MS)
}

function cancelPrefetch(): void {
  clearTimeout(prefetchTimer)
}

onBeforeUnmount(cancelPrefetch)

// Per-connection generation counter: closing, deleting, or editing a
// connection bumps its epoch so in-flight metadata fetches discard
// stale responses instead of re-populating a closed connection. The
// catalog's own loads carry their guard inside the store.
const connectionEpoch = new Map<string, number>()

function currentConnectionEpoch(connectionId: string): number {
  return connectionEpoch.get(connectionId) ?? 0
}

function bumpConnectionEpoch(connectionId: string): number {
  clearSections(connectionId)
  const next = currentConnectionEpoch(connectionId) + 1
  connectionEpoch.set(connectionId, next)
  return next
}

function isConnectionOpened(connectionId: string): boolean {
  const status = connectionStates.value[connectionId]?.status
  return status === 'online' || status === 'loading'
}

/** Opening is the fetch gesture, whatever action triggered it — a
 *  toggle, a reveal, a restore. The fetch itself lives in the catalog
 *  (the one load path); this wrapper maps the result onto the tree's
 *  own signals: the schema stage fails to the connection's error tone,
 *  a name-list failure alone announces through the toast — the
 *  connection opened fine, its name list did not arrive. Concurrent
 *  callers share the catalog's in-flight load, so reveal paths wait
 *  for the real outcome. */
async function openConnection(connection: ConnConfig): Promise<void> {
  const id = connection.id
  const epoch = bumpConnectionEpoch(id)
  const result = await catalog.load(id)
  if (currentConnectionEpoch(id) !== epoch) return
  if (result.schemas === 'failed') {
    const error = result.schemasError
    connectionStates.value[id] = {
      status: 'error',
      message: errorMessage(error),
    }
    return
  }
  connectionStates.value[id] = { status: 'online' }
  if (result.names === 'failed') {
    const error = result.namesError
    loadToast.value = errorMessage(error)
  }
}

/** The per-schema fetch returns the wider table meta; the catalog keeps
 *  names only — the tree renders no statistics. */
function toNameList(tables: TableMeta[]): TableName[] {
  return tables.map(({ schema, name, kind }) => ({ schema, name, kind }))
}

/** Open semantics behind any gesture that lands on a connection:
 *  already-open connections no-op, unknown ids (a tab whose connection
 *  was deleted) stay closed. */
async function ensureOpened(connectionId: string): Promise<boolean> {
  if (connectionStates.value[connectionId]?.status !== 'online') {
    const connection = connections.value.find((entry) => entry.id === connectionId)
    if (!connection) return false
    await openConnection(connection)
  }
  return connectionStates.value[connectionId]?.status === 'online'
}

async function ensureTables(connectionId: string, schemaName: string): Promise<boolean> {
  const key = schemaKey(connectionId, schemaName)
  if (catalog.tablesBySchema[key]) return true
  const epoch = currentConnectionEpoch(connectionId)
  loadingNodes.value.add(key)
  try {
    const tables = await fetchTables(connectionId, schemaName)
    if (currentConnectionEpoch(connectionId) !== epoch) return false
    catalog.setSchemaTables(connectionId, schemaName, toNameList(tables))
    return true
  } catch (error) {
    if (currentConnectionEpoch(connectionId) !== epoch) return false
    loadToast.value = errorMessage(error)
    return false
  } finally {
    loadingNodes.value.delete(key)
  }
}

async function ensureColumns(
  connectionId: string,
  schemaName: string,
  tableName: string,
): Promise<boolean> {
  const key = tableKey(connectionId, schemaName, tableName)
  if (columnsByTable.value[key]) return true
  const epoch = currentConnectionEpoch(connectionId)
  loadingNodes.value.add(key)
  try {
    const [columns, foreignKeys] = await Promise.all([
      fetchColumns(connectionId, schemaName, tableName),
      fetchForeignKeys(connectionId, schemaName, tableName),
    ])
    if (currentConnectionEpoch(connectionId) !== epoch) return false
    columnsByTable.value[key] = columns
    foreignKeysByTable.value[key] = foreignKeys
    return true
  } catch (error) {
    if (currentConnectionEpoch(connectionId) !== epoch) return false
    loadToast.value = errorMessage(error)
    return false
  } finally {
    loadingNodes.value.delete(key)
  }
}

/** Keep a collapsed row under the pointer instead of letting the
 *  viewport jump. If the row is pinned, hand its lift back first so
 *  the branch folds up toward it; whenever the remaining rows below
 *  cannot sustain the resulting scrollTop, append a temporary bottom
 *  tail that reclaims as the user scrolls back up or re-expands. */
function anchorCollapsedBranch(level: TreeLevel, key: string): void {
  const index = renderIndexOf(level, key)
  const el = treeScroll.value
  if (index === -1 || !el) return
  scrollTopPx.value = el.scrollTop
  if (el.clientHeight > 0) viewportHeightPx.value = el.clientHeight
  const entry = pinLayout.value.rows.find((row) => row.index === index && row.stuck)
  const lift = entry ? entry.top - index * rowHeightPx.value : 0
  if (lift > 0) {
    el.scrollTop = Math.max(0, el.scrollTop - lift)
    scrollTopPx.value = el.scrollTop
  }
  const removed = Math.max(0, (pinModel.value.nextShallow[index] ?? index + 1) - (index + 1))
  if (removed === 0) return
  const removedHeight = removed * rowHeightPx.value
  const nextNaturalHeight = contentHeightPx.value - removedHeight + 2 * padTopPx.value
  collapseTailPx.value = collapseTailHeight(
    scrollTopPx.value,
    nextNaturalHeight,
    viewportHeightPx.value,
    padTopPx.value,
  )
}

/** The toggle skeleton every branch level shares. A structure gesture
 *  stays pinned under a query — the filtered render cannot show the
 *  change, and the gestures resume once the query clears. Collapse
 *  anchors the row under the pointer and drops the key: purely visual,
 *  the fetched lists stay cached. Expand marks the key, then the
 *  level's loader runs; a false return closes the branch again
 *  (close-on-empty and close-on-failure — re-expanding is the retry). */
async function toggleBranch(
  level: TreeLevel,
  key: string,
  expanded: Set<string>,
  load: () => Promise<boolean>,
): Promise<void> {
  if (queryActive.value) return
  if (expanded.has(key)) {
    anchorCollapsedBranch(level, key)
    expanded.delete(key)
    return
  }
  expanded.add(key)
  if (!(await load())) expanded.delete(key)
}

/** The connection row's toggle. The row carries its config (the flat
 *  render rebuilds with the list), so there is nothing to look up. */
async function toggleConnection(connection: ConnConfig): Promise<void> {
  // Opening is the fetch gesture; a failed open keeps the branch — the
  // row's inline error tone carries the failure.
  await toggleBranch('connection', connection.id, expandedConnections.value, async () => {
    await ensureOpened(connection.id)
    return true
  })
}

/** A row whose child list is in hand and empty reads as a leaf: no
 *  chevron, nothing to expand. An absent list is unknown — the
 *  chevron stays so the expand (and its self-healing fetch) can run. */
function schemaHasChildren(connectionId: string, schemaName: string): boolean {
  const list = catalog.tablesBySchema[schemaKey(connectionId, schemaName)]
  return list === undefined || list.length > 0
}

function tableHasChildren(connectionId: string, schemaName: string, tableName: string): boolean {
  const list = columnsByTable.value[tableKey(connectionId, schemaName, tableName)]
  return list === undefined || list.length > 0
}

async function toggleSchema(connectionId: string, schemaName: string): Promise<void> {
  // The name list usually filled this already; the per-schema fetch
  // only runs when it did not (still in flight, or it failed). A fetch
  // that comes back empty — or fails — closes the branch again: the
  // row reads as a leaf (empty) or shows its red icon (failed).
  const key = schemaKey(connectionId, schemaName)
  await toggleBranch('schema', key, expandedSchemas.value, async () => {
    if (!(await ensureTables(connectionId, schemaName))) return false
    return catalog.tablesBySchema[key].length > 0
  })
}

async function toggleTable(
  connectionId: string,
  schemaName: string,
  tableName: string,
): Promise<void> {
  // Same close-on-empty / close-on-failure rule as the schema level.
  const key = tableKey(connectionId, schemaName, tableName)
  await toggleBranch('table', key, expandedTables.value, async () => {
    const connection = connections.value.find((item) => item.id === connectionId)
    const table = catalog.tablesBySchema[schemaKey(connectionId, schemaName)]?.find((item) => item.name === tableName)
    if (connection?.driver === 'mysql' && table?.kind === 'table') {
      void loadSections(connectionId, schemaName, tableName)
    }
    if (!(await ensureColumns(connectionId, schemaName, tableName))) return false
    return columnsByTable.value[key].length > 0
  })
}

/** The reveal path down to a schema row: an active query clears first
 *  (the reveal is not a search clear, so no search-time reveal is
 *  owed), the connection opens if needed, and both levels mark
 *  expanded. False when the connection is unknown. */
async function revealToSchema(connectionId: string, schemaName: string): Promise<boolean> {
  pickedDuringSearch = false
  query.value = ''
  expandedConnections.value.add(connectionId)
  if (!(await ensureOpened(connectionId))) return false
  expandedSchemas.value.add(schemaKey(connectionId, schemaName))
  return true
}

/** Reveal a table in the tree: open its connection if needed (one
 *  gesture = one open), expand the levels on the way and scroll the
 *  row into view. Reveal implies seeing it — an active type-to-search
 *  filter clears first, or the row may be out of the render. */
async function revealTable(connectionId: string, schemaName: string, tableName: string): Promise<void> {
  if (!(await revealToSchema(connectionId, schemaName))) return
  if (!(await ensureTables(connectionId, schemaName))) return
  const target = catalog.tablesBySchema[schemaKey(connectionId, schemaName)]?.find(
    (table) => table.name === tableName,
  )
  if (target) revealCategory(schemaKey(connectionId, schemaName), target.kind)
  await nextTick()
  revealRow('table', tableKey(connectionId, schemaName, tableName), 'center')
}

/** Reveal a schema (a query tab carries no table): open its connection
 *  if needed, expand down to the schema level and scroll it into view. */
async function revealSchema(connectionId: string, schemaName: string): Promise<void> {
  if (!(await revealToSchema(connectionId, schemaName))) return
  await nextTick()
  revealRow('schema', schemaKey(connectionId, schemaName), 'center')
}

/** Refill the expansion sets from sessionStorage and reopen the
 *  restored connections — the shape comes back from storage, the name
 *  lists come back from the server (two queries per connection;
 *  browser refresh only). */
async function restoreExpansion(): Promise<void> {
  if (isDesktop()) return
  const saved = parseStoredExpansion(sessionStorage.getItem(EXPANSION_STORAGE_KEY))
  if (!saved) return
  const schemas = saved.schemas ?? []
  const tables = saved.tables ?? []
  for (const { id } of saved.connections ?? []) {
    expandedConnections.value.add(id)
  }
  for (const entry of schemas) {
    const key = schemaKey(entry.connectionId, entry.schema)
    expandedSchemas.value.add(key)
    category.value.set(key, new Set(entry.category))
  }
  await Promise.all(
    connections.value
      .filter((connection) => expandedConnections.value.has(connection.id))
      .map((connection) => ensureOpened(connection.id)),
  )
  // Opening a connection clears its metadata, including the per-table section state.
  await Promise.all(tables.map(({ connectionId, schema, table, sections: opened }) => {
    if (connectionStates.value[connectionId]?.status !== 'online') return
    if (expandedTables.value.has(tableKey(connectionId, schema, table))) return
    expandedTables.value.add(tableKey(connectionId, schema, table))
    if (opened) sectionState(connectionId, schema, table).expanded = new Set(opened)
    return ensureColumns(connectionId, schema, table)
  }))
}

defineExpose({
  connectionNames,
  reloadConnections: loadConnections,
  revealTable,
  resetConnection: dropConnectionState,
  openConnectionById,
})

/** Open a connection from outside the tree (the search panel's
 *  connection entry): the tree owns the open gesture — the panel
 *  routes through here so the row expands, lights, and the lists land
 *  through the one load path. Unknown ids stay closed. */
async function openConnectionById(connectionId: string): Promise<void> {
  const connection = connections.value.find((entry) => entry.id === connectionId)
  if (!connection) return
  if (!queryActive.value) expandedConnections.value.add(connectionId)
  await openConnection(connection)
}
onMounted(async () => {
  await loadConnections()
  restoringExpansion = true
  try {
    await restoreExpansion()
  } finally {
    restoringExpansion = false
  }
  // Beyond the browser-refresh restore, the tree carries itself out to
  // the active tab so its context is visible where it lives.
  const tab = workspace.activeTab
  const tableContext = tableContextOf(tab)
  if (tableContext) {
    await revealTable(tableContext.connectionId, tableContext.schema, tableContext.table)
    return
  }
  const queryContext = queryContextOf(tab)
  if (queryContext) await revealSchema(queryContext.connectionId, queryContext.schema)
})

// --- context menus ---
// The shell's anchor: one right-click opens one menu, so a single
// point serves all four targets — onRowContext records it from the
// event, closeTreeMenu drops it with the rest.
const treeMenuPoint = ref<{ x: number; y: number } | null>(null)
const connectionMenu = ref<{ connection: ConnConfig } | null>(null)
const schemaMenu = ref<{ connectionId: string; schema: string } | null>(null)

function onConnectionContext(connection: ConnConfig): void {
  selectNode({ level: 'connection', key: connection.id })
  connectionMenu.value = { connection }
}

function onSchemaContext(connectionId: string, schemaName: string): void {
  selectNode({
    level: 'schema',
    key: schemaKey(connectionId, schemaName),
    connectionId,
    schema: schemaName,
  })
  schemaMenu.value = { connectionId, schema: schemaName }
}

function closeConnectionMenu(): void {
  connectionMenu.value = null
}

function connectionOfMenu(): ConnConfig | null {
  return connectionMenu.value?.connection ?? null
}

async function openConnectionFromMenu(): Promise<void> {
  const connection = connectionOfMenu()
  closeConnectionMenu()
  if (!connection) return
  if (!queryActive.value) expandedConnections.value.add(connection.id)
  await openConnection(connection)
}

// Closing a connection drops its open tabs along with the pool; when
// any tab of the connection is open, confirm first.
const closingConnection = ref<ConnConfig | null>(null)

const closingIds = computed(() =>
  closingConnection.value ? workspace.connectionTabIds(closingConnection.value.id) : [],
)
const closingAtRisk = computed(() => closingIds.value.some(workspace.tabAtRisk))

function closeConnectionFromMenu(): void {
  const connection = connectionOfMenu()
  closeConnectionMenu()
  if (!connection) return
  if (workspace.connectionTabIds(connection.id).length > 0) {
    closingConnection.value = connection
    return
  }
  void executeCloseConnection(connection)
}

function confirmCloseConnection(): void {
  const target = closingConnection.value
  closingConnection.value = null
  if (target) void executeCloseConnection(target)
}

async function executeCloseConnection(connection: ConnConfig): Promise<void> {
  workspace.closeConnectionWorkspace(connection.id)
  dropConnectionState(connection.id)
  try {
    await closeConnection(connection.id)
  } catch (error) {
    loadToast.value = errorMessage(error)
  }
}

function newQueryFromConnectionMenu(): void {
  const connection = connectionOfMenu()
  if (connection) workspace.openQuery(connection.id, connection.database)
  closeConnectionMenu()
}

function newQueryFromSchemaMenu(): void {
  const menu = schemaMenu.value
  if (menu) workspace.openQuery(menu.connectionId, menu.schema)
  schemaMenu.value = null
}

function editConnectionFromMenu(): void {
  const connection = connectionOfMenu()
  closeConnectionMenu()
  if (connection) emit('edit-connection', connection)
}

// Inline test outcome on the connection row (the same pill style as
// the manager panel).
const connectionTests = ref<Record<string, ProbePill>>({})

async function testConnectionFromMenu(): Promise<void> {
  const connection = connectionOfMenu()
  closeConnectionMenu()
  if (!connection) return
  connectionTests.value[connection.id] = pendingProbe()
  connectionTests.value[connection.id] = await probeConnection(connection.id)
}

/** Refresh re-reads the schema list and the name list, replacing the
 *  cached values in place: the tree keeps its shape — expansion and
 *  selection ride through, old rows hold until the new lists land.
 *  Per-table columns and foreign keys die with the prefix match: the
 *  structure behind a surviving table may have changed. */
async function refreshConnectionFromMenu(): Promise<void> {
  const connection = connectionOfMenu()
  closeConnectionMenu()
  if (!connection) return
  dropConnectionCaches(connection.id)
  invalidateConnectionMetadata(connection.id)
  await openConnection(connection)
}

// --- schema menu: new query, copy name, in-place refresh ---
function copySchemaFromMenu(): void {
  const menu = schemaMenu.value
  if (menu) copyText(menu.schema)
  schemaMenu.value = null
}

/** Refresh re-pulls this schema's table list. The old list holds the
 *  rows until the fresh one lands — no blank-then-refill flicker — and
 *  a failure keeps the old list and announces through the toast. */
async function refreshSchemaFromMenu(): Promise<void> {
  const menu = schemaMenu.value
  schemaMenu.value = null
  if (!menu) return
  const key = schemaKey(menu.connectionId, menu.schema)
  const epoch = currentConnectionEpoch(menu.connectionId)
  loadingNodes.value.add(key)
  try {
    const tables = await fetchTables(menu.connectionId, menu.schema)
    if (currentConnectionEpoch(menu.connectionId) !== epoch) return
    clearSections(menu.connectionId, menu.schema)
    catalog.setSchemaTables(menu.connectionId, menu.schema, toNameList(tables))
    // The close-on-empty rule from the expand path applies here too: a
    // list that comes back empty turns the row into a leaf.
    if (tables.length === 0) expandedSchemas.value.delete(key)
  } catch (error) {
    if (currentConnectionEpoch(menu.connectionId) !== epoch) return
    loadToast.value = errorMessage(error)
  } finally {
    loadingNodes.value.delete(key)
  }
}

// Deletion is cascading (relations, ER layouts) — confirm first.
const deletingConnection = ref<ConnConfig | null>(null)

function askDeleteConnection(): void {
  deletingConnection.value = connectionOfMenu()
  closeConnectionMenu()
}

/** Drop every trace of a connection from the tree's state: caches,
 *  expansion, selection, probe status, and the session-storage shape
 *  (nothing may outlive the connection). The delete path and the edit
 *  path share it — an edited connection's cache is suspect wholesale,
 *  so it resets to gray and refetches on the next open. */
function dropConnectionState(connectionId: string): void {
  const prefix = `${connectionId}:`
  cancelPrefetch()
  bumpConnectionEpoch(connectionId)
  invalidateConnectionMetadata(connectionId)
  for (const key of [...loadingNodes.value]) {
    if (key.startsWith(prefix)) loadingNodes.value.delete(key)
  }
  collapseTailPx.value = 0
  delete connectionStates.value[connectionId]
  delete connectionTests.value[connectionId]
  catalog.dropConnection(connectionId)
  dropConnectionCaches(connectionId)
  expandedConnections.value.delete(connectionId)
  for (const key of category.value.keys()) {
    if (key.startsWith(prefix)) category.value.delete(key)
  }
  for (const key of [...expandedSchemas.value]) {
    if (key.startsWith(prefix)) expandedSchemas.value.delete(key)
  }
  for (const key of [...expandedTables.value]) {
    if (key.startsWith(prefix)) expandedTables.value.delete(key)
  }
  // Child keys carry the id prefix; the connection row's own key is
  // the bare id — both die with the connection.
  if (
    selectedNode.value &&
    (selectedNode.value.key.startsWith(prefix) || selectedNode.value.key === connectionId ||
      ('connectionId' in selectedNode.value && selectedNode.value.connectionId === connectionId))
  ) {
    selectedNode.value = null
  }
  // The watcher would persist on the next change anyway; writing now
  // keeps the storage from outliving the connection past an
  // uneventful close.
  persistExpansion()
}

async function confirmDeleteConnection(): Promise<void> {
  const target = deletingConnection.value
  deletingConnection.value = null
  if (!target) return
  try {
    await deleteConnection(target.id)
    workspace.closeConnectionWorkspace(target.id)
    dropConnectionState(target.id)
    await loadConnections()
  } catch (error) {
    loadToast.value = errorMessage(error)
  }
}

// --- table context menu: open data / inspect (the dock) / copy name /
// refresh ---
const tableMenu = ref<{
  connectionId: string
  schema: string
  table: string
  kind: TableName['kind']
} | null>(null)

function onTableContext(
  connectionId: string,
  schemaName: string,
  tableName: string,
): void {
  // The highlight follows the menu: right-click selects the row it targets.
  selectNode({
    level: 'table',
    key: tableKey(connectionId, schemaName, tableName),
    connectionId,
    schema: schemaName,
    table: tableName,
  })
  // The kind rides along — views drop the structure-editor entry (the
  // editor has nothing to say to a view); the row rendered from the
  // loaded list, so the lookup always answers.
  const kind =
    catalog.tablesBySchema[schemaKey(connectionId, schemaName)]?.find(
      (table) => table.name === tableName,
    )?.kind ?? 'table'
  tableMenu.value = { connectionId, schema: schemaName, table: tableName, kind }
}

function openTableFromMenu(): void {
  const menu = tableMenu.value
  if (!menu) return
  openTableFromTree(menu.connectionId, menu.schema, menu.table)
  tableMenu.value = null
}

function copyTableFromMenu(): void {
  const menu = tableMenu.value
  if (menu) copyText(menu.table)
  tableMenu.value = null
}

/** Refresh re-pulls this table's columns and foreign keys. The old
 *  lists hold the rows until the fresh ones land — no blank-then-
 *  refill flicker — and a failure keeps the old lists and announces
 *  through the toast. */
async function refreshTableFromMenu(): Promise<void> {
  const menu = tableMenu.value
  tableMenu.value = null
  if (!menu) return
  const key = tableKey(menu.connectionId, menu.schema, menu.table)
  const epoch = currentConnectionEpoch(menu.connectionId)
  sectionsByTable.value.delete(sectionKey(menu.connectionId, menu.schema, menu.table))
  invalidateColumns(menu.connectionId, menu.schema, menu.table)
  invalidateForeignKeys(menu.connectionId, menu.schema, menu.table)
  loadingNodes.value.add(key)
  try {
    const [columns, foreignKeys] = await Promise.all([
      fetchColumns(menu.connectionId, menu.schema, menu.table),
      fetchForeignKeys(menu.connectionId, menu.schema, menu.table),
    ])
    if (currentConnectionEpoch(menu.connectionId) !== epoch) return
    columnsByTable.value[key] = columns
    foreignKeysByTable.value[key] = foreignKeys
    // Same close-on-empty rule as the schema level.
    if (columns.length === 0) expandedTables.value.delete(key)
  } catch (error) {
    if (currentConnectionEpoch(menu.connectionId) !== epoch) return
    loadToast.value = errorMessage(error)
  } finally {
    loadingNodes.value.delete(key)
  }
}

// --- column menu: copy name ---
const columnMenu = ref<{
  connectionId: string
  schema: string
  table: string
  column: string
} | null>(null)

function onColumnContext(
  connectionId: string,
  schemaName: string,
  tableName: string,
  columnName: string,
): void {
  selectNode({
    level: 'column',
    key: columnKey(connectionId, schemaName, tableName, columnName),
    connectionId,
    schema: schemaName,
    table: tableName,
  })
  columnMenu.value = { connectionId, schema: schemaName, table: tableName, column: columnName }
}

function copyColumnFromMenu(): void {
  const menu = columnMenu.value
  if (menu) copyText(menu.column)
  columnMenu.value = null
}

function designTableFromMenu(): void {
  const menu = tableMenu.value
  if (!menu) return
  workspace.openStructure(menu.connectionId, menu.schema, menu.table)
  tableMenu.value = null
}

function inspectTableFromMenu(): void {
  const menu = tableMenu.value
  if (!menu) return
  emit('inspect-table', {
    connectionId: menu.connectionId,
    schema: menu.schema,
    table: menu.table,
  })
  tableMenu.value = null
}

// --- table export (object level: the whole table, no filter). The
// menu entry opens the export window directly — format and options
// live in the window. ---
const tableExportWizard = ref<{ connectionId: string; schema: string; table: string } | null>(null)

function openExportFromMenu(): void {
  const menu = tableMenu.value
  if (!menu) return
  tableExportWizard.value = {
    connectionId: menu.connectionId,
    schema: menu.schema,
    table: menu.table,
  }
  tableMenu.value = null
}
</script>

<template>
  <div
    class="flex h-full flex-col"
    @pointerdown.capture="keyboardFocus = false"
    @keydown.tab.capture="keyboardFocus = true"
  >
    <SchemaTreeToolbar
      ref="toolbar"
      v-model:query="query"
      :counter="queryActive ? `${walkIndex}/${walkRows.length}` : undefined"
      :create-title="t('connections.new')"
      :sidebar-open="workspace.sidebarOpen"
      @search-keydown="onSearchKeydown"
      @search-clear="onSearchClear"
      @create-connection="emit('create-connection')"
      @toggle-sidebar="workspace.toggleSidebar()"
    />

    <!-- Body states pin above the scroll area: they describe the tree
         as a whole, and the virtual window assumes the scroll box
         holds rows only. -->
    <p v-if="loadingConnections" class="shrink-0 px-2 py-1 text-3xs text-muted-foreground">
      {{ t('schemaTree.loading') }}
    </p>
    <!-- The banner covers the one fatal case: the connection list
         itself failed, leaving no tree to show. Per-node fetch
         failures announce as toasts instead. -->
    <p v-if="loadError" class="shrink-0 px-2 py-1 text-3xs text-error-text">{{ loadError }}</p>
    <!-- the filtered render came up empty: say so instead of a
         silent blank tree (but not over the no-connections hint) -->
    <p
      v-if="queryActive && walkRows.length === 0 && connections.length > 0"
      aria-live="polite"
      class="shrink-0 px-2 py-1 text-3xs text-muted-foreground"
    >
      {{ t('schemaTree.noMatches') }}
    </p>
    <div v-if="connections.length === 0" class="shrink-0 px-2 py-2">
      <p class="text-3xs text-muted-foreground">{{ t('schemaTree.empty') }}</p>
      <button
        class="mt-1 cursor-pointer text-3xs text-primary hover:underline"
        @click="emit('create-connection')"
      >
        {{ t('connections.new') }}
      </button>
    </div>

    <!-- Focus lives on the container (aria-activedescendant names the
         cursor row): rows retire from the DOM on every scroll, so
         focus must not be a row property. -->
    <div
      ref="treeScroll"
      role="tree"
      :style="{ '--tree-gap': TREE_GAP_REM + 'rem' }"
      class="relative isolate flex-1 overflow-auto text-tree tabular-nums outline-none"
      tabindex="0"
      :data-keyboard="keyboardFocus"
      :aria-activedescendant="activeRowId"
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
      @contextmenu="onTreeContext"
      @keydown="onTreeKeydown"
      @mousedown="onTreeMousedown"
      @blur="hideColumnDetails"
      @scroll.passive="onTreeScroll"
      @mousemove.passive="onTreeHoverMove"
      @mouseleave="onTreeHoverLeave"
    >
      <!-- Keep the inset inside the scrollport rather than on the scroller itself:
           in Chromium/WebView2, padding-top on the scroll container insets
           sticky top: 0 by that padding, leaving a gap below the search
           bar. -->
      <div role="none" class="py-(--tree-gap) pr-1">
        <!-- The spacer owns the scroll height; the window mounts the visible
             rows plus any scrolled-out pinned ancestors. Non-pinnable rows sit
             at their computed offsets; connection, schema and table rows render inside
             subtree-spanning wrappers with position: sticky. -->
        <div role="none" class="relative" :style="{ height: totalSizePx + 'px' }">
          <template v-for="{ row, index, stuck } in mountedRows" :key="dataRowKey(row.level, row.key)">
            <!-- connection root: type icon in a status tone (spinner while
                 loading) + name + readonly badge -->
            <div
              v-if="row.level === 'connection'"
              role="none"
              class="pointer-events-none absolute"
              :style="pinWrapperStyle(row, index)"
            >
              <div
                role="treeitem"
                :id="dataRowKey(row.level, row.key)"
                :aria-level="row.depth + 1"
                :style="stickyRowStyle(row)"
                class="tree-pin-row pointer-events-auto sticky flex items-center gap-(--tree-gap) px-0.5 text-left group cursor-pointer"
                :class="rowPinClass(stuck)"
                :aria-expanded="expandedConnections.has(row.key) || connectionHasHits(row.connectionId)"
                :aria-selected="isSelectedNode('connection', row.key)"
                :title="connectionTitle(row.meta)"
                @click="selectNode(row)"
                @dblclick="toggleConnectionRow(row)"
                @contextmenu.prevent="onRowContext(row, $event)"
              >
                <!-- double-click is stopped as well: a rapid chevron
                     double-click must not bubble to the row's open gesture -->
                <span
                  class="relative -m-0.5 flex size-5 shrink-0 cursor-pointer items-center justify-center before:pointer-events-none before:absolute before:inset-0.5 before:rounded hover:before:bg-foreground/5"
                  :class="queryActive ? 'pointer-events-none' : ''"
                  @click.stop="toggleConnectionRow(row)"
                  @dblclick.stop
                >
                  <ChevronRight
                    class="size-3 shrink-0 text-muted-foreground transition-transform group-hover:text-foreground"
                    :class="expandedConnections.has(row.key) ? 'rotate-90' : ''"
                  />
                </span>
                <Loader2
                  v-if="connectionStates[row.key]?.status === 'loading'"
                  class="size-3.75 shrink-0 animate-spin text-muted-foreground"
                />
                <UiDriverIcon v-else class="size-3.75" :driver="row.meta.driver" :state="driverIconState(row.key)" />
                <span
                  class="truncate"
                  :class="connectionOutsideScope(row.key) ? 'text-muted-foreground' : 'font-semibold'"
                >{{ row.meta.name }}</span>
                <span class="truncate text-2xs text-muted-foreground">
                  {{ row.meta.driver === 'mysql' ? 'MySQL' : row.meta.driver }}
                </span>
                <span
                  v-if="row.meta.readonly"
                  class="shrink-0 rounded-full bg-warning/12 px-1.5 py-px text-3xs font-medium text-warning-text"
                >
                  {{ t('connections.readonly') }}
                </span>
                <span
                  v-if="connectionTests[row.key]"
                  class="shrink-0 rounded-full px-1.5 py-px text-3xs font-medium"
                  :class="probePillTone(connectionTests[row.key])"
                >
                  {{ connectionTests[row.key].text }}
                </span>
              </div>
            </div>

            <!-- schema row -->
            <div
              v-else-if="row.level === 'schema'"
              role="none"
              class="pointer-events-none absolute"
              :style="pinWrapperStyle(row, index)"
            >
              <div
                role="treeitem"
                :id="dataRowKey(row.level, row.key)"
                :aria-level="row.depth + 1"
                :style="stickyRowStyle(row)"
                class="tree-pin-row pointer-events-auto sticky z-10 flex items-center gap-(--tree-gap) px-0.5 text-left group cursor-pointer"
                :class="rowPinClass(stuck)"
                :aria-expanded="schemaRenderOpen(row.connectionId, row.schema)"
                :aria-selected="isSelectedNode('schema', row.key)"
                @click="selectNode(row)"
                @dblclick="toggleSchema(row.connectionId, row.schema)"
                @contextmenu.prevent="onRowContext(row, $event)"
              >
                <span
                  v-if="schemaHasChildren(row.connectionId, row.schema)"
                  class="relative -m-0.5 flex size-5 shrink-0 cursor-pointer items-center justify-center before:pointer-events-none before:absolute before:inset-0.5 before:rounded hover:before:bg-foreground/5"
                  :class="queryActive ? 'pointer-events-none' : ''"
                  @click.stop="toggleSchema(row.connectionId, row.schema)"
                  @dblclick.stop
                >
                  <ChevronRight
                    class="size-3 shrink-0 text-muted-foreground transition-transform group-hover:text-foreground"
                    :class="schemaRenderOpen(row.connectionId, row.schema) ? 'rotate-90' : ''"
                  />
                </span>
                <!-- known-empty keeps the slot for the shared row grid:
                     no glyph reads as "nothing below" -->
                <span v-else class="size-4 shrink-0"></span>
                <Loader2
                  v-if="loadingNodes.has(row.key)"
                  class="size-3.75 shrink-0 animate-spin text-muted-foreground"
                />
                <Database v-else class="size-3.75 shrink-0 fill-current/15" :class="schemaIconTone(row.key)" />
                <span
                  class="truncate"
                  :title="row.schema"
                  :class="isSystemSchema(row.schema) ? 'text-muted-foreground' : 'font-medium'"
                >
                  <span
                    v-for="(part, pi) in nameParts(row.schema, highlightPattern)"
                    :key="pi"
                    :class="part.hit ? 'search-hit' : ''"
                  >{{ part.text }}</span>
                </span>
              </div>
            </div>

            <div
              v-else-if="row.level === 'category' || row.level === 'sections'"
              :aria-busy="row.level === 'sections' && row.kind !== 'fields' && row.state?.loading"
              :id="dataRowKey(row.level, row.key)"
              role="treeitem"
              :aria-level="row.depth + 1"
              :aria-expanded="row.disabled ? undefined : row.open"
              :aria-disabled="row.disabled"
              :aria-selected="isSelectedNode(row.level, row.key)"
              :title="row.kind ? t(row.label) : t(row.label) + ' · ' + t('editorMenu.planned')"
              :style="rowStyle(index)"
              class="absolute flex items-center gap-(--tree-gap) px-0.5 text-left text-muted-foreground aria-selected:bg-accent"
              :class="row.disabled ? 'opacity-50' : queryActive ? '' : 'cursor-pointer hover:bg-foreground/5'"
              @click="!row.disabled && !queryActive && selectNode(row)"
              @dblclick="chooseSection(row)"
            >
              <span
                v-if="!row.disabled"
                class="relative -m-0.5 flex size-5 shrink-0 items-center justify-center before:pointer-events-none before:absolute before:inset-0.5 before:rounded hover:before:bg-foreground/5"
                :class="queryActive ? 'pointer-events-none' : 'cursor-pointer'"
                @click.stop="chooseSection(row)"
                @dblclick.stop
              >
                <ChevronRight class="size-3 transition-transform" :class="{ 'rotate-90': row.open }" />
              </span>
              <span v-else class="size-4 shrink-0" />
              <component
                :is="row.icon"
                class="size-3.75 shrink-0"
                :class="!row.disabled && iconTone(row.icon, row.level === 'sections' ? row.kind : undefined)"
              />
              <span class="truncate">{{ t(row.label) }}</span>
            </div>

            <!-- table row -->
            <div
              v-else-if="row.level === 'table'"
              role="none"
              class="pointer-events-none absolute"
              :style="pinWrapperStyle(row, index)"
            >
              <div
                role="treeitem"
                :id="dataRowKey(row.level, row.key)"
                :aria-level="row.depth + 1"
                :style="stickyRowStyle(row)"
                class="tree-pin-row pointer-events-auto sticky flex items-center gap-(--tree-gap) px-0.5 text-left group cursor-pointer aria-[current=page]:text-(--label-accent)"
                :class="rowPinClass(stuck)"
                :aria-expanded="!queryActive && expandedTables.has(row.key)"
                :aria-current="row.key === activeTableKey ? 'page' : undefined"
                :aria-selected="isSelectedNode('table', row.key)"
                :draggable="isRelationsScope()"
                @click="selectNode(row)"
                @dblclick="openTableFromTree(row.connectionId, row.schema, row.table)"
                @contextmenu.prevent="onRowContext(row, $event)"
                @dragstart="onRowDragStart($event, row)"
              >
                <!-- sole expansion trigger: keeps single-click free for
                     selection and double-click for opening data -->
                <span
                  v-if="tableHasChildren(row.connectionId, row.schema, row.table)"
                  class="relative -m-0.5 flex size-5 shrink-0 cursor-pointer items-center justify-center before:pointer-events-none before:absolute before:inset-0.5 before:rounded hover:before:bg-foreground/5"
                  :class="queryActive ? 'pointer-events-none' : ''"
                  @click.stop="toggleTable(row.connectionId, row.schema, row.table)"
                  @dblclick.stop
                >
                  <ChevronRight
                    class="size-3 text-muted-foreground transition-transform group-hover:text-foreground"
                    :class="{
                      'rotate-90': !queryActive && expandedTables.has(row.key),
                      'opacity-0': queryActive,
                      'opacity-0 group-hover:opacity-100': !queryActive && !expandedTables.has(row.key) &&
                        !(keyboardFocus && isSelectedNode('table', row.key)),
                    }"
                  />
                </span>
                <span v-else class="size-4 shrink-0"></span>
                <Loader2
                  v-if="loadingNodes.has(row.key)"
                  class="size-3.75 shrink-0 animate-spin text-muted-foreground"
                />
                <ScanEye v-else-if="row.meta.kind === 'view'" class="size-3.75 shrink-0 text-(--icon-view)" />
                <TableIcon v-else class="size-3.75 shrink-0 text-(--icon-table) fill-current/14" />
                <span class="truncate" :title="row.table">
                  <span
                    v-for="(part, pi) in nameParts(row.table, highlightPattern)"
                    :key="pi"
                    :class="part.hit ? 'search-hit' : ''"
                  >{{ part.text }}</span>
                </span>
                <!-- passive marker: this table is on the ER canvas -->
                <span
                  v-if="isTableShown(row.connectionId, row.schema, row.table)"
                  class="size-1.5 shrink-0 rounded-full bg-primary"
                />
                <button
                  type="button"
                  tabindex="-1"
                  class="ml-auto flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                  :title="t('connections.actions')"
                  :aria-label="`${row.table} · ${t('connections.actions')}`"
                  aria-haspopup="menu"
                  @dblclick.stop
                  @click.stop="onRowContext(row, $event)"
                >
                  <Ellipsis class="size-3.5" />
                </button>
              </div>
            </div>

            <div
              v-else-if="row.level === 'status'"
              :id="dataRowKey(row.level, row.key)"
              :style="rowStyle(index)"
              class="absolute flex items-center gap-(--tree-gap) px-0.5 text-2xs text-muted-foreground"
              role="status"
            >
              <span class="h-full w-4 shrink-0 border-r border-border/65" aria-hidden="true" />
              <template v-if="row.state.loading">
                <Loader2 class="size-3.75 shrink-0 animate-spin" />{{ t('schemaTree.loading') }}
              </template>
              <template v-else>
                <span class="size-3.75 shrink-0" aria-hidden="true" />
                <span class="truncate text-error-text" :title="row.state.error">{{ row.state.error }}</span>
                <button
                  v-if="!row.state.denied"
                  type="button"
                  class="shrink-0 cursor-pointer rounded text-muted-foreground hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
                  :title="t('tableMenu.refresh')"
                  @mousedown.stop
                  @focus="selectNode(row)"
                  @keydown.enter.stop
                  @keydown.space.stop
                  @keydown.left.stop
                  @keydown.right.stop
                  @keydown.esc.stop="treeScroll?.focus()"
                  @keydown.up="treeScroll?.focus()"
                  @keydown.down="treeScroll?.focus()"
                  @click="treeScroll?.focus({ preventScroll: true }); loadSections(row.connectionId, row.schema, row.table)"
                ><RotateCw class="size-3.5" /></button>
              </template>
            </div>
            <div
              v-else-if="row.level === 'member'"
              :aria-describedby="columnDetails?.row.key === row.key ? detailsId : undefined"
              role="treeitem"
              :id="dataRowKey(row.level, row.key)"
              :aria-level="row.depth + 1"
              :style="rowStyle(index)"
              :aria-selected="isSelectedNode(row.level, row.key)"
              class="absolute flex cursor-pointer items-center gap-(--tree-gap) rounded-r px-0.5 aria-selected:bg-accent hover:bg-foreground/5"
              @click="selectNode(row)"
            >
              <span class="h-full w-4 shrink-0 border-r border-border/65" aria-hidden="true" />
              <component
                :is="row.icon"
                class="size-3.75 shrink-0"
                :class="iconTone(row.icon)"
              />
              <span class="truncate">{{ row.name }}</span>
            </div>
            <!-- Column type and key membership are independent. -->
            <div
              v-else
              role="treeitem"
              :id="dataRowKey(row.level, row.key)"
              :aria-level="row.depth + 1"
              :style="rowStyle(index)"
              class="absolute flex items-center gap-(--tree-gap) rounded-r px-0.5 text-left group cursor-pointer"
              :class="isSelectedNode('column', row.key) ? 'bg-accent/80' : 'hover:bg-foreground/5'"
              :aria-selected="isSelectedNode('column', row.key)"
              :aria-describedby="columnDetails?.row.key === row.key ? detailsId : undefined"
              :draggable="isRelationsScope()"
              @click="selectNode(row)"
              @contextmenu.prevent="onRowContext(row, $event)"
              @dragstart="onRowDragStart($event, row)"
            >
              <span class="h-full w-4 shrink-0 border-r border-border/65" aria-hidden="true" />
              <span class="flex size-3.75 shrink-0 items-center justify-center">
                <UiColumnTypeIcon class="max-h-full max-w-full" :type="row.meta.type" />
              </span>
              <span class="truncate" :title="row.meta.name">{{ row.meta.name }}</span>
              <KeyRound v-if="row.meta.is_primary" class="size-3.5 shrink-0 text-(--icon-db)" aria-label="PK" />
              <Link2
                v-if="foreignKeyOf(tableKey(row.connectionId, row.schema, row.table), row.meta.name)"
                class="size-3.5 shrink-0 text-primary"
                aria-label="FK"
              />
              <span
                v-if="isColumnInWorkingSet(row.connectionId, row.schema, row.table, row.meta.name)"
                class="size-1.5 shrink-0 rounded-full bg-primary"
              />
            </div>
          </template>
        </div>
      </div>
    </div>
    <UiColumnDetails
      v-if="columnDetails?.row.level === 'column'"
      :details-id="detailsId"
      :anchor="columnDetails.anchor"
      :column="columnDetails.row.meta"
      :column-references="columnReferences"
      @enter="cancelDetailsTimer"
      @close="hideColumnDetails"
    />
    <UiDetailsPopover
      v-else-if="columnDetails"
      :details-id="detailsId"
      :anchor="columnDetails.anchor"
      @enter="cancelDetailsTimer"
      @close="hideColumnDetails"
    >
      <strong class="font-semibold">{{ columnDetails.row.name }}</strong>
      <pre class="whitespace-pre-wrap font-mono text-muted-foreground">{{ columnDetails.row.detail() }}</pre>
    </UiDetailsPopover>
    <!-- the tree's context menus: the row handlers record the target
         and the pointer, the content branches on it, and the shell
         anchors the card down-right from the point -->
    <UiPopoverMenu
      :open="!!(schemaMenu || connectionMenu || tableMenu || columnMenu)"
      :x="treeMenuPoint?.x ?? 0"
      :y="treeMenuPoint?.y ?? 0"
      :focus-return="treeScroll"
      @close="closeTreeMenu"
    >
      <template v-if="schemaMenu">
        <DropdownMenuItem as-child @select="newQueryFromSchemaMenu">
          <UiPopoverItem>
            <SquareCode class="size-2.5 shrink-0" />
            {{ t('workspace.newQuery') }}
          </UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuItem as-child @select="copySchemaFromMenu">
          <UiPopoverItem>
            <Copy class="size-2.5 shrink-0" />
            {{ t('schemaMenu.copyName') }}
          </UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuItem as-child @select="refreshSchemaFromMenu">
          <UiPopoverItem>
            <RotateCw class="size-2.5 shrink-0" />
            {{ t('schemaMenu.refresh') }}
          </UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuItem as-child disabled>
          <UiPopoverItem disabled>
            <Unplug class="size-2.5 shrink-0" />
            {{ t('schemaMenu.close') }}
          </UiPopoverItem>
        </DropdownMenuItem>
      </template>
      <template v-else-if="connectionMenu">
        <DropdownMenuItem
          v-if="isConnectionOpened(connectionMenu.connection.id)"
          as-child
          @select="closeConnectionFromMenu"
        >
          <UiPopoverItem>
            <Unplug class="size-2.5 shrink-0" />
            {{ t('connections.close') }}
          </UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuItem v-else as-child @select="openConnectionFromMenu">
          <UiPopoverItem>
            <PlugZap class="size-2.5 shrink-0" />
            {{ t('connections.open') }}
          </UiPopoverItem>
        </DropdownMenuItem>
        <div class="mx-1.5 my-0.5 border-t border-border" />
        <DropdownMenuItem as-child @select="newQueryFromConnectionMenu">
          <UiPopoverItem>
            <SquareCode class="size-2.5 shrink-0" />
            {{ t('workspace.newQuery') }}
          </UiPopoverItem>
        </DropdownMenuItem>
        <div class="mx-1.5 my-0.5 border-t border-border" />
        <DropdownMenuItem as-child @select="editConnectionFromMenu">
          <UiPopoverItem>
            <Pencil class="size-2.5 shrink-0" />
            {{ t('connections.edit') }}
          </UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuItem as-child @select="testConnectionFromMenu">
          <UiPopoverItem>
            <Plug class="size-2.5 shrink-0" />
            {{ t('connections.test') }}
          </UiPopoverItem>
        </DropdownMenuItem>
        <template v-if="isConnectionOpened(connectionMenu.connection.id)">
          <div class="mx-1.5 my-0.5 border-t border-border" />
          <DropdownMenuItem as-child @select="refreshConnectionFromMenu">
            <UiPopoverItem>
              <RotateCw class="size-2.5 shrink-0" />
              {{ t('connections.refresh') }}
            </UiPopoverItem>
          </DropdownMenuItem>
        </template>
        <div class="mx-1.5 my-0.5 border-t border-border" />
        <DropdownMenuItem as-child @select="askDeleteConnection">
          <UiPopoverItem danger>
            <Trash2 class="size-2.5 shrink-0" />
            {{ t('connections.remove') }}
          </UiPopoverItem>
        </DropdownMenuItem>
      </template>
      <template v-else-if="tableMenu">
        <DropdownMenuItem as-child @select="openTableFromMenu">
          <UiPopoverItem>
            <TableIcon class="size-2.5 shrink-0" />
            {{ t('tableMenu.openData') }}
          </UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuItem
          v-if="tableMenu.kind !== 'view'"
          as-child
          @select="designTableFromMenu"
        >
          <UiPopoverItem>
            <PencilRuler class="size-2.5 shrink-0" />
            {{ t('tableMenu.designTable') }}
          </UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuItem as-child @select="inspectTableFromMenu">
          <UiPopoverItem>
            <FileText class="size-2.5 shrink-0" />
            {{ t('tableMenu.viewDdl') }}
          </UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuItem as-child @select="openExportFromMenu">
          <UiPopoverItem>
            <FileOutput class="size-2.5 shrink-0" />
            {{ t('tableMenu.export') }}
          </UiPopoverItem>
        </DropdownMenuItem>
        <div class="mx-1.5 my-0.5 border-t border-border" />
        <DropdownMenuItem as-child @select="copyTableFromMenu">
          <UiPopoverItem>
            <Copy class="size-2.5 shrink-0" />
            {{ t('tableMenu.copyName') }}
          </UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuItem as-child @select="refreshTableFromMenu">
          <UiPopoverItem>
            <RotateCw class="size-2.5 shrink-0" />
            {{ t('tableMenu.refresh') }}
          </UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuItem as-child disabled>
          <UiPopoverItem disabled>
            <Star class="size-2.5 shrink-0" />
            {{ t('rail.favorites') }}
          </UiPopoverItem>
        </DropdownMenuItem>
      </template>
      <template v-else-if="columnMenu">
        <DropdownMenuItem as-child @select="copyColumnFromMenu">
          <UiPopoverItem>
            <Copy class="size-2.5 shrink-0" />
            {{ t('columnMenu.copyName') }}
          </UiPopoverItem>
        </DropdownMenuItem>
      </template>
    </UiPopoverMenu>

    <!-- close confirmation: closing drops open tabs belonging to the
         connection -->
    <UiDialog
      v-if="closingConnection"
      :title="t('connections.closeTitle', { name: closingConnection.name })"
      :dismissable="!closingAtRisk"
      @close="closingConnection = null"
    >
      <div class="space-y-3">
        <TabCloseDetails v-if="closingAtRisk" :ids="closingIds" />
        <p v-else class="text-xs">{{ t('connections.closeTabsBody') }}</p>
      </div>
      <template #footer>
        <UiButton variant="default" @click="closingConnection = null">
          {{ t('connections.cancel') }}
        </UiButton>
        <UiButton
          :variant="closingAtRisk ? 'danger' : 'primary'"
          @click="confirmCloseConnection"
        >
          {{
            closingAtRisk
              ? t('workspace.closeConfirmDiscard')
              : t('connections.close')
          }}
        </UiButton>
      </template>
    </UiDialog>

    <!-- delete confirmation: removal cascades to relation data -->
    <UiDialog
      v-if="deletingConnection"
      :title="t('connections.deleteTitle', { name: deletingConnection.name })"
      @close="deletingConnection = null"
    >
      <p class="text-xs text-muted-foreground">{{ t('connections.deleteWarning') }}</p>
      <template #footer>
        <UiButton variant="default" @click="deletingConnection = null">
          {{ t('connections.cancel') }}
        </UiButton>
        <UiButton variant="danger" @click="confirmDeleteConnection">
          {{ t('connections.remove') }}
        </UiButton>
      </template>
    </UiDialog>

    <UiToast v-if="loadToast" :message="loadToast" @close="loadToast = ''" />

    <!-- table export (object level: the whole table) -->
    <ExportWindow
      v-if="tableExportWizard"
      :connection-id="tableExportWizard.connectionId"
      :schema="tableExportWizard.schema"
      :table="tableExportWizard.table"
      @close="tableExportWizard = null"
    />
  </div>
</template>

<style scoped>
[role='tree'] {
  --tree-indent: 0.625rem;
  --tree-surface: color-mix(in srgb, var(--card) 70%, var(--background));
  background: var(--tree-surface);
}

/* Extend the row tint into the gutters without painting the center twice. */
[role='treeitem']:is(:hover, [aria-selected='true'], [aria-current='page']) {
  border-radius: 0;
}

[role='treeitem']:is(.tree-pin-row, :hover, [aria-selected='true'], [aria-current='page']) {
  &::before,
  &::after {
    content: '';
    position: absolute;
    pointer-events: none;
    inset-block: 0;
    background-color: inherit;
  }

  &::before {
    right: 100%;
    width: var(--row-indent);
  }

  &::after {
    left: 100%;
    width: 0.25rem;
  }
}

/* Keep the menu slot in the row even while its icon is hidden. */
@media (hover: hover) {
  [role='treeitem']:not(:hover, :focus-within) > button[aria-haspopup='menu'] {
    opacity: 0;
  }

  [role='tree'][data-keyboard='true']:focus-visible [aria-selected='true'] > button[aria-haspopup='menu'] {
    opacity: 1;
  }
}

[role='tree'][data-keyboard='true']:focus-visible [aria-selected='true'] {
  outline: 1px solid var(--ring);
  outline-offset: -1px;
}

.dark [role='tree'] {
  --tree-surface: var(--background);
}

/* Pinnable rows keep an opaque shell-composited background at all times so
   rows sliding beneath them never bleed through during compositor-driven
   sticky transitions or on hover. */
.tree-pin-row {
  background: var(--tree-surface);
}

.tree-pin-row:hover,
.tree-pin-row[aria-current='page'] {
  background: color-mix(in oklab, var(--foreground) 5%, var(--tree-surface));
}

.tree-pin-row[aria-selected='true']:not([aria-current='page']) {
  background: color-mix(in oklab, var(--accent) 80%, var(--tree-surface));
}
</style>
