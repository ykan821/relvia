<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowDown, ArrowUp, Check, ChevronDown, GripVertical, Plus, Search, X } from 'lucide-vue-next'
import { ComboboxContent, ComboboxInput, ComboboxItem, ComboboxRoot } from 'reka-ui'
import type { ColumnMeta } from '@/api/metadata'
import type { SortTerm } from '@/api/query'
import UiButton from '@/components/ui/UiButton.vue'
import UiColumnLabel from '@/components/ui/UiColumnLabel.vue'
import UiEditMenu from '@/components/ui/UiEditMenu.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import { OPTION_ROW_CLASS, useListHoverGuard } from '@/components/ui/optionRow'
import { formatColumnType } from '@/lib/mysqlTypes'
import { escapePatternText } from '@/lib/searchCore'
import { usePanelRowDrag } from './usePanelRowDrag'

const props = defineProps<{
  initialIndex?: number
  order: SortTerm[]
  columns: ColumnMeta[]
  preview: (order: SortTerm[]) => string
  rows: number
}>()
const emit = defineEmits<{
  save: [order: SortTerm[], run: boolean]
  cancel: []
}>()

const { t } = useI18n()
const terms = ref(props.order.map((term) => ({ ...term })))
const queryPreview = computed(() => props.preview(terms.value))
const listEl = useTemplateRef<HTMLElement>('listEl')
const addButton = useTemplateRef<InstanceType<typeof UiButton>>('addButton')
const onListPointerMove = useListHoverGuard()
const menuInput = ref<HTMLInputElement | null>(null)
const editMenu = ref<{ x: number; y: number } | null>(null)

// The slot after the last term adds a column. Every other slot keeps
// its direction and priority when the user chooses a replacement.
const editing = ref<number | null>(props.initialIndex ?? null)
const search = ref('')
const selected = computed(() => new Set(terms.value.map((term) => term.column)))
const canAdd = computed(() => props.columns.some((column) => !selected.value.has(column.name)))
const invalid = computed(() => {
  const names = new Set(props.columns.map((column) => column.name))
  return terms.value.find((term) => !names.has(term.column))
})
const current = computed(() => editing.value === null ? undefined : terms.value[editing.value]?.column)
const choices = computed(() => {
  const needle = search.value.trim().toLowerCase()
  return props.columns.filter(({ name }) =>
    (name === current.value || !selected.value.has(name)) && name.toLowerCase().includes(needle),
  )
})
const highlightPattern = computed(() => {
  const text = escapePatternText(search.value.trim()).replaceAll('*', '\\*')
  return text ? new RegExp(`(${text})`, 'id') : null
})

let opener: HTMLElement | null = null
function choose(index: number, event: MouseEvent) {
  opener = event.currentTarget as HTMLElement
  search.value = ''
  editing.value = editing.value === index ? null : index
}

function cancelChoice(event?: KeyboardEvent) {
  if (event?.isComposing) return
  const index = editing.value
  editing.value = null
  if (!opener && index !== null) focusRule(index)
  else void nextTick(() => opener?.focus())
}

function onSearchKey(event: KeyboardEvent) {
  if (event.isComposing || event.key === 'Home' || event.key === 'End') event.stopPropagation()
}

function openEditMenu(event: MouseEvent) {
  menuInput.value = event.currentTarget as HTMLInputElement
  editMenu.value = { x: event.clientX, y: event.clientY }
}

function focusRule(index: number) {
  void nextTick(() => {
    const handle = listEl.value?.querySelectorAll<HTMLButtonElement>('[data-reorder]')[index]
    if (handle) handle.focus()
    else addButton.value?.$el.focus()
  })
}

function pick(column: string) {
  const index = editing.value
  if (index === null || !choices.value.some((choice) => choice.name === column)) return
  terms.value.splice(index, 1, { column, dir: terms.value[index]?.dir ?? 'asc' })
  editing.value = null
  focusRule(index)
}

function remove(index: number, count = 1) {
  editing.value = null
  terms.value.splice(index, count)
  focusRule(Math.min(index, terms.value.length - 1))
}

