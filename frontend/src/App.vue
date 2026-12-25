<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Copy, PanelRight } from 'lucide-vue-next'
import TopMenuBar from '@/components/shell/TopMenuBar.vue'
import NavigationRail from '@/components/shell/NavigationRail.vue'
import UiSearchPanel from '@/components/ui/UiSearchPanel.vue'
import UiDock from '@/components/ui/UiDock.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import UiToast from '@/components/ui/UiToast.vue'
import UiResizeHandle from '@/components/ui/UiResizeHandle.vue'
import ConnectionsWindow from '@/features/connections/ConnectionsWindow.vue'
import ConnectionWindow from '@/features/connections/ConnectionWindow.vue'
import SettingsWindow from '@/features/settings/SettingsWindow.vue'
import { erTeleport } from '@/features/relations/erTeleport'
import SchemaTree from '@/features/schema-tree/SchemaTree.vue'
import CellValuePanel from '@/features/workspace/CellValuePanel.vue'
import ValueEditorPanel from '@/features/workspace/ValueEditorPanel.vue'
import DdlPanel from '@/features/workspace/DdlPanel.vue'
import TableInfoPanel from '@/features/workspace/TableInfoPanel.vue'
import WorkspaceMain from '@/features/workspace/WorkspaceMain.vue'
import { useShellBehaviors } from '@/components/shell/useShellBehaviors'
import { useSidebarResize } from '@/components/shell/useSidebarResize'
import { useSearchPanel } from '@/components/shell/useSearchPanel'
import { useCloseGuard } from '@/components/shell/useCloseGuard'
import { type MenuAction } from '@/lib/commands'
import { plannedNoticeText, plannedNoticeVisible, showPlannedNotice } from '@/lib/plannedNotice'
import {
  useDensity,
  useFontPrefs,
  useRadiusMode,
  useTheme,
  useUiScale,
  isThemeChoice,
  setThemeChoice,
} from '@/lib/appearance'
import { initSettingsSync } from '@/lib/settingsSync'
import { useWorkspaceStore } from '@/stores/workspace'
import { useRelationsStore } from '@/stores/relations'
import type { ConnConfig } from '@/api/connection'

const { backendVersion, backendMemory, jsMemory } = useShellBehaviors()
const { effectiveSidebarWidth, effectiveDockWidth, effectiveValueEditorHeight, onResizeStart } =
  useSidebarResize()
useCloseGuard()

const { t } = useI18n()
// Startup apply only — theme switching itself goes through the shared
// choice API below, so every switcher behaves identically.
useTheme()
useUiScale() // applies the saved root font-size at startup
useFontPrefs() // applies the saved font faces and data step at startup
useRadiusMode() // applies the saved corner-radius tier at startup
useDensity() // applies the saved row-height and chrome rhythm tier at startup
const workspace = useWorkspaceStore()

const isDev = import.meta.env.DEV // template expressions cannot host import.meta

const connectionsOpen = ref(false)
const settingsOpen = ref(false)

// Connection form as a shell-level modal (single layer everywhere):
// the tree "+", the context menu, and the manager panel all open this
// one instance. null = closed; editing null = creating.
const connectionForm = ref<{ editing: ConnConfig | null } | null>(null)

function openConnectionForm(editing: ConnConfig | null): void {
  connectionsOpen.value = false
  connectionForm.value = { editing }
}

function closeConnectionForm(): void {
  const editing = connectionForm.value?.editing ?? null
  connectionForm.value = null
  // An edited connection's tree state is suspect wholesale (host,
  // port, credentials may all have moved) — back to gray, refetched on
  // the next open; a created one has no state to drop.
  if (editing) schemaTree.value?.resetConnection(editing.id)
  schemaTree.value?.reloadConnections()
}

