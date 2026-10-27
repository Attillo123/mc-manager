<script setup lang="ts">
import { onMounted, ref } from 'vue'

import AppLayout from '../layouts/AppLayout.vue'
import { listServers, type ServerSummary } from '../services/api'

const servers = ref<ServerSummary[]>([])
const errorMessage = ref('')

const statusLabel: Record<string, string> = {
  '-1': '忙碌',
  '0': '已停止',
  '1': '停止中',
  '2': '启动中',
  '3': '运行中',
}

onMounted(async () => {
  try {
    servers.value = await listServers()
  } catch {
    errorMessage.value = '无法读取服务器列表，请确认已登录且后端可用。'
  }
})
</script>

<template>
  <AppLayout title="服务器">
    <div class="page-intro">
      <div>
        <p class="eyebrow">实例发现</p>
        <h2>服务器实例</h2>
        <p class="muted">实例来自已同步的 MCSManager daemon。</p>
      </div>
      <a class="secondary-button button-link" href="/nodes">管理节点</a>
    </div>
    <p v-if="errorMessage" class="form-error">{{ errorMessage }}</p>
    <div v-else-if="!servers.length" class="empty-state"><h3>还没有同步服务器</h3><p class="muted">到节点设置中测试连接并同步实例。</p></div>
    <div v-else class="table-scroll">
      <table class="data-table">
        <thead><tr><th>服务器</th><th>版本</th><th>状态</th><th>实例 ID</th><th>Daemon ID</th></tr></thead>
        <tbody>
          <tr v-for="server in servers" :key="server.id">
            <td class="server-name"><RouterLink class="table-link" :to="`/servers/${server.id}`">{{ server.name }}</RouterLink></td>
            <td :title="server.reported_version ? undefined : 'MCSManager 尚未上报 Minecraft 版本，请打开实例查看排查说明。'">{{ server.reported_version || '未识别' }}</td>
            <td><span :class="['server-status', { running: server.last_status === '3' }]">{{ statusLabel[server.last_status || ''] || server.last_status || '未知' }}</span></td>
            <td class="id-cell">{{ server.remote_instance_id }}</td>
            <td class="id-cell">{{ server.remote_daemon_id }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </AppLayout>
</template>

