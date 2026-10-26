<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { AxiosError } from 'axios'
import { useRouter } from 'vue-router'

import AppLayout from '../layouts/AppLayout.vue'
import { createNode, deleteNode, listNodes, syncNode, testNode, updateNode, type NodeSummary } from '../services/api'

const nodes = ref<NodeSummary[]>([])
const name = ref('')
const baseUrl = ref('')
const apiKey = ref('')
const errorMessage = ref('')
const isSubmitting = ref(false)
const busyNodeId = ref<number | null>(null)
const notice = ref('')
const editingNodeId = ref<number | null>(null)
const editName = ref('')
const editBaseUrl = ref('')
const editApiKey = ref('')
const router = useRouter()

async function refresh(): Promise<void> {
  try {
    nodes.value = await listNodes()
  } catch (error: unknown) {
    errorMessage.value = apiErrorMessage(error)
    if (isUnauthorized(error)) await router.push('/login')
  }
}

async function submit(): Promise<void> {
  errorMessage.value = ''
  isSubmitting.value = true
  try {
    await createNode({ name: name.value, base_url: baseUrl.value, api_key: apiKey.value, is_enabled: true })
    name.value = ''
    baseUrl.value = ''
    apiKey.value = ''
    await refresh()
  } catch (error: unknown) {
    errorMessage.value = apiErrorMessage(error)
    if (isUnauthorized(error)) await router.push('/login')
  } finally {
    isSubmitting.value = false
  }
}

async function remove(node: NodeSummary): Promise<void> {
  if (!window.confirm(`确认删除节点“${node.name}”？`)) return
  await deleteNode(node.id)
  await refresh()
}

async function checkConnection(node: NodeSummary): Promise<void> {
  busyNodeId.value = node.id
  notice.value = ''
  try {
    const result = await testNode(node.id)
    notice.value = `${node.name} 连接成功，发现 ${result.daemon_count} 个 daemon。`
    await refresh()
  } catch (error: unknown) {
    const detail = axiosErrorMessage(error)
    notice.value = `${node.name} 连接失败：${detail}`
  } finally {
    busyNodeId.value = null
  }
}

function axiosErrorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'response' in error) {
    const response = (error as { response?: { data?: { detail?: { message?: string } | string } } }).response
    const detail = response?.data?.detail
    if (typeof detail === 'string') return detail
    if (detail && typeof detail === 'object' && typeof detail.message === 'string') return detail.message
  }
  return '请检查 Panel 地址、API Key 和 MCSManager 权限'
}

function isUnauthorized(error: unknown): boolean {
  return error instanceof AxiosError && error.response?.status === 401
}

function apiErrorMessage(error: unknown): string {
  if (error instanceof AxiosError) {
    if (error.response?.status === 401) return '登录已失效，请重新登录。'
    if (error.response?.status === 403) return '当前账号没有管理员权限。'
    const detail = error.response?.data?.detail
    if (typeof detail === 'string') return detail
  }
  return '请求失败，请检查后端服务是否正常。'
}

async function synchronize(node: NodeSummary): Promise<void> {
  busyNodeId.value = node.id
  notice.value = ''
  try {
    const result = await syncNode(node.id)
    notice.value = `${node.name} 已同步 ${result.length} 个服务器实例。`
  } catch {
    notice.value = `${node.name} 同步失败，请先测试连接并确认 daemon 在线。`
  } finally {
    busyNodeId.value = null
  }
}

function beginEdit(node: NodeSummary): void {
  editingNodeId.value = node.id
  editName.value = node.name
  editBaseUrl.value = node.base_url
  editApiKey.value = ''
}

async function saveEdit(node: NodeSummary): Promise<void> {
  busyNodeId.value = node.id
  notice.value = ''
  try {
    await updateNode(node.id, {
      name: editName.value,
      base_url: editBaseUrl.value,
      ...(editApiKey.value ? { api_key: editApiKey.value } : {}),
    })
    editingNodeId.value = null
    notice.value = `${node.name} 配置已更新。`
    await refresh()
  } catch {
    notice.value = '节点配置更新失败，请检查输入内容。'
  } finally {
    busyNodeId.value = null
  }
}

onMounted(refresh)
</script>

<template>
  <AppLayout title="节点设置">
    <div class="page-intro">
      <div>
        <p class="eyebrow">MCSMANAGER 节点</p>
        <h2>连接管理</h2>
        <p class="muted">API Key 只提交给后端并加密保存，列表不会返回完整密钥。</p>
      </div>
    </div>
    <p v-if="notice" class="notice-banner" role="status">{{ notice }}</p>
    <section class="node-layout">
      <form class="form-panel" @submit.prevent="submit">
        <h3>添加节点</h3>
        <label>节点名称<input v-model="name" required maxlength="128" placeholder="主节点" /></label>
        <label>Panel API 地址<input v-model="baseUrl" required type="url" placeholder="http://81.70.33.81:23333" /></label>
        <p class="field-help">填写 MCSManager Panel 地址，不是 Daemon 的 24444 端口。</p>
        <label>API Key<input v-model="apiKey" required type="password" autocomplete="off" /></label>
        <p v-if="errorMessage" class="form-error">{{ errorMessage }}</p>
        <button class="primary-button" type="submit" :disabled="isSubmitting">{{ isSubmitting ? '保存中…' : '保存节点' }}</button>
      </form>
      <section class="node-list">
        <div v-if="!nodes.length" class="empty-state compact"><h3>暂无节点</h3><p class="muted">添加第一个 MCSManager 节点后会显示在这里。</p></div>
        <article v-for="node in nodes" :key="node.id" class="node-card">
          <form v-if="editingNodeId === node.id" class="node-edit-form" @submit.prevent="saveEdit(node)">
            <label>节点名称<input v-model="editName" required maxlength="128" /></label>
            <label>Panel API 地址<input v-model="editBaseUrl" required type="url" /></label>
            <label>替换 API Key<input v-model="editApiKey" type="password" autocomplete="new-password" placeholder="留空则保持当前密钥" /></label>
            <div class="node-actions"><button class="primary-button" type="submit" :disabled="busyNodeId === node.id">保存</button><button class="secondary-button" type="button" @click="editingNodeId = null">取消</button></div>
          </form>
          <template v-else>
            <div><h3>{{ node.name }}</h3><p>{{ node.base_url }}</p></div>
            <div class="node-actions"><span :class="['node-state', { enabled: node.last_test_status === 'success' }]">{{ node.last_test_status === 'success' ? '已连接' : node.last_test_status === 'failed' ? '连接失败' : node.is_enabled ? '待测试' : '已停用' }}</span><button class="secondary-button" type="button" :disabled="busyNodeId === node.id" @click="checkConnection(node)">测试</button><button class="secondary-button" type="button" :disabled="busyNodeId === node.id" @click="synchronize(node)">同步</button><button class="secondary-button" type="button" @click="beginEdit(node)">编辑</button><button class="secondary-button" type="button" @click="remove(node)">删除</button></div>
          </template>
        </article>
      </section>
    </section>
  </AppLayout>
</template>
