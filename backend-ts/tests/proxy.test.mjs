import assert from 'node:assert/strict'
import http from 'node:http'
import { test } from 'node:test'

const base = 'http://127.0.0.1:8080'
const login = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ username: 'preview-viewer', password: 'preview-only-password' }) })
assert.equal(login.status, 200)
assert.equal(login.headers.get('x-api-implementation'), 'fastapi-fixture')
const cookie = login.headers.get('set-cookie').split(';')[0]

test('only raw exact GET list, including query, selects Fastify', async () => {
  for (const path of ['/api/v1/servers', '/api/v1/servers?ignored=1', '/api/v1/servers?path=/servers/1/status']) {
    const response = await fetch(`${base}${path}`, { headers: { Cookie: cookie } })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('x-api-implementation'), 'fastify-pilot')
    assert.equal((await response.json()).length, 2)
  }
})

test('HEAD, writes, options, slash, encoded paths, details and other APIs remain FastAPI', async () => {
  const cases = [
    ['HEAD', '/api/v1/servers', 405], ['POST', '/api/v1/servers', 405], ['PUT', '/api/v1/servers', 405],
    ['PATCH', '/api/v1/servers', 405], ['DELETE', '/api/v1/servers', 405], ['OPTIONS', '/api/v1/servers', 405],
    ['GET', '/api/v1/servers/', 307], ['GET', '/api/v1/%73ervers', 200], ['GET', '/api//v1/servers', 404],
    ['GET', '/api/v1/servers/1', 200], ['GET', '/api/v1/servers/1/status', 200],
    ['GET', '/api/v1/auth/me', 200], ['GET', '/api/v1/users', 403],
    ['POST', '/api/v1/servers/1/start', 403], ['GET', '/api/v1/servers/1/backups', 200],
  ]
  for (const [method, path, status] of cases) {
    const response = await fetch(`${base}${path}`, { method, headers: { Cookie: cookie }, redirect: 'manual' })
    assert.equal(response.headers.get('x-api-implementation'), 'fastapi-fixture', `${method} ${path}`)
    assert.equal(response.status, status, `${method} ${path}`)
  }
})

test('write Origin protection and forwarded Host/proto remain owned by FastAPI', async () => {
  const blocked = await fetch(`${base}/api/v1/servers`, { method: 'POST', headers: { Cookie: cookie, Origin: 'https://attacker.invalid' } })
  assert.equal(blocked.status, 403)
  assert.equal((await blocked.json()).code, 'ORIGIN_NOT_ALLOWED')
  assert.equal(blocked.headers.get('x-api-implementation'), 'fastapi-fixture')
  const slash = await new Promise((resolve, reject) => {
    const request = http.request(`${base}/api/v1/servers/?x=1`, {
      headers: { Host: 'preview.example:8080', 'X-Forwarded-Proto': 'https' },
    }, response => {
      response.resume()
      response.on('end', () => resolve(response))
    })
    request.on('error', reject)
    request.end()
  })
  assert.equal(slash.statusCode, 307)
  assert.equal(slash.headers.location, 'https://preview.example:8080/api/v1/servers?x=1')
  const options = await fetch(`${base}/api/v1/servers`, { method: 'OPTIONS', headers: { Origin: base, 'Access-Control-Request-Method': 'GET' } })
  assert.equal(options.status, 200)
  assert.equal(options.headers.get('access-control-allow-origin'), base)
  assert.equal(options.headers.get('x-api-implementation'), 'fastapi-fixture')
})
