<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import AppIcon from '../components/AppIcon.vue'
import AppLayout from '../layouts/AppLayout.vue'
import { checkHealth, listNodes, listServers, type NodeSummary, type ServerSummary } from '../services/api'

const health = ref('检查中')
const database = ref('检查中')
const nodes = ref<NodeSummary[]>([])
const servers = ref<ServerSummary[]>([])
const loading = ref(true)
const nodesLoaded = ref(false)
const serversLoaded = ref(false)
const runningCount = computed(() => servers.value.filter(server => server.last_status === '3').length)
const connectedNodes = computed(() => nodes.value.filter(node => node.last_test_status === 'success').length)

onMounted(async () => {
  const [healthResult, nodeResult, serverResult] = await Promise.allSettled([checkHealth(), listNodes(), listServers()])
  if (healthResult.status === 'fulfilled') {
    health.value = healthResult.value.status === 'ok' ? '正常' : '异常'
    database.value = healthResult.value.database === 'ok' ? '正常' : '异常'
  } else {
    health.value = '未连接'
    database.value = '未连接'
  }
  if (nodeResult.status === 'fulfilled') {
    nodes.value = nodeResult.value
    nodesLoaded.value = true
  }
  if (serverResult.status === 'fulfilled') {
    servers.value = serverResult.value
    serversLoaded.value = true
  }
  loading.value = false
})
</script>

<template>
  <AppLayout title="仪表盘">
    <section class="dashboard-hero">
      <div>
        <p class="eyebrow">MINECRAFT 管理概览</p>
        <h2>{{ loading ? '正在读取管理概况' : servers.length ? `${runningCount} 个服务器正在运行` : '开始管理你的 Minecraft 服务器' }}</h2>
        <p class="muted">{{ servers.length ? `已同步 ${servers.length} 个实例，玩家、世界规则和备份都可以在这里管理。` : '连接 MCSManager 节点并同步实例，即可集中管理你的服务器。' }}</p>
      </div>
      <RouterLink class="primary-button button-link" to="/nodes">{{ nodes.length ? '管理 MCSManager 节点' : '添加 MCSManager 节点' }}</RouterLink>
    </section>
    <div class="overview-grid">
      <article class="status-card">
        <span class="status-label">服务器实例</span>
        <strong>{{ serversLoaded ? servers.length : '—' }}</strong>
        <small>从 MCSManager 同步</small>
      </article>
      <article class="status-card">
        <span class="status-label">运行中的实例</span>
        <strong>{{ serversLoaded ? runningCount : '—' }}</strong>
        <small>基于最近一次实例状态</small>
      </article>
      <article class="status-card">
        <span class="status-label">已连接节点</span>
        <strong>{{ nodesLoaded ? `${connectedNodes} / ${nodes.length}` : '—' }}</strong>
        <small>通过最近一次连接测试</small>
      </article>
      <article class="status-card" :class="{ healthy: health === '正常' }">
        <span class="status-label">后端 API</span>
        <strong>{{ health }}</strong>
        <small>数据库：{{ database }}</small>
      </article>
    </div>
    <p v-if="!loading && (!serversLoaded || !nodesLoaded)" class="remote-warning">部分概况暂时无法读取，请检查后端连接后刷新页面。</p>
    <div class="overview-lower">
      <section class="overview-panel">
        <p class="eyebrow">快捷入口</p>
        <h3>服务器管理</h3>
        <p class="muted">查看实例状态，或进入具体实例的管理页面。</p>
        <div class="quick-links">
          <RouterLink class="quick-link" to="/servers"><span>浏览服务器实例</span><AppIcon name="arrow" :size="16" /></RouterLink>
          <RouterLink class="quick-link" :to="servers[0] ? { path: '/players', query: { server: String(servers[0].id) } } : '/nodes'"><span>{{ servers[0] ? '管理在线玩家' : '同步第一个服务器' }}</span><AppIcon name="arrow" :size="16" /></RouterLink>
          <RouterLink class="quick-link" :to="servers[0] ? { path: '/backups', query: { server: String(servers[0].id) } } : '/nodes'"><span>世界文件备份</span><AppIcon name="arrow" :size="16" /></RouterLink>
        </div>
      </section>
      <section class="overview-panel">
        <p class="eyebrow">版本资源</p>
        <h3>Minecraft Java Edition</h3>
        <p class="muted">物品、方块与 Buff 图鉴按服务器的实际版本加载。当前内置 26.3 版本资源。</p>
        <div class="quick-links">
          <RouterLink class="quick-link" :to="servers[0] ? { path: '/catalog', query: { server: String(servers[0].id) } } : '/catalog'"><span>打开版本图鉴</span><AppIcon name="arrow" :size="16" /></RouterLink>
          <RouterLink class="quick-link" :to="servers[0] ? { path: '/tools', query: { server: String(servers[0].id) } } : '/tools'"><span>使用管理工具</span><AppIcon name="arrow" :size="16" /></RouterLink>
        </div>
      </section>
    </div>
    <section v-if="!loading && serversLoaded && !servers.length" class="empty-state">
      <div class="empty-icon">+</div>
      <h3>还没有同步服务器</h3>
      <p class="muted">管理员添加 MCSManager 节点后，服务器实例会出现在这里。</p>
    </section>
  </AppLayout>
</template>
