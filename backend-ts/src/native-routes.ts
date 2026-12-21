import { prepareVersion, withPreparation } from './version-data.js'
import { sharedCatalog } from './catalog.js'
import { loadRules, ruleName, requireRule, buildRule } from './game-rules.js'
import websocket from '@fastify/websocket'
import { setTimeout as delay } from 'node:timers/promises'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { NativeJavaAdapter, RuntimeError, type RuntimeInstance } from './native-runtime.js'
import type { AuthSettings, UserStore } from './users.js'
import { currentUser, HttpFailure } from './users.js'
import { jsonFloatFields } from './input.js'

type Issue = { type: string; loc: (string | number)[]; msg: string }
const instanceId = /^[a-z0-9][a-z0-9-]{0,47}$/
const jarName = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}\.jar$/
const backupId = /^[a-f0-9]{32}$/

function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value) }
function runtimeFailure(failure: unknown): never {
  if (failure instanceof RuntimeError) {
    const status = failure.info.code === 'NOT_FOUND' ? 404
      : ['BUSY', 'CONFLICT'].includes(failure.info.code) ? 409
        : failure.info.code === 'INVALID_REQUEST' ? 422
          : failure.info.code === 'UNSUPPORTED' ? 501
            : failure.info.code === 'TIMEOUT' || failure.info.code === 'RESULT_UNKNOWN' ? 502
              : failure.info.code === 'UNAUTHORIZED' ? 503 : 503
    throw new HttpFailure(status, { code: failure.info.code, message: failure.info.message })
  }
  throw failure
}

function body(request: FastifyRequest): Record<string, unknown> {
  if (!object(request.body)) throw new HttpFailure(422, [{ type: request.body === undefined ? 'missing' : 'model_attributes_type', loc: ['body'], msg: request.body === undefined ? 'Field required' : 'Input should be a valid dictionary or object to extract fields from' } satisfies Issue])
  return request.body
}

function fields(request: FastifyRequest, allowed: readonly string[], required: readonly string[]): Record<string, unknown> {
  const value = body(request)
  const issues: Issue[] = []
  for (const key of Object.keys(value)) if (!allowed.includes(key)) issues.push({ type: 'extra_forbidden', loc: ['body', key], msg: 'Extra inputs are not permitted' })
  for (const key of required) if (!(key in value)) issues.push({ type: 'missing', loc: ['body', key], msg: 'Field required' })
  if (issues.length) throw new HttpFailure(422, issues)
  return value
}

function confirm(request: FastifyRequest, extra: readonly string[] = []): Record<string, unknown> {
  const value = fields(request, ['confirm', ...extra], ['confirm'])
  if (value.confirm !== true) throw new HttpFailure(422, [{ type: 'value_error', loc: ['body', 'confirm'], msg: 'Explicit confirmation is required' } satisfies Issue])
  return value
}

function gamePort(value: Record<string, unknown>, required = false): number | undefined {
  const port = value.port
  if (!required && port === undefined) return undefined
  const floats = (value as Record<symbol, Set<string>>)[jsonFloatFields]
  if (typeof port !== 'number' || floats?.has('port') || !Number.isInteger(port) || port < 25565 || port > 25664) {
    throw new HttpFailure(422, [{ type: 'int_type', loc: ['body', 'port'], msg: '游戏端口必须是 25565–25664 之间的整数。' } satisfies Issue])
  }
  return port
}

function id(request: FastifyRequest): string {
  const value = (request.params as Record<string, string>).instance_id
  if (!instanceId.test(value)) throw new HttpFailure(422, [{ type: 'string_pattern_mismatch', loc: ['path', 'instance_id'], msg: 'Invalid native instance ID' } satisfies Issue])
  return value
}

