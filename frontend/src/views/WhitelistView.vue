<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import AppLayout from '../layouts/AppLayout.vue'
import ServerPicker from '../components/ServerPicker.vue'
import { useServerContext } from '../composables/useServerContext'
import { apiErrorMessage } from '../services/api'
import { changeWhitelist, getWhitelist, type WhitelistSnapshot } from '../services/stage5'

const { servers, serverId, selectedServer, isAdmin, contextError, ready } = useServerContext()
const snapshot = ref<WhitelistSnapshot | null>(null)
const loading = ref(false)
const sending = ref(false)
const player = ref('')
const error = ref('')
const notice = ref('')
const validPlayer = computed(() => /^[A-Za-z0-9_]{3,16}$/.test(player.value))
let generation = 0
async function refresh() {
  const id = serverId.value
  const ticket = ++generation
  snapshot.value = null
  error.value = ''
  if (!id) { loading.value = false; return }
  loading.value = true
  try {
    const result = await getWhitelist(id)
    if (ticket === generation) snapshot.value = result
  } catch (failure) {
    if (ticket === generation) error.value = apiErrorMessage(failure)
  } finally { if (ticket === generation) loading.value = false }
}
watch(serverId, () => { player.value = ''; notice.value = ''; void refresh() })
onUnmounted(() => { ++generation })

async function perform(action: 'on' | 'off' | 'reload' | 'add' | 'remove', name = '') {
  const id = serverId.value
  if (!isAdmin.value || !id || sending.value || loading.value) return
  if ((action === 'add' || action === 'remove') && !/^[A-Za-z0-9_]{3,16}$/.test(name)) return
  const labels = { on: '开启白名单', off: '关闭白名单', reload: '重新加载白名单文件', add: `添加成员 ${name}`, remove: `移除成员 ${name}` }
  if (!window.confirm(`确认在“${selectedServer.value?.name}”${labels[action]}？`)) return
  const context = generation
  sending.value = true
  error.value = ''
  notice.value = ''
  try {
    const result = await changeWhitelist(id, action, name)
    if (context === generation) { notice.value = result.message; snapshot.value = null }
  } catch (failure) {
    if (context === generation) error.value = apiErrorMessage(failure)
  } finally { sending.value = false }
}
</script>

<template>
  <AppLayout title="白名单管理">
    <div class="page-intro"><div><p class="eyebrow">访问控制</p><h2>白名单</h2><p class="muted">管理白名单开关与成员。</p></div></div>
    <div class="management-toolbar">
      <ServerPicker v-model="serverId" :servers="servers" :disabled="sending" />
      <button class="secondary-button" :disabled="!serverId || loading || sending" @click="refresh">{{ loading ? '正在读取…' : '刷新白名单' }}</button>
    </div>
    <p v-if="contextError || error" class="form-error detail-notice" role="alert">{{ contextError || error }}</p>
    <p v-if="notice" class="notice-banner" role="status">{{ notice }}</p>
    <p v-if="ready && !isAdmin" class="muted">当前账号为只读用户，可以查看白名单。</p>
    <section class="detail-section">
      <h3>白名单配置：{{ snapshot?.enabled === true ? '开启' : snapshot?.enabled === false ? '关闭' : '未知' }}</h3>
      <p class="field-help">开关读取服务器保存的配置；手动编辑配置文件后，运行中的设置可能与文件不同。</p>
      <p v-if="snapshot?.message" class="muted">{{ snapshot.message }}</p>
      <div v-if="isAdmin" class="action-bar">
        <button class="primary-button" :disabled="!serverId || sending || loading" @click="perform('on')">开启白名单</button>
        <button class="secondary-button danger-button" :disabled="!serverId || sending || loading" @click="perform('off')">关闭白名单</button>
        <button class="secondary-button" :disabled="!serverId || sending || loading" @click="perform('reload')">重新加载白名单文件</button>
      </div>
    </section>
    <section class="detail-section">
      <h3>白名单成员</h3>
      <p v-if="!snapshot?.members_refreshed" class="muted">成员名单暂不可用，请刷新查看。</p>
      <p v-else-if="!snapshot.players.length" class="muted">本次读取的白名单为空。</p>
      <ul v-if="snapshot?.members_refreshed" class="player-list">
        <li v-for="name in snapshot.players" :key="name"><strong>{{ name }}</strong><button v-if="isAdmin" class="secondary-button danger-button" :disabled="sending || loading" @click="perform('remove', name)">移除成员</button></li>
      </ul>
    </section>
    <form v-if="isAdmin" class="form-panel management-form" @submit.prevent="perform('add', player)">
      <h3>添加成员</h3>
      <label>玩家名称<input v-model="player" :disabled="sending" required pattern="[A-Za-z0-9_]{3,16}" minlength="3" maxlength="16" placeholder="Steve" /></label>
      <button class="primary-button" :disabled="!serverId || !validPlayer || sending || loading">{{ sending ? '正在发送…' : '添加成员' }}</button>
      <p class="field-help">修改命令需要服务器运行。发送后请刷新确认；账号解析失败等信息可在 MCSManager 控制台查看。</p>
    </form>
  </AppLayout>
</template>
