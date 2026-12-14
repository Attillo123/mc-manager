export type RuntimeCapability = 'instances.read' | 'instances.register' | 'lifecycle.start' | 'lifecycle.stop' | 'console.command' | 'logs.read' | 'players.read' | 'backup.create' | 'backup.read' | 'backup.restore'
export type RuntimeInstanceState = 'unknown' | 'stopped' | 'starting' | 'running' | 'stopping' | 'failed' | 'recovery-required'
export type RuntimeErrorCode = 'INVALID_REQUEST' | 'NOT_FOUND' | 'UNAVAILABLE' | 'UNAUTHORIZED' | 'UNSUPPORTED' | 'BUSY' | 'TIMEOUT' | 'RESULT_UNKNOWN' | 'CONFLICT' | 'INTERNAL'

export class RuntimeError extends Error {
  readonly info: { code: RuntimeErrorCode; message: string; retryable: boolean }
  constructor(info: { code: RuntimeErrorCode; message: string; retryable: boolean }) {
    super(info.message)
    this.info = info
  }
}

export interface NativeInstanceRegistration { id: string; name: string; jar: string; memoryMb: number }
export interface RuntimeProvider { id: string; kind: 'native-java'; displayName: string; protocolVersion: 1; capabilities: readonly RuntimeCapability[]; platform?: string }
export interface RuntimeHealth { service: 'mc-runtime'; api_version: 'v1'; status: 'ok'; capabilities: string[]; platform?: string }
export interface RuntimeInstance { ref: { id: string; providerId: string; name: string; version: null }; jar: string; memoryMb: number; state: RuntimeInstanceState; ready: boolean; pid: number | null; exitCode: number | null; recoveryRequired: boolean; playersOnline: null; lastError: null }
export type RuntimeAction = 'start' | 'stop' | 'command' | 'backup' | 'restore'
export interface RuntimeActionRequest { requestId: string; instanceId: string; action: RuntimeAction; command?: string; backupId?: string; confirmation: boolean }
export interface RuntimeActionResult { requestId: string; status: 'accepted' | 'completed'; state: RuntimeInstanceState; message: string; data?: unknown }
export interface RuntimeLogQuery { epoch: string | null; cursor: number; limit: number }
export interface RuntimeLogPage { epoch: string; nextCursor: number; truncated: boolean; lines: { sequence: number; text: string }[] }
export interface RuntimePlayers { players: string[]; onlineCount: number; maxPlayers: number; refreshed: boolean }
export interface RuntimeBackup { id: string; createdAt: string; sizeBytes: number; sha256: string }

const actionCapability = (action: RuntimeAction): RuntimeCapability => action === 'command' ? 'console.command'
  : action === 'backup' ? 'backup.create' : action === 'restore' ? 'backup.restore' : `lifecycle.${action}` as RuntimeCapability

function requireCapability(provider: RuntimeProvider, capability: RuntimeCapability) {
  if (!provider.capabilities.includes(capability)) throw new RuntimeError({ code: 'UNSUPPORTED', message: `原生运行服务不支持 ${capability}`, retryable: false })
}

type ObjectValue = Record<string, unknown>
type WireStatus = {
  id: string
  name: string
  jar: string
  memory_mb: number
  state: RuntimeInstanceState
  ready: boolean
  pid?: number
  exit_code: number | null
  recovery_required: boolean
}

const states = new Set<RuntimeInstanceState>(['unknown', 'stopped', 'starting', 'running', 'stopping', 'failed', 'recovery-required'])
const codeForStatus = (status: number): RuntimeError['info']['code'] => status === 404 ? 'NOT_FOUND'
  : status === 409 ? 'CONFLICT'
    : status === 422 ? 'INVALID_REQUEST'
      : status === 504 ? 'TIMEOUT'
        : status === 401 || status === 403 ? 'UNAUTHORIZED'
          : status >= 500 ? 'UNAVAILABLE' : 'INTERNAL'

