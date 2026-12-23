<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps<{ active?: string }>()
const viewport = ref<HTMLElement>()
const track = ref<HTMLElement>()
let observer: ResizeObserver | undefined

function updateEdges() {
  const el = viewport.value!
  const left = el.scrollLeft > 1
  const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
  const start = left ? 'transparent, black 8px' : 'black'
  const end = right ? 'black calc(100% - 8px), transparent' : 'black'
  el.style.maskImage = left || right ? `linear-gradient(to right, ${start}, ${end})` : ''
}

function reveal(target?: EventTarget | null) {
  const el = viewport.value!
  const button = target instanceof HTMLButtonElement ? target : el.querySelector('[aria-pressed="true"]')
  if (button) {
    const box = el.getBoundingClientRect()
    const item = button.getBoundingClientRect()
    const margin = Math.min(8, Math.max(0, (box.width - item.width) / 2))
    if (item.left < box.left + margin) el.scrollLeft += item.left - box.left - margin
    else if (item.right > box.right - margin) el.scrollLeft += item.right - box.right + margin
  }
  updateEdges()
}

function onWheel(event: WheelEvent) {
  if (event.ctrlKey || event.deltaX !== 0) return
  const el = viewport.value!
  if (el.scrollWidth <= el.clientWidth) return
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientWidth : 1
  event.preventDefault()
  el.scrollLeft += event.deltaY * unit
}

function onKeydown(event: KeyboardEvent) {
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  if (!(event.target instanceof HTMLButtonElement)) return
  event.preventDefault()
  event.stopPropagation()
  const buttons = Array.from(viewport.value!.querySelectorAll<HTMLButtonElement>('button:enabled'))
  buttons[buttons.indexOf(event.target) + (event.key === 'ArrowLeft' ? -1 : 1)]?.focus({ preventScroll: true })
}

watch(() => props.active, () => reveal(), { flush: 'post' })
onMounted(() => {
  observer = new ResizeObserver(() => reveal(track.value?.contains(document.activeElement) ? document.activeElement : null))
  observer.observe(viewport.value!)
  observer.observe(track.value!)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div
    ref="viewport"
    class="scrollbar-none min-w-0 overflow-x-auto"
    @scroll="updateEdges"
    @wheel="onWheel"
    @focusin="reveal($event.target)"
    @keydown="onKeydown"
  >
    <div ref="track" class="flex w-max items-center gap-px">
      <slot />
    </div>
  </div>
</template>
