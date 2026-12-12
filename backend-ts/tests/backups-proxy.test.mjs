import assert from 'node:assert/strict'
import { test } from 'node:test'

test('Nginx routes only the four exact backup contracts to TypeScript', async () => {
  const base = 'http://127.0.0.1:8080'
  const login = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'preview-admin', password: 'preview-only-password' }) })
  const cookie = login.headers.get('set-cookie')?.split(';')[0]
  const headers = cookie ? { Cookie: cookie } : {}
  for (const [method, path, implementation] of [
    ['GET', '/api/v1/servers/1/backup/capability', 'fastify-pilot'],
    ['GET', '/api/v1/servers/1/backups', 'fastify-pilot'],
    ['GET', '/api/v1/servers/1/backup/00000000-0000-4000-8000-000000000001', 'fastify-pilot'],
    ['POST', '/api/v1/servers/1/backup', 'fastify-pilot'],
    ['PUT', '/api/v1/servers/1/backup', 'fastapi-fixture'],
    ['DELETE', '/api/v1/servers/1/backups', 'fastapi-fixture'],
    ['GET', '/api/v1/servers/1/backups/extra', 'fastapi-fixture'],
    ['POST', '/api/v1/servers/1/backup/capability', 'fastapi-fixture'],
    ['POST', '/api/v1/servers/1/backup/00000000-0000-4000-8000-000000000001', 'fastapi-fixture'],
    ['GET', '/api/v1/servers/not-int/backups', 'fastapi-fixture'],
    ['GET', '/api/v1/servers/1/%62ackups', 'fastapi-fixture'],
  ]) {
    const response = await fetch(`${base}${path}`, { method, headers, redirect: 'manual' })
    assert.equal(response.headers.get('x-api-implementation'), implementation, `${method} ${path}`)
  }
})
