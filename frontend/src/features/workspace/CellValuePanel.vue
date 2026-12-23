<script setup lang="ts">
/**
 * Value view of the value editor: mirrors the focused cell's full
 * content — long TEXT/JSON values that truncate in the grid stay
 * readable here. Two-way with the grid per the edit spec: the
 * displayed value tracks the cell as it changes (grid typing reaches this
 * panel keystroke by keystroke), and for editable cells this textarea
 * stages into the same buffer immediately — one buffer, two editors, both
 * directions per keystroke. The dock owns height, dismissal, and
 * persistence; this is pure content.
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatColumnType } from '@/lib/mysqlTypes'
import UiColumnTypeIcon from '@/components/ui/UiColumnTypeIcon.vue'
import UiEditMenu from '@/components/ui/UiEditMenu.vue'

const props = defineProps<{
  /** The focused cell's projection, or null when nothing is focused. */
  cell: { row: number; column: string; type: string; value: unknown; tabId?: string; editable?: boolean } | null
  /** The owning tab is mid-apply: the buffer is frozen, the dock mirrors
   *  that instead of consuming keystrokes. */
  editLocked?: boolean
  /** The open verb's focus request: a bump puts the caret in the
   *  textarea — the verb's visible effect in every panel state. The
   *  panel may itself be mounting; the focus waits a tick. */
  focusRequest?: number
}>()

const emit = defineEmits<{
  /** Active dock-side edit; empty text stages NULL, same rule as grid
   *  edits. */
  edit: [text: string]
}>()

const { t } = useI18n()

// undefined is not NULL here: an insert row's untouched cell has no
// value yet (the server default will supply one) and reads blank —
// only an explicit null shows the NULL mirror.
const isNull = computed(() => props.cell !== null && props.cell.value === null)

function display(value: unknown): string {
  if (value === null) return 'NULL'
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value, null, 2) ?? String(value)
    } catch {
      return String(value)
    }
  }
  return String(value ?? '')
}

/** Edit-side text: NULL starts from empty — typing into a literal
 *  'NULL' would stage it (the grid learned this lesson first). */
function editDisplay(value: unknown): string {
  return value === null || value === undefined ? '' : display(value)
}

// Local draft: the textarea is bound here, not to the projection —
// otherwise an incoming grid update would clobber an in-progress edit
// here (the controlled-input trap). Sync on change unless the user is
// the one editing.
const draft = ref('')
const textareaEl = ref<HTMLTextAreaElement | null>(null)

watch(
  () => props.cell,
  (cell) => {
    if (document.activeElement !== textareaEl.value) {
      draft.value = cell ? editDisplay(cell.value) : ''
    }
  },
  { immediate: true, deep: true },
)

// The open verb's caret landing (see the focusRequest prop). The bump
// can precede this component's mount — opening from closed mounts the
// textarea in the same flush — so the watch answers immediately and
// the focus waits a tick for the DOM. Browsing never bumps it: the
// mirror alone never steals the caret.
watch(() => props.focusRequest, async () => {
  await nextTick()
  textareaEl.value?.focus()
}, { immediate: true })

// Immediate staging, symmetric with the grid→dock direction: every
// keystroke (outside IME composition) goes into the owning tab's
// buffer, so the grid cell follows character by character. Staging
// the current value is a no-op; typing back to the original unwinds
// the buffer (the equality check drops it there).
const composing = ref(false)

function onTextareaInput(event: Event): void {
  const cell = props.cell
  if (!cell?.editable || composing.value) return
  const text = (event.target as HTMLTextAreaElement).value
  if (text === display(cell.value)) return
  emit('edit', text)
}

// The IME-confirming input event fires while still composing (the
// guard above drops it), so the committed text never reaches the
// grid — sync once more after the composition ends. A duplicate sync
// when the browser orders the events the other way is idempotent.
function onCompositionEnd(event: CompositionEvent): void {
  composing.value = false
  onTextareaInput(event)
}

// Tab inserts a real tab character — this surface is where tabs get
// into values — instead of walking the focus chain. Shift+Tab keeps
// the native walk (the way out of the field). Readonly or locked
// fields keep the native behavior too; they have no buffer to stage
// into.
function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Tab' || event.shiftKey) return
  const cell = props.cell
  if (!cell?.editable || props.editLocked || composing.value) return
  const el = textareaEl.value
  if (!el) return
  event.preventDefault()
  el.setRangeText('\t', el.selectionStart ?? 0, el.selectionEnd ?? 0, 'end')
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

// The field's edit menu (cut/copy/paste/select all) replaces the
// WebView default — the shell's global suppression exempts text
// fields, so the surface opts in here like the filter bar does.
const editMenu = ref<{ x: number; y: number } | null>(null)
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div v-if="cell" class="flex h-6 shrink-0 items-center gap-2 border-b border-border/60 px-2">
      <span class="flex min-w-0 items-center gap-1">
        <UiColumnTypeIcon :type="cell.type" />
        <span class="min-w-0 truncate text-tree font-semibold" :title="cell.column">{{ cell.column }}</span>
      </span>
      <span class="max-w-[40%] shrink-0 truncate text-type text-muted-foreground" :title="formatColumnType(cell.type)">
        {{ formatColumnType(cell.type) }}
      </span>
    </div>
    <div class="flex min-h-0 flex-1 flex-col">
      <textarea
        v-if="cell"
        ref="textareaEl"
        v-model="draft"
        :readonly="!cell.editable || editLocked"
        :placeholder="isNull ? 'NULL' : ''"
        class="min-h-0 flex-1 resize-none bg-transparent px-2 py-1 font-data text-data tabular-nums leading-5 text-foreground outline-none"
        :class="[
          isNull ? 'placeholder:italic placeholder:text-muted-foreground/60' : '',
          cell.editable && !editLocked ? 'cursor-text' : '',
        ]"
        spellcheck="false"
        @keydown="onKeydown"
        @input="onTextareaInput"
        @compositionstart="composing = true"
        @compositionend="onCompositionEnd"
        @contextmenu.prevent.stop="editMenu = { x: $event.clientX, y: $event.clientY }"
      />
      <p v-else class="p-3 text-2xs text-muted-foreground">{{ t('workspace.previewHint') }}</p>
    </div>
    <UiEditMenu
      :input="textareaEl"
      :open="editMenu !== null"
      :x="editMenu?.x ?? 0"
      :y="editMenu?.y ?? 0"
      :read-only="!cell?.editable || !!editLocked"
      @close="editMenu = null"
    />
  </div>
</template>
