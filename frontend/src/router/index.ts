import { createRouter, createWebHistory } from 'vue-router'

import LoginView from '../views/LoginView.vue'
import DashboardView from '../views/DashboardView.vue'
import NodesView from '../views/NodesView.vue'
import ServersView from '../views/ServersView.vue'
import ServerDetailView from '../views/ServerDetailView.vue'
import { getCurrentUser } from '../services/api'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', redirect: '/dashboard' },
    { path: '/login', component: LoginView },
    { path: '/dashboard', component: DashboardView, meta: { requiresAuth: true } },
    { path: '/nodes', component: NodesView, meta: { requiresAuth: true } },
    { path: '/servers', component: ServersView, meta: { requiresAuth: true } },
    { path: '/servers/:id', component: ServerDetailView, meta: { requiresAuth: true } },
  ],
})

router.beforeEach(async (to) => {
  if (to.path === '/login') {
    try {
      await getCurrentUser()
      return '/dashboard'
    } catch {
      return true
    }
  }

  if (!to.meta.requiresAuth) return true
  try {
    await getCurrentUser()
    return true
  } catch {
    return { path: '/login', query: { redirect: to.fullPath } }
  }
})

export default router
