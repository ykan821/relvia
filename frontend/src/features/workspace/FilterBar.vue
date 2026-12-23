<script setup lang="ts">
/**
 * Free-WHERE filter bar: transparent input text over a colored backdrop
 * (token colors + the unknown-column squiggle), the completion popup
 * (useWhereCompletion), and run. The popup's walk, dismissal and ARIA
 * come from Reka UI's Combobox primitive (ignore-filter: the two
 * suggestion stages are ours); the session composable keeps the
 * stages, the splice and Tab completion. The tab (TablePage) owns the
 * text; this bar is controlled.
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatColumnType } from '@/lib/mysqlTypes'
import { Filter, Link2 } from 'lucide-vue-next'
import { ComboboxContent, ComboboxInput, ComboboxItem, ComboboxRoot } from 'reka-ui'
import { highlightSpans, validateWhere, type HighlightSpan, type ParseFailure } from './whereParser'
import type { ColumnMeta } from '@/api/metadata'
import { highlightRegExp } from '@/lib/searchCore'
import UiColumnLabel from '@/components/ui/UiColumnLabel.vue'
import UiEditMenu from '@/components/ui/UiEditMenu.vue'
import { OPTION_HEADER_CLASS, OPTION_ROW_CLASS, useListHoverGuard } from '@/components/ui/optionRow'
import { useWhereCompletion } from './useWhereCompletion'

const props = defineProps<{
  /** The tab-owned WHERE text — this bar is controlled. */
  text: string
  /** Column metadata of this table (completion + existence check). */
  columns: ColumnMeta[]
  /** Relation-endpoint column names of THIS table (link icon). */
  relationColumns: string[]
}>()
const emit = defineEmits<{
  /** Commit the (possibly edited) text and run — Enter. */
  run: [text: string]
}>()

const { t } = useI18n()

const draft = ref(props.text)
const inputEl = ref<HTMLInputElement | null>(null)

// --- IME composition: the backdrop hides while a composition runs ---
const composing = ref(false)

/** A programmatic draft write (a pick splice, injected text) replaces
 *  the DOM value under any live IME composition; Chromium then drops
 *  the composition WITHOUT a compositionend, and the primitive's
 *  input deferral wedges on its stale composing flag — every later
 *  keystroke lands in the DOM but never reaches the draft, and each
 *  re-render patches the frozen draft back (the "deletion won't
 *  stick" loop). Dispatching compositionend ourselves clears the
 *  regime on both sides; the real composition is already gone — the
 *  value write killed it. */
function endComposition(): void {
  if (!composing.value || !inputEl.value) return
  inputEl.value.dispatchEvent(new CompositionEvent('compositionend'))
}

function run(): void {
  reset() // committing the text ends the suggestion session
  emit('run', draft.value.trim())
}

/** The walk's cursor as a value — Tab completion resolves against it. */
const highlighted = ref<string | null>(null)
function onHighlight(item: { value: unknown } | undefined): void {
  highlighted.value = typeof item?.value === 'string' ? item.value : null
}

const {
  completion: session,
  active,
  operatorMatches,
  columnMatches,
  sync: onCaret,
  onFocus,
  reset,
  pick,
  onKeydown,
} = useWhereCompletion({
  draft,
  inputEl,
  highlighted,
  columns: computed(() => props.columns),
  onRun: run,
  onSplice: endComposition,
})

/** The dismissal channel (outside press, Esc, blur-away): closing the
 *  popup ends the suggestion session. */
function onRootOpenChange(value: boolean): void {
  if (!value) reset()
}

/** Home/End keep their native caret movement — the primitive would
 *  spend them on the walk. */
function onBeforeInputKeys(event: KeyboardEvent): void {
  if (event.key === 'Home' || event.key === 'End') event.stopPropagation()
}

/** Leaving the bar clears the recorded cursor value, mirroring the
 *  primitive's cursor clear (the walk's leave event is not forwarded
 *  by the Combobox root): a stale value would let Tab complete a row
 *  the pointer already left. */
function onWalkLeave(): void {
  highlighted.value = null
}

