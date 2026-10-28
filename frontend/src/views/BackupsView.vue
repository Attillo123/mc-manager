<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { isAxiosError } from 'axios'
import AppLayout from '../layouts/AppLayout.vue'
import ServerPicker from '../components/ServerPicker.vue'
import { useServerContext } from '../composables/useServerContext'
import { apiErrorMessage } from '../services/api'
import { createBackup, getBackup, getBackupCapability, getBackups, type BackupCapability, type BackupJob } from '../services/stage5'

const { servers, serverId, selectedServer, isAdmin, contextError, ready } = useServerContext()
const capability = ref<BackupCapability | null>(null)
const jobs = ref<BackupJob[]>([])
const directories = ref<string[]>([])
const loading = ref(false)
const sending = ref(false)
const error = ref('')
const notice = ref('')
let generation = 0
let timer: ReturnType<typeof setTimeout> | undefined
// Keep the same ID after an ambiguous HTTP result; retries cannot create a second archive.
const pendingRequest = ref<{ id: string; directories: string[] } | null>(null)
const labels = { queued: '等待执行', running: '备份中', succeeded: '已完成', failed: '失败', unknown: '结果未知' }
const active = computed(() => jobs.value.some(job => job.status === 'queued' || job.status === 'running'))
const canSubmit = computed(() => isAdmin.value && !!serverId.value && !!capability.value?.available && directories.value.length > 0 && directories.value.length <= 16 && !sending.value && !loading.value && !active.value)

function stopPolling() { clearTimeout(timer); timer = undefined }
function schedule(id: number, ticket: number) {
  stopPolling()
  if (ticket !== generation || !jobs.value.some(job => ['queued', 'running', 'unknown'].includes(job.status))) return
  timer = setTimeout(() => { void poll(id, ticket) }, 3000)
}
async function poll(id: number, ticket: number) {
  try {
    const pending = jobs.value.filter(job => ['queued', 'running', 'unknown'].includes(job.status))
    // Sequential requests avoid bursts on nodes with rate limits.
    for (const job of pending) {
      const result = await getBackup(id, job.id)
      if (ticket !== generation) return
      jobs.value = jobs.value.map(row => row.id === result.id ? result : row)
    }
    if (ticket === generation) {
      // Unknown operations need an explicit manual check; never poll them indefinitely.
      if (active.value) schedule(id, ticket)
    }
  } catch (failure) {
    if (ticket === generation) error.value = `状态刷新失败：${apiErrorMessage(failure)} 可手动刷新任务；不会重新发送备份。`
  }
}
async function refresh() {
  const id = serverId.value
  const ticket = ++generation
  stopPolling()
  error.value = ''
  if (!id) { loading.value = false; return }
  loading.value = true
  const results = await Promise.allSettled([getBackupCapability(id), getBackups(id)])
  if (ticket !== generation) return
  const [cap, history] = results
  if (cap.status === 'fulfilled') {
    capability.value = cap.value
    directories.value = directories.value.filter(name => cap.value.directories.includes(name))
    if (!directories.value.length && cap.value.suggested_directory) directories.value = [cap.value.suggested_directory]
  } else { capability.value = null; error.value = apiErrorMessage(cap.reason) }
  if (history.status === 'fulfilled') {
    jobs.value = history.value
    if (pendingRequest.value && jobs.value.some(job => job.id === pendingRequest.value?.id)) pendingRequest.value = null
  } else { error.value = [error.value, apiErrorMessage(history.reason)].filter(Boolean).join('；') }
  loading.value = false
  if (history.status === 'fulfilled') schedule(id, ticket)
}
watch(serverId, () => {
  ++generation
  stopPolling()
  jobs.value = []
  capability.value = null
  directories.value = []
  pendingRequest.value = null
  notice.value = ''
  void refresh()
})
onUnmounted(() => { ++generation; stopPolling() })

