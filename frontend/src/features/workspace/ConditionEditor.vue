<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, useId, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Calendar, Search, X } from 'lucide-vue-next'
import type { ColumnMeta } from '@/api/metadata'
import DateCellOverlay from '@/components/grid/interaction/DateCellOverlay.vue'
import { applyPanelDatePick, dateYmd, mergePanelTime, mysqlDateKind, parseDateInput } from '@/lib/dateInput'
import UiButton from '@/components/ui/UiButton.vue'
import UiColumnLabel from '@/components/ui/UiColumnLabel.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import { PopoverAnchor, PopoverContent, PopoverPortal, PopoverRoot } from 'reka-ui'
import UiEditMenu from '@/components/ui/UiEditMenu.vue'
import UiFormField from '@/components/ui/UiFormField.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { OPTION_ROW_CLASS, useListHoverGuard } from '@/components/ui/optionRow'
import { uuid } from '@/lib/id'
import { formatColumnType, isStringType } from '@/lib/mysqlTypes'
import { escapePatternText } from '@/lib/searchCore'
import { conditionSpans, filterOperators, parseFilterValues, validateFilter, type FilterCondition } from './visualFilter'

const props = defineProps<{
  trigger: HTMLElement
  bar?: HTMLElement
  panel?: HTMLElement
  columns: ColumnMeta[]
  relationColumns: string[]
  metadataError?: string
  conditions: FilterCondition[]
  initial?: FilterCondition
  column?: string
  rows: number
  nested: boolean
}>()
const emit = defineEmits<{
  close: []
  save: [condition: FilterCondition, run: boolean]
}>()
const { t } = useI18n()
const id = props.initial?.id ?? uuid()

// A chip returns focus to itself but shares the add button's placement.
const anchor = props.bar ?? {
  contextElement: props.trigger,
  getBoundingClientRect() {
    const row = props.panel ? props.trigger.closest('[data-col-name]') : null
    const box = (row ?? props.trigger).getBoundingClientRect()
    const left = props.panel?.getBoundingClientRect().right ?? box.left
    return new DOMRect(left, box.top, 0, box.height)
  },
}
let dismissedOutside = false
function onOutside(event: Event) {
  // The select and edit menu open in their own portals.
  if (event.target instanceof Element && event.target.closest('[data-filter-calendar], [data-reka-popper-content-wrapper] :is([role="listbox"], [role="menu"])')) {
    event.preventDefault()
    return
  }
  dismissedOutside = true
}
onUnmounted(() => {
  if (!dismissedOutside && props.trigger.isConnected && document.activeElement === document.body) {
    props.trigger.focus({ preventScroll: true })
  }
})
const counts = computed(() => {
  const result = new Map<string, number>()
  for (const item of props.conditions) result.set(item.column, (result.get(item.column) ?? 0) + 1)
  return result
})
const relations = computed(() => new Set(props.relationColumns))
const listId = useId()
const search = useTemplateRef<InstanceType<typeof UiInput>>('search')
const fields = useTemplateRef<HTMLElement>('fields')
const firstValue = useTemplateRef<InstanceType<typeof UiInput>>('firstValue')
const listInput = useTemplateRef<HTMLTextAreaElement>('listInput')
const query = ref('')
const cursor = ref(-1)
const guardHover = useListHoverGuard()
const pattern = computed(() => {
  const text = escapePatternText(query.value.trim()).replaceAll('*', '\\*')
  return text ? new RegExp('(' + text + ')', 'id') : null
})
const matches = computed(() => {
  const text = query.value.trim().toLowerCase()
  return props.columns.filter((column) => column.name.toLowerCase().includes(text))
})
const emptyMessage = computed(() => {
  if (props.metadataError) return props.metadataError
  if (props.columns.length) return t('filter.noMatchingFields')
  return props.metadataError === undefined ? t('workspace.loading') : t('filter.noFields')
})
function focusValue() {
  const field = firstValue.value?.inputEl
  const input = listInput.value ?? (field?.disabled ? null : field) ?? search.value?.inputEl
  input?.focus({ preventScroll: true })
  const selected = matches.value.findIndex((column) => column.name === form.value.name)
  if (selected >= 0) document.getElementById(listId + '-' + selected)?.scrollIntoView({ block: 'nearest' })
}
watch(matches, () => {
  cursor.value = -1
  const list = document.getElementById(listId)
  if (list) list.scrollTop = 0
}, { flush: 'post' })
function navigate(event: KeyboardEvent) {
  if (event.isComposing || !matches.value.length) return
  if (event.key === 'Enter') {
    event.preventDefault()
    const column = matches.value[cursor.value]
    if (column) select(column)
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const count = matches.value.length
    const step = event.key === 'ArrowDown' ? 1 : -1
    cursor.value = cursor.value === -1 ? (step > 0 ? 0 : count - 1) : (cursor.value + step + count) % count
    document.getElementById(listId + '-' + cursor.value)?.scrollIntoView({ block: 'nearest' })
  }
}

