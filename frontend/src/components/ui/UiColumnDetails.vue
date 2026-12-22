<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatColumnType } from '@/lib/mysqlTypes'
import { PopoverAnchor, PopoverContent, PopoverPortal, PopoverRoot } from 'reka-ui'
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
  <PopoverRoot
    :open="true"
    @update:open="!$event && emit('close')"
  >
    <PopoverAnchor :reference="anchor" class="hidden" />
    <PopoverPortal>
      <PopoverContent
        side="right"
        align="start"
        :side-offset="6"
        :collision-padding="8"
        hide-when-detached
        class="z-40 w-max overflow-auto rounded border border-border bg-popover px-2 py-1.5 text-2xs leading-4 text-foreground shadow-2"
        style="max-height: min(20rem, var(--reka-popover-content-available-height)); max-width: min(20rem, 100vw - 1rem)"
        @open-auto-focus.prevent
        @close-auto-focus.prevent
        @mouseenter="emit('enter')"
        @mouseleave="emit('close')"
      >
        <div :id="detailsId" class="space-y-0.5 wrap-anywhere">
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
        </div>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
