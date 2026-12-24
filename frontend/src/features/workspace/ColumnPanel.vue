<script setup lang="ts">
/**
 * Search narrows the column list without changing the grid. A row
 * locates its column, revealing it if hidden. Visibility, pinning and
 * sorting act independently of row selection and drag reordering.
 */
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Eye,
  EyeOff,
  Funnel,
  Link2,
  Pin,
  PinOff,
  RotateCcw,
  Search,
} from 'lucide-vue-next'
import type { ColumnMeta } from '@/api/metadata'
import type { SortTerm } from '@/api/query'
import UiColumnDetails from '@/components/ui/UiColumnDetails.vue'
import UiColumnLabel from '@/components/ui/UiColumnLabel.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiEditMenu from '@/components/ui/UiEditMenu.vue'
import { applyOrder, pinnedFirst } from '@/components/grid/columnSizing'
import { escapePatternText } from '@/lib/searchCore'
import { usePanelRowDrag } from './usePanelRowDrag'

export interface FilterTarget {
  column: string
  trigger: HTMLElement
  panel: HTMLElement
}

const props = defineProps<{
  /** Every column of the result set, in table order. */
  columns: ColumnMeta[]
  /** Hidden column names (visibility state stays with the tab). */
  hiddenColumns: string[]
  /** Pinned column names — the frozen pane's membership, mirrored here
   *  as the pin buttons' state. */
  pinnedColumns?: string[]
  /** The user's arranged column order (names), null for table order;
   *  reorders the rows here and the grid's columns on the host side. */
  columnOrder?: string[] | null
  /** Relation-endpoint column names of this table (link badge). */
  relationColumns: string[]
  /** Sort markers reflect the displayed result, as in the header. */
  sort: SortTerm | null
  sortTerms?: SortTerm[]
  /** When supplied, expose the visual filter action and mark draft fields. */
  filteredColumns?: string[]
}>()
const emit = defineEmits<{
  locate: [name: string]
  sort: [name: string]
  filter: [target: FilterTarget]
  /** Toggle one column's visibility in place (hiding goes through the
   *  tab's staged-edit guard on the host side). */
  toggle: [name: string]
  /** Pin one column into the frozen pane, or pull it back out — the
   *  grid's most discoverable freeze entry, one click. */
  pin: [name: string]
  /** A dragged row was dropped: move `name` to just before `before`
   *  (the end of the list when null) in the user's column order. */
  reorder: [name: string, before: string | null]
  /** Drop the user's arrangement — the table's own order returns. */
  resetOrder: []
  /** Flip the whole set: hide everything while anything is visible,
   *  show everything once all is hidden (staged-edit columns stay
   *  visible, host side). */
  toggleAll: []
  /** Right-click opens the header's column menu on this column —
   *  same menu, same verbs, third entry point. */
  menu: [payload: { x: number; y: number; name: string }]
}>()

const { t, locale } = useI18n()

const search = ref('')
const highlightPattern = computed(() => {
  // Column search treats spaces, % and * literally.
  const text = escapePatternText(search.value.trim()).replaceAll('*', '\\*')
  return text ? new RegExp(`(${text})`, 'id') : null
})
const matches = computed(() => {
  // The panel also lists hidden columns so they can be restored.
  const ordered = pinnedFirst(applyOrder(props.columns, props.columnOrder ?? null), new Set(), pinnedSet.value)
  const needle = search.value.trim().toLowerCase()
  if (!needle) return ordered
  return ordered.filter((column) => column.name.toLowerCase().includes(needle))
})
const hiddenSet = computed(() => new Set(props.hiddenColumns))
const pinnedSet = computed(() => new Set(props.pinnedColumns ?? []))
const relationSet = computed(() => new Set(props.relationColumns))
const filteredSet = computed(() => new Set(props.filteredColumns))
const sortByColumn = computed(() => {
  const terms = props.sortTerms ?? (props.sort ? [props.sort] : [])
  return new Map(terms.map(({ column, dir }, index) => [column, {
    icon: dir === 'asc' ? ArrowUp : ArrowDown,
    action: dir === 'asc' ? t('headerMenu.sortDesc') : t('headerMenu.removeSort'),
    priority: index + 1,
  }]))
})
const allHidden = computed(
  () => props.columns.length > 0 && props.hiddenColumns.length >= props.columns.length,
)

