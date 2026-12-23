<script setup lang="ts">
/**
 * Relations config: the global ER canvas with the connect-gesture hint
 * bar (center) and the relations list (right). Cards can come from any
 * connection — relations cross schemas and instances. Authoring happens
 * on the canvas; API calls live in useRelationCrud, the list in
 * RelationListPanel — this view owns layout persistence and assembly.
 */
import { onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Loader2, Maximize, RotateCw, Undo2 } from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import { useRelationsStore } from '@/stores/relations'
import { useErAuthoring } from './erAuthoring'
import ErCanvas from './ErCanvas.vue'
import ErCardinalityToggle from './ErCardinalityToggle.vue'
import RelationListPanel from './RelationListPanel.vue'
import { useRelationCrud } from './useRelationCrud'
import { loadLayout, saveLayout } from '@/api/relation'
import type { TableRef } from '@/lib/relationModel'

const { t } = useI18n()

const relationsStore = useRelationsStore()

const {
  saveError,
  allRelations,
  connectColumns,
  draft,
  beginEdit,
  setDraftCard,
  saveDraft,
  removeRelation,
  confirmingClear,
  clearRelations,
} = useRelationCrud()

// ER canvas layout: global, loaded once, saved debounced on drag.
const savedPositions = ref<Record<string, { x: number; y: number }> | null>(null)
let layoutSaveTimer = 0

async function loadSavedLayout(): Promise<void> {
  savedPositions.value = await loadLayout()
}

function onPositionsChanged(positions: Record<string, { x: number; y: number }>): void {
  clearTimeout(layoutSaveTimer)
  layoutSaveTimer = window.setTimeout(() => {
    void saveLayout(positions)
  }, 500)
}

const { source: authoringSource, cancel } = useErAuthoring()

const erCanvas = ref<InstanceType<typeof ErCanvas> | null>(null)

/** Tables arriving via drag-drop or relation-driven expansion — once
 *  the (async) metadata load finishes, frame the grown graph. */
async function addTables(refs: TableRef[]): Promise<void> {
  await relationsStore.addTables(refs)
  requestAnimationFrame(() => erCanvas.value?.zoomToFit())
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') cancel()
}
onMounted(() => document.addEventListener('keydown', onKeydown))
onUnmounted(() => document.removeEventListener('keydown', onKeydown))

/** The relations view is a cached snapshot — reload is the explicit
 *  refresh entry (everything + layout in one go). Frame the graph once
 *  both finish: nodes may sit at persisted coordinates far from the
 *  origin, and X6 keeps the viewport at (0,0) otherwise. */
async function reload(): Promise<void> {
  await Promise.all([relationsStore.loadAll(), loadSavedLayout()])
  requestAnimationFrame(() => erCanvas.value?.zoomToFit())
}

onMounted(reload)
</script>

