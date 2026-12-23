<script setup lang="ts">
/**
 * The selected field's rare attributes as a vertical form — the right
 * panel's tenant (the mirror grid retired with the batch that made the
 * main grid the common attributes' editor). Blocks appear by the row's
 * type family: numeric families earn the unsigned and auto-increment
 * blocks, the datetime family the on-update block, string families the
 * charset block, a generated column the read-only expression, every
 * row the invisibility toggle. The controls read and stage the draft
 * fields; the wire's plan channel renders the statements against the
 * current table.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UiCheckbox from '@/components/ui/UiCheckbox.vue'
import UiFormField from '@/components/ui/UiFormField.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import type { StructureDraftColumn } from '@/lib/structureDiff'
import { splitTypeText, unsignedInHead } from '@/lib/mysqlTypes'

const props = defineProps<{
  /** The selected draft row; null renders nothing (the strip's empty
   *  state is absence, not a shell). */
  row: StructureDraftColumn | null
  /** The current column — the untouched baseline the staged marks and
   *  the untouched-state fallbacks read against. */
  live: {
    type?: string
    charset?: string
    collation?: string
    extra?: string
  } | null
  disabled?: boolean
}>()

const emit = defineEmits<{
  /** One staged attribute: the field name plus the wire's state —
   *  'on'/'off' for the flags, the clause text for on-update, the
   *  charset (with optional ":collation") for the pair. */
  stage: [
    field: 'auto_increment' | 'invisible' | 'on_update' | 'charset' | 'unsigned',
    value: string,
  ]
}>()

const { t } = useI18n()

// --- family conditions -------------------------------------------------
// The sets mirror the server's own acceptance: AUTO_INCREMENT carries
// the integer families only (MySQL 8 rejects decimals), ON UPDATE the
// two timestamp-bearing families, a charset the character families
// (binary/blob kinds have no character set at all).

const INTEGER_FAMILIES = new Set(['tinyint', 'smallint', 'mediumint', 'int', 'integer', 'bigint'])
const DECIMAL_FAMILIES = new Set(['decimal', 'numeric', 'float', 'double', 'real'])
const DATETIME_FAMILIES = new Set(['datetime', 'timestamp'])
const STRING_FAMILIES = new Set([
  'char', 'varchar', 'tinytext', 'text', 'mediumtext', 'longtext', 'enum', 'set',
])

const parts = computed(() => splitTypeText(props.row?.type ?? ''))
const family = computed(() => parts.value.head.trim().split(/\s+/)[0]?.toLowerCase() ?? '')

const isInteger = computed(() => INTEGER_FAMILIES.has(family.value))
const isNumeric = computed(() => isInteger.value || DECIMAL_FAMILIES.has(family.value))
const isDatetime = computed(() => DATETIME_FAMILIES.has(family.value))
const isString = computed(() => STRING_FAMILIES.has(family.value))
const isGenerated = computed(() => (props.live?.extra ?? '').includes('GENERATED'))

/** The form paints for every row — a family with no conditional block
 *  still earns the invisibility line, so the strip never reads as a
 *  rendering failure; the empty family is a state, not an absence. */
const hasRow = computed(() => props.row !== null)

// --- values: the draft fields (always present — the draft stages the
// wire's states from the current column at load); 'none' stages the
// on-update clause off, switching on keeps an existing precision variant
// verbatim and stages the bare word from nothing ---

const autoIncrement = computed(() => props.row?.autoIncrement === 'on')

/** The unsigned modifier lives in the type head — the checkbox
 *  stages the recomposed type (the grid's old toggle column worked
 *  the same way). */
const unsigned = computed(() => unsignedInHead(parts.value.head))
const stagedUnsigned = computed(() => unsigned.value !== unsignedInHead(splitTypeText(props.live?.type ?? '').head))

const onUpdate = computed(() => props.row?.onUpdate ?? '')

/** The checkbox paints the clause's presence — the wire's 'none' (an
 *  explicit off) reads as off, like the empty string. */
const hasOnUpdate = computed(() => {
  const value = props.row?.onUpdate ?? ''
  return value !== '' && value !== 'none'
})

/** The current column's own clause — the switching-on checkbox restores
 *  a precision variant verbatim (the draft's 'none' sentinel does
 *  not keep it; the current column is its source). */
const currentOnUpdateClause = computed(() => {
  const live = props.live?.extra ?? ''
  const marker = live.indexOf('on update ')
  return marker >= 0 ? live.slice(marker + 'on update '.length).trim() : ''
})

/** The clause a switching-on checkbox stages: an existing precision
 *  variant keeps its own spelling, from nothing stages the bare
 *  word. */
function stageOnUpdate(): string {
  if (hasOnUpdate.value) return onUpdate.value
  return currentOnUpdateClause.value !== '' ? currentOnUpdateClause.value : 'CURRENT_TIMESTAMP'
}

const charsetOptions = computed(() =>
  [...new Set([props.live?.charset ?? '', 'utf8mb4', 'utf8mb3', 'latin1', 'ascii', 'binary'])]
    .filter(Boolean)
    .map((name) => ({ value: name, label: name })),
)
const charset = computed(() => props.row?.charset ?? props.live?.charset ?? '')