// Row drag: the tab strip's vertical sibling — the grabbed row
// lifts as a fixed ghost, a placeholder keeps its slot, and the
// siblings reflow around the slot via flex order.
const listEl = useTemplateRef<HTMLElement>('listEl')
const { draggingName, insertBeforeIndex, placeholderHeight, onRowPointerDown } =
  usePanelRowDrag(listEl, (name, beforeIndex) => {
    // The drop slot lives in the filtered list's terms — the end of
    // the list means after the last shown row, not after every
    // column the search hides.
    const shown = matches.value
    const before =
      beforeIndex != null
        ? (shown[beforeIndex]?.name ?? null)
        : (shown[shown.length - 1]?.name ?? null)
    if (before === name) return
    ownDrop.value = true
    emit('reorder', name, before)
    void nextTick(() => {
      ownDrop.value = false
    })
  })

// The panel's own drop must not run the outside-reorder slide below:
// settle() owns that transition (the ghost slides into the slot) and
// the spliced layout equals the placeholder's, so no sibling moves.
// The parent applies the reorder synchronously, so this flag marks
// the emit's own prop change when the watcher reads it in the same
// flush; nextTick clears it if no change followed the emit.
const ownDrop = ref(false)

// Frozen rows carry no drag: the freeze is pane membership — the
// grid's header drag never crosses the pane boundary, and a panel
// reorder of a frozen row rearranges nothing the grid shows. The
// row's own verbs (locate, toggle, freeze, menu) stay.
function onRowPress(event: PointerEvent, name: string): void {
  hideColumnDetails()
  if (pinnedSet.value.has(name)) return
  onRowPointerDown(event, name)
}

const detailsId = useId()
const columnDetails = shallowRef<{ column: ColumnMeta; anchor: HTMLElement } | null>(null)
let detailsTimer = 0

function cancelDetailsTimer() {
  clearTimeout(detailsTimer)
}

function hideColumnDetails() {
  cancelDetailsTimer()
  columnDetails.value = null
}

function showColumnDetails(event: MouseEvent | FocusEvent, column: ColumnMeta) {
  const anchor = (event.currentTarget as HTMLElement).closest('[data-col-name]')
  if (!(anchor instanceof HTMLElement) || draggingName.value) return
  if (event.type === 'focus' && !anchor.matches(':focus-visible')) return
  hideColumnDetails()
  detailsTimer = window.setTimeout(() => {
    if (anchor.getClientRects().length) columnDetails.value = { column, anchor }
  }, 300)
}

function leaveColumn() {
  cancelDetailsTimer()
  if (columnDetails.value) detailsTimer = window.setTimeout(hideColumnDetails, 150)
}

watch([matches, draggingName], hideColumnDetails)
onBeforeUnmount(cancelDetailsTimer)

