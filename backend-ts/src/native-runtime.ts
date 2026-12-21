export type RuntimeCapability = 'instances.read' | 'instances.register' | 'instances.install' | 'lifecycle.start' | 'lifecycle.stop' | 'lifecycle.restart' | 'console.command' | 'logs.read' | 'players.read' | 'whitelist.read' | 'whitelist.write' | 'gamerules.read' | 'gamerules.write' | 'backup.create' | 'backup.read' | 'backup.restore' | 'files.read' | 'files.write'
export type RuntimeInstanceState = 'unknown' | 'stopped' | 'starting' | 'running' | 'stopping' | 'failed' | 'recovery-required'
export type RuntimeErrorCode = 'INVALID_REQUEST' | 'NOT_FOUND' | 'UNAVAILABLE' | 'UNAUTHORIZED' | 'UNSUPPORTED' | 'BUSY' | 'TIMEOUT' | 'RESULT_UNKNOWN' | 'CONFLICT' | 'INTERNAL'

export class RuntimeError extends Error {
  readonly info: { code: RuntimeErrorCode; message: string; retryable: boolean }
  constructor(info: { code: RuntimeErrorCode; message: string; retryable: boolean }) {
    super(info.message)
    this.info = info
  }
}

export interface NativeInstanceRegistration { id: string; name: string; jar: string; memoryMb: number; port?: number }
export type NativeVersionCheck = { id: string; java_major: number; available_java: number[]; supported: boolean; size: number }
export interface NativeGameVersion { id: string; type: 'release' }
export interface NativeInstallJob { id: string; instance_id: string; version: string; state: 'queued'|'downloading'|'installing'|'completed'|'failed'; progress: number; message: string; error?: string; downloaded_bytes: number; total_bytes: number; bytes_per_second: number; created_at: string }
export interface RuntimeProvider { id: string; kind: 'native-java'; displayName: string; protocolVersion: 1; capabilities: readonly RuntimeCapability[]; platform?: string }
export interface RuntimeHealth { service: 'mc-runtime'; api_version: 'v1'; status: 'ok'; capabilities: string[]; platform?: string }
export interface RuntimeInstance { ref: { id: string; providerId: string; name: string; version: string | null }; javaMajor?: number; jar: string; memoryMb: number; port: number; state: RuntimeInstanceState; ready: boolean; pid: number | null; exitCode: number | null; recoveryRequired: boolean; playersOnline: null; lastError: null }
export type RuntimeAction = 'start' | 'stop' | 'restart' | 'command' | 'backup' | 'restore'
export interface RuntimeActionRequest { requestId: string; instanceId: string; action: RuntimeAction; command?: string; backupId?: string; confirmation: boolean }
export interface RuntimeActionResult { requestId: string; status: 'accepted' | 'completed'; state: RuntimeInstanceState; message: string; data?: unknown }
export interface RuntimeLogQuery { epoch: string | null; cursor: number; limit: number }
export interface RuntimeLogPage { epoch: string; nextCursor: number; truncated: boolean; lines: { sequence: number; text: string }[] }
export interface RuntimePlayers { players: string[]; onlineCount: number; maxPlayers: number; refreshed: boolean }
export interface RuntimeBackup { id: string; createdAt: string; sizeBytes: number; sha256: string }
export interface RuntimeBackupSchedule { enabled: boolean; intervalHours: number; retention: number; lastRun: string | null; nextRun: string | null; lastError?: string }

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
  port: number
  java_major?: number
  version?: string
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
    || (value.java_major !== undefined && !Number.isInteger(value.java_major)) || (value.version !== undefined && typeof value.version !== 'string')
    || !Number.isInteger(value.memory_mb) || typeof value.port !== 'number' || !Number.isInteger(value.port) || value.port < 25565 || value.port > 25664 || typeof value.state !== 'string' || !states.has(value.state as RuntimeInstanceState)
    || typeof value.ready !== 'boolean' || !(value.pid === undefined || Number.isInteger(value.pid))
    || !(value.exit_code === null || Number.isInteger(value.exit_code)) || typeof value.recovery_required !== 'boolean') {
    throw new RuntimeError({ code: 'UNAVAILABLE', message: '原生运行服务返回了无效的实例状态', retryable: false })
  }
}

