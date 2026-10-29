<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppLayout from '../layouts/AppLayout.vue'
import ServerPicker from '../components/ServerPicker.vue'
import AppSelect from '../components/AppSelect.vue'
import { useServerContext } from '../composables/useServerContext'
import { apiErrorMessage, getToolOptions, resourceIconUrl, type ToolOptions } from '../services/api'

const { servers, serverId, isAdmin, contextError, ready } = useServerContext()
const data = ref<ToolOptions | null>(null)
const loading = ref(false)
const error = ref('')
const notice = ref('')
const kind = ref<'items' | 'effects'>('items')
const search = ref('')
const category = ref('')
const iconsOnly = ref(false)
const page = ref(1)
const failedIcons = ref(new Set<string>())
let generation = 0
const entries = computed(() => data.value?.available ? data.value[kind.value] : [])
const categories = computed(() => [...new Set(entries.value.map(entry => entry.category || 'uncategorized'))].sort())
const categoryOptions = computed(() => [{ value: '', label: '全部分类' }, ...categories.value.map(value => ({ value, label: value === 'uncategorized' ? '未分类' : value }))])
const iconCount = computed(() => entries.value.filter(entry => entry.icon).length)
const filtered = computed(() => {
  const query = search.value.trim().toLowerCase()
  return entries.value.filter(entry => (!category.value || (entry.category || 'uncategorized') === category.value)
    && (!iconsOnly.value || !!entry.icon)
    && `${entry.id} ${entry.name_zh} ${entry.name_en} ${(entry.aliases || []).join(' ')}`.toLowerCase().includes(query))
})
const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / 60)))
const visible = computed(() => filtered.value.slice((page.value - 1) * 60, page.value * 60))
const incomplete = computed(() => entries.value.some(entry => !entry.name_zh || !entry.icon))
watch([search, category, kind, iconsOnly], () => { page.value = 1; notice.value = '' })
watch(kind, () => { category.value = '' })
watch(serverId, () => { search.value = ''; category.value = ''; void load() })

async function load(forceRefresh = false) {
  const id = serverId.value
  const ticket = ++generation
  data.value = null
  error.value = ''
  notice.value = ''
  page.value = 1
  failedIcons.value = new Set()
  loading.value = !!id
  if (!id) return
  try {
    const response = await getToolOptions(id, forceRefresh)
    if (ticket === generation) data.value = response
  } catch (failure) {
    if (ticket === generation) error.value = apiErrorMessage(failure)
  } finally {
    if (ticket === generation) loading.value = false
  }
}
async function copyId(id: string) {
  const ticket = generation
  try {
    await navigator.clipboard.writeText(id)
    if (ticket === generation) notice.value = `已复制 ${id}`
  } catch {
    if (ticket === generation) notice.value = `浏览器未允许复制，请手动复制：${id}`
  }
}
</script>

<template>
  <AppLayout title="物品图鉴 / Buff">
    <div class="page-intro"><div><p class="eyebrow">版本资源</p><h2>物品图鉴与效果列表</h2><p class="muted">按所选服务器的实际版本浏览；管理工具使用相同数据校验。</p></div></div>
    <div class="management-toolbar"><ServerPicker v-model="serverId" :servers="servers" /><button class="secondary-button" :disabled="loading || !serverId" @click="load(true)">刷新图鉴</button></div>
    <p v-if="contextError || error" class="form-error" role="alert">{{ contextError || error }}</p>
    <p v-if="ready && !servers.length" class="muted">请先在节点设置中连接并同步服务器。</p>
    <p v-if="loading" class="muted">正在读取版本数据…</p>
    <p v-else-if="data && !data.available" class="remote-warning">{{ data.message }}</p>
    <template v-if="data?.available">
      <p class="muted">Minecraft {{ data.version }} · 物品 {{ data.items.length }} · Buff {{ data.effects.length }}</p>
      <p v-if="incomplete" class="remote-warning">部分名称、图标或属性尚未导入，显示 ID 和占位图；可补充同版本客户端资源。未知属性以“未提供”显示。</p>
      <div class="tool-tabs" role="group" aria-label="图鉴类型"><button class="secondary-button" :class="{ selected: kind === 'items' }" @click="kind = 'items'">物品</button><button class="secondary-button" :class="{ selected: kind === 'effects' }" @click="kind = 'effects'">Buff 效果</button></div>
      <div class="catalog-filters"><label>搜索名称、ID 或别名<input v-model="search" type="search" placeholder="minecraft:diamond" /></label><label>分类<AppSelect v-model="category" :options="categoryOptions" aria-label="图鉴分类" /></label></div>
      <div class="management-toolbar"><label class="catalog-icon-toggle"><input v-model="iconsOnly" type="checkbox" />仅显示有图标的资源</label><span class="muted">当前列表已收录图标 {{ iconCount }} / {{ entries.length }}</span></div>
      <p v-if="notice" role="status">{{ notice }}</p>
      <p class="muted">匹配 {{ filtered.length }} 项</p>
      <div class="catalog-grid">
        <article v-for="entry in filtered" v-show="visible.includes(entry)" :key="entry.id" class="catalog-card">
          <div v-show="kind === 'items'">
            <img v-if="entry.icon && data.version && !failedIcons.has(entry.id)" :src="resourceIconUrl(data.version, entry.icon)" alt="" loading="lazy" @error="failedIcons.add(entry.id)" />
            <div v-else class="catalog-placeholder" aria-label="暂无图标">◇</div>
          </div>
          <div v-show="kind === 'effects'">
            <img v-if="entry.icon && data.version && !failedIcons.has(entry.id)" :src="resourceIconUrl(data.version, entry.icon)" alt="" loading="lazy" @error="failedIcons.add(entry.id)" />
            <div v-else class="catalog-placeholder" aria-label="暂无图标">✦</div>
          </div>
          <h3>{{ entry.name_zh || entry.name_en || entry.id.split(':')[1] }}</h3><p v-if="entry.name_en" class="muted">{{ entry.name_en }}</p><code>{{ entry.id }}</code>
          <p class="muted">分类：{{ !entry.category || entry.category === 'uncategorized' ? '未分类' : entry.category }}</p>
          <p v-if="kind === 'items'" class="muted">最大堆叠：{{ entry.max_stack_size ?? '未提供' }}</p>
          <p v-else class="muted">命令等级上限：{{ entry.max_level }}（实际效果由游戏决定）</p>
          <p class="muted">收录版本：{{ entry.since || data.version }}{{ entry.until ? ` ～ ${entry.until}` : '' }}</p>
          <div class="catalog-actions"><button class="secondary-button" @click="copyId(entry.id)">复制 ID</button><RouterLink v-if="isAdmin" class="secondary-button button-link" :to="{ path: '/tools', query: { server: serverId, tool: kind === 'items' ? 'give' : 'effect', resource: entry.id } }">{{ kind === 'items' ? '给予物品' : '施加效果' }}</RouterLink></div>
        </article>
      </div>
      <p v-if="!filtered.length" class="muted">没有匹配的资源。</p>
      <div class="management-toolbar"><button class="secondary-button" :disabled="page <= 1" @click="page--">上一页</button><span>{{ page }} / {{ pages }}</span><button class="secondary-button" :disabled="page >= pages" @click="page++">下一页</button></div>
    </template>
  </AppLayout>
</template>