function record(value: unknown): value is ObjectValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function remoteStatus(value: unknown): asserts value is WireStatus {
  if (!record(value) || typeof value.id !== 'string' || typeof value.name !== 'string' || typeof value.jar !== 'string'
    || !Number.isInteger(value.memory_mb) || typeof value.state !== 'string' || !states.has(value.state as RuntimeInstanceState)
    || typeof value.ready !== 'boolean' || !(value.pid === undefined || Number.isInteger(value.pid))
    || !(value.exit_code === null || Number.isInteger(value.exit_code)) || typeof value.recovery_required !== 'boolean') {
    throw new RuntimeError({ code: 'UNAVAILABLE', message: '原生运行服务返回了无效的实例状态', retryable: false })
  }
}

function mapInstance(value: unknown, providerId: string): RuntimeInstance {
  remoteStatus(value)
  return {
    ref: { id: value.id, providerId, name: value.name, version: null },
    jar: value.jar,
    memoryMb: value.memory_mb,
    state: value.state,
    ready: value.ready,
    pid: value.pid ?? null,
    exitCode: value.exit_code,
    recoveryRequired: value.recovery_required,
    playersOnline: null,
    lastError: null,
  }
}

export class NativeJavaAdapter {
  readonly providerId = 'native-java'
  private readonly baseUrl: URL

  constructor(baseUrl: string, private readonly token: string, private readonly fetchRuntime: typeof fetch = fetch) {
    this.baseUrl = new URL(baseUrl)
    if (!['http:', 'https:'].includes(this.baseUrl.protocol) || this.baseUrl.username || this.baseUrl.password || this.baseUrl.search || this.baseUrl.hash) {
      throw new Error('Invalid native runtime URL')
    }
    if (token.length < 32 || token.trim() !== token || /[\r\n]/.test(token)) throw new Error('Invalid native runtime token')
    this.baseUrl.pathname = `${this.baseUrl.pathname.replace(/\/+$/, '')}/`
  }

  private url(path: string, params?: URLSearchParams): URL {
    const url = new URL(path.replace(/^\/+/, ''), this.baseUrl)
    if (params) url.search = params.toString()
    return url
  }

  private async request(path: string, options: { method?: string; body?: unknown; params?: URLSearchParams; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<unknown> {
    let response: Response
    try {
      const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs ?? 15000)]) : AbortSignal.timeout(options.timeoutMs ?? 15000)
      response = await this.fetchRuntime(this.url(path, options.params), {
        method: options.method ?? 'GET',
        redirect: 'error',
        signal,
        headers: { Authorization: `Bearer ${this.token}`, ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      })
    } catch (failure) {
      const timeout = failure instanceof Error && ['TimeoutError', 'AbortError'].includes(failure.name)
      const uncertainWrite = timeout && options.method === 'POST'
      throw new RuntimeError({ code: uncertainWrite ? 'RESULT_UNKNOWN' : timeout ? 'TIMEOUT' : 'UNAVAILABLE', message: timeout ? '原生运行服务请求超时，写操作结果需要核对。' : '原生运行服务暂不可用。', retryable: false })
    }

    if (!response.ok) {
      const code = codeForStatus(response.status)
      const writeOutcomeUnknown = options.method === 'POST' && response.status >= 500
      const safeCode: RuntimeError['info']['code'] = writeOutcomeUnknown ? 'RESULT_UNKNOWN'
        : response.status === 409 && ['INSTANCE_BUSY', 'INSTANCE_RUNNING'].includes(await this.readErrorCode(response)) ? 'BUSY' : code
      const message = safeCode === 'NOT_FOUND' ? '原生实例不存在。'
        : safeCode === 'BUSY' ? '原生实例正在执行其他操作。'
          : safeCode === 'INVALID_REQUEST' ? '原生运行服务拒绝了请求参数。'
            : safeCode === 'RESULT_UNKNOWN' ? '原生写操作未取得可靠回执，请先查询实例状态。' : '原生运行服务暂不可用。'
      throw new RuntimeError({ code: safeCode, message, retryable: safeCode === 'UNAVAILABLE' && options.method !== 'POST' })
    }
    try { return await response.json() }
    catch { throw new RuntimeError({ code: 'UNAVAILABLE', message: '原生运行服务返回了无效响应。', retryable: false }) }
  }

