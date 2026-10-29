<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import AppLayout from '../layouts/AppLayout.vue'
import ServerPicker from '../components/ServerPicker.vue'
import AppSelect from '../components/AppSelect.vue'
import { useServerContext } from '../composables/useServerContext'
import { apiErrorMessage } from '../services/api'
import { getRule, getRules, setRule, type RuleCatalog, type RuleCurrent } from '../services/stage5'

const { servers, serverId, selectedServer, isAdmin, contextError, ready } = useServerContext()
const catalog = ref<RuleCatalog | null>(null)
const name = ref('')
const search = ref('')
const current = ref<RuleCurrent | null>(null)
const draftBool = ref(false)
const draftNumber = ref<number | string>('')
const loading = ref(false)
const querying = ref(false)
const sending = ref(false)
const error = ref('')
const notice = ref('')
let generation = 0
let queryGeneration = 0
const selectedRule = computed(() => catalog.value?.rules.find(rule => rule.name === name.value))
const filteredRules = computed(() => catalog.value?.rules.filter(rule => `${rule.name} ${rule.name_zh} ${rule.description}`.toLowerCase().includes(search.value.trim().toLowerCase())) ?? [])
const ruleOptions = computed(() => filteredRules.value.map(rule => ({ value: rule.name, label: rule.name_zh || rule.name, description: rule.name })))
const valid = computed(() => {
  const rule = selectedRule.value
  if (!rule || !current.value?.refreshed || current.value.name !== rule.name) return false
  if (rule.type === 'bool') return true
  const value = draftNumber.value
  return typeof value === 'number' && Number.isFinite(value) && (rule.type !== 'int' || Number.isSafeInteger(value)) && value >= rule.minimum! && value <= rule.maximum!
})

async function refresh() {
  const id = serverId.value
  const ticket = ++generation
  ++queryGeneration
  catalog.value = null
  name.value = ''
  current.value = null
  error.value = ''
  if (!id) { loading.value = false; return }
  loading.value = true
  try {
    const result = await getRules(id)
    if (ticket === generation) { catalog.value = result; name.value = result.rules[0]?.name ?? '' }
  } catch (failure) {
    if (ticket === generation) error.value = apiErrorMessage(failure)
  } finally {
    if (ticket === generation) loading.value = false
  }
}
watch(serverId, () => { search.value = ''; notice.value = ''; void refresh() })
watch(name, () => { ++queryGeneration; querying.value = false; current.value = null; draftNumber.value = ''; draftBool.value = false; notice.value = '' })
watch(filteredRules, rules => { if (!rules.some(rule => rule.name === name.value)) name.value = rules[0]?.name ?? '' })
onUnmounted(() => { ++generation; ++queryGeneration })

async function query() {
  const id = serverId.value
  const rule = selectedRule.value
  if (!id || !rule || querying.value || sending.value) return
  const ticket = ++queryGeneration
  const context = generation
  querying.value = true
  current.value = null
  error.value = ''
  try {
    const result = await getRule(id, rule.name)
    if (ticket !== queryGeneration || context !== generation) return
    current.value = result
    if (result.refreshed && result.value !== null) {
      if (rule.type === 'bool') draftBool.value = result.value as boolean
      else draftNumber.value = result.value as number
    }
  } catch (failure) {
    if (ticket === queryGeneration && context === generation) error.value = apiErrorMessage(failure)
  } finally {
    if (ticket === queryGeneration && context === generation) querying.value = false
  }
}

async function save() {
  const id = serverId.value
  const rule = selectedRule.value
  if (!isAdmin.value || !id || !rule || !valid.value || sending.value || querying.value) return
  const value = rule.type === 'bool' ? draftBool.value : Number(draftNumber.value)
  if (!window.confirm(`确认修改“${selectedServer.value?.name}”的世界规则？\n${rule.name_zh || rule.name}（${rule.name}）\n当前值：${current.value?.value}\n新值：${value}`)) return
  const context = generation
  sending.value = true
  error.value = ''
  notice.value = ''
  try {
    const result = await setRule(id, rule.name, value)
    if (context === generation) { notice.value = result.message; current.value = null }
  } catch (failure) {
    if (context === generation) error.value = apiErrorMessage(failure)
  } finally { sending.value = false }
}
</script>

<template>
  <AppLayout title="世界规则">
    <div class="page-intro"><div><p class="eyebrow">世界设置</p><h2>世界规则</h2><p class="muted">按目标版本显示规则，查询当前值后编辑。</p></div></div>
    <div class="management-toolbar">
      <ServerPicker v-model="serverId" :servers="servers" :disabled="sending" />
      <button class="secondary-button" :disabled="!serverId || loading || sending || querying" @click="refresh">{{ loading ? '正在读取…' : '刷新规则列表' }}</button>
    </div>
    <p v-if="contextError || error" class="form-error detail-notice" role="alert">{{ contextError || error }}</p>
    <p v-if="notice" class="notice-banner" role="status">{{ notice }}</p>
    <p v-if="ready && !isAdmin" class="muted">当前账号为只读用户，可以查询规则。</p>
    <p v-if="catalog" class="muted">服务器版本：{{ catalog.version || '未识别' }} · {{ catalog.rules.length }} 条规则</p>
    <p v-if="catalog && !catalog.available" class="remote-warning">{{ catalog.message }}</p>
    <section v-if="catalog?.available" class="detail-section">
      <label>搜索规则<input v-model="search" :disabled="sending" placeholder="名称、规则 ID 或说明，如死亡不掉落" /></label>
      <p class="field-help">规则默认值来自版本资料；当前值需从服务器查询。</p>
      <label>世界规则<AppSelect v-model="name" :options="ruleOptions" :disabled="sending" aria-label="世界规则" /></label>
      <template v-if="selectedRule">
        <p class="muted">{{ selectedRule.description }} · 默认值：{{ selectedRule.default }}</p>
        <p>当前值：<strong>{{ current?.refreshed ? String(current.value) : '未知' }}</strong></p>
        <p v-if="current?.message" class="muted">{{ current.message }}</p>
        <button class="secondary-button" :disabled="querying || sending" @click="query">{{ querying ? '正在查询…' : '查询当前值' }}</button>
        <form v-if="isAdmin" class="management-form rule-editor" @submit.prevent="save">
          <fieldset class="form-fields" :disabled="sending || querying || !current?.refreshed">
            <label v-if="selectedRule.type === 'bool'" class="checkbox-label"><input v-model="draftBool" type="checkbox" role="switch" />{{ draftBool ? '开启' : '关闭' }}</label>
            <label v-else>新值<input v-model.number="draftNumber" type="number" required :min="selectedRule.minimum ?? undefined" :max="selectedRule.maximum ?? undefined" :step="selectedRule.type === 'int' ? 1 : 'any'" /></label>
          </fieldset>
          <p v-if="selectedRule.type !== 'bool'" class="field-help">范围 {{ selectedRule.minimum }} 至 {{ selectedRule.maximum }}；{{ selectedRule.type === 'int' ? '仅接受整数' : '接受有限数值' }}。</p>
          <button class="primary-button" :disabled="!valid || sending || querying">{{ sending ? '正在发送…' : '确认保存规则' }}</button>
        </form>
      </template>
    </section>
  </AppLayout>
</template>
