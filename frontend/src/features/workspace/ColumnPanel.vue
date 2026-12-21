<script setup lang="ts">
/**
 * The grid header turned vertical: every column of the result set as a
 * manageable row. The header stays the reading surface hugging the
 * data; this panel is the management surface — same verbs, same
 * single state, different projection. Idle rows keep their icons
 * hidden — actions surface on hover, only set states (hidden, pinned,
 * sorted) stay on. Click a row to jump to its column (a hidden one
 * reappears on the way); the eye toggles
 * visibility in place; the inline button cycles the sort; rows
 * drag to reorder the grid's columns themselves (the tab strip's
 * lift-and-reflow: the grabbed row follows the pointer, siblings
 * make way around the slot; the reset button, shown only while an
 * arrangement exists, returns the table's own); beside the search,
 * the set-level hide/show-everything button. Runs along the table's
 * left edge at its full height, so changes are seen at once; search narrows
 * wide tables.
 */
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Pin,
  PinOff,
  RotateCcw,
  Search,
} from 'lucide-vue-next'
import type { ColumnMeta } from '@/api/metadata'
import UiInput from '@/components/ui/UiInput.vue'
import UiEditMenu from '@/components/ui/UiEditMenu.vue'
import { applyOrder } from '@/components/grid/columnSizing'
import { usePanelRowDrag } from './usePanelRowDrag'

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
  /** The standing sort (single column), shared with the header. */
  sort: { column: string; dir: 'asc' | 'desc' } | null
}>()
const emit = defineEmits<{
  locate: [name: string]
  sort: [name: string]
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
const matches = computed(() => {
  const ordered = applyOrder(props.columns, props.columnOrder ?? null)
  const needle = search.value.trim().toLowerCase()
  if (!needle) return ordered
  return ordered.filter((column) => column.name.toLowerCase().includes(needle))
})
const hiddenSet = computed(() => new Set(props.hiddenColumns))
const pinnedSet = computed(() => new Set(props.pinnedColumns ?? []))
const relationSet = computed(() => new Set(props.relationColumns))
const allHidden = computed(
  () => props.columns.length > 0 && props.hiddenColumns.length >= props.columns.length,
)

/** The width is the list's own max-content (the longest column name
 *  and its row furniture, measured by the layout engine), capped so
 *  mega-names truncate instead of eating the grid. */
const panelWidth = 'min(max-content, 20rem)'

/** The row's sort icon state: the active column shows its direction,
 *  others offer the cycle on hover (none → asc → desc → none, the
 *  header's own three states). */
function sortStateOf(name: string): 'asc' | 'desc' | null {
  return props.sort?.column === name ? props.sort.dir : null
}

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
  if (pinnedSet.value.has(name)) return
  onRowPointerDown(event, name)
}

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
</script>

<template>
  <div
    class="flex min-w-40 shrink-0 flex-col border-r border-seam bg-popover/40"
    :style="{ width: panelWidth }"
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

    <div ref="listEl" class="flex min-h-0 flex-1 flex-col overflow-y-auto p-1">
      <!-- v-memo: every row keeps one order style for the whole drag,
           so a slot flip re-renders the placeholder alone instead of
           diffing every row — the row count is what a flip otherwise
           costs. The deps are the row's own reads: the state sets,
           the column and its index, the drag state, the locale of the
           titles. The memo rides the v-for element itself — on a
           child of the loop's template it never engages. -->
      <button
        v-for="(column, index) in matches"
        :key="column.name"
        v-memo="[column, index, draggingName, hiddenSet, pinnedSet, relationSet, sort, locale]"
        :data-col-name="column.name"
        :style="draggingName ? { order: index + 1 } : undefined"
        class="group flex w-full cursor-pointer select-none items-center gap-1.5 rounded px-1.5 py-1.5 text-left hover:bg-foreground/5"
        @pointerdown="onRowPress($event, column.name)"
        @click="emit('locate', column.name)"
        @contextmenu.prevent.stop="
          hiddenSet.has(column.name) || emit('menu', { x: $event.clientX, y: $event.clientY, name: column.name })
        "
      >
        <!-- the eye toggles visibility in place; the row click keeps
             its jump meaning, so the toggle stops propagation -->
        <button
          type="button"
          data-row-action
          class="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-foreground/5"
          :title="hiddenSet.has(column.name) ? t('toolbar.showColumn') : t('headerMenu.hide')"
          @click.stop="emit('toggle', column.name)"
        >
          <Eye v-if="!hiddenSet.has(column.name)" class="size-3 text-muted-foreground opacity-0 group-hover:opacity-100" />
          <EyeOff v-else class="size-3 text-muted-foreground" />
        </button>
        <!-- the pin freezes the column into the pane — the fast, always
             visible entry (the menu's freeze item is the same verb);
             hidden columns carry no pane slot to read, so it waits
             until the column is back -->
        <button
          v-if="!hiddenSet.has(column.name)"
          type="button"
          data-row-action
          class="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-foreground/5"
          :title="pinnedSet.has(column.name) ? t('headerMenu.unfreeze') : t('headerMenu.freeze')"
          @click.stop="emit('pin', column.name)"
        >
          <Pin v-if="pinnedSet.has(column.name)" class="size-3 text-foreground" />
          <PinOff v-else class="size-3 text-muted-foreground opacity-0 group-hover:opacity-100" />
        </button>
        <span v-else class="inline-block size-4 shrink-0" />
        <KeyRound v-if="column.is_primary" class="size-3 shrink-0 text-warning-text" />
        <Link2 v-else-if="relationSet.has(column.name)" class="size-3 shrink-0 text-primary" />
        <span
          class="truncate font-mono text-xs"
          :class="hiddenSet.has(column.name) ? 'text-muted-foreground/50' : ''"
        >
          {{ column.name }}
        </span>
        <!-- sort cycle: hidden columns carry no visible order to
             read — show it once the column is back -->
        <template v-if="!hiddenSet.has(column.name)">
          <ArrowUp
            v-if="sortStateOf(column.name) === 'asc'"
            data-row-action
            class="ml-auto size-3 shrink-0 text-foreground"
            @click.stop="emit('sort', column.name)"
          />
          <ArrowDown
            v-else-if="sortStateOf(column.name) === 'desc'"
            data-row-action
            class="ml-auto size-3 shrink-0 text-foreground"
            @click.stop="emit('sort', column.name)"
          />
          <ArrowUpDown
            v-else
            data-row-action
            class="ml-auto size-3 shrink-0 text-muted-foreground/60 opacity-0 group-hover:opacity-100 hover:text-foreground"
            @click.stop="emit('sort', column.name)"
          />
        </template>
        <span v-else class="ml-auto inline-block size-3 shrink-0" />
      </button>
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

    <UiEditMenu
      :input="searchField?.inputEl ?? null"
      :open="!!editMenu"
      :x="editMenu?.x ?? 0"
      :y="editMenu?.y ?? 0"
      @close="editMenu = null"
    />
  </div>
</template>