// A reorder arriving from outside the panel (the grid's header drag)
// slides the rows into their new slots — the same FLIP animation the
// panel's own drag runs for its siblings, one 150ms step on both
// surfaces. The panel's own drop is not that arrival; a metadata
// turn's reconcile mid-drag also waits — the running drag owns the
// layout until it settles.
watch(
  () => props.columnOrder,
  async () => {
    if (ownDrop.value) {
      ownDrop.value = false
      return
    }
    if (draggingName.value) return
    const container = listEl.value
    if (!container) return
    const rows = [...container.querySelectorAll<HTMLElement>('[data-col-name]')]
    const was = new Map(rows.map((row) => [row, row.getBoundingClientRect().top]))
    await nextTick()
    for (const row of rows) {
      const top = was.get(row)
      if (top === undefined) continue
      const dy = top - row.getBoundingClientRect().top
      if (dy) {
        row.animate(
          [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
          { duration: 150, easing: 'ease' },
        )
      }
    }
  },
)

// The system edit menu on the search input, same as every other field.
const searchField = useTemplateRef<InstanceType<typeof UiInput>>('searchField')
const editMenu = ref<{ x: number; y: number } | null>(null)
const panel = useTemplateRef('panel')

function onFilterClick(column: string, event: MouseEvent): void {
  if (!panel.value || !(event.currentTarget instanceof HTMLElement)) return
  hideColumnDetails()
  emit('filter', { column, trigger: event.currentTarget, panel: panel.value })
}
</script>

<template>
  <div
    ref="panel"
    class="flex w-max min-w-40 max-w-80 shrink-0 flex-col border-r border-seam bg-popover/40"
  >
    <div class="mx-1.5 mt-1.5 mb-1 flex items-center gap-1.5">
      <div
        class="flex h-(--chrome-control) min-w-0 flex-1 items-center gap-1.5 rounded border border-border bg-card px-2 transition-colors focus-within:border-ring"
      >
        <Search class="size-3 shrink-0 text-muted-foreground" />
        <UiInput
          ref="searchField"
          v-model="search"
          bare
          class="h-full w-full"
          spellcheck="false"
          :aria-label="t('toolbar.searchColumns')"
          :placeholder="t('toolbar.searchColumns')"
          @contextmenu.prevent.stop="editMenu = { x: $event.clientX, y: $event.clientY }"
        />
      </div>
      <!-- set-level verbs beside the search: one button, both ways —
           it hides everything while anything is visible, shows
           everything once all is hidden -->
      <button
        type="button"
        class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
        :title="allHidden ? t('toolbar.showAll') : t('toolbar.hideAll')"
        @click="emit('toggleAll')"
      >
        <EyeOff v-if="!allHidden" class="size-3" />
        <Eye v-else class="size-3" />
      </button>
      <!-- the arrangement's way back: appears only once the user has
           dragged one, returns the table's own order -->
      <button
        v-if="columnOrder != null"
        type="button"
        class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
        :title="t('toolbar.resetOrder')"
        @click="emit('resetOrder')"
      >
        <RotateCcw class="size-3" />
      </button>
    </div>

    <div ref="listEl" class="flex min-h-0 flex-1 flex-col overflow-y-auto p-1" @scroll="hideColumnDetails">
      <!-- v-memo: every row keeps one order style for the whole drag,
           so a slot flip re-renders the placeholder alone instead of
           diffing every row — the row count is what a flip otherwise
           costs. The deps are the row's own reads: the state sets,
           the column and its index, the drag state, the locale of the
           titles. The memo rides the v-for element itself — on a
           child of the loop's template it never engages. -->
      <div
        v-for="(column, index) in matches"
        :key="column.name"
        v-memo="[column, index, highlightPattern, draggingName, hiddenSet, pinnedSet, relationSet, filteredSet, sortByColumn, locale, columnDetails?.column === column]"
        :data-col-name="column.name"
        :data-pinned="pinnedSet.has(column.name) || undefined"
        :style="draggingName ? { order: index + 1 } : undefined"
        class="group flex w-full shrink-0 cursor-pointer select-none items-center gap-1.5 rounded px-1.5 py-1.5 text-left hover:bg-foreground/5 focus-within:bg-foreground/5"
        @pointerdown="onRowPress($event, column.name)"
        @click="emit('locate', column.name)"
        @contextmenu.prevent.stop="
          hiddenSet.has(column.name) || emit('menu', { x: $event.clientX, y: $event.clientY, name: column.name })
        "
      >
        <UiIconButton
          size="xs"
          data-row-action
          class="shrink-0"
          :class="hiddenSet.has(column.name) ? '' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'"
          :icon="hiddenSet.has(column.name) ? EyeOff : Eye"
          :title="hiddenSet.has(column.name) ? t('toolbar.showColumn') : t('headerMenu.hide')"
          @click.stop="emit('toggle', column.name)"
        />
        <UiIconButton
          v-if="!hiddenSet.has(column.name)"
          size="xs"
          data-row-action
          class="shrink-0"
          :class="pinnedSet.has(column.name) ? 'text-foreground' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'"
          :icon="pinnedSet.has(column.name) ? Pin : PinOff"
          :title="pinnedSet.has(column.name) ? t('headerMenu.unfreeze') : t('headerMenu.freeze')"
          @click.stop="emit('pin', column.name)"
        />
        <span v-else class="size-4 shrink-0" />
        <button
          type="button"
          class="min-w-0 flex-1 cursor-pointer rounded text-left focus-visible:ring-1 focus-visible:ring-ring"
          :class="hiddenSet.has(column.name) ? 'text-muted-foreground/50' : ''"
          :aria-describedby="columnDetails?.column === column ? detailsId : undefined"
          @mouseenter="showColumnDetails($event, column)"
          @mouseleave="leaveColumn"
          @focus="showColumnDetails($event, column)"
          @blur="hideColumnDetails"
          @keydown.esc="hideColumnDetails"
        >
          <UiColumnLabel :column="column" :highlight-pattern="highlightPattern">
            <Link2 v-if="relationSet.has(column.name)" class="size-3 shrink-0 text-primary" />
          </UiColumnLabel>
        </button>
        <UiIconButton
          v-if="filteredColumns"
          size="xs"
          data-row-action
          class="shrink-0"
          :class="filteredSet.has(column.name) ? '[&>svg]:text-foreground' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'"
          :icon="Funnel"
          :title="t('filter.addVisualFilter')"
          @click.stop="onFilterClick(column.name, $event)"
        />
        <!-- sort cycle: match the header and keep its slot when hidden. -->
        <span
          data-row-action
          class="flex shrink-0 items-center text-foreground"
          @click.stop="!hiddenSet.has(column.name) && emit('sort', column.name)"
        >
          <UiIconButton
            v-if="!hiddenSet.has(column.name)"
            size="xs"
            :class="sortByColumn.has(column.name) ? '[&>svg]:text-foreground' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'"
            :icon="sortByColumn.get(column.name)?.icon ?? ArrowUpDown"
            :title="sortByColumn.get(column.name)?.action ?? t('headerMenu.sortAsc')"
          />
          <span v-else class="flex size-4 items-center justify-center">
            <component v-if="sortByColumn.has(column.name)" :is="sortByColumn.get(column.name)?.icon" class="size-3" />
          </span>
          <span v-if="sortByColumn.size > 1" class="min-w-3 text-3xs tabular-nums">
            {{ sortByColumn.get(column.name)?.priority }}
          </span>
        </span>
      </div>
      <!-- the lifted row's slot: siblings reflow around it via flex
           order (rows carry order = index + 1 while a drag runs) -->
      <div
        v-if="draggingName"
        :style="{ order: insertBeforeIndex ?? matches.length, height: placeholderHeight + 'px' }"
        class="mx-1 shrink-0 rounded border border-dashed border-primary/40 bg-primary/5"
      />
      <div v-if="matches.length === 0" class="px-2 py-1.5 text-2xs text-muted-foreground/60">
        {{ t('toolbar.noColumnsMatch') }}
      </div>
    </div>

    <UiColumnDetails
      v-if="columnDetails"
      :details-id="detailsId"
      :anchor="columnDetails.anchor"
      :column="columnDetails.column"
      @enter="cancelDetailsTimer"
      @close="hideColumnDetails"
    />
    <UiEditMenu
      :input="searchField?.inputEl ?? null"
      :open="!!editMenu"
      :x="editMenu?.x ?? 0"
      :y="editMenu?.y ?? 0"
      @close="editMenu = null"
    />
  </div>
</template>
