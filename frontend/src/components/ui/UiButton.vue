<script setup lang="ts">
/**
 * The action control, desktop convention: every variant is a compact
 * filled block (12px text, 4px radius, 26px tall). The border stays on
 * all variants — transparent on primary/danger — so mixed rows share
 * one box height and text baselines line up. primary and danger use an
 * 85% fill (full saturation reads heavy at this size); hover restores
 * it. loading blocks the click and spins before the slot.
 */
import { Loader2 } from 'lucide-vue-next'

withDefaults(
  defineProps<{
    variant?: 'primary' | 'default' | 'ghost' | 'danger'
    size?: 'sm' | 'md'
    disabled?: boolean
    loading?: boolean
    /** The latched state of a ghost toggle; other variants ignore it. */
    pressed?: boolean
    type?: 'button' | 'submit'
  }>(),
  { variant: 'default', size: 'md', type: 'button' },
)
</script>

<template>
  <button
    :type="type"
    :disabled="disabled || loading"
    class="inline-flex shrink-0 cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded border py-1 text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 disabled:transition-none"
    :class="{
      'px-3': size === 'md',
      'px-2': size === 'sm',
      'border-transparent bg-(--primary-fill)/85 text-primary-foreground hover:bg-(--primary-fill) active:brightness-90':
        variant === 'primary',
      'border-border bg-card text-foreground hover:bg-foreground/5 active:bg-foreground/10':
        variant === 'default',
      'border-transparent text-muted-foreground hover:bg-foreground/5 hover:text-foreground active:bg-foreground/10':
        variant === 'ghost' && !pressed,
      // The pressed tint is the same color the ghost hover paints, so
      // a latched toggle reads steady through hover and the press
      // (active keeps its darker step as the click feedback).
      'border-transparent bg-foreground/5 text-foreground active:bg-foreground/10':
        variant === 'ghost' && pressed,
      'border-transparent bg-error/85 text-error-foreground hover:bg-error active:brightness-90':
        variant === 'danger',
    }"
  >
    <Loader2 v-if="loading" class="size-3 shrink-0 animate-spin" />
    <slot />
  </button>
</template>