function mapInstance(value: unknown, providerId: string): RuntimeInstance {
  remoteStatus(value)
  return {
    ref: { id: value.id, providerId, name: value.name, version: value.version ?? null },
    ...(value.java_major ? { javaMajor: value.java_major } : {}),
    jar: value.jar,
    memoryMb: value.memory_mb,
    port: value.port,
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
      const uncertainWrite = timeout && ['POST', 'PUT', 'DELETE'].includes(options.method ?? 'GET')
      throw new RuntimeError({ code: uncertainWrite ? 'RESULT_UNKNOWN' : timeout ? 'TIMEOUT' : 'UNAVAILABLE', message: timeout ? '原生运行服务请求超时，写操作结果需要核对。' : '原生运行服务暂不可用。', retryable: false })
    }

    if (!response.ok) {
      const remoteCode = await this.readErrorCode(response)
      const code = codeForStatus(response.status)
      const writeOutcomeUnknown = ['POST', 'PUT', 'DELETE'].includes(options.method ?? 'GET') && response.status >= 500
      const safeCode: RuntimeError['info']['code'] = writeOutcomeUnknown ? 'RESULT_UNKNOWN'
        : response.status === 409 && ['INSTANCE_BUSY', 'INSTANCE_RUNNING'].includes(remoteCode) ? 'BUSY' : code
      const messages = new Map([
        ['GAMERULE_QUERY_UNCONFIRMED', '没有收到匹配的规则回执，请重新读取当前值。'],
        ['GAMERULE_LOG_GAP', '日志已截断，请重新读取当前值。'],
        ['PORT_UNAVAILABLE', '该游戏端口已被其他实例或安装任务占用，请更换端口。'],
        ['INSTANCE_MUST_BE_STOPPED', '请先停止实例，再修改游戏端口。'],
        ['INVALID_PORT', '游戏端口必须是 25565–25664 之间的整数。'],
        ['SERVER_PROPERTIES_UNREADABLE', '无法读取 server.properties，请检查文件类型和大小。'],
        ['INSTANCE_EXISTS', '此实例 ID 已登记或正在安装，请更换 ID。'],
        ['INSTANCE_DIRECTORY_EXISTS', '同名目录已存在，请更换 ID 或登记已有目录。'],
        ['INSTANCE_LIMIT', '已达到 64 个原生实例的上限。'], ['NOT_RUNNING', '实例尚未运行。'],
        ['ALREADY_RUNNING', '实例已经在运行。'], ['EULA_REQUIRED', '请先在实例目录确认 Minecraft EULA。'],
        ['JAR_REQUIRED', '未找到有效的服务端 JAR 文件。'], ['INSTANCE_DIRECTORY_REQUIRED', '请先准备对应的实例目录。'],
        ['VERSION_NOT_AVAILABLE', '所选正式版本不可用。'], ['SERVER_JAR_UNAVAILABLE', '该版本没有官方服务端文件。'],
        ['UNSUPPORTED_JAVA_VERSION', '当前运行时缺少此版本需要的 Java。'], ['DOWNLOAD_FAILED', '无法读取 Mojang 官方文件，请稍后重试。'],
        ['INSTALL_NOT_FOUND', '找不到该安装任务。'], ['VERSION_METADATA_INVALID', '官方版本信息不完整。'],
        ['VERSION_METADATA_CHECKSUM_MISMATCH', '官方版本信息校验失败。'],
      ])
      const message = (writeOutcomeUnknown ? undefined : messages.get(remoteCode)) ?? (safeCode === 'NOT_FOUND' ? '原生实例不存在。'
        : safeCode === 'CONFLICT' ? '当前实例状态不允许此操作，请刷新后重试。'
        : safeCode === 'BUSY' ? '原生实例正在执行其他操作。'
          : safeCode === 'INVALID_REQUEST' ? '原生运行服务拒绝了请求参数。'
            : safeCode === 'RESULT_UNKNOWN' ? '原生写操作未取得可靠回执，请先查询实例状态。' : '原生运行服务暂不可用。')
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

  async versions(signal?: AbortSignal): Promise<NativeGameVersion[]> {
    const value: unknown = await this.request('/v1/versions', { signal, timeoutMs: 30000 })
    if (!Array.isArray(value) || value.some(v => !record(v) || typeof v.id !== 'string' || v.type !== 'release')) throw new RuntimeError({ code: 'UNAVAILABLE', message: '版本列表响应无效。', retryable: false })
    return value as NativeGameVersion[]
  }

  async checkVersion(version: string, signal?: AbortSignal): Promise<NativeVersionCheck> {
    const v = await this.request(`/v1/versions/${encodeURIComponent(version)}`, { signal, timeoutMs: 30000 })
    if (!record(v) || v.id !== version || !Number.isInteger(v.java_major) || !Number.isInteger(v.size) || typeof v.supported !== 'boolean'
      || !Array.isArray(v.available_java) || !v.available_java.every(Number.isInteger)) {
      throw new RuntimeError({ code: 'UNAVAILABLE', message: '版本预检响应无效。', retryable: false })
    }
    return v as NativeVersionCheck
  }

  async installs(signal?: AbortSignal): Promise<NativeInstallJob[]> {
    const jobs = await this.request('/v1/installs', { signal })
    if (!Array.isArray(jobs)) throw new RuntimeError({ code: 'UNAVAILABLE', message: '任务列表无效。', retryable: false })
    return jobs.map(job => this.installJob(job))
  }

  async beginInstall(input: { id: string; name: string; version: string; memory_mb: number; port?: number; eula_accepted: true }, signal?: AbortSignal): Promise<NativeInstallJob> {
    const value: unknown = await this.request('/v1/installs', { method: 'POST', body: { ...input, confirm: true }, signal })
    if (!record(value) || value.success !== true || !record(value.data)) throw new RuntimeError({ code: 'RESULT_UNKNOWN', message: '安装任务状态无法确认，请重新查询。', retryable: false })
    return this.installJob(value.data)
  }

  async installStatus(jobId: string, signal?: AbortSignal): Promise<NativeInstallJob> {
    return this.installJob(await this.request(`/v1/installs/${encodeURIComponent(jobId)}`, { signal }))
  }

  private installJob(value: unknown): NativeInstallJob {
    if (!record(value) || typeof value.id !== 'string' || typeof value.instance_id !== 'string' || typeof value.version !== 'string' || !['queued','downloading','installing','completed','failed'].includes(String(value.state)) || typeof value.created_at !== 'string' || ![value.downloaded_bytes, value.total_bytes, value.bytes_per_second, value.progress].every(n => Number.isSafeInteger(n) && Number(n) >= 0) || typeof value.message !== 'string' || !(value.error === undefined || typeof value.error === 'string')) throw new RuntimeError({ code: 'UNAVAILABLE', message: '安装任务状态无效。', retryable: false })
    return value as unknown as NativeInstallJob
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
    const body: unknown = await this.request('/v1/instances', { method: 'POST', body: { id: input.id, name: input.name, jar: input.jar, memory_mb: input.memoryMb, port: input.port, confirm: true }, signal })
    if (!record(body) || body.success !== true || !('data' in body)) throw new RuntimeError({ code: 'UNAVAILABLE', message: '原生运行服务返回了无效的登记结果。', retryable: false })
    return mapInstance(body.data, this.providerId)
  }

  async setPort(instanceId: string, port: number, signal?: AbortSignal): Promise<RuntimeInstance> {
    const body = await this.request(`/v1/instances/${encodeURIComponent(instanceId)}/port`, { method: 'POST', body: { port, confirm: true }, signal })
    if (!record(body) || body.success !== true || !record(body.data) || body.data.id !== instanceId || body.data.port !== port) {
      throw new RuntimeError({ code: 'RESULT_UNKNOWN', message: '无法确认端口修改结果，请刷新实例详情核对。', retryable: false })
    }
    return mapInstance(body.data, this.providerId)
  }

  async getInstance(instanceId: string, signal?: AbortSignal): Promise<RuntimeInstance> {
    requireCapability(await this.provider(signal), 'instances.read')
    return mapInstance(await this.request(`/v1/instances/${encodeURIComponent(instanceId)}`, { signal }), this.providerId)
  }

  async execute(request: RuntimeActionRequest, signal?: AbortSignal): Promise<RuntimeActionResult> {
    requireCapability(await this.provider(signal), actionCapability(request.action))
    const action = request.action === 'backup' ? 'backups' : request.action
    if (!['start', 'stop', 'restart', 'command', 'backups', 'restore'].includes(action)) throw new RuntimeError({ code: 'UNSUPPORTED', message: `原生运行服务不支持 ${action}`, retryable: false })
    const body: unknown = await this.request(`/v1/instances/${encodeURIComponent(request.instanceId)}/${action}`, {
      method: 'POST',
      body: { confirm: request.confirmation, ...(request.command === undefined ? {} : { command: request.command }), ...(request.backupId === undefined ? {} : { backup_id: request.backupId }) },
      signal,
      timeoutMs: action === 'stop' || action === 'restart' ? 45000 : 15000,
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
    return this.logPage(body)
  }

  private logPage(body: unknown): RuntimeLogPage {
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
    return this.playerList(body)
  }

  private playerList(body: unknown): RuntimePlayers {
    if (!record(body) || !Array.isArray(body.players) || body.players.some(value => typeof value !== 'string') || !Number.isInteger(body.online_count) || !Number.isInteger(body.max_players) || typeof body.refreshed !== 'boolean') {
      throw new RuntimeError({ code: 'UNAVAILABLE', message: '原生运行服务返回了无效玩家列表。', retryable: false })
    }
    return { players: body.players as string[], onlineCount: body.online_count as number, maxPlayers: body.max_players as number, refreshed: body.refreshed }
  }

  async whitelist(instanceId: string, signal?: AbortSignal) {
    requireCapability(await this.provider(signal), 'whitelist.read')
    const body: unknown = await this.request(`/v1/instances/${encodeURIComponent(instanceId)}/whitelist`, { signal })
    if (!record(body) || !(body.enabled === null || typeof body.enabled === 'boolean') || !Array.isArray(body.entries) || body.entries.some(row => !record(row) || typeof row.uuid !== 'string' || typeof row.name !== 'string') || typeof body.source !== 'string') throw new RuntimeError({ code:'UNAVAILABLE',message:'?????????????????',retryable:false })
    return body as { enabled: boolean|null; entries: { uuid:string; name:string }[]; source:string }
  }
  async whitelistAction(instanceId:string, action:string, player?:string) {
    requireCapability(await this.provider(), 'whitelist.write')
    return this.request(`/v1/instances/${encodeURIComponent(instanceId)}/whitelist`, { method:'POST', body:{action,...(player?{player}:{})}, timeoutMs:7000 })
  }
  async locate(instanceId: string, kind: string, target: string) {
    requireCapability(await this.provider(), 'console.command')
    const result = await this.request(`/v1/instances/${encodeURIComponent(instanceId)}/locate`, {
      method: 'POST', body: { kind, target }, timeoutMs: 18000,
    })
    if (!record(result) || result.target !== target || typeof result.status !== 'string' ||
      !['found', 'not_found', 'invalid', 'timeout', 'log_gap'].includes(result.status) ||
      typeof result.coordinates !== 'string' || typeof result.distance !== 'string' ||
      (result.status === 'found' && (!/^-?\d+ (~|-?\d+) -?\d+$/.test(result.coordinates) || !/^\d+$/.test(result.distance)))) {
      throw new RuntimeError({ code: 'UNAVAILABLE', message: '定位服务返回的数据无效。', retryable: false })
    }
    return result
  }
  async gamerule(instanceId:string, name:string, value?:string, signal?:AbortSignal) {
    requireCapability(await this.provider(signal), value === undefined ? 'gamerules.read' : 'gamerules.write')
    const body:unknown = await this.request(`/v1/instances/${encodeURIComponent(instanceId)}/gamerules/${encodeURIComponent(name)}`, { method:value===undefined?'GET':'PUT', ...(value===undefined?{}:{body:{value}}), signal, timeoutMs:7000 })
    if (!record(body) || body.name !== name || typeof body.value !== 'string' || body.refreshed !== true) throw new RuntimeError({code:'UNAVAILABLE',message:'世界规则回执无效。',retryable:false})
    return body as {name:string;value:string;refreshed:true}
  }

  async consoleFrame(instanceId: string, epoch: string, after: number, wait: boolean, signal: AbortSignal) {
    const params = new URLSearchParams({ epoch, after: String(after), wait: wait ? '1' : '0' })
    const body = await this.request(`/v1/instances/${encodeURIComponent(instanceId)}/console`, { params, signal, timeoutMs: 8000 })
    const metric = (v: unknown) => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0)
    const invalid = new RuntimeError({ code: 'UNAVAILABLE', message: '控制台数据无效。', retryable: false })
    if (!record(body) || !metric(body.cpu_percent) || !metric(body.rss_bytes)) throw invalid
    const instance = mapInstance(body.instance, this.providerId)
    const logs = this.logPage(body.logs)
    if (instance.ref.id !== instanceId || !/^[a-f0-9]{1,32}$/.test(logs.epoch) || logs.lines.length > 256 || logs.nextCursor < 0) throw invalid
    const players = body.players === null ? null : this.playerList(body.players)
    return { instance, logs, players, cpu_percent: body.cpu_percent, rss_bytes: body.rss_bytes }
  }

  async listFiles(instanceId: string, filePath = '', signal?: AbortSignal) {
    requireCapability(await this.provider(signal), 'files.read')
    const params = new URLSearchParams(); if (filePath) params.set('path', filePath)
    const body: unknown = await this.request(`/v1/instances/${encodeURIComponent(instanceId)}/files`, { params, signal })
    if (!Array.isArray(body) || body.some(value => !record(value) || typeof value.name !== 'string' || typeof value.path !== 'string' || typeof value.directory !== 'boolean' || !Number.isSafeInteger(value.bytes) || typeof value.modified_at !== 'string')) throw new RuntimeError({ code: 'UNAVAILABLE', message: '????????????????', retryable: false })
    return body as { name: string; path: string; directory: boolean; bytes: number; modified_at: string }[]
  }

  async readFile(instanceId: string, filePath: string, signal?: AbortSignal) {
    requireCapability(await this.provider(signal), 'files.read')
    const params = new URLSearchParams({ path: filePath })
    const body: unknown = await this.request(`/v1/instances/${encodeURIComponent(instanceId)}/file`, { params, signal })
    if (!record(body) || body.path !== filePath || typeof body.content !== 'string' || !Number.isSafeInteger(body.bytes) || typeof body.modified_at !== 'string' || typeof body.revision !== 'string') throw new RuntimeError({ code: 'UNAVAILABLE', message: '????????????????', retryable: false })
    return body as { path: string; content: string; bytes: number; modified_at: string; revision: string }
  }

  async writeFile(instanceId: string, filePath: string, content: string, revision: string, signal?: AbortSignal) {
    requireCapability(await this.provider(signal), 'files.write')
    return this.request(`/v1/instances/${encodeURIComponent(instanceId)}/file`, { method: 'PUT', body: { path: filePath, content, revision }, signal, timeoutMs: 20000 })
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

  async backupSchedule(instanceId: string, schedule?: { enabled: boolean; interval_hours: number; retention: number }, signal?: AbortSignal): Promise<RuntimeBackupSchedule> {
    requireCapability(await this.provider(signal), 'backup.read')
    const body: unknown = await this.request(`/v1/instances/${encodeURIComponent(instanceId)}/backup-schedule`, { method: schedule ? 'PUT' : 'GET', ...(schedule ? { body: schedule } : {}), signal })
    if (!record(body) || typeof body.enabled !== 'boolean' || !Number.isInteger(body.interval_hours) || !Number.isInteger(body.retention) || !(body.last_run === null || typeof body.last_run === 'string') || !(body.next_run === null || typeof body.next_run === 'string') || !(body.last_error === undefined || typeof body.last_error === 'string')) throw new RuntimeError({ code: 'UNAVAILABLE', message: '??????????????????', retryable: false })
    return { enabled: body.enabled, intervalHours: body.interval_hours as number, retention: body.retention as number, lastRun: body.last_run as string | null, nextRun: body.next_run as string | null, ...(typeof body.last_error === 'string' ? { lastError: body.last_error } : {}) }
  }

  async close(): Promise<void> {}
}

function capabilitiesFor(name: string): readonly RuntimeCapability[] {
  return ({
    instances: ['instances.read', 'instances.register', 'instances.install'],
    lifecycle: ['lifecycle.start', 'lifecycle.stop'],
    restart: ['lifecycle.restart'],
    console: ['console.command'],
    logs: ['logs.read'],
    players: ['players.read'],
    whitelist: ['whitelist.read', 'whitelist.write'],
    gamerules: ['gamerules.read', 'gamerules.write'],
    backup: ['backup.create', 'backup.read'],
    restore: ['backup.restore'],
    files: ['files.read', 'files.write'],
  } satisfies Record<string, readonly RuntimeCapability[]>)[name] ?? []
}
