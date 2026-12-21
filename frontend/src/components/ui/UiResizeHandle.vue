<script setup lang="ts">
/**
 * Resize drag handle: keeps a 4px hit zone painted in the adjacent
 * surface color (`card` inside content panes, `background` beside outer
 * shell panels). A 1px seam line sits flush at the content edge (`end`
 * = right edge vertical / top edge horizontal; `start` mirrors to the
 * left edge for right-side docks). `seamInset` starts vertical seams
 * below the tab strip (--chrome-row) so the outer shell flows
 * uninterrupted across top corners while hovering still highlights the
 * full handle height.
 */
withDefaults(
  defineProps<{
    direction: 'col' | 'row'
    align?: 'start' | 'end'
    surface?: 'card' | 'background'
    seamInset?: boolean
  }>(),
  {
    align: 'end',
    surface: 'card',
    seamInset: false,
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
              seamInset ? 'top-(--chrome-row) bottom-0 group-hover:top-0' : 'inset-y-0',
              align === 'start' ? 'left-0 w-px group-hover:w-full' : 'right-0 w-px group-hover:w-full',
            ]
          : 'inset-x-0 top-0 h-px group-hover:h-full'
      "
    />
  </div>
</template>
