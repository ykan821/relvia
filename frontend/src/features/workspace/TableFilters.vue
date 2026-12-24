<script setup lang="ts">
import { computed, onDeactivated, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowDown, ArrowDownWideNarrow, ArrowUp, CodeXml, Funnel, Maximize2, RotateCcw, X } from 'lucide-vue-next'
import { PopoverAnchor, PopoverContent, PopoverPortal, PopoverRoot } from 'reka-ui'
import type { ColumnMeta } from '@/api/metadata'
import type { SortTerm } from '@/api/query'
import UiButton from '@/components/ui/UiButton.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import FilterChip from './FilterChip.vue'
import FilterStrip from './FilterStrip.vue'
import { useReorderDrag } from './useReorderDrag'
import FilterBar from './FilterBar.vue'
import type { FilterTarget } from './ColumnPanel.vue'
import SqlFilterPanel from './SqlFilterPanel.vue'
import TableSortPanel from './TableSortPanel.vue'
import VisualFilterBar from './VisualFilterBar.vue'
import type { FilterGroup } from './visualFilter'
import type { useTableFilters } from './useTableFilters'

const props = defineProps<{
  filters: ReturnType<typeof useTableFilters>
  columns: ColumnMeta[]
  relationColumns: string[]
  metadataError?: string
  rows: number
  schema: string
  table: string
}>()
const emit = defineEmits<{ run: [] }>()
const { t } = useI18n()
const { mode, visual, sql, current, whereText, recent, dirty } = props.filters
const visualBar = useTemplateRef('visualBar')
const sqlBar = useTemplateRef('sqlBar')
const bar = useTemplateRef('bar')
const trigger = ref<HTMLElement>()
const panel = ref<'sql' | 'sort' | null>(null)
const order = computed(() => current.value.draft.order)
const sortArea = useTemplateRef('sortArea')
const sortIndex = ref<number>()
const sortCounts = computed(() => order.value.map(() => 1))
const canAdd = computed(() => {
  const selected = new Set(order.value.map(term => term.column))
  return props.columns.some(column => !selected.has(column.name))
})
const sqlError = computed(() => mode.value === 'sql' && current.value.issue?.key.startsWith('filter.sql'))

function updateOrder(terms: SortTerm[]) {
  // Do not silently replace an incomplete inline ORDER BY.
  if (sqlError.value) {
    trigger.value = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    panel.value = 'sql'
    return
  }
  saveOrder(terms, false)
}

function flip(index: number) {
  updateOrder(order.value.map((term, i) => i === index
    ? { ...term, dir: term.dir === 'asc' ? 'desc' : 'asc' }
    : term))
}

function move(from: number, to: number) {
  if (from < 0 || to < 0 || to >= order.value.length || from === to) return
  const terms = order.value.slice()
  terms.splice(to, 0, ...terms.splice(from, 1))
  updateOrder(terms)
}

const { draggingId, insertBeforeIndex, placeholderSize, onPointerDown } = useReorderDrag({
  container: sortArea,
  itemAttribute: 'data-sort-column',
  axis: 'x',
  scrollStep: 0,
  ignoreSelector: '[disabled]',
  insertionOf: ({ center }) => {
    const chips = sortArea.value?.querySelectorAll<HTMLElement>('[data-sort-column]:not(.invisible)')
    if (!chips) return null
    for (const [index, chip] of chips.entries()) {
      if (chip.dataset.sortColumn === draggingId.value) continue
      const parent = chip.offsetParent
      if (parent && center < parent.getBoundingClientRect().left + chip.offsetLeft + chip.offsetWidth / 2) return index
    }
    return chips.length
  },
  onDrop: (column, before) => {
    if (before === null) return
    const from = order.value.findIndex(term => term.column === column)
    move(from, before > from ? before - 1 : before)
  },
})
const modeName = computed(() => t(mode.value === 'visual' ? 'filter.visual' : 'filter.sql'))
const sortLabel = computed(() => [
  t('filter.sort'),
  ...order.value.map(term => term.column + ' ' + term.dir.toUpperCase()),
].join(' · '))

