<script setup lang="ts">
import { computed } from 'vue'
import type { ServerSummary } from '../services/api'
import AppSelect from './AppSelect.vue'
const props = defineProps<{ servers: ServerSummary[]; disabled?: boolean }>()
const model = defineModel<number | null>({ required: true })
const selected = computed(() => props.servers.find(server => server.id === model.value))
const status = computed(() => selected.value?.last_status === '3' ? '运行中' : selected.value?.last_status === '0' ? '已停止' : '状态未知')
const options = computed(() => props.servers.length
  ? props.servers.map(server => ({ value: server.id, label: `${server.name} · ${server.reported_version || '版本未识别'}` }))
  : [{ value: null, label: '暂无服务器，请先在节点设置中同步' }])
</script>

<template>
  <div class="server-picker">
    <label for="server-picker-select">目标服务器</label>
    <div class="server-select-control">
      <span class="server-select-icon" aria-hidden="true">▦</span>
      <AppSelect id="server-picker-select" v-model="model" class="server-picker-select" :options="options" :disabled="disabled || !servers.length" aria-label="目标服务器" />
    </div>
    <span v-if="selected" class="server-picker-meta"><span :class="['status-dot', { online: selected.last_status === '3' }]"></span>{{ status }}<span class="meta-divider">/</span>实例 #{{ selected.id }}</span>
  </div>
</template>
