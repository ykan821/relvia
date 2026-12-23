<script setup lang="ts">
/**
 * The edit verb bar, the commit grammar: the row verbs' slot, the
 * divider, the commit group (apply, the stop/discard slot swap) —
 * one rhythm every editing surface shares. The verbs and gates read
 * the session contract; scenario differences enter through the slots,
 * never through modes.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, CircleStop, FileX2 } from 'lucide-vue-next'
import UiButton from './UiButton.vue'
import type { EditSessionContract } from './verbBar'

const props = defineProps<{
  /** The session's contract; absent renders the shell (slots) only. */
  contract?: EditSessionContract
}>()

const { t } = useI18n()

const pending = computed(() => props.contract?.pending.value ?? 0)
const applying = computed(() => props.contract?.applying.value ?? false)
const canApply = computed(() => props.contract?.canApply.value ?? false)
const canDiscard = computed(() => props.contract?.canDiscard.value ?? false)
</script>

<template>
  <div class="flex min-h-(--chrome-row) shrink-0 items-center gap-2 border-t border-border bg-(--head) px-2">
    <slot name="row-verbs" />
    <div v-if="$slots['row-verbs'] && contract" class="h-4 w-px shrink-0 bg-border" />
    <div v-if="contract" class="flex shrink-0 items-center gap-2">
      <UiButton
        class="h-(--chrome-control)"
        :variant="pending > 0 ? 'primary' : 'ghost'"
        size="sm"
        :loading="applying"
        :disabled="!canApply"
        @click="contract?.apply()"
      >
        <Check v-if="!applying" class="size-3" />
        {{ t('edit.apply') }}
      </UiButton>
      <UiButton
        v-if="applying"
        variant="ghost"
        size="sm"
        class="h-(--chrome-control) text-error-text"
        @click="contract?.stop()"
      >
        <CircleStop class="size-3" />
        <span class="grid">
          <span class="invisible col-start-1 row-start-1" aria-hidden="true">{{ t('edit.discard') }}</span>
          <span class="col-start-1 row-start-1">{{ t('workspace.stop') }}</span>
        </span>
      </UiButton>
      <UiButton
        v-else
        variant="ghost"
        size="sm"
        class="h-(--chrome-control)"
        :class="pending > 0 ? 'text-error-text' : ''"
        :title="t('edit.discardTitle')"
        :aria-label="t('edit.discardTitle')"
        :disabled="!canDiscard"
        @click="contract?.discard()"
      >
        <FileX2 class="size-3" />
        {{ t('edit.discard') }}
      </UiButton>
    </div>
    <slot name="append" />
  </div>
</template>