function wire(instance: RuntimeInstance) {
  return { id: instance.ref.id, name: instance.ref.name, jar: instance.jar, version: instance.ref.version ?? undefined, java_major: instance.javaMajor, memory_mb: instance.memoryMb, port: instance.port, state: instance.state, ready: instance.ready, ...(instance.pid === null ? {} : { pid: instance.pid }), exit_code: instance.exitCode, recovery_required: instance.recoveryRequired }
}

function wireResult(value: unknown) {
  if (object(value) && object(value.data) && object(value.data.ref) && typeof value.data.ref.id === 'string') return { ...value, data: wire(value.data as unknown as RuntimeInstance) }
  return value
}

function wireLogPage(value: Awaited<ReturnType<NativeJavaAdapter['logs']>>) {
  return { epoch: value.epoch, next_cursor: value.nextCursor, truncated: value.truncated, lines: value.lines.map(line => ({ seq: line.sequence, text: line.text })) }
}

function logCursor(request: FastifyRequest) {
    const after = (request.query as Record<string, unknown>).after ?? '0'
    const epoch = (request.query as Record<string, unknown>).epoch ?? ''
    if (typeof after !== 'string' || !/^\d+$/.test(after) || !Number.isSafeInteger(Number(after))) throw new HttpFailure(422, [{ type: 'int_parsing', loc: ['query', 'after'], msg: 'Invalid log cursor' } satisfies Issue])
    if (typeof epoch !== 'string' || epoch.length > 32 || (epoch && !/^[a-f0-9]+$/.test(epoch))) throw new HttpFailure(422, [{ type: 'string_pattern_mismatch', loc: ['query', 'epoch'], msg: 'Invalid log epoch' } satisfies Issue])
    return { after: Number(after), epoch }
}

