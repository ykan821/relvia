<script setup lang="ts">
/**
 * The index key-parts popover: a structured view over the parts cell's
 * free text (the one source). Opened from the cell menu; every row
 * edit recomposes the text and reports it — the host stages it into
 * the draft and the plan follows. A functional part shows as a
 * read-only expression row (the text path keeps its editing). The
 * shell (anchoring, outside-press close, the two-level Escape) and
 * the word list use the shared overlay pieces; the rows are this
 * popover's own content.
 */
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { GripVertical, Plus, Trash2 } from 'lucide-vue-next'
import { composeIndexPartsText, parseIndexParts } from '@/lib/parseIndexParts'
import { PART_ROW_HEIGHT, captureRowTops, glideRows, rowReorderPointerDown } from '@/lib/partsOverlayRows'
import ComboCellOverlay from '@/components/grid/interaction/ComboCellOverlay.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import PartsOverlayShell from './PartsOverlayShell.vue'
import { useOverlayWordList } from './useOverlayWordList'
import type { StructureIndexPartInput } from '@/api/structure'

const { t } = useI18n()

const DIRECTION_OPTIONS = [
  { value: 'asc', label: 'asc' },
  { value: 'desc', label: 'desc' },
]

const props = defineProps<{
  /** The parts text the popover opens over (parsed into rows). */
  text: string
  /** The column names offered in the per-row word list. */
  columns: readonly string[]
  /** The anchoring cell's box (the shell aligns to it). */
  anchor: { left: number; top: number; right: number; bottom: number }
}>()

const emit = defineEmits<{ compose: [text: string]; close: [] }>()

interface PartRow {
  id: number
  column: string
  /** null = whole column. */
  prefix: number | null
  desc: boolean
  /** A functional part, read-only in the popover (verbatim). */
  expression: string
}

/** The field column's floor in ch: the longest word in the list
 *  (the word list fits the shell without truncation) plus input
 *  padding. */
const fieldMinCh = Math.max(12, ...props.columns.map((column) => column.length)) + 2

const rows = ref<PartRow[]>([])
let nextId = 1

function rowOf(part: StructureIndexPartInput): PartRow {
  return {
    id: nextId++,
    column: part.column ?? '',
    prefix: part.prefix && part.prefix > 0 ? part.prefix : null,
    desc: part.desc ?? false,
    expression: part.expression ?? '',
  }
}

function blankRow(): PartRow {
  return { id: nextId++, column: '', prefix: null, desc: false, expression: '' }
}

// An unparsable text starts the popover from one blank row (the
// structured view is the improve-anyway path).
const parsed = (parseIndexParts(props.text) ?? []).map(rowOf)
rows.value = parsed.length > 0 ? parsed : [blankRow()]

// The recomposition runs on every row mutation — the popover has no
// confirm step; the text and the plan just follow.
watch(rows, () => {
  emit('compose', composeIndexPartsText(
    rows.value.map((row) => ({
      column: row.column, prefix: row.prefix ?? 0, desc: row.desc,
      expression: row.expression,
    })),
  ))
}, { deep: true })

// --- the per-row column word list (locate-not-filter) ------------------

const wordList = useOverlayWordList<number>({
  words: () => props.columns,
  apply: (id, word) => {
    const row = rows.value.find((candidate) => candidate.id === id)
    if (row) row.column = word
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

function onPrefixInput(row: PartRow, event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  row.prefix = Number.isFinite(value) && value > 0 ? value : null
}

// --- the active reorder (the row itself is the ghost) --------------------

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
    <div class="flex flex-col p-1">
      <div
        v-for="row in rows"
        :key="row.id"
        :ref="(el) => setRowEl(row.id, el)"
        class="group flex items-center gap-1 rounded px-0.5"
        :class="dragId === row.id ? 'bg-accent' : ''"
        :style="{ height: PART_ROW_HEIGHT + 'px' }"
      >
        <!-- the gutter slot: the index strip's delete verb (Trash2,
             full-cell, the same icon set) -->
        <div class="flex h-full w-6 shrink-0 items-center justify-center">
          <button
            class="flex h-full w-full items-center justify-center text-muted-foreground/60 hover:bg-foreground/5 hover:text-foreground"
            :title="t('structure.indexes.removePart')"
            @click="removeRow(row.id)"
          >
            <Trash2 class="size-2.5" />
          </button>
        </div>
        <span
          v-if="row.expression"
          class="min-w-0 flex-1 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-foreground"
          :title="row.expression"
        >
          ({{ row.expression }})
        </span>
        <template v-else>
          <div class="relative flex-1" :ref="(el) => setWordWrapEl(row.id, el)" :style="{ 'min-width': fieldMinCh + 'ch' }">
            <input
              v-model="row.column"
              class="h-6 w-full rounded border border-border bg-card px-1.5 font-mono text-2xs text-foreground outline-none placeholder:text-3xs placeholder:text-muted-foreground/60"
              :placeholder="t('structure.indexes.columnPlaceholder')"
              @focus="focusList(row.id, row.column)"
              @input="focusList(row.id, row.column)"
              @keydown="onWordInputKeydown($event, row.id)"
              @mousedown="toggleList(row.id, $event)"
            />
            <ComboCellOverlay
              v-if="openListFor === row.id && columns.length > 0"
              class="!absolute top-full left-0 mt-0.5 !w-full"
              :options="columns"
              :highlighted="locatedIndex"
              @pick="(word) => pickWord(row.id, word)"
            />
          </div>
          <input
            :value="row.prefix ?? ''"
            class="h-6 w-12 rounded border border-border bg-card px-1 text-center font-mono text-2xs text-foreground outline-none placeholder:text-3xs placeholder:text-muted-foreground/60"
            :placeholder="row.prefix !== null ? '' : t('structure.indexes.wholeColumn')"
            :title="t('structure.indexes.prefixTitle')"
            @input="onPrefixInput(row, $event)"
          />
        </template>
        <UiSelect
          class="w-16 shrink-0"
          :model-value="row.desc ? 'desc' : 'asc'"
          :options="DIRECTION_OPTIONS"
          variant="ghost"
          size="2xs"
          @update:model-value="row.desc = $event === 'desc'"
        />
        <span
          class="cursor-grab text-muted-foreground/40 group-hover:text-muted-foreground active:cursor-grabbing"
          :title="t('structure.indexes.reorder')"
          @pointerdown.prevent="onGripPointerDown($event, row.id)"
        >
          <GripVertical class="size-3" />
        </span>
      </div>
      <!-- the tail slot: the strip's tail Plus at the gutter column -->
      <div class="flex items-center px-0.5" :style="{ height: PART_ROW_HEIGHT + 'px' }">
        <div class="flex w-6 shrink-0 items-center justify-center">
          <button
            class="rounded p-0.5 text-muted-foreground/70 hover:bg-foreground/5 hover:text-foreground"
            :title="t('structure.indexes.addPart')"
            @click="addRow"
          >
            <Plus class="size-2.5" />
          </button>
        </div>
      </div>
    </div>
  </PartsOverlayShell>
</template>
