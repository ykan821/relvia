<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { Clock, Database, Network, SquareTerminal, Star } from 'lucide-vue-next'

defineProps<{
  databaseOpen: boolean
}>()

const emit = defineEmits<{
  'toggle-database': []
  'open-canvas': []
}>()

const { t } = useI18n()
</script>

<template>
  <nav
    class="flex w-(--chrome-rail) shrink-0 flex-col items-center gap-1 border-r border-border bg-card"
    :aria-label="t('rail.label')"
  >
    <button
      type="button"
      class="relative flex size-(--rail-button-size) min-h-(--chrome-control) shrink-0 rounded cursor-pointer items-center justify-center transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50"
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
      <Database class="size-3.75" />
    </button>
    <button
      v-for="item in [
        { icon: Star, label: 'rail.favorites' },
        { icon: Clock, label: 'rail.recent' },
        { icon: SquareTerminal, label: 'rail.queries' },
      ]"
      :key="item.label"
      type="button"
      disabled
      :title="t(item.label) + ' · ' + t('editorMenu.planned')"
      :aria-label="t(item.label)"
      class="flex size-(--rail-button-size) min-h-(--chrome-control) shrink-0 items-center justify-center text-muted-foreground opacity-50"
    >
      <component :is="item.icon" class="size-3.75" />
    </button>
    <button
      type="button"
      class="flex size-(--rail-button-size) min-h-(--chrome-control) shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:inset-ring focus-visible:inset-ring-ring"
      :title="t('menuItems.view.relations')"
      :aria-label="t('menuItems.view.relations')"
      @click="emit('open-canvas')"
    >
      <Network class="size-3.75" />
    </button>
  </nav>
</template>

<style scoped>
nav {
  --rail-button-size: 1.75rem;
  padding-top: calc((var(--chrome-rail) - var(--rail-button-size)) / 2);
}
</style>
