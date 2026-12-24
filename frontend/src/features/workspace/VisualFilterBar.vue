<script setup lang="ts">
import { computed, onDeactivated, ref, shallowRef, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, Eye, EyeOff, Plus, X } from 'lucide-vue-next'
import { DropdownMenuItem } from 'reka-ui'
import type { ColumnMeta } from '@/api/metadata'
import type { LogicalOp } from '@/api/query'
import UiButton from '@/components/ui/UiButton.vue'
import UiCheckbox from '@/components/ui/UiCheckbox.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import { uuid } from '@/lib/id'
import FilterChip from './FilterChip.vue'
import FilterStrip from './FilterStrip.vue'
import ConditionEditor from './ConditionEditor.vue'
import type { FilterTarget } from './ColumnPanel.vue'
import {
  conditionSpans, conditionText, filterText, groupConditions, removeCondition, ungroupConditions, validateFilter,
  type FilterCondition, type FilterGroup,
} from './visualFilter'

const props = defineProps<{
  group: FilterGroup
  columns: ColumnMeta[]
  relationColumns: string[]
  rows: number
  preview: (group: FilterGroup) => string
  metadataError?: string
}>()
const emit = defineEmits<{ save: [group: FilterGroup, run: boolean] }>()
const { t } = useI18n()

// 同层连接符和右侧条件（或整个括号组）作为一个显示单元折叠。
function blocks(group: FilterGroup) {
  return group.items.map((item) => ({
    id: item.id,
    join: item.join,
    grouped: 'items' in item,
    conditions: 'items' in item ? item.items : [item],
  }))
}
const inline = computed(() => blocks(props.group))
const fieldBar = useTemplateRef('fieldBar')
const counts = computed(() => inline.value.map(block => block.conditions.length))

// 全部条件面板只替换自己的副本。子面板取消时保留已经在父面板中完成的调整。
const all = shallowRef<FilterGroup | null>(null)
const current = computed(() => all.value ?? props.group)
const sections = computed(() => blocks(current.value))
const conditions = computed(() => sections.value.flatMap((block) => block.conditions))
const selected = ref(new Set<string>())
const editor = shallowRef<{
  trigger: HTMLElement
  panel?: HTMLElement
  initial?: FilterCondition
  column?: string
  groupId?: string
} | null>(null)
const menu = shallowRef<{ id: string; join: LogicalOp; button: HTMLElement; x: number; y: number } | null>(null)
const effective = computed(() => filterText(current.value))
const invalid = computed(() => {
  const types = new Map(props.columns.map((column) => [column.name, column.type]))
  return conditions.value.find((item) => types.get(item.column) !== item.type)
})
const valid = computed(() => validateFilter(current.value, props.columns))
function openAll() {
  selected.value.clear()
  all.value = props.group
}
function edit(event: MouseEvent, initial?: FilterCondition, groupId?: string) {
  const trigger = event.currentTarget as HTMLElement
  editor.value = { trigger, initial, groupId }
}
function openField(target: FilterTarget) {
  editor.value = target
}
defineExpose({ openAll, openField })
onDeactivated(() => {
  editor.value = null
  all.value = null
  menu.value = null
})

function mixed(group: FilterGroup): boolean {
  const joins = group.items.slice(1).map((item) => item.join)
  return (joins.includes('and') && joins.includes('or')) ||
    group.items.some((item) => 'items' in item && mixed(item))
}
function change(group: FilterGroup, review = false, run = false) {
  if (all.value || (review && mixed(group))) {
    if (!all.value) selected.value.clear()
    all.value = group
  } else emit('save', group, run)
}
function acceptAll(run: boolean) {
  if (!all.value || (run && !valid.value)) return
  emit('save', all.value, run)
  all.value = null
}
function replaceCondition(id: string, update: (item: FilterCondition) => FilterCondition): FilterGroup {
  const replace = (item: FilterCondition) => item.id === id ? update(item) : item
  return {
    items: current.value.items.map((item) => 'items' in item
      ? { ...item, items: item.items.map(replace) }
      : replace(item)),
  }
}
function saveCondition(condition: FilterCondition, run: boolean) {
  const target = editor.value
  if (!target) return
  editor.value = null
  if (target.initial) {
    change(replaceCondition(target.initial.id, () => condition), false, run)
  } else if (target.groupId) {
    change({
      items: current.value.items.map((item) => item.id === target.groupId && 'items' in item
        ? { ...item, items: [...item.items, condition] }
        : item),
    }, true)
  } else change({ items: [...current.value.items, condition] }, true, run)
}
function toggle(id: string) {
  change(replaceCondition(id, (item) => ({ ...item, enabled: !item.enabled })))
}
function remove(id: string) {
  selected.value.delete(id)
  change(removeCondition(current.value, id))
}
function openMenu(event: MouseEvent, item: { id: string; join: LogicalOp }) {
  const button = event.currentTarget as HTMLElement
  const box = button.getBoundingClientRect()
  menu.value = { id: item.id, join: item.join, button, x: box.left, y: box.bottom }
}
function joinWith(join: LogicalOp) {
  const target = menu.value
  if (!target || target.join === join) return
  const items = current.value.items.map((item) => {
    if (item.id === target.id) return { ...item, join }
    if (!('items' in item)) return item
    return { ...item, items: item.items.map((child) => child.id === target.id ? { ...child, join } : child) }
  })
  change({ items }, true)
}
const canGroup = computed(() => groupConditions(current.value, selected.value, '') !== current.value)
function groupSelected() {
  if (!canGroup.value) return
  change(groupConditions(current.value, selected.value, uuid()))
  selected.value.clear()
}
</script>

