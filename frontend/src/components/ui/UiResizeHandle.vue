<script setup lang="ts">
/**
 * Resize drag handle: keeps a 4px hit zone painted in the adjacent
 * surface color (`card` inside content panes, `background` beside outer
 * shell panels). A 1px seam line runs the handle's full height/width,
 * flush at the content edge (`end` = right edge vertical / top edge
 * horizontal; `start` mirrors to the left edge for right-side docks) —
 * the shell seams stay unbroken from the menu bar to the status bar.
 */
withDefaults(
  defineProps<{
    direction: 'col' | 'row'
    align?: 'start' | 'end'
    surface?: 'card' | 'background'
  }>(),
  {
    align: 'end',
    surface: 'card',
  },
)
</script>

<template>
  <div
    class="group relative"
    :class="[
      surface === 'background' ? 'bg-background' : 'bg-card',
      direction === 'col' ? 'w-1 cursor-col-resize' : 'h-1 cursor-row-resize',
    ]"
  >
    <div
      class="absolute bg-seam transition-colors group-hover:bg-muted-foreground/60"
      :class="
        direction === 'col'
          ? [
              'inset-y-0',
              align === 'start' ? 'left-0 w-px group-hover:w-full' : 'right-0 w-px group-hover:w-full',
            ]
          : 'inset-x-0 top-0 h-px group-hover:h-full'
      "
    />
  </div>
</template>
