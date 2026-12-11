import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import { config } from '../src/config.js'
import { hashPassword } from '../src/session.js'
import type { StoredUser, UserStore } from '../src/users.js'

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
    assert.equal((await app.inject({ url: '/api/v1/users', headers: { 'x-user': 'admin', 'x-role': 'admin' } })).statusCode, 401)
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'admin', password: 'fixture-password' } })
    assert.equal(login.statusCode, 200)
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
