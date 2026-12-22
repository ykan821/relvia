<script setup lang="ts">
import { GitBranch, KeyRound } from 'lucide-vue-next'
import type { ColumnMeta } from '@/api/metadata'
import UiColumnTypeIcon from './UiColumnTypeIcon.vue'

defineProps<{ column: ColumnMeta; foreignKey?: boolean }>()
</script>

<template>
  <span class="flex min-w-0 items-center gap-1 text-tree">
    <UiColumnTypeIcon :type="column.type" />
    <span class="truncate" :class="{ 'font-semibold': column.is_primary }">{{ column.name }}</span>
    <span
      v-if="column.is_primary"
      class="inline-flex shrink-0 items-center gap-0.5 rounded bg-warning/12 px-1 text-3xs font-semibold text-warning-text"
    >
      <KeyRound class="size-2.5" />
      PK
    </span>
    <span
      v-if="foreignKey"
      class="inline-flex shrink-0 items-center gap-0.5 rounded bg-info/12 px-1 text-3xs font-semibold text-info-text"
    >
      <GitBranch class="size-2.5" />
      FK
    </span>
    <slot />
  </span>
</template>