  private async readErrorCode(response: Response): Promise<string> {
    try {
      const body: unknown = await response.clone().json()
      return record(body) && record(body.error) && typeof body.error.code === 'string' ? body.error.code : ''
    } catch { return '' }
  }

  async health(signal?: AbortSignal): Promise<RuntimeHealth> {
    const body: unknown = await this.request('/v1/health', { signal })
    if (!record(body) || body.service !== 'mc-runtime' || body.api_version !== 'v1' || body.status !== 'ok' || !Array.isArray(body.capabilities) || body.capabilities.some(value => typeof value !== 'string')) {
      throw new RuntimeError({ code: 'UNAVAILABLE', message: '原生运行服务能力响应无效。', retryable: false })
    }
    return { service: 'mc-runtime', api_version: 'v1', status: 'ok', capabilities: body.capabilities as string[], ...(typeof body.platform === 'string' ? { platform: body.platform } : {}) }
  }

  async provider(signal?: AbortSignal): Promise<RuntimeProvider> {
    const body = await this.health(signal)
    const capabilities = new Set<RuntimeCapability>(body.capabilities.flatMap(value => [...(capabilitiesFor(String(value)))]))
    return { id: this.providerId, kind: 'native-java', displayName: '原生 Java 运行服务', protocolVersion: 1, capabilities: [...capabilities], platform: typeof body.platform === 'string' ? body.platform : undefined }
  }

  async listInstances(signal?: AbortSignal): Promise<readonly RuntimeInstance[]> {
    requireCapability(await this.provider(signal), 'instances.read')
    const body: unknown = await this.request('/v1/instances', { signal })
    if (!Array.isArray(body)) throw new RuntimeError({ code: 'UNAVAILABLE', message: '原生运行服务返回了无效的实例列表。', retryable: false })
    return body.map(value => mapInstance(value, this.providerId))
  }

  async registerInstance(input: NativeInstanceRegistration, signal?: AbortSignal): Promise<RuntimeInstance> {
    requireCapability(await this.provider(signal), 'instances.register')
    const body: unknown = await this.request('/v1/instances', { method: 'POST', body: { id: input.id, name: input.name, jar: input.jar, memory_mb: input.memoryMb, confirm: true }, signal })
    if (!record(body) || !('data' in body)) throw new RuntimeError({ code: 'UNAVAILABLE', message: '原生运行服务返回了无效的登记结果。', retryable: false })
    return mapInstance(body.data, this.providerId)
  }

  async getInstance(instanceId: string, signal?: AbortSignal): Promise<RuntimeInstance> {
    requireCapability(await this.provider(signal), 'instances.read')
    return mapInstance(await this.request(`/v1/instances/${encodeURIComponent(instanceId)}`, { signal }), this.providerId)
  }

  async execute(request: RuntimeActionRequest, signal?: AbortSignal): Promise<RuntimeActionResult> {
    requireCapability(await this.provider(signal), actionCapability(request.action))
    const action = request.action === 'backup' ? 'backups' : request.action
    if (!['start', 'stop', 'command', 'backups', 'restore'].includes(action)) throw new RuntimeError({ code: 'UNSUPPORTED', message: `原生运行服务不支持 ${action}`, retryable: false })
    const body: unknown = await this.request(`/v1/instances/${encodeURIComponent(request.instanceId)}/${action}`, {
      method: 'POST',
      body: { confirm: request.confirmation, ...(request.command === undefined ? {} : { command: request.command }), ...(request.backupId === undefined ? {} : { backup_id: request.backupId }) },
      signal,
      timeoutMs: action === 'stop' ? 45000 : 15000,
    })
    if (!record(body) || body.success !== true) throw new RuntimeError({ code: 'RESULT_UNKNOWN', message: '原生运行服务未确认操作结果，请先查询实例状态。', retryable: false })
    const data = body.data === undefined || body.data === null ? undefined : body.data
    const state = data === undefined || request.action === 'backup' || request.action === 'restore' ? await this.getInstance(request.instanceId, signal) : mapInstance(data, this.providerId)
    return { requestId: request.requestId, status: request.action === 'command' || state.state === 'starting' || state.state === 'stopping' ? 'accepted' : 'completed', state: state.state, message: request.action === 'command' ? '命令已提交，执行结果请查询游戏日志。' : `原生实例操作 ${request.action} 已提交。`, ...(data === undefined ? {} : { data }) }
  }

