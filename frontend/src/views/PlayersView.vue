<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppLayout from '../layouts/AppLayout.vue'
import ServerPicker from '../components/ServerPicker.vue'
import AppSelect from '../components/AppSelect.vue'
import { useServerContext } from '../composables/useServerContext'
import { apiErrorMessage, getPlayers, runPlayerAction, type PlayerAction, type PlayerList } from '../services/api'

const { servers, serverId, isAdmin, selectedServer, contextError, ready } = useServerContext()
const roster = ref<PlayerList | null>(null)
const loading = ref(false)
const sending = ref(false)
const error = ref('')
const notice = ref('')
const player = ref('')
const message = ref('')
const action = ref<PlayerAction>('message')
const labels = { kick: '踢出', ban: '封禁', pardon: '解除封禁', message: '私聊' }
const actionOptions = Object.entries(labels).map(([value, label]) => ({ value, label }))
let generation = 0
const validPlayer = computed(() => /^[A-Za-z0-9_]{3,16}$/.test(player.value))
const canSubmit = computed(() => isAdmin.value && !!serverId.value && !sending.value && validPlayer.value && (action.value !== 'message' || (message.value.trim().length > 0 && message.value.length <= 256 && !/[\x00-\x1f\x7f]/.test(message.value))))

async function refresh() {
  const id = serverId.value
  const ticket = ++generation
  roster.value = null
  error.value = ''
  if (!id) return
  loading.value = true
  try {
    const result = await getPlayers(id)
    if (ticket === generation) roster.value = result
  } catch (failure) {
    if (ticket === generation) error.value = apiErrorMessage(failure)
  } finally {
    if (ticket === generation) loading.value = false
  }
}

watch(serverId, () => {
  player.value = ''
  message.value = ''
  notice.value = ''
  void refresh()
})

function choose(name: string, selectedAction: PlayerAction) {
  player.value = name
  action.value = selectedAction
}

async function submit() {
  if (!canSubmit.value || !serverId.value) return
  const id = serverId.value
  const name = player.value
  const selectedAction = action.value
  if (!window.confirm(`确认对“${selectedServer.value?.name}”的 ${name} 执行${labels[selectedAction]}？${selectedAction === 'message' ? `\n消息：${message.value}` : ''}`)) return
  sending.value = true
  error.value = ''
  notice.value = ''
  try {
    const result = await runPlayerAction(id, name, selectedAction, message.value)
    if (id === serverId.value) notice.value = `${result.message}（${result.command}）`
  } catch (failure) {
    if (id === serverId.value) error.value = apiErrorMessage(failure)
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <AppLayout title="玩家管理">
    <div class="page-intro">
      <div><p class="eyebrow">在线玩家</p><h2>玩家管理</h2><p class="muted">查看在线名单，按玩家执行管理操作。</p></div>
      <RouterLink v-if="serverId" class="secondary-button button-link" :to="{ path: '/tools', query: { server: serverId } }">打开管理工具</RouterLink>
    </div>
    <div class="management-toolbar">
      <ServerPicker v-model="serverId" :servers="servers" :disabled="sending" />
      <button class="secondary-button" :disabled="!serverId || loading || sending" @click="refresh">{{ loading ? '正在查询…' : '刷新名单' }}</button>
    </div>
    <p v-if="contextError || error" class="form-error detail-notice" role="alert">{{ contextError || error }}</p>
    <p v-if="notice" class="notice-banner" role="status">{{ notice }}</p>
    <p v-if="ready && !isAdmin" class="muted">当前账号为只读用户，可查看在线名单。</p>
    <section class="detail-section">
      <h3>在线名单 <span v-if="roster">· {{ roster.online_count ?? '未知' }} / {{ roster.max_players ?? '未知' }}</span></h3>
      <p v-if="loading" class="muted" role="status">正在等待服务器返回本次名单…</p>
      <p v-else-if="roster && !roster.refreshed" class="muted">{{ roster.message }}</p>
      <p v-else-if="roster?.refreshed && !roster.players.length" class="muted">本次查询没有在线玩家。</p>
      <p v-else-if="!roster" class="muted">选择服务器并刷新以读取在线名单。</p>
      <ul v-if="roster?.refreshed" class="player-list">
        <li v-for="entry in roster.players" :key="entry.name">
          <strong>{{ entry.name }}</strong>
          <div v-if="isAdmin" class="action-bar">
            <button class="secondary-button" :disabled="sending" @click="choose(entry.name, 'message')">私聊</button>
            <button class="secondary-button" :disabled="sending" @click="choose(entry.name, 'kick')">踢出</button>
            <button class="secondary-button danger-button" :disabled="sending" @click="choose(entry.name, 'ban')">封禁</button>
            <RouterLink class="secondary-button button-link" :to="{ path: '/tools', query: { server: serverId, player: entry.name } }">给予 / Buff / 传送</RouterLink>
          </div>
        </li>
      </ul>
    </section>
    <form v-if="isAdmin" class="form-panel management-form" @submit.prevent="submit">
      <h3>玩家操作</h3>
      <fieldset :disabled="sending || !serverId" class="form-fields">
        <label>玩家名称<input v-model="player" required pattern="[A-Za-z0-9_]{3,16}" minlength="3" maxlength="16" placeholder="Steve" /></label>
        <p class="field-help">可手动输入离线玩家名称以封禁或解除封禁；只接受单个玩家，不接受选择器。</p>
        <label>操作<AppSelect v-model="action" :options="actionOptions" aria-label="玩家操作" /></label>
        <label v-if="action === 'message'">私聊内容<input v-model="message" required maxlength="256" placeholder="输入消息（最多 256 字符）" /></label>
      </fieldset>
      <button class="primary-button" :disabled="!canSubmit">{{ sending ? '正在发送…' : `确认${labels[action]}` }}</button>
      <p class="field-help">发送成功表示 MCSManager 已接收；实际生效以 Minecraft 输出为准。操作后可手动刷新名单。</p>
    </form>
  </AppLayout>
</template>
