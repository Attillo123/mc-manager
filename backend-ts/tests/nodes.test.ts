import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import { config } from '../src/config.js'
import { signSession } from '../src/session.js'
import type { NodesStore } from '../src/nodes-store.js'

test('3B routes use shared live auth, validate inputs, redact keys and preserve default mode', async () => {
  const settings = config({ PILOT_DATABASE_URL: 'postgresql://fixture:fixture@localhost/isolated', NODES_DATABASE_URL: 'postgresql://node_fixture:fixture@localhost/isolated', AUTH_USERS_OWNER: 'typescript', NODES_OWNER: 'typescript' })
  const user = { id: 1, username: 'fixture', role: 'admin', is_active: true, password_hash: 'unused' }
  const node = { id: 1, name: 'Fixture', base_url: 'http://panel.invalid/prefix', is_enabled: true, has_api_key: true, last_tested_at: null, last_test_status: null }
  const calls: unknown[] = []
  const nodes = {
    async listNodes() { calls.push('list'); return [node] },
    async createNode(values: unknown) { calls.push(values); return node },
    async updateNode(id: number, values: unknown) { calls.push([id, values]); return node },
    async deleteNode() { calls.push('delete') }, async testNode() { calls.push('test'); return { node, success: true, message: 'ok', daemon_count: 1 } },
    async syncNode() { calls.push('sync'); return [] }, async detail() { calls.push('detail'); return { id: 1 } },
  } as unknown as NodesStore
  const users = { async find() { return user }, async users() { return [] }, async create() { return user }, async update() { return user } }
  const app = createApp(settings, { userStore: users, nodes, async list() { return [] } })
  const cookie = `mc_manager_session=${await signSession(user.username, settings.auth!.secret, Math.floor(Date.now() / 1000) + 60)}`
  const headers = { cookie }
  try {
    assert.equal((await app.inject({ url: '/api/v1/nodes', headers: { 'x-user': 'admin', 'x-role': 'admin' } })).statusCode, 401)
    assert.equal(calls.length, 0)
    const created = await app.inject({ method: 'POST', url: '/api/v1/nodes', headers, payload: { name: 'Fixture', base_url: 'http://panel.invalid/prefix/', api_key: '  fixture-private-key  ', ignored: 'ignored' } })
    assert.equal(created.statusCode, 201); assert.equal(created.headers['content-type'], 'application/json')
    assert.deepEqual(calls.pop(), { name: 'Fixture', base_url: 'http://panel.invalid/prefix', api_key: 'fixture-private-key' })
    assert.ok(!created.body.includes('fixture-private-key'))
    for (const payload of [{ name: '', base_url: 'relative', api_key: '' }, { name: 'Fixture', base_url: 'http://user:secret@panel.invalid', api_key: 'fixture-private-key' }, { name: 'Fixture', base_url: 'ftp://panel.invalid', api_key: 'fixture-private-key' }, { name: 'Fixture', base_url: 'http://panel.invalid', api_key: '   ', is_enabled: ['true'] }]) {
      const invalid = await app.inject({ method: 'POST', url: '/api/v1/nodes', headers, payload })
      assert.equal(invalid.statusCode, 422); assert.ok(!invalid.body.includes('fixture-private-key')); assert.ok(!invalid.body.includes('user:secret'))
    }
    assert.equal((await app.inject({ method: 'PATCH', url: '/api/v1/nodes/1.0', headers, payload: { name: null, api_key: null, is_enabled: 'off' } })).statusCode, 200)
    assert.deepEqual(calls.pop(), [1, { is_enabled: false }])
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/nodes/1/test', headers, payload: 'ignored-not-json' })).statusCode, 200)
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/nodes/1/sync', headers })).statusCode, 200)
    assert.equal((await app.inject({ url: '/api/v1/servers/1/status', headers })).statusCode, 200)
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/servers/1/start', headers })).statusCode, 404)
    user.role = 'viewer'
    assert.equal((await app.inject({ url: '/api/v1/nodes', headers })).statusCode, 200)
    assert.equal((await app.inject({ method: 'DELETE', url: '/api/v1/nodes/1', headers })).statusCode, 403)
    user.is_active = false
    assert.equal((await app.inject({ url: '/api/v1/servers/1', headers })).statusCode, 401)
    assert.equal((await app.inject({ url: '/api/v1/nodes', headers })).statusCode, 401)
  } finally { await app.close() }
  assert.throws(() => config({ PILOT_DATABASE_URL: settings.databaseUrl, NODES_OWNER: 'typescript', NODES_DATABASE_URL: settings.nodes!.databaseUrl }))
  assert.equal(config({ PILOT_DATABASE_URL: settings.databaseUrl }).nodes, undefined)
})
