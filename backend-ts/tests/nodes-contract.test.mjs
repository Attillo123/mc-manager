import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import { readFile, writeFile } from 'node:fs/promises'
import pg from 'pg'
import { nodesDatabase } from '../dist/nodes-store.js'
const python = 'http://127.0.0.1:8000'
const ts = 'http://127.0.0.1:3000'
const owner = new pg.Client({ connectionString: process.env.PILOT_TEST_OWNER_URL })
await owner.connect()
after(async () => { await owner.end(); await writeFile(process.env.PILOT_TEST_CONTROL, '{}') })
async function request(origin, path, method = 'GET', payload, cookie) {
  const response = await fetch(`${origin}/api/v1${path}`, { method, headers: { ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}) })
  const body = response.status === 204 ? null : await response.json()
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.match(response.headers.get('x-request-id'), /^[0-9a-f]{32}$/)
  if (body?.request_id) { assert.equal(body.request_id, response.headers.get('x-request-id')); delete body.request_id }
  if (response.status !== 204) assert.equal(response.headers.get('content-type'), 'application/json')
  return { status: response.status, body, cookie: response.headers.get('set-cookie')?.split(';')[0] }
}
async function compare(path, method = 'GET', payload, cookie) {
  const old = await request(python, path, method, payload, cookie)
  const current = await request(ts, path, method, payload, cookie)
  assert.deepEqual({ status: current.status, body: current.body }, { status: old.status, body: old.body }, `${method} ${path}`)
  return current
}
const mode = async value => writeFile(process.env.PILOT_TEST_CONTROL, JSON.stringify({ panel_mode: value }))
const events = async () => (await readFile(process.env.PANEL_TEST_AUDIT, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
test('real PostgreSQL/FastAPI/Fastify/Panel node and discovery contracts', { timeout: 120000 }, async () => {
  const usersBefore = (await owner.query('SELECT row_to_json(t)::text AS row FROM users t ORDER BY id')).rows
  const unsafe = nodesDatabase(process.env.PILOT_TEST_OWNER_URL, Buffer.alloc(32))
  try { await assert.rejects(unsafe.checkRole()) } finally { await unsafe.close() }
  const competing = nodesDatabase(process.env.NODES_DATABASE_URL, Buffer.alloc(32))
  try { await competing.checkRole(); await assert.rejects(competing.acquireWriter(), /Node writer already running/) } finally { await competing.close() }
  const admin = (await request(ts, '/auth/login', 'POST', { username: 'preview-admin', password: 'preview-only-password' })).cookie
  const viewer = (await request(ts, '/auth/login', 'POST', { username: 'preview-viewer', password: 'preview-only-password' })).cookie
  assert.equal((await owner.query('SELECT pg_try_advisory_lock(736301,4) AS locked')).rows[0].locked, false)
  const role = new pg.Client({ connectionString: process.env.NODES_DATABASE_URL }); await role.connect()
  try {
    for (const sql of ['UPDATE users SET role=role', 'UPDATE backup_jobs SET status=status', 'DELETE FROM server_instances WHERE false', 'CREATE TABLE public.forbidden_probe(id int)']) await assert.rejects(role.query(sql), error => error.code === '42501')
  } finally { await role.end() }
  await compare('/nodes'); await compare('/nodes', 'GET', undefined, viewer)
  const payload = { name: 'Fixture node', base_url: `${process.env.PANEL_FIXTURE_ORIGIN}/`, api_key: '  fixture-key  ' }
  for (const invalid of [{}, { ...payload, name: '', api_key: '' }, { ...payload, base_url: 'relative' }, { ...payload, base_url: 'ftp://panel.invalid' }, { ...payload, base_url: 'http://user:fixture-password@panel.invalid' }, { ...payload, api_key: '   ', is_enabled: ['true'] }]) await compare('/nodes', 'POST', invalid, admin)
  const old = await request(python, '/nodes', 'POST', payload, admin)
  const created = await request(ts, '/nodes', 'POST', { ...payload, base_url: 'http://127.0.0.1:18005/nested/panel/' }, admin)
  assert.equal(old.status, 201); assert.equal(created.status, 201)
  assert.equal(created.body.id, old.body.id + 1)
  assert.equal(created.body.base_url, 'http://127.0.0.1:18005/nested/panel')
  assert.ok(!JSON.stringify(created.body).includes('fixture-key'))
  const id = old.body.id; const second = created.body.id
  const legacy = (await owner.query("INSERT INTO server_instances(node_id,remote_instance_id,name,instance_type,last_status) VALUES($1,'same','Legacy empty daemon','legacy-kind','0') RETURNING *", [id])).rows[0]
  assert.equal(legacy.remote_daemon_id, '')
  await compare('/nodes', 'GET', undefined, admin)
  await compare(`/nodes/${id}`, 'PATCH', { name: 'Updated', api_key: null, is_enabled: 'true' }, admin)
  await compare('/nodes/not-int', 'PATCH', { name: '' }, admin)
  await compare('/nodes/999999', 'DELETE', undefined, admin)
  for (const [method, suffix] of [['PATCH', ''], ['DELETE', ''], ['POST', '/test'], ['POST', '/sync']]) assert.equal((await request(ts, `/nodes/${id}${suffix}`, method, method === 'PATCH' ? {} : undefined, viewer)).status, 403)
  // Python-created ciphertext is consumed by TS and TS-created ciphertext by Python.
  for (const [origin, target] of [[ts, id], [python, second]]) {
    const tested = await request(origin, `/nodes/${target}/test`, 'POST', undefined, admin)
    assert.equal(tested.status, 200); assert.equal(tested.body.daemon_count, 3)
    assert.equal(tested.body.node.last_test_status, 'success')
    assert.match(tested.body.node.last_tested_at, /^\d{4}-\d\d-\d\dT.*Z$/)
  }
  await compare('/nodes', 'GET', undefined, admin)
  const baselineSync = await request(python, `/nodes/${id}/sync`, 'POST', undefined, admin)
  const tsSync = await request(ts, `/nodes/${id}/sync`, 'POST', undefined, admin)
  assert.equal(tsSync.status, 200); assert.deepEqual(tsSync.body, baselineSync.body)
  const originalIds = tsSync.body.map(row => row.id)
  assert.equal(new Set(originalIds).size, 3); assert.equal(originalIds.length, 4)
  assert.equal(tsSync.body[0].id, tsSync.body[1].id)
  assert.deepEqual((await owner.query('SELECT * FROM server_instances WHERE id=$1', [legacy.id])).rows[0], legacy, 'old empty-daemon identity and cache remain unchanged')
  const sequence = (await owner.query('SELECT last_value FROM server_instances_id_seq')).rows
  const concurrent = await Promise.all([request(ts, `/nodes/${id}/sync`, 'POST', undefined, admin), request(ts, `/nodes/${id}/sync`, 'POST', undefined, admin)])
  for (const response of concurrent) assert.deepEqual(response.body.map(row => row.id), originalIds)
  assert.deepEqual((await owner.query('SELECT last_value FROM server_instances_id_seq')).rows, sequence)
  assert.equal((await request(ts, `/nodes/${second}/sync`, 'POST', undefined, admin)).status, 200)
  assert.equal((await owner.query('SELECT count(*)::integer AS count FROM server_instances WHERE node_id=$1', [second])).rows[0].count, 3)
  const beforeInvalidSync = (await owner.query('SELECT row_to_json(t)::text AS row FROM server_instances t ORDER BY id')).rows
  await writeFile(process.env.PILOT_TEST_CONTROL, JSON.stringify({ invalid_sync: true }))
  assert.equal((await compare(`/nodes/${id}/sync`, 'POST', undefined, admin)).status, 500)
  assert.deepEqual((await owner.query('SELECT row_to_json(t)::text AS row FROM server_instances t ORDER BY id')).rows, beforeInvalidSync, 'failed sync rolls back every inserted/updated row')
  await writeFile(process.env.PILOT_TEST_CONTROL, '{}')
  await writeFile(process.env.PILOT_TEST_CONTROL, JSON.stringify({ empty_sync: true }))
  const beforeEmpty = (await owner.query('SELECT row_to_json(t)::text AS row FROM server_instances t ORDER BY id')).rows
  assert.deepEqual((await compare(`/nodes/${id}/sync`, 'POST', undefined, admin)).body, [])
  assert.deepEqual((await owner.query('SELECT row_to_json(t)::text AS row FROM server_instances t ORDER BY id')).rows, beforeEmpty, 'empty discovery must not delete prior instances or rewrite caches')
  await writeFile(process.env.PILOT_TEST_CONTROL, '{}')
  const server = originalIds[0]
  await compare(`/servers/${server}`, 'GET', undefined, viewer)
  await compare(`/servers/${server}/status`, 'GET', undefined, admin)
  for (const failure of ['auth-http', 'http', 'invalid-json', 'auth-api', 'api', 'shape', 'timeout']) {
    const before = (await owner.query('SELECT row_to_json(t)::text AS row FROM server_instances t ORDER BY id')).rows
    await mode(failure)
    const result = await compare(`/servers/${server}`, 'GET', undefined, admin)
    assert.equal(result.status, 200); assert.ok(result.body.remote_error_code)
    assert.ok(!JSON.stringify(result.body).includes('fixture-sensitive'))
    assert.deepEqual((await owner.query('SELECT row_to_json(t)::text AS row FROM server_instances t ORDER BY id')).rows, before)
  }
  await mode('auth-http')
  const testFail = await compare(`/nodes/${id}/sync`, 'POST', undefined, admin); assert.equal(testFail.status, 502)
  const testedFailure = await request(ts, `/nodes/${id}/test`, 'POST', undefined, admin)
  assert.equal(testedFailure.status, 502)
  assert.equal((await request(ts, '/nodes', 'GET', undefined, admin)).body.find(row => row.id === id).last_test_status, 'failed')
  await mode(null)
  await compare(`/nodes/${id}`, 'PATCH', { is_enabled: false }, admin)
  assert.equal((await compare(`/servers/${server}`, 'GET', undefined, viewer)).status, 503)
  assert.equal((await request(ts, `/nodes/${id}/test`, 'POST', undefined, admin)).status, 200)
  await compare(`/nodes/${id}`, 'PATCH', { is_enabled: true }, admin)
  await owner.query("UPDATE users SET role='viewer' WHERE username='preview-admin'")
  await compare(`/nodes/${id}/sync`, 'POST', undefined, admin)
  await owner.query("UPDATE users SET is_active=false WHERE username='preview-admin'")
  await compare('/nodes', 'GET', undefined, admin)
  await owner.query("UPDATE users SET role='admin',is_active=true WHERE username='preview-admin'")
  const job = '00000000-0000-4000-8000-00000000003b'
  const insertJob = async active => owner.query("INSERT INTO backup_jobs(id,server_id,active_server_id,status,archive,directories,message,created_at,deadline_at) VALUES($1,$2,$3,'unknown','/fixture.zip','[]','fixture',now(),now()+interval '1 hour')", [job, server, active ? server : null])
  await insertJob(true)
  assert.equal((await compare(`/nodes/${id}`, 'DELETE', undefined, admin)).body.code, 'BACKUP_BUSY')
  assert.equal((await request(python, `/servers/${server}/start`, 'POST', undefined, admin)).body.code, 'BACKUP_BUSY')
  await owner.query('DELETE FROM backup_jobs WHERE id=$1', [job])
  await owner.query('SELECT pg_advisory_lock_shared(736302,$1::integer)', [id])
  let deletionFinished = false
  const deletion = request(ts, `/nodes/${id}`, 'DELETE', undefined, admin).then(result => { deletionFinished = true; return result })
  await new Promise(resolve => setTimeout(resolve, 100)); assert.equal(deletionFinished, false)
  await insertJob(true)
  await owner.query('SELECT pg_advisory_unlock_shared(736302,$1::integer)', [id])
  assert.equal((await deletion).status, 409)
  await owner.query('UPDATE backup_jobs SET active_server_id=NULL WHERE id=$1', [job])
  assert.equal((await request(ts, `/nodes/${id}`, 'DELETE', undefined, admin)).status, 204)
  assert.equal((await owner.query('SELECT count(*)::integer AS count FROM backup_jobs WHERE id=$1', [job])).rows[0].count, 0)
  assert.equal((await owner.query('SELECT count(*)::integer AS count FROM server_instances WHERE node_id=$1', [id])).rows[0].count, 0)
  assert.deepEqual((await owner.query('SELECT row_to_json(t)::text AS row FROM users t ORDER BY id')).rows, usersBefore)
  const audit = await events()
  assert.ok(audit.some(row => row.path.startsWith('/nested/panel/api/')))
  assert.ok(audit.every(row => !row.identity_headers && row.has_key))
  console.log('Node contracts: ciphertext interoperability, prefix/pagination, cache/errors, sync races, restricted role and backup/delete guards passed')
})
