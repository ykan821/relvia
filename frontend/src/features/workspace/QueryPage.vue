<script setup lang="ts">
/**
 * One open SQL editor: execution context (connection + schema), the
 * CodeMirror editor, and the result panel with its run history. The
 * editor text lives in component state (KeepAlive caches it); runs go
 * through useQueryExecution one statement at a time.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Play, PlaySquare } from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import UiResizeHandle from '@/components/ui/UiResizeHandle.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { listConnections, type ConnConfig } from '@/api/connection'
import { fetchSchemas, fetchTables, type Schema } from '@/api/metadata'
import { useWorkspaceStore, type QueryTab as QueryTabInfo } from '@/stores/workspace'
import SqlEditor from '@/components/sql/SqlEditor.vue'
import QueryResultPanel from './QueryResultPanel.vue'
import { useQueryExecution } from './useQueryExecution'
import { splitStatements } from '@/components/sql/statementSplitter'
import { showPlannedNotice } from '@/lib/plannedNotice'
import { useRiskGuard } from '@/lib/riskGuard'

const props = defineProps<{ tab: QueryTabInfo }>()

const editor = ref<InstanceType<typeof SqlEditor> | null>(null)

const { t } = useI18n()
const workspace = useWorkspaceStore()

// A history-panel reopen seeds the editor with its statement; typed
// content after that lives here (KeepAlive), never back in the tab.
const text = ref(props.tab.initialSql ?? '')
const connections = ref<ConnConfig[]>([])
const schemas = ref<Schema[]>([])
/** Table-name supply for completion; columns stay out (one request per
 *  table is too heavy — column completion is a later enhancement). */
const tableNames = ref<string[]>([])

const connectionOptions = computed(() =>
  connections.value.map((connection) => ({ value: connection.id, label: connection.name })),
)
const schemaOptions = computed(() =>
  schemas.value.map((schema) => ({ value: schema.name, label: schema.name })),
)
const schemaSupply = computed(() =>
  Object.fromEntries(tableNames.value.map((name) => [name, []])),
)

// Async loads stamp the generation they started in; a context switch
// invalidates late arrivals.
let generation = 0

async function loadContext(): Promise<void> {
  const stamp = ++generation
  const [connectionList] = await Promise.all([listConnections().catch(() => [] as ConnConfig[])])
  if (stamp !== generation) return
  connections.value = connectionList
  const schemaList = await fetchSchemas(props.tab.connectionId).catch(() => [] as Schema[])
  if (stamp !== generation) return
  schemas.value = schemaList
  if (!schemaList.some((schema) => schema.name === props.tab.schema)) {
    const fallback = schemaList[0]?.name ?? props.tab.schema
    workspace.setQueryContext(props.tab.id, props.tab.connectionId, fallback)
  }
  await loadTables()
}

async function loadTables(): Promise<void> {
  const stamp = ++generation
  const tables = await fetchTables(props.tab.connectionId, props.tab.schema).catch(() => [])
  if (stamp !== generation) return
  tableNames.value = tables.map((table) => table.name)
}

function onConnectionChange(connectionId: string): void {
  if (connectionId === props.tab.connectionId) return
  const database = connections.value.find((entry) => entry.id === connectionId)?.database ?? ''
  workspace.setQueryContext(props.tab.id, connectionId, database)
  schemas.value = []
  tableNames.value = []
  void loadContext()
}

function onSchemaChange(schema: string): void {
  if (schema === props.tab.schema) return
  workspace.setQueryContext(props.tab.id, props.tab.connectionId, schema)
  tableNames.value = []
  void loadTables()
}

const { latest, running, history, run, runAll, cancel, removeEntry } = useQueryExecution(
  () => ({ connectionId: props.tab.connectionId, schema: props.tab.schema }),
)

// A new run invalidates the focused-cell mirror in the value editor —
// the projected cell belongs to a result set about to disappear.
watch(running, (busy) => {
  if (busy) workspace.previewCell = null
})
// The run state feeds the tab-strip busy sweep.
useRiskGuard(
  props.tab.id,
  () => running.value,
  () => 0,
)

