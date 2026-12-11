import type { components } from './schema'
export type User = components['schemas']['UserPublic']
export type Server = components['schemas']['ServerPublic']
export type Detail = components['schemas']['ServerDetail']
export type LoginPayload = components['schemas']['LoginRequest']

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public requestId: string | null,
    public detail: unknown,
  ) { super(message) }
}

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), 15_000)
  const abort = () => timeout.abort()
  options.signal?.addEventListener('abort', abort, { once: true })
  if (options.signal?.aborted) timeout.abort()
  try {
    const response = await fetch(`/api/v1${path}`, {
      ...options, credentials: 'include', cache: 'no-store', signal: timeout.signal,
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
export const getServer = (id: string, refresh = false, signal?: AbortSignal) => request<Detail>(`/servers/${id}${refresh ? '/status' : ''}`, { signal })
