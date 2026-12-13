import type { components } from './schema'
export type User = components['schemas']['UserPublic']
export type Server = components['schemas']['ServerPublic']
export type Detail = components['schemas']['ServerDetail']
export type LoginPayload = components['schemas']['LoginRequest']
export type BackupJob = components['schemas']['BackupPublic']
export type BackupCapability = components['schemas']['BackupCapability']
export type NodeSummary = components['schemas']['NodePublic']

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public requestId: string | null,
    public detail: unknown,
  ) { super(message) }
}

export async function request<T>(path: string, options: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const timeout = new AbortController()
  const { timeoutMs = 15_000, ...requestOptions } = options
  const timer = setTimeout(() => timeout.abort(), timeoutMs)
  const abort = () => timeout.abort()
  options.signal?.addEventListener('abort', abort, { once: true })
  if (options.signal?.aborted) timeout.abort()
  try {
    const response = await fetch(`/api/v1${path}`, {
      ...requestOptions, credentials: 'include', cache: 'no-store', signal: timeout.signal,
      headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers },
    })
    if (response.status === 204) return undefined as T
    const body: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const error = body && typeof body === 'object' ? body as Record<string, unknown> : {}
      throw new ApiError(response.status, typeof error.code === 'string' ? error.code : `HTTP_${response.status}`,
        typeof error.message === 'string' ? error.message : '请求失败，请稍后重试。',
        typeof error.request_id === 'string' ? error.request_id : response.headers.get('X-Request-ID'), error.detail)
    }
    return body as T
  } catch (error) {
    if (options.signal?.aborted || error instanceof ApiError) throw error
    throw new ApiError(0, 'NETWORK_ERROR', '请求超时或连接中断，请核对状态后再试。', null, null)
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', abort)
  }
}
export const me = (signal?: AbortSignal) => request<User>('/auth/me', { signal })
export const login = (payload: LoginPayload) => request<components['schemas']['LoginResponse']>('/auth/login', { method: 'POST', body: JSON.stringify(payload) })
export const logout = () => request<void>('/auth/logout', { method: 'POST' })
export const listServers = (signal?: AbortSignal) => request<Server[]>('/servers', { signal })
export const listNodes = (signal?: AbortSignal) => request<NodeSummary[]>('/nodes', { signal })
export const checkHealth = (signal?: AbortSignal) => request<{ status: string; database: string }>('/health', { signal })
export const getServer = (id: string, refresh = false, signal?: AbortSignal) => request<Detail>(`/servers/${id}${refresh ? '/status' : ''}`, { signal })
export const getBackupCapability = (id: number, signal?: AbortSignal) => request<BackupCapability>(`/servers/${id}/backup/capability`, { signal, timeoutMs: 60_000 })
export const getBackups = (id: number, signal?: AbortSignal) => request<BackupJob[]>(`/servers/${id}/backups`, { signal })
export const getBackup = (id: number, jobId: string, signal?: AbortSignal) => request<BackupJob>(`/servers/${id}/backup/${encodeURIComponent(jobId)}`, { signal, timeoutMs: 25_000 })
export const createBackup = (id: number, requestId: string, directories: string[], signal?: AbortSignal) => request<BackupJob>(`/servers/${id}/backup`, { method: 'POST', body: JSON.stringify({ request_id: requestId, directories }), signal, timeoutMs: 60_000 })
