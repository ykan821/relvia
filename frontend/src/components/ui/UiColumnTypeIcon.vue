<script setup lang="ts">
import { Binary, Braces, CalendarDays, Clock, Hash, ToggleLeft, Type } from 'lucide-vue-next'

defineProps<{ type: string }>()
</script>

<template>
  <span class="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
    <CalendarDays
      v-if="/^(date|datetime|timestamp|year)\b/i.test(type)"
      class="size-3.5 text-(--type-date)"
    />
    <Clock
      v-else-if="/^time\b/i.test(type)"
      class="size-3.5 text-(--type-date)"
    />
    <Hash
      v-else-if="/^(tinyint|smallint|mediumint|int|integer|bigint)\b/i.test(type)"
      class="size-3.5 text-(--type-number)"
    />
    <span
      v-else-if="/^(decimal|numeric|float|double|real)\b/i.test(type)"
      class="text-3xs font-semibold text-(--type-value)"
    >
      .12
    </span>
    <Type
      v-else-if="/^(char|varchar|tinytext|text|mediumtext|longtext|enum|set)\b/i.test(type)"
      class="size-3.5 text-(--type-text)"
    />
    <Braces
      v-else-if="/^json\b/i.test(type)"
      class="size-3.5 text-(--type-value)"
    />
    <Binary
      v-else-if="/^(bit|binary|varbinary|tinyblob|blob|mediumblob|longblob)\b/i.test(type)"
      class="size-3.5 text-muted-foreground"
    />
    <ToggleLeft
      v-else-if="/^bool(ean)?\b/i.test(type)"
      class="size-3.5 text-(--type-text)"
    />
  </span>
</template>