const selectedId = ref('')

watch(latest, (entry) => {
  if (entry) selectedId.value = entry.id
})

function onRun(statement: string): void {
  workspace.pushQueryHistory(statement, props.tab.connectionId, props.tab.schema)
  void run(statement)
}

/** Toolbar Run: the editor's current statement (selection or cursor),
 *  falling back to everything when the cursor sits in a gap. */
function onRunCurrent(): void {
  const statement = editor.value?.currentStatement()
  if (statement) onRun(statement)
  else onRunAll()
}

function onRunAll(): void {
  const statements = splitStatements(text.value).map((span) => span.text)
  if (statements.length === 1) {
    onRun(statements[0])
    return
  }
  for (const statement of statements) {
    workspace.pushQueryHistory(statement, props.tab.connectionId, props.tab.schema)
  }
  void runAll(statements)
}

function onRemoveEntry(entryId: string): void {
  removeEntry(entryId, () => (selectedId.value = latest.value?.id ?? ''))
}

// --- editor context menu: implemented entries run, planned ones
// stay listed (dimmed) and surface a short notice on click. ---
const editorMenu = ref<{ x: number; y: number; selectedText: string } | null>(null)

interface MenuEntry {
  key: string
  planned?: boolean
}

const menuEntries: MenuEntry[] = [
  { key: 'runStatement' },
  { key: 'runAll' },
  { key: 'cut' },
  { key: 'copy' },
  { key: 'paste' },
  { key: 'selectAll' },
  { key: 'find' },
  { key: 'toUpperCase', planned: true },
  { key: 'toLowerCase', planned: true },
  { key: 'format', planned: true },
  { key: 'openTable', planned: true },
  { key: 'viewDdl', planned: true },
]

function onEditorMenu(payload: { x: number; y: number; selectedText: string }): void {
  editorMenu.value = payload
}

function onMenuPick(entry: MenuEntry): void {
  editorMenu.value = null
  if (entry.planned) {
    showPlannedNotice()
    return
  }
  if (entry.key === 'runStatement') {
    const statement = editor.value?.currentStatement()
    if (statement) onRun(statement)
    return
  }
  if (entry.key === 'runAll') {
    onRunAll()
    return
  }
  editor.value?.executeCommand(entry.key)
}

// --- editor/results split: the editor leads (flex), results hold the
// dragged height. The value editor overlays the shell's lower edge —
// nothing reflows on dock resizes, and this drag clamp alone senses the
// dock, stopping the divider at its top. Incremental (starts from the
// current height, follows pointer deltas) so a stale height above the
// clamp eases into the limit instead of snapping. ---
const shell = ref<HTMLElement | null>(null)
const resultsHeight = ref(240)
const dragging = ref(false)
let splitStartY = 0
let splitStartHeight = 0

// The value editor covers the shell's bottom strip — the panel must
// keep its divider above the panel's top with a readable strip of grid
// visible, so the floor rises with the panel; the ceiling guards the
// editor.
function clampHeight(next: number, bounds: DOMRect): number {
  const editorInset = workspace.valueEditorOpen ? workspace.valueEditorHeight : 0
  const floor = editorInset + 120
  const ceiling = bounds.height - 160
  return Math.max(0, Math.min(ceiling, Math.max(floor, next)))
}

function onSplitStart(event: MouseEvent): void {
  dragging.value = true
  splitStartY = event.clientY
  splitStartHeight = resultsHeight.value
}

function onSplitMove(event: MouseEvent): void {
  if (!dragging.value || !shell.value) return
  const bounds = shell.value.getBoundingClientRect()
  resultsHeight.value = clampHeight(splitStartHeight + (splitStartY - event.clientY), bounds)
}

