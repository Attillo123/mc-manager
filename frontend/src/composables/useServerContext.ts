import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { apiErrorMessage, getCurrentUser, listServers, type AuthUser, type ServerSummary } from '../services/api'

export function useServerContext() {
  const route = useRoute()
  const router = useRouter()
  const user = ref<AuthUser | null>(null)
  const servers = ref<ServerSummary[]>([])
  const serverId = ref<number | null>(null)
  const contextError = ref('')
  const ready = ref(false)
  const isAdmin = computed(() => user.value?.role === 'admin')
  const selectedServer = computed(() => servers.value.find(server => server.id === serverId.value))

  function fromRoute() {
    const candidate = Number(route.query.server)
    serverId.value = servers.value.some(server => server.id === candidate) ? candidate : servers.value[0]?.id ?? null
  }

  watch(() => route.query.server, fromRoute)
  watch(serverId, id => {
    if (id !== null && String(id) !== route.query.server) void router.replace({ query: { ...route.query, server: String(id) } })
  })
  onMounted(async () => {
    try {
      const [current, available] = await Promise.all([getCurrentUser(), listServers()])
      user.value = current
      servers.value = available
      fromRoute()
    } catch (error) {
      contextError.value = apiErrorMessage(error)
    } finally {
      ready.value = true
    }
  })
  return { user, servers, serverId, isAdmin, selectedServer, contextError, ready }
}
