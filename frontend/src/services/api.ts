import axios from 'axios'

function defaultApiBaseUrl(): string {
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
