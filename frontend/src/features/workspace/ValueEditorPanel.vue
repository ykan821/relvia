<script setup lang="ts">
/**
 * The value editor's panel shell: title row, close, top drag handle —
 * the dock furniture this panel owns outright (it left the dock family:
 * one tenant with grid-coupled geometry is a panel, not a dock).
 * Geometry: an overlay above the host page's bottom strip — the page
 * declares the strip width (valueEditorInset), and the panel's lower
 * edge stops on it. The host page reserves the panel's height in its
 * own layout — the grid shrinks and its scrollbar rides the panel's
 * top edge. Visibility, height, and persistence stay with the store;
 * the slot is the pure content (CellValuePanel).
 */
import { onBeforeUnmount, ref } from 'vue'
import { X } from 'lucide-vue-next'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import UiResizeHandle from '@/components/ui/UiResizeHandle.vue'

defineProps<{
  open: boolean
  height: number
  /** The host page's bottom strip the panel clears, as a CSS length —
   *  the strip is rem-built, so a px number would fall behind UI Scale. */
  inset: string
  title: string
  /** Tooltip for the close affordance (caller-localized). */
  closeTitle: string
}>()

const emit = defineEmits<{
  close: []
  resize: [height: number]
  /** Drag finished — the caller persists once. */
  resized: []
}>()

const panel = ref<HTMLElement | null>(null)
let dragging = false
let base = 0

function onDragStart(event: MouseEvent): void {
  event.preventDefault()
  const rect = panel.value?.getBoundingClientRect()
  if (!rect) return
  base = rect.bottom
  dragging = true
}

function onDragMove(event: MouseEvent): void {
  if (!dragging) return
  emit('resize', base - event.clientY)
}

function onDragEnd(): void {
  if (!dragging) return
  dragging = false
  emit('resized')
}

document.addEventListener('mousemove', onDragMove)
document.addEventListener('mouseup', onDragEnd)
onBeforeUnmount(() => {
  document.removeEventListener('mousemove', onDragMove)
  document.removeEventListener('mouseup', onDragEnd)
})
</script>

<template>
  <aside
    v-if="open"
    ref="panel"
    class="absolute inset-x-0 z-30 flex flex-col overflow-hidden border-t border-border bg-card shadow-overlay"
    :style="{ height: height + 'px', bottom: inset }"
  >
    <UiResizeHandle direction="row" class="shrink-0" @mousedown="onDragStart" />
    <div class="flex h-7 shrink-0 items-center justify-between border-b border-border px-2">
      <span class="truncate text-2xs font-semibold">{{ title }}</span>
      <UiIconButton :icon="X" :title="closeTitle" @click="emit('close')" />
    </div>
    <slot />
  </aside>
</template>
