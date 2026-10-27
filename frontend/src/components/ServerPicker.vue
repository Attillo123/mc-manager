<script setup lang="ts">
import type { ServerSummary } from '../services/api'
defineProps<{ servers: ServerSummary[]; disabled?: boolean }>()
const model = defineModel<number | null>({ required: true })
</script>

<template>
  <label class="server-picker">目标服务器
    <select v-model="model" :disabled="disabled || !servers.length">
      <option v-if="!servers.length" :value="null">暂无服务器，请先在节点设置中同步</option>
      <option v-for="server in servers" :key="server.id" :value="server.id">{{ server.name }} · #{{ server.id }}</option>
    </select>
  </label>
</template>
