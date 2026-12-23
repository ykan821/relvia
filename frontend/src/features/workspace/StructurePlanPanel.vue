<script setup lang="ts">
/**
 * The structure page's plan bar: the staged DDL as one selectable
 * document (horizontal, resized from its top edge — it sits
 * between the grid and the verb bar, growth eats the grid above).
 * Resident, never hidden: the reader's area is a flat card, an
 * empty draft leaves it blank (no dedicated placeholder text), the
 * plan error replaces the reader. Content comes from the props;
 * the owning page feeds its session state.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Copy } from 'lucide-vue-next'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import UiResizeHandle from '@/components/ui/UiResizeHandle.vue'
import SqlTextView from '@/components/sql/SqlTextView.vue'
import { persistPlanHeight, usePlanHeight } from './structurePlanPanel'

const props = defineProps<{
  sql: string
  error: string
  /** The staged plan drops data — the header's warning, beside the
   *  SQL it grades. */
  dropWarn: boolean
}>()

const { t } = useI18n()

const root = ref<HTMLElement | null>(null)
const { planHeight } = usePlanHeight()
const height = ref(96)
let drag: { startY: number; startHeight: number } | null = null

/** The opening height: the stored drag height if the user left one
 *  (clamped to the current card — a stored height may outsize a
 *  smaller window), else a third of the card. Measured once at
 *  mount; a later window resize keeps the user's height as the
 *  authority either way. */
function initHeight(): void {
  const card = root.value?.parentElement
  if (!card) return
  const max = Math.max(96, card.clientHeight - 208)
  if (planHeight.value >= 48) {
    height.value = Math.min(planHeight.value, max)
    return
  }
  height.value = Math.max(48, Math.min(max, Math.floor(card.clientHeight / 3)))
}

function onResizeStart(event: MouseEvent): void {
  drag = { startY: event.clientY, startHeight: height.value }
}

function onResizeMove(event: MouseEvent): void {
  if (!drag || !root.value) return
  // The handle sits on the panel's top edge; the panel's bottom is
  // pinned against the verb bar, its top follows the grid's bottom.
  // Dragging up grows the panel into the grid (the flex-1 column
  // absorbs), dragging down shrinks it — the handle tracks the
  // cursor either way, the buttons below never move. The ceiling is
  // the card itself: leave the verb bar and a working minimum of the
  // grid.
  const card = root.value.parentElement
  const max = card ? Math.max(96, card.clientHeight - 208) : 320
  height.value = Math.max(48, Math.min(max, drag.startHeight + drag.startY - event.clientY))
}

function onResizeEnd(): void {
  if (drag) persistPlanHeight(height.value) // the drag's height outlives the session
  drag = null
}

onMounted(() => {
  initHeight()
  window.addEventListener('mousemove', onResizeMove)
  window.addEventListener('mouseup', onResizeEnd)
})
onBeforeUnmount(() => {
  window.removeEventListener('mousemove', onResizeMove)
  window.removeEventListener('mouseup', onResizeEnd)
})

function copyPreview(): void {
  void navigator.clipboard?.writeText(props.sql)
}
</script>

<template>
  <div ref="root" class="flex shrink-0 flex-col bg-card">
    <UiResizeHandle
      direction="row"
      class="shrink-0"
      @mousedown.prevent="onResizeStart"
    />
    <div class="flex min-h-0 flex-col overflow-hidden" :style="{ height: height + 'px' }">
      <div class="flex h-7 shrink-0 items-center gap-1 border-b border-border bg-muted/75 px-2">
        <!-- the data-loss grade rides the title as a suffix inside the
             truncating span, so a grade change rewords the title
             instead of popping a new element into the row -->
        <span class="min-w-0 truncate font-mono text-xs font-semibold text-foreground">
          {{ t('structure.shared.sqlPreview') }}
          <span v-if="props.dropWarn" class="text-warning-text">
            · {{ t('structure.dataLossWarn') }}
          </span>
        </span>
        <UiIconButton
          class="ml-auto shrink-0"
          :icon="Copy"
          :title="t('cellMenu.copy')"
          :disabled="sql === ''"
          @click="copyPreview"
        />
      </div>
      <p
        v-if="error"
        class="min-h-0 flex-1 overflow-auto p-2 break-all font-mono text-2xs leading-relaxed text-error-text"
      >
        {{ error }}
      </p>
      <SqlTextView v-else :text="sql" size-class="overflow-hidden px-1 text-2xs text-foreground" />
    </div>
  </div>
</template>
