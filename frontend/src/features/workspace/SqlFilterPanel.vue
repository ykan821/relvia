<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ColumnMeta } from '@/api/metadata'
import UiButton from '@/components/ui/UiButton.vue'
import UiEditMenu from '@/components/ui/UiEditMenu.vue'
import { formatTableSql, parseTableSql } from './tableSql'

const props = defineProps<{
  text: string
  columns: ColumnMeta[]
  recent: string[]
  preview: (text: string) => string
  rows: number
}>()
const emit = defineEmits<{
  save: [text: string, run: boolean]
  cancel: []
}>()
const { t } = useI18n()
const draft = ref(props.text)
const editor = ref<HTMLTextAreaElement | null>(null)
const gutter = ref<HTMLElement | null>(null)
const history = ref<HTMLDetailsElement | null>(null)
const previewOpen = ref(false)
const composing = ref(false)
const menu = ref<{ x: number; y: number } | null>(null)
const parsed = computed(() => parseTableSql(draft.value, props.columns))
const error = computed(() => parsed.value.error)
const lines = computed(() => draft.value.split(/\r\n?|\n/).map((_, index) => index + 1).join('\n'))

watch(editor, (input) => nextTick(() => input?.focus()), { flush: 'post' })

function scrollGutter(): void {
  if (gutter.value && editor.value) {
    gutter.value.style.transform = 'translateY(' + -editor.value.scrollTop + 'px)'
  }
}

function selectRecent(text: string): void {
  const orderStart = parsed.value.orderStart
  const suffix = orderStart === undefined ? '' : '\n' + draft.value.slice(orderStart)
  draft.value = text + suffix
  if (history.value) history.value.open = false
  previewOpen.value = true
  void nextTick(() => {
    editor.value?.focus()
    editor.value?.setSelectionRange(text.length, text.length)
  })
}

function format(): void {
  draft.value = formatTableSql(draft.value)
  void nextTick(() => editor.value?.focus())
}

function save(run: boolean): void {
  if (composing.value || (run && error.value)) return
  emit('save', draft.value, run)
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing || composing.value) {
    event.stopPropagation()
    return
  }
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    event.stopPropagation()
    save(true)
  }
}
</script>

<template>
  <div class="flex min-h-0 flex-col">
    <div class="flex min-h-0 flex-col gap-2 overflow-auto p-3 text-xs [&>*]:shrink-0">
      <div
        class="flex h-[clamp(8rem,25vh,14rem)] overflow-hidden rounded border border-input bg-card font-mono leading-5 focus-within:border-ring"
      >
        <div aria-hidden="true" class="shrink-0 overflow-hidden border-r border-border bg-muted/45">
          <pre ref="gutter" class="min-w-8 p-2 text-right text-muted-foreground select-none">{{ lines }}</pre>
        </div>
        <textarea
          ref="editor"
          v-model="draft"
          :aria-label="t('filter.sqlEditor')"
          :aria-invalid="!!error"
          class="min-w-0 flex-1 resize-none bg-transparent p-2 font-mono leading-5 outline-none"
          wrap="off"
          spellcheck="false"
          @scroll="scrollGutter"
          @keydown="onKeydown"
          @compositionstart="composing = true"
          @compositionend="composing = false"
          @contextmenu.prevent.stop="menu = { x: $event.clientX, y: $event.clientY }"
        />
      </div>
      <div class="flex items-baseline gap-2">
        <UiButton size="sm" variant="ghost" @click="format">{{ t('filter.format') }}</UiButton>
        <details v-if="recent.length" ref="history" class="min-w-0 flex-1">
          <summary class="cursor-pointer text-muted-foreground">{{ t('filter.recent') }}</summary>
          <div class="mt-1 max-h-32 overflow-auto rounded border border-border p-1">
            <button
              v-for="text in recent"
              :key="text"
              type="button"
              class="block w-full cursor-pointer rounded px-2 py-1 text-left font-mono whitespace-pre-wrap wrap-anywhere hover:bg-accent focus-visible:bg-accent"
              @click="selectRecent(text)"
            >{{ text }}</button>
          </div>
        </details>
      </div>
      <p v-if="error" role="alert" class="select-text text-error-text">
        {{ t(error.key, { position: error.position }) }}
      </p>
      <p v-if="parsed.order && !parsed.where" role="status" class="text-warning-text">
        {{ t('filter.unfiltered') }}
      </p>
      <details
        v-if="!error"
        :open="previewOpen"
        @toggle="previewOpen = ($event.target as HTMLDetailsElement).open"
      >
        <summary class="cursor-pointer text-muted-foreground">{{ t('filter.preview') }}</summary>
        <pre class="mt-1 max-h-40 select-text overflow-auto rounded bg-muted/45 p-2 font-mono whitespace-pre-wrap wrap-anywhere">{{ preview(draft) }}</pre>
      </details>
      <UiEditMenu
        :input="editor"
        :open="!!menu"
        :x="menu?.x ?? 0"
        :y="menu?.y ?? 0"
        @close="menu = null"
      />
    </div>
    <footer class="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-muted/45 px-3 py-2">
      <span class="mr-auto self-center text-xs text-muted-foreground">{{ t('filter.currentRows', { count: rows }) }}</span>
      <UiButton size="sm" variant="ghost" @click="emit('cancel')">{{ t('edit.cancel') }}</UiButton>
      <UiButton size="sm" @click="save(false)">{{ t('filter.saveDraft') }}</UiButton>
      <UiButton size="sm" variant="primary" :disabled="!!error" @click="save(true)">{{ t('filter.applyRun') }}</UiButton>
    </footer>
  </div>
</template>
