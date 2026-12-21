<script setup lang="ts">
/**
 * Left navigation rail (shell chrome): fixed-width icon strip anchored
 * to the window's left edge. The Database entry toggles the left
 * database panel; entries whose backing panels are not yet implemented
 * stay visibly disabled until their features land.
 */
import { useI18n } from 'vue-i18n'
import { CodeXml, Database, History, Star } from 'lucide-vue-next'

defineProps<{
  databaseOpen: boolean
}>()

const emit = defineEmits<{
  'toggle-database': []
}>()

const { t } = useI18n()

const disabledItems = [
  { key: 'favorites', icon: Star },
  { key: 'recent', icon: History },
  { key: 'queries', icon: CodeXml },
] as const
</script>

<template>
  <nav
    class="flex w-(--chrome-rail) shrink-0 flex-col items-center gap-1 border-r border-border bg-background py-1"
    :aria-label="t('rail.label')"
  >
    <button
      type="button"
      class="relative flex h-(--chrome-row) w-full cursor-pointer items-center justify-center transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50"
      :class="databaseOpen ? 'text-foreground' : 'text-muted-foreground'"
      :aria-pressed="databaseOpen"
      :aria-label="t('rail.database')"
      :title="t('rail.database')"
      @click="emit('toggle-database')"
    >
      <span
        v-if="databaseOpen"
        aria-hidden="true"
        class="absolute left-0 h-4 w-0.5 bg-primary"
      />
      <Database class="size-4" />
    </button>

    <span
      v-for="item in disabledItems"
      :key="item.key"
      class="flex w-full justify-center"
      :title="t(`rail.${item.key}`)"
    >
      <button
        type="button"
        disabled
        class="flex h-(--chrome-row) w-full items-center justify-center text-muted-foreground disabled:pointer-events-none disabled:opacity-50"
        :aria-label="t(`rail.${item.key}`)"
      >
        <component :is="item.icon" class="size-4" />
      </button>
    </span>
  </nav>
</template>
