<script setup lang="ts">
/**
 * The combobox cell editor's option list: a dumb list positioned
 * under the editing cell by its host (which teleports it out of the
 * clipped grid cell and supplies the coordinates and the width — the
 * cell's own). The press never takes focus — the edit session owns
 * it; picking writes the draft through the host. Wheel-scrolling
 * works; dragging the scrollbar may not (a prevented mousedown cannot
 * arm it) — the option list is short enough to keep on one screen.
 */
import { ref, watch, type ComponentPublicInstance } from 'vue'

const props = defineProps<{
  options: readonly string[]
  /** The highlighted item's index (keyboard-driven). */
  highlighted: number
}>()
const emit = defineEmits<{ pick: [option: string] }>()

const items = ref<(Element | ComponentPublicInstance | null)[]>([])
function setItem(el: Element | ComponentPublicInstance | null, index: number): void {
  items.value[index] = el
}

watch(
  () => props.highlighted,
  (index) => {
    const el = items.value[index]
    if (el instanceof HTMLElement) el.scrollIntoView({ block: 'nearest' })
  },
)
</script>

<template>
  <div
    class="absolute z-40 max-h-64 w-max overflow-auto rounded-md border border-border bg-popover/90 p-1 shadow-2 backdrop-blur-md"
    @mousedown.prevent
  >
    <button
      v-for="(option, index) in options"
      :key="option"
      :ref="(el) => setItem(el, index)"
      type="button"
      tabindex="-1"
      class="block w-full cursor-pointer truncate rounded px-1.5 py-1 text-left font-mono text-3xs text-foreground hover:bg-accent"
      :class="index === highlighted ? 'bg-accent' : ''"
      @click="emit('pick', option)"
    >
      {{ option }}
    </button>
  </div>
</template>
