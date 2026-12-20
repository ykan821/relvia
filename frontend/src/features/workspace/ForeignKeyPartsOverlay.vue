<script setup lang="ts">
/**
 * The reference popover: a structured view over the reference cell's
 * free text `table(col, col)` (the one source). Opened from the
 * cell's action entry; every edit recomposes the text and reports it
 * — the host stages it into the draft and the plan follows. The rows
 * are this popover's own content: a table word (the list reads this
 * schema's tables) and per-row column words (the list reads the
 * referenced table's columns, fetched when it differs from
 * the host's own); the shell and the word list use the shared
 * overlay pieces.
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { GripVertical, Plus, Trash2 } from 'lucide-vue-next'
import { composeReferenceText, parseReferenceText } from '@/lib/parseReference'
import { PART_ROW_HEIGHT, captureRowTops, glideRows, rowReorderPointerDown } from '@/lib/partsOverlayRows'
import ComboCellOverlay from '@/components/grid/interaction/ComboCellOverlay.vue'
import { fetchColumns, fetchTables } from '@/api/metadata'
import PartsOverlayShell from './PartsOverlayShell.vue'
import { useOverlayWordList } from './useOverlayWordList'

const { t } = useI18n()

const props = defineProps<{
  /** The reference text the popover opens over (parsed into rows). */
  text: string
  /** The host's connection and schema — both word lists' source. */
  connectionId: string
  schema: string
  /** The host table's name — a self-reference uses its columns. */
  table: string
  /** The host table's own columns (a self-reference needs no fetch). */
  ownColumns: readonly string[]
  /** The anchoring cell's box (the shell aligns to it). */
  anchor: { left: number; top: number; right: number; bottom: number }
}>()

const emit = defineEmits<{ compose: [text: string]; close: [] }>()

interface ReferenceRow {
  id: number
  column: string
}

const rows = ref<ReferenceRow[]>([])
let nextId = 1

function rowOf(column: string): ReferenceRow {
  return { id: nextId++, column }
}

function blankRow(): ReferenceRow {
  return { id: nextId++, column: '' }
}

// --- the word lists: tables of the schema, columns of the
// referenced table (the host's own columns serve for a
// self-reference) ----------------------------------------------

const tableWords = ref<readonly string[]>([])
const columnWords = ref<readonly string[]>([])
const tableWord = ref('')

const fieldMinCh = computed(() => Math.max(12, ...columnWords.value.map((word) => word.length)) + 2)

// An unparsable text starts the popover from one blank row (the
// structured view is the improve-anyway path).
const parsed = parseReferenceText(props.text)
tableWord.value = parsed?.table ?? ''
rows.value = (parsed?.columns ?? []).length > 0 ? parsed!.columns.map(rowOf) : [blankRow()]

void fetchTables(props.connectionId, props.schema)
  .then((tables) => {
    tableWords.value = tables.map((table) => table.name)
  })
  .catch(() => {})

// The column word list follows the table word; a self-reference
// reads the host's own columns, any other table fetches once per
// spelling (the api cache absorbs the repeats).
watch(tableWord, (table) => {
  if (table === props.table) {
    columnWords.value = props.ownColumns
    return
  }
  if (table.trim() === '') {
    columnWords.value = []
    return
  }
  columnWords.value = []
  void fetchColumns(props.connectionId, props.schema, table)
    .then((columns) => {
      if (tableWord.value === table) columnWords.value = columns.map((column) => column.name)
    })
    .catch(() => {})
}, { immediate: true })

// The recomposition runs on every row mutation — the popover has no
// confirm step; the text and the plan just follow.
watch([rows, tableWord], () => {
  if (tableWord.value.trim() === '') return // half-edited: the text waits
  emit('compose', composeReferenceText({ table: tableWord.value.trim(), columns: rows.value.map((row) => row.column.trim()).filter((column) => column !== '') }))
}, { deep: true })

// --- the word lists (locate-not-filter, one session, two lists)

type ListId = number | 'table'

const wordList = useOverlayWordList<ListId>({
  words: (id) => (id === 'table' ? tableWords.value : columnWords.value),
  apply: (id, word) => {
    if (id === 'table') tableWord.value = word
    else {
      const row = rows.value.find((candidate) => candidate.id === id)
      if (row) row.column = word
    }
  },
})
const {
  open: openListFor,
  locatedIndex,
  setWrapEl: setWordWrapEl,
  focus: focusList,
  toggle: toggleList,
  pick: pickWord,
  onInputKeydown: onWordInputKeydown,
} = wordList

// --- the active reorder (the shared row-geometry helpers) ---------------