// Opening the value editor re-legitimizes the panel once: a panel now
// sitting inside the editor's strip is lifted to the floor so the
// divider starts legal — including the remount case (KeepAlive rebuilds
// run this setup with the editor already open). Resizing an open editor
// stays hands-off — the grid never moves.
watch(
  () => workspace.valueEditorOpen,
  (open) => {
    if (!open) return
    const floor = workspace.valueEditorHeight + 120
    resultsHeight.value = Math.max(resultsHeight.value, floor)
  },
  { immediate: true },
)

// Window shrinks tighten the ceiling without a drag ever running —
// re-clamp the saved height back inside the legal range.
const shellObserver = new ResizeObserver(() => {
  const bounds = shell.value?.getBoundingClientRect()
  if (bounds) resultsHeight.value = clampHeight(resultsHeight.value, bounds)
})

function onSplitEnd(): void {
  dragging.value = false
}

onMounted(() => {
  if (shell.value) shellObserver.observe(shell.value)
  window.addEventListener('mousemove', onSplitMove)
  window.addEventListener('mouseup', onSplitEnd)
})
onBeforeUnmount(() => {
  // Closing after the discard confirm also stops the server-side run.
  if (running.value) void cancel()
  shellObserver.disconnect()
  window.removeEventListener('mousemove', onSplitMove)
  window.removeEventListener('mouseup', onSplitEnd)
})

onMounted(loadContext)
</script>

<template>
  <div ref="shell" class="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
    <!-- execution context -->
    <div class="flex h-(--chrome-row) shrink-0 items-center gap-1 border-b border-border px-2">
      <UiSelect
        :model-value="tab.connectionId"
        :options="connectionOptions"
        variant="ghost"
        fit-content
        @update:model-value="onConnectionChange"
      />
      <span class="text-2xs text-muted-foreground">/</span>
      <UiSelect
        :model-value="tab.schema"
        :options="schemaOptions"
        variant="ghost"
        fit-content
        @update:model-value="onSchemaChange"
      />
      <span class="flex-1" />
      <UiButton size="sm" class="h-(--chrome-control)" :disabled="running || !tab.connectionId || !text.trim()" :title="t('workspace.runAll')" @click="onRunAll">
        <PlaySquare class="size-3" />
      </UiButton>
      <UiButton variant="primary" size="sm" class="h-(--chrome-control)" :disabled="running || !tab.connectionId || !text.trim()" :title="t('workspace.runSelected')" @click="onRunCurrent">
        <Play class="size-3" />
        <span>{{ t('workspace.run') }}</span>
      </UiButton>
    </div>

    <!-- editor -->
    <SqlEditor
      v-model="text"
      :schema-supply="schemaSupply"
      class="min-h-24 flex-1"
      @run="onRun"
      @run-all="onRunAll"
      @context-menu="onEditorMenu"
    />

    <UiResizeHandle direction="row" class="shrink-0" data-split @mousedown.prevent="onSplitStart" />

    <!-- results -->
    <div class="flex shrink-0 flex-col" :style="{ height: resultsHeight + 'px' }">
      <QueryResultPanel
        :entries="history"
        :selected-id="selectedId"
        :running="running"
        @select="selectedId = $event"
        @rerun="onRun"
        @cancel="cancel"
        @remove="onRemoveEntry"
      />
    </div>

    <!-- editor context menu -->
    <UiPopoverMenu
      :open="!!editorMenu"
      :x="editorMenu?.x ?? 0"
      :y="editorMenu?.y ?? 0"
      @close="editorMenu = null"
    >
      <UiPopoverItem
        v-for="entry in menuEntries"
        :key="entry.key"
        :class="entry.planned ? 'cursor-default text-muted-foreground/60' : ''"
        @click="onMenuPick(entry)"
      >
        {{ t(`editorMenu.${entry.key}`) }}
        <span v-if="entry.planned" class="ml-auto shrink-0 text-3xs text-muted-foreground/60">
          {{ t('editorMenu.planned') }}
        </span>
      </UiPopoverItem>
    </UiPopoverMenu>

  </div>
</template>
