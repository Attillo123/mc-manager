<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import AppLayout from '../layouts/AppLayout.vue'
import { apiErrorMessage, getCurrentUser, getServer, runServerAction, type AuthUser, type ServerDetail } from '../services/api'

const route = useRoute()
const router = useRouter()
const server = ref<ServerDetail | null>(null)
const user = ref<AuthUser | null>(null)
const errorMessage = ref('')
const noticeMessage = ref('')
const isLoading = ref(true)
const activeAction = ref<string | null>(null)

const statusLabel: Record<string, string> = {
  '-1': '忙碌',
  '0': '已停止',
  '1': '停止中',
  '2': '启动中',
  '3': '运行中',
}

const serverId = Number(route.params.id)

function statusText(status: string | null | undefined): string {
  return statusLabel[status || ''] || status || '未知'
}

function formatPlayers(value: number | null, max: number | null): string {
  if (value === null || value < 0) return '不可用'
  return max !== null && max >= 0 ? `${value} / ${max}` : String(value)
}

function formatBytes(value: number | null): string {
  if (value === null || value < 0) return '不可用'
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

async function loadServer(): Promise<void> {
  if (!Number.isInteger(serverId) || serverId < 1) {
    errorMessage.value = '服务器标识无效。'
    isLoading.value = false
    return
  }
  isLoading.value = true
  errorMessage.value = ''
  try {
    server.value = await getServer(serverId)
  } catch (error: unknown) {
    errorMessage.value = `无法读取服务器详情：${apiErrorMessage(error)}`
  } finally {
    isLoading.value = false
  }
}

async function perform(action: 'start' | 'stop' | 'restart' | 'save'): Promise<void> {
  if (!server.value || user.value?.role !== 'admin') return
  const labels = { start: '启动', stop: '停止', restart: '重启', save: '保存' }
  if (!window.confirm(`确定要${labels[action]}“${server.value.name}”吗？`)) return
  activeAction.value = action
  errorMessage.value = ''
  noticeMessage.value = ''
  try {
    const result = await runServerAction(serverId, action)
    noticeMessage.value = result.message
    server.value = result.server
  } catch (error: unknown) {
    const detail = (error as { response?: { data?: { detail?: { message?: string } } } }).response?.data?.detail?.message
    errorMessage.value = detail || `${labels[action]}请求失败，请检查节点连接和管理员权限。`
    await loadServer()
  } finally {
    activeAction.value = null
  }
}

onMounted(async () => {
  try {
    user.value = await getCurrentUser()
  } catch {
    await router.push({ path: '/login', query: { redirect: route.fullPath } })
    return
  }
  await loadServer()
})
</script>

<template>
  <AppLayout title="服务器详情">
    <div class="page-intro">
      <div>
        <p class="eyebrow">服务器仪表盘</p>
        <h2>{{ server?.name || '服务器详情' }}</h2>
        <p class="muted">{{ server?.node_name || '正在读取节点信息' }}</p>
      </div>
      <div class="detail-toolbar">
        <RouterLink class="secondary-button button-link" :to="{ path: '/players', query: { server: serverId } }">玩家管理</RouterLink>
        <RouterLink class="secondary-button button-link" :to="{ path: '/tools', query: { server: serverId } }">管理工具</RouterLink>
        <RouterLink class="secondary-button button-link" :to="{ path: '/gamerules', query: { server: serverId } }">世界规则</RouterLink>
        <RouterLink class="secondary-button button-link" :to="{ path: '/whitelist', query: { server: serverId } }">白名单</RouterLink>
        <RouterLink class="secondary-button button-link" :to="{ path: '/backups', query: { server: serverId } }">备份</RouterLink>
        <RouterLink class="secondary-button button-link" to="/servers">返回列表</RouterLink>
        <button class="secondary-button" type="button" :disabled="isLoading" @click="loadServer">刷新状态</button>
      </div>
    </div>

    <p v-if="errorMessage" class="form-error detail-notice">{{ errorMessage }}</p>
    <p v-if="noticeMessage" class="notice-banner">{{ noticeMessage }}</p>
    <div v-if="isLoading && !server" class="empty-state"><p class="muted">正在读取服务器状态…</p></div>
    <div v-else-if="server" class="server-detail-content">
      <div v-if="server.remote_error_message" class="remote-warning">
        远端状态暂时不可用：{{ server.remote_error_message }}。页面保留最近一次已知状态，刷新或恢复节点后会自动更新。
      </div>

      <dl class="detail-grid">
        <div class="detail-card">
          <dt>运行状态</dt>
          <dd><span :class="['status-pill', { running: server.remote_status === '3' || server.last_status === '3' }]">{{ statusText(server.remote_status || server.last_status) }}</span></dd>
        </div>
        <div class="detail-card"><dt>Minecraft 版本</dt><dd>{{ server.reported_version || '未识别' }}</dd></div>
        <div class="detail-card"><dt>在线玩家</dt><dd>{{ formatPlayers(server.current_players, server.max_players) }}</dd></div>
        <div class="detail-card"><dt>磁盘占用</dt><dd>{{ formatBytes(server.disk_usage) }}</dd></div>
      </dl>

      <p v-if="!server.reported_version && !server.remote_error_message" class="muted">
        MCSManager 尚未返回 Minecraft 版本。请确认服务器已完成启动，并在 MCSManager 中检查实例的 Minecraft Ping 查询配置。Docker 部署时，查询地址和游戏端口须能从 Daemon 所在环境访问。
      </p>

      <section class="detail-section">
        <h3>生命周期操作</h3>
        <div v-if="user?.role === 'admin'" class="action-bar">
          <button class="primary-button" type="button" :disabled="activeAction !== null" @click="perform('start')">{{ activeAction === 'start' ? '发送中…' : '启动' }}</button>
          <button class="secondary-button danger-button" type="button" :disabled="activeAction !== null" @click="perform('stop')">{{ activeAction === 'stop' ? '发送中…' : '停止' }}</button>
          <button class="secondary-button" type="button" :disabled="activeAction !== null" @click="perform('restart')">{{ activeAction === 'restart' ? '发送中…' : '重启' }}</button>
          <button class="secondary-button" type="button" :disabled="activeAction !== null" @click="perform('save')">{{ activeAction === 'save' ? '发送中…' : '保存世界' }}</button>
        </div>
        <p v-else class="muted">当前账号为只读用户，只能查看状态。</p>
      </section>

      <section class="detail-section">
        <h3>实例信息</h3>
        <div class="detail-meta">
          <span>所属节点：<strong>{{ server.node_name }}</strong></span>
          <span>实例类型：<strong>{{ server.instance_type || '未识别' }}</strong></span>
          <span>Daemon ID：<strong>{{ server.remote_daemon_id }}</strong></span>
          <span>Instance ID：<strong>{{ server.remote_instance_id }}</strong></span>
        </div>
      </section>
    </div>
  </AppLayout>
</template>
