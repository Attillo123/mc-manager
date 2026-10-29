import axios from 'axios'

function defaultApiBaseUrl(): string {
  if (import.meta.env.PROD) return '/api/v1'
  if (typeof window === 'undefined') return 'http://127.0.0.1:8000/api/v1'
  return `${window.location.protocol}//${window.location.hostname}:8000/api/v1`
}

const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL ?? defaultApiBaseUrl(),
  timeout: 10_000,
  withCredentials: true,
})

export interface AuthUser {
  id: number
  username: string
  role: 'admin' | 'viewer'
  is_active: boolean
}

export async function login(username: string, password: string): Promise<AuthUser> {
  const response = await api.post<{ user: AuthUser }>('/auth/login', { username, password })
  return response.data.user
}

export async function getCurrentUser(): Promise<AuthUser> {
  const response = await api.get<AuthUser>('/auth/me')
  return response.data
}

export async function logout(): Promise<void> {
  await api.post('/auth/logout')
}

export interface NodeSummary {
  id: number
  name: string
  base_url: string
  is_enabled: boolean
  has_api_key: boolean
  last_tested_at: string | null
  last_test_status: string | null
}

export interface ServerSummary {
  id: number
  node_id: number
  remote_daemon_id: string
  remote_instance_id: string
  name: string
  instance_type: string | null
  reported_version: string | null
  last_status: string | null
}

export interface ServerDetail extends ServerSummary {
  node_name: string
  current_players: number | null
  max_players: number | null
  remote_status: string | null
  process_info: Record<string, unknown> | null
  disk_usage: number | null
  remote_error_code: string | null
  remote_error_message: string | null
}

export async function listNodes(): Promise<NodeSummary[]> {
  const response = await api.get<NodeSummary[]>('/nodes')
  return response.data
}

export async function createNode(payload: { name: string; base_url: string; api_key: string; is_enabled: boolean }): Promise<NodeSummary> {
  const response = await api.post<NodeSummary>('/nodes', payload)
  return response.data
}

export async function updateNode(nodeId: number, payload: { name?: string; base_url?: string; api_key?: string; is_enabled?: boolean }): Promise<NodeSummary> {
  const response = await api.patch<NodeSummary>(`/nodes/${nodeId}`, payload)
  return response.data
}

export async function deleteNode(nodeId: number): Promise<void> {
  await api.delete(`/nodes/${nodeId}`)
}

export async function testNode(nodeId: number): Promise<{ success: boolean; message: string; daemon_count: number }> {
  const response = await api.post<{ success: boolean; message: string; daemon_count: number }>(`/nodes/${nodeId}/test`)
  return response.data
}

export async function syncNode(nodeId: number): Promise<ServerSummary[]> {
  const response = await api.post<ServerSummary[]>(`/nodes/${nodeId}/sync`)
  return response.data
}

export async function listServers(): Promise<ServerSummary[]> {
  const response = await api.get<ServerSummary[]>('/servers')
  return response.data
}

export async function getServer(serverId: number): Promise<ServerDetail> {
  const response = await api.get<ServerDetail>(`/servers/${serverId}`)
  return response.data
}

export async function runServerAction(serverId: number, action: 'start' | 'stop' | 'restart' | 'save'): Promise<{ success: boolean; action: string; message: string; server: ServerDetail }> {
  const response = await api.post<{ success: boolean; action: string; message: string; server: ServerDetail }>(`/servers/${serverId}/${action}`)
  return response.data
}

export async function checkHealth(): Promise<{ status: string; database: string }> {
  const response = await api.get<{ status: string; database: string }>('/health')
  return response.data
}

export default api

export interface PlayerList {
  server_id: number
  players: { name: string }[]
  online_count: number | null
  max_players: number | null
  refreshed: boolean
  message: string | null
}

export interface ResourceEntry {
  id: string
  name_zh: string
  name_en: string
  max_level: number
  aliases?: string[]
  category?: string
  max_stack_size?: number | null
  icon?: string | null
  since?: string | null
  until?: string | null
}

export function resourceIconUrl(version: string, icon: string): string {
  return `${api.defaults.baseURL}/catalog/${encodeURIComponent(version)}/icons/${icon.split('/').map(encodeURIComponent).join('/')}`
}

export interface ToolOptions {
  version: string | null
  available: boolean
  message: string | null
  items: ResourceEntry[]
  blocks: ResourceEntry[]
  effects: ResourceEntry[]
  structures: ResourceEntry[]
  biomes: ResourceEntry[]
  pois: ResourceEntry[]
}

export interface ToolResult {
  success: boolean
  command: string
  message: string
  output: string | null
}

export type ToolName = 'give' | 'effect' | 'teleport' | 'fill' | 'locate'
export type PlayerAction = 'kick' | 'ban' | 'pardon' | 'message'

export async function getPlayers(serverId: number): Promise<PlayerList> {
  return (await api.get<PlayerList>(`/servers/${serverId}/players`, { timeout: 30_000 })).data
}

const toolOptionsCache = new Map<number, { expires: number; data: ToolOptions }>()
const toolOptionsRequests = new Map<number, Promise<ToolOptions>>()
const TOOL_OPTIONS_CACHE_MS = 5 * 60 * 1000

export async function getToolOptions(serverId: number, forceRefresh = false): Promise<ToolOptions> {
  const cached = toolOptionsCache.get(serverId)
  if (!forceRefresh && cached && cached.expires > Date.now()) return cached.data
  const pending = toolOptionsRequests.get(serverId)
  if (!forceRefresh && pending) return pending
  const request = api.get<ToolOptions>(`/servers/${serverId}/tools/options`, { timeout: 20_000 })
    .then(response => {
      toolOptionsCache.set(serverId, { expires: Date.now() + TOOL_OPTIONS_CACHE_MS, data: response.data })
      return response.data
    })
    .finally(() => { toolOptionsRequests.delete(serverId) })
  toolOptionsRequests.set(serverId, request)
  return request
}

export async function runPlayerAction(serverId: number, player: string, action: PlayerAction, message?: string): Promise<ToolResult> {
  return (await api.post<ToolResult>(`/servers/${serverId}/players/${encodeURIComponent(player)}/${action}`, action === 'message' ? { message } : undefined, { timeout: 35_000 })).data
}

export async function runTool(serverId: number, tool: ToolName, payload: Record<string, unknown>): Promise<ToolResult> {
  return (await api.post<ToolResult>(`/servers/${serverId}/tools/${tool}`, payload, { timeout: 60_000 })).data
}

export function apiErrorMessage(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const body = error.response?.data
    if (body?.code === 'INTERNAL_ERROR' && body.request_id) return `${body.message}（请求编号：${body.request_id}）`
    const detail = error.response?.data?.detail
    if (typeof detail === 'string') return detail
    if (Array.isArray(detail)) return detail.map(item => `${item.loc?.slice(1).join('.') || '参数'}：${item.msg}`).join('；')
    if (detail && typeof detail.message === 'string') return detail.message
    if (typeof error.response?.data?.message === 'string') return error.response.data.message
    if (error.code === 'ECONNABORTED' || error.code === 'ERR_NETWORK') return '请求超时或连接中断；操作可能已发送，请核对服务器状态后再试。'
  }
  return error instanceof Error ? error.message : '请求失败，请稍后重试。'
}
