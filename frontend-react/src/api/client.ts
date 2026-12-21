import type { components } from './schema'
export type User = components['schemas']['UserPublic']
export type Server = components['schemas']['ServerPublic']
export type Detail = components['schemas']['ServerDetail']
export type LoginPayload = components['schemas']['LoginRequest']
export type BackupJob = components['schemas']['BackupPublic']
export type BackupCapability = components['schemas']['BackupCapability']
export type NodeSummary = components['schemas']['NodePublic']
export type NodeCreate = components['schemas']['NodeCreate']
export type NodeUpdate = components['schemas']['NodeUpdate']
export type PlayerList = components['schemas']['PlayerListResponse']
export type ResourceEntry = components['schemas']['ResourceEntry']
export type ToolOptions = components['schemas']['ToolOptions']
export type ToolName = 'give' | 'effect' | 'teleport' | 'fill' | 'locate'
export type PlayerAction = 'kick' | 'ban' | 'pardon' | 'message'
export type ToolResult = components['schemas']['ToolResult']
export type RuleDefinition = components['schemas']['RuleDefinition']
export type RuleCatalog = components['schemas']['RuleCatalog']
export type RuleCurrent = components['schemas']['RuleCurrent']
export type WhitelistSnapshot = components['schemas']['WhitelistSnapshot']

// The native runtime is configured independently of the legacy MCSManager API.
// Keep its string ID namespace explicit: these IDs are never numeric panel IDs.
export type NativeRuntimeHealth = { service: 'mc-runtime'; api_version: 'v1'; status: 'ok'; capabilities: string[]; platform?: string }
export type NativeInstance = { version?: string; java_major?: number; id: string; name: string; jar: string; memory_mb: number; port: number; state: string; ready: boolean; pid?: number; exit_code: number | null; recovery_required: boolean }
export type NativeRegistration = { id: string; name: string; jar: string; memory_mb: number; port: number; confirm: true }
export type NativeVersionCheck = { id: string; java_major: number; available_java: number[]; supported: boolean; size: number }
export type NativeGameVersion = { id: string; type: 'release' }
export type NativeInstallJob = { id: string; instance_id: string; version: string; state: 'queued'|'downloading'|'installing'|'completed'|'failed'; progress: number; message: string; error?: string; downloaded_bytes: number; total_bytes: number; bytes_per_second: number; created_at: string }
export type NativeLogPage = { epoch: string; next_cursor: number; truncated: boolean; lines: { seq: number; text: string }[] }
export type NativePlayers = { players: string[]; online_count: number; max_players: number; refreshed: boolean }
export type NativeWhitelist = { enabled: boolean | null; entries: { uuid: string; name: string }[]; source: string }
export type NativeGamerule = { name: string; value: string; refreshed: true }
export type NativeBackup = { id: string; created_at: string; bytes: number; sha256: string }
export type NativeBackupSchedule = { enabled: boolean; interval_hours: number; retention: number; last_run: string | null; next_run: string | null; last_error?: string }
export type NativeFileEntry = { name: string; path: string; directory: boolean; bytes: number; modified_at: string }
export type NativeFileContent = { path: string; content: string; bytes: number; modified_at: string; revision: string }
export type NativeAction = { success: boolean; data?: unknown }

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
export const createNode = (payload: NodeCreate) => request<NodeSummary>('/nodes', { method: 'POST', body: JSON.stringify(payload) })
export const updateNode = (id: number, payload: NodeUpdate) => request<NodeSummary>(`/nodes/${id}`, { method: 'PATCH', body: JSON.stringify(payload) })
export const deleteNode = (id: number) => request<void>(`/nodes/${id}`, { method: 'DELETE' })
export const testNode = (id: number) => request<components['schemas']['NodeConnectionResult']>(`/nodes/${id}/test`, { method: 'POST' })
export const syncNode = (id: number) => request<Server[]>(`/nodes/${id}/sync`, { method: 'POST' })
export const checkHealth = (signal?: AbortSignal) => request<{ status: string; database: string }>('/health', { signal })
export const getServer = (id: string, refresh = false, signal?: AbortSignal) => request<Detail>(`/servers/${id}${refresh ? '/status' : ''}`, { signal })
export const runServerAction = (id: string, action: 'start' | 'stop' | 'restart' | 'save') => request<{ success: boolean; action: string; message: string; server: Detail }>(`/servers/${id}/${action}`, { method: 'POST' })
export const getPlayers = (id: number, signal?: AbortSignal) => request<PlayerList>(`/servers/${id}/players`, { signal, timeoutMs: 30_000 })
export const runPlayerAction = (id: number, player: string, action: PlayerAction, message?: string) => request<ToolResult>(`/servers/${id}/players/${encodeURIComponent(player)}/${action}`, { method: 'POST', ...(action === 'message' ? { body: JSON.stringify({ message }) } : {}), timeoutMs: 35_000 })
export const getToolOptions = (id: number, signal?: AbortSignal) => request<ToolOptions>(`/servers/${id}/tools/options`, { signal, timeoutMs: 20_000 })
export const runTool = (id: number, tool: ToolName, payload: Record<string, unknown>) => request<ToolResult>(`/servers/${id}/tools/${tool}`, { method: 'POST', body: JSON.stringify(payload), timeoutMs: 60_000 })
export const resourceIconUrl = (version: string, icon: string) => `/api/v1/catalog/${encodeURIComponent(version)}/icons/${icon.split('/').map(encodeURIComponent).join('/')}`
export const getRules = (id: number) => request<RuleCatalog>(`/servers/${id}/gamerules`, { timeoutMs: 25_000 })
export const getRule = (id: number, name: string) => request<RuleCurrent>(`/servers/${id}/gamerules/${encodeURIComponent(name)}`, { timeoutMs: 40_000 })
export const setRule = (id: number, name: string, value: boolean | number) => request<ToolResult>(`/servers/${id}/gamerules/${encodeURIComponent(name)}`, { method: 'PUT', body: JSON.stringify({ value }), timeoutMs: 25_000 })
export const getWhitelist = (id: number) => request<WhitelistSnapshot>(`/servers/${id}/whitelist`, { timeoutMs: 60_000 })
export const changeWhitelist = (id: number, action: 'on' | 'off' | 'reload' | 'add' | 'remove', player = '') => action === 'remove'
  ? request<ToolResult>(`/servers/${id}/whitelist/players/${encodeURIComponent(player)}`, { method: 'DELETE', timeoutMs: 25_000 })
  : request<ToolResult>(`/servers/${id}/whitelist/${action === 'add' ? 'players' : action}`, { method: 'POST', ...(action === 'add' ? { body: JSON.stringify({ player }) } : {}), timeoutMs: 25_000 })
