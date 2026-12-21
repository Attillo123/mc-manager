import Fastify, { LogController } from 'fastify'
import { randomUUID } from 'node:crypto'
import type { Config } from './config.js'
import type { Server } from './database.js'
import { currentUser, HttpFailure, registerUsers, type UserStore } from './users.js'
import { installAuthParsing } from './input.js'
import { registerNodes } from './nodes.js'
import type { NodesStore } from './nodes-store.js'
import { registerLifecycle } from './lifecycle.js'
import { registerCatalog } from './catalog.js'
import { registerCommands } from './commands.js'
import { registerSharedGame } from './shared-http.js'
import { registerBackups } from './backups.js'
import { registerNativeRoutes } from './native-routes.js'

type ErrorBody = { code: string; message: string; detail: unknown }
const unavailable: ErrorBody = {
  code: 'AUTH_SERVICE_UNAVAILABLE', message: '认证服务暂不可用，请稍后重试',
  detail: { code: 'AUTH_SERVICE_UNAVAILABLE', message: '认证服务暂不可用，请稍后重试' },
}
const internal: ErrorBody = {
  code: 'INTERNAL_ERROR', message: '服务暂时不可用，请向管理员提供请求编号',
  detail: { code: 'INTERNAL_ERROR', message: '服务暂时不可用，请向管理员提供请求编号' },
}
function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value) }

