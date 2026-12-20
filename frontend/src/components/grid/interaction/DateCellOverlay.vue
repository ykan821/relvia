<script setup lang="ts">
/**
 * The date cell-panel: a month calendar positioned under the editing
 * cell by its host (which teleports it out of the clipped grid cell
 * and supplies the coordinates). The month grid — weekday glyphs,
 * Monday-first weeks, fixed six rows, the selection and today marks —
 * is the reka Calendar primitive; the wrapper keeps the host's focus
 * discipline (every calendar press is mousedown.prevent, so the edit
 * input never blurs and the session survives the whole visit; the
 * calendar never takes the keyboard — arrows stay with the input).
 * Out-of-month padding renders as the old blank squares: hidden and
 * disabled, so a stray press cannot pick a day the header does not
 * name. The datetime time row is the one deliberate exception: it is
 * an input, it takes focus and keys, and the host's blur tolerance
 * keeps the session alive across the visit.
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronLeft, ChevronRight } from 'lucide-vue-next'
import {
  CalendarCell,
  CalendarCellTrigger,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHead,
  CalendarGridRow,
  CalendarHeadCell,
  CalendarHeader,
  CalendarHeading,
  CalendarNext,
  CalendarPrev,
  CalendarRoot,
} from 'reka-ui'
import { parseDate, CalendarDate } from '@internationalized/date'
import type { DateValue } from 'reka-ui'
import { parseDateInput } from '@/lib/dateInput'

const props = withDefaults(
  defineProps<{
    /** The draft's parsed date (YYYY-MM-DD) — the highlighted day. */
    selected: string | null
    /** The month the panel opens on (the draft's, else today's). */
    initialYear: number
    initialMonth: number
    /** Today as YYYY-MM-DD — the bold mark and the Today row's pick. */
    today: string
    /** Show the time-of-day row (datetime columns only; a time
     *  column gets no panel at all). */
    withTime?: boolean
    /** The time part the panel opens on (HH:MM:SS[.frac] or '') —
     *  the row's mount-time anchor and Escape revert, never re-synced
     *  from the draft afterwards. */
    initialTime?: string
  }>(),
  { withTime: false, initialTime: '' },
)
const emit = defineEmits<{
  pick: [dateText: string]
  /** The row's current text — the host merges it while it parses. */
  timeInput: [timeText: string]
  /** Enter/Tab in the row: the host returns focus to the cell input. */
  timeDone: []
  /** Focus left the row — the host decides whether the session ends. */
  timeFocusout: [event: FocusEvent]
}>()

const { locale, t } = useI18n()

// The primitive's view month, driven as a controlled placeholder: the
// numeric header reads it, and the out-of-month disable rule compares
// against it. The panel mounts per edit session, so the opening
// month is simply the ref's initial value. The values cross into
// reka's DateValue with a no-op cast: reka re-exports the library's
// type, but the class's private-brand identity does not unify across
// reka's pre-built declarations under vue-tsc, so the two direct
// bindings below carry an `as any` at the boundary.
const viewMonth = ref<DateValue>(
  new CalendarDate(props.initialYear, props.initialMonth, 1) as DateValue,
)

const selectedValue = computed<DateValue | undefined>(() =>
  props.selected ? (parseDate(props.selected) as DateValue) : undefined,
)

const headerText = computed(
  () =>
    `${String(viewMonth.value.year).padStart(4, '0')}-${String(viewMonth.value.month).padStart(2, '0')}`,
)

/** Out-of-view padding days are not real picks. */
function disableOutsideView(date: DateValue): boolean {
  return date.month !== viewMonth.value.month || date.year !== viewMonth.value.year
}

function onPick(date: DateValue | undefined): void {
  if (date) emit('pick', date.toString())
}

// The calendar presses never steal focus; the time row's press must
// go through, or its input could never be reached.
function guardMousedown(event: MouseEvent): void {
  if ((event.target as HTMLElement).closest('[data-time-row]')) return
  event.preventDefault()
}

const rowText = ref(props.initialTime)
// The same parser the host merges with — one truth for the red ring
// and the merge, and rejecting never depends on the clock.
const rowInvalid = computed(
  () => rowText.value.trim() !== '' && parseDateInput(rowText.value, 'time', new Date()) === null,
)

/** Escape reverts the row to the opened time and re-merges it, so a
 *  newly picked date survives while the clock text resets. */
function revertRow(): void {
  rowText.value = props.initialTime
  emit('timeInput', props.initialTime)
}
</script>

