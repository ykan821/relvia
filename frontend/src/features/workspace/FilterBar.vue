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
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatColumnType } from '@/lib/mysqlTypes'
import { Link2 } from 'lucide-vue-next'
import { ComboboxContent, ComboboxInput, ComboboxItem, ComboboxRoot } from 'reka-ui'
import { highlightSpans, validateWhere, type HighlightSpan } from './whereParser'
import { parseTableSql } from './tableSql'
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
  'update:text': [text: string]
  /** Commit the (possibly edited) text and run — Enter. */
  run: [text: string]
}>()

const { t } = useI18n()

const draft = ref(props.text)
const inputEl = ref<HTMLInputElement | null>(null)

// A text input drops line breaks. Project each one onto a single space
// so the caret still indexes the original SQL, including line comments.
function singleLine(text: string): string {
  return text.replace(/[\r\n]/g, ' ')
}

const inlineText = computed({
  get: () => singleLine(draft.value),
  set(value: string) {
    const raw = draft.value
    const before = singleLine(raw)
    if (value === before) return
    const caret = inputEl.value?.selectionStart ?? value.length
    // Compare the suffix up to the caret first. Repeated spaces around a
    // newline otherwise make a deletion on either side look identical.
    let end = value.length
    let oldEnd = before.length
    while (end > caret && oldEnd && before[oldEnd - 1] === value[end - 1]) {
      end--
      oldEnd--
    }
    let start = 0
    while (start < end && start < oldEnd && before[start] === value[start]) start++
    while (end > start && oldEnd > start && before[oldEnd - 1] === value[end - 1]) {
      end--
      oldEnd--
    }
    draft.value = raw.slice(0, start) + value.slice(start, end) + raw.slice(oldEnd)
  },
})

function replaceSelection(start: number, end: number, text: string): void {
  draft.value = draft.value.slice(0, start) + text + draft.value.slice(end)
  reset()
  const after = start + text.length
  void nextTick(() => inputEl.value?.setSelectionRange(after, after))
}

function pasteSql(event: ClipboardEvent): void {
  const text = event.clipboardData?.getData('text/plain')
  const input = inputEl.value
  if (!input || !text || !/[\r\n]/.test(text) || composing.value) return
  event.preventDefault()
  replaceSelection(input.selectionStart ?? 0, input.selectionEnd ?? 0, text)
}

function copySql(event: ClipboardEvent): void {
  const input = inputEl.value
  if (!input || !event.clipboardData || composing.value) return
  const start = input.selectionStart ?? 0
  const end = input.selectionEnd ?? start
  const text = draft.value.slice(start, end)
  if (!/[\r\n]/.test(text)) return
  event.preventDefault()
  event.clipboardData.setData('text/plain', text)
  if (event.type === 'cut') replaceSelection(start, end, '')
}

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
  if (composing.value) return
  reset() // committing the text ends the suggestion session
  emit('run', draft.value)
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
  columnText,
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
  if (composing.value || event.isComposing || event.key === 'Home' || event.key === 'End') {
    event.stopPropagation()
  } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.stopPropagation()
    event.preventDefault()
    run()
  }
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
  if (!keyboard || columnText(column.name) !== session.word) pick(column.name)
  else run()
}

watch(draft, (text) => {
  if (text !== props.text) emit('update:text', text)
}, { flush: 'sync' })

watch(
  () => props.text,
  (text) => {
    if (draft.value === text) return
    endComposition() // injected text replaces the DOM value the same way a splice does
    draft.value = text
    reset() // injected text resets the suggestion session
  },
)

defineExpose({ run })

const relationSet = computed(() => new Set(props.relationColumns))
const highlightPattern = computed(() => highlightRegExp(session.word))
const onListPointerMove = useListHoverGuard()

// --- syntax highlight: transparent input text over a colored backdrop
// (same font/padding → mono glyphs align exactly) ---
const backdropEl = ref<HTMLElement | null>(null)
const columnSet = computed(() => new Set(props.columns.map((column) => column.name.toLowerCase())))
const highlightSegments = computed(() => {
  const parsed = parseTableSql(draft.value, props.columns)
  const checkColumns = columnSet.value.size > 0 && !parsed.error && !validateWhere(parsed.where)
  const condition = inlineText.value.slice(0, parsed.orderStart)
  const segments = highlightSpans(condition).map((span) => ({
    text: span.text,
    color: spanClass(span, checkColumns),
  }))
  if (parsed.orderStart !== undefined) {
    // The sort parser already resolved each name against the table.
    // The simpler WHERE highlighter may split a quoted column in two.
    for (const span of highlightSpans(inlineText.value.slice(parsed.orderStart))) {
      segments.push({ text: span.text, color: spanClass(span, false) })
    }
  }
  return segments
})