function listText(value: string): string {
  return !value || value.trim() !== value || /[,，\r\n\t"']/.test(value)
    ? '"' + value.replaceAll('"', '""') + '"'
    : value
}

function inputFor(name: string, type: string, item?: FilterCondition) {
  const op = item?.op ?? 'eq'
  const list = op === 'in' || op === 'not_in'
  const values = item?.values ?? []
  return {
    name, type, op,
    value: list ? '' : values[0] ?? '',
    empty: (op === 'eq' || op === 'ne') && values[0] === '',
    upper: op === 'between' ? values[1] ?? '' : '',
    pending: list ? values.map(listText).join(', ') : '',
  }
}

// 搜索仅移动候选游标。显式切换字段时保留各字段在本次编辑中的输入。
const initialName = props.initial?.column ?? props.column ?? ''
const form = ref(inputFor(initialName, props.initial?.type ?? props.columns.find((c) => c.name === initialName)?.type ?? '', props.initial))
const drafts = new Map<string, ReturnType<typeof inputFor>>()
const current = computed(() => props.columns.find((c) => c.name === form.value.name))
function select(column: ColumnMeta) {
  if (fields.value) fields.value.scrollTop = 0
  if (form.value.name) drafts.set(form.value.name, form.value)
  form.value = drafts.get(column.name) ?? inputFor(column.name, column.type)
  form.value.type = column.type
  void nextTick(focusValue)
}
const operators = computed(() => {
  const options = Object.entries(filterOperators).map(([value, label]) => ({ value, label }))
  if (isStringType(form.value.type) || /^(enum|set)\b/i.test(form.value.type)) {
    options.push({ value: 'empty', label: "= ''" }, { value: 'not_empty', label: "<> ''" })
  }
  return options
})
const selectedOperator = computed(() => form.value.empty
  ? form.value.op === 'eq' ? 'empty' : 'not_empty'
  : form.value.op)
const noValue = computed(() => form.value.empty || form.value.op === 'is_null' || form.value.op === 'is_not_null')
const range = computed(() => form.value.op === 'between')
const list = computed(() => form.value.op === 'in' || form.value.op === 'not_in')
const pending = computed(() => parseFilterValues(form.value.pending))
function changeOperator(op: string) {
  const draft = form.value
  if ((op === 'in' || op === 'not_in') && !list.value && !range.value && !draft.pending) {
    if (draft.empty) draft.pending = "''"
    else if (!noValue.value && draft.value) draft.pending = listText(draft.value)
  }
  draft.empty = op === 'empty' || op === 'not_empty'
  draft.op = op === 'empty' ? 'eq' : op === 'not_empty' ? 'ne' : op as FilterCondition['op']
}
const condition = computed<FilterCondition>(() => {
  const { name, type, op, value, empty, upper } = form.value
  let values: string[] = []
  if (list.value) values = pending.value ?? []
  else if (range.value) values = [value, upper]
  else if (empty || (!noValue.value && value)) values = [empty ? '' : value]
  return { id, column: name, type, op, values, join: props.initial?.join ?? 'and', enabled: props.initial?.enabled ?? true }
})
const error = computed(() => {
  const item = condition.value
  if (!item.column) return t('filter.selectField')
  if (!current.value || current.value.type !== item.type)
    return t('filter.invalidColumn', { column: item.column })
  if (list.value && !pending.value) return t('filter.invalidList')
  if (range.value && !form.value.value) return t('filter.missingLower')
  if (range.value && !form.value.upper) return t('filter.missingUpper')
  if (!noValue.value && !item.values.length) return t('filter.missingValue')
  if (!validateFilter({ items: [item] }, [current.value]))
    return t('filter.invalidValue', { column: item.column })
  return ''
})
const showError = computed(() => {
  if (!form.value.name) return false
  if (!current.value || current.value.type !== form.value.type) return true
  if (range.value) return !!(form.value.value && form.value.upper)
  if (list.value) return !!form.value.pending
  return !!condition.value.values.length
})
function save(run: boolean) {
  if (!error.value) emit('save', condition.value, run)
}
const upperValue = useTemplateRef<InstanceType<typeof UiInput>>('upperValue')
const dateKind = computed(() => {
  const kind = mysqlDateKind(form.value.type)
  return kind === 'time' || ['like', 'not_like'].includes(form.value.op) ? null : kind
})
const calendar = ref<{
  target: 'value' | 'upper'
  trigger: HTMLElement
  kind: 'date' | 'datetime'
  today: string
  selected: string | null
  time: string
  original: string
  invalidTime: boolean
  beside: boolean
} | null>(null)

watch([current, selectedOperator], () => { calendar.value = null })

function openCalendar(target: 'value' | 'upper', event: MouseEvent) {
  const kind = dateKind.value
  if (!kind) return
  const now = new Date()
  const parsed = parseDateInput(form.value[target], kind, now)?.normalized
  const trigger = event.currentTarget as HTMLElement
  calendar.value = {
    target, kind, trigger, original: form.value[target], invalidTime: false,
    beside: window.innerWidth - trigger.getBoundingClientRect().right >= 220,
    today: dateYmd(now), selected: parsed?.slice(0, 10) ?? null, time: parsed?.slice(11) ?? '',
  }
}
function pickDate(date: string) {
  const panel = calendar.value
  if (!panel || panel.invalidTime) return
  form.value[panel.target] = applyPanelDatePick(form.value[panel.target], panel.kind, date, new Date())
  finishCalendar()
}
function setTime(text: string) {
  const panel = calendar.value
  if (!panel) return
  // 始终基于打开时的值合并，不能把上一次可解析的时间当作最终输入。
  const now = new Date()
  const merged = text.trim() ? mergePanelTime(panel.original, text, now) : panel.original
  panel.invalidTime = merged === null
  form.value[panel.target] = merged ?? (panel.selected ?? dateYmd(now)) + ' ' + text
}
function revertTime() {
  const panel = calendar.value
  if (panel) form.value[panel.target] = panel.original
}
function finishCalendar() {
  if (calendar.value?.invalidTime) return
  const field = calendar.value?.target === 'upper' ? upperValue : firstValue
  calendar.value = null
  void nextTick(() => field.value?.inputEl?.focus({ preventScroll: true }))
}
function fillRange(text: string): boolean {
  if (!range.value || form.value.value || form.value.upper) return false
  const pair = parseFilterValues(text)
  if (pair?.length !== 2) return false
  form.value.value = pair[0]
  form.value.upper = pair[1]
  return true
}
function pasteRange(event: ClipboardEvent) {
  if (fillRange(event.clipboardData?.getData('text/plain') ?? '')) event.preventDefault()
}
function valueKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.key !== 'Enter') return
  event.preventDefault()
  if (range.value && event.target === firstValue.value?.inputEl) upperValue.value?.inputEl?.focus()
  else save(false)
}
const menu = ref<{ x: number; y: number } | null>(null)
// Clipboard reads may finish after the menu closes. Keep the input mounted
// and use a multiline buffer for an empty range, before a text input drops newlines.
const menuInput = ref<HTMLInputElement | HTMLTextAreaElement | null>(null)
const rangeBuffer = useTemplateRef<HTMLTextAreaElement>('rangeBuffer')
let rangeTarget: HTMLInputElement | null = null
function editText(event: MouseEvent) {
  const input = event.target
  if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) return
  event.stopPropagation()
  event.preventDefault()
  const boundary = input === firstValue.value?.inputEl || input === upperValue.value?.inputEl
  rangeTarget = range.value && boundary && !form.value.value && !form.value.upper ? input : null
  if (rangeBuffer.value) rangeBuffer.value.value = ''
  menuInput.value = rangeTarget ? rangeBuffer.value : input
  menu.value = { x: event.clientX, y: event.clientY }
}
function pasteBounds() {
  const text = rangeBuffer.value?.value
  if (!text || !rangeTarget?.isConnected || form.value.value || form.value.upper) return
  if (fillRange(text)) return
  rangeTarget.value = text
  rangeTarget.dispatchEvent(new Event('input', { bubbles: true }))
}
function closeMenu() {
  menu.value = null
  rangeTarget?.focus({ preventScroll: true })
}
</script>