/** The ComboboxItem select payload: a CustomEvent whose detail wraps
 *  the origin — the walk's Enter arrives as the primitive's synthetic
 *  click on the highlighted row (detail 0), a pointer pick as a real
 *  click (detail >= 1). */
type ColumnSelectEvent = CustomEvent<{ originalEvent: MouseEvent }>

/** Enter on a column row: accept only when it would change the text —
 *  a fully typed name means the key wants to RUN, not "complete" into
 *  itself. The empty field reads the same way: the list opened on its
 *  own when the field took focus, so the walk's auto-park on the
 *  first row carries no intent — Enter there runs (walking back to
 *  that row reads as no intent too; a walked-to other row still
 *  accepts). The rule is a keyboard rule: a pointer pick always
 *  accepts, parked row or not. (Operator rows always change the text;
 *  the splice handles the fragment.) */
function onColumnSelect(event: ColumnSelectEvent, column: ColumnMeta): void {
  const keyboard = event.detail.originalEvent.detail === 0
  if (keyboard && draft.value === '' && column.name === columnMatches.value[0]?.name) {
    run()
    return
  }
  if (column.name !== session.word) pick(column.name)
  else run()
}

watch(
  () => props.text,
  (text) => {
    draft.value = text
    endComposition() // injected text replaces the DOM value the same way a splice does
    reset() // injected text resets the suggestion session
  },
)

// The run button lives beside the field in the query strip; it drives
// the draft through this handle instead of leaking it out.
defineExpose({ run })

const relationSet = computed(() => new Set(props.relationColumns))
const highlightPattern = computed(() => highlightRegExp(session.word))
const onListPointerMove = useListHoverGuard()

// --- syntax highlight: transparent input text over a colored backdrop
// (same font/padding → mono glyphs align exactly) ---
const backdropEl = ref<HTMLElement | null>(null)
const highlightSegments = computed(() => highlightSpans(draft.value))
const parseError = computed<ParseFailure | null>(() => validateWhere(draft.value))
const columnSet = computed(() => new Set(props.columns.map((column) => column.name)))

/** Token → color: language words colored, identifiers stay neutral
 *  (they are data, not syntax); unknown ones get the spell-check
 *  squiggle — but only on text we fully parsed (idents inside a
 *  subquery are not ours to judge). */
function spanClass(span: HighlightSpan): string {
  if (span.kind === 'keyword') return 'text-[var(--syntax-keyword)]'
  if (span.kind === 'string') return 'text-success-text'
  if (span.kind === 'number') return 'text-warning-text'
  if (span.kind === 'op') return 'text-muted-foreground'
  if (span.kind === 'ident' && !parseError.value) {
    const name = span.text.replace(/^`|`$/g, '')
    if (!columnSet.value.has(name)) {
      return 'underline decoration-error decoration-wavy underline-offset-2'
    }
  }
  return ''
}

/** The input scrolls internally when the text overflows; the backdrop
 *  layer follows. */
function syncBackdropScroll(event: Event): void {
  const el = event.target as HTMLInputElement
  if (backdropEl.value) {
    backdropEl.value.style.transform = `translateX(${-el.scrollLeft}px)`
  }
}

// --- context menu: the app's own edit menu, not the WebView default ---
const editMenu = ref<{ x: number; y: number } | null>(null)

function onInputContext(event: MouseEvent): void {
  editMenu.value = { x: event.clientX, y: event.clientY }
}
</script>

