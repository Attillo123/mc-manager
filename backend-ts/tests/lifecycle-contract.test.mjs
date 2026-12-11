import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import { readFile, writeFile } from 'node:fs/promises'
import pg from 'pg'

const python = 'http://127.0.0.1:8000'
const ts = 'http://127.0.0.1:3000'
const owner = new pg.Client({ connectionString: process.env.PILOT_TEST_OWNER_URL })
await owner.connect()
after(async () => { await owner.end(); await writeFile(process.env.PILOT_TEST_CONTROL, '{}') })
const mode = value => writeFile(process.env.PILOT_TEST_CONTROL, JSON.stringify({ lifecycle_state: true, ...value }))
const events = async () => (await readFile(process.env.PANEL_TEST_AUDIT, 'utf8')).trim().split('\n').filter(Boolean).map(row => JSON.parse(row))
const commands = rows => rows.filter(row => row.path.includes('/api/protected_instance/'))
async function waitFor(check, label) {
  for (let attempt = 0; attempt < 500; attempt++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 20)) }
  throw new Error(`Fixture did not reach ${label}`)
}
async function request(origin, path, method = 'POST', cookie, body) {
  const response = await fetch(`${origin}/api/v1${path}`, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
  const value = response.status === 204 ? null : await response.json()
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('content-type'), 'application/json')
  assert.match(response.headers.get('x-request-id'), /^[0-9a-f]{32}$/)
  if (value?.request_id) { assert.equal(value.request_id, response.headers.get('x-request-id')); delete value.request_id }
  return { status: response.status, body: value, cookie: response.headers.get('set-cookie')?.split(';')[0] }
}
async function compare(path, cookie) {
  const old = await request(python, path, 'POST', cookie)
  const current = await request(ts, path, 'POST', cookie)
  assert.deepEqual(current.body, old.body, path); assert.equal(current.status, old.status, path)
  return current
}
test('lifecycle contracts, single commands, unchanged tasks and shared backup exclusion', { timeout: 180000 }, async () => {
  await mode({})
  const admin = (await request(ts, '/auth/login', 'POST', undefined, { username: 'preview-admin', password: 'preview-only-password' })).cookie
  const viewer = (await request(ts, '/auth/login', 'POST', undefined, { username: 'preview-viewer', password: 'preview-only-password' })).cookie
  const created = await request(ts, '/nodes', 'POST', admin, { name: 'Lifecycle fixture', base_url: process.env.PANEL_FIXTURE_ORIGIN, api_key: 'fixture-key' })
  assert.equal(created.status, 201)
  const nodeId = created.body.id
  const servers = (await owner.query("INSERT INTO server_instances(node_id,remote_daemon_id,remote_instance_id,name,last_status) VALUES($1,'daemon-a','stopped','First fixture','0'),($1,'daemon-b','stopped','Second fixture','0') RETURNING id", [nodeId])).rows.map(row => row.id)
  const [first, second] = servers
  const tasksBefore = (await owner.query('SELECT row_to_json(t)::text AS row FROM backup_jobs t ORDER BY id')).rows
  const usersBefore = (await owner.query('SELECT row_to_json(t)::text AS row FROM users t ORDER BY id')).rows
  assert.equal((await owner.query('SELECT pg_try_advisory_lock(736301,5) AS locked')).rows[0].locked, false)
  const restricted = new pg.Client({ connectionString: process.env.NODES_DATABASE_URL }); await restricted.connect()
  try { for (const sql of ['INSERT INTO backup_jobs(id) VALUES(\'forbidden\')', 'UPDATE backup_jobs SET status=status', 'UPDATE users SET role=role', 'CREATE TABLE forbidden_lifecycle_probe(id int)']) await assert.rejects(restricted.query(sql), error => error.code === '42501') }
  finally { await restricted.end() }
  for (const action of ['start', 'stop', 'restart', 'save']) {
    const beforeDenied = commands(await events()).length
    assert.equal((await compare(`/servers/${first}/${action}`)).status, 401)
    assert.equal((await compare(`/servers/${first}/${action}`, viewer)).status, 403)
    assert.equal(commands(await events()).length, beforeDenied)
    const before = await events()
    const result = await compare(`/servers/${first}/${action}`, admin)
    assert.equal(result.status, 200); assert.equal(result.body.action, action); assert.equal(result.body.server.id, first)
    const newEvents = (await events()).slice(before.length)
    assert.equal(commands(newEvents).length, 2, 'each Python/TS replay sends exactly one command')
    assert.equal(newEvents.filter(row => row.path.endsWith('/api/instance')).length, 2, 'one refresh per successful replay')
    for (const row of commands(newEvents)) {
      assert.equal(row.daemon, 'daemon-a'); assert.equal(row.instance, 'stopped')
      assert.equal(row.command, action === 'save' ? 'save-all' : null)
    }
  }
  assert.equal((await compare('/servers/999999/start', admin)).status, 404)
  assert.equal((await compare('/servers/not-int/start', admin)).status, 422)
  await owner.query('UPDATE mcsm_nodes SET is_enabled=false WHERE id=$1', [nodeId])
  assert.equal((await compare(`/servers/${first}/start`, admin)).status, 503)
  await owner.query('UPDATE mcsm_nodes SET is_enabled=true WHERE id=$1', [nodeId])
  await owner.query("UPDATE users SET role='viewer' WHERE username='preview-admin'")
  assert.equal((await compare(`/servers/${first}/save`, admin)).status, 403)
  await owner.query("UPDATE users SET is_active=false WHERE username='preview-admin'")
  assert.equal((await compare(`/servers/${first}/stop`, admin)).status, 401)
  await owner.query("UPDATE users SET role='admin',is_active=true WHERE username='preview-admin'")
  for (const failure of ['auth-http', 'http', 'auth-api', 'api', 'invalid-json', 'timeout']) {
    await mode({ command_mode: failure })
    const before = await events()
    const cache = (await owner.query('SELECT row_to_json(t)::text AS row FROM server_instances t ORDER BY id')).rows
    const result = await compare(`/servers/${first}/restart`, admin)
    assert.equal(result.status, 502); assert.ok(result.body.code.startsWith('REMOTE_'))
    assert.ok(!JSON.stringify(result.body).includes('fixture-sensitive'))
    const delta = (await events()).slice(before.length)
    assert.equal(commands(delta).length, 2); assert.equal(delta.filter(row => row.path.endsWith('/api/instance')).length, 0)
    assert.deepEqual((await owner.query('SELECT row_to_json(t)::text AS row FROM server_instances t ORDER BY id')).rows, cache)
    if (failure === 'timeout') {
      // An aborted client request does not cancel remote execution. Drain the
      // fixture's two delayed commands before independent backup-race setup;
      // otherwise a late restart can legitimately undo that setup's stop.
      await waitFor(async () => (await (await fetch('http://127.0.0.1:18005/health')).json()).timed_out_commands_completed === 2, 'timed-out remote commands completed')
      assert.deepEqual((await owner.query('SELECT row_to_json(t)::text AS row FROM server_instances t ORDER BY id')).rows, cache)
    }
  }
  await mode({ reject_save: true })
  assert.equal((await compare(`/servers/${first}/save`, admin)).body.code, 'REMOTE_COMMAND_REJECTED')
  await mode({ ack_save: true })
  assert.equal((await compare(`/servers/${first}/save`, admin)).status, 200)
  await mode({ detail_mode: 'auth-http' })
  const failedRefresh = await compare(`/servers/${first}/start`, admin)
  assert.equal(failedRefresh.status, 200); assert.equal(failedRefresh.body.server.remote_error_code, 'REMOTE_AUTH_FAILED')
  await mode({})
  const simultaneous = await Promise.all([request(ts, `/servers/${first}/start`, 'POST', admin), request(ts, `/servers/${second}/stop`, 'POST', admin)])
  assert.equal(simultaneous[0].body.server.id, first); assert.equal(simultaneous[0].body.server.remote_status, '3')
  assert.equal(simultaneous[1].body.server.id, second); assert.equal(simultaneous[1].body.server.remote_status, '0')
  const jobId = '00000000-0000-4000-8000-00000000003c'
  for (const status of ['queued', 'running', 'unknown']) {
    await owner.query("INSERT INTO backup_jobs(id,server_id,active_server_id,status,archive,directories,message,created_at,deadline_at) VALUES($1,$2,$2,$3,'/fixture.zip','[]','fixture',now(),now()+interval '1 hour')", [jobId, first, status])
    const before = commands(await events()).length
    for (const action of ['start', 'restart']) assert.equal((await compare(`/servers/${first}/${action}`, admin)).body.code, 'BACKUP_BUSY')
    assert.equal(commands(await events()).length, before)
    for (const action of ['stop', 'save']) assert.equal((await compare(`/servers/${first}/${action}`, admin)).status, 200)
    await owner.query('DELETE FROM backup_jobs WHERE id=$1', [jobId])
  }
  // Both modes take the same instance lock before command/backup inspection.
  await request(ts, `/servers/${first}/stop`, 'POST', admin)
  await mode({ detail_delay: true, compress_delay: true })
  const beforeBackup = (await events()).length
  const backup = request(python, `/servers/${first}/backup`, 'POST', admin, { request_id: jobId, directories: ['world'] })
  await waitFor(async () => (await events()).slice(beforeBackup).some(row => row.path.endsWith('/api/instance')), 'backup inspection under shared instance lock')
  const blockedStart = request(ts, `/servers/${first}/start`, 'POST', admin)
  assert.equal((await backup).status, 202)
  assert.equal((await blockedStart).body.code, 'BACKUP_BUSY')
  await waitFor(async () => (await owner.query('SELECT active_server_id FROM backup_jobs WHERE id=$1', [jobId])).rows[0]?.active_server_id === null, 'backup completed')
  assert.equal((await owner.query('SELECT count(*)::integer AS count FROM backup_jobs WHERE id=$1', [jobId])).rows[0].count, 1)
  await owner.query('DELETE FROM backup_jobs WHERE id=$1', [jobId])
  await mode({ command_delay: true })
  const beforeStart = (await events()).length
  const started = request(ts, `/servers/${first}/start`, 'POST', admin)
  await waitFor(async () => commands((await events()).slice(beforeStart)).length === 1, 'start held instance lock')
  const rejectedBackup = request(python, `/servers/${first}/backup`, 'POST', admin, { request_id: jobId, directories: ['world'] })
  assert.equal((await started).status, 200)
  assert.equal((await rejectedBackup).body.code, 'BACKUP_UNAVAILABLE')
  assert.equal((await owner.query('SELECT count(*)::integer AS count FROM backup_jobs')).rows[0].count, 0)
  await mode({})
  assert.deepEqual((await owner.query('SELECT row_to_json(t)::text AS row FROM backup_jobs t ORDER BY id')).rows, tasksBefore)
  assert.deepEqual((await owner.query('SELECT row_to_json(t)::text AS row FROM users t ORDER BY id')).rows, usersBefore)
  const allEvents = await events()
  assert.ok(allEvents.every(row => !row.identity_headers && row.has_key))
  console.log('Lifecycle: exact command/refresh counts, errors/timeout, cross-instance results, no tasks, backup races and ownership passed')
})
