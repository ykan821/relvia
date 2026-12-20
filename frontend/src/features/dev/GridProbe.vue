<script setup lang="ts">
/**
 * Dev-only interaction probe (#/dev/grid): a real grid over mock
 * data, with the component's live state (focus / edit session /
 * selection / drag) mirrored beside it and the emitted events logged
 * below. Built to reproduce and verify cell-interaction behavior with
 * real browser events — no jsdom stubs in the loop. The loaded-at
 * stamp at the top answers "is this page running the code I just
 * wrote" before anything else.
 */
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { Star } from 'lucide-vue-next'
import Grid from '@/components/grid/Grid.vue'
import { useGridInstance } from '@/components/grid/controller'
import { cellSet, cellSetAdd, cellSetClone, type CellSet } from '@/components/grid/cellSelection'
import type { ResultColumn } from '@/api/query'

const loadedAt = new Date().toLocaleTimeString()
const grid = useTemplateRef<InstanceType<typeof Grid>>('grid')

// Raw DOM event stream: which mouse/drag events actually reach the
// document and in what order — a consumed mouseup (native text drag)
// or a surprise selectstart shows itself here, one reproduction away.
const RAW_EVENTS = ['mousedown', 'mouseup', 'click', 'dblclick', 'dragstart', 'dragend', 'selectstart'] as const

function describeTarget(target: EventTarget | null): string {
  return target instanceof Element ? target.tagName.toLowerCase() : '?'
}

function onRawEvent(event: Event): void {
  log(`${event.type} · ${describeTarget(event.target)}`)
}

onMounted(() => {
  for (const name of RAW_EVENTS) document.addEventListener(name, onRawEvent, true)
})
onBeforeUnmount(() => {
  for (const name of RAW_EVENTS) document.removeEventListener(name, onRawEvent, true)
})

// Dataset controls: the canvas body's bench needs a grid big enough
// to feel — the 5 × 60 default shows nothing. The first five columns
// keep their semantic types and the NULL/empty/long-text mix; extra
// columns are short text. Past 10,000 rows the array goes lazy (a
// Proxy materializes a row on first read) so million-row sets stay
// usable.
const rowCount = ref(60)
const columnCount = ref(5)
const denseColumns = ref(false)

const SEMANTIC_COLUMNS: ResultColumn[] = [
  { name: 'id', type: 'INT', nullable: false },
  { name: 'name', type: 'VARCHAR', nullable: true },
  { name: 'note', type: 'TEXT', nullable: true },
  { name: 'qty', type: 'INT', nullable: true },
  { name: 'sku', type: 'VARCHAR', nullable: false },
]

const columns = computed<ResultColumn[]>(() => [
  ...SEMANTIC_COLUMNS.slice(0, Math.min(5, Math.max(1, columnCount.value))),
  ...Array.from({ length: Math.max(0, columnCount.value - 5) }, (_, i) => ({
    name: 'c' + (i + 5),
    type: i % 3 === 0 ? 'INT' : 'VARCHAR',
    nullable: true,
  })),
])

// NULL, empty string, long text and plain values mixed on purpose —
// the styles and the edit session differ across them.
const cellValue = (row: number, column: number): unknown => {
  if (column === 0) return row + 1
  if (column === 1) return `row-${row + 1}`
  if (column === 2) return row % 7 === 0 ? null : row % 7 === 1 ? '' : `note ${row + 1}`
  if (column === 3) return row % 3 === 0 ? null : (row + 1) * 10
  if (column === 4) return `SKU-${String(row + 1).padStart(4, '0')}`
  return `${row + 1}-${column}`
}

const makeRow = (row: number): unknown[] => columns.value.map((_, column) => cellValue(row, column))

const rows = ref<unknown[][]>([])
const changedCells = ref<CellSet>(cellSet())

function regenerate(): void {
  const count = Math.max(1, Math.min(1_000_000, rowCount.value || 1))
  rowCount.value = count
  const data =
    count <= 10_000
      ? Array.from({ length: count }, (_, i) => makeRow(i))
      : (new Proxy(new Array(count), {
          get(target, key) {
            const lazy = target as unknown[][]
            if (typeof key === 'string' && /^\d+$/.test(key)) {
              const index = Number(key)
              if (index < count) lazy[index] ??= makeRow(index)
            }
            return Reflect.get(target, key)
          },
        }) as unknown[][])
  rows.value = data
  changedCells.value = cellSet()
}
watch([rowCount, columnCount], regenerate, { immediate: true })

// Frozen-pane control: the pane's geometry (sticky pinning, occluded
// window, the pane's selection box) is testable without a database. The slider
// pins the leading columns by name — enough to exercise the pane.
const pinCount = ref(1)
const pinned = computed(() =>
  columns.value.slice(0, pinCount.value).map((column) => column.name),
)

// Dense layout: uniform 72 px columns — the worst case for visible
// cell count, the scenario the wide-table jank lives in.
const narrowWidths = computed(() =>
  Object.fromEntries(columns.value.map((column) => [column.name, 72])),
)

// Mixed column kinds: checkbox on every 10th column from index 2, a
// date and a combobox beside it, an icon column — the bench mixed
// set's shape, so the canvas overlays face real component kinds.
const mixedColumns = ref(false)
const cellEditor = (column: { name: string }) => {
  if (!mixedColumns.value) return null
  const i = columns.value.indexOf(column as ResultColumn) % 10
  if (i === 2) return { kind: 'checkbox' } as const
  if (i === 3) return 'date' as const
  if (i === 4) return { kind: 'combobox', options: ['alpha', 'beta'] } as const
  return null
}
const cellIcon = (column: { name: string }) => {
  if (!mixedColumns.value) return null
  return columns.value.indexOf(column as ResultColumn) % 10 === 5
    ? { icon: Star, class: 'size-3' }
    : null
}

