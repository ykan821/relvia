<script setup lang="ts">
/**
 * The main workspace: tab strip over pane content. v1 renders one pane;
 * the pane-tree layout (D14) grows from here.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  Check,
  List,
  LocateFixed,
  Network,
  PencilRuler,
  SquareCode,
  Table as TableIcon,
  X,
} from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from 'reka-ui'
import { MENU_CARD_CLASS } from '@/components/ui/menuSurface'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import { copyText } from '@/lib/clipboard'
import { desktopAllowClose } from '@/api/rpc'
import TablePage from './TablePage.vue'
import QueryPage from './QueryPage.vue'
import StructurePage from './StructurePage.vue'
import RelationsPage from '@/features/relations/RelationsPage.vue'
import WorkspaceEmptyPage from './WorkspaceEmptyPage.vue'
import { useTabDrag } from './useTabDrag'
import { useWorkspaceStore, type WorkspaceTab } from '@/stores/workspace'

const { t } = useI18n()
const workspace = useWorkspaceStore()

const emit = defineEmits<{
  /** Reveal a table in the navigation tree — the tab menu's entry,
   *  host-wired to the tree component (per-tab, not active-only). */
  'reveal-table': [payload: { connectionId: string; schema: string; table: string }]
  /** Shell-owned dialogs the empty panel reaches for. */
  'create-connection': []
  'open-search': []
}>()

function tabTitle(tab: WorkspaceTab): string {
  if (tab.kind === 'table' || tab.kind === 'structure') return `${tab.schema}.${tab.table}`
  if (tab.kind === 'canvas') return t('relations.title')
  return `${t('workspace.queryTab')} ${tab.sequence}`
}

/** Ctrl+T opens a query tab on the best context available (see the
 *  store's newQuery — with zero tabs it falls back to the first
 *  connection). Ctrl+Tab cycles tabs, Shift reverses. */
