<script setup lang="ts">
import { computed, ref, useTemplateRef, watch, type Component } from 'vue'

const props = defineProps<{
  icon: Component
  title: string
  expandTitle: string
  counts: number[]
  dragging?: boolean
}>()
defineEmits<{ add: [event: MouseEvent]; expand: [event: MouseEvent] }>()
const strip = useTemplateRef('strip')
const counter = useTemplateRef('counter')
const visible = ref(0)
const hidden = computed(() => props.counts.slice(visible.value).reduce((sum, count) => sum + count, 0))

// Each child occupies one slot. A bracketed group folds as a unit but counts all its conditions.
watch([strip, counter, () => props.counts, () => props.dragging], ([box, more, counts, dragging], _, cleanup) => {
  if (!box || !more || dragging) return
  const items = Array.from(box.children)
  const measure = () => {
    if (!box.clientWidth || items.length !== counts.length) return
    const gap = parseFloat(getComputedStyle(box).columnGap) || 0
    const width = box.getBoundingClientRect().width
    // Measure widths, not positions: a reorder animation translates the chips.
    let used = -gap
    const ends = items.map(item => {
      used += gap + item.getBoundingClientRect().width
      return used
    })
    if (used <= width) visible.value = items.length
    else {
      const limit = width - more.getBoundingClientRect().width - gap
      visible.value = ends.findIndex(end => end > limit)
    }
  }
  const observer = new ResizeObserver(measure)
  for (const el of [box, more, ...items]) observer.observe(el)
  cleanup(() => observer.disconnect())
  measure()
}, { flush: 'post' })
</script>

<template>
  <div class="relative flex h-(--chrome-control) min-w-0 flex-1 items-center">
    <button
      type="button"
      :title="title"
      :aria-label="title"
      aria-haspopup="dialog"
      class="absolute inset-0 flex cursor-pointer items-center rounded px-2 text-muted-foreground hover:text-foreground focus-visible:bg-muted/60"
      @click="$emit('add', $event)"
    >
      <component :is="icon" class="size-3.5 shrink-0" aria-hidden="true" />
    </button>
    <div ref="strip" class="pointer-events-none relative mr-1 ml-6 flex h-[calc(100%-0.25rem)] min-w-0 flex-1 items-center gap-1 overflow-hidden">
      <slot :visible="visible" />
    </div>
    <button
      ref="counter"
      type="button"
      :title="expandTitle"
      :aria-label="expandTitle + ' +' + hidden"
      aria-haspopup="dialog"
      class="absolute right-1 h-[calc(100%-0.25rem)] min-w-6 cursor-pointer rounded border border-border bg-muted px-1 tabular-nums hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring"
      :class="{ invisible: !hidden }"
      @click="$emit('expand', $event)"
    >+{{ hidden }}</button>
  </div>
</template>
