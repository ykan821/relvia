<script setup lang="ts">
/**
 * Slider: the scale control. Behavior — ARIA slider semantics,
 * keyboard steps (arrows, Home/End, page), pointer drag — comes from
 * Reka UI's Slider primitive; the painted track, fill and thumb keep
 * the token system. Single-thumb by contract.
 */
import { SliderRange, SliderRoot, SliderThumb, SliderTrack } from 'reka-ui'

withDefaults(
  defineProps<{
    modelValue: number
    min: number
    max: number
    step?: number
    disabled?: boolean
  }>(),
  { step: 1, disabled: false },
)
const emit = defineEmits<{ 'update:modelValue': [value: number] }>()

// The primitive is array-shaped even for one thumb: the shell binds
// the single value as a one-element array and unwraps on the way out;
// an undefined payload (the primitive's empty-group edge) is a no-op.
function onUpdate(value: number | number[] | undefined): void {
  if (value === undefined) return
  emit('update:modelValue', Array.isArray(value) ? value[0] : value)
}
</script>

<template>
  <!-- The root fills the row (flex-1) — the primitive renders a span
       with no intrinsic width, so a fixed width class here collides
       with the consumer's own and can cascade to a zero-width
       collapse; the fill makes that impossible. -->
  <SliderRoot
    :model-value="[modelValue]"
    :min="min"
    :max="max"
    :step="step"
    :disabled="disabled"
    class="relative flex h-4 flex-1 cursor-pointer touch-none select-none items-center disabled:cursor-not-allowed disabled:opacity-50"
    @update:model-value="onUpdate"
  >
    <SliderTrack class="relative h-1 w-full grow overflow-hidden rounded-full bg-muted">
      <SliderRange class="absolute h-full bg-(--primary-fill)" />
    </SliderTrack>
    <SliderThumb
      class="block size-3 rounded-full bg-(--primary-fill) shadow-1 outline-none transition-transform duration-100 ease-back-out active:scale-125 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
    />
  </SliderRoot>
</template>
