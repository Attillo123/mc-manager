<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import AppIcon from '../components/AppIcon.vue'
import { getCurrentUser, logout, type AuthUser } from '../services/api'

defineProps<{ title: string }>()

const router = useRouter()
const route = useRoute()
const menuOpen = ref(false)
const user = ref<AuthUser | null>(null)
const navigation = [
  { label: '总览', items: [
    { title: '仪表盘', path: '/dashboard', icon: 'dashboard', context: false },
    { title: '服务器', path: '/servers', icon: 'server', context: false },
  ] },
  { label: '服务器管理', items: [
    { title: '玩家', path: '/players', icon: 'players', context: true },
    { title: '管理工具', path: '/tools', icon: 'tools', context: true },
    { title: '世界规则', path: '/gamerules', icon: 'rules', context: true },
    { title: '白名单', path: '/whitelist', icon: 'shield', context: true },
    { title: '备份', path: '/backups', icon: 'backup', context: true },
  ] },
  { label: '资源与设置', items: [
    { title: '物品图鉴 / Buff', path: '/catalog', icon: 'catalog', context: true },
    { title: '节点设置', path: '/nodes', icon: 'nodes', context: false },
  ] },
]
const serverQuery = computed(() => {
  const id = route.query.server || route.params.id
  return typeof id === 'string' ? { server: id } : {}
})

function destination(path: string, withContext: boolean) {
  return { path, query: withContext ? serverQuery.value : {} }
}

watch(() => route.fullPath, () => { menuOpen.value = false })

onMounted(async () => {
  try { user.value = await getCurrentUser() } catch { user.value = null }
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
    <button v-if="menuOpen" class="sidebar-backdrop" aria-label="关闭导航" @click="menuOpen = false" />
    <aside class="sidebar" :class="{ open: menuOpen }">
      <RouterLink class="brand" to="/dashboard" aria-label="MC Manager 仪表盘">
        <span class="brand-mark" aria-hidden="true"><i /><i /><i /><i /><i /></span>
        <span class="brand-name">MC Manager<small>JAVA EDITION</small></span>
      </RouterLink>
      <nav class="navigation" aria-label="主导航">
        <div v-for="group in navigation" :key="group.label" class="navigation-group">
          <p class="navigation-label">{{ group.label }}</p>
          <RouterLink
            v-for="item in group.items"
            :key="item.path"
            class="navigation-link"
            active-class="active"
            :to="destination(item.path, item.context)"
          >
            <AppIcon :name="item.icon" :size="19" />
            <span>{{ item.title }}</span>
          </RouterLink>
        </div>
      </nav>
      <div class="sidebar-footer">
        <div class="user-avatar" aria-hidden="true">{{ (user?.username || 'M').slice(0, 1).toUpperCase() }}</div>
        <div class="user-summary"><strong>{{ user?.username || '管理用户' }}</strong><span>{{ user?.role === 'viewer' ? '只读账号' : '管理员' }}</span></div>
        <button class="icon-button" type="button" title="退出登录" aria-label="退出登录" @click="handleLogout"><AppIcon name="logout" :size="18" /></button>
      </div>
    </aside>
    <main class="main-content">
      <header class="topbar">
        <div class="topbar-title">
          <button class="icon-button menu-toggle" type="button" aria-label="打开导航" :aria-expanded="menuOpen" @click="menuOpen = true"><AppIcon name="menu" /></button>
          <div><p class="topbar-context">MC MANAGER <span>/</span> 控制台</p><h1>{{ title }}</h1></div>
        </div>
        <div class="system-indicator"><span class="status-dot"></span><span>管理控制台</span><span class="version-tag">26.3</span></div>
      </header>
      <section class="page-content">
        <slot />
      </section>
    </main>
  </div>
</template>
