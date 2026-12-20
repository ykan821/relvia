<script setup lang="ts">
/**
 * [1]/[N] toggle pair: authoring-time source toggle and post-creation
 * quick-edit render the same control.
 */
defineProps<{ value: '1' | 'N' }>()
const emit = defineEmits<{ select: [card: '1' | 'N'] }>()

const CARDS = ['1', 'N'] as const
const CARD_ON = 'border-(--primary-fill) bg-(--primary-fill) text-primary-foreground'
const CARD_OFF = 'border-primary/40 bg-card text-primary hover:bg-primary hover:text-primary-foreground'
</script>

<template>
  <span class="flex shrink-0 gap-0.5">
    <button
      v-for="card in CARDS"
      :key="card"
      class="cursor-pointer rounded border px-1 text-4xs font-semibold leading-4"
      :class="value === card ? CARD_ON : CARD_OFF"
      @click.stop="emit('select', card)"
    >
      {{ card }}
    </button>
  </span>
</template>
