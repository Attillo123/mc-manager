import assert from 'node:assert/strict'
import { test } from 'node:test'
test('Nginx switches auth/users together and preserves unmigrated routes', async () => {
  const base = 'http://127.0.0.1:8080'
  const login = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'preview-admin', password: 'preview-only-password' }) })
  assert.equal(login.status, 200); assert.equal(login.headers.get('x-api-implementation'), 'fastify-pilot')
  const cookie = login.headers.get('set-cookie').split(';')[0]
  for (const [method, path, implementation] of [
    ['GET', '/api/v1/auth/me', 'fastify-pilot'], ['POST', '/api/v1/auth/logout', 'fastify-pilot'],
    ['GET', '/api/v1/users?ignored=1', 'fastify-pilot'], ['GET', '/api/v1/servers', 'fastify-pilot'],
    ['GET', '/api/v1/servers/1', 'fastapi-fixture'], ['GET', '/api/v1/servers/1/status', 'fastapi-fixture'],
    ['GET', '/api/v1/nodes', 'fastapi-fixture'], ['GET', '/api/v1/auth/me/', 'fastapi-fixture'],
    ['GET', '/api/v1/%61uth/me', 'fastapi-fixture'], ['HEAD', '/api/v1/auth/me', 'fastapi-fixture'],
    ['POST', '/api/v1/servers', 'fastapi-fixture'], ['GET', '/api/v1/users-extra', 'fastapi-fixture'],
  ]) {
    const response = await fetch(`${base}${path}`, { method, redirect: 'manual', headers: { Cookie: cookie } })
    assert.equal(response.headers.get('x-api-implementation'), implementation, `${method} ${path}`)
    if (path === '/api/v1/servers/1') assert.equal(response.status, 200, 'Python reads TS-issued session')
  }
})
