<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { logout } from '../services/api'

defineProps<{ title: string }>()

const router = useRouter()
const route = useRoute()
const serverQuery = computed(() => {
  const id = route.query.server || route.params.id
  return typeof id === 'string' ? { server: id } : {}
})

async function handleLogout(): Promise<void> {
  try {
    await logout()
  } finally {
    await router.push('/login')
  }
}
</script>

<template>
  <div class="app-shell">
    <aside class="sidebar">
      <div class="brand">MC Manager</div>
      <nav class="navigation" aria-label="主导航">
        <RouterLink class="navigation-link" active-class="active" to="/dashboard">仪表盘</RouterLink>
        <RouterLink class="navigation-link" active-class="active" to="/servers">服务器</RouterLink>
        <RouterLink class="navigation-link" active-class="active" :to="{ path: '/players', query: serverQuery }">玩家</RouterLink>
        <RouterLink class="navigation-link" active-class="active" :to="{ path: '/tools', query: serverQuery }">管理工具</RouterLink>
        <RouterLink class="navigation-link" active-class="active" :to="{ path: '/gamerules', query: serverQuery }">世界规则</RouterLink>
        <RouterLink class="navigation-link" active-class="active" :to="{ path: '/whitelist', query: serverQuery }">白名单</RouterLink>
        <RouterLink class="navigation-link" active-class="active" :to="{ path: '/backups', query: serverQuery }">备份</RouterLink>
        <RouterLink class="navigation-link" active-class="active" :to="{ path: '/catalog', query: serverQuery }">物品图鉴 / Buff</RouterLink>
        <RouterLink class="navigation-link" active-class="active" to="/nodes">节点设置</RouterLink>
      </nav>
      <div class="sidebar-footer">MC Manager · Java Edition</div>
    </aside>
    <main class="main-content">
      <header class="topbar">
        <div>
          <p class="eyebrow">服务器管理面板</p>
          <h1>{{ title }}</h1>
        </div>
        <button class="secondary-button" type="button" @click="handleLogout">退出登录</button>
      </header>
      <section class="page-content">
        <slot />
      </section>
    </main>
  </div>
</template>
