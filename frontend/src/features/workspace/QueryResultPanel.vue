<script setup lang="ts">
/**
 * Result side of a query tab: a history selector (newest run first)
 * over the grid. The grid itself is the shared virtualized grid engine;
 * non-tabular outcomes (error, abort, empty) read differently from
 * rows on purpose.
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { CircleStop, History, Loader2, TriangleAlert, X } from 'lucide-vue-next'
import Grid from '@/components/grid/Grid.vue'
import { useGridInstance } from '@/components/grid/controller'
import UiButton from '@/components/ui/UiButton.vue'
import UiStateBlock from '@/components/ui/UiStateBlock.vue'
import { useWorkspaceStore } from '@/stores/workspace'
import type { HistoryEntry } from './useQueryExecution'

const props = defineProps<{
  entries: HistoryEntry[]
  selectedId: string
  running: boolean
}>()

const emit = defineEmits<{
  select: [entryId: string]
  rerun: [statement: string]
  cancel: []
  remove: [entryId: string]
}>()

const { t } = useI18n()
const workspace = useWorkspaceStore()

const selected = computed(() => props.entries.find((entry) => entry.id === props.selectedId) ?? null)

// Switching runs replaces the grid's rows; the epoch tells the shared
// the grid engine that cell coordinates went stale (same contract as the
// table tab's page epoch).
const dataEpoch = ref(0)
const gridEl = ref<InstanceType<typeof Grid> | null>(null)
const gridInstance = useGridInstance({
  engine: () => gridEl.value,
  props: () => ({
    rows: selected.value?.result?.rows ?? [],
    columns: selected.value?.result?.columns ?? [],
    dataEpoch: dataEpoch.value,
  }),
  events: {
    cellFocus: (cell) => {
      workspace.previewCell = cell
    },
  },
})
watch(
  () => props.selectedId,
  () => {
    dataEpoch.value++
  },
)

function outcomeClass(entry: HistoryEntry): string {
  if (entry.state === 'failed') return 'text-error-text'
  return 'text-muted-foreground'
}

function outcomeText(entry: HistoryEntry): string {
  if (entry.state === 'running') return t('workspace.sqlState.running')
  if (entry.state === 'failed') return t('workspace.sqlState.failed')
  if (entry.state === 'cancelled') return t('workspace.sqlState.cancelled')
  return `${entry.result?.rows.length ?? 0} ${t('workspace.rowsShort')} · ${Math.round(entry.elapsedMs)}ms`
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col border-t border-border">
    <!-- history selector -->
    <div v-if="entries.length > 0" class="flex h-7 shrink-0 items-center gap-2 px-2">
      <History class="size-3 shrink-0 text-muted-foreground" />
      <!-- overflow scrolls horizontally; a vertical wheel translates so
           the overflow is reachable without noticing a hidden scrollbar -->
      <div
        class="flex min-w-0 flex-1 gap-1 overflow-x-auto scrollbar-none"
        @wheel.prevent="($event.currentTarget as HTMLElement).scrollLeft += $event.deltaY"
      >
        <button
          v-for="entry in entries"
          :key="entry.id"
          class="group flex max-w-64 shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-data text-data tabular-nums"
          :class="[
            entry.id === selectedId ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-foreground/5',
            outcomeClass(entry),
          ]"
          :title="entry.sql"
          @click="emit('select', entry.id)"
        >
          <Loader2 v-if="entry.state === 'running'" class="size-2.5 shrink-0 animate-spin" />
          <TriangleAlert v-else-if="entry.state === 'failed'" class="size-2.5 shrink-0" />
          <span class="shrink-0 font-medium">#{{ entry.sequence }}</span>
          <span class="shrink-0">{{ outcomeText(entry) }}</span>
          <span
            class="shrink-0 rounded p-0.5 opacity-0 hover:bg-foreground/5 group-hover:opacity-100"
            :title="t('workspace.close')"
            @click.stop="emit('remove', entry.id)"
          >
            <X class="size-2.5" />
          </span>
        </button>
      </div>
      <UiButton
        v-if="running"
        variant="ghost"
        size="sm"
        :title="t('workspace.stop')"
        @click="emit('cancel')"
      >
        <CircleStop class="size-3" />
      </UiButton>
    </div>

    <!-- selected run -->
    <template v-if="selected">
      <Grid
        v-if="selected.result"
        ref="gridEl"
        :instance="gridInstance"
        :columns="selected.result.columns"
        :rows="selected.result.rows"
      />
      <UiStateBlock
        v-else-if="selected.state === 'failed'"
        :icon="TriangleAlert"
        :message="selected.error"
        tone="error"
        mono
        :action-label="t('workspace.retry')"
        @action="emit('rerun', selected.sql)"
      />
      <UiStateBlock v-else :message="t('workspace.sqlState.cancelled')" />

      <!-- status line of the selected run -->
      <div
        v-if="selected.result"
        class="flex h-6 shrink-0 items-center justify-between border-t border-border px-3 font-mono text-3xs text-muted-foreground"
      >
        <span class="min-w-0 flex-1 truncate" :title="selected.sql">{{ selected.sql }}</span>
        <span class="shrink-0">
          {{ outcomeText(selected) }}
          <template v-if="selected.result.truncated">
            · {{ t('workspace.truncated') }}
          </template>
        </span>
      </div>
    </template>
    <UiStateBlock v-else :message="t('workspace.sqlEmptyResult')" />
  </div>
</template>