function onKeydown(event: KeyboardEvent): void {
  if (!(event.ctrlKey || event.metaKey)) return
  if (event.key === 'Tab') {
    const ids = workspace.tabs.map((tab) => tab.id)
    if (ids.length < 2) return
    event.preventDefault()
    const current = ids.indexOf(workspace.activeTabId)
    const step = event.shiftKey ? -1 : 1
    workspace.activateTab(ids[(current + step + ids.length) % ids.length])
    return
  }
  if (event.key.toLowerCase() !== 't') return
  event.preventDefault()
  void workspace.newQuery()
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

const tabStrip = ref<HTMLElement | null>(null)
const { draggingTabId, insertBefore, placeholderWidth, onTabPointerDown } = useTabDrag(tabStrip)

/** Press activates, release does not get a say (browser behavior): the
 *  click path stays bound but is idempotent (same-tab activate is a
 *  no-op), while the close button, middle and right buttons keep their
 *  own meanings. */
function onTabPress(event: PointerEvent, tab: WorkspaceTab): void {
  if (event.button !== 0) return
  if ((event.target as HTMLElement).closest('[data-tab-close]')) return
  if (workspace.activeTabId !== tab.id) workspace.activateTab(tab.id)
  onTabPointerDown(event, tab.id)
}

/** Keep the active tab visible in the strip (reload resets scrollLeft,
 *  a newly opened tab may end up beyond the right edge). */
watch(
  () => workspace.activeTabId,
  (id) => {
    if (!id) return
    void nextTick(() => {
      tabStrip.value
        ?.querySelector(`[data-tab-id="${id}"]`)
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
  },
  { immediate: true },
)

/** Vertical wheel scrolls the overflowing strip horizontally; trackpad
 *  deltaX keeps its native horizontal scroll. */
function onTabStripWheel(event: WheelEvent): void {
  const strip = tabStrip.value
  if (!strip || strip.scrollWidth <= strip.clientWidth) return
  if (event.deltaX !== 0) return
  event.preventDefault()
  const delta =
    event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaY
  strip.scrollLeft += delta
}

/** Double-click on the strip's empty area opens a query tab — the
 *  strip itself becomes a way back in, browser-convention style. */
function onTabStripDblclick(event: MouseEvent): void {
  if ((event.target as HTMLElement).closest('[data-tab-id]')) return
  void workspace.newQuery()
}


// --- tab context menu: desktop conventions (close variants + copy
// name); middle-click closes directly, no menu. ---
const tabMenu = ref<{ x: number; y: number; tabId: string } | null>(null)

const menuTab = computed(() =>
  tabMenu.value === null
    ? undefined
    : workspace.tabs.find((tab) => tab.id === tabMenu.value?.tabId),
)

function onTabContext(tabId: string, event: MouseEvent): void {
  tabMenu.value = { x: event.clientX, y: event.clientY, tabId }
}

function onTabAuxClick(event: MouseEvent, tabId: string): void {
  if (event.button === 1) requestCloseTab(tabId)
}

// single preserves closeTab's neighbor fallback vs closeTabs' first tab.
const confirmClose = ref<{ ids: string[]; single: boolean } | null>(null)

function requestCloseTab(id: string): void {
  if (workspace.tabAtRisk(id)) confirmClose.value = { ids: [id], single: true }
  else workspace.closeTab(id)
}

function requestCloseTabs(ids: string[]): void {
  if (ids.some((id) => workspace.tabAtRisk(id))) confirmClose.value = { ids, single: false }
  else workspace.closeTabs(ids)
}

function proceedClose(): void {
  const request = confirmClose.value
  confirmClose.value = null
  if (!request) return
  if (request.single) workspace.closeTab(request.ids[0])
  else workspace.closeTabs(request.ids)
}

/** What the dialog is about to discard, for its body copy. */
function stakesOf(ids: string[]): { tabs: number; dirty: number; rows: number } {
  let dirty = 0
  let rows = 0
  for (const id of ids) {
    const status = workspace.tabStatus[id]
    if (!status) continue
    if (workspace.tabAtRisk(id)) dirty++
    rows += status.pending
  }
  return { tabs: ids.length, dirty, rows }
}

const closeStakes = computed(() => stakesOf(confirmClose.value?.ids ?? []))

// Native close handshake (desktop): the shell asks, the quit dialog
// answers. Confirming closes the window without touching the tabs —
// the process is going away either way.
const quitConfirm = ref(false)
const quitStakes = computed(() =>
  stakesOf(workspace.tabs.filter((tab) => workspace.tabAtRisk(tab.id)).map((tab) => tab.id)),
)

watch(
  () => workspace.closeWindowRequested,
  (requested) => {
    if (requested) quitConfirm.value = true
  },
)

function answerQuit(confirmed: boolean): void {
  quitConfirm.value = false
  workspace.closeWindowRequested = false
  if (confirmed) void desktopAllowClose()
}

function closeOthers(id: string): void {
  requestCloseTabs(workspace.tabs.filter((tab) => tab.id !== id).map((tab) => tab.id))
}

function closeRight(id: string): void {
  const index = workspace.tabs.findIndex((tab) => tab.id === id)
  requestCloseTabs(workspace.tabs.slice(index + 1).map((tab) => tab.id))
}

function copyTabName(): void {
  const tab = menuTab.value
  if (!tab) return
  copyText(tab.kind === 'table' ? `${tab.schema}.${tab.table}` : tabTitle(tab))
}
</script>

<template>
  <div class="flex h-full w-full min-h-0 min-w-0 flex-col">
    <!-- tab strip -->
    <div
      v-if="workspace.tabs.length > 0"
      class="tab-strip relative flex h-(--chrome-row) shrink-0 items-center bg-(--head)"
    >
      <div
        ref="tabStrip"
        class="scrollbar-none flex h-full min-w-0 flex-1 items-stretch overflow-x-auto"
        @wheel="onTabStripWheel"
        @dblclick="onTabStripDblclick"
      >
        <button
          v-for="(tab, index) in workspace.tabs"
          :key="tab.id"
          :data-tab-id="tab.id"
          class="group relative flex h-full shrink-0 cursor-pointer items-center gap-1.5 border-r border-border pl-3 pr-2 text-tree"
          :class="[
            tab.id === workspace.activeTabId
              ? 'tab-active z-10 bg-card font-medium text-foreground'
              : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground',
            tab.id === draggingTabId ? 'bg-card shadow-2' : '',
            workspace.tabStatus[tab.id]?.busy ? 'tab-busy' : '',
          ]"
          :style="
            draggingTabId && tab.id !== draggingTabId
              ? { order: index >= (insertBefore ?? Infinity) ? index + 1 : index }
              : undefined
          "
          @pointerdown="onTabPress($event, tab)"
          @click="workspace.activateTab(tab.id)"
          @contextmenu.prevent="onTabContext(tab.id, $event)"
          @mousedown.middle.prevent
          @auxclick="onTabAuxClick($event, tab.id)"
        >
          <TableIcon
            v-if="tab.kind === 'table'"
            class="size-3 shrink-0 text-(--icon-table)"
          />
          <SquareCode
            v-else-if="tab.kind === 'query'"
            class="size-3 shrink-0 text-muted-foreground"
          />
          <Network
            v-else-if="tab.kind === 'canvas'"
            class="size-3 shrink-0 text-muted-foreground"
          />
          <!-- muted, not primary: the structure tab is a tool view beside
               its data tab — the icon exists to tell the two apart -->
          <PencilRuler
            v-else-if="tab.kind === 'structure'"
            class="size-3 shrink-0 text-muted-foreground"
          />
          {{ tabTitle(tab) }}
          <!-- dirty dot shares the close-button slot: steady dot while
               edits wait, swaps to the close affordance on hover -->
          <span
            data-tab-close
            class="flex size-4 shrink-0 items-center justify-center rounded hover:bg-foreground/5"
            :title="t('workspace.close')"
            @click.stop="requestCloseTab(tab.id)"
          >
            <span
              v-if="workspace.tabStatus[tab.id]?.pending"
              class="size-1.5 rounded-full bg-warning group-hover:hidden"
            />
            <X
              class="size-2.5"
              :class="
                workspace.tabStatus[tab.id]?.pending
                  ? 'hidden group-hover:block'
                  : tab.id === workspace.activeTabId
                    ? 'opacity-60 group-hover:opacity-100'
                    : 'opacity-0 group-hover:opacity-100'
              "
            />
          </span>
        </button>
        <!-- drop-slot placeholder: participates in the flex layout so
             siblings reflow around it and can never overlap — a plain
             gap (Chrome style: the opening, not an outline of it) -->
        <div
          v-if="draggingTabId"
          class="shrink-0"
          :style="{ order: insertBefore ?? workspace.tabs.length, width: placeholderWidth + 'px' }"
        />
      </div>

      <DropdownMenuRoot>
        <DropdownMenuTrigger as-child>
          <button
            type="button"
            class="mx-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50 data-[state=open]:bg-(--active-tint) data-[state=open]:text-(--label-accent)"
            :title="t('workspace.allTabs')"
            :aria-label="t('workspace.allTabs')"
          >
            <List class="size-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuContent as-child align="end" :side-offset="2">
            <div :class="[MENU_CARD_CLASS, 'max-h-80 max-w-64 overflow-y-auto']">
              <DropdownMenuItem
                v-for="tab in workspace.tabs"
                :key="tab.id"
                as-child
                @select="workspace.activateTab(tab.id)"
              >
                <UiPopoverItem>
                  <span class="flex w-3 shrink-0 items-center justify-center text-foreground">
                    <Check v-if="tab.id === workspace.activeTabId" class="size-2.5" />
                  </span>
                  <TableIcon
                    v-if="tab.kind === 'table'"
                    class="size-3 shrink-0 text-(--icon-table)"
                  />
                  <SquareCode
                    v-else-if="tab.kind === 'query'"
                    class="size-3 shrink-0 text-muted-foreground"
                  />
                  <Network
                    v-else-if="tab.kind === 'canvas'"
                    class="size-3 shrink-0 text-muted-foreground"
                  />
                  <PencilRuler
                    v-else-if="tab.kind === 'structure'"
                    class="size-3 shrink-0 text-muted-foreground"
                  />
                  <span
                    class="min-w-0 flex-1 truncate"
                    :class="tab.id === workspace.activeTabId ? 'font-medium text-foreground' : ''"
                  >
                    {{ tabTitle(tab) }}
                  </span>
                  <span
                    v-if="workspace.tabStatus[tab.id]?.pending"
                    class="size-1.5 shrink-0 rounded-full bg-warning"
                  />
                </UiPopoverItem>
              </DropdownMenuItem>
            </div>
          </DropdownMenuContent>
        </DropdownMenuPortal>
      </DropdownMenuRoot>
    </div>

    <!-- tab context menu -->
    <UiPopoverMenu
      :open="!!tabMenu"
      :x="tabMenu?.x ?? 0"
      :y="tabMenu?.y ?? 0"
      @close="tabMenu = null"
    >
      <template v-if="menuTab">
        <DropdownMenuItem as-child @select="requestCloseTab(menuTab.id)">
          <UiPopoverItem>{{ t('workspace.close') }}</UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuItem
          v-if="workspace.tabs.length > 1"
          as-child
          @select="closeOthers(menuTab.id)"
        >
          <UiPopoverItem>{{ t('workspace.tabMenu.closeOthers') }}</UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuItem
          v-if="workspace.tabs.indexOf(menuTab) < workspace.tabs.length - 1"
          as-child
          @select="closeRight(menuTab.id)"
        >
          <UiPopoverItem>{{ t('workspace.tabMenu.closeRight') }}</UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuItem
          v-if="menuTab?.kind === 'table'"
          as-child
          @select="
            emit('reveal-table', {
              connectionId: menuTab.connectionId,
              schema: menuTab.schema,
              table: menuTab.table,
            })
          "
        >
          <UiPopoverItem>
            <LocateFixed class="size-2.5 shrink-0" />
            {{ t('workspace.tabMenu.revealInTree') }}
          </UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuItem as-child @select="copyTabName()">
          <UiPopoverItem>{{ t('workspace.tabMenu.copyName') }}</UiPopoverItem>
        </DropdownMenuItem>
      </template>
    </UiPopoverMenu>

    <!-- close guard: tabs with unapplied edits or running queries
         confirm before their work is lost -->
    <UiDialog
      v-if="confirmClose"
      :title="t('workspace.closeConfirmTitle')"
      :dismissable="false"
      @close="confirmClose = null"
    >
      <div class="space-y-3">
        <p class="text-xs">
          {{
            closeStakes.rows > 0
              ? t('workspace.closeConfirmBodyEdits', closeStakes)
              : t('workspace.closeConfirmBodyBusy', closeStakes)
          }}
        </p>
        <div class="flex justify-end gap-2 pt-1">
          <UiButton variant="default" @click="confirmClose = null">
            {{ t('workspace.closeConfirmCancel') }}
          </UiButton>
          <UiButton variant="danger" @click="proceedClose">
            {{ t('workspace.closeConfirmDiscard') }}
          </UiButton>
        </div>
      </div>
    </UiDialog>

    <!-- native close guard (desktop shell): same stakes, quitting the app -->
    <UiDialog
      v-if="quitConfirm"
      :title="t('workspace.quitConfirmTitle')"
      :dismissable="false"
      @close="answerQuit(false)"
    >
      <div class="space-y-3">
        <p class="text-xs">
          {{
            quitStakes.rows > 0
              ? t('workspace.closeConfirmBodyEdits', quitStakes)
              : t('workspace.closeConfirmBodyBusy', quitStakes)
          }}
        </p>
        <p v-if="workspace.overlayRisk > 0" class="text-xs">
          {{ t('workspace.quitConfirmExporting') }}
        </p>
        <div class="flex justify-end gap-2 pt-1">
          <UiButton variant="default" @click="answerQuit(false)">
            {{ t('workspace.closeConfirmCancel') }}
          </UiButton>
          <UiButton variant="danger" @click="answerQuit(true)">
            {{ t('workspace.quitConfirmDiscard') }}
          </UiButton>
        </div>
      </div>
    </UiDialog>

    <!-- pane content (single pane v1). One KeepAlive per tab: closing a
         tab unmounts only its own v-for node (and its cached instance),
         so survivors keep their state — rows, scroll, staged edits.
         Drag-reorder moves the keyed KeepAlive nodes along with the
         tabs; the cache set is bounded by the open tabs themselves. -->
    <div
      class="flex min-h-0 min-w-0 flex-1"
      :class="workspace.tabs.length === 0 ? 'border-t border-seam' : ''"
    >
      <KeepAlive v-for="tab in workspace.tabs" :key="tab.id">
        <TablePage
          v-if="tab.kind === 'table' && tab.id === workspace.activeTabId"
          :tab="tab"
        />
        <StructurePage
          v-else-if="tab.kind === 'structure' && tab.id === workspace.activeTabId"
          :tab="tab"
        />
        <QueryPage
          v-else-if="tab.kind === 'query' && tab.id === workspace.activeTabId"
          :tab="tab"
        />
        <RelationsPage
          v-else-if="tab.kind === 'canvas' && tab.id === workspace.activeTabId"
        />
      </KeepAlive>
      <WorkspaceEmptyPage
        v-if="!workspace.activeTab"
        @create-connection="emit('create-connection')"
        @open-search="emit('open-search')"
      />
    </div>
  </div>
</template>