export const getBackupCapability = (id: number, signal?: AbortSignal) => request<BackupCapability>(`/servers/${id}/backup/capability`, { signal, timeoutMs: 60_000 })
export const getBackups = (id: number, signal?: AbortSignal) => request<BackupJob[]>(`/servers/${id}/backups`, { signal })
export const getBackup = (id: number, jobId: string, signal?: AbortSignal) => request<BackupJob>(`/servers/${id}/backup/${encodeURIComponent(jobId)}`, { signal, timeoutMs: 25_000 })
export const createBackup = (id: number, requestId: string, directories: string[], signal?: AbortSignal) => request<BackupJob>(`/servers/${id}/backup`, { method: 'POST', body: JSON.stringify({ request_id: requestId, directories }), signal, timeoutMs: 60_000 })
export const getNativeRuntimeHealth = (signal?: AbortSignal) => request<NativeRuntimeHealth>('/runtime/health', { signal })
export const listNativeInstances = (signal?: AbortSignal) => request<NativeInstance[]>('/runtime/instances', { signal })
export const getNativeVersions = (signal?: AbortSignal) => request<NativeGameVersion[]>('/runtime/versions', { signal, timeoutMs: 35000 })
export const checkNativeVersion = (version: string, signal?: AbortSignal) => request<NativeVersionCheck>(`/runtime/versions/${encodeURIComponent(version)}`, { signal, timeoutMs: 35000 })
export const listNativeInstalls = (signal?: AbortSignal) => request<NativeInstallJob[]>('/runtime/installs', { signal })
export const beginNativeInstall = (payload: {id:string;name:string;version:string;memory_mb:number;port:number;eula_accepted:true}) => request<NativeInstallJob>('/runtime/installs', { method:'POST', body:JSON.stringify({...payload,confirm:true}) })
export const getNativeInstall = (jobId:string,signal?:AbortSignal) => request<NativeInstallJob>(`/runtime/installs/${encodeURIComponent(jobId)}`,{signal})
export const getNativeInstance = (id: string, signal?: AbortSignal) => request<NativeInstance>(`/runtime/instances/${encodeURIComponent(id)}`, { signal })
export const registerNativeInstance = (payload: NativeRegistration) => request<{ success: boolean; data: NativeInstance }>('/runtime/instances', { method: 'POST', body: JSON.stringify(payload) })
export const changeNativePort = (id: string, port: number) => request<{success:boolean;data:NativeInstance}>(`/runtime/instances/${encodeURIComponent(id)}/port`, {method:'POST',body:JSON.stringify({port,confirm:true})})
export const getNativeLogs = (id: string, after = 0, epoch = '', signal?: AbortSignal) => request<NativeLogPage>(`/runtime/instances/${encodeURIComponent(id)}/logs?after=${after}${epoch ? `&epoch=${encodeURIComponent(epoch)}` : ''}`, { signal })
export const getNativePlayers = (id: string, signal?: AbortSignal) => request<NativePlayers>(`/runtime/instances/${encodeURIComponent(id)}/players`, { signal })
export const getNativeWhitelist = (id: string, signal?: AbortSignal) => request<NativeWhitelist>(`/runtime/instances/${encodeURIComponent(id)}/whitelist`, { signal })
export const updateNativeWhitelist = (id: string, action: 'on'|'off'|'reload'|'add'|'remove', player?: string) => request<{success:boolean}>(`/runtime/instances/${encodeURIComponent(id)}/whitelist`, { method:'POST', body:JSON.stringify({action,...(player?{player}:{}),confirm:true}) })
export type Preparation = { preparation?: 'pending' | 'failed' }
export const getNativeRules = (id: string) => request<RuleCatalog & Preparation>(`/runtime/instances/${encodeURIComponent(id)}/gamerules`)
export type LocationResult = { target: string; status: 'found' | 'not_found' | 'invalid' | 'timeout' | 'log_gap'; coordinates: string; distance: string }
export const locateNative = (id: string, kind: 'structure' | 'biome' | 'poi', target: string) =>
  request<LocationResult>(`/runtime/instances/${encodeURIComponent(id)}/locate`, { method: 'POST', body: JSON.stringify({ kind, target, confirm: true }), timeoutMs: 25000 })
