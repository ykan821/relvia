<script setup lang="ts">
/**
 * Modal preview of the rows a relation cell points at: the target table
 * filtered to the cell's value. Self-contained — loads on mount, dies on
 * unmount; the host passes the endpoint and owns open/close.
 */
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowUpRight, Loader2, RotateCw, TriangleAlert } from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiWindow from '@/components/ui/UiWindow.vue'
import Grid from '@/components/grid/Grid.vue'
import { useGridInstance } from '@/components/grid/controller'
import { columnWidth } from '@/components/grid/columnSizing'
import { densityRowHeight } from '@/lib/appearance'
import { errorMessage } from '@/lib/errors'
import { toSqlLiteral } from './whereParser'
import { executeQuery, type QueryResult } from '@/api/query'

const props = defineProps<{
  connectionId: string
  schema: string
  table: string
  column: string
  value: string
  /** Open the target as a full tab (WHERE-injected jump), host-owned. */
  openInTab: () => void
}>()

const { t } = useI18n()
const emit = defineEmits<{ close: [] }>()

const PAGE_SIZE = 100
const result = ref<QueryResult | null>(null)
// A retry replaces the grid's rows; the epoch tells the engine that
// cell coordinates went stale (same contract as the table tab's page
// epoch).
const dataEpoch = ref(0)
const gridEl = ref<InstanceType<typeof Grid> | null>(null)
const gridInstance = useGridInstance({
  engine: () => gridEl.value,
  props: () => ({
    rows: result.value?.rows ?? [],
    columns: result.value?.columns ?? [],
    dataEpoch: dataEpoch.value,
  }),
  events: {},
})
const loading = ref(false)
const error = ref('')

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    result.value = await executeQuery({
      conn_id: props.connectionId,
      schema: props.schema,
      table: props.table,
      where: `${props.column} = ${toSqlLiteral(props.value)}`,
      page: { offset: 0, limit: PAGE_SIZE },
      include_total: true,
    })
    dataEpoch.value++
  } catch (e) {
    error.value = errorMessage(e)
    result.value = null
  } finally {
    loading.value = false
  }
}

onMounted(load)

/** Size to the content: sum of heuristic column widths, height by row
 *  count — both clamped by the viewport via min()/max(). */
const CHROME_HEIGHT = 94 // window header + table header + footer + borders
const windowClass = computed(() => {
  const data = result.value
  if (!data) return 'w-[min(680px,92vw)] h-[280px]'
  const columnsWidth = data.columns.reduce((sum, column) => sum + columnWidth(column), 0)
  return `w-[min(${Math.max(columnsWidth + 16, 680)}px,92vw)] h-[min(${Math.max(
    CHROME_HEIGHT + data.rows.length * densityRowHeight.value,
    280,
  )}px,80vh)]`
})
</script>

<template>
  <UiWindow
    :title="`${table}.${column} = ${value}`"
    :class="windowClass"
    @close="emit('close')"
  >
    <div class="flex min-h-0 flex-1 flex-col">
      <div class="relative flex min-h-0 flex-1 flex-col">
        <Grid
          v-if="result"
          ref="gridEl"
          :instance="gridInstance"
          :columns="result.columns"
          :rows="result.rows"
        />
        <div v-else-if="error" class="flex flex-1 flex-col items-center justify-center gap-2 p-6">
          <TriangleAlert class="size-5 text-error-text" />
          <p class="max-w-lg select-text break-words text-center font-mono text-xs text-error-text">
            {{ error }}
          </p>
          <UiButton variant="ghost" size="sm" :title="t('workspace.retry')" @click="load">
            <RotateCw class="size-3" />
            <span>{{ t('workspace.retry') }}</span>
          </UiButton>
        </div>
        <div v-else class="flex flex-1 items-center justify-center">
          <Loader2 v-if="loading" class="size-4 animate-spin text-muted-foreground" />
        </div>
      </div>

      <!-- footer -->
      <div
        v-if="result"
        class="flex h-7 shrink-0 items-center border-t border-border px-3 font-mono text-3xs text-muted-foreground"
      >
        {{ t('workspace.rows', { count: result.rows.length }) }}
        <template v-if="result.total !== undefined">
          · {{ t('workspace.total', { count: result.total.toLocaleString() }) }}
        </template>
        · {{ result.elapsed_ms }}ms
      </div>
    </div>

    <template #header>
      <span class="min-w-0 flex-1 truncate font-data text-data tabular-nums">
        {{ table }}.{{ column }} = {{ value }}
      </span>
      <UiButton variant="ghost" size="sm" :title="t('workspace.openInTab')" @click="openInTab">
        <ArrowUpRight class="size-3" />
      </UiButton>
    </template>
  </UiWindow>
</template>
