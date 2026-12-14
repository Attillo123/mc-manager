import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import { readFile, writeFile } from 'node:fs/promises'
import pg from 'pg'

const api = 'http://127.0.0.1:8000'
const pilot = 'http://127.0.0.1:3000'
const owner = new pg.Client({ connectionString: process.env.PILOT_TEST_OWNER_URL })
const reader = new pg.Client({ connectionString: process.env.PILOT_DATABASE_URL })
await owner.connect(); await reader.connect()
after(async () => { await owner.end(); await reader.end(); await writeFile(process.env.PILOT_TEST_CONTROL, '{}') })
const cookies = {}
async function login(name) {
  const response = await fetch(`${api}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: name, password: 'preview-only-password' }) })
  assert.equal(response.status, 200)
  return response.headers.get('set-cookie').split(';')[0]
}
for (const name of ['admin', 'viewer', 'deleted']) cookies[name] = await login(`preview-${name}`)
const headersFor = cookie => cookie ? { Cookie: cookie } : {}
const normalizeNames = rows => {
  const result = []
  for (let offset = 0; offset < rows.length;) {
    let end = offset + 1
    while (end < rows.length && rows[end].name === rows[offset].name) end++
    result.push(...rows.slice(offset, end).sort((a, b) => a.id - b.id)); offset = end
  }
  return result
}
async function snapshot() {
  const values = []
  for (const table of ['users', 'mcsm_nodes', 'server_instances', 'backup_jobs', 'alembic_version']) {
    const result = await owner.query(`SELECT row_to_json(t)::text AS value FROM public.${table} t ORDER BY row_to_json(t)::text`)
    values.push([table, result.rows])
  }
  return values
}
async function compare(cookie, path = '/api/v1/servers', extra = {}) {
  const before = await snapshot()
  const results = []
  for (const origin of [api, pilot]) {
    const response = await fetch(`${origin}${path}`, { headers: { ...headersFor(cookie), ...extra } })
    const body = await response.json()
    assert.match(response.headers.get('x-request-id'), /^[0-9a-f]{32}$/)
    assert.equal(response.headers.get('content-type'), 'application/json')
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    if (response.status !== 200) {
      assert.equal(body.request_id, response.headers.get('x-request-id'))
      delete body.request_id
    }
    const cors = ['access-control-allow-origin', 'access-control-allow-credentials', 'vary'].map(name => response.headers.get(name))
    results.push({ status: response.status, body: Array.isArray(body) ? normalizeNames(body) : body, cors })
  }
  assert.deepEqual(results[1], results[0])
  assert.deepEqual(await snapshot(), before, 'list/auth must leave every business table unchanged')
  return results[1]
}

test('empty list is [] for both admin and viewer', async () => {
  for (const role of ['admin', 'viewer']) assert.deepEqual((await compare(cookies[role])).body, [])
})

test('existing schema: multiple nodes, duplicate/Chinese names, daemon IDs, null and disabled nodes', async () => {
  await owner.query(`INSERT INTO mcsm_nodes (name,base_url,api_key_encrypted,is_enabled) VALUES
    ('Active fixture','https://panel.invalid','fixture-secret-encrypted',true),
    ('Disabled fixture','https://disabled.invalid','fixture-secret-encrypted',false)`)
  await owner.query(`INSERT INTO server_instances (node_id,remote_daemon_id,remote_instance_id,name,instance_type,reported_version,last_status) VALUES
    (1,'daemon-one','live','Alpha','minecraft/java','26.3','3'),
    (2,'daemon-two','offline','Alpha',NULL,NULL,NULL),
    (1,'daemon-other','same-instance','中文服务器','minecraft/java',NULL,'0'),
    (1,'daemon-one','same-instance','中文服务器',NULL,'1.20.1',NULL),
    (2,'disabled-daemon','disabled-instance','Zeta',NULL,NULL,'-1')`)
  for (const role of ['admin', 'viewer']) {
    const result = await compare(cookies[role])
    assert.equal(result.body.length, 5)
    assert.ok(result.body.some(row => row.node_id === 2 && row.last_status === null))
    for (const row of result.body) assert.deepEqual(Object.keys(row).sort(), ['id', 'node_id', 'remote_daemon_id', 'remote_instance_id', 'name', 'instance_type', 'reported_version', 'last_status'].sort())
  }
})

test('query is ignored identically and does not change scope or ordering', async () => {
  await compare(cookies.viewer, '/api/v1/servers?node_id=1&limit=1&name=%E4%B8%AD%E6%96%87')
})

for (const scenario of ['missing', 'invalid', 'expired', 'disabled', 'deleted']) {
  test(`same original 401 contract: ${scenario}`, async () => {
    if (scenario === 'deleted') await owner.query("DELETE FROM users WHERE username='preview-deleted'")
    const cookie = ({ missing: undefined, invalid: 'mc_manager_session=invalid.jwt.signature',
      expired: `mc_manager_session=${process.env.PILOT_TEST_EXPIRED}`, disabled: cookies.viewer, deleted: cookies.deleted })[scenario]
    if (scenario === 'disabled') await owner.query("UPDATE users SET is_active=false WHERE username='preview-viewer'")
    try { assert.equal((await compare(cookie)).status, 401) }
    finally { if (scenario === 'disabled') await owner.query("UPDATE users SET is_active=true WHERE username='preview-viewer'") }
  })
}

test('one existing Cookie observes changed role immediately; headers cannot forge identity', async () => {
  await owner.query("UPDATE users SET role='viewer' WHERE username='preview-admin'")
  try {
    assert.equal((await compare(cookies.admin)).status, 200)
    const me = await fetch(`${api}/api/v1/auth/me`, { headers: headersFor(cookies.admin) })
    assert.equal((await me.json()).role, 'viewer')
    const denied = await fetch(`${api}/api/v1/servers/1/start`, { method: 'POST', headers: headersFor(cookies.admin) })
    assert.equal(denied.status, 403)
    const forged = await fetch(`${pilot}/api/v1/servers`, { headers: { 'X-Role': 'admin', 'X-User': 'preview-admin', 'X-Auth-Url': 'http://attacker.invalid' } })
    assert.equal(forged.status, 401)
  } finally { await owner.query("UPDATE users SET role='admin' WHERE username='preview-admin'") }
})

test('simple GET allowed/unallowed Origin behavior matches FastAPI', async () => {
  for (const Origin of ['http://127.0.0.1:8080', 'https://attacker.invalid']) await compare(cookies.viewer, '/api/v1/servers', { Origin })
})

for (const auth of ['timeout', 'redirect', 'malformed', 'unavailable']) {
  test(`unavailable auth fails closed without reflecting internals: ${auth}`, async () => {
    const before = await snapshot()
    await writeFile(process.env.PILOT_TEST_CONTROL, JSON.stringify({ auth }))
    try {
      const reply = await fetch(`${pilot}/api/v1/servers`, { headers: headersFor(cookies.admin) })
      assert.equal(reply.status, 503)
      const body = await reply.json()
      assert.equal(body.code, 'AUTH_SERVICE_UNAVAILABLE')
      assert.equal(body.request_id, reply.headers.get('x-request-id'))
      assert.ok(!JSON.stringify(body).includes('fixture-upstream-secret'))
      assert.ok(!JSON.stringify(body).includes('127.0.0.1'))
      assert.deepEqual(await snapshot(), before)
    } finally { await writeFile(process.env.PILOT_TEST_CONTROL, '{}') }
  })
}

test('SELECT role cannot write, read users/keys or unneeded list fields, even after disabling session read-only', async () => {
  const before = await snapshot()
  await reader.query('SET default_transaction_read_only=off')
  for (const sql of [
    "UPDATE server_instances SET name='must-not-write'", 'DELETE FROM server_instances',
    "INSERT INTO server_instances (id,node_id,remote_daemon_id,remote_instance_id,name) VALUES (999,1,'d','i','bad')",
    'TRUNCATE server_instances', 'CREATE TABLE public.must_not_exist(id int)', 'CREATE TEMP TABLE must_not_exist(id int)',
    'SELECT * FROM users', 'SELECT api_key_encrypted FROM mcsm_nodes', 'SELECT last_synced_at FROM server_instances',
  ]) await assert.rejects(reader.query(sql), error => error.code === '42501', sql)
  assert.equal((await reader.query('SELECT id,name FROM server_instances')).rowCount, 5)
  assert.deepEqual(await snapshot(), before)
})

test('all direct unsupported routes reject without a remote call or a write', async () => {
  const before = await snapshot()
  for (const [method, path] of [['HEAD', '/api/v1/servers'], ['POST', '/api/v1/servers'], ['PUT', '/api/v1/servers'],
    ['GET', '/api/v1/servers/'], ['GET', '/api/v1/%73ervers'], ['GET', '/api/v1/servers/1'], ['GET', '/api/v1/servers/1/status']]) {
    const reply = await fetch(`${pilot}${path}`, { method, headers: headersFor(cookies.admin), redirect: 'manual' })
    assert.equal(reply.status, 404, `${method} ${path}`)
  }
  const audit = (await readFile(process.env.PILOT_TEST_AUDIT, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  assert.equal(audit.filter(event => event.remote).length, 0, 'list may never invoke the Panel')
  const authRequests = audit.filter(event => event.path === '/api/v1/auth/me')
  assert.ok(authRequests.length > 0)
  assert.equal(authRequests.filter(event => event.identity_headers).length, 0)
  assert.deepEqual(await snapshot(), before)
})
