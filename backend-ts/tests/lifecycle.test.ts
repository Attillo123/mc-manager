import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import { config } from '../src/config.js'
import { signSession } from '../src/session.js'
import type { NodesStore } from '../src/nodes-store.js'

test('lifecycle fixed routes use live admin session, raw body is ignored and default stays disabled', async () => {
  const settings = config({ PILOT_DATABASE_URL: 'postgresql://auth:fixture@localhost/isolated', NODES_DATABASE_URL: 'postgresql://nodes:fixture@localhost/isolated', AUTH_USERS_OWNER: 'typescript', NODES_OWNER: 'typescript', LIFECYCLE_OWNER: 'typescript' })
  const user = { id: 1, username: 'fixture', role: 'admin', is_active: true, password_hash: 'unused' }
  const calls: unknown[] = []
  const nodes = { async lifecycle(id: number, action: string) { calls.push([id, action]); return { success: true, action, message: 'fixture', server: { id } } } } as unknown as NodesStore
  const users = { async find() { return user }, async users() { return [] }, async create() { return user }, async update() { return user } }
  const app = createApp(settings, { userStore: users, nodes, async list() { return [] } })
  const headers = { cookie: `mc_manager_session=${await signSession(user.username, settings.auth!.secret, Math.floor(Date.now() / 1000) + 60)}` }
  try {
    for (const action of ['start', 'stop', 'restart', 'save']) {
      assert.equal((await app.inject({ method: 'POST', url: `/api/v1/servers/7/${action}`, headers: { 'x-user': 'admin' } })).statusCode, 401)
      const reply = await app.inject({ method: 'POST', url: `/api/v1/servers/7/${action}`, headers: { ...headers, 'content-type': 'application/json' }, payload: '{invalid-ignored-body' })
      assert.equal(reply.statusCode, 200); assert.equal(reply.headers['content-type'], 'application/json')
      assert.deepEqual(calls.pop(), [7, action])
    }
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/servers/bad/start', headers })).statusCode, 422)
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/servers/7/start', headers })).statusCode, 405)
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/servers/7/command', headers })).statusCode, 404)
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/servers/7/save', headers: { ...headers, origin: 'https://attacker.invalid' } })).statusCode, 403)
    user.role = 'viewer'
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/servers/7/start', headers })).statusCode, 403)
    user.is_active = false
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/servers/7/stop', headers })).statusCode, 401)
    assert.equal(calls.length, 0)
  } finally { await app.close() }
  assert.throws(() => config({ PILOT_DATABASE_URL: settings.databaseUrl, AUTH_USERS_OWNER: 'typescript', LIFECYCLE_OWNER: 'typescript' }))
  assert.equal(config({ PILOT_DATABASE_URL: settings.databaseUrl }).lifecycle, undefined)
})