const dragId = ref<number | null>(null)

const rowEls = new Map<number, HTMLElement>()

function setRowEl(id: number, el: unknown): void {
  if (el === null) rowEls.delete(id)
  else rowEls.set(id, el as HTMLElement)
}

function onGripPointerDown(event: PointerEvent, id: number): void {
  rowReorderPointerDown(event, id, rows.value, rowEls, dragId)
}

// --- row verbs ---------------------------------------------------------

function addRow(): void {
  rows.value.push(blankRow())
}

function removeRow(id: number): void {
  const topsBefore = captureRowTops(rows.value, rowEls)
  rows.value = rows.value.filter((row) => row.id !== id)
  glideRows(rows.value, rowEls, topsBefore)
}
</script>

<template>
  <PartsOverlayShell :anchor="anchor" :word-list="wordList" @close="emit('close')">
    <div class="flex flex-col gap-1 p-1">
      <!-- the reference rows: the table word left, the column rows
           right — one reference, one table; the later rows keep the
           gutter alignment -->
      <div
        v-for="row in rows"
        :key="row.id"
        :ref="(el) => setRowEl(row.id, el)"
        class="group flex items-center gap-1 rounded px-0.5"
        :class="dragId === row.id ? 'bg-accent' : ''"
        :style="{ height: PART_ROW_HEIGHT + 'px' }"
      >
        <div class="flex h-full w-6 shrink-0 items-center justify-center">
          <button
            class="flex h-full w-full items-center justify-center text-muted-foreground/60 hover:bg-foreground/5 hover:text-foreground"
            :title="t('structure.foreignKeys.removeColumn')"
            @click="removeRow(row.id)"
          >
            <Trash2 class="size-2.5" />
          </button>
        </div>
        <div
          v-if="rows[0]?.id === row.id"
          class="relative w-32 shrink-0"
          :ref="(el) => setWordWrapEl('table', el)"
        >
          <input
            v-model="tableWord"
            class="h-6 w-full rounded border border-border bg-card px-1.5 font-mono text-2xs text-foreground outline-none placeholder:text-3xs placeholder:text-muted-foreground/60"
            :placeholder="t('structure.foreignKeys.tablePlaceholder')"
            @focus="focusList('table', tableWord)"
            @input="focusList('table', tableWord)"
            @keydown="onWordInputKeydown($event, 'table')"
            @mousedown="toggleList('table', $event)"
          />
          <ComboCellOverlay
            v-if="openListFor === 'table' && tableWords.length > 0"
            class="!absolute top-full left-0 mt-0.5 !w-full"
            :options="tableWords"
            :highlighted="locatedIndex"
            @pick="(word) => pickWord('table', word)"
          />
        </div>
        <div v-else class="w-32 shrink-0" />
        <div class="relative flex-1" :ref="(el) => setWordWrapEl(row.id, el)" :style="{ 'min-width': fieldMinCh + 'ch' }">
          <input
            v-model="row.column"
            class="h-6 w-full rounded border border-border bg-card px-1.5 font-mono text-2xs text-foreground outline-none placeholder:text-3xs placeholder:text-muted-foreground/60"
            :placeholder="t('structure.foreignKeys.columnPlaceholder')"
            @focus="focusList(row.id, row.column)"
            @input="focusList(row.id, row.column)"
            @keydown="onWordInputKeydown($event, row.id)"
            @mousedown="toggleList(row.id, $event)"
          />
          <ComboCellOverlay
            v-if="openListFor === row.id && columnWords.length > 0"
            class="!absolute top-full left-0 mt-0.5 !w-full"
            :options="columnWords"
            :highlighted="locatedIndex"
            @pick="(word) => pickWord(row.id, word)"
          />
        </div>
        <span
          class="cursor-grab text-muted-foreground/40 group-hover:text-muted-foreground active:cursor-grabbing"
          :title="t('structure.foreignKeys.reorder')"
          @pointerdown.prevent="onGripPointerDown($event, row.id)"
        >
          <GripVertical class="size-3" />
        </span>
      </div>
      <div class="flex items-center px-0.5" :style="{ height: PART_ROW_HEIGHT + 'px' }">
        <div class="flex w-6 shrink-0 items-center justify-center">
          <button
            class="rounded p-0.5 text-muted-foreground/70 hover:bg-foreground/5 hover:text-foreground"
            :title="t('structure.foreignKeys.addColumn')"
            @click="addRow"
          >
            <Plus class="size-2.5" />
          </button>
        </div>
      </div>
    </div>
  </PartsOverlayShell>
</template>
