<script setup lang="ts">
/**
 * Search panel (pattern layer): the spotlight-style prompt for the
 * Search Everywhere convention — type a fragment of a name, arrow to
 * an entry, Enter runs it. The query reads through the shared
 * segmented wildcard reader (lib/searchCore — space, % or * split the
 * segments); matches rank by quality (searchFilter: title prefix,
 * title infix, keyword-only) and the render cap cuts the ranked list.
 * Focus, the keyboard walk, enter/escape and outside-press dismissal
 * come from Reka UI's Combobox primitive (ignore-filter: the ranked
 * list is ours); the panel keeps the filter debounce and decides what
 * a run means. Entries and their actions stay with the host sources —
 * run carries the item back untouched, and the panel reads only the
 * display fields.
 */
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Command, PlugZap, Search, Table as TableIcon, X } from 'lucide-vue-next'
import { ComboboxContent, ComboboxInput, ComboboxItem, ComboboxRoot } from 'reka-ui'
import { highlightRegExp, nameParts } from '@/lib/searchCore'
import { filterEntries } from './searchFilter'
import { OPTION_HEADER_CLASS, OPTION_ROW_CLASS, useListHoverGuard } from './optionRow'

export interface SearchItem {
  id: string
  title: string
  /** Extra searchable text, not displayed; a hit here ranks last. */
  keywords?: string
  /** Right-aligned hint: a shortcut, a host, or a connection name. */
  label?: string
  /** Render the right-aligned hint in monospace (shortcuts, host:port). */
  labelMono?: boolean
  /** Visual kind for the leading icon. */
  kind?: 'command' | 'connection' | 'table'
  group: string
  planned?: boolean
  /** Keep the panel open after running — entries that continue the
   *  session in place (a connection whose tables land while open). */
  keepOpen?: boolean
  /** Identifier rows (table names) render mono; UI text renders sans. */
  mono?: boolean
  /** The owning source's id; opaque to the panel — the dispatcher
   *  reads it on run. */
  sourceId: string
}

const props = defineProps<{
  open: boolean
  items: SearchItem[]
}>()

const emit = defineEmits<{
  run: [item: SearchItem]
  close: []
}>()

const { t } = useI18n()

const query = ref('')
/** The walk's cursor element — the no-highlight Enter path reads it. */
const comboboxRoot = useTemplateRef<{
  highlightedElement?: HTMLElement
  highlightItem?: (value: unknown) => void
}>('comboboxRoot')
const onListPointerMove = useListHoverGuard()

// Typing filters a corpus that can hold tens of thousands of table
// entries, so the filter waits out a short pause (per keystroke a
// full scan is wasted when the user is mid-word). Clearing is
// immediate — Esc and the reopen reset must not lag.
const FILTER_DEBOUNCE_MS = 120
let debounceTimer = 0
const debouncedQuery = ref('')

watch(query, (value) => {
  clearTimeout(debounceTimer)
  if (!value) {
    debouncedQuery.value = ''
    return
  }
  debounceTimer = window.setTimeout(() => (debouncedQuery.value = value), FILTER_DEBOUNCE_MS)
})

/** Render cap: the corpus is unbounded (an instance can carry tens of
 *  thousands of tables) and the list is a plain v-for — the cap is what
 *  keeps opening and typing off the DOM cliff. The cap cuts the ranked
 *  list, so its prefix is the best-ranked matches; the remainder count
 *  reads below the list. */
const MAX_RESULTS = 200
const filterResult = computed(() => filterEntries(props.items, debouncedQuery.value, MAX_RESULTS))
const filtered = computed(() => filterResult.value.list)
const omittedCount = computed(() => filterResult.value.omitted)

// The title's matched stretches, from the same query the filter ran.
// A hit that landed in the keywords only leaves the title whole — the
// pattern does not match the title alone.
const highlightPattern = computed(() => highlightRegExp(debouncedQuery.value))
const isSearching = computed(() => highlightPattern.value !== null)

/** The walk cursor as an entry id (@highlight). */
const cursorId = ref<string | null>(null)
/** The cursor at the last keystroke — the debounced re-rank restores
 *  it when the entry survived: the primitive puts the cursor back on
 *  the first row at every keystroke, and neither a re-rank nor a
 *  landing while walking may yank the cursor away. */
