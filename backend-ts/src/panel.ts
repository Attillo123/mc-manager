export class PanelError extends Error {
  constructor(public code: string, message: string, public statusCode?: number) { super(message) }
}
export type RemoteInstance = { daemon_id: string; instance_id: string; name: string; status: string; reported_version: string | null }
export type RemoteDetail = RemoteInstance & { instance_type: string | null; current_players: number | null; max_players: number | null; process_info: Record<string, unknown> | null; disk_usage: number | null }
export type LifecycleAction = 'start' | 'stop' | 'restart' | 'save'
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const truth = (value: unknown): boolean => !!value && !(Array.isArray(value) && !value.length) && !(object(value) && !Object.keys(value).length)
const string = (value: unknown): string => value === null ? 'None' : value === true ? 'True' : value === false ? 'False' : String(value)
const version = (value: unknown) => typeof value === 'string' ? value.trim() || null : null
function integer(value: unknown): number | null {
  if (typeof value === 'boolean' || value == null) return null
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : null
  if (typeof value === 'string' && /^[+-]?[0-9](?:_?[0-9])*$/.test(value.trim())) return Number(value.trim().replaceAll('_', ''))
  return null
}
export class PanelClient {
  constructor(private base: string, private key: string, private fetchPanel: typeof fetch = fetch, private timeoutMs = 15000) {}
  private async request(path: string, params: Record<string, string | number> = {}, options: { signal?: AbortSignal; target?: string; body?: unknown; timeoutMs?: number } = {}): Promise<unknown> {
    const url = new URL(`${this.base.replace(/\/+$/, '')}${path}`)
    url.searchParams.set('apikey', this.key)
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value))
    let response: Response
    try {
      response = await this.fetchPanel(url, { method: options.body !== undefined ? 'POST' : options.target ? 'PUT' : 'GET', ...(options.target ? { body: JSON.stringify({ target: options.target }) } : options.body !== undefined ? { body: JSON.stringify(options.body) } : {}), redirect: 'manual', signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs)]) : AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs), headers: { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json; charset=utf-8' } })
    } catch (failure) {
      if (failure instanceof Error && ['TimeoutError', 'AbortError'].includes(failure.name)) throw new PanelError('REMOTE_TIMEOUT', '连接 MCSManager 超时')
      throw new PanelError('REMOTE_UNREACHABLE', '无法连接 MCSManager')
    }
    if (response.status >= 400) {
      if ([401, 403].includes(response.status)) throw new PanelError('REMOTE_AUTH_FAILED', 'MCSManager API Key 无效，或当前地址不是 Panel API 地址', response.status)
      throw new PanelError('REMOTE_HTTP_ERROR', 'MCSManager HTTP 请求失败', response.status)
    }
    let body: unknown
    try { body = await response.json() } catch (failure) {
      if (failure instanceof Error && ['TimeoutError', 'AbortError'].includes(failure.name)) throw new PanelError('REMOTE_TIMEOUT', '连接 MCSManager 超时')
      throw new PanelError('REMOTE_INVALID_RESPONSE', 'MCSManager 返回了无效 JSON')
    }
    if (!object(body) || body.status !== 200) {
      if (object(body) && [401, 403].includes(Number(body.status)) && typeof body.status === 'number') throw new PanelError('REMOTE_AUTH_FAILED', 'MCSManager API Key 无效，或当前地址不是 Panel API 地址', body.status)
      if (object(body) && Number.isInteger(body.status)) throw new PanelError('REMOTE_API_ERROR', 'MCSManager API 返回错误', Number(body.status))
      throw new PanelError('REMOTE_API_ERROR', 'MCSManager API 返回错误')
    }
    return body.data
  }
  async lifecycle(daemon: string, instance: string, action: LifecycleAction) {
    const paths = { start: '/api/protected_instance/open', stop: '/api/protected_instance/stop', restart: '/api/protected_instance/restart', save: '/api/protected_instance/command' }
    if (!Object.hasOwn(paths, action)) throw new Error('Unsupported lifecycle action')
    const data = await this.request(paths[action], { daemonId: daemon, uuid: instance, ...(action === 'save' ? { command: 'save-all' } : {}) })
    if (action === 'save' && data !== true && !(object(data) && Object.keys(data).length === 1 && data.instanceUuid === instance)) throw new PanelError('REMOTE_COMMAND_REJECTED', 'MCSManager 未确认命令发送成功')
    return { success: true, message: { start: '启动请求已发送', stop: '停止请求已发送', restart: '重启请求已发送', save: '命令已发送' }[action] }
  }
  async gameCommand(daemon:string,instance:string,command:string,signal?:AbortSignal) {
    const data=await this.request('/api/protected_instance/command',{daemonId:daemon,uuid:instance,command},{signal})
    if(data!==true && !(object(data)&&Object.keys(data).length===1&&data.instanceUuid===instance)) throw new PanelError('REMOTE_COMMAND_REJECTED','MCSManager 未确认命令发送成功')
  }
  async outputLog(daemon: string, instance: string, signal?: AbortSignal): Promise<string> {
    const data = await this.request('/api/protected_instance/outputlog', { daemonId: daemon, uuid: instance, size: '64KB' }, { signal })
    if (typeof data !== 'string') throw new PanelError('REMOTE_INVALID_RESPONSE', '实例输出日志响应格式不正确')
    return data
  }
  async readGameFile(daemon: string, instance: string, target: '/server.properties' | '/whitelist.json', signal?: AbortSignal): Promise<string> {
    if (!['/server.properties', '/whitelist.json'].includes(target)) throw new Error('Unsupported game file')
    const data = await this.request('/api/files/', { daemonId: daemon, uuid: instance }, { target, signal })
    if (typeof data !== 'string') throw new PanelError('REMOTE_INVALID_RESPONSE', '文件内容响应格式不正确')
    return data
  }
  async daemons() {
    const data = await this.request('/api/service/remote_services_list')
    if (!Array.isArray(data)) throw new PanelError('REMOTE_INVALID_RESPONSE', '节点列表响应格式不正确')
    return data.filter(row => object(row) && truth(row.uuid)).map(row => ({ id: string(row.uuid), available: truth(row.available) }))
  }
  async test() {
    const rows = await this.daemons()
    return { success: true, message: 'MCSManager 连接成功', daemon_count: rows.length }
  }
  async instances(): Promise<RemoteInstance[]> {
    const result: RemoteInstance[] = []
    for (const daemon of await this.daemons()) {
      if (!daemon.available) continue
      for (let page = 1;; page++) {
        const data = await this.request('/api/service/remote_service_instances', { daemonId: daemon.id, page, page_size: 50 })
        if (!object(data)) throw new PanelError('REMOTE_INVALID_RESPONSE', '实例列表响应格式不正确')
        const rows = truth(data.data) ? data.data : []
        if (!Array.isArray(rows)) throw new PanelError('REMOTE_INVALID_RESPONSE', '实例列表响应格式不正确')
        for (const row of rows) {
          if (!object(row) || !truth(row.instanceUuid)) continue
          const config = object(row.config) ? row.config : {}
          const info = object(row.info) ? row.info : {}
          result.push({ daemon_id: daemon.id, instance_id: string(row.instanceUuid), name: string(truth(config.nickname) ? config.nickname : row.instanceUuid), status: string('status' in row ? row.status : 'unknown'), reported_version: version(info.version) })
        }
        const maximum = truth(data.maxPage) ? integer(data.maxPage) : page
        if (maximum === null) throw new Error('Invalid pagination')
        if (page >= maximum) break
      }
    }
    return result
  }
  async detail(daemon: string, instance: string): Promise<RemoteDetail> {
    const data = await this.request('/api/instance', { daemonId: daemon, uuid: instance })
    if (!object(data)) throw new PanelError('REMOTE_INVALID_RESPONSE', '实例详情响应格式不正确')
    const config = object(data.config) ? data.config : {}
    const info = object(data.info) ? data.info : {}
    return { daemon_id: daemon, instance_id: string(truth(data.instanceUuid) ? data.instanceUuid : instance), name: string(truth(config.nickname) ? config.nickname : instance), instance_type: config.type == null ? null : string(config.type), status: string('status' in data ? data.status : 'unknown'), reported_version: version(info.version), current_players: integer(info.currentPlayers), max_players: integer(info.maxPlayers), process_info: object(data.processInfo) ? data.processInfo : null, disk_usage: integer(data.space) }
  }
  async fileStatus(daemon: string, instance: string): Promise<number> {
    const data = await this.request('/api/files/status', { daemonId: daemon, uuid: instance })
    if (!object(data) || !Number.isInteger(data.instanceFileTask) || Number(data.instanceFileTask) < 0) throw new PanelError('REMOTE_INVALID_RESPONSE', '文件任务状态响应格式不正确')
    return Number(data.instanceFileTask)
  }
  async rootDirectories(daemon: string, instance: string): Promise<string[]> {
    const names: string[] = []
    for (let page = 0; page < 20; page++) {
      const data = await this.request('/api/files/list', { daemonId: daemon, uuid: instance, target: '/', page, page_size: 100 })
      if (!object(data) || !Array.isArray(data.items) || !Number.isInteger(data.total)) throw new PanelError('REMOTE_INVALID_RESPONSE', '文件列表响应格式不正确')
      for (const row of data.items) {
        if (!object(row) || typeof row.name !== 'string' || !Number.isInteger(row.type)) throw new PanelError('REMOTE_INVALID_RESPONSE', '文件列表条目格式不正确')
        if (row.type === 0) names.push(row.name)
      }
      if ((page + 1) * 100 >= Number(data.total)) return [...new Set(names)].sort()
    }
    throw new PanelError('REMOTE_DIRECTORY_LIMIT', '实例根目录条目过多，请在 MCSManager 中整理后重试')
  }
  async compressBackup(daemon: string, instance: string, archive: string, directories: string[], signal: AbortSignal): Promise<void> {
    const data = await this.request('/api/files/compress', { daemonId: daemon, uuid: instance }, {
      body: { type: 1, code: 'utf-8', source: archive, targets: directories.map(name => `/${name}`) }, signal, timeoutMs: 1_800_000,
    })
    if (data !== true) throw new PanelError('REMOTE_BACKUP_UNCONFIRMED', 'MCSManager 未确认压缩完成')
  }
}
