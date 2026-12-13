import assert from 'node:assert/strict'
import { test } from 'node:test'
import { config } from '../src/config.js'
import { createApp } from '../src/app.js'

const settings = config({ PILOT_DATABASE_URL: 'postgresql://reader:fixture@127.0.0.1/isolated', FASTAPI_ORIGIN: 'http://127.0.0.1:18002' })
const user = { id: 1, username: 'fixture', role: 'viewer', is_active: true }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

test('serves the existing authenticated-app health contract', async () => {
  let healthChecks = 0
  const app = createApp(settings, {
    async list() { return [] },
    async health() { healthChecks++ },
  })
  try {
    const reply = await app.inject('/api/v1/health')
    assert.equal(reply.statusCode, 200)
    assert.deepEqual(reply.json(), { status: 'ok', database: 'ok' })
    assert.equal(healthChecks, 1)
  } finally { await app.close() }
})

test('forwards only Cookie to the configured auth URL and ignores client identity/request IDs', async () => {
  let queries = 0
  const auth: typeof fetch = async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:18002/api/v1/auth/me')
    assert.deepEqual(options?.headers, { Cookie: 'mc_manager_session=fixture' })
    assert.equal(options?.redirect, 'error')
    assert.ok(options?.signal)
    return json(user)
  }
  const app = createApp(settings, { async list() { queries++; return [] } }, auth)
  try {
    const reply = await app.inject({ url: '/api/v1/servers?ignored=1', headers: {
      cookie: 'mc_manager_session=fixture', 'x-user': 'admin', 'x-role': 'admin',
      'x-request-id': 'client-controlled', 'x-auth-url': 'https://attacker.invalid',
    } })
    assert.equal(reply.statusCode, 200)
    assert.deepEqual(reply.json(), [])
    assert.equal(queries, 1)
    assert.equal(reply.headers['content-type'], 'application/json')
    assert.equal(reply.headers['cache-control'], 'no-store')
    assert.match(String(reply.headers['x-request-id']), /^[0-9a-f]{32}$/)
  } finally { await app.close() }
})

test('preserves auth error fields with its own request ID, without querying', async () => {
  const app = createApp(settings, { async list() { assert.fail('must not query') } }, async () => json({
    code: 'HTTP_401', message: '登录已失效', detail: '登录已失效', request_id: 'upstream-reference',
  }, 401))
  try {
    const reply = await app.inject('/api/v1/servers')
    assert.equal(reply.statusCode, 401)
    assert.deepEqual(reply.json(), { code: 'HTTP_401', message: '登录已失效', detail: '登录已失效', request_id: reply.headers['x-request-id'] })
    assert.notEqual(reply.headers['x-request-id'], 'upstream-reference')
  } finally { await app.close() }
})

for (const scenario of ['offline', '500', '403', 'bad-json', 'malformed-401', 'inactive-200', 'malformed-200']) {
  test(`fails closed and redacts an unavailable/malformed auth upstream: ${scenario}`, async () => {
    const app = createApp(settings, { async list() { assert.fail('must not query') } }, async () => {
      if (scenario === 'offline') throw new Error('secret-cookie-or-internal-url')
      if (scenario === 'bad-json') return new Response('secret-cookie-or-internal-url')
      if (scenario === 'inactive-200') return json({ ...user, is_active: false })
      if (scenario === 'malformed-200') return json({ role: 'admin' })
      if (scenario === 'malformed-401') return json({ message: 'secret-cookie-or-internal-url' }, 401)
      return json({ message: 'secret-cookie-or-internal-url' }, Number(scenario))
    })
    try {
      const reply = await app.inject('/api/v1/servers')
      assert.equal(reply.statusCode, 503)
      assert.equal(reply.json().code, 'AUTH_SERVICE_UNAVAILABLE')
      assert.equal(reply.json().request_id, reply.headers['x-request-id'])
      assert.ok(!reply.body.includes('secret-cookie-or-internal-url'))
    } finally { await app.close() }
  })
}

test('does not expose HEAD, trailing-slash, alternate paths or write operations', async () => {
  let authCalls = 0
  const app = createApp(settings, { async list() { assert.fail('must not query') } }, async () => { authCalls++; return json(user) })
  try {
    for (const [method, url] of [['HEAD', '/api/v1/servers'], ['POST', '/api/v1/servers'], ['GET', '/api/v1/servers/'], ['GET', '/api/v1/servers/1'], ['GET', '/api/v1/servers/1/status'], ['GET', '/api/v1/%73ervers']]) {
      const reply = await app.inject({ method: method as 'GET', url })
      assert.equal(reply.statusCode, 404, `${method} ${url}`)
    }
    assert.equal(authCalls, 0)
  } finally { await app.close() }
})

test('matches simple GET CORS headers without trusting Origin for authentication', async () => {
  const app = createApp(settings, { async list() { return [] } }, async () => json(user))
  try {
    for (const origin of ['http://127.0.0.1:5173', 'https://attacker.invalid']) {
      const reply = await app.inject({ url: '/api/v1/servers', headers: { origin } })
      assert.equal(reply.headers['access-control-allow-credentials'], 'true')
      assert.equal(reply.headers['access-control-allow-origin'], origin.includes('5173') ? origin : undefined)
    }
  } finally { await app.close() }
})

test('configuration rejects URL credentials/redirect paths and unsafe origins', () => {
  for (const origin of ['https://user:secret@host', 'https://host/path', 'https://host?next=attacker', 'file:///tmp/auth']) {
    assert.throws(() => config({ PILOT_DATABASE_URL: settings.databaseUrl, FASTAPI_ORIGIN: origin }))
  }
  for (const origins of ['*', '[null]', 'https://host/path']) assert.throws(() => config({ PILOT_DATABASE_URL: settings.databaseUrl, BACKEND_CORS_ORIGINS: origins }))
  assert.throws(() => config({ PILOT_DATABASE_URL: 'sqlite:///data.db' }))
  assert.throws(() => config({ PILOT_DATABASE_URL: settings.databaseUrl, AUTH_TIMEOUT_MS: '0' }))
})
