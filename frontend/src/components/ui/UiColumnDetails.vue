<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatColumnType } from '@/lib/mysqlTypes'
import UiDetailsPopover from './UiDetailsPopover.vue'
import type { ColumnMeta, FK } from '@/api/metadata'

const props = defineProps<{
  detailsId: string
  anchor: HTMLElement
  column: ColumnMeta
  columnReferences?: FK[]
}>()
const emit = defineEmits<{ enter: []; close: [] }>()
const { t } = useI18n()
const columnDefault = computed(() => {
  const value = props.column.default
  if (value === '') return "''"
  return value ?? t('structure.attributes.none')
})
</script>

<template>
  <UiDetailsPopover
    :details-id="detailsId"
    :anchor="anchor"
    @enter="emit('enter')"
    @close="emit('close')"
  >
    <div class="flex flex-wrap items-baseline gap-x-1.5">
      <strong class="font-semibold">{{ column.name }}</strong>
      <code class="font-mono text-muted-foreground">{{ formatColumnType(column.type) }}</code>
      <span v-if="column.is_primary" class="text-3xs font-medium text-warning-text">PK</span>
      <span v-if="columnReferences?.length" class="text-3xs font-medium text-info-text">FK</span>
    </div>
    <div class="flex flex-wrap items-baseline gap-x-1 text-muted-foreground">
      <span>{{ column.nullable ? 'NULL' : 'NOT NULL' }}</span>
      <span aria-hidden="true">·</span>
      <span>{{ t('structure.fields.default') }}</span>
      <code class="whitespace-pre-wrap font-mono text-foreground">{{ columnDefault }}</code>
    </div>
    <div v-for="fk in columnReferences" :key="fk.name" class="flex items-baseline gap-1">
      <span class="shrink-0 text-muted-foreground">{{ t('structure.foreignKeys.reference') }}</span>
      <span>{{ [fk.ref_schema, fk.ref_table, fk.ref_column].filter(Boolean).join('.') }}</span>
    </div>
    <p
      v-if="column.comment"
      class="whitespace-pre-wrap text-muted-foreground"
    >{{ column.comment }}</p>
  </UiDetailsPopover>
</template>
