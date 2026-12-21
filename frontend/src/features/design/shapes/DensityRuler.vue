<script setup lang="ts">
/**
 * Density scale: the type and height steps side by side, so any new
 * surface can be placed on the scale instead of inventing a step.
 */
const typeSteps = [
  { class: 'text-4xs', px: '9px', use: 'badges, PK chip' },
  { class: 'text-3xs', px: '10px', use: 'status bar, panel tabs' },
  { class: 'text-2xs', px: '11px', use: 'data cells, tree, menus' },
  { class: 'text-xs', px: '12px', use: 'forms, dialogs' },
  { class: 'text-sm', px: '14px', use: 'dialog titles body' },
]

const heightSteps = [
  { class: 'h-6', px: '24px', use: 'status footer, micro surfaces (overlay inputs)' },
  { class: 'h-(--chrome-control)', px: '26px', use: 'controls inside a chrome row (buttons, inputs, sub-tabs)' },
  { class: 'h-7', px: '28px', use: 'data rows at standard density (24/28/32 by setting), panel heads' },
  { class: 'h-(--chrome-menu)', px: '30px', use: 'menu bar' },
  { class: 'h-(--chrome-row)', px: '34px', use: 'middle chrome rows: tab strip, query strip, find strip, verb bar, panel title/search' },
  { class: 'h-9', px: '36px', use: 'dialog and window headers' },
]

const rows = [
  { sql: 'select id, email from users where', note: 'editor line' },
  { cell: '18446744073709551615', note: 'grid cell' },
  { cell: '2026-11-05 12:00:00', note: 'grid cell, datetime' },
]
</script>

<template>
  <section class="p-6">
    <h1 class="mb-1 text-lg font-semibold">Density scale</h1>
    <p class="mb-6 max-w-2xl text-xs text-muted-foreground">
      The whole app draws from these steps — a surface picks a step, it never
      invents one. Density moves both bands together: data rows are
      px-locked at 24/28/32px while the rem chrome retunes --chrome-height
      (1.5/1.75/2rem, middle rows 30/34/38px); the menu bar and status
      footer stay fixed.
    </p>

    <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
      Type steps
    </h2>
    <div class="mb-6 max-w-2xl space-y-1">
      <div
        v-for="step in typeSteps"
        :key="step.class"
        class="flex items-baseline gap-3 border-b border-border/40 pb-1"
      >
        <span :class="step.class" class="w-64 font-mono">The quick brown fox 0123</span>
        <span class="w-16 font-mono text-3xs text-muted-foreground">{{ step.class }}</span>
        <span class="w-10 font-mono text-3xs text-muted-foreground">{{ step.px }}</span>
        <span class="text-3xs text-muted-foreground/70">{{ step.use }}</span>
      </div>
    </div>

    <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
      Height steps
    </h2>
    <div class="mb-6 max-w-2xl space-y-1">
      <div v-for="step in heightSteps" :key="step.class" class="flex items-center gap-3">
        <div class="flex h-9 w-64 items-center">
          <div :class="step.class" class="flex w-full items-center rounded border border-border bg-card px-2 font-mono text-3xs text-muted-foreground">
            row content
          </div>
        </div>
        <span class="w-16 font-mono text-3xs text-muted-foreground">{{ step.class }}</span>
        <span class="w-10 font-mono text-3xs text-muted-foreground">{{ step.px }}</span>
        <span class="text-3xs text-muted-foreground/70">{{ step.use }}</span>
      </div>
    </div>

    <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
      Working surfaces at real size
    </h2>
    <div class="max-w-2xl overflow-hidden rounded border border-border">
      <div class="flex h-(--chrome-row) items-center border-b border-border bg-(--head) px-2 font-mono text-2xs font-semibold">
        chrome row · text-2xs · --chrome-row
      </div>
      <div v-for="(row, index) in rows" :key="index" class="flex h-7 items-center border-b border-border/25 px-2 font-mono text-2xs last:border-0">
        <span class="w-64">{{ row.sql || row.cell }}</span>
        <span class="text-3xs text-muted-foreground/60">{{ row.note }}</span>
      </div>
    </div>
  </section>
</template>
