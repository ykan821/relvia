<script setup lang="ts">
/**
 * One table card on the global ER canvas (cards from any instance,
 * identity is the composite conn:schema.table key). Click-to-connect:
 * clicking the first column shows its [1]/[N] toggle immediately;
 * clicking the second column creates the relation with the source's
 * current cardinality. Connected columns get hover-revealed quick-edit:
 * degree 1 toggles directly, degree ≥2 shows a count chip opening a
 * per-relation popover.
 */
import { computed, ref, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, ChevronRight, KeyRound, Pin, PinOff } from 'lucide-vue-next'
import { useRelationsStore } from '@/stores/relations'
import { DropdownMenuItem } from 'reka-ui'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import {
  erExpandedTables,
  setHoveredRelations,
  useErCardState,
  visibleColumnsOf,
  type ColumnRelation,
} from './erNodeData'
import { useErAuthoring } from './erAuthoring'
import ErCardinalityToggle from './ErCardinalityToggle.vue'
import { tableRefKey, type TableCard } from '@/lib/relationModel'

/** Card payload: the table plus the canvas-injected column highlight. */
interface ErTableData extends TableCard {
  fkColumns: string[]
}

const props = defineProps<{ node: { getData: () => unknown } }>()

const { source, clickColumn, setSourceCardinality, updateRelationCard } = useErAuthoring()
const relationsStore = useRelationsStore()
const { t } = useI18n()

const table = ref<ErTableData | null>(null)
watchEffect(() => {
  table.value = props.node.getData() as ErTableData
})

// Store-derived card state (shared singleton computed from relations).
const { connectedColumnsByKey, pinnedColumnsByKey, columnRelationsIndex, connectionLabels } =
  useErCardState()

/** Instance badge — derived, survives connection renames. */
const connectionLabel = computed(
  () => connectionLabels.value[table.value?.connectionId ?? ''] ?? table.value?.connectionId ?? '',
)

/** Composite canvas identity (stable across same-named tables). */
const nodeKey = computed(() =>
  table.value ? tableRefKey(table.value) : '',
)

const connectedColumns = computed(() => connectedColumnsByKey.value[nodeKey.value] ?? [])
const isExpanded = computed(() => erExpandedTables.has(nodeKey.value))

const pinnedColumns = computed(() => pinnedColumnsByKey.value[nodeKey.value]?.columns ?? [])

const displayColumns = computed(() => {
  if (!table.value) return []
  return visibleColumnsOf(
    table.value,
    connectedColumns.value,
    pinnedColumns.value,
    isExpanded.value,
  )
})

interface ColumnRow {
  name: string
  is_primary: boolean
  role: 'pk' | 'connected' | 'other'
  relations: ColumnRelation[]
}

const rows = computed<ColumnRow[]>(() =>
  displayColumns.value.map((column) => ({
    ...column,
    relations: columnRelationsIndex.value[`${nodeKey.value}.${column.name}`] ?? [],
  })),
)

const hiddenCount = computed(() => {
  if (!table.value || isExpanded.value) return 0
  return table.value.columns.length - displayColumns.value.length
})

const sourceColumn = computed(() => {
  if (!source.value || !table.value) return null
  if (source.value.connectionId !== table.value.connectionId) return null
  if (source.value.schema !== table.value.schema) return null
  return source.value.table === table.value.name ? source.value.column : null
})
const sourceCard = computed(() => source.value?.cardinality ?? '1')

function toggleExpand(): void {
  const key = nodeKey.value
  if (!key) return
  if (erExpandedTables.has(key)) erExpandedTables.delete(key)
  else erExpandedTables.add(key)
}

// Multi-relation popover: fixed-positioned at the click point (escapes the
// card's overflow-hidden), closed by its backdrop.
const popoverFor = ref<string | null>(null)
const popoverAt = ref({ x: 0, y: 0 })

function openPopover(column: string, event: MouseEvent): void {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  popoverAt.value = { x: rect.right, y: rect.bottom + 4 }
  popoverFor.value = column
}

// Row context menu: pin/unpin the working set (the inverse of dragging a
// column in, and a way to pin spotted columns during inspect).
const rowMenuFor = ref<string | null>(null)
const rowMenuAt = ref({ x: 0, y: 0 })

function openRowMenu(column: string, event: MouseEvent): void {
  rowMenuAt.value = { x: event.clientX, y: event.clientY }
  rowMenuFor.value = column
}

function isPinned(column: string): boolean {
  return pinnedColumns.value.includes(column)
}

/** Menu target state, computed once (the template reads it twice). */
const menuColumnPinned = computed(() => isPinned(rowMenuFor.value ?? ''))

function togglePin(): void {
  if (!table.value || !rowMenuFor.value) return
  const ref = {
    connectionId: table.value.connectionId,
    schema: table.value.schema,
    table: table.value.name,
  }
  const column = rowMenuFor.value
  rowMenuFor.value = null
  if (isPinned(column)) relationsStore.unpinColumn(ref, column)
  else void relationsStore.pinColumns([{ ref, columns: [column] }])
}
</script>

