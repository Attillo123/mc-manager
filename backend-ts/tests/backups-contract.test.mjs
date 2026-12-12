import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import { readFile, writeFile } from 'node:fs/promises'
import pg from 'pg'

const python = 'http://127.0.0.1:8000'
const ts = 'http://127.0.0.1:3000'
const owner = new pg.Client({ connectionString: process.env.PILOT_TEST_OWNER_URL })
await owner.connect()
after(async () => { await owner.end(); await writeFile(process.env.PILOT_TEST_CONTROL, '{}') })
const mode = value => writeFile(process.env.PILOT_TEST_CONTROL, JSON.stringify({ backup_stopped: true, lifecycle_state: true, ...value }))
const events = async () => (await readFile(process.env.PANEL_TEST_AUDIT, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
async function waitFor(check, message, timeout = 8000) {
  const end = Date.now() + timeout
  let lastFailure
  while (Date.now() < end) {
    try { if (await check()) return } catch (failure) { lastFailure = failure }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`Fixture did not reach ${message}${lastFailure instanceof Error ? `: ${lastFailure.message}` : ''}`)
}
async function request(origin, path, method = 'GET', cookie, body) {
  const response = await fetch(`${origin}/api/v1${path}`, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const value = response.status === 204 ? null : await response.json()
  assert.equal(response.headers.get('cache-control'), 'no-store')
  if (value?.request_id) delete value.request_id
  return { status: response.status, body: value, implementation: response.headers.get('x-api-implementation') }
}
async function compare(path, method = 'GET', body, cookie) {
  const old = await request(python, path, method, cookie, body)
  const current = await request(ts, path, method, cookie, body)
  assert.deepEqual({ status: current.status, body: current.body }, { status: old.status, body: old.body }, `${method} ${path}`)
  return current
}
const id = (suffix) => `00000000-0000-4000-8000-${suffix.padStart(12, '0')}`
const payload = (suffix, directories = ['world']) => ({ request_id: id(suffix), directories })

test('3E backup state machine owns the existing table and ZIP task exactly once', { timeout: 120000 }, async () => {
  await mode({})
  const login = await fetch(`${ts}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'preview-admin', password: 'preview-only-password' }) })
  const adminCookie = login.headers.get('set-cookie').split(';')[0]
  const viewerLogin = await fetch(`${ts}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'preview-viewer', password: 'preview-only-password' }) })
  const viewerCookie = viewerLogin.headers.get('set-cookie').split(';')[0]
  assert.equal((await owner.query('SELECT pg_try_advisory_lock(736301,8) AS locked')).rows[0].locked, false)
  const limited = new pg.Client({ connectionString: process.env.NODES_DATABASE_URL }); await limited.connect()
  try {
    for (const sql of ['UPDATE users SET role=role', 'DELETE FROM backup_jobs', 'UPDATE backup_jobs SET archive=archive', 'CREATE TABLE public.forbidden_backup_probe(id int)']) await assert.rejects(limited.query(sql), error => error.code === '42501')
  } finally { await limited.end() }

  const node = await request(ts, '/nodes', 'POST', adminCookie, { name: 'Backup fixture', base_url: process.env.PANEL_FIXTURE_ORIGIN, api_key: 'fixture-key' })
  assert.equal(node.status, 201)
  const competingPythonOwner = await import('node:child_process').then(({ spawnSync }) => spawnSync(process.env.PILOT_TEST_PYTHON, ['-c', 'import asyncio; from app.main import app; asyncio.run(app.router.lifespan_context(app).__aenter__())'], { cwd: new URL('../../backend', import.meta.url).pathname, env: { ...process.env, BACKUPS_OWNER: 'python' }, encoding: 'utf8', timeout: 5000 }))
  assert.equal(competingPythonOwner.status, 1)
  assert.match(competingPythonOwner.stderr, /Backup task owner already running/)
  const servers = (await owner.query("INSERT INTO server_instances(node_id,remote_daemon_id,remote_instance_id,name,last_status) VALUES($1,'backup-daemon','stopped-a','Stopped A','0'),($1,'backup-daemon','stopped-b','Stopped B','0') RETURNING id", [node.body.id])).rows.map(row => row.id)
  const beforeTasks = (await owner.query('SELECT count(*)::integer AS count FROM backup_jobs')).rows[0].count
  const capability = await compare(`/servers/${servers[0]}/backup/capability`, 'GET', undefined, viewerCookie)
  assert.equal(capability.status, 200); assert.equal(capability.body.state, 'available'); assert.equal(capability.body.suggested_directory, 'world')
  assert.equal((await compare(`/servers/${servers[0]}/backup/capability`, 'GET')).status, 401)
  assert.equal((await compare(`/servers/${servers[0]}/backup`, 'POST', payload('1'), viewerCookie)).status, 403)
  await mode({ backup_stopped: false })
  assert.equal((await compare(`/servers/${servers[0]}/backup/capability`, 'GET', undefined, viewerCookie)).body.state, 'stop_required')
  await mode({ backup_remote_busy: true })
  assert.equal((await compare(`/servers/${servers[0]}/backup/capability`, 'GET', undefined, viewerCookie)).body.state, 'busy')
  await mode({})
  assert.equal((await compare(`/servers/${servers[0]}/backup`, 'POST', payload('2', ['absent']), adminCookie)).status, 422)
  assert.equal((await compare(`/servers/${servers[0]}/backup`, 'POST', { ...payload('3'), extra: 'ignored' }, adminCookie)).status, 422)

  const pythonJob = await request(python, `/servers/${servers[0]}/backup`, 'POST', adminCookie, payload('10'))
  assert.equal(pythonJob.status, 202); assert.ok(['queued', 'running', 'succeeded'].includes(pythonJob.body.status))
  await waitFor(async () => (await owner.query('SELECT status FROM backup_jobs WHERE id=$1', [id('10')])).rows[0]?.status === 'succeeded', 'Python backup success')
  const pythonCompress = (await events()).filter(row => row.path.endsWith('/api/files/compress'))
  assert.equal(pythonCompress.length, 1)
  assert.equal((await compare(`/servers/${servers[0]}/backup`, 'POST', payload('10'), adminCookie)).body.id, id('10'), 'same request ID and sorted payload return the original job')
  assert.equal((await compare(`/servers/${servers[0]}/backup`, 'POST', payload('10', ['world_nether']), adminCookie)).body.code, 'BACKUP_REQUEST_CONFLICT')
  assert.equal((await compare(`/servers/${servers[0]}/backup/${id('10')}`, 'GET', undefined, viewerCookie)).body.status, 'succeeded')
  assert.equal((await compare(`/servers/${servers[0]}/backups`, 'GET', undefined, viewerCookie)).body[0].id, id('10'))
  assert.equal((await owner.query('SELECT count(*)::integer AS count FROM backup_jobs')).rows[0].count, beforeTasks + 1)

  await mode({ backup_mode: 'delay', compress_delay: true })
  const beforeParallel = (await events()).filter(row => row.path.endsWith('/api/files/compress')).length
  const [first, second, crossInstance] = await Promise.all([
    request(ts, `/servers/${servers[0]}/backup`, 'POST', adminCookie, payload('20')),
    request(ts, `/servers/${servers[0]}/backup`, 'POST', adminCookie, payload('21')),
    request(ts, `/servers/${servers[1]}/backup`, 'POST', adminCookie, payload('22')),
  ])
  const firstInstanceAccepted = [first, second].find(result => result.status === 202)
  const sameInstanceRejected = [first, second].find(result => result.body.code === 'BACKUP_BUSY')
  assert.ok(firstInstanceAccepted); assert.ok(sameInstanceRejected)
  assert.equal(crossInstance.status, 202)
  await waitFor(async () => (await events()).filter(row => row.path.endsWith('/api/files/compress')).length === beforeParallel + 2, 'independent instance compression starts')
  const lifecycle = await Promise.all([
    request(ts, `/servers/${servers[0]}/start`, 'POST', adminCookie),
    request(ts, `/servers/${servers[0]}/restart`, 'POST', adminCookie),
  ])
  assert.ok(lifecycle.every(result => result.body.code === 'BACKUP_BUSY'))
  assert.equal((await request(ts, `/nodes/${node.body.id}`, 'DELETE', adminCookie)).body.code, 'BACKUP_BUSY')
  await waitFor(async () => (await owner.query('SELECT active_server_id FROM backup_jobs WHERE id=$1', [firstInstanceAccepted.body.id])).rows[0]?.active_server_id === null, 'first backup release')
  await waitFor(async () => (await owner.query('SELECT active_server_id FROM backup_jobs WHERE id=$1', [id('22')])).rows[0]?.active_server_id === null, 'other instance backup release')
  assert.equal((await events()).filter(row => row.path.endsWith('/api/files/compress')).length, beforeParallel + 2)

  await mode({ backup_mode: 'timeout' })
  const timeoutBefore = (await events()).filter(row => row.path.endsWith('/api/files/compress')).length
  const timeoutAccepted = await request(ts, `/servers/${servers[1]}/backup`, 'POST', adminCookie, payload('30'))
  assert.equal(timeoutAccepted.status, 202)
  await waitFor(async () => (await events()).filter(row => row.path.endsWith('/api/files/compress')).length === timeoutBefore + 1, 'timeout compression request sent')
  let timeoutSnapshot
  try {
    await waitFor(async () => {
      timeoutSnapshot = (await owner.query('SELECT status,message,active_server_id FROM backup_jobs WHERE id=$1', [id('30')])).rows[0]
      return ['unknown', 'failed', 'succeeded'].includes(timeoutSnapshot?.status)
    }, 'timeout request settles', 25000)
  } catch {
    const dbState = await owner.query(`SELECT pid,wait_event_type,wait_event,state,left(query,200) AS query FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()`)
    const locks = await owner.query(`SELECT pid,locktype,mode,granted,classid,objid,objsubid FROM pg_locks WHERE locktype='advisory'`)
    const panelAudit = (await events()).slice(-20)
    throw new Error(`Timeout job did not settle: ${JSON.stringify({ timeoutSnapshot, dbState: dbState.rows, locks: locks.rows, panelAudit })}`)
  }
  assert.equal((await owner.query('SELECT status FROM backup_jobs WHERE id=$1', [id('30')])).rows[0].status, 'unknown', 'a timeout must preserve the unknown result')
  assert.equal((await owner.query('SELECT active_server_id FROM backup_jobs WHERE id=$1', [id('30')])).rows[0].active_server_id, servers[1])
  assert.equal((await events()).filter(row => row.path.endsWith('/api/files/compress')).length, timeoutBefore + 1)
  await mode({ backup_remote_busy: true })
  const unknown = await request(ts, `/servers/${servers[1]}/backup/${id('30')}`, 'GET', viewerCookie)
  assert.equal(unknown.body.status, 'unknown')
  assert.equal((await owner.query('SELECT active_server_id FROM backup_jobs WHERE id=$1', [id('30')])).rows[0].active_server_id, servers[1])
  await mode({ backup_remote_busy: false })
  assert.equal((await request(ts, `/servers/${servers[1]}/backup/${id('30')}`, 'GET', viewerCookie)).body.status, 'unknown')
  assert.equal((await owner.query('SELECT active_server_id FROM backup_jobs WHERE id=$1', [id('30')])).rows[0].active_server_id, null)
  assert.equal((await request(ts, `/servers/${servers[1]}/backup/${id('30')}`, 'GET', viewerCookie)).body.status, 'unknown', 'no active Panel task never proves a completed archive')
  assert.equal((await request(ts, `/servers/${servers[1]}/start`, 'POST', adminCookie)).status, 200)

  await owner.query('UPDATE server_instances SET last_status=\'0\' WHERE id=$1', [servers[0]])
  await mode({ backup_mode: 'delay' })
  const countBeforeRecovery = (await events()).filter(row => row.path.endsWith('/api/files/compress')).length
  await request(ts, `/servers/${servers[0]}/backup`, 'POST', adminCookie, payload('40'))
  await waitFor(async () => (await events()).filter(row => row.path.endsWith('/api/files/compress')).length === countBeforeRecovery + 1, 'compression sent before service restart')
  const container = `mc-pilot-api-${process.env.PILOT_CONTRACT_SUFFIX}`
  const stopped = await import('node:child_process').then(({ spawnSync }) => spawnSync('docker', ['stop', '--time', '10', container], { encoding: 'utf8' }))
  if (stopped.status !== 0) throw new Error(`TypeScript graceful shutdown fixture failed: ${stopped.stderr}`)
  await new Promise(resolve => setTimeout(resolve, 250))
  const restarted = await import('node:child_process').then(({ spawnSync }) => spawnSync('docker', ['start', container], { encoding: 'utf8' }))
  if (restarted.status !== 0) throw new Error(`TypeScript service restart fixture failed: ${restarted.stderr}`)
  await waitFor(async () => (await fetch(`${ts}/health`)).ok, 'TypeScript restart')
  const recovered = await request(ts, `/servers/${servers[0]}/backup/${id('40')}`, 'GET', adminCookie)
  assert.equal(recovered.body.status, 'unknown')
  assert.equal((await owner.query('SELECT count(*)::integer AS count FROM backup_jobs WHERE id=$1', [id('40')])).rows[0].count, 1)
  assert.equal((await events()).filter(row => row.path.endsWith('/api/files/compress')).length, countBeforeRecovery + 1, 'restart never resends an uncertain compression')

  await mode({})
  const stored = await owner.query('SELECT id,status,active_server_id,directories FROM backup_jobs ORDER BY id')
  assert.ok(stored.rows.filter(row => row.id === id('10')).every(row => row.status === 'succeeded' && row.active_server_id === null))
  assert.ok(stored.rows.find(row => row.id === id('40'))?.status === 'unknown')
  assert.ok((await owner.query("SELECT count(*)::integer AS count FROM alembic_version WHERE version_num='0003_backup_jobs'")).rows[0].count === 1)
  console.log('3E: existing jobs, permissions, idempotency, lifecycle/node exclusion, timeout/recovery, single compression, React and rollback passed')
})