function preview(draft: typeof current.value.draft): string {
  const value = props.filters.preview(draft, props.schema, props.table, t('filter.unfiltered'))
  return typeof value === 'string' ? value : t(value.key, { position: value.position })
}

function saveVisual(group: FilterGroup, run: boolean): void {
  props.filters.setGroup(group)
  if (run) emit('run')
}

function saveText(text: string, run = true): void {
  whereText.value = text
  panel.value = null
  if (run) emit('run')
}

function saveOrder(terms: SortTerm[], run: boolean): void {
  props.filters.setOrder(terms)
  panel.value = null
  if (run) emit('run')
}

function openPanel(event: MouseEvent, kind: 'sort' | 'sql', index?: number): void {
  sortIndex.value = index
  trigger.value = event.currentTarget as HTMLElement
  if (panel.value === kind || kind === 'sql') {
    panel.value = panel.value === kind ? null : kind
    return
  }
  if (sqlError.value) {
    panel.value = 'sql'
    return
  }
  panel.value = 'sort'
}

watch(panel, (value) => {
  if (!value && document.activeElement === document.body) trigger.value?.focus({ preventScroll: true })
}, { flush: 'post' })

function onOutside(event: Event): void {
  const target = event.target
  if (target instanceof Element && (trigger.value?.contains(target) ||
    target.closest('[data-reka-popper-content-wrapper] [role="menu"]'))) event.preventDefault()
}

function run(): void {
  if (mode.value === 'sql') sqlBar.value?.run()
  else emit('run')
}

function openField(target: FilterTarget): void {
  visualBar.value?.openField(target)
}

onDeactivated(() => { panel.value = null })
defineExpose({ run, openField })
</script>