<template>
  <div v-if="table" class="w-48 overflow-hidden rounded border border-border bg-card text-2xs shadow-1">
    <div class="flex h-7 items-center gap-1 border-b border-border bg-muted/60 px-2 font-mono font-medium">
      <span class="truncate" :title="`${connectionLabel} · ${table.schema}`">
        {{ table.name }}
      </span>
      <span
        class="shrink-0 rounded bg-info/12 px-1 text-4xs font-semibold text-info-text"
        :title="connectionLabel"
      >
        {{ connectionLabel }}
      </span>
      <span class="ml-auto shrink-0 text-4xs text-muted-foreground">{{ table.columns.length }}</span>
    </div>

    <div class="divide-y divide-muted-foreground/15">
      <div
        v-for="row in rows"
        :key="row.name"
        class="group flex h-[19px] cursor-pointer items-center gap-1 px-2 font-mono hover:bg-foreground/5"
        :class="[
          row.role !== 'other' ? 'bg-primary/15' : '',
          sourceColumn === row.name ? 'bg-primary/25 outline outline-1 outline-primary' : '',
        ]"
        @click="
          clickColumn({
            connectionId: table.connectionId,
            schema: table.schema,
            table: table.name,
            column: row.name,
          })
        "
        @mouseenter="setHoveredRelations(row.relations.map((rel) => rel.relationId))"
        @mouseleave="setHoveredRelations([])"
        @contextmenu.prevent.stop="openRowMenu(row.name, $event)"
      >
        <span v-if="row.role === 'connected'" class="size-1 shrink-0 rounded-full bg-primary" />
        <span :class="row.is_primary ? 'font-semibold' : ''">{{ row.name }}</span>
        <KeyRound v-if="row.is_primary" class="size-2.5 shrink-0 text-warning-text" />

        <!-- Authoring: source-side cardinality toggle (appears on first click) -->
        <ErCardinalityToggle
          v-if="sourceColumn === row.name"
          class="ml-auto"
          :value="sourceCard"
          @select="setSourceCardinality"
        />

        <!-- Quick-edit: single relation toggles directly on hover -->
        <ErCardinalityToggle
          v-else-if="row.relations.length === 1"
          class="ml-auto opacity-0 group-hover:opacity-100"
          :value="row.relations[0].myCard"
          @select="(card) => updateRelationCard(row.relations[0].relationId, row.relations[0].side, card)"
        />

        <!-- Quick-edit: multi-relation chip opens the per-relation popover -->
        <button
          v-else-if="row.relations.length > 1"
          class="ml-auto shrink-0 cursor-pointer rounded border border-primary/40 px-1 text-4xs font-semibold leading-4 text-primary opacity-0 hover:bg-(--primary-fill) hover:text-primary-foreground group-hover:opacity-100"
          :title="row.relations.map((rel) => `${rel.otherLabel}.${rel.otherTable}.${rel.otherColumn}`).join('\n')"
          @click.stop="openPopover(row.name, $event)"
        >
          ×{{ row.relations.length }}
        </button>
      </div>
    </div>

    <button
      v-if="hiddenCount > 0 || isExpanded"
      class="flex h-[14px] w-full cursor-pointer items-center gap-1 border-t border-border/40 px-2 font-mono text-3xs leading-none text-muted-foreground hover:bg-foreground/5"
      @click="toggleExpand"
    >
      <ChevronRight v-if="!isExpanded" class="size-2.5" />
      <ChevronDown v-else class="size-2.5" />
      {{ isExpanded ? 'collapse' : `+${hiddenCount} more` }}
    </button>

    <Teleport to="body">
      <UiPopoverMenu
        :open="!!rowMenuFor"
        :x="rowMenuAt.x"
        :y="rowMenuAt.y"
        @close="rowMenuFor = null"
      >
        <DropdownMenuItem as-child @select="togglePin">
          <UiPopoverItem>
            <PinOff v-if="menuColumnPinned" class="size-2.5 shrink-0" />
            <Pin v-else class="size-2.5 shrink-0" />
            {{ menuColumnPinned ? t('relations.unpin') : t('relations.pin') }}
          </UiPopoverItem>
        </DropdownMenuItem>
      </UiPopoverMenu>

      <div v-if="popoverFor" class="fixed inset-0 z-40" @click="popoverFor = null" />
      <div
        v-if="popoverFor"
        class="fixed z-50 flex flex-col gap-1 rounded-md border border-border bg-card p-1.5 text-foreground text-2xs shadow-2"
        :style="{ left: `${popoverAt.x}px`, top: `${popoverAt.y}px` }"
      >
        <div
          v-for="rel in columnRelationsIndex[`${nodeKey}.${popoverFor}`]"
          :key="rel.relationId"
          class="flex items-center gap-2"
        >
          <span class="font-mono text-muted-foreground">
            → {{ rel.otherLabel }} · {{ rel.otherTable }}.{{ rel.otherColumn }}
          </span>
          <ErCardinalityToggle
            :value="rel.myCard"
            @select="(card) => updateRelationCard(rel.relationId, rel.side, card)"
          />
        </div>
      </div>
    </Teleport>
  </div>
</template>
