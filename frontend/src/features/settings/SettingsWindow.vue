<script setup lang="ts">
/**
 * Settings shell on the window primitive: owns category navigation,
 * cross-category search, and the close contract (Escape clears the
 * search first, then closes); the forms live in per-category section
 * components registered below (adding a category = adding a section
 * file plus one entry).
 */
import { computed, onMounted, ref, useTemplateRef, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import UiInput from '@/components/ui/UiInput.vue'
import UiWindow from '@/components/ui/UiWindow.vue'
import AppearanceSection from './sections/AppearanceSection.vue'
import DataGridSection from './sections/DataGridSection.vue'

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()

const sections: { key: string; component: Component }[] = [
  { key: 'appearance', component: AppearanceSection },
  { key: 'dataGrid', component: DataGridSection },
]
// Categories without a section yet stay listed and render an empty
// state — the shell-first contract, never placeholder entries.
const categories = [
  ...sections.map((section) => ({ key: section.key })),
  { key: 'editor' },
  { key: 'connections' },
] as const
type CategoryKey = (typeof categories)[number]['key']
const active = ref<CategoryKey>('appearance')
const activeSection = computed(
  () => sections.find((section) => section.key === active.value)?.component,
)

// Every setting's title, for cross-category search; a jump switches to
// the owning category. Section titles stay here (one pane-level view
// over all of them), while the forms stay in their sections.
const registry: { category: CategoryKey; titleKey: string }[] = [
  { category: 'appearance', titleKey: 'settings.theme' },
  { category: 'appearance', titleKey: 'settings.radius' },
  { category: 'appearance', titleKey: 'settings.density' },
  { category: 'appearance', titleKey: 'settings.language' },
  { category: 'appearance', titleKey: 'settings.scale' },
  { category: 'appearance', titleKey: 'settings.fontMono' },
  { category: 'appearance', titleKey: 'settings.fontSans' },
  { category: 'appearance', titleKey: 'settings.dataFontSize' },
  { category: 'dataGrid', titleKey: 'settings.pageSize' },
  { category: 'dataGrid', titleKey: 'settings.nullStyle' },
  { category: 'dataGrid', titleKey: 'settings.gridLine' },
  { category: 'dataGrid', titleKey: 'settings.rowStripe' },
]
const search = ref('')
const searching = computed(() => search.value.trim() !== '')
const searchHits = computed(() => {
  const needle = search.value.trim().toLowerCase()
  if (!needle) return []
  return registry.filter((entry) => t(entry.titleKey).toLowerCase().includes(needle))
})
function jumpTo(category: CategoryKey): void {
  active.value = category
  search.value = ''
}

// On entry the focus goes to the search box; Escape clears the search
// first and closes on the second press.
const searchInput = useTemplateRef<{ inputEl: HTMLInputElement }>('searchInput')
onMounted(() => searchInput.value?.inputEl?.focus())

function requestClose(): void {
  if (search.value) search.value = ''
  else emit('close')
}
</script>

<template>
  <UiWindow
    :title="t('settings.title')"
    class="h-[39rem] w-[58.5rem]"
    @close="requestClose"
  >
    <!-- header mirrors the body's column split: the title owns the nav
         column (same width, same border) so the divider runs through -->
    <template #header>
      <div class="flex h-9 w-full shrink-0 items-center">
        <div class="flex h-full w-36 shrink-0 items-center border-r border-border">
          <span class="text-xs font-semibold">{{ t('settings.title') }}</span>
        </div>
      </div>
    </template>

    <div class="flex min-h-0 flex-1">
      <nav class="flex w-36 shrink-0 flex-col gap-0.5 border-r border-border p-1.5">
        <!-- search lives with the navigation it filters (the search
             targets categories and their settings, not the form) -->
        <UiInput
          ref="searchInput"
          v-model="search"
          :placeholder="t('settings.searchPlaceholder')"
          compact
          class="mb-1.5"
        />
        <button
          v-for="category in categories"
          :key="category.key"
          type="button"
          class="cursor-pointer rounded px-1.5 py-1 text-left text-xs"
          :class="
            category.key === active && !searching
              ? 'bg-accent font-medium text-foreground'
              : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
          "
          @click="jumpTo(category.key)"
        >
          {{ t(`settings.categories.${category.key}`) }}
        </button>
      </nav>

      <div class="min-w-0 flex-1 overflow-auto p-4">
        <!-- search takes over the pane -->
        <div v-if="searching" class="max-w-md space-y-1">
          <button
            v-for="hit in searchHits"
            :key="hit.titleKey"
            type="button"
            class="flex w-full cursor-pointer items-center justify-between rounded px-1.5 py-1 text-left text-xs hover:bg-foreground/5"
            @click="jumpTo(hit.category)"
          >
            {{ t(hit.titleKey) }}
            <span class="text-3xs text-muted-foreground">
              {{ t(`settings.categories.${hit.category}`) }}
            </span>
          </button>
          <p v-if="searchHits.length === 0" class="mt-6 text-center text-xs text-muted-foreground">
            {{ t('search.empty') }}
          </p>
        </div>

        <!-- the category title anchors the pane; the form follows -->
        <template v-else>
          <h2 class="mb-4 text-sm font-semibold text-foreground">
            {{ t(`settings.categories.${active}`) }}
          </h2>
          <component :is="activeSection" v-if="activeSection" />
          <p v-else class="mt-6 text-center text-xs text-muted-foreground">
            {{ t('settings.emptyCategory') }}
          </p>
        </template>
      </div>
    </div>
  </UiWindow>
</template>