function move(from: number, to: number) {
  if (from < 0 || to < 0 || to >= terms.value.length || from === to) return
  editing.value = null
  terms.value.splice(to, 0, ...terms.value.splice(from, 1))
  focusRule(to)
}

const { draggingName, insertBeforeIndex, placeholderHeight, onRowPointerDown } =
  usePanelRowDrag(listEl, (column, before) => {
    const from = terms.value.findIndex((term) => term.column === column)
    const slot = before ?? terms.value.length
    move(from, slot > from ? slot - 1 : slot)
  })

// The popover wrapper positions the fixed row in its own coordinate space.
let dragOffset = ''
function startDrag(event: PointerEvent, column: string) {
  const wrapper = listEl.value?.closest<HTMLElement>('[data-reka-popper-content-wrapper]')
  const rect = wrapper?.getBoundingClientRect()
  dragOffset = rect ? `${-rect.left}px ${-rect.top}px` : ''
  onRowPointerDown(event, column)
}

function save(run: boolean) {
  emit('save', terms.value.map((term) => ({ ...term })), run)
}
</script>

<template>
  <div class="flex min-h-0 flex-col">
    <section class="flex min-h-0 flex-col gap-2 overflow-auto p-3 text-xs [&>*]:shrink-0">
      <div
        v-if="terms.length"
        ref="listEl"
        class="flex max-h-56 flex-col overflow-y-auto"
        @keydown.esc="draggingName && $event.preventDefault()"
      >
        <div
          v-for="(term, index) in terms"
          :key="term.column"
          :data-col-name="term.column"
          class="flex shrink-0 items-center gap-1.5 rounded p-1"
          :class="{ 'bg-card shadow-2': draggingName === term.column }"
          :style="draggingName ? { order: index + 1, translate: draggingName === term.column ? dragOffset : undefined } : undefined"
        >
          <button
            type="button"
            data-reorder
            class="flex h-(--chrome-control) min-w-8 shrink-0 cursor-grab touch-none items-center gap-1 rounded text-muted-foreground tabular-nums hover:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring"
            :title="t('filter.reorderSort')"
            :aria-label="`${t('filter.reorderSort')} ${index + 1} ${term.column}`"
            @pointerdown="startDrag($event, term.column)"
            @keydown.up.prevent="move(index, index - 1)"
            @keydown.down.prevent="move(index, index + 1)"
          >
            <GripVertical class="size-3" />
            {{ index + 1 }}
          </button>
          <UiButton
            size="sm"
            class="min-w-0 flex-1 focus-visible:ring-1 focus-visible:ring-ring"
            :title="term.column"
            :aria-expanded="editing === index"
            @click="choose(index, $event)"
          >
            <span class="min-w-0 flex-1 truncate text-left">{{ term.column }}</span>
            <ChevronDown class="size-3 shrink-0 text-muted-foreground" />
          </UiButton>
          <UiButton
            size="sm"
            class="focus-visible:ring-1 focus-visible:ring-ring"
            @click="term.dir = term.dir === 'asc' ? 'desc' : 'asc'"
          >
            <component :is="term.dir === 'asc' ? ArrowUp : ArrowDown" class="size-3" />
            {{ term.dir === 'asc' ? t('headerMenu.sortAsc') : t('headerMenu.sortDesc') }}
          </UiButton>
          <UiIconButton :icon="X" :title="t('filter.removeSort')" @click="remove(index)" />
        </div>
        <div
          v-if="draggingName"
          :style="{ order: insertBeforeIndex ?? terms.length, height: placeholderHeight + 'px' }"
          class="mx-1 shrink-0 rounded border border-dashed border-muted-foreground/60 bg-muted"
        />
      </div>

      <div class="flex flex-wrap items-center justify-between gap-1">
        <UiButton
          ref="addButton"
          variant="ghost"
          size="sm"
          :disabled="!canAdd"
          :pressed="editing === terms.length"
          :aria-expanded="editing === terms.length"
          @click="choose(terms.length, $event)"
        >
          <Plus class="size-3" />
          {{ t('filter.addSort') }}
        </UiButton>
        <UiButton v-if="terms.length" variant="ghost" size="sm" @click="remove(0, terms.length)">
          {{ t('filter.clearSort') }}
        </UiButton>
      </div>

      <ComboboxRoot
        v-if="editing !== null"
        :key="editing"
        :open="true"
        :model-value="current"
        ignore-filter
        loop
        :reset-search-term-on-blur="false"
        :reset-search-term-on-select="false"
        class="rounded border border-border p-1"
        @keydown.capture="onSearchKey"
      >
        <div class="flex items-center gap-1">
          <label class="flex h-(--chrome-control) min-w-0 flex-1 items-center gap-1.5 rounded border border-border bg-card px-2 focus-within:border-ring">
            <Search class="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
            <ComboboxInput
              v-model="search"
              auto-focus
              type="search"
              class="h-full min-w-0 flex-1 bg-transparent text-2xs outline-none"
              :aria-label="t('filter.searchFields')"
              :placeholder="t('filter.searchFields')"
              spellcheck="false"
              @contextmenu.prevent.stop="openEditMenu"
            />
          </label>
          <UiIconButton :icon="X" :title="t('edit.cancel')" @click="cancelChoice()" />
        </div>
        <ComboboxContent
          class="mt-1 max-h-48 overflow-y-auto"
          :hide-when-empty="false"
          :aria-label="t('filter.fieldHeader')"
          @pointermove.capture="onListPointerMove"
          @escape-key-down.prevent="cancelChoice"
        >
          <p v-if="!choices.length" class="px-2 py-1 text-2xs text-muted-foreground">{{ t('filter.noMatchingFields') }}</p>
          <ComboboxItem
            v-for="column in choices"
            :key="column.name"
            v-memo="[column, highlightPattern, current]"
            :value="column.name"
            :text-value="column.name"
            class="shrink-0 [content-visibility:auto] [contain-intrinsic-block-size:auto_1.75rem]"
            :class="OPTION_ROW_CLASS"
            :title="column.name"
            @mousedown.left.prevent
            @select.prevent="pick(column.name)"
          >
            <UiColumnLabel :column="column" :highlight-pattern="highlightPattern" class="flex-1" />
            <span class="max-w-[40%] shrink-0 truncate text-3xs text-muted-foreground" :title="column.type">
              {{ formatColumnType(column.type) }}
            </span>
            <Check v-if="current" class="size-3 shrink-0 text-info-text" :class="{ invisible: column.name !== current }" />
          </ComboboxItem>
        </ComboboxContent>
        <UiEditMenu
          :input="menuInput"
          :open="!!editMenu"
          :x="editMenu?.x ?? 0"
          :y="editMenu?.y ?? 0"
          @close="editMenu = null"
        />
      </ComboboxRoot>

      <p v-if="invalid" role="alert" class="select-text wrap-anywhere text-error-text">{{ t('filter.invalidColumn', { column: invalid.column }) }}</p>
      <details v-else>
        <summary class="cursor-pointer text-muted-foreground">{{ t('filter.preview') }}</summary>
        <pre class="mt-1 max-h-40 select-text overflow-auto rounded bg-muted/45 p-2 font-mono whitespace-pre-wrap wrap-anywhere">{{ queryPreview }}</pre>
      </details>
    </section>

    <footer class="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-muted/45 px-3 py-2">
      <span class="mr-auto self-center text-xs text-muted-foreground">{{ t('filter.currentRows', { count: rows }) }}</span>
      <UiButton size="sm" variant="ghost" @click="emit('cancel')">{{ t('edit.cancel') }}</UiButton>
      <UiButton size="sm" @click="save(false)">{{ t('filter.saveDraft') }}</UiButton>
      <UiButton size="sm" variant="primary" :disabled="!!invalid" @click="save(true)">{{ t('filter.applyRun') }}</UiButton>
    </footer>
  </div>
</template>