// --- menu action dispatch: the shell orchestrates (stores, dialogs);
// the bar itself only reports which entry ran ---
function runMenuAction(action: MenuAction): void {
  if (action.planned) {
    showPlannedNotice()
    return
  }
  if (action.key === 'newQuery') {
    void workspace.newQuery()
    return
  }
  if (action.key === 'newConnection') {
    openConnectionForm(null)
    return
  }
  if (action.key === 'globalSearch') {
    searchOpen.value = true
    return
  }
  if (action.key === 'settings') {
    settingsOpen.value = true
    return
  }
  if (action.key === 'designStudio') {
    location.hash = '#/dev/design'
    return
  }
  if (isThemeChoice(action.key)) {
    setThemeChoice(action.key)
    return
  }
  if (action.key === 'connections') {
    connectionsOpen.value = true
    return
  }
  if (action.key === 'databasePanel') {
    workspace.toggleSidebar()
    return
  }
  if (action.key === 'inspector') {
    workspace.toggleDock()
    return
  }
  if (action.key === 'relations') {
    workspace.openCanvas()
  }
}

const { searchOpen, items, runEntry } = useSearchPanel({
  runAction: runMenuAction,
  openConnection: (connectionId) => void schemaTree.value?.openConnectionById(connectionId),
})

const schemaTree = ref<InstanceType<typeof SchemaTree> | null>(null)
const ddlPanel = ref<InstanceType<typeof DdlPanel> | null>(null)

function closeConnections(): void {
  connectionsOpen.value = false
  schemaTree.value?.reloadConnections()
}

// Dev-only route: #/dev/design renders the design studio (the flat
// catalog matrix, per-component docs, and product forms). Async
// component behind a DEV gate keeps it out of production builds.
const DesignStudio = import.meta.env.DEV
  ? defineAsyncComponent(() => import('@/features/design/DesignStudio.vue'))
  : null
// Dev-only route: #/dev/grid renders the cell-interaction probe (a
// real DataTable over mock data with its state mirrored).
const GridProbe = import.meta.env.DEV
  ? defineAsyncComponent(() => import('@/features/dev/GridProbe.vue'))
  : null
const devRoute = ref(import.meta.env.DEV ? location.hash : '')
const onHashChange = () => (devRoute.value = location.hash)
onMounted(() => window.addEventListener('hashchange', onHashChange))
onUnmounted(() => window.removeEventListener('hashchange', onHashChange))

// The right dock inspects one captured object: table-tab switches move
// it (the store's follow hook), other opening paths pin their own.
const dockContext = computed(() => workspace.dockContext)
const dockViews = ['ddl', 'info'] as const

// Relations + declared FKs feed cross-table highlighting in the
// workspace — load once at startup (cheap; no table metadata).
const relationsStore = useRelationsStore()
let stopSettingsSync: (() => void) | null = null
onMounted(() => {
  stopSettingsSync = initSettingsSync()
  void relationsStore.loadEdges()
})
onUnmounted(() => {
  stopSettingsSync?.()
  stopSettingsSync = null
})
</script>

