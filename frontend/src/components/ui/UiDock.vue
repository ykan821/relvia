<script setup lang="ts">
/**
 * The inspector dock (pattern layer): header with title and close and
 * the drag handle on its left edge, in the main column's layout flow.
 * Owns the drag interaction only; visibility and persistence stay with
 * the store. (The bottom overlay form left with the value editor — a
 * one-tenant overlay is a panel, not a dock.)
 */
import { onBeforeUnmount, ref } from 'vue'
import { X } from 'lucide-vue-next'
import UiIconButton from './UiIconButton.vue'
import UiResizeHandle from './UiResizeHandle.vue'

defineProps<{
  open: boolean
  size: number
  title: string
  /** Tooltip for the close affordance (caller-localized). */
  closeTitle: string
}>()

const emit = defineEmits<{
  close: []
  resize: [size: number]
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
  base = rect.right
  dragging = true
}

function onDragMove(event: MouseEvent): void {
  if (!dragging) return
  emit('resize', base - event.clientX)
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
  <template v-if="open">
    <UiResizeHandle
      direction="col"
      align="start"
      surface="background"
      class="shrink-0"
      @mousedown="onDragStart"
    />
    <aside
      ref="panel"
      class="flex shrink-0 flex-col overflow-hidden bg-background"
      :style="{ width: size + 'px' }"
    >
      <div class="flex h-(--chrome-row) shrink-0 items-center justify-between border-b border-border px-2">
        <span class="truncate font-mono text-2xs font-semibold" :title="title">{{ title }}</span>
        <UiIconButton :icon="X" :title="closeTitle" @click="emit('close')" />
      </div>
      <slot />
    </aside>
  </template>
</template>
