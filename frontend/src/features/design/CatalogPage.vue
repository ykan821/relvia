<script setup lang="ts">
/**
 * The design studio's catalog page (#/dev/design): every primitive and
 * variant on one page, so drift in any of them is visible side by
 * side. The per-component Doc pages carry the usage rules; this is the
 * flat matrix for regression passes.
 */
import { computed, ref } from 'vue'
import UiBadge from '@/components/ui/UiBadge.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiCheckbox from '@/components/ui/UiCheckbox.vue'
import UiFormField from '@/components/ui/UiFormField.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiOverlay from '@/components/ui/UiOverlay.vue'
import UiResizeHandle from '@/components/ui/UiResizeHandle.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import UiFileInput from '@/components/ui/UiFileInput.vue'
import UiSegmented from '@/components/ui/UiSegmented.vue'
import UiSlider from '@/components/ui/UiSlider.vue'
import UiStateBlock from '@/components/ui/UiStateBlock.vue'
import { DropdownMenuItem, DropdownMenuPortal, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from 'reka-ui'
import { MENU_CARD_CLASS } from '@/components/ui/menuSurface'
import UiToast from '@/components/ui/UiToast.vue'
import UiTooltip from '@/components/ui/UiTooltip.vue'
import UiVerbBar from '@/components/ui/UiVerbBar.vue'
import UiReadoutBar from '@/components/ui/UiReadoutBar.vue'
import type { EditSessionContract } from '@/components/ui/verbBar'
import { Copy, GitBranch, KeyRound, SquareCode, Table as TableIcon, TriangleAlert } from 'lucide-vue-next'

const dialogOpen = ref(false)
const overlayOpen = ref(false)
const menuOpen = ref(false)
const sampleText = ref('sample')
const sampleChecked = ref(true)
const sampleScope = ref('all')
const sampleFormat = ref('csv')

const SCOPE_OPTIONS = [
  { value: 'all', label: 'All matching', hint: '12,348' },
  { value: 'page', label: 'Current page', hint: '200' },
]
const FORMAT_OPTIONS = [
  { value: 'csv', label: 'csv' },
  { value: 'json', label: 'json' },
  { value: 'gamma', label: 'gamma', hint: 'unavailable', disabled: true },
]
const pickedName = ref('demo_users_20261209_153000.csv')
const pickedDir = ref('D:\\data')
let picks = 0
function pickFile(): void {
  picks++
  pickedName.value = `picked_${picks}.csv`
  pickedDir.value = picks % 2 === 0 ? 'D:\\data' : 'C:\\Users\\demo\\Documents'
}
const sampleScale = ref(100)
const toastOpen = ref(false)
const successToastOpen = ref(false)

// The verb bar demo's idle session: static gates, no-op verbs.
const verbBarContract: EditSessionContract = {
  pending: computed(() => 3),
  applying: ref(false),
  canApply: computed(() => true),
  canDiscard: computed(() => true),
  apply: () => Promise.resolve(),
  discard: () => {},
  stop: () => {},
}
</script>

<template>
  <div class="p-6 text-sm">
    <h1 class="mb-6 text-lg font-semibold">UI Catalog</h1>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Button
      </h2>
      <div class="flex flex-wrap items-center gap-2">
        <UiButton variant="primary">primary</UiButton>
        <UiButton variant="default">default</UiButton>
        <UiButton variant="ghost">ghost</UiButton>
        <UiButton variant="danger">danger</UiButton>
        <UiButton variant="primary" disabled>disabled</UiButton>
        <UiButton variant="primary" loading>loading</UiButton>
        <UiButton variant="ghost" size="sm">ghost sm</UiButton>
        <UiButton variant="default" size="sm">default sm</UiButton>
      </div>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Checkbox
      </h2>
      <div class="flex flex-wrap items-center gap-4">
        <UiCheckbox v-model="sampleChecked">checked</UiCheckbox>
        <UiCheckbox :model-value="false">unchecked</UiCheckbox>
        <UiCheckbox :model-value="true" disabled>disabled</UiCheckbox>
      </div>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Form field
      </h2>
      <div class="flex max-w-xl flex-col gap-1">
        <UiFormField label="charset">
          <UiSelect
            v-model="sampleText"
            :options="[{ value: 'sample', label: 'sample' }]"
            class="w-36"
          />
        </UiFormField>
        <UiFormField label="staged" staged>
          <UiCheckbox :model-value="true" />
        </UiFormField>
        <UiFormField label="disabled" disabled>
          <UiInput model-value="locked" disabled />
        </UiFormField>
      </div>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Input / Select
      </h2>
      <div class="grid max-w-xl grid-cols-2 gap-3">
        <UiInput v-model="sampleText" placeholder="standard" />
        <UiInput v-model="sampleText" mono placeholder="mono" />
        <UiInput v-model="sampleText" compact placeholder="compact" />
        <UiSelect
          v-model="sampleText"
          :options="[{ value: 'sample', label: 'select (custom dropdown)' }]"
          compact
        />
        <div class="col-span-2 flex items-center gap-2 rounded bg-card px-2 py-1">
          <span class="text-3xs text-muted-foreground">ghost variant →</span>
          <UiSelect
            v-model="sampleText"
            :options="[{ value: 'sample', label: 'toolbar select' }]"
            variant="ghost"
            class="w-32"
          />
        </div>
      </div>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        File input
      </h2>
      <div class="flex max-w-md flex-col gap-2">
        <div class="rounded border border-border px-3 py-2">
          <UiFileInput
            :name="pickedName"
            :dir="pickedDir"
            action-label="Change…"
            @change="pickFile"
          />
        </div>
        <div class="rounded border border-border px-3 py-2">
          <UiFileInput name="" dir="" placeholder="no file chosen" action-label="Choose…" />
        </div>
      </div>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Segmented
      </h2>
      <div class="flex flex-wrap items-center gap-2">
        <UiSegmented v-model="sampleScope" :options="SCOPE_OPTIONS" />
        <UiSegmented v-model="sampleFormat" :options="FORMAT_OPTIONS" />
        <UiSegmented
          model-value="a"
          :options="[
            { value: 'a', label: 'alpha' },
            { value: 'b', label: 'beta' },
          ]"
          disabled
        />
      </div>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Badge
      </h2>
      <div class="flex flex-wrap items-center gap-2">
        <UiBadge variant="primary"><KeyRound class="size-2.5" /> PK</UiBadge>
        <UiBadge variant="info"><GitBranch class="size-2.5" /> FK</UiBadge>
        <UiBadge variant="muted">muted</UiBadge>
      </div>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Slider
      </h2>
      <div class="flex flex-wrap items-center gap-4">
        <div class="flex items-center gap-3">
          <UiSlider v-model="sampleScale" :min="80" :max="150" :step="5" class="w-40" />
          <span class="font-mono text-2xs text-muted-foreground">{{ sampleScale }}%</span>
        </div>
        <UiSlider :model-value="3" :min="0" :max="10" disabled class="w-32" />
      </div>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Icons
      </h2>
      <div class="flex items-center gap-3 text-muted-foreground">
        <TableIcon class="size-3" />
        <span class="text-3xs">size-3 树/行内</span>
      </div>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Overlay
      </h2>
      <div class="relative mb-2 flex h-24 items-center justify-center rounded border border-border text-xs text-muted-foreground">
        content beneath
        <UiOverlay v-if="overlayOpen">
          <span class="text-xs text-muted-foreground">overlay content</span>
        </UiOverlay>
      </div>
      <UiButton variant="default" size="sm" @click="overlayOpen = !overlayOpen">toggle overlay</UiButton>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Pattern · Popover Menu
      </h2>
      <UiButton variant="default" size="sm" @click="menuOpen = !menuOpen">toggle menu</UiButton>
      <UiPopoverMenu :open="menuOpen" :x="320" :y="420" @close="menuOpen = false">
        <DropdownMenuItem as-child>
          <UiPopoverItem>
            <SquareCode class="size-2.5 text-primary" />
            new query
          </UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuItem as-child>
          <UiPopoverItem mono>
            <TableIcon class="size-2.5 text-primary" />
            shop.orders
          </UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger as-child>
            <UiPopoverItem>
              <Copy class="size-2.5 text-muted-foreground" />
              copy
            </UiPopoverItem>
          </DropdownMenuSubTrigger>
          <DropdownMenuPortal>
            <DropdownMenuSubContent as-child :side-offset="2">
              <div :class="MENU_CARD_CLASS">
                <DropdownMenuItem as-child>
                  <UiPopoverItem>value</UiPopoverItem>
                </DropdownMenuItem>
                <DropdownMenuItem as-child>
                  <UiPopoverItem>row as CSV</UiPopoverItem>
                </DropdownMenuItem>
              </div>
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
        <DropdownMenuItem as-child disabled>
          <UiPopoverItem>disabled row</UiPopoverItem>
        </DropdownMenuItem>
      </UiPopoverMenu>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Pattern · State Panel
      </h2>
      <div class="h-40 overflow-hidden rounded border border-border">
        <UiStateBlock
          :icon="TriangleAlert"
          message="Error 1054: Unknown column 'status' in 'where clause'"
          tone="error"
          mono
          action-label="run again"
        />
      </div>
      <div class="mt-2 h-24 overflow-hidden rounded border border-border">
        <UiStateBlock message="no results yet" />
      </div>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Pattern · Verb Bar
      </h2>
      <UiVerbBar :contract="verbBarContract">
        <template #row-verbs>
          <UiButton variant="ghost" size="sm" class="h-(--chrome-control)">
            <TableIcon class="size-3" />
            row verb
          </UiButton>
        </template>
      </UiVerbBar>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Pattern · Readout Bar
      </h2>
      <UiReadoutBar :entries="[{ text: 'Error 1064 (42000): You have an error in your SQL syntax', tone: 'error' }]" />
      <div class="mt-2">
        <UiReadoutBar :entries="[{ text: 'INSERT INTO `users` (`id`, `name`) VALUES (1, \'ada\')' }]" />
      </div>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Resize handle
      </h2>
      <div class="flex h-16 items-stretch gap-0 rounded border border-border">
        <div class="flex w-40 items-center justify-center text-xs text-muted-foreground">panel</div>
        <UiResizeHandle direction="col" />
        <div class="flex w-40 items-center justify-center text-xs text-muted-foreground">panel</div>
      </div>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Toast
      </h2>
      <div class="flex gap-2">
        <UiButton variant="default" size="sm" @click="toastOpen = true">fire toast</UiButton>
        <UiButton variant="default" size="sm" @click="successToastOpen = true">
          fire success toast
        </UiButton>
      </div>
      <UiToast
        v-if="toastOpen"
        message="Apply failed (delete id=5): the row is referenced by another table (foreign key)"
        @close="toastOpen = false"
      />
      <UiToast
        v-if="successToastOpen"
        tone="success"
        message="Exported 2500 rows → C:\\data\\users_20261118_221013.csv"
        @close="successToastOpen = false"
      />
    </section>

    <section>
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Dialog
      </h2>
      <UiButton variant="default" @click="dialogOpen = true">open dialog</UiButton>
      <UiDialog v-if="dialogOpen" title="Dialog" @close="dialogOpen = false">
        <p class="text-sm text-muted-foreground">dialog content</p>
      </UiDialog>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Tooltip
      </h2>
      <div class="flex flex-wrap items-center gap-2">
        <UiTooltip text="opens above the trigger">
          <UiButton variant="default" size="sm">top</UiButton>
        </UiTooltip>
        <UiTooltip text="opens below the trigger" side="bottom">
          <UiButton variant="default" size="sm">bottom</UiButton>
        </UiTooltip>
        <UiTooltip text="hover and keyboard focus both show it">
          <span class="inline-flex cursor-not-allowed">
            <UiButton variant="default" size="sm" disabled>disabled, wrapped</UiButton>
          </span>
        </UiTooltip>
      </div>
    </section>
  </div>
</template>