<template>
  <!-- ER card components teleport here: they render inside X6 DOM but
       live in the main app tree (store/i18n context). -->
  <erTeleport v-if="erTeleport" />

  <!-- dev routes: bypass the shell on purpose -->
  <DesignStudio v-if="devRoute === '#/dev/design' && DesignStudio" class="h-screen bg-background text-foreground" />
  <GridProbe v-else-if="devRoute === '#/dev/grid' && GridProbe" class="h-screen bg-background text-foreground" />

  <div v-else class="flex h-screen flex-col bg-background text-foreground">
    <!-- top menu bar: global actions (placement grammar level 1); the
         trailing slot holds the object-details toggle -->
    <TopMenuBar @action="runMenuAction">
      <template #trailing>
        <button
          type="button"
          class="inline-flex size-6 cursor-pointer items-center justify-center rounded transition-colors focus-visible:ring-2 focus-visible:ring-primary/50"
          :class="
            workspace.dockOpen
              ? 'bg-(--active-tint) text-(--label-accent) hover:bg-(--active-tint-hover)'
              : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
          "
          :aria-pressed="workspace.dockOpen"
          :aria-label="t('menuItems.view.inspector')"
          :title="t('menuItems.view.inspector')"
          @click="workspace.toggleDock()"
        >
          <PanelRight class="size-3.5" />
        </button>
      </template>
    </TopMenuBar>

    <div class="flex min-h-0 flex-1">
      <NavigationRail
        :database-open="workspace.sidebarOpen"
        @open-canvas="workspace.openCanvas()"
        @toggle-database="workspace.toggleSidebar()"
      />
      <aside
        v-show="workspace.sidebarOpen"
        class="flex shrink-0 flex-col overflow-hidden bg-background"
        :style="{ width: effectiveSidebarWidth + 'px' }"
      >
        <!-- The database navigation tree is shell-owned chrome: it stays
             mounted while collapsed so expanded branches and search
             state survive toggling, and adapts its row affordances in
             relations mode. -->
        <SchemaTree
          ref="schemaTree"
          :relations-mode="workspace.activeTab?.kind === 'canvas'"
          @create-connection="openConnectionForm(null)"
          @edit-connection="openConnectionForm"
          @inspect-table="workspace.openDock"
        />
      </aside>
      <UiResizeHandle
        v-show="workspace.sidebarOpen"
        direction="col"
        surface="background"
        class="shrink-0"
        @mousedown="onResizeStart"
      />
      <!-- content column: the main area; the value editor overlays its
           lower edge (between the database panel and the right detail
           panel). Sibling panes stay flat — frame seams and hairlines
           separate them -->
      <div class="relative flex min-w-0 flex-1 flex-col">
        <main class="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <WorkspaceMain
            :connection-names="schemaTree?.connectionNames"
            @reveal-table="
              (payload) => {
                workspace.openSidebar()
                schemaTree?.revealTable(payload.connectionId, payload.schema, payload.table)
              }
            "
            @create-connection="openConnectionForm(null)"
            @open-search="searchOpen = true"
          />
        </main>
        <ValueEditorPanel
          :open="workspace.valueEditorOpen"
          :height="effectiveValueEditorHeight"
          :inset="workspace.valueEditorInset"
          :title="t('workspace.valueTab')"
          :close-title="t('workspace.close')"
          @close="workspace.toggleValueEditor()"
          @resize="workspace.setValueEditorHeight"
          @resized="workspace.persist()"
        >
          <CellValuePanel
            :cell="workspace.previewCell"
            :edit-locked="!!workspace.tabStatus[workspace.previewCell?.tabId ?? '']?.busy"
            :focus-request="workspace.valueEditorFocusTick"
            @edit="workspace.stagePreviewEditFromCell($event)"
          />
        </ValueEditorPanel>
      </div>
      <!-- right detail panel: DDL / table-info sub-views over one
           captured object context -->
      <UiDock
        :open="workspace.dockOpen"
        :size="effectiveDockWidth"
        :title="dockContext
          ? `${schemaTree?.connectionNames.get(dockContext.connectionId) || dockContext.connectionId} · ${dockContext.schema}.${dockContext.table}`
          : t('menuItems.view.inspector')"
        :close-title="t('workspace.close')"
        @close="workspace.toggleDock()"
        @resize="workspace.setDockWidth"
        @resized="workspace.persist()"
      >
        <div
          v-if="dockContext"
          :key="`${dockContext.connectionId}:${dockContext.schema}.${dockContext.table}`"
          class="flex min-h-0 flex-1 flex-col"
        >
          <div class="flex h-(--chrome-row) shrink-0 items-center gap-1 border-b border-border px-1">
            <button
              v-for="view in dockViews"
              :key="view"
              class="flex h-(--chrome-control) cursor-pointer items-center rounded px-2 text-2xs"
              :class="
                workspace.dockView === view
                  ? 'bg-accent text-foreground'
                  : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
              "
              @click="workspace.setDockView(view)"
            >
              {{ view === 'ddl' ? 'DDL' : t('workspace.infoTab') }}
            </button>
            <UiIconButton
              v-if="workspace.dockView === 'ddl'"
              :icon="Copy"
              :title="t('workspace.copy')"
              :disabled="!ddlPanel?.hasDdl"
              class="ml-auto"
              @click="ddlPanel?.copy()"
            />
          </div>
          <!-- v-show, not v-if: switching sub-views keeps both panels'
               loaded state; the key above already refetches on context
               change -->
          <DdlPanel
            v-show="workspace.dockView === 'ddl'"
            ref="ddlPanel"
            :connection-id="dockContext.connectionId"
            :schema="dockContext.schema"
            :table="dockContext.table"
          />
          <TableInfoPanel
            v-show="workspace.dockView === 'info'"
            :connection-id="dockContext.connectionId"
            :schema="dockContext.schema"
            :table="dockContext.table"
          />
        </div>
        <p v-else class="p-3 text-2xs text-muted-foreground">{{ t('workspace.dockHint') }}</p>
      </UiDock>
    </div>

    <ConnectionsWindow
      v-if="connectionsOpen"
      @create="openConnectionForm(null)"
      @edit="openConnectionForm"
      @close="closeConnections"
    />
    <ConnectionWindow
      v-if="connectionForm"
      :editing="connectionForm.editing"
      @close="connectionForm = null"
      @saved="closeConnectionForm"
    />
    <SettingsWindow v-if="settingsOpen" @close="settingsOpen = false" />

    <!-- global search panel: double-Shift opens it, entries from the
         shell's sources -->
    <UiSearchPanel :open="searchOpen" :items="items" @run="runEntry" @close="searchOpen = false" />

    <!-- global planned-feature notice (shells with unimplemented actions) -->
    <Transition name="fade">
      <div
        v-if="plannedNoticeVisible"
        class="pointer-events-none fixed top-10 left-1/2 z-50 -translate-x-1/2 rounded-md border border-border bg-popover px-3 py-1.5 text-2xs text-muted-foreground shadow-2"
      >
        {{ plannedNoticeText }}
      </div>
    </Transition>

    <!-- the persisted workspace was unreadable and the session started
         from scratch — the reset must announce itself, not pass silently -->
    <UiToast
      v-if="workspace.workspaceReset"
      :message="t('workspace.resetNotice')"
      @close="workspace.acknowledgeWorkspaceReset()"
    />

    <!-- status bar: left slot aligns its right border with the left
         column's seam (navigation rail + database panel + resize handle
         when open; navigation rail alone when collapsed), followed by
         the active tab's SQL/status readout and right-aligned runtime
         readouts. -->
    <footer
      class="flex h-6 shrink-0 items-center border-t border-seam bg-background font-mono text-2xs text-muted-foreground"
    >
      <div
        aria-hidden="true"
        class="h-full shrink-0 border-r"
        :class="workspace.sidebarOpen ? 'border-seam' : 'border-border'"
        :style="{
          width: workspace.sidebarOpen
            ? `calc(var(--chrome-rail) + ${effectiveSidebarWidth}px + 0.25rem)`
            : 'var(--chrome-rail)',
        }"
      />
      <div class="flex h-full min-w-0 flex-1 items-center px-3">
        <input
          v-if="workspace.activeTabReadout"
          class="h-full min-w-0 flex-1 bg-transparent font-mono text-2xs outline-none"
          :class="
            workspace.activeTabReadout.tone === 'error'
              ? 'text-error-text'
              : 'text-muted-foreground'
          "
          :value="workspace.activeTabReadout.text"
          :title="workspace.activeTabReadout.title ?? workspace.activeTabReadout.text"
          readonly
          spellcheck="false"
        />
      </div>
      <span class="flex shrink-0 select-text items-center gap-2 pr-3">
        <template v-if="isDev">
          <span v-if="backendMemory">Go {{ backendMemory }}</span>
          <span v-if="jsMemory">JS {{ jsMemory }}</span>
        </template>
        <span v-if="backendVersion">v{{ backendVersion }}</span>
      </span>
    </footer>
  </div>
</template>
