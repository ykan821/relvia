<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useWorkspaceStore } from '@/stores/workspace'

const props = defineProps<{ ids: string[] }>()
const workspace = useWorkspaceStore()
const { t } = useI18n()

const dirty = computed(() => props.ids.some((id) => workspace.tabStatus[id]?.pending))
const busy = computed(() => props.ids.some((id) => workspace.tabStatus[id]?.busy))
</script>

<template>
  <div v-if="dirty || busy" class="space-y-1 text-xs">
    <p v-if="dirty">{{ t('workspace.closeConfirmBodyEdits') }}</p>
    <p v-if="busy">{{ t('workspace.closeConfirmBodyBusy') }}</p>
  </div>
</template>
