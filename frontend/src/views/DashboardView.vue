<script setup lang="ts">
import { onMounted, ref } from 'vue'

import AppLayout from '../layouts/AppLayout.vue'
import { checkHealth } from '../services/api'

const health = ref('检查中')
const database = ref('检查中')

onMounted(async () => {
  try {
    const result = await checkHealth()
    health.value = result.status === 'ok' ? '正常' : '异常'
    database.value = result.database === 'ok' ? '正常' : '异常'
  } catch {
    health.value = '未连接'
    database.value = '未连接'
  }
})
</script>

<template>
  <AppLayout title="仪表盘">
    <div class="page-intro">
      <div>
        <p class="eyebrow">系统概览</p>
        <h2>准备连接你的服务器</h2>
        <p class="muted">阶段 0 已建立前后端、数据库和 MCSManager 适配层的基础边界。</p>
      </div>
      <a class="primary-button button-link" href="/nodes">添加 MCSManager 节点</a>
    </div>
    <div class="status-grid">
      <article class="status-card">
        <span class="status-label">后端 API</span>
        <strong>{{ health }}</strong>
        <small>FastAPI 健康检查</small>
      </article>
      <article class="status-card">
        <span class="status-label">数据库</span>
        <strong>{{ database }}</strong>
        <small>SQLite / PostgreSQL 配置</small>
      </article>
      <article class="status-card">
        <span class="status-label">目标版本</span>
        <strong>26.3</strong>
        <small>Java Edition</small>
      </article>
    </div>
    <section class="empty-state">
      <div class="empty-icon">+</div>
      <h3>还没有配置服务器</h3>
      <p class="muted">管理员添加 MCSManager 节点后，服务器实例会出现在这里。</p>
    </section>
  </AppLayout>
</template>
