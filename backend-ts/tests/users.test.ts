import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import { config } from '../src/config.js'
import { hashPassword, verifyPassword } from '../src/session.js'
import { initializeAdmin, type StoredUser, type UserStore } from '../src/users.js'

test('auth/users module shares cookies, enforces live role/state and never forwards identity', async () => {
  const rows: StoredUser[] = [{ id: 1, username: 'admin', password_hash: await hashPassword('fixture-password'), role: 'admin', is_active: true }]
  const publicRow = ({ password_hash: _hash, ...row }: StoredUser) => row
  const store: UserStore = {
    async find(username) { return rows.find(row => row.username === username) },
    async users() { return rows.map(publicRow) },
    async create(username, password_hash, role) { const row = { id: rows.length + 1, username, password_hash, role, is_active: true }; rows.push(row); return publicRow(row) },
    async update(id, values) { const row = rows.find(row => row.id === id); if (!row) return; Object.assign(row, values); return publicRow(row) },
  }
  const settings = config({ PILOT_DATABASE_URL: 'postgresql://fixture:fixture@localhost/isolated', AUTH_USERS_OWNER: 'typescript' })
  const app = createApp(settings, { userStore: store, async list() { return [] } }, async () => assert.fail('must use TS authentication'))
  try {
    const redirect = await app.inject('/api/v1/auth/me/?legacy=1')
    assert.equal(redirect.statusCode, 307)
    assert.equal(redirect.headers.location, 'http://localhost:80/api/v1/auth/me?legacy=1')
    const method = await app.inject({ method: 'HEAD', url: '/api/v1/auth/me' })
    assert.equal(method.statusCode, 405)
    assert.equal(method.headers.allow, 'GET')
    const preflight = await app.inject({ method: 'OPTIONS', url: '/api/v1/auth/login', headers: { origin: 'http://127.0.0.1:5173', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,x-legacy-client' } })
    assert.equal(preflight.statusCode, 200)
    assert.equal(preflight.body, 'OK')
    assert.equal(preflight.headers['access-control-allow-credentials'], 'true')
    const invalidJson = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'content-type': 'application/json' }, payload: '{"username":' })
    assert.equal(invalidJson.statusCode, 422)
    assert.deepEqual(invalidJson.json().detail, [{ type: 'json_invalid', loc: ['body', 12], msg: 'JSON decode error' }])
    const nullBody = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'content-type': 'application/json' }, payload: 'null' })
    assert.equal(nullBody.statusCode, 422)
    assert.equal(nullBody.json().detail[0].type, 'model_attributes_type')
    assert.equal((await app.inject({ url: '/api/v1/users', headers: { 'x-user': 'admin', 'x-role': 'admin' } })).statusCode, 401)
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'admin', password: 'fixture-password' } })
    assert.equal(login.statusCode, 200)
    assert.equal(login.headers['content-type'], 'application/json')
    assert.deepEqual(login.json(), { user: publicRow(rows[0]) })
    const cookie = String(login.headers['set-cookie']).split(';')[0]
    assert.ok(String(login.headers['set-cookie']).includes('HttpOnly; Max-Age=28800; Path=/; SameSite=lax'))
    const headers = { cookie }
    assert.equal((await app.inject({ url: '/api/v1/servers', headers })).statusCode, 200)
    const created = await app.inject({ method: 'POST', url: '/api/v1/users', headers, payload: { username: 'viewer', password: 'viewer-password', role: 'viewer', is_active: false, id: 999 } })
    assert.equal(created.statusCode, 201)
    assert.equal(created.json().id, 2)
    assert.equal(created.json().is_active, true)
    assert.ok(!created.body.includes('password'))
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/users', headers, payload: { username: 'viewer', password: 'viewer-password', role: 'admin' } })).statusCode, 409)
    const invalid = await app.inject({ method: 'POST', url: '/api/v1/users', headers, payload: { username: 'bad name', password: 'secret', role: 'owner' } })
    assert.equal(invalid.statusCode, 422)
    assert.ok(!invalid.body.includes('secret'))
    for (const body of [{ is_active: ['true'] }, { role: 'admin\n' }]) {
      const invalidUpdate = await app.inject({ method: 'PATCH', url: '/api/v1/users/2', headers, payload: body })
      assert.equal(invalidUpdate.statusCode, 422)
    }
    assert.equal((await app.inject({ method: 'PATCH', url: '/api/v1/users/2', headers, payload: { role: 'admin', is_active: 'false' } })).json().is_active, false)
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/users/2/reset-password', headers, payload: { password: 'replacement-password' } })).statusCode, 200)
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'viewer', password: 'replacement-password' } })).statusCode, 401)
    const origin = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { ...headers, origin: 'https://attacker.invalid' } })
    assert.equal(origin.statusCode, 403)
    assert.equal(origin.json().code, 'ORIGIN_NOT_ALLOWED')
    rows[0].role = 'viewer'
    assert.equal((await app.inject({ url: '/api/v1/users', headers })).statusCode, 403)
    assert.equal((await app.inject({ url: '/api/v1/servers', headers })).statusCode, 200)
    rows[0].is_active = false
    assert.equal((await app.inject({ url: '/api/v1/auth/me', headers })).statusCode, 401)
    assert.equal((await app.inject({ url: '/api/v1/servers', headers })).statusCode, 401)
    const logout = await app.inject({ method: 'POST', url: '/api/v1/auth/logout' })
    assert.equal(logout.statusCode, 204)
    assert.equal(logout.body, '')
    assert.match(String(logout.headers['set-cookie']), /Max-Age=0/)
  } finally { await app.close() }
})

