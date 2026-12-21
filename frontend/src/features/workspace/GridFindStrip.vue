<script setup lang="ts">
/**
 * The find-in-results bar (Ctrl+F over the data grid): docks above the
 * grid while open — the prototype findbar's form — not a filter; the
 * grid keeps every row; matches scroll into view and highlight. Dumb UI:
 * the host owns the query, the matches, and the position; this strip
 * only types, counts, and steps.
 */
import { nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-vue-next'

const props = defineProps<{
  open: boolean
  query: string
  /** The active match's 0-based index and the match count (0 when the
   *  query is empty or matches nothing). */
  position: number
  count: number
}>()

const emit = defineEmits<{
  query: [text: string]
  step: [delta: 1 | -1]
  close: []
}>()

const { t } = useI18n()
const inputEl = ref<HTMLInputElement | null>(null)

// Opening the strip takes the keyboard with it — find-then-type is the
// whole gesture. Reopening re-selects so retyping replaces the query.
watch(
  () => props.open,
  (open) => {
    if (open) {
      void nextTick(() => {
        inputEl.value?.focus()
        inputEl.value?.select()
      })
    }
  },
)

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    emit('close')
    return
  }
  if (event.key === 'Enter' || event.key === 'F3') {
    event.preventDefault()
    // The grid area's own keydown also steps on F3 — stop the bubble or
    // every press jumps two matches.
    event.stopPropagation()
    emit('step', event.shiftKey ? -1 : 1)
  }
}
</script>

<template>
  <div
    v-if="open"
    class="flex h-(--chrome-row) shrink-0 items-center gap-2 border-b border-border px-2"
  >
    <Search class="size-3.5 shrink-0 text-muted-foreground" />
    <input
      ref="inputEl"
      :value="query"
      class="h-6 w-60 border-b border-primary/60 bg-transparent px-1 font-mono text-xs text-foreground outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-primary selection:bg-foreground/20"
      :placeholder="t('workspace.findPlaceholder')"
      spellcheck="false"
      @input="emit('query', ($event.target as HTMLInputElement).value)"
      @keydown="onKeydown"
    />
    <span class="min-w-11 shrink-0 text-center font-mono text-3xs tabular-nums text-muted-foreground">
      {{ count === 0 ? t('workspace.findCount', { count }) : `${position + 1}/${count}` }}
    </span>
    <button
      type="button"
      class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
      :title="t('workspace.findPrev')"
      @click="emit('step', -1)"
    >
      <ChevronUp class="size-3" />
    </button>
    <button
      type="button"
      class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
      :title="t('workspace.findNext')"
      @click="emit('step', 1)"
    >
      <ChevronDown class="size-3" />
    </button>
    <button
      type="button"
      class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
      :title="t('workspace.close')"
      @click="emit('close')"
    >
      <X class="size-3" />
    </button>
  </div>
</template>
