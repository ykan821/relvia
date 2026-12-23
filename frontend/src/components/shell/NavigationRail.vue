<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { Database } from 'lucide-vue-next'

defineProps<{
  databaseOpen: boolean
}>()

const emit = defineEmits<{
  'toggle-database': []
}>()

const { t } = useI18n()
</script>

<template>
  <nav
    class="flex w-(--chrome-rail) shrink-0 flex-col items-center gap-1 border-r border-border bg-card py-1"
    :aria-label="t('rail.label')"
  >
    <button
      type="button"
      class="relative flex size-7 rounded cursor-pointer items-center justify-center transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50"
      :class="databaseOpen ? 'bg-(--active-tint) text-(--label-accent)' : 'text-muted-foreground'"
      :aria-pressed="databaseOpen"
      :aria-label="t('rail.database')"
      :title="t('rail.database')"
      @click="emit('toggle-database')"
    >
      <span
        v-if="databaseOpen"
        aria-hidden="true"
        class="absolute -left-0.5 h-4 w-0.5 bg-primary"
      />
      <Database class="size-4" />
    </button>
  </nav>
</template>
