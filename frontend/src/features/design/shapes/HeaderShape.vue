<script setup lang="ts">
/**
 * Top-bar form: one --chrome-menu (30px) strip of data-driven menus —
 * trailing chrome holds only the object-details toggle, settings lives
 * in the Tools menu, no duplicate entries across menus, theme
 * quick-switch in View. The strip is the Menubar primitive (the real
 * top bar's own grammar).
 */
import { computed } from 'vue'
import {
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarPortal,
  MenubarRoot,
  MenubarTrigger,
} from 'reka-ui'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import { MENU_CARD_CLASS } from '@/components/ui/menuSurface'

interface Entry {
  key: string
  shortcut?: string
  separatorAfter?: boolean
}

const menus = computed<Entry[][]>(() => [
  [
    { key: 'New Query', shortcut: 'Ctrl+T' },
    { key: 'Close Tab', shortcut: 'Ctrl+W' },
    { key: 'Export…', separatorAfter: true },
  ],
  [
    { key: 'Relations' },
    { key: 'Theme: Light' },
    { key: 'Theme: Dark' },
    { key: 'Theme: System', separatorAfter: true },
  ],
  [
    { key: 'Connections…' },
    { key: 'Settings…', shortcut: 'Ctrl+,', separatorAfter: true },
    { key: 'Global Search…', shortcut: 'Shift Shift' },
  ],
  [{ key: 'Keyboard Shortcuts' }, { key: 'About Relvia' }],
])
const titles = ['File', 'View', 'Tools', 'Help']

const notes = [
  'One strip, --chrome-menu (30px), menus only — the lone trailing icon is the object-details toggle; global actions live inside menus',
  'Settings entry: Tools menu with Ctrl+, (Windows desktop convention); no gear button',
  'Theme quick-switch stays in View (high-frequency); the settings page holds the full set',
  'Every entry appears in exactly one menu; Export is a File concern, not a Tools one',
]
</script>

<template>
  <section class="p-6">
    <h1 class="mb-1 text-lg font-semibold">Top bar</h1>
    <ul class="mb-6 max-w-2xl list-disc space-y-1 pl-4 text-xs text-muted-foreground">
      <li v-for="note in notes" :key="note">{{ note }}</li>
    </ul>

    <!-- proposed strip, rendered at real size on a card -->
    <div class="overflow-hidden rounded border border-border">
      <MenubarRoot
        class="flex h-(--chrome-menu) items-center gap-0.5 border-b border-seam bg-background px-1 text-2xs"
      >
        <MenubarMenu v-for="(title, index) in titles" :key="title">
          <MenubarTrigger
            class="cursor-pointer rounded px-2 py-0.5 outline-none data-[highlighted]:bg-foreground/5 data-[state=open]:bg-accent"
          >
            {{ title }}
          </MenubarTrigger>
          <MenubarPortal>
            <MenubarContent as-child align="start" :side-offset="2">
              <div :class="MENU_CARD_CLASS">
                <template v-for="entry in menus[index]" :key="entry.key">
                  <MenubarItem as-child>
                    <UiPopoverItem>
                      {{ entry.key }}
                      <span
                        v-if="entry.shortcut"
                        class="ml-auto shrink-0 text-3xs text-muted-foreground/60"
                      >
                        {{ entry.shortcut }}
                      </span>
                    </UiPopoverItem>
                  </MenubarItem>
                  <div v-if="entry.separatorAfter" class="mx-1.5 my-0.5 border-t border-border" />
                </template>
              </div>
            </MenubarContent>
          </MenubarPortal>
        </MenubarMenu>
        <span class="flex-1" />
        <!-- the real bar's trailing slot holds the object-details toggle -->
      </MenubarRoot>
      <div class="h-24 bg-card/50" />
    </div>

    <!-- shortcut legends rendered inline as documentation -->
    <p class="mt-6 max-w-2xl text-3xs leading-4 text-muted-foreground/70">
      Shortcuts (Ctrl+T / Ctrl+W / Ctrl+, / Ctrl+K) render right-aligned in the real menu
      rows, as the real top bar already does.
    </p>
  </section>
</template>
