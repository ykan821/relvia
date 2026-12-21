<script setup lang="ts">
/**
 * Tab reference: two levels of tab grammar. The primary strip navigates
 * workspace objects — segmented cells on a seamed strip, the active
 * one marked by bg-card, font-medium and a 2px primary underline.
 * Inline selectors switch snapshots inside a panel — flat pills that
 * stay visibly lighter. Sub-grammar shared by both: hover foreground/5,
 * close reveals in place (opacity, never reflow).
 */
import { ref } from 'vue'
import { Network, SquareCode, X } from 'lucide-vue-next'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'

const activePrimary = ref('users')
const primary = [
  { id: 'users', kind: 'table', label: 'shop.users', dirty: false, busy: false },
  { id: 'q1', kind: 'query', label: 'Query 1', dirty: true, busy: false },
  { id: 'er', kind: 'canvas', label: 'Relations', dirty: false, busy: true },
] as const

const activeInline = ref('r2')
const runs = [
  { id: 'r1', sequence: 1, meta: '1240 rows · 82ms' },
  { id: 'r2', sequence: 2, meta: '3 rows · 12ms' },
  { id: 'r3', sequence: 3, meta: 'failed' },
] as const
</script>

<template>
  <DocShell name="Tab" purpose="Two levels of tab grammar: object navigation (segmented strip tabs) vs panel-internal switching (flat pills).">
    <DocSection title="Primary strip (object tabs)">
      <div class="max-w-2xl overflow-hidden rounded border border-border">
        <div class="flex h-(--chrome-row) items-center bg-(--head)">
          <div class="scrollbar-none flex h-full min-w-0 flex-1 items-stretch overflow-x-auto">
            <button
              v-for="tab in primary"
              :key="tab.id"
              class="group relative flex h-full shrink-0 cursor-pointer items-center gap-1.5 border-r border-border pl-3 pr-2 text-tree"
              :class="[
                tab.id === activePrimary
                  ? 'tab-active z-10 bg-card font-medium text-foreground'
                  : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground',
                tab.busy ? 'tab-busy' : '',
              ]"
              @click="activePrimary = tab.id"
            >
              <SquareCode v-if="tab.kind === 'query'" class="size-3 shrink-0 text-muted-foreground" />
              <Network v-else-if="tab.kind === 'canvas'" class="size-3 shrink-0 text-muted-foreground" />
              {{ tab.label }}
              <!-- dirty dot shares the close slot: dot while edits
                   wait, close X on hover -->
              <span class="flex size-4 shrink-0 items-center justify-center rounded hover:bg-foreground/5">
                <span v-if="tab.dirty" class="size-1.5 rounded-full bg-success group-hover:hidden" />
                <X
                  class="size-2.5"
                  :class="
                    tab.dirty
                      ? 'hidden group-hover:block'
                      : tab.id === activePrimary
                        ? 'opacity-60 group-hover:opacity-100'
                        : 'opacity-0 group-hover:opacity-100'
                  "
                />
              </span>
            </button>
          </div>
        </div>
        <div class="h-20 bg-card/50" />
      </div>
      <template #notes>
        The active tab is a segmented cell: bg-card, font-medium, and a
        2px primary line along the strip's bottom edge (tab-active);
        cells divide by border-r. Inactive tabs are muted text. Strip:
        --chrome-row on --head with a bottom seam, wheel scrolls, drag
        reorders (the workspace wires those). The dirty dot shares the
        close slot — dot while edits wait, close X on hover; a running
        tab takes tab-busy. The All-Tabs dropdown lists every tab.
        Mirrors WorkspaceMain's strip — keep the two in step.
      </template>
    </DocSection>

    <DocSection title="Inline selector (panel tabs)">
      <div class="max-w-2xl rounded border border-border bg-card p-2">
        <div class="flex items-center gap-1">
          <button
            v-for="run in runs"
            :key="run.id"
            class="group flex max-w-64 shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-mono text-2xs"
            :class="
              run.id === activeInline
                ? 'bg-accent text-foreground'
                : 'text-muted-foreground hover:bg-foreground/5'
            "
            @click="activeInline = run.id"
          >
            <span class="shrink-0 font-medium">#{{ run.sequence }}</span>
            <span class="shrink-0" :class="run.meta === 'failed' ? 'text-error-text' : 'text-muted-foreground'">
              {{ run.meta }}
            </span>
            <span class="shrink-0 rounded p-0.5 opacity-0 hover:bg-foreground/5 group-hover:opacity-100">
              <X class="size-2.5" />
            </span>
          </button>
        </div>
      </div>
      <template #notes>
        Panel-level switching stays visibly lighter than object
        navigation: flat pills, bg-accent when active, no border, no
        indicator. Rows may carry run state (error tone, counts). Used by
        the query result history.
      </template>
    </DocSection>
  </DocShell>
</template>
