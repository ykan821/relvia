<script setup lang="ts">
import { Binary, Braces, CalendarDays, Clock, Hash, ToggleLeft, Type } from 'lucide-vue-next'

defineProps<{ type: string }>()
</script>

<template>
  <span class="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
    <CalendarDays
      v-if="/^(date|datetime|timestamp|year)\b/i.test(type)"
      class="size-3.5 text-(--icon-db)"
    />
    <Clock
      v-else-if="/^time\b/i.test(type)"
      class="size-3.5 text-(--icon-db)"
    />
    <Hash
      v-else-if="/^(tinyint|smallint|mediumint|int|integer|bigint)\b/i.test(type)"
      class="size-3.5 text-primary"
    />
    <span
      v-else-if="/^(decimal|numeric|float|double|real)\b/i.test(type)"
      class="text-3xs font-semibold text-(--icon-view)"
    >
      .12
    </span>
    <Type
      v-else-if="/^(char|varchar|tinytext|text|mediumtext|longtext|enum|set)\b/i.test(type)"
      class="size-3.5 text-(--icon-table)"
    />
    <Braces
      v-else-if="/^json\b/i.test(type)"
      class="size-3.5 text-(--icon-view)"
    />
    <Binary
      v-else-if="/^(bit|binary|varbinary|tinyblob|blob|mediumblob|longblob)\b/i.test(type)"
      class="size-3.5 text-muted-foreground"
    />
    <ToggleLeft
      v-else-if="/^bool(ean)?\b/i.test(type)"
      class="size-3.5 text-(--icon-table)"
    />
  </span>
</template>
