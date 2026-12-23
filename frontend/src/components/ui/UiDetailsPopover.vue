<script setup lang="ts">
import { PopoverAnchor, PopoverContent, PopoverPortal, PopoverRoot } from 'reka-ui'

defineProps<{
  detailsId: string
  anchor: HTMLElement
}>()
const emit = defineEmits<{ enter: []; close: [] }>()
</script>

<template>
  <PopoverRoot
    :open="true"
    @update:open="!$event && emit('close')"
  >
    <PopoverAnchor :reference="anchor" class="hidden" />
    <PopoverPortal>
      <PopoverContent
        side="right"
        align="start"
        :side-offset="6"
        :collision-padding="8"
        hide-when-detached
        class="z-40 w-max overflow-auto rounded border border-border bg-popover px-2 py-1.5 text-2xs leading-4 text-foreground shadow-2"
        style="max-height: min(20rem, var(--reka-popover-content-available-height)); max-width: min(20rem, 100vw - 1rem)"
        @open-auto-focus.prevent
        @close-auto-focus.prevent
        @mouseenter="emit('enter')"
        @mouseleave="emit('close')"
      >
        <div :id="detailsId" class="space-y-0.5 wrap-anywhere">
          <slot />
        </div>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
