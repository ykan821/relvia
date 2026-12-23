<script setup lang="ts">
/**
 * Dialog: the modal layer (L2 elevation). The behaviors — focus trap
 * and restore, Escape, scrim dismissal, body scroll lock, ARIA wiring
 * — come from Reka UI's Dialog primitive; this shell carries the
 * window chrome and the three sizes. The mounted-when-open contract
 * is unchanged: the parent v-if's the dialog and every close path
 * (Escape, scrim, corner X) lands on `close` for the parent to
 * unmount. A danger confirm (dismissable=false) stays up until
 * explicitly answered — a stray backdrop click must not dismiss it;
 * Escape still closes.
 */
import { X } from 'lucide-vue-next'
import { DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'

const props = withDefaults(
  defineProps<{
    title: string
    /** sm 28rem (compact forms), md 40rem (two-column forms), lg 56rem
     *  (content tables). */
    size?: 'sm' | 'md' | 'lg'
    /** Danger confirms stay up until explicitly answered — a stray
     *  backdrop click must not dismiss them. Escape still closes. */
    dismissable?: boolean
  }>(),
  { size: 'sm', dismissable: true },
)
const emit = defineEmits<{ close: [] }>()

// Reka closes on a press outside the card; a danger confirm refuses
// that answer. Escape is root-driven and unaffected — it still closes.
function onInteractOutside(event: Event): void {
  if (!props.dismissable) event.preventDefault()
}

// Controlled and pinned open: mounting means open; every Reka-driven
// close attempt is forwarded — the parent unmounts, nothing here
// closes on its own.
function onOpenChange(open: boolean): void {
  if (!open) emit('close')
}
</script>

<template>
  <DialogRoot :open="true" @update:open="onOpenChange">
    <DialogPortal>
      <!-- the scrim dims, it does not frost — desktop modals dim what
           sits behind them; blur stays a popover-surface treatment -->
      <DialogOverlay class="fixed inset-0 z-50 bg-black/10" />
      <!-- the window shell's chrome without its behaviors: the title
           bar and corner X read as the modal they are — no drag. The X
           answers cancel, the same answer as Escape -->
      <DialogContent
        :aria-describedby="undefined"
        class="fixed top-1/2 left-1/2 z-50 flex -translate-x-1/2 -translate-y-1/2 max-h-[92dvh] min-w-[min(20rem,92vw)] flex-col overflow-hidden rounded border border-border bg-card text-foreground shadow-2 outline-none"
        :class="
          size === 'lg'
            ? 'max-w-[min(56rem,92vw)]'
            : size === 'md'
              ? 'max-w-[min(40rem,92vw)]'
              : 'max-w-[min(28rem,92vw)]'
        "
        @interact-outside="onInteractOutside"
      >
        <div class="flex h-9 shrink-0 items-center border-b border-border px-3">
          <DialogTitle class="min-w-0 flex-1 truncate text-xs font-semibold">{{ title }}</DialogTitle>
          <button
            type="button"
            class="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
            :aria-label="title"
            @click="emit('close')"
          >
            <X class="size-3" />
          </button>
        </div>
        <div class="min-h-0 overflow-auto p-3 wrap-anywhere">
          <slot />
        </div>
        <footer
          v-if="$slots.footer"
          class="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border bg-muted/45 px-3 py-2"
        >
          <slot name="footer" />
        </footer>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
footer > :deep(button) {
  min-width: min(4.5rem, 100%);
  min-height: var(--chrome-control);
}
footer > :deep(button.text-error-foreground) {
  font-weight: 400;
}
</style>