test('initial administrator creates only absent names and never promotes or resets existing users', async () => {
  const existing: StoredUser = { id: 9, username: 'existing-viewer', password_hash: 'unchanged', role: 'viewer', is_active: false }
  const writes: StoredUser[] = []
  const store: UserStore = {
    async find(username) { return username === existing.username ? existing : writes.find(row => row.username === username) },
    async create(username, password_hash, role) { const user = { id: 10, username, password_hash, role, is_active: true }; writes.push(user); return user },
    async users() { throw new Error('unused') }, async update() { assert.fail('bootstrap must not update') },
  }
  await initializeAdmin(store, 'missing-password')
  await initializeAdmin(store, undefined, 'fixture-password')
  await initializeAdmin(store, existing.username, 'fixture-password')
  assert.deepEqual(existing, { id: 9, username: 'existing-viewer', password_hash: 'unchanged', role: 'viewer', is_active: false })
  assert.equal(writes.length, 0)
  await initializeAdmin(store, 'new-admin', 'fixture-password')
  await initializeAdmin(store, 'new-admin', 'different-password')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].role, 'admin')
  assert.equal(await verifyPassword('fixture-password', writes[0].password_hash), true)
})

test('session configuration preserves production Secure and token lifetime bounds', () => {
  const env = { PILOT_DATABASE_URL: 'postgresql://fixture:fixture@localhost/isolated', AUTH_USERS_OWNER: 'typescript', APP_ENV: 'production', APP_SECRET_KEY: 'fixture-signing-secret-at-least-32-characters' }
  assert.equal(config(env).auth?.secure, true)
  assert.equal(config(env).auth?.minutes, 480)
  assert.equal(config({ ...env, ACCESS_TOKEN_EXPIRE_MINUTES: '1' }).auth?.minutes, 1)
  assert.equal(config({ ...env, ACCESS_TOKEN_EXPIRE_MINUTES: '1440' }).auth?.minutes, 1440)
  for (const change of [{ APP_SECRET_KEY: 'short' }, { APP_SECRET_KEY: 'change-me-fixture-signing-secret-32' }, { SESSION_COOKIE_SECURE: 'false' }, { ACCESS_TOKEN_EXPIRE_MINUTES: '0' }, { ACCESS_TOKEN_EXPIRE_MINUTES: '1441' }]) assert.throws(() => config({ ...env, ...change }))
})