<template>
  <div ref="bar" class="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-xs">
    <UiButton
      variant="ghost"
      size="sm"
      class="h-(--chrome-control) focus-visible:ring-1 focus-visible:ring-ring"
      :title="t('filter.switchMode')"
      :aria-label="t('filter.switchMode') + ' · ' + modeName"
      @click="filters.switchMode(mode === 'visual' ? 'sql' : 'visual')"
    >
      <component :is="mode === 'visual' ? Funnel : CodeXml" class="size-3.5" />
      <span class="grid @max-[36rem]:hidden" aria-hidden="true">
        <span class="col-start-1 row-start-1" :class="{ invisible: mode !== 'visual' }">{{ t('filter.visual') }}</span>
        <span class="col-start-1 row-start-1" :class="{ invisible: mode !== 'sql' }">{{ t('filter.sql') }}</span>
      </span>
    </UiButton>
    <div
      class="relative grid h-(--chrome-control) min-w-0 flex-1 grid-cols-[minmax(0,7fr)_minmax(0,3fr)] rounded bg-card after:pointer-events-none after:absolute after:inset-0 after:rounded after:border after:border-border hover:after:border-muted-foreground focus-within:after:border-ring"
      :class="{ 'after:border-ring': panel === 'sort' }"
    >
      <VisualFilterBar
        v-show="mode === 'visual'"
        ref="visualBar"
        :group="visual.group"
        :columns="columns"
        :relation-columns="relationColumns"
        :metadata-error="metadataError"
        :rows="rows"
        :preview="group => preview({ ...visual, group })"
        @save="saveVisual"
      />
      <FilterBar
        v-if="mode === 'sql'"
        ref="sqlBar"
        v-model:text="whereText"
        :columns="columns"
        :relation-columns="relationColumns"
        @run="saveText"
      />
      <div
        ref="sortArea"
        class="relative flex min-w-0 before:absolute before:inset-y-1 before:left-0 before:w-px before:bg-border"
      >
        <FilterStrip
          v-slot="{ visible }"
          :icon="ArrowDownWideNarrow"
          :title="canAdd ? t('filter.addSort') : sortLabel"
          :expand-title="sortLabel"
          :counts="sortCounts"
          :dragging="!!draggingId"
          @add="openPanel($event, 'sort', canAdd ? order.length : undefined)"
          @expand="openPanel($event, 'sort')"
        >
          <FilterChip
            v-for="(term, index) in order"
            :key="term.column"
            :data-sort-column="term.column"
            :remove-title="t('filter.removeSort') + ' · ' + term.column"
            :title="term.column + ' · ' + t('filter.reorderSort')"
            :class="{ invisible: index >= visible, 'max-w-full': order.length === 1, 'bg-card shadow-2': draggingId === term.column }"
            :style="draggingId ? { order: index + 1 } : undefined"
            draggable-term
            @edit="openPanel($event, 'sort', index)"
            @drag-start="!sqlError && onPointerDown($event, term.column)"
            @keydown.up.prevent="move(index, index - 1)"
            @keydown.down.prevent="move(index, index + 1)"
            @remove="updateOrder(order.filter((_, i) => i !== index))"
          >
            <template #default>{{ term.column }}</template>
            <template #after>
              <UiIconButton
                size="xs"
                :icon="term.dir === 'asc' ? ArrowUp : ArrowDown"
                :title="t(term.dir === 'asc' ? 'headerMenu.sortDesc' : 'headerMenu.sortAsc') + ' · ' + term.column"
                @click="flip(index)"
              />
            </template>
          </FilterChip>
          <span
            v-if="draggingId"
            class="h-full shrink-0 rounded border border-dashed border-muted-foreground/60 bg-muted"
            :style="{ order: insertBeforeIndex ?? order.length, width: placeholderSize + 'px' }"
          />
        </FilterStrip>
      </div>
    </div>
    <UiIconButton
      :icon="Maximize2"
      aria-haspopup="dialog"
      :title="t(mode === 'visual' ? 'filter.allConditions' : 'filter.expand')"
      @click="mode === 'visual' ? visualBar?.openAll() : openPanel($event, 'sql')"
    />
    <UiIconButton :icon="RotateCcw" :title="t('filter.reset')" :disabled="!dirty" @click="filters.reset" />

    <PopoverRoot v-if="panel" open :modal="false" @update:open="!$event && (panel = null)">
      <PopoverAnchor :reference="panel === 'sql' ? bar ?? undefined : sortArea ?? undefined" class="hidden" />
      <PopoverPortal>
        <PopoverContent
          data-filter-panel
          side="bottom"
          align="start"
          :side-offset="4"
          :collision-padding="8"
          class="z-50 flex max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-md border border-border bg-popover text-xs text-foreground shadow-2"
          :class="panel === 'sql' ? 'w-[44rem]' : 'w-[27.5rem]'"
          style="max-height: var(--reka-popover-content-available-height)"
          :aria-label="t(panel === 'sql' ? 'filter.sqlEditor' : 'filter.sort') + ' · ' + table"
          @interact-outside="onOutside"
          @open-auto-focus="panel === 'sort' && sortIndex !== undefined && $event.preventDefault()"
          @close-auto-focus.prevent
          @escape-key-down="$event.isComposing && $event.preventDefault()"
        >
          <header class="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3">
            <span class="flex-1 truncate font-medium" :title="schema + '.' + table">{{ t(panel === 'sql' ? 'filter.sql' : 'filter.sort') }} · {{ table }}</span>
            <UiIconButton :icon="X" :title="t('workspace.close')" @click="panel = null" />
          </header>
          <SqlFilterPanel
            v-if="panel === 'sql'"
            :text="whereText"
            :recent="recent"
            :columns="columns"
            :rows="rows"
            :preview="text => preview({ ...sql, text })"
            @save="saveText"
            @cancel="panel = null"
          />
          <TableSortPanel
            v-if="panel === 'sort'"
            :initial-index="sortIndex"
            :order="order"
            :columns="columns"
            :rows="rows"
            :preview="terms => preview({ ...current.draft, order: terms })"
            @save="saveOrder"
            @cancel="panel = null"
          />
        </PopoverContent>
      </PopoverPortal>
    </PopoverRoot>
  </div>
</template>
