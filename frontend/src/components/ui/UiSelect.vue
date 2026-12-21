<script setup lang="ts">
/**
 * Select: the form dropdown. Behavior — the floating panel with
 * collision flip, arrows, typeahead, enter/escape, ARIA listbox
 * semantics — comes from Reka UI's Select primitive; the shell keeps
 * the trigger chrome (two variants, three sizes), the fitContent
 * measurement (widest label, measured in a hidden off-flow layer —
 * canvas text metrics would not account for the applied font stack)
 * and the popover surface treatment. Still not a native <select>:
 * OS-drawn popups render unreliably in webview shells (Wails).
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { ChevronDown } from 'lucide-vue-next'
import {
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectPortal,
  SelectRoot,
  SelectTrigger,
  SelectValue,
} from 'reka-ui'
import { useFormFieldLabel } from './formField'

// Inside a labeled UiFormField row the trigger carries the row's
// control id — the label's `for` names it (the trigger is the
// labelable button; the outer div keeps the caller's width attrs).
const field = useFormFieldLabel()

export interface SelectOption {
  value: string
  label: string
}

const props = withDefaults(
  defineProps<{
    modelValue: string
    options: SelectOption[]
    placeholder?: string
    compact?: boolean
    /** field: the boxed form control; ghost: the borderless toolbar
     *  form that only surfaces on hover. */
    variant?: 'field' | 'ghost'
    /** Fix the button width to the widest option: switching options
     *  never resizes the control. */
    fitContent?: boolean
    /** md: modal forms (text-sm); sm: toolbars and dense panels
     *  (text-xs); 2xs: embedded micro surfaces — the popover's own
     *  tier, mono type at the content size with an h-6 trigger and a
     *  text-3xs list (the auxiliary tier). */
    size?: '2xs' | 'sm' | 'md'
    /** A disabled select never opens: the trigger dims, the pointer
     *  and the keyboard both refuse it. */
    disabled?: boolean
  }>(),
  { placeholder: '', compact: false, variant: 'field', fitContent: false, size: 'sm', disabled: false },
)
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const measureHost = ref<HTMLElement | null>(null)
const contentWidth = ref(0)

// Width of the widest label, measured in a hidden off-flow layer —
// canvas text metrics would not account for the applied font stack.
async function measure(): Promise<void> {
  await nextTick()
  let widest = 0
  for (const child of measureHost.value?.children ?? []) {
    widest = Math.max(widest, (child as HTMLElement).offsetWidth)
  }
  contentWidth.value = widest
}

watch(() => props.options, () => void measure(), { immediate: true })
onMounted(() => void measure())

/** Padding + gap + chevron around the label, per variant. */
const chromeWidth = computed(() => (props.variant === 'ghost' ? 28 : 34))

const buttonStyle = computed(() =>
  props.fitContent && contentWidth.value > 0
    ? { width: contentWidth.value + chromeWidth.value + 'px' }
    : undefined,
)

const selected = computed(() => props.options.find((option) => option.value === props.modelValue))

// Reka refuses empty-string item values; '' is a legal option value
// here (the "no override" entries ride on it), so the empty value
// crosses the primitive boundary under a sentinel the shell maps in
// and out. An unknown value (no matching option) still shows the
// placeholder, as before.
const EMPTY = '\u0000empty'
const innerValue = computed(() => (props.modelValue === '' ? EMPTY : props.modelValue))
function onInnerUpdate(value: string): void {
  emit('update:modelValue', value === EMPTY ? '' : value)
}
</script>

<template>
  <!-- attrs (width classes) land here, as they did on the old root -->
  <div>
    <!-- hidden label-measuring layer, off the layout -->
    <span
      ref="measureHost"
      class="pointer-events-none invisible absolute top-0 left-0 whitespace-nowrap text-xs"
      aria-hidden="true"
    >
      <span v-for="option in options" :key="option.value">{{ option.label }}</span>
    </span>
    <SelectRoot
      :model-value="innerValue"
      :disabled="disabled"
      @update:model-value="onInnerUpdate"
    >
      <SelectTrigger
        :id="field?.controlId"
        class="group flex w-full cursor-pointer items-center gap-1 rounded outline-none disabled:cursor-not-allowed disabled:opacity-60"
        :style="buttonStyle"
        :class="[
          variant === 'ghost'
            ? size === '2xs'
              ? 'h-6 justify-start px-1.5 font-mono text-2xs hover:bg-foreground/5'
              : 'h-(--chrome-control) justify-start px-1.5 text-xs hover:bg-foreground/5'
            : 'justify-between border border-input bg-card focus:border-ring' +
                (compact
                  ? ' py-0.5 px-2 text-xs'
                  : size === 'md'
                    ? ' px-3 py-1.5 text-sm'
                    : size === '2xs'
                      ? ' h-6 px-2 font-mono text-2xs'
                      : ' px-2 py-1 text-xs'),
        ]"
      >
        <SelectValue
          :placeholder="placeholder"
          class="truncate"
          :class="[
            variant === 'ghost' && selected && size !== '2xs' ? 'font-medium' : '',
            selected ? '' : 'text-muted-foreground',
          ]"
        />
        <!-- ghost follows breadcrumb grammar: the chevron surfaces with
             the hover background — chrome hides until the control is
             addressed -->
        <ChevronDown
          class="size-3 shrink-0 text-muted-foreground transition group-data-[state=open]:rotate-180"
          :class="
            variant === 'ghost'
              ? 'opacity-0 group-hover:opacity-100 group-data-[state=open]:opacity-100'
              : ''
          "
        />
      </SelectTrigger>
      <SelectPortal>
        <!-- z-50: the float tier shared with the modal card — the
             portal node sits body-last, so an open dropdown inside a
             dialog or a z-50 shell paints on top; the toast tier
             (z-60) stays above it -->
        <SelectContent
          position="popper"
          align="start"
          :side-offset="4"
          class="z-50 max-h-60 w-[var(--reka-select-trigger-width)] overflow-auto rounded-md border border-border bg-popover/90 p-1 shadow-2 backdrop-blur-md"
          :class="size === '2xs' ? 'font-mono text-3xs' : 'text-2xs'"
        >
          <SelectItem
            v-for="option in options"
            :key="option.value"
            :value="option.value === '' ? EMPTY : option.value"
            class="flex w-full cursor-pointer items-center rounded px-1.5 py-1 text-left outline-none data-[highlighted]:bg-accent data-[state=checked]:font-medium data-[state=checked]:text-primary"
          >
            <SelectItemText>{{ option.label }}</SelectItemText>
          </SelectItem>
        </SelectContent>
      </SelectPortal>
    </SelectRoot>
  </div>
</template>
