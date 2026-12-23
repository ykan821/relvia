<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PanelLeftClose, Plus, Search, X } from 'lucide-vue-next'
import UiIconButton from '@/components/ui/UiIconButton.vue'

defineProps<{
  query: string
  counter?: string
  createTitle: string
  sidebarOpen: boolean
}>()

const emit = defineEmits<{
  'update:query': [value: string]
  'search-keydown': [event: KeyboardEvent]
  'search-clear': []
  'create-connection': []
  'toggle-sidebar': []
}>()

const { t } = useI18n()
const searchInput = ref<HTMLInputElement | null>(null)

/** Typing from the tree continues at the end of the current query. */
function focusSearchInput(): void {
  const input = searchInput.value
  if (!input) return
  input.focus()
  const end = input.value.length
  input.setSelectionRange(end, end)
}

function onSearchInput(event: Event): void {
  emit('update:query', (event.target as HTMLInputElement).value)
}

defineExpose({ focusSearchInput })
</script>

<template>
  <div class="flex h-(--chrome-row) shrink-0 items-center gap-1 border-b border-border px-1.5">
    <div
      class="@container flex h-(--chrome-control) min-w-0 flex-1 items-center gap-1 rounded border border-border bg-card px-1.5 transition-colors focus-within:border-ring"
    >
      <label class="flex h-full min-w-0 flex-1 items-center gap-1.5">
        <Search
          aria-hidden="true"
          class="size-3.5 shrink-0 text-muted-foreground"
          :class="{ '@max-[9rem]:hidden': query }"
        />
        <input
          ref="searchInput"
          :value="query"
          :aria-label="t('schemaTree.searchPlaceholder')"
          :placeholder="t('schemaTree.searchPlaceholder')"
          class="h-full min-w-0 flex-1 bg-transparent text-tree outline-none placeholder:text-muted-foreground/60"
          @input="onSearchInput"
          @keydown="emit('search-keydown', $event)"
        />
      </label>
      <template v-if="query">
        <span
          v-if="counter"
          aria-live="polite"
          class="max-w-1/3 truncate text-3xs tabular-nums text-muted-foreground"
          :title="counter"
        >
          {{ counter }}
        </span>
        <UiIconButton
          :icon="X"
          size="xs"
          :title="t('schemaTree.searchClear')"
          @click="emit('search-clear')"
        />
      </template>
    </div>
    <UiIconButton :icon="Plus" :title="createTitle" @click="emit('create-connection')" />
    <UiIconButton
      :icon="PanelLeftClose"
      :title="t('menuItems.view.databasePanel')"
      :aria-pressed="sidebarOpen"
      @click="emit('toggle-sidebar')"
    />
  </div>
</template>