  async logs(instanceId: string, query: RuntimeLogQuery, signal?: AbortSignal): Promise<RuntimeLogPage> {
    requireCapability(await this.provider(signal), 'logs.read')
    const params = new URLSearchParams({ after: String(query.cursor) })
    if (query.epoch) params.set('epoch', query.epoch)
    const body: unknown = await this.request(`/v1/instances/${encodeURIComponent(instanceId)}/logs`, { params, signal })
    if (!record(body) || typeof body.epoch !== 'string' || !Number.isSafeInteger(body.next_cursor) || typeof body.truncated !== 'boolean' || !Array.isArray(body.lines)) {
      throw new RuntimeError({ code: 'UNAVAILABLE', message: '原生运行服务返回了无效日志窗口。', retryable: false })
    }
    const lines = body.lines.map(value => {
      if (!record(value) || !Number.isSafeInteger(value.seq) || typeof value.text !== 'string') throw new RuntimeError({ code: 'UNAVAILABLE', message: '原生运行服务返回了无效日志条目。', retryable: false })
      return { sequence: value.seq as number, text: value.text }
    })
    return { epoch: body.epoch, nextCursor: body.next_cursor as number, truncated: body.truncated, lines }
  }

  async players(instanceId: string, signal?: AbortSignal): Promise<RuntimePlayers> {
    requireCapability(await this.provider(signal), 'players.read')
    const body: unknown = await this.request(`/v1/instances/${encodeURIComponent(instanceId)}/players`, { signal, timeoutMs: 7000 })
    if (!record(body) || !Array.isArray(body.players) || body.players.some(value => typeof value !== 'string') || !Number.isInteger(body.online_count) || !Number.isInteger(body.max_players) || typeof body.refreshed !== 'boolean') {
      throw new RuntimeError({ code: 'UNAVAILABLE', message: '原生运行服务返回了无效玩家列表。', retryable: false })
    }
    return { players: body.players as string[], onlineCount: body.online_count as number, maxPlayers: body.max_players as number, refreshed: body.refreshed }
  }

  async backups(instanceId: string, signal?: AbortSignal): Promise<readonly RuntimeBackup[]> {
    requireCapability(await this.provider(signal), 'backup.read')
    const body: unknown = await this.request(`/v1/instances/${encodeURIComponent(instanceId)}/backups`, { signal })
    if (!Array.isArray(body)) throw new RuntimeError({ code: 'UNAVAILABLE', message: '原生运行服务返回了无效备份列表。', retryable: false })
    return body.map(value => {
      if (!record(value) || typeof value.id !== 'string' || typeof value.created_at !== 'string' || !Number.isSafeInteger(value.bytes) || typeof value.sha256 !== 'string') {
        throw new RuntimeError({ code: 'UNAVAILABLE', message: '原生运行服务返回了无效备份记录。', retryable: false })
      }
      return { id: value.id, createdAt: value.created_at, sizeBytes: value.bytes as number, sha256: value.sha256 }
    })
  }

  async close(): Promise<void> {}
}

function capabilitiesFor(name: string): readonly RuntimeCapability[] {
  return ({
    instances: ['instances.read', 'instances.register'],
    lifecycle: ['lifecycle.start', 'lifecycle.stop'],
    console: ['console.command'],
    logs: ['logs.read'],
    players: ['players.read'],
    backup: ['backup.create', 'backup.read'],
    restore: ['backup.restore'],
  } satisfies Record<string, readonly RuntimeCapability[]>)[name] ?? []
}
