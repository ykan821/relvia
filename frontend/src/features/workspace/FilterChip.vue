<script setup lang="ts">
import { X } from 'lucide-vue-next'
import UiIconButton from '@/components/ui/UiIconButton.vue'

defineProps<{
  removeTitle: string
  grouped?: boolean
  inactive?: boolean
  draggableTerm?: boolean
}>()
defineEmits<{ edit: [event: MouseEvent]; remove: []; dragStart: [event: PointerEvent] }>()
</script>

<template>
  <div
    class="pointer-events-auto flex h-full shrink-0 items-center gap-0.5 rounded border transition-colors hover:border-foreground/40 focus-within:border-ring"
    :class="[
      inactive ? 'border-dashed border-foreground/25' : 'border-foreground/20',
      grouped ? 'bg-card' : 'bg-muted/60',
    ]"
  >
    <slot name="before" />
    <button
      type="button"
      aria-haspopup="dialog"
      class="h-full min-w-0 truncate rounded px-1 whitespace-pre ring-inset hover:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring"
      :class="[draggableTerm ? 'cursor-grab touch-none' : 'cursor-pointer', inactive && 'text-muted-foreground line-through']"
      @pointerdown="draggableTerm && $emit('dragStart', $event)"
      @click="$emit('edit', $event)"
    ><slot /></button>
    <slot name="after" />
    <UiIconButton size="xs" :icon="X" :title="removeTitle" @click="$emit('remove')" />
  </div>
</template>
