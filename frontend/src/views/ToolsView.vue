<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import AppLayout from '../layouts/AppLayout.vue'
import ServerPicker from '../components/ServerPicker.vue'
import AppSelect from '../components/AppSelect.vue'
import { useServerContext } from '../composables/useServerContext'
import { apiErrorMessage, getPlayers, getToolOptions, resourceIconUrl, runTool, type ResourceEntry, type ToolName, type ToolOptions, type ToolResult } from '../services/api'

const route = useRoute()
const { servers, serverId, isAdmin, selectedServer, contextError, ready } = useServerContext()
const tabs: { key: ToolName; label: string }[] = [{ key: 'give', label: '给予物品' }, { key: 'effect', label: 'Buff 效果' }, { key: 'teleport', label: '传送' }, { key: 'fill', label: '填充' }, { key: 'locate', label: '查询' }]
const tool = ref<ToolName>(route.query.tool === 'effect' ? 'effect' : 'give')
const options = ref<ToolOptions | null>(null)
const loading = ref(false)
const sending = ref(false)
const error = ref('')
const result = ref<ToolResult | null>(null)
const search = ref('')
const resourceId = ref('')
const target = ref('')
const players = ref<string[]>([])
const playerLoading = ref(false)
const playerNotice = ref('')
let playerGeneration = 0
const count = ref(1)
const level = ref(1)
const duration = ref('60')
const position = reactive({ x: '0', y: '64', z: '0' })
const corners = reactive({ x1: '0', y1: '64', z1: '0', x2: '0', y2: '64', z2: '0' })
const mode = ref('replace')
const queryType = ref<'structure' | 'biome' | 'poi'>('structure')
let generation = 0

const resources = computed<ResourceEntry[]>(() => {
  if (!options.value?.available) return []
  const data = options.value
  return tool.value === 'give' ? data.items : tool.value === 'effect' ? data.effects : tool.value === 'fill' ? data.blocks : tool.value === 'locate' ? data[({ structure: 'structures', biome: 'biomes', poi: 'pois' } as const)[queryType.value]] : []
})
const filteredResources = computed(() => {
  const text = search.value.trim().toLowerCase()
  return resources.value.filter(entry => `${entry.id} ${entry.name_zh} ${entry.name_en} ${(entry.aliases || []).join(' ')}`.toLowerCase().includes(text))
})
const selectedResource = computed(() => resources.value.find(entry => entry.id === resourceId.value))
const locateResult = computed(() => {
  if (!result.value?.command.startsWith('locate ') || !result.value.output) return null
  const match = result.value.output.match(/The nearest (.+?) is at \[(-?\d+), (~|-?\d+), (-?\d+)\](?: \((\d+) blocks? away\))?/)
  if (!match) return null
  return { target: match[1]!, x: match[2]!, y: match[3]!, z: match[4]!, distance: match[5] || null }
})
const locateFailure = computed(() => Boolean(result.value?.command.startsWith('locate ') && result.value.output?.startsWith('Could not find ')))
const resourceOptions = computed(() => filteredResources.value.map(entry => ({
  value: entry.id,
  label: entry.name_zh || entry.name_en || entry.id,
  description: entry.id,
  icon: entry.icon && options.value?.version ? resourceIconUrl(options.value.version, entry.icon) : null,
})))
const queryTypeOptions = [{ value: 'structure', label: '结构' }, { value: 'biome', label: '生物群系' }, { value: 'poi', label: '兴趣点 POI' }]
const fillModeOptions = [
  { value: 'replace', label: '替换 replace' },
  { value: 'destroy', label: '破坏 destroy' },
  { value: 'keep', label: '仅填空气 keep' },
  { value: 'hollow', label: '空心 hollow' },
  { value: 'outline', label: '轮廓 outline' },
]
const volume = computed(() => (Math.abs(Number(corners.x2) - Number(corners.x1)) + 1) * (Math.abs(Number(corners.y2) - Number(corners.y1)) + 1) * (Math.abs(Number(corners.z2) - Number(corners.z1)) + 1))
function coordinate(value: string, integer = false) {
  const n = Number(value)
  return String(value).trim() !== '' && Number.isFinite(n) && Math.abs(n) <= 30_000_000 && (!integer || Number.isInteger(n))
}
const validation = computed(() => {
  if (!serverId.value) return '请先选择服务器。'
  if (tool.value !== 'teleport' && !selectedResource.value) return '请从目标版本数据中选择资源。'
  if (['give', 'effect', 'teleport'].includes(tool.value) && !/^[A-Za-z0-9_]{3,16}$/.test(target.value)) return '请输入 3–16 位字母、数字或下划线组成的玩家名。'
  if (tool.value === 'give' && (!Number.isInteger(count.value) || count.value < 1 || count.value > 64)) return '单次给予数量限制为 1–64。'
  if (tool.value === 'effect') {
    if (!Number.isInteger(level.value) || level.value < 1 || level.value > (selectedResource.value?.max_level ?? 255)) return '效果等级超出允许范围。'
    if (duration.value !== 'inf' && (!/^\d+$/.test(duration.value) || Number(duration.value) < 1 || Number(duration.value) > 1_000_000)) return '持续时间为 1–1000000 秒，或 inf。'
  }
  if (tool.value === 'teleport' && !Object.values(position).every(value => coordinate(value))) return '坐标必须是 -30000000 到 30000000 之间的有限数值。'
  if (tool.value === 'fill' && (!Object.values(corners).every(value => coordinate(value, true)) || volume.value > 32768)) return '填充坐标必须是有效整数，区域体积不能超过 32768。'
  return ''
})
const canSubmit = computed(() => isAdmin.value && !loading.value && !sending.value && !validation.value)