<template>
  <PopoverRoot open :modal="false" @update:open="!$event && emit('close')">
    <PopoverAnchor :reference="anchor" class="hidden" />
    <PopoverPortal>
      <PopoverContent
        data-filter-panel
        side="bottom"
        align="start"
        :side-offset="4"
        :collision-padding="8"
        :aria-label="t(initial ? 'filter.editCondition' : 'filter.addCondition')"
        class="z-50 flex w-[min(33rem,100vw-1rem)] flex-col overflow-hidden rounded-md border border-border bg-popover text-xs text-foreground shadow-2"
        style="max-height: var(--reka-popover-content-available-height)"
        @open-auto-focus.prevent="focusValue"
        @close-auto-focus.prevent
        @interact-outside="onOutside"
        @escape-key-down="$event.isComposing && $event.preventDefault()"
        @contextmenu="editText"
      >
        <div class="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
          <label class="flex h-(--chrome-control) min-w-0 flex-1 items-center gap-1.5 rounded border border-border bg-card px-2 focus-within:border-ring">
            <Search class="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
            <UiInput
              ref="search"
              v-model="query"
              bare
              type="search"
              class="h-full min-w-0 flex-1"
              spellcheck="false"
              :aria-label="t('filter.searchFields')"
              :placeholder="t('filter.searchFields')"
              role="combobox"
              :aria-controls="listId"
              :aria-activedescendant="cursor >= 0 ? listId + '-' + cursor : undefined"
              aria-expanded="true"
              @keydown="navigate"
            />
          </label>
          <UiIconButton :icon="X" :title="t('workspace.close')" @click="emit('close')" />
        </div>
        <div class="grid h-[clamp(13rem,36vh,19rem)] min-h-0 grid-cols-[32%_minmax(0,1fr)] overflow-hidden max-[30rem]:h-[55vh] max-[30rem]:grid-cols-1 max-[30rem]:grid-rows-[1fr_2fr]">
          <div
            :id="listId"
            role="listbox"
            :aria-label="t('filter.fieldHeader')"
            class="min-w-0 overflow-auto border-r border-border p-1 max-[30rem]:border-r-0 max-[30rem]:border-b"
            @pointermove.capture="guardHover"
          >
            <p v-if="!matches.length" class="px-2 py-1 text-muted-foreground">{{ emptyMessage }}</p>
            <button
              v-for="(column, index) in matches"
              :id="listId + '-' + index"
              :key="column.name"
              type="button"
              role="option"
              tabindex="-1"
              :aria-selected="column.name === form.name"
              :class="[OPTION_ROW_CLASS, column.name === form.name && 'bg-muted text-info-text']"
              :data-highlighted="cursor === index ? '' : undefined"
              :title="column.name + ' · ' + formatColumnType(column.type)"
              @pointermove="cursor = index"
              @mousedown.left.prevent
              @click="select(column)"
            >
              <UiColumnLabel
                class="flex-1"
                :column="column"
                :foreign-key="relations.has(column.name)"
                :highlight-pattern="pattern"
              />
              <span
                v-if="counts.has(column.name)"
                class="shrink-0 rounded-full text-center text-3xs"
                :class="counts.get(column.name) === 1 ? 'size-1.5 bg-info-text' : 'min-w-4 text-info-text'"
                :title="t('filter.conditionCount', { count: counts.get(column.name) })"
              >{{ counts.get(column.name) === 1 ? '' : counts.get(column.name) }}</span>
            </button>
          </div>
          <section ref="fields" class="flex min-w-0 flex-col gap-2 overflow-auto p-3 [&>*]:shrink-0">
            <template v-if="current">
              <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                <UiColumnLabel :column="current" :foreign-key="relations.has(current.name)" :title="current.name" />
                <span class="min-w-0 wrap-anywhere text-muted-foreground">{{ formatColumnType(current.type) }}</span>
              </div>
              <UiFormField class="condition-field" :label="t('filter.operatorHeader')">
                <UiSelect :model-value="selectedOperator" :options="operators" class="min-w-0 flex-1" @update:model-value="changeOperator($event)" />
              </UiFormField>
              <template v-if="!noValue">
                <div v-if="list" class="flex flex-col gap-1">
                  <label class="flex items-center justify-between text-2xs text-muted-foreground" :for="listId + '-values'">
                    {{ t('filter.value') }}
                    <span v-if="pending" class="tabular-nums">{{ t('filter.valueCount', pending.length) }}</span>
                  </label>
                  <textarea
                    :id="listId + '-values'"
                    ref="listInput"
                    v-model="form.pending"
                    rows="1"
                    class="w-full resize-none rounded border border-input bg-card px-2 text-xs leading-4 outline-none focus:border-ring"
                    style="field-sizing: content; min-height: var(--chrome-control); max-height: calc(var(--chrome-control) + 3rem); padding-block: calc((var(--chrome-control) - 1rem - 2px) / 2)"
                    :placeholder="t('filter.listHint')"
                  />
                </div>
                <template v-else>
                  <UiFormField class="condition-field" :label="t(range ? 'filter.lowerBound' : 'filter.value')">
                    <UiInput
                      ref="firstValue"
                      v-model="form.value"
                      class="h-(--chrome-control) min-w-0"
                      @paste="pasteRange"
                      @keydown="valueKeydown"
                    />
                    <UiIconButton
                      v-if="dateKind"
                      :icon="Calendar"
                      :title="form.name + ' · ' + t(range ? 'filter.lowerBound' : 'filter.value')"
                      aria-haspopup="dialog"
                      :aria-expanded="calendar?.target === 'value'"
                      @click="openCalendar('value', $event)"
                    />
                  </UiFormField>
                  <UiFormField class="condition-field" v-if="range" :label="t('filter.upperBound')">
                    <UiInput
                      ref="upperValue"
                      v-model="form.upper"
                      class="h-(--chrome-control) min-w-0"
                      @paste="pasteRange"
                      @keydown="valueKeydown"
                    />
                    <UiIconButton
                      v-if="dateKind"
                      :icon="Calendar"
                      :title="form.name + ' · ' + t('filter.upperBound')"
                      aria-haspopup="dialog"
                      :aria-expanded="calendar?.target === 'upper'"
                      @click="openCalendar('upper', $event)"
                    />
                  </UiFormField>
                </template>
              </template>
            </template>
            <p v-if="!condition.enabled" class="text-warning-text">{{ t('filter.disabledHint') }}</p>
            <p v-if="error" role="status" class="wrap-anywhere" :class="showError ? 'text-error-text' : 'text-muted-foreground'">{{ error }}</p>
            <details v-else open>
              <summary class="cursor-pointer text-muted-foreground">{{ t('filter.preview') }}</summary>
              <code class="mt-1 block max-h-20 overflow-auto rounded bg-muted/45 p-2 select-text whitespace-pre-wrap wrap-anywhere"><span v-for="(part, index) in conditionSpans(condition)" :key="index" :class="part.color">{{ part.text }}</span></code>
            </details>
          </section>
        </div>
        <PopoverRoot v-if="calendar" :key="calendar.target" open :modal="false" @update:open="!$event && (calendar = null)">
          <PopoverAnchor :reference="calendar.trigger" class="hidden" />
          <PopoverPortal>
            <PopoverContent
              :side="calendar.beside ? 'right' : 'bottom'"
              :align="calendar.beside ? 'start' : 'end'"
              :side-offset="calendar.beside ? 18 : 4"
              :collision-padding="8"
              @escape-key-down="revertTime"
              data-filter-calendar
              class="z-50 max-h-(--reka-popover-content-available-height) overflow-auto rounded-md shadow-2"
              :aria-label="form.name"
              @open-auto-focus.prevent
              @close-auto-focus.prevent
            >
              <DateCellOverlay
                style="position: relative"
                :selected="calendar.selected"
                :initial-year="Number((calendar.selected ?? calendar.today).slice(0, 4))"
                :initial-month="Number((calendar.selected ?? calendar.today).slice(5, 7))"
                :today="calendar.today"
                :with-time="calendar.kind === 'datetime'"
                :initial-time="calendar.time"
                @pick="pickDate"
                @time-input="setTime"
                @time-done="finishCalendar"
              />
            </PopoverContent>
          </PopoverPortal>
        </PopoverRoot>
        <textarea ref="rangeBuffer" hidden @input="pasteBounds" />
        <UiEditMenu
          :input="menuInput"
          :x="menu?.x ?? 0"
          :y="menu?.y ?? 0"
          :open="!!menu"
          @close="closeMenu"
        />
        <footer class="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-muted/45 px-3 py-2">
          <span class="mr-auto self-center text-xs text-muted-foreground">{{ t('filter.currentRows', { count: rows }) }}</span>
          <UiButton size="sm" variant="ghost" @click="emit('close')">{{ t('edit.cancel') }}</UiButton>
          <UiButton size="sm" :variant="nested ? 'primary' : 'default'" :disabled="!!error" @click="save(false)">{{ t('filter.saveDraft') }}</UiButton>
          <UiButton v-if="!nested" size="sm" variant="primary" :disabled="!!error" @click="save(true)">{{ t('filter.applyRun') }}</UiButton>
        </footer>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>

<style scoped>
.condition-field {
  height: auto;
  align-items: stretch;
  flex-direction: column;
  gap: 0.25rem;
  padding: 0;
}
.condition-field :deep(label) {
  width: auto;
}
</style>
