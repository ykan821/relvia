<script setup lang="ts">
/**
 * One overlay cell above the canvas bitmap: the checkbox control or
 * the icon glyph — the parts the bitmap cannot draw. The pinned and
 * scrolled layers render this per cell; the layers differ only in
 * positioning (the pinned one counter-translates), never in content.
 * The cell's geometry and its resolved icon travel in the cell prop
 * (the icon resolution ran once at the list build); the host's state
 * tests and the focus tint come in as props — the machine state stays
 * the host's.
 */
import UiCheckbox from '@/components/ui/UiCheckbox.vue'
import { ROW_HEIGHT } from './columnSizing'
import type { OverlayCell } from './contract'

const props = withDefaults(
  defineProps<{
    cell: OverlayCell
    /** The cell's value — the checkbox state and the title read it. */
    value: unknown
    /** The host's own state tests (the checkbox disable, the focus). */
    disabled: (row: number, viewIndex: number) => boolean
    focused: (row: number, viewIndex: number) => boolean
    /** The title text (the binary/NULL-aware display). */
    display: (value: unknown) => string
    /** The focused cell's tint — the host's one literal site. */
    focusTint: string
    /** Active row height in px (follows the host grid's density). */
    rowHeight?: number
  }>(),
  { rowHeight: ROW_HEIGHT },
)
</script>

<template>
  <div
    v-if="props.cell.kind === 'checkbox'"
    class="pointer-events-auto absolute flex items-center justify-center"
    :class="[
      props.disabled(props.cell.row, props.cell.view.index) ? 'cursor-not-allowed' : 'cursor-pointer',
      props.focused(props.cell.row, props.cell.view.index) ? props.focusTint : '',
    ]"
    :style="{
      left: props.cell.left + 'px',
      top: props.cell.top + 'px',
      width: props.cell.view.width + 'px',
      height: props.rowHeight + 'px',
    }"
  >
    <UiCheckbox
      class="pointer-events-none"
      :model-value="props.value === true"
      :disabled="props.disabled(props.cell.row, props.cell.view.index)"
    />
  </div>
  <div
    v-else
    class="pointer-events-auto absolute flex items-center px-2"
    :class="props.focused(props.cell.row, props.cell.view.index) ? props.focusTint : ''"
    :style="{
      left: props.cell.left + 'px',
      top: props.cell.top + 'px',
      width: props.cell.view.width + 'px',
      height: props.rowHeight + 'px',
    }"
    :title="props.display(props.value)"
  >
    <component
      :is="props.cell.entry?.icon"
      class="size-2.5"
      :class="props.cell.entry?.class ?? ''"
    />
  </div>
</template>
