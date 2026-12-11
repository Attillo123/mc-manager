import Fastify, { LogController } from 'fastify'
import { randomUUID } from 'node:crypto'
import type { Config } from './config.js'
import type { Server } from './database.js'
import { currentUser, HttpFailure, registerUsers, type UserStore } from './users.js'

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

export function createApp(settings: Config, store: { list(): Promise<Server[]>; userStore?: UserStore }, fetchAuth: typeof fetch = fetch) {
  const app = Fastify({
    exposeHeadRoutes: false, logController: new LogController({ disableRequestLogging: true }),
    genReqId: () => randomUUID().replaceAll('-', ''), requestIdHeader: false,
    logger: { level: 'error', redact: ['req.headers.cookie', 'req.headers.authorization'] },
  })
  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Request-ID', request.id).header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff').header('X-API-Implementation', 'fastify-pilot')
    const origin = request.headers.origin
    if (origin) {
      // Match FastAPI CORSMiddleware on the one supported simple GET. Preflight
      // and every non-GET remain owned by FastAPI at the proxy.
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
      const methods = canonical === '/api/v1/auth/login' || canonical === '/api/v1/auth/logout' ? ['POST']
        : canonical === '/api/v1/auth/me' ? ['GET'] : canonical === '/api/v1/users' ? ['GET', 'POST']
          : /^\/api\/v1\/users\/[^/]+\/reset-password$/.test(canonical) ? ['POST']
            : /^\/api\/v1\/users\/[^/]+$/.test(canonical) ? ['PATCH'] : undefined
      if (methods && path !== canonical) return reply.code(307).header('Location', `${request.protocol}://${request.host}${canonical}${raw.includes('?') ? raw.slice(raw.indexOf('?')) : ''}`).send()
      if (methods && !methods.includes(request.method)) {
        reply.header('Allow', methods.join(', '))
        throw new HttpFailure(405, 'Method Not Allowed')
      }
    }
  })
  const error = (reply: import('fastify').FastifyReply, status: number, body: ErrorBody) =>
    reply.code(status).header('Content-Type', 'application/json').send(Buffer.from(JSON.stringify({ ...body, request_id: reply.request.id })))
  app.setNotFoundHandler((request, reply) => error(reply, 404, { code: 'HTTP_404', message: 'Not Found', detail: 'Not Found' }))
  app.setErrorHandler((failure, request, reply) => {
    if (settings.auth && failure instanceof Error && 'code' in failure && failure.code === 'FST_ERR_CTP_INVALID_JSON_BODY') {
      return error(reply, 422, { code: 'HTTP_422', message: '请求参数无效', detail: [{ type: 'json_invalid', loc: ['body', 0], msg: 'JSON decode error' }] })
    }
    if (failure instanceof HttpFailure) {
      const detail = failure.detail
      return error(reply, failure.status, { code: isRecord(detail) && typeof detail.code === 'string' ? detail.code : `HTTP_${failure.status}`, message: isRecord(detail) && typeof detail.message === 'string' ? detail.message : typeof detail === 'string' ? detail : '请求参数无效', detail })
    }
    request.log.error({ request_id: request.id, exception_type: failure instanceof Error ? failure.name : 'Error' }, 'Request failed')
    return error(reply, 500, internal)
  })
  app.get('/health', async () => ({ status: 'ok' }))
  if (settings.auth) {
    if (!store.userStore) throw new Error('Auth/users store required')
    registerUsers(app, store.userStore, settings.auth)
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
