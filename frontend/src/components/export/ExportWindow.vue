<script setup lang="ts">
/**
 * The advanced-export window (one screen): the format axis with its
 * per-format encoding options, a resident readout line owning the
 * run states (running, done, failed — it never appears or disappears
 * with events), and a footer that never changes shape. The window is a
 * fixed frame at every format. Data-level hosts pass the
 * filter/order snapshot taken at open; object-level hosts omit them
 * and export the whole table. Both shells stream server-side: the
 * desktop writes the assembled path (directory + name + suffix), the
 * browser writes a server temp file and opens the one-shot download
 * it returns. The encoding options persist across mounts through the
 * settings store.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { CircleStop } from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiCheckbox from '@/components/ui/UiCheckbox.vue'
import UiFileInput from '@/components/ui/UiFileInput.vue'
import UiFormField from '@/components/ui/UiFormField.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiReadoutBar from '@/components/ui/UiReadoutBar.vue'
import UiSegmented from '@/components/ui/UiSegmented.vue'
import type { SegmentedOption } from '@/components/ui/UiSegmented.vue'
import type { ReadoutEntry } from '@/lib/readout'
import UiWindow from '@/components/ui/UiWindow.vue'
import { RpcError, isDesktop } from '@/api/rpc'
import { cancelQuery, exportProgress, type FilterNode, type SortTerm } from '@/api/query'
import { documentsDir } from '@/api/system'
import { errorMessage } from '@/lib/errors'
import { uuid } from '@/lib/id'
import { useQueryLease } from '@/lib/queryLease'
import { useRiskGuard } from '@/lib/riskGuard'
import {
  exportFileName,
  type CsvOptions,
  type ExportFormat,
  type JsonOptions,
  type NullLiteral,
  type SqlOptions,
  type XlsxOptions,
} from '@/lib/exportData'
import { assemblePath, exportToPath, openDownload } from '@/lib/exportRun'
import { useSettingsStore } from '@/stores/settings'

const props = defineProps<{
  connectionId: string
  schema: string
  table: string
  /** The filter/order snapshot taken at open: tab changes during the
   *  run never reach here. Absent on the tree host — the whole table
   *  exports. */
  where?: string
  filter?: FilterNode
  order?: SortTerm[]
  scope?: string
  /** The host tab's id; absent on the tree host. */
  tabId?: string
}>()
const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const desktop = isDesktop()
// The dialog's presence lease: the server export stream renews while
// the window lives, and the server reaps it when the window closes.
const lease = useQueryLease()

// The last-used options return at the next mount (settings store);
// the axes of every format are remembered together.
const settings = useSettingsStore()
const memory = settings.exportOptions

const format = ref<ExportFormat>(memory?.format ?? 'csv')
const delimiter = ref<',' | ';' | '\t'>(memory?.delimiter ?? ',')
const nullLiteral = ref<NullLiteral>(memory?.nullLiteral ?? '\\N')
const header = ref(memory?.header ?? true)
const bom = ref(memory?.bom ?? true)
const formulaGuard = ref(memory?.formulaGuard ?? true)
const encoding = ref<'utf-8' | 'gbk'>(memory?.encoding ?? 'utf-8')
const records = ref<'compact' | 'indented'>(memory?.records ?? 'indented')
const escapeNonAscii = ref(memory?.escapeNonAscii ?? false)
const cellType = ref<'numeric' | 'text'>(memory?.cellType ?? 'numeric')
const insertVerb = ref<'insert' | 'insert_ignore' | 'replace'>(memory?.insertVerb ?? 'insert')
// An empty field means the server default; the cap mirrors the
// backend's exportMaxBatchRows cap (1–1000).
const batchRows = ref<number | null>(memory?.batchRows ?? 100)
const ddl = ref(memory?.ddl ?? false)
// A GBK file cannot carry the UTF-8 BOM.
if (encoding.value === 'gbk') bom.value = false