async function submit() {
  const id = serverId.value
  if (!canSubmit.value || !id) return
  const selected = pendingRequest.value?.directories ?? [...directories.value].sort()
  if (!window.confirm(`确认备份“${selectedServer.value?.name}”？\n文件夹：${selected.join('、')}\n归档保存在远端实例根目录，备份期间请保持服务器停止。`)) return
  const ticket = generation
  // randomUUID requires a secure context; getRandomValues also works on HTTP LAN deployments.
  if (!pendingRequest.value) {
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    bytes[6] = (bytes[6]! & 15) | 64
    bytes[8] = (bytes[8]! & 63) | 128
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
    const requestId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    pendingRequest.value = { id: requestId, directories: selected }
  }
  sending.value = true
  error.value = ''
  notice.value = ''
  try {
    const result = await createBackup(id, pendingRequest.value.id, selected)
    if (ticket !== generation) return
    jobs.value = [result, ...jobs.value.filter(job => job.id !== result.id)]
    pendingRequest.value = null
    notice.value = result.message
    schedule(id, ticket)
  } catch (failure) {
    if (ticket === generation) {
      const status = isAxiosError(failure) ? failure.response?.status : undefined
      if (status && status >= 400 && status < 500) pendingRequest.value = null
      error.value = `${apiErrorMessage(failure)}${pendingRequest.value ? ' 请先刷新任务列表核对；再次提交会沿用同一请求 ID。' : ''}`
    }
  } finally { sending.value = false }
}
</script>

<template>
  <AppLayout title="世界备份">
    <div class="page-intro"><div><p class="eyebrow">世界文件</p><h2>备份</h2><p class="muted">选择世界文件夹，通过 MCSManager 生成 ZIP 归档。</p></div></div>
    <div class="management-toolbar">
      <ServerPicker v-model="serverId" :servers="servers" :disabled="sending" />
      <button class="secondary-button" :disabled="!serverId || loading || sending" @click="refresh">{{ loading ? '正在读取…' : '刷新能力和任务' }}</button>
    </div>
    <p v-if="contextError || error" class="form-error detail-notice" role="alert">{{ contextError || error }}</p>
    <p v-if="notice" class="notice-banner" role="status">{{ notice }}</p>
    <p v-if="ready && !isAdmin" class="muted">当前账号为只读用户，可以查看备份能力和任务。</p>
    <p v-if="capability" :class="capability.available ? 'notice-banner' : 'remote-warning'">{{ capability.message }}</p>
    <form v-if="isAdmin && capability?.directories.length" class="form-panel management-form" @submit.prevent="submit">
      <h3>选择世界文件夹</h3>
      <fieldset class="form-fields backup-directories" :disabled="sending || active || !!pendingRequest">
        <label v-for="name in capability.directories" :key="name" class="checkbox-label"><input v-model="directories" type="checkbox" :value="name" />{{ name }}</label>
      </fieldset>
      <p class="field-help">请勾选实际世界目录；使用独立维度目录的核心需同时勾选相关目录。归档只包含所选文件夹，不包含根目录配置和服务端程序。</p>
      <p class="field-help">请先停止服务器。备份期间，本面板会阻止启动和重启；请同时避免从 MCSManager 或其他入口启动。</p>
      <button class="primary-button" :disabled="!canSubmit">{{ sending ? '正在提交…' : pendingRequest ? '核对后重试原请求' : '创建备份' }}</button>
    </form>
    <section class="detail-section">
      <h3>最近备份任务</h3>
      <p v-if="!jobs.length" class="muted">{{ loading ? '正在读取任务…' : '暂无本面板发起的备份任务。' }}</p>
      <ul class="backup-jobs">
        <li v-for="job in jobs" :key="job.id" class="detail-card">
          <div class="action-bar"><strong>{{ labels[job.status] || job.status }}</strong><time>{{ new Date(job.created_at).toLocaleString() }}</time></div>
          <p class="backup-path">{{ job.archive }}</p>
          <p>目录：{{ job.directories.join('、') }}</p>
          <p :class="job.status === 'failed' || job.status === 'unknown' ? 'form-error' : 'muted'">{{ job.message }}</p>
        </li>
      </ul>
      <p class="field-help">可在 MCSManager 文件管理中检查或下载归档。结果未知的任务不能视为有效备份；检查文件完整性后再决定是否重做。</p>
    </section>
  </AppLayout>
</template>