const collationOptions = computed(() => {
  const pool = [...new Set([props.live?.collation ?? '', `${charset.value}_general_ci`, `${charset.value}_bin`])]
  return pool.filter(Boolean).map((name) => ({ value: name, label: name }))
})
const collation = computed(() => props.row?.collation ?? props.live?.collation ?? '')

// A charset switch drops a collation the new charset cannot carry —
// the staged pair must stay server-consistent, so the collation
// resets to the new charset's first option.
function stageCharset(nextCharset: string): void {
  const carried = collation.value.startsWith(nextCharset + '_') || collation.value === `${nextCharset}_bin`
  emit('stage', 'charset', carried ? `${nextCharset}:${collation.value}` : nextCharset)
}

// --- staging marks: a visual pass over the lines whose staged value
// diverges from the current column's — the changed-cell tint's form-level sibling.
const stagedAutoIncrement = computed(
  () => (props.row?.autoIncrement === 'on') !== (props.live?.extra ?? '').includes('auto_increment'),
)
const stagedOnUpdate = computed(() => (props.row?.onUpdate ?? '') !== currentOnUpdateClause.value)
const stagedCharset = computed(
  () => (props.row?.charset ?? props.live?.charset ?? '') !== (props.live?.charset ?? ''),
)
const stagedCollation = computed(
  () => (props.row?.collation ?? props.live?.collation ?? '') !== (props.live?.collation ?? ''),
)
const stagedInvisible = computed(
  () => (props.row?.invisible === 'on') !== (props.live?.extra ?? '').includes('INVISIBLE'),
)
</script>

<template>
  <div v-if="row && hasRow" class="flex flex-col px-2 py-1.5">
    <!-- unsigned: the numeric families — the modifier lives in the
         type head, the checkbox stages the recomposed type -->
    <UiFormField
      v-if="isNumeric"
      :label="t('structure.attributes.unsigned')"
      :staged="stagedUnsigned"
      :disabled="disabled"
    >
      <UiCheckbox
        :disabled="disabled"
        :model-value="unsigned"
        @update:model-value="emit('stage', 'unsigned', $event ? 'on' : 'off')"
      />
    </UiFormField>

    <!-- auto increment: integer rows -->
    <UiFormField
      v-if="isInteger"
      :label="t('structure.attributes.autoIncrement')"
      :staged="stagedAutoIncrement"
      :disabled="disabled"
    >
      <UiCheckbox
        :disabled="disabled"
        :model-value="autoIncrement"
        @update:model-value="emit('stage', 'auto_increment', $event ? 'on' : 'off')"
      />
    </UiFormField>

    <!-- on update: the datetime family — a flag, not a choice: the
         clause's only value is one word (CURRENT_TIMESTAMP), so
         the checkbox stages it; switching on keeps an existing precision
         variant verbatim, from nothing stages the bare word -->
    <UiFormField
      v-if="isDatetime"
      :label="t('structure.attributes.onUpdate')"
      :staged="stagedOnUpdate"
      :disabled="disabled"
    >
      <UiCheckbox
        :disabled="disabled"
        :model-value="hasOnUpdate"
        @update:model-value="emit('stage', 'on_update', $event ? stageOnUpdate() : 'none')"
      />
    </UiFormField>

    <!-- charset: the string families; a switch drops a collation the
         new charset cannot carry -->
    <UiFormField
      v-if="isString"
      :label="t('structure.attributes.charset')"
      :staged="stagedCharset"
      :disabled="disabled"
    >
      <UiSelect
        :model-value="charset"
        :options="charsetOptions"
        :disabled="disabled"
        class="w-full"
        @update:model-value="stageCharset($event)"
      />
    </UiFormField>

    <!-- collation: its own row — the pair shares one wire field, so a
         collation stage is sent in the "charset:collation" form -->
    <UiFormField
      v-if="isString"
      :label="t('structure.attributes.collation')"
      :staged="stagedCollation"
      :disabled="disabled"
    >
      <UiSelect
        :model-value="collation"
        :options="collationOptions"
        :disabled="disabled"
        class="w-full"
        @update:model-value="emit('stage', 'charset', `${charset}:${$event}`)"
      />
    </UiFormField>

    <!-- generated expression: read-only, the server owns the text -->
    <UiFormField v-if="isGenerated" :label="t('structure.attributes.generated')">
      <code class="truncate rounded bg-muted/50 px-1.5 py-0.5 font-mono text-2xs text-foreground">
        (expr) · VIRTUAL
      </code>
      <span class="text-2xs text-muted-foreground">
        {{ t('structure.attributes.generatedReadonly') }}
      </span>
    </UiFormField>

    <!-- invisible: every row -->
    <UiFormField
      :label="t('structure.attributes.invisible')"
      :staged="stagedInvisible"
      :disabled="disabled"
    >
      <UiCheckbox
        :disabled="disabled"
        :model-value="props.row?.invisible !== 'off' && (props.row?.invisible === 'on' || (props.live?.extra ?? '').includes('INVISIBLE'))"
        @update:model-value="emit('stage', 'invisible', $event ? 'on' : 'off')"
      />
    </UiFormField>
  </div>
</template>