export const getNativeGamerule = (id: string, name: string) => request<NativeGamerule>(`/runtime/instances/${encodeURIComponent(id)}/gamerules/${encodeURIComponent(name)}`)
export const setNativeGamerule = (id: string, name: string, value: string) => request<NativeGamerule>(`/runtime/instances/${encodeURIComponent(id)}/gamerules/${encodeURIComponent(name)}`, { method:'PUT', body:JSON.stringify({value}) })
export const getNativeBackups = (id: string, signal?: AbortSignal) => request<NativeBackup[]>(`/runtime/instances/${encodeURIComponent(id)}/backups`, { signal })
export const getNativeCatalog = (id: string, signal?: AbortSignal) => request<ToolOptions & Preparation>(`/runtime/instances/${encodeURIComponent(id)}/catalog`, { signal })
export const getNativeBackupSchedule = (id: string, signal?: AbortSignal) => request<NativeBackupSchedule>(`/runtime/instances/${encodeURIComponent(id)}/backup-schedule`, { signal })
export const setNativeBackupSchedule = (id: string, value: Pick<NativeBackupSchedule, 'enabled'|'interval_hours'|'retention'>) => request<NativeBackupSchedule>(`/runtime/instances/${encodeURIComponent(id)}/backup-schedule`, { method: 'PUT', body: JSON.stringify(value) })
export const listNativeFiles = (id: string, path = '', signal?: AbortSignal) => request<NativeFileEntry[]>(`/runtime/instances/${encodeURIComponent(id)}/files?path=${encodeURIComponent(path)}`, { signal })
export const readNativeFile = (id: string, path: string, signal?: AbortSignal) => request<NativeFileContent>(`/runtime/instances/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}`, { signal })
export const writeNativeFile = (id: string, path: string, content: string, revision: string) => request<{success:boolean}>(`/runtime/instances/${encodeURIComponent(id)}/file`, { method: 'PUT', body: JSON.stringify({path,content,revision}), timeoutMs: 25000 })
export const runNativeAction = (id: string, action: 'start' | 'stop' | 'restart' | 'command' | 'backups' | 'restore', extra: { command?: string; backup_id?: string } = {}) => request<NativeAction>(`/runtime/instances/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: JSON.stringify({ ...extra, confirm: true }), timeoutMs: 65_000 })
