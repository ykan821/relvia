<script setup lang="ts">
/**
 * Top menu bar (shell chrome): data-driven menus on one strip — the
 * entries table doubles as the seed of a future command registry.
 * Opening, sweep-switching, keyboard walk and dismissal come from the
 * Reka Menubar primitive (the native menubar grammar); what an entry
 * does stays with the host (emit), so the bar never learns about
 * stores or dialogs.
 */
import { useI18n } from 'vue-i18n'
import { Check, ChevronRight } from 'lucide-vue-next'
import {
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarPortal,
  MenubarRoot,
  MenubarSub,
  MenubarSubContent,
  MenubarSubTrigger,
  MenubarTrigger,
} from 'reka-ui'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import { MENU_CARD_CLASS } from '@/components/ui/menuSurface'
import { menus, type MenuAction } from '@/lib/commands'

const emit = defineEmits<{
  action: [action: MenuAction]
}>()

const { t } = useI18n()

function run(action: MenuAction): void {
  emit('action', action)
}
</script>

<template>
  <MenubarRoot class="flex h-(--chrome-menu) shrink-0 items-center gap-0.5 border-b border-seam bg-background px-1 text-2xs">
    <MenubarMenu v-for="menu in menus" :key="menu.key">
      <MenubarTrigger
        class="cursor-pointer rounded px-2 py-0.5 outline-none data-[highlighted]:bg-foreground/5 data-[state=open]:bg-accent"
      >
        {{ t(`menu.${menu.key}`) }}
      </MenubarTrigger>
      <MenubarPortal>
        <MenubarContent as-child align="start" :side-offset="2">
          <div :class="MENU_CARD_CLASS">
            <template v-for="action in menu.items" :key="action.key">
              <MenubarSub v-if="action.children">
                <MenubarSubTrigger as-child>
                  <UiPopoverItem>
                    {{ t(`menuItems.${menu.key}.${action.key}.label`) }}
                    <ChevronRight class="ml-auto size-2.5 shrink-0 text-muted-foreground/60" />
                  </UiPopoverItem>
                </MenubarSubTrigger>
                <MenubarPortal>
                  <MenubarSubContent as-child :side-offset="2">
                    <div :class="MENU_CARD_CLASS">
                      <MenubarItem
                        v-for="child in action.children"
                        :key="child.key"
                        as-child
                        @select="run(child)"
                      >
                        <UiPopoverItem>
                          <!-- the check column keeps every row's label aligned -->
                          <span class="w-3 shrink-0 text-foreground">
                            <Check v-if="child.checked?.()" class="size-2.5" />
                          </span>
                          {{ t(`menuItems.${menu.key}.${action.key}.${child.key}`) }}
                        </UiPopoverItem>
                      </MenubarItem>
                    </div>
                  </MenubarSubContent>
                </MenubarPortal>
              </MenubarSub>
              <MenubarItem v-else as-child @select="run(action)">
                <UiPopoverItem :muted="action.planned === true">
                  {{ t(`menuItems.${menu.key}.${action.key}`) }}
                  <span
                    v-if="action.shortcut"
                    class="ml-auto shrink-0 text-3xs text-muted-foreground/60"
                  >
                    {{ action.shortcut }}
                  </span>
                  <span
                    v-else-if="action.planned"
                    class="ml-auto shrink-0 text-3xs text-muted-foreground/60"
                  >
                    {{ t('editorMenu.planned') }}
                  </span>
                </UiPopoverItem>
              </MenubarItem>
            </template>
          </div>
        </MenubarContent>
      </MenubarPortal>
    </MenubarMenu>
    <div v-if="$slots.trailing" class="ml-auto flex items-center gap-1 pr-1">
      <slot name="trailing" />
    </div>
  </MenubarRoot>
</template>