// Switching the encoding clears the flag; the checkbox stays disabled
// while GBK.
watch(encoding, (value) => {
  if (value === 'gbk') bom.value = false
})

// Every option change lands in the settings store.
watch(
  [format, delimiter, nullLiteral, header, bom, formulaGuard, encoding, records, escapeNonAscii, cellType, insertVerb, batchRows, ddl],
  () => {
    settings.setExportOptions({
      format: format.value,
      delimiter: delimiter.value,
      nullLiteral: nullLiteral.value,
      header: header.value,
      bom: bom.value,
      formulaGuard: formulaGuard.value,
      encoding: encoding.value,
      records: records.value,
      escapeNonAscii: escapeNonAscii.value,
      cellType: cellType.value,
      insertVerb: insertVerb.value,
      batchRows: batchRows.value,
      ddl: ddl.value,
    })
  },
)

// ---- the run state machine: the readout line moves only on the
// export call's own settle — a settled cancel returns to idle, a
// settled run to idle with the done readout, anything else to idle
// with the failure. Done and failed ride the resident line, never
// phases: the form stays live for the next run.
type Phase = 'idle' | 'running'
const phase = ref<Phase>('idle')
const failure = ref<string | null>(null)
const success = ref(false)
const doneCount = ref(0)
const donePath = ref('')
const cancelInFlight = ref(false)
const exportId = ref('')

// The readout line's one entry: the running text, the failure in the
// error tone, or the done readout with the written path (the line
// truncates; the tooltip carries the full path).
const readoutEntries = computed<ReadoutEntry[]>(() => {
  if (phase.value === 'running') return [{ text: t('export.exporting', { count: liveRows.value }) }]
  if (failure.value) {
    return [{ text: t('export.failed', { message: failure.value }), tone: 'error' }]
  }
  if (success.value) {
    return [
      {
        text: t('export.done', { count: doneCount.value, path: donePath.value }),
        title: donePath.value,
      },
    ]
  }
  return [{ text: '' }]
})

// The live counter: the stream reports rows through
// query.export_progress, and the poll feeds the running line alone —
// the settled return stays the authority for the final count. A
// failed read degrades to the last number; the next tick retries.
const liveRows = ref(0)
let pollTimer: number | undefined

function pollProgress(): void {
  if (phase.value !== 'running') return
  void exportProgress(exportId.value)
    .then((progress) => {
      if (progress.running) liveRows.value = progress.rows_written
    })
    .catch(() => {})
}

function startPolling(): void {
  liveRows.value = 0
  pollTimer = window.setInterval(pollProgress, 500)
}

function stopPolling(): void {
  if (pollTimer !== undefined) {
    window.clearInterval(pollTimer)
    pollTimer = undefined
  }
}

onBeforeUnmount(stopPolling)

// The run registers into the close guards: the window itself stops
// being closable, and the app-level exit handshake asks.
useRiskGuard(props.tabId, () => phase.value === 'running', () => 0)

const formatOptions = computed<SegmentedOption[]>(() => [
  { value: 'csv', label: t('export.csv') },
  { value: 'xlsx', label: t('export.xlsx') },
  { value: 'sql', label: t('export.sql') },
  { value: 'json', label: t('export.json') },
])

const delimiterOptions = computed<SegmentedOption[]>(() => [
  { value: ',', label: t('export.delimComma') },
  { value: ';', label: t('export.delimSemicolon') },
  { value: '\t', label: t('export.delimTab') },
])

const nullOptions = computed<SegmentedOption[]>(() => [
  { value: '\\N', label: t('export.nullBackslash') },
  { value: 'NULL', label: t('export.nullWord') },
  { value: 'EMPTY', label: t('export.nullEmpty') },
])

const encodingChoices = computed<SegmentedOption[]>(() => [
  { value: 'utf-8', label: 'UTF-8' },
  { value: 'gbk', label: 'GBK' },
])