async function loadOptions(forceRefresh = false) {
  const id = serverId.value
  const ticket = ++generation
  options.value = null
  resourceId.value = ''
  error.value = ''
  result.value = null
  if (!id) return
  loading.value = true
  try {
    const data = await getToolOptions(id, forceRefresh)
    if (ticket === generation) {
      options.value = data
      await applyCatalogSelection()
    }
  } catch (failure) {
    if (ticket === generation) error.value = apiErrorMessage(failure)
  } finally {
    if (ticket === generation) loading.value = false
  }
}
async function loadPlayers() {
  const id = serverId.value
  const ticket = ++playerGeneration
  if (!id) return
  playerLoading.value = true
  playerNotice.value = ''
  try {
    const roster = await getPlayers(id)
    if (ticket !== playerGeneration) return
    players.value = roster.refreshed ? roster.players.map(player => player.name) : []
    playerNotice.value = roster.refreshed ? `本次读取 ${roster.players.length} 名在线玩家；也可手动输入。` : roster.message || '在线名单暂不可用，可手动输入。'
  } catch (failure) {
    if (ticket === playerGeneration) playerNotice.value = apiErrorMessage(failure)
  } finally {
    if (ticket === playerGeneration) playerLoading.value = false
  }
}
watch(serverId, (_, previous) => {
  target.value = previous === null && typeof route.query.player === 'string' ? route.query.player : ''
  ++playerGeneration
  players.value = []
  playerLoading.value = false
  playerNotice.value = ''
  search.value = ''
  void loadOptions()
})
watch([tool, queryType], () => { resourceId.value = ''; search.value = ''; result.value = null })

async function applyCatalogSelection() {
  const ticket = generation
  const id = serverId.value
  const identifier = route.query.resource
  if (typeof identifier !== 'string' || String(serverId.value) !== route.query.server) return
  const requestedTool = route.query.tool === 'effect' ? 'effect' : 'give'
  tool.value = requestedTool
  await nextTick()
  if (ticket !== generation || id !== serverId.value || identifier !== route.query.resource) return
  if (resources.value.some(entry => entry.id === identifier)) resourceId.value = identifier
  else error.value = '图鉴中的资源不在当前服务器版本中，请重新选择。'
}
watch(() => [route.query.resource, route.query.tool], () => { if (options.value) void applyCatalogSelection() })

