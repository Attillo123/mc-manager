import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'

test('lifecycle Nginx module handles four actions and leaves other execution paths in Python', async () => {
  const base = 'http://127.0.0.1:8080'
  const login = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'preview-admin', password: 'preview-only-password' }) })
  const headers = { Cookie: login.headers.get('set-cookie').split(';')[0] }
  for (const [method, path, impl] of [
    ['POST', '/api/v1/servers/1/start', 'fastify-pilot'], ['POST', '/api/v1/servers/1/stop', 'fastify-pilot'],
    ['POST', '/api/v1/servers/1/restart?legacy=1', 'fastify-pilot'], ['POST', '/api/v1/servers/1/save', 'fastify-pilot'],
    ['POST', '/api/v1/servers/1/start/', 'fastify-pilot'], ['GET', '/api/v1/servers/1/start', 'fastify-pilot'],
    ['POST', '/api/v1/servers/1/command', 'fastapi-fixture'], ['GET', '/api/v1/servers/1/players', 'fastapi-fixture'],
    ['GET', '/api/v1/servers/1/backups', 'fastapi-fixture'], ['POST', '/api/v1/servers/1/whitelist/on', 'fastapi-fixture'],
    ['POST', '/api/v1/servers/1/start/extra', 'fastapi-fixture'], ['POST', '/api/v1/servers/1/%73tart', 'fastapi-fixture'],
  ]) {
    const response = await fetch(`${base}${path}`, { method, headers, redirect: 'manual' })
    assert.equal(response.headers.get('x-api-implementation'), impl, `${method} ${path}`)
    if (path.endsWith('/start') && method === 'GET') assert.equal(response.status, 405)
    else if (['/api/v1/servers/1/start', '/api/v1/servers/1/stop', '/api/v1/servers/1/restart?legacy=1', '/api/v1/servers/1/save'].includes(path)) assert.equal(response.status, 200)
  }
  const audit = (await readFile(process.env.PANEL_TEST_AUDIT, 'utf8')).trim().split('\n').filter(Boolean).map(row => JSON.parse(row))
  assert.ok(audit.some(row => row.path.endsWith('/api/protected_instance/command') && row.command === 'save-all'))
})