const recordsOptions = computed<SegmentedOption[]>(() => [
  { value: 'indented', label: t('export.recordsIndented') },
  { value: 'compact', label: t('export.recordsCompact') },
])

const cellTypeOptions = computed<SegmentedOption[]>(() => [
  { value: 'numeric', label: t('export.cellNumeric') },
  { value: 'text', label: t('export.cellText') },
])

const insertVerbOptions = computed<SegmentedOption[]>(() => [
  { value: 'insert', label: t('export.verbInsert') },
  { value: 'insert_ignore', label: t('export.verbInsertIgnore') },
  { value: 'replace', label: t('export.verbReplace') },
])

// The batch field is free-typed: keep only digits, clamp into the
// server's 1–1000 range — 0 would fall back to the driver's default —
// and an empty field stays null: the wire omits it and the server
// applies its own default.
const batchRowsText = computed({
  get: () => (batchRows.value === null ? '' : String(batchRows.value)),
  set: (value: string) => {
    const digits = value.replace(/\D/g, '')
    batchRows.value = digits === '' ? null : Math.max(1, Math.min(Number(digits), 1000))
  },
})

// ---- the destination row: one full-path field on both shells — the
// desktop's field carries directory and name, the browser's carries
// the attachment name alone and shows no action. The desktop ships
// ready to run: the directory pre-fills from the OS documents dir at
// mount — a failed lookup or an already-typed path falls back to the
// manual flow, and exporting waits for a directory either way.
// The directory is remembered across mounts (desktop only — the
// browser channel has no directory concept); empty falls back to the
// OS documents dir prefill.
const dir = ref(desktop ? settings.exportDir : '')
const fileBase = ref(stripSuffix(exportFileName(props.schema, props.table, format.value)))
const fileName = computed(() => `${fileBase.value}.${format.value}`)
const pathText = ref(dir.value ? assemblePath(dir.value, fileName.value) : fileName.value)
function stripSuffix(name: string): string {
  return name.replace(/\.[a-z]+$/i, '')
}
function sanitizeFileName(value: string): string {
  return value.replace(/[/\\:*?"<>|]/g, '')
}

// The typed tail sheds the current format's extension — case
// insensitive, so a pasted ".CSV" does not double under the axis —
// and a format switch can rewrite it in place.
function stripFormatExt(tail: string): string {
  const ext = '.' + format.value
  return tail.toLowerCase().endsWith(ext) ? tail.slice(0, tail.length - ext.length) : tail
}

// The field carries the whole path: an edit splits at the last
// separator into directory and base. A tail without a separator
// leaves no directory, and the run stays gated on one.
function onPathInput(text: string): void {
  pathText.value = text
  const cut = Math.max(text.lastIndexOf('\\'), text.lastIndexOf('/'))
  const tail = cut === -1 ? text : text.slice(cut + 1)
  dir.value = cut === -1 ? '' : text.slice(0, cut)
  fileBase.value = sanitizeFileName(stripFormatExt(tail))
}

// Every directory change lands in the settings store — a cleared
// field clears the memory with it.
watch(dir, (value) => {
  settings.setExportDir(value)
})

// The format axis rewrites the extension in place — the typed
// directory and base survive, the suffix follows the axis. The
// browser composes the name alone: its directory concept, and any
// separator the typing carried, ends at the attachment name.
watch(format, () => {
  pathText.value = desktop && dir.value ? assemblePath(dir.value, fileName.value) : fileName.value
})

async function changeDir(): Promise<void> {
  const { Dialogs } = await import('@wailsio/runtime')
  const picked = await Dialogs.OpenFile({
    CanChooseDirectories: true,
    CanChooseFiles: false,
    CanCreateDirectories: true,
  })
  const first = Array.isArray(picked) ? picked[0] : picked
  if (first) {
    dir.value = first
    pathText.value = assemblePath(first, fileName.value)
  }
}

// The desktop pre-fills the directory from the OS documents dir at
// mount; a failed lookup or an already-typed path falls back to the
// manual flow.
if (desktop) {
  onMounted(async () => {
    try {
      const resolved = await documentsDir()
      if (resolved.dir && !dir.value) {
        dir.value = resolved.dir
        pathText.value = assemblePath(resolved.dir, fileName.value)
      }
    } catch {
      // No default is invented; the picker flow is the fallback.
    }
  })
}

function encodingOptions(): { csv?: CsvOptions; json?: JsonOptions; xlsx?: XlsxOptions; sql?: SqlOptions } {
  if (format.value === 'xlsx') return { xlsx: { cellType: cellType.value } }
  if (format.value === 'json') return { json: { indent: records.value === 'indented', escapeNonAscii: escapeNonAscii.value } }
  if (format.value === 'sql') {
    return {
      sql: {
        insertVerb: insertVerb.value,
        batchRows: batchRows.value ?? undefined,
        ddl: ddl.value,
      },
    }
  }
  return {
    csv: {
      delimiter: delimiter.value,
      nullLiteral: nullLiteral.value,
      formulaGuard: formulaGuard.value,
      encoding: encoding.value,
      bom: bom.value,
      header: header.value,
    },
  }
}

async function run(): Promise<void> {
  if (phase.value === 'running') return
  // The directory trims at the only moment it matters — a pasted
  // path with stray whitespace still lands where it reads.
  const targetDir = dir.value.trim()
  if (!fileBase.value || (desktop && !targetDir)) return
  phase.value = 'running'
  failure.value = null
  success.value = false
  exportId.value = uuid()
  startPolling()
  try {
    const outcome = await exportToPath(
      lease,
      {
        conn_id: props.connectionId,
        schema: props.schema,
        table: props.table,
        where: props.where,
        filter: props.filter,
        order: props.order,
        ...(desktop
          ? { path: assemblePath(targetDir, fileName.value) }
          : { path: '', filename: fileName.value }),
      },
      format.value,
      encodingOptions(),
      { exportId: exportId.value },
    )
    doneCount.value = outcome.count
    donePath.value = desktop ? outcome.path : fileName.value
    if (outcome.download) openDownload(outcome.download)
    success.value = true
    phase.value = 'idle'
  } catch (error) {
    if (error instanceof RpcError && error.code === 'query.cancelled') {
      phase.value = 'idle'
      return
    }
    failure.value = errorMessage(error)
    phase.value = 'idle'
  } finally {
    stopPolling()
  }
}

async function stop(): Promise<void> {
  // One cancel request at a time; a failed one just re-enables the
  // button — the retry is the next click (the verb is idempotent).
  if (phase.value !== 'running' || cancelInFlight.value) return
  cancelInFlight.value = true
  try {
    await cancelQuery(exportId.value)
  } catch {
    // The footer only moves on the export's own settle.
  } finally {
    cancelInFlight.value = false
  }
}
</script>

<template>
  <!-- The run blocks closing — the server stream would keep going
       unseen (the lease still stops when the page dies). -->
  <UiWindow
    :title="t('export.title')"
    class="h-[24rem] w-[32rem]"
    :class="phase === 'running' ? 'cursor-progress' : ''"
    :closable="phase !== 'running'"
    @close="emit('close')"
  >
    <!-- The window is a fixed frame: the body owns the overflow
         (slack when short, a scrollbar when the form spills) and the
         readout and footer never move. Rows that can outgrow the
         frame truncate or scroll inside it. -->
    <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
      <p v-if="scope" class="max-h-24 shrink-0 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 text-xs">{{ scope }}</p>
      <div class="flex shrink-0 flex-col gap-1">
        <p class="text-3xs font-semibold uppercase tracking-wide text-muted-foreground/60">
          {{ t('export.format') }}
        </p>
        <!-- No field label on the axis: the section title already
             names it, and the control keeps the form rows'
             control-column alignment. -->
        <UiFormField label="">
          <UiSegmented v-model="format" :options="formatOptions" wrap />
        </UiFormField>
        <div v-if="format === 'csv'" class="flex shrink-0 flex-col gap-1">
          <UiFormField :label="t('export.delimiter')">
            <UiSegmented v-model="delimiter" :options="delimiterOptions" />
          </UiFormField>
          <UiFormField :label="t('export.nullLiteral')">
            <UiSegmented v-model="nullLiteral" :options="nullOptions" />
          </UiFormField>
          <UiFormField :label="t('export.encoding')">
            <UiSegmented v-model="encoding" :options="encodingChoices" />
          </UiFormField>
          <UiFormField label="">
            <div class="flex flex-wrap gap-x-4 gap-y-1">
              <UiCheckbox v-model="header">{{ t('export.header') }}</UiCheckbox>
              <UiCheckbox v-model="bom" :disabled="encoding === 'gbk'">{{ t('export.bom') }}</UiCheckbox>
              <UiCheckbox v-model="formulaGuard">{{ t('export.formulaGuard') }}</UiCheckbox>
            </div>
          </UiFormField>
        </div>
        <div v-else-if="format === 'json'" class="flex shrink-0 flex-col gap-1">
          <UiFormField :label="t('export.records')">
            <UiSegmented v-model="records" :options="recordsOptions" />
          </UiFormField>
          <UiFormField label="">
            <UiCheckbox v-model="escapeNonAscii">{{ t('export.escapeNonAscii') }}</UiCheckbox>
          </UiFormField>
        </div>
        <div v-else-if="format === 'xlsx'" class="flex shrink-0 flex-col gap-1">
          <UiFormField :label="t('export.cellType')">
            <UiSegmented v-model="cellType" :options="cellTypeOptions" />
          </UiFormField>
        </div>
        <div v-else-if="format === 'sql'" class="flex shrink-0 flex-col gap-1">
          <UiFormField :label="t('export.insertVerb')">
            <UiSegmented v-model="insertVerb" :options="insertVerbOptions" />
          </UiFormField>
          <UiFormField :label="t('export.batchRows')">
            <div class="w-16">
              <UiInput v-model="batchRowsText" placeholder="100" />
            </div>
          </UiFormField>
          <UiFormField label="">
            <UiCheckbox v-model="ddl">{{ t('export.ddl') }}</UiCheckbox>
          </UiFormField>
        </div>
      </div>
    </div>

    <!-- The resident readout: the run's one line — exporting, the
         done readout, the failure — lives here through events; the
         form below never changes shape. -->
    <UiReadoutBar resident :entries="readoutEntries" />

    <div class="flex shrink-0 flex-col gap-2 px-4 pb-3 pt-1">
      <!-- The destination row holds through the run, locked. Both
           shells carry one path field; the desktop's picker swaps the
           directory and keeps the name, the browser's run hands the
           name to the download manager as the attachment name. -->
      <UiFileInput
        :path="pathText"
        full-path
        :disabled="phase === 'running'"
        :action-label="desktop ? t('export.change') : ''"
        @change="changeDir"
        @update:path="onPathInput"
      />
      <div class="flex shrink-0 justify-end gap-2">
        <UiButton
          v-if="phase === 'running'"
          variant="default"
          size="sm"
          :disabled="cancelInFlight"
          @click="stop"
        >
          <CircleStop class="size-3" />
          {{ t('export.stop') }}
        </UiButton>
        <template v-else>
          <UiButton variant="ghost" size="sm" @click="emit('close')">
            {{ t('export.cancel') }}
          </UiButton>
          <UiButton
            variant="primary"
            size="sm"
            :disabled="desktop ? !dir || !fileBase : !fileBase"
            @click="run"
          >
            {{ t('export.run') }}
          </UiButton>
        </template>
      </div>
    </div>
  </UiWindow>
</template>