<template>
  <div class="flex h-full w-full min-h-0 text-sm">
    <!-- center: canvas -->
    <section class="flex min-w-0 flex-1 flex-col bg-background">
      <div class="flex h-7 shrink-0 items-center gap-2 border-b border-border px-2 text-3xs text-muted-foreground">
        <span v-if="!authoringSource">{{ t('relations.hint') }}</span>
        <span v-else class="text-primary">
          {{ authoringSource.schema }}.{{ authoringSource.table }}.{{ authoringSource.column }} → ?
        </span>
        <div class="ml-auto flex items-center gap-2">
          <UiButton
            variant="ghost"
            size="sm"
            class="text-muted-foreground"
            :title="t('relations.fit')"
            @click="erCanvas?.zoomToFit()"
          >
            <Maximize class="size-3" />
          </UiButton>
          <UiButton
            variant="ghost"
            size="sm"
            class="text-muted-foreground"
            :title="t('workspace.refresh')"
            @click="reload"
          >
            <RotateCw class="size-3" :class="relationsStore.loading ? 'animate-spin' : ''" />
          </UiButton>
          <UiButton
            variant="ghost"
            size="sm"
            class="text-muted-foreground"
            :title="t('relations.resetView')"
            @click="relationsStore.resetShown"
          >
            <Undo2 class="size-3" />
          </UiButton>
          <UiButton
            variant="ghost"
            size="sm"
            class="text-muted-foreground"
            @click="confirmingClear = true"
          >
            {{ t('relations.clear') }}
          </UiButton>
        </div>
      </div>

      <p v-if="saveError" class="px-3 py-1 text-xs text-error-text">{{ saveError }}</p>
      <p v-else-if="relationsStore.loadError" class="px-3 py-1 text-xs text-error-text">
        {{ relationsStore.loadError }}
      </p>
      <p
        v-else-if="relationsStore.failedKeys.length > 0"
        class="px-3 py-1 text-xs text-warning-text"
      >
        {{
          t('relations.partialLoadFailed', {
            count: relationsStore.failedKeys.length,
            reason: relationsStore.failedMessage,
          })
        }}
      </p>

      <div class="relative min-h-0 flex-1">
        <div v-if="relationsStore.loading" class="absolute inset-0 z-30 flex items-center justify-center bg-board">
          <div class="flex flex-col items-center gap-2">
            <Loader2 class="size-5 animate-spin text-muted-foreground" />
            <span class="text-xs text-muted-foreground">{{ t('relations.loading') }}</span>
          </div>
        </div>
        <ErCanvas
          ref="erCanvas"
          :tables="relationsStore.shownTables"
          :relations="allRelations"
          :fk-edges="relationsStore.fkEdges"
          :saved-positions="savedPositions"
          @positions-changed="onPositionsChanged"
          @delete-relation="removeRelation"
          @hide-table="relationsStore.hideTable"
          @add-tables="addTables"
          @pin-columns="relationsStore.pinColumns"
          @connect="connectColumns($event.from, '1', $event.to)"
        />
      </div>
    </section>

    <!-- right: relations list -->
    <RelationListPanel
      @edit="beginEdit"
      @remove="removeRelation"
      @clear="confirmingClear = true"
    />

    <UiDialog v-if="confirmingClear" :title="t('relations.clearConfirmTitle')" @close="confirmingClear = false">
      <div class="space-y-3">
        <p class="text-xs">{{ t('relations.clearConfirmBody', { count: allRelations.length }) }}</p>
      </div>
      <template #footer>
        <UiButton variant="default" @click="confirmingClear = false">{{ t('relations.cancel') }}</UiButton>
        <UiButton variant="danger" @click="clearRelations">{{ t('relations.clear') }}</UiButton>
      </template>
    </UiDialog>

    <UiDialog v-if="draft" :title="t('relations.editTitle')" @close="draft = null">
      <div class="space-y-3">
        <p class="font-mono text-xs text-muted-foreground">
          {{ draft.from_schema }}.{{ draft.from_table }}.{{ draft.from_column }} →
          {{ draft.to_schema }}.{{ draft.to_table }}.{{ draft.to_column }}
        </p>
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs text-muted-foreground">{{ draft.from_table }}</span>
          <ErCardinalityToggle :value="draft.from_card" @select="(card) => setDraftCard('from', card)" />
        </div>
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs text-muted-foreground">{{ draft.to_table }}</span>
          <ErCardinalityToggle :value="draft.to_card" @select="(card) => setDraftCard('to', card)" />
        </div>
        <label class="block">
          <span class="mb-1 block text-xs text-muted-foreground">{{ t('relations.name') }}</span>
          <UiInput v-model="draft.name" />
        </label>
      </div>
      <template #footer>
        <UiButton variant="default" @click="draft = null">{{ t('relations.cancel') }}</UiButton>
        <UiButton variant="primary" @click="saveDraft">{{ t('relations.save') }}</UiButton>
      </template>
    </UiDialog>
  </div>
</template>
