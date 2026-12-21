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
import { KeyRound, Link2 } from 'lucide-vue-next'
import { ComboboxContent, ComboboxInput, ComboboxItem, ComboboxRoot } from 'reka-ui'
import {
  highlightSpans,
  validateWhere,
  type HighlightSpan,
  type ParseFailure,
} from './whereParser'
import type { ColumnMeta } from '@/api/metadata'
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

// The run button lives in the action row below the field; it drives
// the draft through this handle instead of leaking it out.
defineExpose({ run })

const relationSet = computed(() => new Set(props.relationColumns))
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
  <div class="flex min-h-7 items-center gap-2 px-2 py-1">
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
          <div class="relative flex min-h-7 min-w-0 flex-1 items-center rounded border border-border bg-card px-1.5 py-0.5 focus-within:border-ring">
            <ComboboxInput v-model="draft" as-child>
              <input
                ref="inputEl"
                class="h-6 min-w-0 flex-1 bg-transparent font-mono text-xs caret-foreground outline-none selection:bg-primary/30"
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
            <div
              v-if="!composing && draft !== ''"
              ref="backdropEl"
              aria-hidden="true"
              class="pointer-events-none absolute inset-y-0 left-1.5 right-1.5 flex items-center overflow-hidden font-mono text-xs whitespace-pre"
            >
              <span v-for="(span, index) in highlightSegments" :key="index" :class="spanClass(span)">{{ span.text }}</span>
            </div>

            <!-- run + clear sit in the action row below the field -->
          </div>

          <!-- completion popup: anchored below the field; it may cover the
               action row for a moment — acting on those buttons implies
               this popup is already closed. The primitive owns the mount
               (Presence on `open`), the outside-press/Esc dismissal and
               the listbox ARIA. -->
          <ComboboxContent
            class="absolute left-0 top-full z-40 mt-1 w-72 rounded-md border border-border bg-(--head) p-1 text-2xs shadow-2"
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
                  <span class="ml-auto text-3xs text-muted-foreground">{{ t(operator.label) }}</span>
                </ComboboxItem>
              </template>
              <!-- column items -->
              <template v-else>
                <ComboboxItem
                  v-for="column in columnMatches"
                  :key="column.name"
                  :value="column.name"
                  :class="OPTION_ROW_CLASS"
                  @mousedown.left.prevent
                  @select.prevent="onColumnSelect($event, column)"
                >
                  <KeyRound v-if="column.is_primary" class="size-3 shrink-0 text-warning-text" />
                  <Link2 v-else-if="relationSet.has(column.name)" class="size-3 shrink-0 text-primary" />
                  <span
                    class="min-w-0 flex-1 truncate font-mono"
                    :class="column.is_primary ? 'font-semibold' : ''"
                    :title="column.name"
                  >{{ column.name }}</span>
                  <span
                    class="ml-auto max-w-[40%] shrink-0 truncate font-mono text-3xs text-muted-foreground"
                    :title="column.type"
                  >{{ column.type }}</span>
                </ComboboxItem>
              </template>
            </div>
          </ComboboxContent>
        </ComboboxRoot>
      </div>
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
