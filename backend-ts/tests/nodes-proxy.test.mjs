import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile, writeFile } from 'node:fs/promises'
const api = 'http://127.0.0.1:8080'
const events = async () => (await readFile(process.env.PANEL_TEST_AUDIT, 'utf8')).trim().split('\n').filter(Boolean).map(row => JSON.parse(row))
test('Nginx switches the node module and Python lifecycle refreshes have one TS cache writer', async () => {
  const login = await fetch(`${api}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'preview-admin', password: 'preview-only-password' }) })
  assert.equal(login.status, 200)
  const headers = { Cookie: login.headers.get('set-cookie').split(';')[0] }
  for (const [method, path, implementation] of [
    ['GET', '/api/v1/nodes', 'fastify-pilot'], ['GET', '/api/v1/nodes/?ignored=1', 'fastify-pilot'],
    ['GET', '/api/v1/servers', 'fastify-pilot'], ['GET', '/api/v1/servers/1', 'fastify-pilot'],
    ['GET', '/api/v1/servers/1/status?refresh=1', 'fastify-pilot'], ['HEAD', '/api/v1/servers/1', 'fastify-pilot'],
    ['GET', '/api/v1/servers/1/backups', 'fastapi-fixture'], ['POST', '/api/v1/servers/999999/stop', 'fastapi-fixture'],
    ['GET', '/api/v1/nodes-extra', 'fastapi-fixture'], ['GET', '/api/v1/%6eodes', 'fastapi-fixture'],
    ['GET', '/api/v1/servers/1/status/extra', 'fastapi-fixture'], ['POST', '/api/v1/servers', 'fastapi-fixture'],
  ]) {
    const response = await fetch(`${api}${path}`, { method, headers, redirect: 'manual' })
    assert.equal(response.headers.get('x-api-implementation'), implementation, `${method} ${path}`)
  }
  for (const offline of [false, true]) {
    await writeFile(process.env.PILOT_TEST_CONTROL, JSON.stringify({ delegate_offline: offline }))
    const before = await events()
    const operation = await fetch(`${api}/api/v1/servers/1/start`, { method: 'POST', headers })
    const body = await operation.json()
    assert.equal(operation.headers.get('x-api-implementation'), 'fastapi-fixture')
    assert.equal(operation.status, offline ? 503 : 200)
    if (offline) assert.equal(body.code, 'NODE_SERVICE_UNAVAILABLE')
    else assert.equal(body.server.name, 'Fixture survival')
    const after = await events()
    const count = (rows, suffix) => rows.filter(row => row.path.endsWith(suffix)).length
    assert.equal(count(after, '/api/protected_instance/open') - count(before, '/api/protected_instance/open'), 1, 'Python sends the lifecycle request once')
    assert.equal(count(after, '/api/instance') - count(before, '/api/instance'), offline ? 0 : 1, 'only TS refreshes details; dependency failure never falls back or resends')
  }
  await writeFile(process.env.PILOT_TEST_CONTROL, '{}')
})
