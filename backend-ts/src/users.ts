import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { hashPassword, signSession, verifyPassword, verifySession } from './session.js'
import type { components } from '../../frontend-react/src/api/schema.js'

export type User = components['schemas']['UserPublic']
export type StoredUser = User & { password_hash: string }
export interface UserStore {
  find(username: string): Promise<StoredUser | undefined>
  users(): Promise<User[]>
  create(username: string, passwordHash: string, role: string): Promise<User>
  update(id: number, values: { role?: string; is_active?: boolean; password_hash?: string }): Promise<User | undefined>
}
export type AuthSettings = { secret: string; secure: boolean; minutes: number; allowedOrigins: string[] }
export class HttpFailure extends Error {
  constructor(public status: number, public detail: unknown) { super('HTTP failure') }
}
export async function currentUser(request: FastifyRequest, store: UserStore, secret: string): Promise<User> {
  // Starlette uses the last occurrence when duplicate cookie names are present.
  let token = ''
  for (const part of (request.headers.cookie || '').split(';')) {
    const index = part.indexOf('=')
    if (part.slice(0, index).trim() === 'mc_manager_session') token = part.slice(index + 1).trim().replace(/^"|"$/g, '')
  }
  if (!token) throw new HttpFailure(401, '请先登录')
  let username: string
  try { username = await verifySession(token, secret) } catch { throw new HttpFailure(401, '登录已失效') }
  const user = await store.find(username)
  if (!user || !user.is_active) throw new HttpFailure(401, '用户不存在或已停用')
  return publicUser(user)
}
function publicUser(user: User): User { return { id: user.id, username: user.username, role: user.role, is_active: user.is_active } }
export async function initializeAdmin(store: UserStore, username?: string, password?: string): Promise<void> {
  if (username && password && !await store.find(username)) await store.create(username, await hashPassword(password), 'admin')
}
type Issue = { type: string; loc: (string | number)[]; msg: string }
function payload(request: FastifyRequest, kind: 'login' | 'create' | 'update' | 'reset'): Record<string, unknown> {
  const body = request.body
  if (body === undefined) throw new HttpFailure(422, [{ type: 'missing', loc: ['body'], msg: 'Field required' }])
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpFailure(422, [{ type: 'model_attributes_type', loc: ['body'], msg: 'Input should be a valid dictionary or object to extract fields from' }])
  const values = body as Record<string, unknown>
  const issues: Issue[] = []
  const string = (key: string, min: number, max?: number, pattern?: string, optional = false) => {
    const value = values[key]
    const loc = ['body', key]
    if (optional && (value === undefined || value === null)) return
    if (value === undefined) issues.push({ type: 'missing', loc, msg: 'Field required' })
    else if (typeof value !== 'string') issues.push({ type: 'string_type', loc, msg: 'Input should be a valid string' })
    else if ([...value].length < min) issues.push({ type: 'string_too_short', loc, msg: `String should have at least ${min} character${min === 1 ? '' : 's'}` })
    else if (max && [...value].length > max) issues.push({ type: 'string_too_long', loc, msg: `String should have at most ${max} characters` })
    else if (pattern && !new RegExp(pattern.replace(/\$$/, '(?![\\s\\S])')).test(value)) issues.push({ type: 'string_pattern_mismatch', loc, msg: `String should match pattern '${pattern}'` })
  }
  if (kind === 'login' || kind === 'create') string('username', 1, 64, kind === 'create' ? '^[A-Za-z0-9_.-]+$' : undefined)
  if (kind !== 'update') string('password', kind === 'login' ? 1 : 8, 256)
  if (kind === 'create' || kind === 'update') string('role', 0, undefined, '^(admin|viewer)$', kind === 'update')
  if (kind === 'update' && values.is_active !== undefined && values.is_active !== null) {
    const value = values.is_active
    if (typeof value !== 'boolean') {
      const scalar = typeof value === 'string' || typeof value === 'number'
      const normalized = scalar ? String(value).toLowerCase() : ''
      if (!scalar) issues.push({ type: 'bool_type', loc: ['body', 'is_active'], msg: 'Input should be a valid boolean' })
      else if (['1', 'true', 't', 'yes', 'y', 'on'].includes(normalized)) values.is_active = true
      else if (['0', 'false', 'f', 'no', 'n', 'off'].includes(normalized)) values.is_active = false
      else issues.push({ type: typeof value === 'string' || typeof value === 'number' ? 'bool_parsing' : 'bool_type', loc: ['body', 'is_active'], msg: typeof value === 'string' || typeof value === 'number' ? 'Input should be a valid boolean, unable to interpret input' : 'Input should be a valid boolean' })
    }
  }
  if (issues.length) throw new HttpFailure(422, issues)
  return values
}
export function pathInteger(request: FastifyRequest, name: string): number {
  const value = (request.params as Record<string, string>)[name]
  const normalized = value.trim()
  if (!/^[+-]?[0-9](?:_?[0-9])*(?:\.0+)?$/.test(normalized)) throw new HttpFailure(422, [{ type: 'int_parsing', loc: ['path', name], msg: 'Input should be a valid integer, unable to parse string as an integer' }])
  return Number(normalized.replaceAll('_', ''))
}
function updateInput(request: FastifyRequest, kind: 'update' | 'reset') {
  const issues: Issue[] = []
  let id = 0; let body: Record<string, unknown> = {}
  for (const validate of [() => { id = pathInteger(request, 'user_id') }, () => { body = payload(request, kind) }]) {
    try { validate() } catch (failure) {
      if (!(failure instanceof HttpFailure) || failure.status !== 422) throw failure
      issues.push(...failure.detail as Issue[])
    }
  }
  if (issues.length) throw new HttpFailure(422, issues)
  return { id, body }
}
export function registerUsers(app: FastifyInstance, store: UserStore, settings: AuthSettings) {
  const admin = async (request: FastifyRequest) => {
    const user = await currentUser(request, store, settings.secret)
    if (user.role !== 'admin') throw new HttpFailure(403, '需要管理员权限')
  }
  const cookie = (reply: FastifyReply, token: string, age: number) => reply.header('Set-Cookie', `mc_manager_session=${token}${age === 0 ? `; expires=${new Date().toUTCString()}` : ''}; HttpOnly; Max-Age=${age}; Path=/; SameSite=lax${settings.secure ? '; Secure' : ''}`)
  app.post('/api/v1/auth/login', async (request, reply) => {
    const body = payload(request, 'login')
    const user = await store.find(body.username as string)
    if (!user || !user.is_active || !await verifyPassword(body.password as string, user.password_hash)) throw new HttpFailure(401, '用户名或密码错误')
    cookie(reply, await signSession(user.username, settings.secret, Math.floor(Date.now() / 1000) + settings.minutes * 60), settings.minutes * 60)
    return { user: publicUser(user) }
  })
  app.post('/api/v1/auth/logout', async (_request, reply) => { cookie(reply, '""', 0); return reply.code(204).send() })
  app.get('/api/v1/auth/me', request => currentUser(request, store, settings.secret))
  app.get('/api/v1/users', { preHandler: admin }, () => store.users())
  app.post('/api/v1/users', { preHandler: admin }, async (request, reply) => {
    const body = payload(request, 'create')
    if (await store.find(body.username as string)) throw new HttpFailure(409, '用户名已存在')
    const user = await store.create(body.username as string, await hashPassword(body.password as string), body.role as string)
    return reply.code(201).send(publicUser(user))
  })
  app.patch('/api/v1/users/:user_id', { preHandler: admin }, async request => {
    const { id, body } = updateInput(request, 'update')
    const user = await store.update(id, { ...(body.role != null ? { role: body.role as string } : {}), ...(body.is_active != null ? { is_active: body.is_active as boolean } : {}) })
    if (!user) throw new HttpFailure(404, '用户不存在')
    return publicUser(user)
  })
  app.post('/api/v1/users/:user_id/reset-password', { preHandler: admin }, async request => {
    const { id, body } = updateInput(request, 'reset')
    const user = await store.update(id, { password_hash: await hashPassword(body.password as string) })
    if (!user) throw new HttpFailure(404, '用户不存在')
    return publicUser(user)
  })
}