export function createApp(settings: Config, store: { list(): Promise<Server[]>; health?(): Promise<void>; userStore?: UserStore; nodes?: NodesStore }, fetchAuth: typeof fetch = fetch, fetchRuntime: typeof fetch = fetch) {
  const app = Fastify({
    trustProxy: true, exposeHeadRoutes: false, logController: new LogController({ disableRequestLogging: true }),
    genReqId: () => randomUUID().replaceAll('-', ''), requestIdHeader: false,
    logger: { level: 'error', redact: ['req.headers.cookie', 'req.headers.authorization'] },
  })
  if (settings.auth) installAuthParsing(app, !!settings.nodes, !!settings.commands, !!settings.sharedGame, !!settings.backups, !!settings.nativeRuntime)
  app.addHook('onSend', async (_request, reply, payload) => {
    if (settings.auth && String(reply.getHeader('Content-Type')).startsWith('application/json')) reply.header('Content-Type', 'application/json')
    return payload
  })
  app.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin
    if (settings.auth && request.method === 'OPTIONS' && origin && request.headers['access-control-request-method']) {
      const allowedMethods = ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT', 'QUERY']
      const failures = []
      reply.header('Vary', 'Origin').header('Access-Control-Allow-Credentials', 'true')
        .header('Access-Control-Allow-Methods', allowedMethods.join(', ')).header('Access-Control-Max-Age', '600')
        .header('X-API-Implementation', 'fastify-pilot').header('Content-Type', 'text/plain; charset=utf-8')
      if (settings.allowedOrigins.includes(origin)) reply.header('Access-Control-Allow-Origin', origin)
      else failures.push('origin')
      if (!allowedMethods.includes(String(request.headers['access-control-request-method']))) failures.push('method')
      if (request.headers['access-control-request-headers']) reply.header('Access-Control-Allow-Headers', request.headers['access-control-request-headers'])
      return reply.code(failures.length ? 400 : 200).send(failures.length ? `Disallowed CORS ${failures.join(', ')}` : 'OK')
    }
    reply.header('X-Request-ID', request.id).header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff').header('X-API-Implementation', 'fastify-pilot')
    if (origin) {
      // Preserve FastAPI's simple response headers as well as its preflight.
      reply.header('Access-Control-Allow-Credentials', 'true')
      if (settings.allowedOrigins.includes(origin)) reply.header('Access-Control-Allow-Origin', origin)
    }
    // FastAPI's CORSMiddleware varies these responses by Origin even when the
    // current request omits Origin or comes from a disallowed origin.
    reply.header('Vary', 'Origin')
    if (settings.auth && !['GET', 'HEAD', 'OPTIONS'].includes(request.method) && origin && !settings.allowedOrigins.includes(origin) && origin !== `${request.protocol}://${request.host}`) {
      throw new HttpFailure(403, { code: 'ORIGIN_NOT_ALLOWED', message: '请求来源未授权' })
    }
    if (settings.auth) {
      const raw = request.raw.url || ''
      const path = raw.split('?')[0]
      const canonical = path.endsWith('/') ? path.slice(0, -1) : path
      const sharedMethods = settings.sharedGame && /^\/api\/v1\/servers\/[^/]+\/(?:players|gamerules|whitelist)$/.test(canonical) ? ['GET']
        : settings.sharedGame && /^\/api\/v1\/servers\/[^/]+\/gamerules\/[^/]+$/.test(canonical) ? ['GET','PUT']
        : settings.sharedGame && /^\/api\/v1\/servers\/[^/]+\/(?:tools\/locate|whitelist\/(?:on|off|reload|players))$/.test(canonical) ? ['POST']
        : settings.sharedGame && /^\/api\/v1\/servers\/[^/]+\/whitelist\/players\/[^/]+$/.test(canonical) ? ['DELETE'] : undefined
      if (sharedMethods && path.includes('%') && !/^\/api\/v1\/servers\/[^/%]+\/gamerules\/[a-z0-9_.-]+%3[Aa][A-Za-z][A-Za-z0-9_]*\/?$/.test(path)) return reply.callNotFound()
      const backupMethods = settings.backups && /^\/api\/v1\/servers\/[^/?%]+\/backup\/[^/?%]+$/.test(canonical) ? ['GET']
        : settings.backups && /^\/api\/v1\/servers\/[^/?%]+\/(?:backups|backup(?:\/capability)?)$/.test(canonical) ? (canonical.endsWith('/backup') ? ['POST'] : ['GET']) : undefined
      if (settings.nativeRuntime && path.includes('%') && path.startsWith('/api/v1/runtime/') && !/^\/api\/v1\/runtime\/instances\/[^/%]+\/gamerules\/[a-z0-9_.-]+%3[Aa][A-Za-z][A-Za-z0-9_]*\/?$/.test(path)) return reply.callNotFound()
      const nativeMethods = settings.nativeRuntime && canonical === '/api/v1/runtime/health' ? ['GET']
        : settings.nativeRuntime && /^\/api\/v1\/runtime\/versions(?:\/[^/?%]+)?$/.test(canonical) ? ['GET']
        : settings.nativeRuntime && canonical === '/api/v1/runtime/installs' ? ['GET', 'POST']
        : settings.nativeRuntime && /^\/api\/v1\/runtime\/installs\/[^/?%]+$/.test(canonical) ? ['GET']
        : settings.nativeRuntime && canonical === '/api/v1/runtime/instances' ? ['GET', 'POST']
        : settings.nativeRuntime && /^\/api\/v1\/runtime\/instances\/[^/?%]+$/.test(canonical) ? ['GET']
        : settings.nativeRuntime && /^\/api\/v1\/runtime\/instances\/[^/?%]+\/whitelist$/.test(canonical) ? ['GET','POST']
        : settings.nativeRuntime && /^\/api\/v1\/runtime\/instances\/[^/?%]+\/gamerules\/[^/?]+$/.test(canonical) ? ['GET','PUT']
        : settings.nativeRuntime && /^\/api\/v1\/runtime\/instances\/[^/?%]+\/(?:logs|players|console|catalog|gamerules)$/.test(canonical) ? ['GET']
        : settings.nativeRuntime && /^\/api\/v1\/runtime\/instances\/[^/?%]+\/backups$/.test(canonical) ? ['GET', 'POST']
        : settings.nativeRuntime && /^\/api\/v1\/runtime\/instances\/[^/?%]+\/(?:start|stop|restart|command|locate|backups|restore)$/.test(canonical) ? ['POST'] : undefined
      const methods = sharedMethods || backupMethods || nativeMethods || (settings.nodes && canonical === '/api/v1/nodes' ? ['GET', 'POST']
        : settings.commands && /^\/api\/v1\/servers\/[^/]+\/(?:tools\/(?:give|effect|teleport|fill)|players\/[^/]+\/(?:kick|ban|pardon|message))$/.test(canonical) ? ['POST']
        : settings.catalog && /^\/api\/v1\/servers\/[^/]+\/tools\/options$/.test(canonical) ? ['GET']
        : settings.lifecycle && /^\/api\/v1\/servers\/[^/]+\/(start|stop|restart|save)$/.test(canonical) ? ['POST']
        : settings.nodes && /^\/api\/v1\/nodes\/[^/]+\/(test|sync)$/.test(canonical) ? ['POST']
          : settings.nodes && /^\/api\/v1\/nodes\/[^/]+$/.test(canonical) ? ['PATCH', 'DELETE']
            : settings.nodes && /^\/api\/v1\/servers\/[^/]+(?:\/status)?$/.test(canonical) ? ['GET']
        : canonical === '/api/v1/auth/login' || canonical === '/api/v1/auth/logout' ? ['POST']
        : canonical === '/api/v1/auth/me' ? ['GET'] : canonical === '/api/v1/users' ? ['GET', 'POST']
          : /^\/api\/v1\/users\/[^/]+\/reset-password$/.test(canonical) ? ['POST']
            : /^\/api\/v1\/users\/[^/]+$/.test(canonical) ? ['PATCH'] : undefined)
      if (methods && path !== canonical) return reply.code(307).header('Location', `${request.protocol}://${request.host}${canonical}${raw.includes('?') ? raw.slice(raw.indexOf('?')) : ''}`).send()
      if (methods && !methods.includes(request.method)) {
        reply.header('Allow', methods[0])
        throw new HttpFailure(405, 'Method Not Allowed')
      }
    }
  })
  const error = (reply: import('fastify').FastifyReply, status: number, body: ErrorBody) =>
    reply.code(status).header('Content-Type', 'application/json').send(Buffer.from(JSON.stringify({ ...body, request_id: reply.request.id })))
  app.setNotFoundHandler((request, reply) => error(reply, 404, { code: 'HTTP_404', message: 'Not Found', detail: 'Not Found' }))
  app.setErrorHandler((failure, request, reply) => {
    if (failure instanceof HttpFailure) {
      const detail = failure.detail
      return error(reply, failure.status, { code: isRecord(detail) && typeof detail.code === 'string' ? detail.code : `HTTP_${failure.status}`, message: isRecord(detail) && typeof detail.message === 'string' ? detail.message : typeof detail === 'string' ? detail : '请求参数无效', detail })
    }
    request.log.error({ request_id: request.id, exception_type: failure instanceof Error ? failure.name : 'Error' }, 'Request failed')
    return error(reply, 500, internal)
  })
  app.get('/health', async () => ({ status: 'ok' }))
  app.get('/api/v1/health', async () => {
    if (!store.health) throw new Error('Database health check is unavailable')
    await store.health()
    return { status: 'ok', database: 'ok' }
  })
  if (settings.auth) {
    if (!store.userStore) throw new Error('Auth/users store required')
    registerUsers(app, store.userStore, settings.auth)
    if (settings.nativeRuntime) registerNativeRoutes(app, store.userStore, settings.auth, settings.nativeRuntime, fetchRuntime)
    if (settings.catalog || settings.nativeRuntime) registerCatalog(app, settings.catalog ? store.nodes : undefined, store.userStore, settings.auth)
    if (settings.nodes) {
      if (!store.nodes) throw new Error('Node store required')
      registerNodes(app, store.nodes, store.userStore, settings.auth)
      if (settings.lifecycle) registerLifecycle(app, store.nodes, store.userStore, settings.auth)
      if(settings.commands) registerCommands(app,store.nodes,store.userStore,settings.auth)
      if(settings.sharedGame) registerSharedGame(app,store.nodes,store.userStore,settings.auth)
      if(settings.backups) registerBackups(app,store.nodes,store.userStore,settings.auth)
    }
  }
  app.get('/api/v1/servers', async (request, reply) => {
    // Fastify routing may normalize/interpret paths. Keep the raw path boundary
    // identical to the Nginx allowlist, including for direct internal requests.
    if (request.raw.url?.split('?')[0] !== '/api/v1/servers') return reply.callNotFound()
    if (settings.auth && store.userStore) {
      await currentUser(request, store.userStore, settings.auth.secret)
      return reply.header('Content-Type', 'application/json').send(Buffer.from(JSON.stringify(await store.list())))
    }
    let response: Response
    let body: unknown
    try {
      response = await fetchAuth(settings.authUrl, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(settings.authTimeoutMs),
        headers: request.headers.cookie ? { Cookie: request.headers.cookie } : {},
      })
      body = await response.json()
    } catch { return error(reply, 503, unavailable) }
    if (response.status === 401 && isRecord(body) && typeof body.code === 'string' && typeof body.message === 'string' && 'detail' in body) {
      return error(reply, 401, { code: body.code, message: body.message, detail: body.detail })
    }
    if (response.status !== 200 || !isRecord(body) || !Number.isInteger(body.id) || typeof body.username !== 'string' || !['admin', 'viewer'].includes(String(body.role)) || body.is_active !== true) {
      return error(reply, 503, unavailable)
    }
    const rows = await store.list()
    return reply.header('Content-Type', 'application/json').send(Buffer.from(JSON.stringify(rows)))
  })
  return app
}
