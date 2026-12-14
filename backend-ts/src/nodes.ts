import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { NodesStore, NodeValues } from './nodes-store.js'
import { currentUser, HttpFailure, pathInteger, type AuthSettings, type UserStore } from './users.js'
type Issue = { type: string; loc: (string | number)[]; msg: string }
function nodeInput(request: FastifyRequest, update: boolean): NodeValues {
  const body = request.body
  if (body === undefined) throw new HttpFailure(422, [{ type: 'missing', loc: ['body'], msg: 'Field required' }])
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpFailure(422, [{ type: 'model_attributes_type', loc: ['body'], msg: 'Input should be a valid dictionary or object to extract fields from' }])
  const input = body as Record<string, unknown>; const values: NodeValues = {}; const issues: Issue[] = []
  for (const [name, maximum] of [['name', 128], ['base_url', undefined], ['api_key', 512]] as const) {
    const value = input[name]; const loc = ['body', name]
    if (update && value == null) continue
    if (value === undefined) { issues.push({ type: 'missing', loc, msg: 'Field required' }); continue }
    if (typeof value !== 'string') { issues.push({ type: name === 'base_url' ? 'url_type' : 'string_type', loc, msg: name === 'base_url' ? 'URL input should be a string or URL' : 'Input should be a valid string' }); continue }
    if (maximum && [...value].length < 1) { issues.push({ type: 'string_too_short', loc, msg: 'String should have at least 1 character' }); continue }
    if (maximum && [...value].length > maximum) { issues.push({ type: 'string_too_long', loc, msg: `String should have at most ${maximum} characters` }); continue }
    if (name === 'base_url') {
      let url: URL
      try { url = new URL(value) } catch {
        issues.push({ type: 'url_parsing', loc, msg: `Input should be a valid URL, ${/^https?:\/*$/.test(value) ? 'empty host' : 'relative URL without a base'}` }); continue
      }
      if (!['http:', 'https:'].includes(url.protocol)) { issues.push({ type: 'url_scheme', loc, msg: "URL scheme should be 'http' or 'https'" }); continue }
      if (url.username || url.password || url.search || url.hash) { issues.push({ type: 'value_error', loc, msg: 'Value error, Panel 地址不能包含账号密码、查询参数或片段；API Key 请填写在独立字段中' }); continue }
      values.base_url = url.href.replace(/\/+$/, '')
    } else if (name === 'api_key') {
      const key = value.trim()
      if (!key) issues.push({ type: 'value_error', loc, msg: 'Value error, API Key 不能为空' })
      else values.api_key = key
    } else values.name = value
  }
  const enabled = input.is_enabled
  if (enabled !== undefined && (!update || enabled !== null)) {
    if (typeof enabled === 'boolean') values.is_enabled = enabled
    else if (typeof enabled === 'string' || typeof enabled === 'number') {
      const scalar = String(enabled).toLowerCase()
      if (['1', 'true', 't', 'yes', 'y', 'on'].includes(scalar)) values.is_enabled = true
      else if (['0', 'false', 'f', 'no', 'n', 'off'].includes(scalar)) values.is_enabled = false
      else issues.push({ type: 'bool_parsing', loc: ['body', 'is_enabled'], msg: 'Input should be a valid boolean, unable to interpret input' })
    } else issues.push({ type: 'bool_type', loc: ['body', 'is_enabled'], msg: 'Input should be a valid boolean' })
  }
  if (issues.length) throw new HttpFailure(422, issues)
  return values
}
function updateInput(request: FastifyRequest) {
  let id = 0; let values: NodeValues = {}; const issues: Issue[] = []
  for (const validate of [() => { id = pathInteger(request, 'node_id') }, () => { values = nodeInput(request, true) }]) {
    try { validate() } catch (failure) { if (!(failure instanceof HttpFailure) || failure.status !== 422) throw failure; issues.push(...failure.detail as Issue[]) }
  }
  if (issues.length) throw new HttpFailure(422, issues)
  return { id, values }
}
export function registerNodes(app: FastifyInstance, store: NodesStore, users: UserStore, auth: AuthSettings) {
  const viewer = async (request: FastifyRequest) => { await currentUser(request, users, auth.secret) }
  const admin = async (request: FastifyRequest) => { if ((await currentUser(request, users, auth.secret)).role !== 'admin') throw new HttpFailure(403, '需要管理员权限') }
  app.get('/api/v1/nodes', { preHandler: viewer }, () => store.listNodes())
  app.post('/api/v1/nodes', { preHandler: admin }, async (request, reply) => reply.code(201).send(await store.createNode(nodeInput(request, false))))
  app.patch('/api/v1/nodes/:node_id', { preHandler: admin }, request => { const { id, values } = updateInput(request); return store.updateNode(id, values) })
  app.delete('/api/v1/nodes/:node_id', { preHandler: admin }, async (request, reply) => { await store.deleteNode(pathInteger(request, 'node_id')); return reply.code(204).send() })
  app.post('/api/v1/nodes/:node_id/test', { preHandler: admin }, request => store.testNode(pathInteger(request, 'node_id')))
  app.post('/api/v1/nodes/:node_id/sync', { preHandler: admin }, request => store.syncNode(pathInteger(request, 'node_id')))
  app.get('/api/v1/servers/:server_id', { preHandler: viewer }, request => store.detail(pathInteger(request, 'server_id')))
  app.get('/api/v1/servers/:server_id/status', { preHandler: viewer }, request => store.detail(pathInteger(request, 'server_id')))
}