function payload(): Record<string, unknown> {
  switch (tool.value) {
    case 'give': return { target_player: target.value, item_id: resourceId.value, count: count.value }
    case 'effect': return { target_player: target.value, effect_id: resourceId.value, level: level.value, duration: duration.value === 'inf' ? 'inf' : Number(duration.value) }
    case 'teleport': return { target_player: target.value, x: Number(position.x), y: Number(position.y), z: Number(position.z) }
    case 'fill': return { ...Object.fromEntries(Object.entries(corners).map(([key, value]) => [key, Number(value)])), block_id: resourceId.value, mode: mode.value }
    case 'locate': return { query_type: queryType.value, resource_id: resourceId.value }
  }
}
async function submit() {
  if (!canSubmit.value || !serverId.value) return
  const id = serverId.value
  const name = tool.value
  const body = payload()
  sending.value = true
  error.value = ''
  result.value = null
  try {
    const response = await runTool(id, name, body)
    if (id === serverId.value && name === tool.value) result.value = response
  } catch (failure) {
    if (id === serverId.value) error.value = apiErrorMessage(failure)
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <AppLayout title="管理工具">
    <div class="page-intro"><div><p class="eyebrow">结构化操作</p><h2>管理工具</h2><p class="muted">选择服务器、玩家和参数，生成经过校验的 Minecraft 命令。</p></div>
      <RouterLink v-if="serverId" class="secondary-button button-link" :to="{ path: '/players', query: { server: serverId } }">查看在线玩家</RouterLink>
    </div>
    <div class="management-toolbar"><ServerPicker v-model="serverId" :servers="servers" :disabled="sending" /><button class="secondary-button" :disabled="loading || sending || !serverId" @click="loadOptions(true)">刷新版本数据</button></div>
    <p v-if="contextError || error" class="form-error detail-notice" role="alert">{{ contextError || error }}</p>
    <p v-if="loading" class="muted">正在读取服务器版本和可用资源…</p>
    <p v-else-if="options && !options.available" class="remote-warning">{{ options.message }} 传送工具仍可使用。</p>
    <p v-else-if="options" class="muted">版本：{{ options.version }} · 所有资源来自该版本目录。</p>
    <p v-if="ready && !isAdmin" class="muted">当前账号为只读用户，可浏览工具参数和版本数据。</p>
    <div class="tool-tabs" role="group" aria-label="工具类型"><button v-for="tab in tabs" :key="tab.key" :class="['secondary-button', { selected: tool === tab.key }]" :disabled="sending" @click="tool = tab.key">{{ tab.label }}</button></div>
    <form class="form-panel management-form" @submit.prevent="submit">
      <h3>{{ tabs.find(tab => tab.key === tool)?.label }}</h3>
      <fieldset class="form-fields" :disabled="sending || !serverId || !isAdmin">
        <label v-if="['give', 'effect', 'teleport'].includes(tool)">目标玩家<input v-model="target" list="tool-player-names" required minlength="3" maxlength="16" pattern="[A-Za-z0-9_]{3,16}" placeholder="输入玩家名，或从玩家页面选择" /><datalist id="tool-player-names"><option v-for="player in players" :key="player" :value="player" /></datalist></label>
        <label v-if="tool === 'locate'">查询类型<AppSelect v-model="queryType" :options="queryTypeOptions" aria-label="查询类型" /></label>
      </fieldset>
      <div v-if="['give', 'effect', 'teleport'].includes(tool)"><button type="button" class="secondary-button" :disabled="!serverId || sending || playerLoading" @click="loadPlayers">{{ playerLoading ? '正在读取名单…' : '读取在线玩家选项' }}</button><p v-if="playerNotice" class="muted" role="status">{{ playerNotice }}</p></div>
      <template v-if="tool !== 'teleport'">
        <label>搜索资源<input v-model="search" :disabled="loading || sending" placeholder="中文、英文名称或命名空间 ID" /></label>
        <label>目标版本资源<AppSelect v-model="resourceId" class="resource-select" :options="resourceOptions" :placeholder="`请选择（${filteredResources.length} 项）`" :disabled="loading || sending" required aria-label="目标版本资源" /></label>
        <p v-if="options?.available && !resources.length" class="muted">该版本尚未导入此类资源，当前工具不可提交。</p>
      </template>
      <fieldset class="form-fields" :disabled="sending || !serverId || !isAdmin">
        <label v-if="tool === 'give'">数量<input v-model.number="count" type="number" required min="1" max="64" step="1" /></label>
        <template v-if="tool === 'effect'">
          <label>等级（从 1 开始）<input v-model.number="level" type="number" required min="1" :max="selectedResource?.max_level ?? 255" step="1" /></label>
          <label>持续时间（秒）<input v-model="duration" required pattern="[0-9]+|inf" placeholder="60 或 inf" /></label>
          <p class="field-help">inf 表示无限时长；等级 1 对应命令中的 amplifier 0。</p>
        </template>
        <div v-if="tool === 'teleport'" class="coordinate-grid"><label v-for="(_, axis) in position" :key="axis">{{ axis }}<input v-model="position[axis]" type="number" step="any" min="-30000000" max="30000000" required /></label></div>
        <template v-if="tool === 'fill'">
          <div class="coordinate-grid"><label v-for="(_, axis) in corners" :key="axis">{{ axis }}<input v-model="corners[axis]" type="number" step="1" min="-30000000" max="30000000" required /></label></div>
          <label>填充模式<AppSelect v-model="mode" :options="fillModeOptions" aria-label="填充模式" /></label>
          <p class="field-help">区域体积 {{ Number.isFinite(volume) ? volume : '无效' }} / 32768。坐标使用主世界的绝对坐标；区块需已加载。</p>
        </template>
        <p v-if="tool === 'teleport' || tool === 'locate'" class="field-help">命令由服务器控制台执行，使用主世界坐标和查询原点。查询可能耗时，请勿重复发送。</p>
      </fieldset>
      <p v-if="validation" class="field-help">{{ validation }}</p>
      <button class="primary-button" :disabled="!canSubmit">{{ sending ? '正在发送…' : '确认并发送' }}</button>
      <p class="field-help">命令发送成功不代表游戏内执行完成；世界高度、区块加载和服务端权限等仍由 Minecraft 校验。</p>
    </form>
    <section v-if="result" class="detail-section" role="status">
      <template v-if="locateResult">
        <div class="locate-result-heading"><div><h3>查询结果</h3><p class="locate-result-status">已找到最近的位置</p></div><span class="locate-result-badge">定位成功</span></div>
        <div class="locate-target"><span>查询目标</span><strong>{{ locateResult.target }}</strong></div>
        <div class="locate-coordinates" aria-label="目标坐标">
          <div><span>X</span><strong>{{ locateResult.x }}</strong></div>
          <div><span>Y</span><strong :class="{ 'coordinate-unknown': locateResult.y === '~' }">{{ locateResult.y }}</strong><small v-if="locateResult.y === '~'">由地形决定</small></div>
          <div><span>Z</span><strong>{{ locateResult.z }}</strong></div>
        </div>
        <p class="locate-distance">与查询原点相距 <strong>{{ locateResult.distance ?? '未知' }}</strong><span v-if="locateResult.distance"> 方块</span></p>
      </template>
      <template v-else-if="locateFailure"><h3>未找到目标</h3><p class="locate-result-status">服务器未能找到符合条件的位置，可尝试在其他区域查询。</p></template>
      <template v-else><h3>{{ result.command.startsWith('locate ') ? '查询结果' : '发送结果' }}</h3><p>{{ result.message }}</p></template>
      <details class="command-details" :open="!locateResult"><summary>查看原始命令与服务器回执</summary><code class="command-output">{{ result.command }}</code><p v-if="result.output" class="command-output">{{ result.output }}</p></details>
    </section>
  </AppLayout>
</template>