<template>
  <div class="min-w-0 flex-1">
    <div class="relative">
      <ComboboxRoot
        :open="active"
        ignore-filter
        loop
        :reset-search-term-on-blur="false"
        :reset-search-term-on-select="false"
        @update:open="onRootOpenChange"
        @highlight="onHighlight"
        @keydown.capture="onBeforeInputKeys"
        @pointerleave="onWalkLeave"
      >
        <label
          class="relative flex h-(--chrome-control) min-w-0 flex-1 cursor-text items-center rounded border border-border bg-card px-1.5 transition-colors focus-within:border-ring @max-[28rem]:px-1"
        >
          <Filter class="mr-1.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span class="relative flex h-full min-w-0 flex-1 overflow-hidden">
            <ComboboxInput v-model="draft" as-child>
              <input
                ref="inputEl"
                :aria-label="t('cellMenu.filter')"
                class="h-full min-w-0 flex-1 bg-transparent font-mono text-xs caret-foreground outline-none selection:bg-primary/30"
                :class="composing ? 'text-foreground' : 'text-transparent'"
                spellcheck="false"
                @keydown="onKeydown"
                @input="onCaret"
                @click="onCaret"
                @focus="onFocus"
                @scroll="syncBackdropScroll"
                @compositionstart="composing = true"
                @compositionend="composing = false"
                @contextmenu.prevent.stop="onInputContext"
              />
            </ComboboxInput>
            <!-- colored backdrop: mirrors the input's font and padding so
                   the mono glyphs align; hidden during IME composition. -->
            <span
              v-if="!composing && draft !== ''"
              ref="backdropEl"
              aria-hidden="true"
              class="pointer-events-none absolute inset-y-0 left-0 flex w-max items-center font-mono text-xs whitespace-pre"
            >
              <span
                v-for="(span, index) in highlightSegments"
                :key="index"
                :class="spanClass(span)"
                >{{ span.text }}</span
              >
            </span>
          </span>
        </label>

        <!-- completion popup: anchored below the field; the primitive
               owns the mount (Presence on `open`), the outside-press/Esc
               dismissal and the listbox ARIA. -->
        <ComboboxContent
          class="absolute top-full left-0 z-40 mt-1 w-72 max-w-[calc(100cqw-1rem)] rounded-md border border-border bg-popover p-1 text-2xs shadow-2"
          @pointermove.capture="onListPointerMove"
        >
          <div :class="[OPTION_HEADER_CLASS, 'border-b border-border']">
            {{ t(session.afterColumn ? 'filter.operatorHeader' : 'filter.fieldHeader') }}
          </div>
          <div class="max-h-56 overflow-auto">
            <!-- operator items (after a known column); the press keeps
                   the input focused (prevent) so the splice parks the
                   caret, not the row -->
            <template v-if="session.afterColumn">
              <ComboboxItem
                v-for="operator in operatorMatches"
                :key="operator.insert"
                :value="operator.insert"
                :class="OPTION_ROW_CLASS"
                @mousedown.left.prevent
                @select.prevent="pick(operator.insert, true)"
              >
                <span class="font-mono font-semibold">{{ operator.insert }}</span>
                <span class="ml-auto max-w-[40%] truncate text-3xs text-muted-foreground" :title="t(operator.label)">
                  {{ t(operator.label) }}
                </span>
              </ComboboxItem>
            </template>
            <!-- Keep all options available to keyboard navigation while the
                 browser skips layout and paint for distant rows. -->
            <template v-else>
              <ComboboxItem
                v-for="column in columnMatches"
                :key="column.name"
                v-memo="[column, highlightPattern, relationSet]"
                :value="column.name"
                :text-value="column.name"
                class="[content-visibility:auto] [contain-intrinsic-block-size:auto_1.75rem]"
                :class="OPTION_ROW_CLASS"
                @mousedown.left.prevent
                @select.prevent="onColumnSelect($event, column)"
              >
                <UiColumnLabel
                  :column="column"
                  :highlight-pattern="highlightPattern"
                  class="flex-1"
                  :title="column.name"
                >
                  <Link2 v-if="relationSet.has(column.name)" class="size-3 shrink-0 text-primary" />
                </UiColumnLabel>
                <span
                  class="ml-auto max-w-[40%] shrink-0 truncate text-3xs text-muted-foreground"
                  :title="formatColumnType(column.type)"
                  >{{ formatColumnType(column.type) }}</span
                >
              </ComboboxItem>
            </template>
          </div>
        </ComboboxContent>
      </ComboboxRoot>
    </div>

    <UiEditMenu
      :input="inputEl"
      :open="!!editMenu"
      :x="editMenu?.x ?? 0"
      :y="editMenu?.y ?? 0"
      @close="editMenu = null"
    />
  </div>
</template>