const typedCursorId = ref<string | null>(null)

function onHighlight(item: { value: unknown } | undefined): void {
  cursorId.value = typeof item?.value === 'string' ? item.value : null
}

/** Snapshot before the primitive's reset fires (its highlight-first
 *  lands on the next tick; this handler runs inside the input
 *  event). */
function onInputSnapshot(): void {
  typedCursorId.value = cursorId.value
}

watch(filtered, () => {
  void nextTick(() => {
    const id = typedCursorId.value
    typedCursorId.value = null
    if (!id) return
    if (filtered.value.some((entry) => entry.id === id)) {
      comboboxRoot.value?.highlightItem?.(id)
    }
  })
})

/** True while the walk's Enter is dispatching its select: that run
 *  goes through the flush resolution (the cursor names a position,
 *  and Enter can land inside the debounce window). A pointer click
 *  names its row and runs it as-is. */
let enterSelect = false

/** Capture-phase interception before the input's primitive-bound
 *  handlers: Home/End keep their native caret movement (the primitive
 *  would spend them on the walk), and a clean Enter marks the select
 *  it is about to trigger as a keyboard run. */
function onKeyCapture(event: KeyboardEvent): void {
  if (event.key === 'Home' || event.key === 'End') {
    event.stopPropagation()
  } else if (event.key === 'Enter' && !composing.value && !event.isComposing) {
    enterSelect = true
  }
}

/** Enter can land inside the debounce window (type, Enter, fast), so
 *  a run never reads the stale list: the flush applies the typed
 *  query first, then the entry under the cursor runs if it survived,
 *  otherwise the top-ranked one does. */
function resolveRunTarget(item: SearchItem | null): SearchItem | null {
  clearTimeout(debounceTimer)
  debouncedQuery.value = query.value
  const fresh = filtered.value
  if (item && fresh.some((entry) => entry.id === item.id)) return item
  return fresh[0] ?? null
}

function runEntry(item: SearchItem): void {
  emit('run', item)
  if (!item.keepOpen) emit('close')
}

/** The walk's Enter selects the highlighted row and lands here (the
 *  .prevent keeps the primitive from closing the panel or writing a
 *  selection — the run decides both). */
function onRowSelect(item: SearchItem): void {
  if (!enterSelect) {
    runEntry(item)
    return
  }
  enterSelect = false
  const target = resolveRunTarget(item)
  if (target) runEntry(target)
}

/** Enter with no row under the walk's cursor: the walk has not
 *  highlighted yet, or the last keystroke filtered the cursor's entry
 *  out — the run still reads the flushed list's top entry. */
function onEnter(event: KeyboardEvent): void {
  enterSelect = false
  if (composing.value || event.isComposing) return
  if (comboboxRoot.value?.highlightedElement) return
  event.preventDefault()
  const target = resolveRunTarget(null)
  if (target) runEntry(target)
}

/** The panel owns Escape (stopPropagation: nothing behind the panel
 *  may react to it); during a composition the key belongs to the
 *  IME's cancel. */
function onEscape(event: KeyboardEvent): void {
  if (composing.value || event.isComposing) return
  event.preventDefault()
  event.stopPropagation()
  emit('close')
}

function onRootOpenChange(value: boolean): void {
  if (!value) emit('close')
}

// While an IME composition runs, keydown only reports interim state —
// Enter committing the composition must not run an entry and Escape
// must not close the panel. The flag clears on compositionend, blur,
// and open-state transitions (unmounting the input mid-composition
// can skip compositionend).
const composing = ref(false)

function onInputBlur(): void {
  composing.value = false
}