// Exercises the header's second line (type · comment) like a metadata grid.
const columnComments: Record<string, string> = {
  id: 'primary identifier',
  note: 'free-form text that runs long enough to hit the truncation',
}

function onCellEdit(payload: { row: number; column: string; text: string }): void {
  const index = columns.value.findIndex((column) => column.name === payload.column)
  if (index >= 0) {
    // Mirror the edit into the mock data so the grid feedback loop
    // (value, changed ring) behaves like the real host.
    const next = [...rows.value[payload.row]]
    next[index] = payload.text === '' ? null : payload.text
    rows.value[payload.row] = next
    changedCells.value = cellSetClone(changedCells.value)
    cellSetAdd(changedCells.value, payload.row, index)
  }
  log(`cellEdit ${payload.row},${payload.column} = ${JSON.stringify(payload.text)}`)
}

const gridInstance = useGridInstance({
  engine: () => grid.value,
  props: () => ({
    rows: rows.value,
    columns: columns.value,
    editable: true,
    primaryKeys: ['id'],
  }),
  events: {
    cellEdit: onCellEdit,
    cellFocus: (cell) => log(`cellFocus ${cell ? cell.row + ',' + cell.column : 'null'}`),
    rowDelete: ({ row }) => log(`rowDelete ${row}`),
  },
})

interface LogEntry {
  t: string
  text: string
}
const events = ref<LogEntry[]>([])

function log(text: string): void {
  events.value.unshift({ t: new Date().toLocaleTimeString(), text })
  if (events.value.length > 40) events.value.pop()
}

function fmt(cell: { row: number; column?: number; slot?: number } | null): string {
  if (!cell) return '—'
  const column = cell.column ?? cell.slot
  return `${cell.row},${column ?? '—'}`
}

const debug = computed(() => grid.value?.debugState ?? null)

const range = computed(() => {
  const size = debug.value?.selectedCellsSize ?? 0
  if (size === 0) return '—'
  return `${size} cells`
})

const state = computed(() => [
  ['focused', fmt(grid.value?.focusedCell ?? null)],
  ['editing', String(!!debug.value?.editing)],
  ['composing (IME)', String(!!debug.value?.composing)],
  ['draft', JSON.stringify(debug.value?.editDraft ?? '')],
  ['selection anchor', fmt(debug.value?.selectionAnchor ?? null)],
  ['selection range', range.value],
  ['drag armed', String(!!debug.value?.dragArmed)],
  ['drag started', String(!!debug.value?.dragStarted)],
  ['selected column', String(grid.value?.selectedColumn ?? '—')],
])
</script>

<template>
  <div class="flex h-screen bg-background text-foreground">
    <div class="flex min-w-0 flex-1 flex-col">
      <div class="flex h-8 shrink-0 items-center gap-3 border-b border-border px-3 text-2xs">
        <span class="font-semibold">grid probe</span>
        <span class="text-muted-foreground">
          loaded at {{ loadedAt }} — older than your last edit means a stale page
        </span>
        <label class="ml-auto flex items-center gap-1.5">
          rows
          <input
            v-model.number="rowCount"
            type="number"
            min="1"
            max="1000000"
            class="w-20 rounded border border-border px-1 py-0.5 font-mono"
          />
        </label>
        <label class="flex items-center gap-1.5">
          columns
          <input
            v-model.number="columnCount"
            type="number"
            min="1"
            max="1000"
            class="w-14 rounded border border-border px-1 py-0.5 font-mono"
          />
        </label>
        <label class="flex items-center gap-1.5">
          <input v-model="denseColumns" type="checkbox" class="accent-[var(--primary)]" />
          72px columns
        </label>
        <label class="flex items-center gap-1.5">
          <input v-model="mixedColumns" type="checkbox" class="accent-[var(--primary)]" />
          mixed columns
        </label>
        <label class="flex items-center gap-1.5">
          pinned columns
          <input
            type="range"
            min="0"
            :max="columns.length"
            v-model.number="pinCount"
            class="w-24 accent-[var(--primary)]"
          />
          <span class="w-3 font-mono">{{ pinCount }}</span>
        </label>
      </div>
      <Grid
        ref="grid"
        class="flex-1"
        :instance="gridInstance"
        :columns="columns"
        :rows="rows"
        :changed-cells="changedCells"
        :column-comments="columnComments"
        :pinned-columns="pinned"
        :width-overrides="denseColumns ? narrowWidths : undefined"
        :cell-editor="mixedColumns ? cellEditor : undefined"
        :cell-icon="mixedColumns ? cellIcon : undefined"
      />
    </div>
    <aside class="flex w-72 shrink-0 flex-col border-l border-border">
      <div class="border-b border-border p-2">
        <p class="mb-1.5 text-2xs font-semibold">live state</p>
        <dl class="space-y-1 font-mono text-data">
          <div v-for="[label, value] in state" :key="label" class="flex justify-between gap-2">
            <dt class="text-muted-foreground">{{ label }}</dt>
            <dd class="truncate">{{ value }}</dd>
          </div>
        </dl>
      </div>
      <div class="flex min-h-0 flex-1 flex-col p-2">
        <p class="mb-1.5 text-2xs font-semibold">events (latest first)</p>
        <div class="min-h-0 flex-1 overflow-auto font-mono text-3xs">
          <p v-for="(entry, index) in events" :key="events.length - index" class="truncate">
            <span class="text-muted-foreground">{{ entry.t }}</span>
            {{ entry.text }}
          </p>
          <p v-if="events.length === 0" class="text-muted-foreground">—</p>
        </div>
      </div>
    </aside>
  </div>
</template>
