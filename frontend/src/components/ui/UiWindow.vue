<script setup lang="ts">
/**
 * Window-style modal shell (settings, heavy forms): a large panel with
 * a header bar and a close button. The backdrop only dims and never
 * dismisses — a window closes via the corner X or Escape. Focus is
 * trapped inside. The window geometry comes from the caller's class.
 * Dragging the header moves the window (clamped so it can never escape
 * the viewport); a fresh mount opens centered. The #header slot
 * replaces the title area only — the corner X is always the shell's.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { X } from 'lucide-vue-next'

defineOptions({ inheritAttrs: false })

// closable=false blocks the shell's own close paths (the corner X and
// Escape) while the window's work is in progress — the busy guard of
// the export window and any other window that owns a run.
const props = withDefaults(defineProps<{ title: string; closable?: boolean }>(), {
  closable: true,
})
const emit = defineEmits<{ close: [] }>()

const layer = ref<HTMLElement | null>(null)

// Explicit window position once dragged; null = the centered default.
const position = ref<{ x: number; y: number } | null>(null)
const drag = ref<{ startX: number; startY: number; originX: number; originY: number } | null>(
  null,
)

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0) return
  const target = event.target as HTMLElement
  // Only the header drags, and interactive children keep their clicks.
  if (!target.closest('.window-header')) return
  if (target.closest('button, input, select, a, [contenteditable]')) return
  const rect = layer.value?.getBoundingClientRect()
  if (!rect) return
  drag.value = { startX: event.clientX, startY: event.clientY, originX: rect.left, originY: rect.top }
  layer.value?.setPointerCapture(event.pointerId)
}

function onPointerMove(event: PointerEvent): void {
  if (!drag.value) return
  const width = layer.value?.offsetWidth ?? 0
  position.value = {
    x: clamp(
      drag.value.originX + event.clientX - drag.value.startX,
      -width + 80,
      window.innerWidth - 80,
    ),
    y: clamp(
      drag.value.originY + event.clientY - drag.value.startY,
      0,
      window.innerHeight - 40,
    ),
  }
}

function onPointerUp(): void {
  drag.value = null
}

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    if (props.closable) emit('close')
    return
  }
  if (event.key !== 'Tab') return
  const focusables = layer.value?.querySelectorAll<HTMLElement>(FOCUSABLE)
  if (!focusables || focusables.length === 0) return
  const first = focusables[0]
  const last = focusables[focusables.length - 1]
  const current = document.activeElement
  const inside = current instanceof Node && layer.value?.contains(current)
  if (event.shiftKey && (!inside || current === first)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && (!inside || current === last)) {
    event.preventDefault()
    first.focus()
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-40 bg-black/10">
      <div
        ref="layer"
        v-bind="$attrs"
        class="absolute flex flex-col overflow-hidden rounded-lg border border-border bg-card shadow-2"
        :class="[
          position ? '' : 'top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2',
          drag ? 'cursor-grabbing' : '',
        ]"
        :style="position ? { left: position.x + 'px', top: position.y + 'px' } : undefined"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <!-- display:contents keeps the slot's layout free while still
             marking the drag region -->
        <div class="window-header contents">
          <div class="flex h-9 shrink-0 items-center border-b border-border px-3">
            <slot name="header">
              <span class="min-w-0 flex-1 truncate text-xs font-semibold">{{ title }}</span>
            </slot>
            <button
              type="button"
              class="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
              :aria-label="title"
              :disabled="!closable"
              @click="emit('close')"
            >
              <X class="size-3" />
            </button>
          </div>
        </div>
        <slot />
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.window-header {
  cursor: grab;
}
.window-header :deep(button, input, select, a, [contenteditable]) {
  cursor: pointer;
}
</style>