watch(
  () => props.open,
  (open) => {
    clearTimeout(debounceTimer)
    composing.value = false
    cursorId.value = null
    typedCursorId.value = null
    if (!open) return
    query.value = ''
    debouncedQuery.value = ''
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  clearTimeout(debounceTimer)
})
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="fixed inset-0 z-40 bg-black/15">
      <ComboboxRoot
        ref="comboboxRoot"
        class="absolute top-[15%] left-1/2 w-[40rem] max-w-[90vw] -translate-x-1/2 overflow-hidden rounded-md border border-border bg-popover/90 shadow-3 backdrop-blur-md"
        :open="open"
        ignore-filter
        loop
        :reset-search-term-on-blur="false"
        :reset-search-term-on-select="false"
        @update:open="onRootOpenChange"
        @highlight="onHighlight"
        @keydown.capture="onKeyCapture"
      >
        <div class="flex h-9 items-center gap-2 border-b border-border px-3">
          <Search class="size-3.5 shrink-0 text-muted-foreground/70" />
          <ComboboxInput
            v-model="query"
            auto-focus
            class="h-full min-w-0 flex-1 bg-transparent text-2xs outline-none placeholder:text-muted-foreground/60"
            :placeholder="t('search.placeholder')"
            spellcheck="false"
            @compositionstart="composing = true"
            @compositionend="composing = false"
            @blur="onInputBlur"
            @input="onInputSnapshot"
            @keydown.enter="onEnter"
            @keydown.esc="onEscape"
          />
          <!-- The press keeps the prompt focused (prevent) — clearing
               never moves focus off the typing surface. -->
          <button
            v-if="query"
            type="button"
            class="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
            :aria-label="t('search.clear')"
            @mousedown.left.prevent="query = ''"
          >
            <X class="size-3" />
          </button>
        </div>
        <ComboboxContent class="max-h-96 overflow-auto p-1 text-2xs" @pointermove.capture="onListPointerMove">
          <p v-if="filtered.length === 0" class="px-2 py-4 text-center text-2xs text-muted-foreground">
            {{ t('search.empty') }}
          </p>
          <template v-for="(item, index) in filtered" :key="item.id">
            <div
              v-if="!isSearching && (index === 0 || filtered[index - 1].group !== item.group)"
              :class="[OPTION_HEADER_CLASS, index > 0 ? 'mt-1 border-t border-border/60 pt-1.5' : '']"
            >
              {{ item.group }}
            </div>
            <!-- The press keeps the prompt focused; both the click and
                 the walk's Enter select through the row's select. -->
            <ComboboxItem
              :value="item.id"
              :class="[OPTION_ROW_CLASS, item.planned ? 'text-muted-foreground/60' : '']"
              @mousedown.left.prevent
              @select.prevent="onRowSelect(item)"
            >
              <TableIcon
                v-if="item.kind === 'table'"
                class="size-3 shrink-0 text-(--icon-table)"
              />
              <PlugZap
                v-else-if="item.kind === 'connection'"
                class="size-3 shrink-0 text-muted-foreground"
              />
              <Command
                v-else
                class="size-3 shrink-0 text-muted-foreground/70"
              />
              <span
                class="min-w-0 flex-1 truncate"
                :class="item.mono ? 'font-mono' : ''"
                :title="item.title"
              >
                <span
                  v-for="(part, pi) in nameParts(item.title, highlightPattern)"
                  :key="pi"
                  :class="part.hit ? 'search-hit rounded' : ''"
                >{{ part.text }}</span>
              </span>
              <span
                v-if="item.label"
                class="ml-auto max-w-[28%] shrink-0 truncate text-3xs text-muted-foreground"
                :class="item.labelMono ? 'font-mono' : ''"
                :title="item.label"
              >
                {{ item.label }}
              </span>
              <span
                v-else-if="item.planned"
                class="ml-auto shrink-0 text-3xs text-muted-foreground/60"
              >
                {{ t('editorMenu.planned') }}
              </span>
              <span
                v-else-if="isSearching"
                class="ml-auto max-w-[28%] shrink-0 truncate text-3xs text-muted-foreground/70"
                :title="item.group"
              >
                {{ item.group }}
              </span>
            </ComboboxItem>
          </template>
        </ComboboxContent>
        <p
          v-if="omittedCount > 0"
          class="border-t border-border px-3 py-1.5 text-3xs text-muted-foreground"
        >
          {{ t('search.moreResults', { n: omittedCount.toLocaleString() }) }}
        </p>
      </ComboboxRoot>
    </div>
  </Teleport>
</template>