<template>
  <div
    class="absolute z-40 w-max rounded-md border border-border bg-popover/90 p-1 shadow-2 backdrop-blur-md"
    @mousedown="guardMousedown"
  >
    <!-- The wrapper guard keeps input focus on every calendar press,
         so the primitive's day buttons never take focus or the
         keyboard; selection still runs on the click. -->
    <CalendarRoot
      v-slot="{ weekDays, grid }"
      :model-value="selectedValue"
      prevent-deselect
      :week-starts-on="1"
      fixed-weeks
      :weekday-format="locale === 'zh' ? 'narrow' : 'short'"
      :locale="locale"
      :placeholder="viewMonth as any"
      :is-date-disabled="disableOutsideView"
      @update:placeholder="viewMonth = $event"
      @update:model-value="onPick"
    >
      <CalendarHeader class="flex items-center p-1">
        <CalendarPrev
          class="flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
          :aria-label="t('datePanel.prevMonth')"
          :title="t('datePanel.prevMonth')"
        >
          <ChevronLeft class="size-2.5" />
        </CalendarPrev>
        <!-- The numeric heading keeps the panel's old face; the
             primitive's own full label stays the screen-reader text -->
        <CalendarHeading class="min-w-16 text-center font-mono text-3xs text-foreground">
          {{ headerText }}
        </CalendarHeading>
        <CalendarNext
          class="flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
          :aria-label="t('datePanel.nextMonth')"
          :title="t('datePanel.nextMonth')"
        >
          <ChevronRight class="size-2.5" />
        </CalendarNext>
      </CalendarHeader>
      <!-- The wrapper layers render display:contents so the head and
           day cells flow as the 7-column grid's direct children -->
      <CalendarGrid class="grid grid-cols-7 gap-0.5">
        <CalendarGridHead class="contents">
          <CalendarGridRow class="contents">
            <CalendarHeadCell
              v-for="wd in weekDays"
              :key="wd"
              class="flex h-6 w-6 items-center justify-center text-3xs text-muted-foreground"
            >
              {{ wd }}
            </CalendarHeadCell>
          </CalendarGridRow>
        </CalendarGridHead>
        <CalendarGridBody class="contents">
          <CalendarGridRow v-for="(week, wi) in grid[0].rows" :key="wi" class="contents">
            <CalendarCell
              v-for="date in week"
              :key="date.toString()"
              :date="date"
              class="flex h-6 w-6 items-center justify-center"
            >
              <CalendarCellTrigger
                :day="date"
                :month="viewMonth as any"
                class="flex h-6 w-6 cursor-pointer items-center justify-center rounded font-mono text-3xs text-foreground outline-none hover:bg-foreground/5 data-[selected]:bg-accent data-[today]:font-semibold data-[disabled]:cursor-default data-[disabled]:invisible data-[disabled]:pointer-events-none"
                :data-today="date.toString() === today ? '' : undefined"
              >
                {{ date.day }}
              </CalendarCellTrigger>
            </CalendarCell>
          </CalendarGridRow>
        </CalendarGridBody>
      </CalendarGrid>
    </CalendarRoot>
    <div class="mt-1 border-t border-border pt-1">
      <button
        type="button"
        class="flex w-full cursor-pointer items-center justify-center rounded px-1.5 py-1 text-3xs text-foreground hover:bg-foreground/5"
        @click="emit('pick', today)"
      >
        {{ t('datePanel.today') }}
      </button>
    </div>
    <!-- The time row: an eager alternate surface for the draft's time
         part — every keystroke emits, the host merges while it parses.
         Not in the tab chain (tabindex -1): Tab from the cell input
         must step the grid, not enter the panel; the row is reached by
         click and leaves by Enter/Tab (back to the cell input). -->
    <div v-if="withTime" data-time-row class="mt-1 border-t border-border pt-1">
      <input
        v-model="rowText"
        type="text"
        tabindex="-1"
        placeholder="HH:MM:SS"
        class="w-28 rounded border bg-transparent px-1.5 py-1 text-center font-mono text-3xs text-foreground outline-none"
        :class="rowInvalid ? 'border-error' : 'border-border'"
        @input="emit('timeInput', rowText)"
        @keydown.enter.prevent="emit('timeDone')"
        @keydown.tab.prevent="emit('timeDone')"
        @keydown.escape.prevent="revertRow"
        @focusout="emit('timeFocusout', $event)"
      />
    </div>
  </div>
</template>