<template>
  <div class="flex min-w-0 items-center text-xs">
    <div ref="fieldBar" class="flex min-w-0 flex-1">
      <FilterStrip
        v-slot="{ visible }"
        :icon="Plus"
        :title="t('filter.addCondition')"
        :expand-title="t('filter.allConditions')"
        :counts="counts"
        @add="edit($event)"
        @expand="openAll"
      >
        <div
          v-for="(block, i) in inline"
          :key="block.id"
          class="flex h-full shrink-0 items-center gap-1"
          :class="{ invisible: i >= visible }"
        >
          <button v-if="i" class="join" type="button" aria-haspopup="menu" @click="openMenu($event, block)">
            {{ block.join.toUpperCase() }}
          </button>
          <div class="flex h-full items-center gap-1 rounded" :class="{ 'bg-accent px-1 ring-1 ring-inset ring-foreground/25': block.grouped }">
            <span v-if="block.grouped" aria-hidden="true">(</span>
            <template v-for="(item, j) in block.conditions" :key="item.id">
              <button v-if="j" class="join" type="button" aria-haspopup="menu" @click="openMenu($event, item)">
                {{ item.join.toUpperCase() }}
              </button>
              <FilterChip
                :grouped="block.grouped"
                :inactive="!item.enabled"
                :remove-title="t('filter.removeCondition')"
                @edit="edit($event, item)"
                @remove="remove(item.id)"
              >
                <template #before>
                  <UiIconButton
                    size="xs"
                    :icon="item.enabled ? Eye : EyeOff"
                    :title="t(item.enabled ? 'filter.disableCondition' : 'filter.enableCondition')"
                    @click="toggle(item.id)"
                  />
                </template>
                <template #default><span v-for="(part, index) in conditionSpans(item)" :key="index" :class="part.color">{{ part.text }}</span></template>
              </FilterChip>
            </template>
            <span v-if="block.grouped" aria-hidden="true">)</span>
          </div>
        </div>
      </FilterStrip>
    </div>

    <UiDialog v-if="all" size="md" :title="t('filter.allConditions')" @close="all = null">
      <div class="flex w-[min(36rem,82vw)] flex-col gap-2 text-xs">
        <div class="flex flex-wrap items-center gap-1">
          <UiButton size="sm" @click="edit($event)"><Plus class="size-3" />{{ t('filter.addCondition') }}</UiButton>
          <UiButton size="sm" :disabled="!canGroup" @click="groupSelected">{{ t('filter.group') }}</UiButton>
          <span class="text-muted-foreground">{{ t('filter.groupHint') }}</span>
        </div>
        <div class="max-h-[42vh] overflow-auto">
          <div v-for="(block, i) in sections" :key="block.id" class="mb-1">
            <button v-if="i" class="join" type="button" aria-haspopup="menu" @click="openMenu($event, block)">
              {{ block.join.toUpperCase() }}
            </button>
            <div :class="block.grouped ? 'rounded border border-border bg-muted/45 p-1' : ''">
              <div v-if="block.grouped" class="flex flex-wrap items-center gap-1">
                <span class="mr-auto px-1 font-mono">(</span>
                <UiButton size="sm" variant="ghost" @click="edit($event, undefined, block.id)">
                  <Plus class="size-3" />{{ t('filter.addToGroup') }}
                </UiButton>
                <UiButton size="sm" variant="ghost" @click="change(ungroupConditions(current, block.id))">{{ t('filter.ungroup') }}</UiButton>
              </div>
              <template v-for="(item, j) in block.conditions" :key="item.id">
                <button v-if="j" class="join" type="button" aria-haspopup="menu" @click="openMenu($event, item)">
                  {{ item.join.toUpperCase() }}
                </button>
                <div class="flex min-h-(--chrome-control) items-center gap-1 rounded px-1 hover:bg-foreground/5">
                  <UiCheckbox
                    v-if="!block.grouped"
                    :aria-label="conditionText(item, true)"
                    :model-value="selected.has(item.id)"
                    @update:model-value="$event ? selected.add(item.id) : selected.delete(item.id)"
                  />
                  <UiIconButton
                    :icon="item.enabled ? Eye : EyeOff"
                    :title="t(item.enabled ? 'filter.disableCondition' : 'filter.enableCondition')"
                    @click="toggle(item.id)"
                  />
                  <button
                    type="button"
                    class="min-w-0 flex-1 cursor-pointer rounded px-1 py-1 text-left whitespace-pre-wrap wrap-anywhere focus-visible:ring-1 focus-visible:ring-ring"
                    :class="{ 'text-muted-foreground line-through': !item.enabled }"
                    @click="edit($event, item)"
                  ><span v-for="(part, index) in conditionSpans(item)" :key="index" :class="part.color">{{ part.text }}</span></button>
                  <UiIconButton :icon="X" :title="t('filter.removeCondition')" @click="remove(item.id)" />
                </div>
              </template>
              <div v-if="block.grouped" class="px-1 font-mono">)</div>
            </div>
          </div>
        </div>
        <p v-if="invalid" role="alert" class="wrap-anywhere text-error-text">{{ t('filter.invalidColumn', { column: invalid.column }) }}</p>
        <p v-else-if="!valid" role="alert" class="text-error-text">{{ t('filter.checkValues') }}</p>
        <p v-else-if="!effective" class="text-warning-text">{{ t('filter.unfiltered') }}</p>
        <code v-else class="max-h-24 overflow-auto rounded bg-muted/45 p-2 select-text whitespace-pre-wrap wrap-anywhere">{{ effective }}</code>
        <details v-if="valid">
          <summary class="cursor-pointer text-muted-foreground">{{ t('filter.preview') }}</summary>
          <code class="mt-1 block max-h-32 overflow-auto rounded bg-muted/45 p-2 select-text whitespace-pre-wrap wrap-anywhere">{{ preview(current) }}</code>
        </details>
      </div>
      <template #footer>
        <span class="mr-auto self-center text-xs text-muted-foreground">{{ t('filter.currentRows', { count: rows }) }}</span>
        <UiButton variant="ghost" size="sm" @click="all = null">{{ t('edit.cancel') }}</UiButton>
        <UiButton size="sm" @click="acceptAll(false)">{{ t('filter.saveDraft') }}</UiButton>
        <UiButton variant="primary" size="sm" :disabled="!valid" @click="acceptAll(true)">{{ t('filter.applyRun') }}</UiButton>
      </template>
    </UiDialog>
    <ConditionEditor
      v-if="editor"
      :key="editor.initial?.id ?? editor.column ?? editor.groupId"
      :trigger="editor.trigger"
      :bar="all || editor.panel ? undefined : fieldBar ?? undefined"
      :panel="editor.panel"
      :initial="editor.initial"
      :column="editor.column"
      :columns="columns"
      :conditions="conditions"
      :relation-columns="relationColumns"
      :metadata-error="metadataError"
      :rows="rows"
      :nested="!!all"
      @close="editor = null"
      @save="saveCondition"
    />
    <UiPopoverMenu v-if="menu" open :x="menu.x" :y="menu.y" :focus-return="menu.button" @close="menu = null">
      <DropdownMenuItem v-for="op in (['and', 'or'] as const)" :key="op" as-child @select="joinWith(op)">
        <UiPopoverItem>
          <Check class="size-3" :class="{ invisible: menu.join !== op }" />
          {{ op.toUpperCase() }}
        </UiPopoverItem>
      </DropdownMenuItem>
    </UiPopoverMenu>
  </div>
</template>

<style scoped>
.join {
  pointer-events: auto;
  cursor: pointer;
  border-radius: var(--radius);
  padding-inline: 0.25rem;
  min-height: 1.125rem;
  color: var(--muted-foreground);
  font-size: var(--text-2xs);
  font-weight: 500;
}
.join:hover,
.join:focus-visible {
  color: var(--foreground);
  background: color-mix(in srgb, var(--foreground) 8%, transparent);
}
.join:focus-visible {
  box-shadow: inset 0 0 0 1px var(--ring);
}
</style>
