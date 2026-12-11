import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import pg from 'pg'
const python = 'http://127.0.0.1:8000'
const ts = 'http://127.0.0.1:3000'
const owner = new pg.Client({ connectionString: process.env.PILOT_TEST_OWNER_URL })
await owner.connect()
after(() => owner.end())
async function request(origin, path, method = 'GET', payload, cookie, extra = {}) {
  const response = await fetch(`${origin}/api/v1${path}`, { method, headers: { ...(payload ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...extra }, ...(payload ? { body: JSON.stringify(payload) } : {}) })
  const body = response.status === 204 ? null : await response.json()
  if (response.status !== 204) assert.equal(response.headers.get('content-type'), 'application/json')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.match(response.headers.get('x-request-id'), /^[0-9a-f]{32}$/)
  if (body?.request_id) { assert.equal(body.request_id, response.headers.get('x-request-id')); delete body.request_id }
  return { status: response.status, body, cookie: response.headers.get('set-cookie')?.split(';')[0] }
}
async function compare(path, method, payload, cookie) {
  const old = await request(python, path, method, payload, cookie)
  const current = await request(ts, path, method, payload, cookie)
  assert.deepEqual({ status: current.status, body: current.body }, { status: old.status, body: old.body }, `${method || 'GET'} ${path}`)
  return current
}
test('real PostgreSQL auth/users cross-runtime and isolated writes', async () => {
  const unrelated = async () => {
    const result = []
    for (const table of ['mcsm_nodes', 'server_instances', 'backup_jobs', 'alembic_version']) result.push([table, (await owner.query(`SELECT row_to_json(t)::text AS row FROM public.${table} t ORDER BY row_to_json(t)::text`)).rows])
    return result
  }
  const before = await unrelated()
  const restricted = new pg.Client({ connectionString: process.env.PILOT_DATABASE_URL })
  await restricted.connect()
  try {
    for (const sql of ['UPDATE public.mcsm_nodes SET name=name', 'UPDATE public.server_instances SET name=name', 'UPDATE public.backup_jobs SET status=status', 'DELETE FROM public.users WHERE false', 'CREATE TABLE public.auth_forbidden_probe(id int)']) {
      await assert.rejects(restricted.query(sql), error => error.code === '42501', 'fixture role must not gain unrelated writes or DDL')
    }
  } finally { await restricted.end() }
  assert.equal((await owner.query('SELECT pg_try_advisory_lock(736301,3) AS locked')).rows[0].locked, false, 'TS owns the exclusive startup/maintenance lock')
  const login = { username: 'preview-admin', password: 'preview-only-password' }
  const old = await request(python, '/auth/login', 'POST', login)
  const current = await compare('/auth/login', 'POST', login)
  assert.equal(current.status, 200)
  await compare('/auth/me', 'GET', undefined, old.cookie)
  assert.equal((await request(python, '/auth/me', 'GET', undefined, current.cookie)).status, 200)
  await compare('/servers', 'GET', undefined, current.cookie)
  await compare('/users', 'GET', undefined, current.cookie)
  await compare('/users')
  await compare('/auth/me', 'GET', undefined, 'mc_manager_session=invalid')
  await compare('/auth/login', 'POST', { ...login, password: 'wrong' })
  for (const payload of [{}, { username: 'bad name', password: 'short', role: 'owner' }, { username: 1, password: null, role: 'viewer' }]) await compare('/users', 'POST', payload, old.cookie)
  await compare('/users', 'POST', { username: 'preview-admin', password: 'fixture-password', role: 'viewer' }, old.cookie)
  const viewer = await request(ts, '/auth/login', 'POST', { username: 'preview-viewer', password: login.password })
  await compare('/users', 'GET', undefined, viewer.cookie)
  const create = await request(ts, '/users', 'POST', { username: 'ts-created', password: 'fixture-password', role: 'viewer', id: 900, is_active: false }, old.cookie)
  assert.equal(create.status, 201); assert.equal(create.body.is_active, true)
  assert.ok(!JSON.stringify(create.body).includes('password'))
  const id = create.body.id
  const stored = (await owner.query('SELECT * FROM users WHERE id=$1', [id])).rows[0]
  assert.ok(stored.created_at); assert.ok(stored.updated_at); assert.ok(stored.password_hash.startsWith('$argon2id$'))
  assert.equal((await request(python, '/auth/login', 'POST', { username: 'ts-created', password: 'fixture-password' })).status, 200)
  assert.equal((await request(ts, `/users/${id}/reset-password`, 'POST', { password: 'replacement-password' }, old.cookie)).status, 200)
  assert.equal((await request(python, '/auth/login', 'POST', { username: 'ts-created', password: 'replacement-password' })).status, 200)
  assert.equal((await request(python, '/auth/login', 'POST', { username: 'ts-created', password: 'fixture-password' })).status, 401)
  await compare('/users/99999', 'PATCH', { role: 'admin' }, old.cookie)
  await compare('/users/not-int', 'PATCH', {}, old.cookie)
  await compare('/users/not-int', 'PATCH', { role: 'owner', is_active: ['true'] }, old.cookie)
  for (const payload of [{ role: 'admin\n' }, { is_active: ['true'] }, { is_active: {} }, { is_active: 2 }, { is_active: ' false ' }, { role: null, is_active: null }, { is_active: 'on' }]) await compare('/users/99999', 'PATCH', payload, old.cookie)
  for (const id of ['99999.0', '99_999', '-99999', '+99999']) await compare(`/users/${id}`, 'PATCH', {}, old.cookie)
  for (const method of ['PUT', 'DELETE']) await compare('/users', method, undefined, old.cookie)
  for (const [path, raw, media] of [
    ['/auth/login', '{"username":', 'application/json'],
    ['/auth/login', 'null', 'application/json'],
    ['/auth/login', '[]', 'application/json'],
    ['/auth/login', '{"username":"preview-admin","password":"wrong"}', 'application/vnd.api+json'],
    ['/auth/login', '{"username":"preview-admin","password":"wrong"}', 'text/plain'],
    ['/auth/logout', '{invalid-json', 'application/json'],
  ]) {
    const results = []
    for (const origin of [python, ts]) {
      const response = await fetch(`${origin}/api/v1${path}`, { method: 'POST', headers: { 'Content-Type': media }, body: raw })
      const body = response.status === 204 ? null : await response.json()
      if (body) delete body.request_id
      results.push({ status: response.status, body })
    }
    assert.deepEqual(results[1], results[0], `${path} ${media} ${raw}`)
  }
  for (const origin of ['http://127.0.0.1:5173', 'https://attacker.invalid']) {
    const results = []
    for (const target of [python, ts]) {
      const response = await fetch(`${target}/api/v1/auth/login`, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-legacy-client' } })
      results.push({ status: response.status, body: await response.text(), headers: ['access-control-allow-origin', 'access-control-allow-methods', 'access-control-allow-credentials', 'access-control-allow-headers', 'access-control-max-age', 'content-type'].map(name => response.headers.get(name)) })
    }
    assert.deepEqual(results[1], results[0], `CORS preflight ${origin}`)
  }
  const origin = await request(ts, '/auth/logout', 'POST', undefined, old.cookie, { Origin: 'https://attacker.invalid' })
  assert.equal(origin.status, 403); assert.equal(origin.body.code, 'ORIGIN_NOT_ALLOWED')
  await owner.query("UPDATE users SET role='viewer' WHERE username='preview-admin'")
  await compare('/users', 'GET', undefined, current.cookie)
  await compare('/servers', 'GET', undefined, current.cookie)
  await owner.query("UPDATE users SET is_active=false WHERE username='preview-admin'")
  await compare('/auth/me', 'GET', undefined, current.cookie)
  await compare('/servers', 'GET', undefined, current.cookie)
  await owner.query("UPDATE users SET is_active=true,role='admin' WHERE username='preview-admin'")
  await compare('/auth/logout', 'POST', undefined, old.cookie)
  assert.deepEqual(await unrelated(), before, 'auth/users must not write other business tables or Alembic state')
  console.log('Python-issued and TS-issued cookies/passwords work across runtimes; users sequence/defaults preserved')
})