/** Token → color: language words colored, identifiers stay neutral
 *  (they are data, not syntax); unknown ones get the spell-check
 *  squiggle — but only on text we fully parsed (idents inside a
 *  subquery are not ours to judge). */
function spanClass(span: HighlightSpan, checkColumns: boolean): string {
  if (span.kind === 'keyword' || (span.kind === 'ident' && /^(WHERE|ORDER|BY|ASC|DESC)$/i.test(span.text))) {
    return 'text-[var(--syntax-keyword)]'
  }
  if (span.kind === 'string') return 'text-success-text'
  if (span.kind === 'number') return 'text-warning-text'
  if (span.kind === 'op') return 'text-muted-foreground'
  if (span.kind === 'ident' && checkColumns) {
    const name = span.text.replace(/^`|`$/g, '').toLowerCase()
    if (!columnSet.value.has(name)) {
      return 'underline decoration-error decoration-wavy underline-offset-2'
    }
  }
  return ''
}

/** The input scrolls internally when the text overflows; the backdrop
 *  layer follows. */
function syncBackdropScroll(): void {
  const el = inputEl.value
  if (el && backdropEl.value) {
    backdropEl.value.style.transform = `translateX(${-el.scrollLeft}px)`
  }
}
// Composition replaces the highlight layer without necessarily scrolling the input.
watch(backdropEl, syncBackdropScroll, { flush: 'post' })

// UiEditMenu reads and replaces the selected range on a native control.
// Give it a multiline buffer so clipboard actions retain SQL line breaks.
const menuInput = ref<HTMLTextAreaElement | null>(null)
const editMenu = ref<{ x: number; y: number } | null>(null)
// Clipboard access can finish after the menu closes. Ignore the result
// if the user has already changed the draft.
let menuRange: { text: string; start: number; end: number } | null = null

function bufferOffset(position: number): number {
  // Textareas represent CRLF pairs as one line break.
  return draft.value.slice(0, position).replaceAll('\r\n', '\n').length
}

function onInputContext(event: MouseEvent): void {
  if (!menuInput.value || !inputEl.value) return
  const start = inputEl.value.selectionStart ?? 0
  const end = inputEl.value.selectionEnd ?? start
  menuInput.value.value = draft.value
  menuInput.value.setSelectionRange(bufferOffset(start), bufferOffset(end))
  menuRange = { text: draft.value, start, end }
  editMenu.value = { x: event.clientX, y: event.clientY }
}

function onMenuEdit(): void {
  if (!menuInput.value || menuRange?.text !== draft.value) return
  const { start, end } = menuRange
  menuRange = null
  const text = menuInput.value.value.slice(bufferOffset(start), menuInput.value.selectionEnd)
  replaceSelection(start, end, text)
}

function closeEditMenu(): void {
  const buffer = menuInput.value
  const all = buffer && !buffer.selectionStart && buffer.selectionEnd === buffer.value.length
  editMenu.value = null
  inputEl.value?.focus()
  if (all) inputEl.value?.select()
}
</script>

<template>
  <div class="min-w-0">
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
          class="relative flex h-(--chrome-control) min-w-0 cursor-text items-center rounded-l px-2"
        >
          <span class="relative flex h-full min-w-0 flex-1 overflow-hidden">
            <ComboboxInput v-model="inlineText" as-child>
              <input
                ref="inputEl"
                :aria-label="t('filter.wherePlaceholder')"
                :placeholder="t('filter.wherePlaceholder')"
                class="h-full min-w-0 flex-1 bg-transparent font-mono text-xs caret-foreground outline-none placeholder:text-muted-foreground selection:bg-primary/30"
                :class="composing ? 'text-foreground' : 'text-transparent'"
                spellcheck="false"
                @keydown="onKeydown"
                @keyup.left.right.home.end="onCaret"
                @paste="pasteSql"
                @copy="copySql"
                @cut="copySql"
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
                :class="span.color"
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

    <textarea ref="menuInput" hidden @input="onMenuEdit" />
    <UiEditMenu
      :input="menuInput"
      :open="!!editMenu"
      :x="editMenu?.x ?? 0"
      :y="editMenu?.y ?? 0"
      @close="closeEditMenu"
    />
  </div>
</template>