export function registerNativeRoutes(app: FastifyInstance, users: UserStore, auth: AuthSettings, runtime: { url: string; token: string }, fetchRuntime: typeof fetch = fetch) {
  const adapter = new NativeJavaAdapter(runtime.url, runtime.token, fetchRuntime)
  const viewer = async (request: FastifyRequest) => { await currentUser(request, users, auth.secret) }
  const admin = async (request: FastifyRequest) => {
    if ((await currentUser(request, users, auth.secret)).role !== 'admin') throw new HttpFailure(403, '需要管理员权限')
  }
  const run = async <T>(operation: () => Promise<T>): Promise<T> => {
    try { return await operation() } catch (failure) { return runtimeFailure(failure) }
  }

  // Install the upgrade hook before the socket route. Writes stay on confirmed HTTP routes.
  app.register(websocket, { options: { maxPayload: 1024, perMessageDeflate: false } })
  app.register(async scope => {
    scope.get('/api/v1/runtime/instances/:instance_id/console', {
      websocket: true,
      preHandler: async request => {
        if (request.headers.origin !== `${request.protocol}://${request.host}`) throw new HttpFailure(403, '控制台仅允许同源连接')
        await viewer(request)
        id(request)
        logCursor(request)
      },
    }, (socket, request) => {
      const target = id(request)
      const abort = new AbortController()
      const { signal } = abort
      socket.on('close', () => abort.abort())
      socket.on('error', () => abort.abort())
      socket.on('message', () => { abort.abort(); socket.close(1008, 'Read only') })
      let { after, epoch } = logCursor(request)
      let wait = false
      let recheck = Date.now() + 15000
      async function stream() {
        while (!signal.aborted && socket.readyState === socket.OPEN) {
          const data = await adapter.consoleFrame(target, epoch, after, wait, signal)
          if (Date.now() >= recheck) {
            await viewer(request)
            recheck = Date.now() + 15000
          }
          if (signal.aborted || socket.readyState !== socket.OPEN) return
          if (socket.bufferedAmount > 1024 * 1024) { socket.close(1013, 'Slow consumer'); return }
          const { instance, logs, players } = data
          socket.send(JSON.stringify({ ...data, instance: wire(instance), logs: wireLogPage(logs),
            players: players && { players: players.players, online_count: players.onlineCount, max_players: players.maxPlayers, refreshed: players.refreshed } }))
          epoch = logs.epoch
          after = logs.nextCursor
          wait = true
          await delay(80, undefined, { signal })
        }
      }
      void stream().catch(error => {
        if (!signal.aborted) socket.close(error instanceof HttpFailure ? 4401 : 1011)
      })
    })
  })

  app.get('/api/v1/runtime/versions', { preHandler: viewer }, () => run(() => adapter.versions()))
  app.get('/api/v1/runtime/versions/:version', { preHandler: admin }, request => {
    const version = (request.params as Record<string, string>).version
    if (!/^\d+\.\d+(?:\.\d+)?$/.test(version)) throw new HttpFailure(422, '正式版本号无效。')
    return run(() => adapter.checkVersion(version))
  })
  async function watchInstall(job: Awaited<ReturnType<typeof adapter.beginInstall>>) {
    let failures = 0
    for (let attempt = 0; attempt < 300; attempt++) {
      if (job.state === 'failed') return
      if (job.state === 'completed') { prepareVersion(job.version); return }
      await delay(3000, undefined, { ref: false })
      try {
        job = await adapter.installStatus(job.id)
        failures = 0
      } catch {
        if (++failures >= 5) return // First catalog/rules visit can still repair missing data.
      }
    }
  }
  app.get('/api/v1/runtime/installs', { preHandler: admin }, () => run(() => adapter.installs()))
  app.post('/api/v1/runtime/installs', { preHandler: admin }, request => {
    const value = confirm(request, ['id','name','version','memory_mb','port','eula_accepted'])
    const issues: Issue[] = []
    if (typeof value.id !== 'string' || !instanceId.test(value.id)) issues.push({ type:'string_pattern_mismatch',loc:['body','id'],msg:'Invalid instance ID' })
    if (typeof value.name !== 'string' || value.name.trim() !== value.name || value.name.length < 1 || [...value.name].length > 100) issues.push({ type:'string_too_short',loc:['body','name'],msg:'Invalid name' })
    if (typeof value.version !== 'string' || !/^\d+\.\d+(?:\.\d+)?$/.test(value.version)) issues.push({ type:'string_pattern_mismatch',loc:['body','version'],msg:'Invalid release version' })
    if (typeof value.memory_mb !== 'number' || !Number.isInteger(value.memory_mb) || value.memory_mb < 256 || value.memory_mb > 16384 || jsonFloatFields in value && (value as Record<symbol, Set<string>>)[jsonFloatFields].has('memory_mb')) issues.push({ type:'greater_than_equal',loc:['body','memory_mb'],msg:'Memory must be an integer from 256 to 16384 MiB' })
    const port = gamePort(value)
    if (value.eula_accepted !== true) issues.push({ type:'value_error',loc:['body','eula_accepted'],msg:'Explicit EULA acceptance is required' })
    if (issues.length) throw new HttpFailure(422, issues)
    return run(async () => {
      const job = await adapter.beginInstall({ id:value.id as string,name:value.name as string,version:value.version as string,memory_mb:value.memory_mb as number,port,eula_accepted:true })
      // Independent of the browser and never part of the installation transaction.
      if (process.env.MC_VERSION_DATA) void watchInstall(job)
      return job
    })
  })
  app.get('/api/v1/runtime/installs/:job_id', { preHandler: viewer }, request => {
    const job=(request.params as Record<string,string>).job_id
    if (!/^[a-f0-9]{32}$/.test(job)) throw new HttpFailure(422,[{type:'string_pattern_mismatch',loc:['path','job_id'],msg:'Invalid job ID'} satisfies Issue])
    return run(() => adapter.installStatus(job))
  })
  app.get('/api/v1/runtime/health', { preHandler: viewer }, () => run(() => adapter.health()))
  app.get('/api/v1/runtime/instances', { preHandler: viewer }, () => run(async () => (await adapter.listInstances()).map(wire)))
  app.post('/api/v1/runtime/instances', { preHandler: admin }, async (request, reply) => {
    const value = confirm(request, ['id', 'name', 'jar', 'memory_mb', 'port'])
    const issues: Issue[] = []
    if (typeof value.id !== 'string' || !instanceId.test(value.id)) issues.push({ type: 'string_pattern_mismatch', loc: ['body', 'id'], msg: 'Invalid native instance ID' })
    if (typeof value.name !== 'string' || value.name.length < 1 || [...value.name].length > 100) issues.push({ type: 'string_too_short', loc: ['body', 'name'], msg: 'Name must be between 1 and 100 characters' })
    if (typeof value.jar !== 'string' || !jarName.test(value.jar)) issues.push({ type: 'string_pattern_mismatch', loc: ['body', 'jar'], msg: 'Invalid server JAR filename' })
    const floatFields = (value as Record<symbol, Set<string>>)[jsonFloatFields]
    if (typeof value.memory_mb !== 'number' || floatFields?.has('memory_mb') || !Number.isInteger(value.memory_mb) || value.memory_mb < 256 || value.memory_mb > 16384) issues.push({ type: 'int_type', loc: ['body', 'memory_mb'], msg: 'Memory must be an integer between 256 and 16384 MiB' })
    const port = gamePort(value)
    if (issues.length) throw new HttpFailure(422, issues)
    const created = await run(() => adapter.registerInstance({ id: value.id as string, name: value.name as string, jar: value.jar as string, memoryMb: value.memory_mb as number, port }))
    // mcctl treats every POST response as a command receipt and requires the
    // legacy Go envelope's success flag with HTTP 200.
    return reply.send({ success: true, data: wire(created) })
  })
  app.post('/api/v1/runtime/instances/:instance_id/port', { preHandler: admin }, request => {
    const port = gamePort(confirm(request, ['port']), true)!
    const instanceId = id(request)
    return run(async () => ({ success: true, data: wire(await adapter.setPort(instanceId, port)) }))
  })
  app.get('/api/v1/runtime/instances/:instance_id', { preHandler: viewer }, request => run(async () => wire(await adapter.getInstance(id(request)))))
  app.get('/api/v1/runtime/instances/:instance_id/logs', { preHandler: viewer }, request => {
    const { after, epoch } = logCursor(request)
    return run(async () => wireLogPage(await adapter.logs(id(request), { epoch: epoch || null, cursor: Number(after), limit: 1000 })))
  })
  app.get('/api/v1/runtime/instances/:instance_id/players', { preHandler: viewer }, request => run(async () => {
    const value = await adapter.players(id(request))
    return { players: value.players, online_count: value.onlineCount, max_players: value.maxPlayers, refreshed: value.refreshed }
  }))
  app.get('/api/v1/runtime/instances/:instance_id/whitelist', { preHandler: viewer }, request => run(() => adapter.whitelist(id(request))))
  app.post('/api/v1/runtime/instances/:instance_id/whitelist', { preHandler: admin }, request => {
    const value = confirm(request, ['action','player'])
    if (typeof value.action !== 'string' || !['on','off','reload','add','remove'].includes(value.action) || (value.player !== undefined && (typeof value.player !== 'string' || !/^[A-Za-z0-9_]{3,16}$/.test(value.player))) || (['add','remove'].includes(String(value.action)) !== (typeof value.player === 'string'))) throw new HttpFailure(422, [{type:'value_error',loc:['body'],msg:'Invalid whitelist action or player'} satisfies Issue])
    return run(() => adapter.whitelistAction(id(request), value.action as string, value.player as string|undefined))
  })
  async function rulesFor(instance: string) {
    const { ref } = await adapter.getInstance(instance)
    return withPreparation(await loadRules(ref.version))
  }
  async function nativeRule(request: FastifyRequest, update: boolean) {
    const instance = id(request)
    const name = (request.params as Record<string, string>).rule_name
    try { ruleName(name) } catch { throw new HttpFailure(422, '无效的规则名称。') }
    const catalog = await rulesFor(instance)
    const rule = requireRule(catalog, name)
    if (!update) return adapter.gamerule(instance, name)
    const { value } = fields(request, ['value'], ['value'])
    if (typeof value !== 'string' || value.length > 64 || !/^(?:true|false|-?\d+(?:\.\d+)?)(?![\s\S])/.test(value)) throw new HttpFailure(422, '无效的规则值。')
    let token: string
    try {
      const parsed = value === 'true' ? true : value === 'false' ? false : Number(value)
      token = buildRule(rule, parsed, value.includes('.')).split(' ')[2]
    } catch (error) { throw new HttpFailure(422, (error as Error).message) }
    return adapter.gamerule(instance, name, token)
  }
  app.get('/api/v1/runtime/instances/:instance_id/gamerules', { preHandler: viewer }, request => run(() => rulesFor(id(request))))
  app.get('/api/v1/runtime/instances/:instance_id/gamerules/:rule_name', { preHandler: viewer }, request => run(() => nativeRule(request, false)))
  app.put('/api/v1/runtime/instances/:instance_id/gamerules/:rule_name', { preHandler: admin }, request => run(() => nativeRule(request, true)))
  app.post('/api/v1/runtime/instances/:instance_id/locate', { preHandler: admin }, request => run(async () => {
    const { kind, target } = confirm(request, ['kind', 'target'])
    if ((kind !== 'structure' && kind !== 'biome' && kind !== 'poi') || typeof target !== 'string') throw new HttpFailure(422, '无效的定位请求。')
    const instance = id(request)
    const { ref } = await adapter.getInstance(instance)
    const data = await sharedCatalog.load(ref.version)
    const key = kind === 'structure' ? 'structures' : kind === 'poi' ? 'pois' : 'biomes'
    if (!data.available || !data[key]?.some(entry => entry.id === target)) throw new HttpFailure(422, '该版本没有此定位目标。')
    return adapter.locate(instance, kind, target)
  }))
  app.get('/api/v1/runtime/instances/:instance_id/backups', { preHandler: viewer }, request => run(async () => (await adapter.backups(id(request))).map(value => ({ id: value.id, created_at: value.createdAt, bytes: value.sizeBytes, sha256: value.sha256 }))))
  app.get('/api/v1/runtime/instances/:instance_id/backup-schedule', { preHandler: viewer }, request => run(async () => { const value = await adapter.backupSchedule(id(request)); return { enabled: value.enabled, interval_hours: value.intervalHours, retention: value.retention, last_run: value.lastRun, next_run: value.nextRun, last_error: value.lastError } }))
  app.put('/api/v1/runtime/instances/:instance_id/backup-schedule', { preHandler: admin }, request => {
    const value = fields(request, ['enabled', 'interval_hours', 'retention'], ['enabled', 'interval_hours', 'retention'])
    if (typeof value.enabled !== 'boolean' || !Number.isInteger(value.interval_hours) || (value.interval_hours as number) < 1 || (value.interval_hours as number) > 720 || !Number.isInteger(value.retention) || (value.retention as number) < 1 || (value.retention as number) > 100) throw new HttpFailure(422, [{ type: 'value_error', loc: ['body'], msg: 'Interval must be 1?720 hours and retention 1?100 backups' } satisfies Issue])
    return run(async () => { const result = await adapter.backupSchedule(id(request), { enabled: value.enabled as boolean, interval_hours: value.interval_hours as number, retention: value.retention as number }); return { enabled: result.enabled, interval_hours: result.intervalHours, retention: result.retention, last_run: result.lastRun, next_run: result.nextRun, last_error: result.lastError } })
  })
  app.get('/api/v1/runtime/instances/:instance_id/catalog', { preHandler: viewer }, request => run(async () => { const instance = await adapter.getInstance(id(request)); return withPreparation(await sharedCatalog.load(instance.ref.version)) }))
  app.get('/api/v1/runtime/instances/:instance_id/files', { preHandler: viewer }, request => {
    const query = request.query as Record<string, unknown>; const filePath = query.path ?? ''
    if (typeof filePath !== 'string' || filePath.length > 512) throw new HttpFailure(422, [{ type: 'value_error', loc: ['query', 'path'], msg: 'Invalid file path' } satisfies Issue])
    return run(() => adapter.listFiles(id(request), filePath))
  })
  app.get('/api/v1/runtime/instances/:instance_id/file', { preHandler: viewer }, request => {
    const query = request.query as Record<string, unknown>
    if (typeof query.path !== 'string' || query.path.length > 512) throw new HttpFailure(422, [{ type: 'value_error', loc: ['query', 'path'], msg: 'Invalid file path' } satisfies Issue])
    return run(() => adapter.readFile(id(request), query.path as string))
  })
  app.put('/api/v1/runtime/instances/:instance_id/file', { preHandler: admin, bodyLimit: (1 << 20) + 8192 }, request => {
    const value = fields(request, ['path', 'content', 'revision'], ['path', 'content', 'revision'])
    if (typeof value.path !== 'string' || value.path.length > 512 || typeof value.content !== 'string' || typeof value.revision !== 'string' || !/^[a-f0-9]{64}$/.test(value.revision) || Buffer.byteLength(value.content, 'utf8') > 1 << 20) throw new HttpFailure(422, [{ type: 'value_error', loc: ['body'], msg: 'File path or content exceeds the allowed limit' } satisfies Issue])
    return run(() => adapter.writeFile(id(request), value.path as string, value.content as string, value.revision as string))
  })
  for (const action of ['start', 'stop', 'restart'] as const) {
    app.post(`/api/v1/runtime/instances/:instance_id/${action}`, { preHandler: admin }, request => {
      confirm(request)
      return run(async () => { const result = await adapter.execute({ requestId: request.id, instanceId: id(request), action, confirmation: true }); return { success: true, data: wireResult(result.data ?? null) } })
    })
  }
  app.post('/api/v1/runtime/instances/:instance_id/command', { preHandler: admin }, request => {
    const value = confirm(request, ['command'])
    if (typeof value.command !== 'string' || value.command.length < 1 || value.command.length > 512 || value.command.trim() !== value.command || /[\u0000-\u001f\u007f]/.test(value.command) || value.command.startsWith('/') || value.command.split(/\s+/)[0]?.toLowerCase() === 'stop') {
      throw new HttpFailure(422, [{ type: 'value_error', loc: ['body', 'command'], msg: 'One printable game command is required; use lifecycle stop for stopping the instance' } satisfies Issue])
    }
    return run(async () => { const result = await adapter.execute({ requestId: request.id, instanceId: id(request), action: 'command', command: value.command as string, confirmation: true }); return { success: true, data: wireResult(result.data ?? null) } })
  })
  app.post('/api/v1/runtime/instances/:instance_id/backups', { preHandler: admin }, request => {
    confirm(request)
    return run(async () => { const result = await adapter.execute({ requestId: request.id, instanceId: id(request), action: 'backup', confirmation: true }); return { success: true, data: wireResult(result.data ?? null) } })
  })
  app.post('/api/v1/runtime/instances/:instance_id/restore', { preHandler: admin }, request => {
    const value = confirm(request, ['backup_id'])
    if (typeof value.backup_id !== 'string' || !backupId.test(value.backup_id)) throw new HttpFailure(422, [{ type: 'string_pattern_mismatch', loc: ['body', 'backup_id'], msg: 'Invalid backup ID' } satisfies Issue])
    return run(async () => { const result = await adapter.execute({ requestId: request.id, instanceId: id(request), action: 'restore', backupId: value.backup_id as string, confirmation: true }); return { success: true, data: wireResult(result.data ?? null) } })
  })
}
