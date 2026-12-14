import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import pg from 'pg'

const root = fileURLToPath(new URL('../../', import.meta.url))
const temporary = await mkdtemp(join(tmpdir(), 'mc-pilot-contract-'))
const suffix = randomBytes(6).toString('hex')
const name = `mc_pilot_test_${suffix}`
const role = `mc_pilot_reader_${suffix}`
const password = `fixture_${suffix}`
const nginx = process.argv.includes('--nginx')
const lifecycle = process.argv.includes('--lifecycle')
const catalog = process.argv.includes('--catalog')
const commands = process.argv.includes('--commands')
const sharedGame = process.argv.includes('--shared-game')
const backups = process.argv.includes('--backups')
const nodes = process.argv.includes('--nodes') || lifecycle || catalog || commands || sharedGame || backups
const authUsers = process.argv.includes('--auth-users') || nodes
const nodeRole = `mc_node_writer_${suffix}`
const children = []
const containers = []
const files = []
let admin, postgresContainer, databaseCreated = false, roleCreated = false
let pythonService
let nodeRoleCreated = false
const python = process.env.PYTHON || 'python'
const logPath = resolve(process.env.PILOT_TEST_LOG_DIR || join(root, '.test-tmp', `pilot-${suffix}`))
await (await import('node:fs/promises')).mkdir(logPath, { recursive: true })

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', ...options })
  if (result.error || result.status !== 0) {
    // Only test commands and fixture credentials are used here. Full output is
    // kept in the dedicated local test directory, never dumped to CI by default.
    throw new Error(`${command} ${args[0]} failed: ${result.error?.message || result.stderr?.slice(-1500) || result.stdout?.slice(-1500)}`)
  }
  return result.stdout.trim()
}
function background(command, args, env, label) {
  const output = createWriteStream(join(logPath, `${label}.log`))
  files.push(output)
  const child = spawn(command, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.pipe(output); child.stderr.pipe(output)
  children.push(child)
  return child
}
async function wait(url) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(500) })).ok) return } catch {}
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw new Error(`Service did not start: ${url}; logs: ${logPath}`)
}
async function waitUntil(check, message, timeout = 8000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await check()) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out waiting for ${message}`)
}
try {
  let adminUrl = process.env.PILOT_TEST_ADMIN_URL
  if (!adminUrl) {
    // This is always a new disposable PostgreSQL 18, not the configured app DB.
    const container = `mc-pilot-postgres-${suffix}`
    run('docker', ['run', '-d', '--name', container, '-e', `POSTGRES_PASSWORD=${password}`, '-p', '127.0.0.1::5432', 'postgres:18-alpine'])
    postgresContainer = container
    const address = run('docker', ['port', container, '5432/tcp']).split('\n')[0].trim()
    adminUrl = `postgresql://postgres:${password}@${address}/postgres`
  }
  if (nodes && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(adminUrl).hostname)) throw new Error('Node fixture administrator URL must target local disposable PostgreSQL')
  admin = new pg.Client({ connectionString: adminUrl })
  for (let attempt = 0;; attempt++) {
    try { await admin.connect(); break } catch (error) {
      if (attempt === 40) throw error
      admin = new pg.Client({ connectionString: adminUrl })
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }
  // Random database and role identifiers contain only a fixed prefix + hex.
  await admin.query(`CREATE DATABASE ${name}`); databaseCreated = true
  await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`); roleCreated = true
  if (nodes) { await admin.query(`CREATE ROLE ${nodeRole} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`); nodeRoleCreated = true }
  const ownerUrl = new URL(adminUrl); ownerUrl.pathname = `/${name}`
  const readerUrl = new URL(ownerUrl); readerUrl.username = role; readerUrl.password = password
  const nodesUrl = new URL(ownerUrl); nodesUrl.username = nodeRole; nodesUrl.password = password
  const environment = {
    ...process.env, APP_ENV: 'test', APP_SECRET_KEY: 'react-e2e-fixture-secret-key-at-least-32', APP_ENCRYPTION_KEY: '',
    INITIAL_ADMIN_USERNAME: '', INITIAL_ADMIN_PASSWORD: '',
    DATABASE_URL: ownerUrl.href.replace('postgresql:', 'postgresql+asyncpg:').replace(/^postgres:/, 'postgresql+asyncpg:'),
    BACKEND_CORS_ORIGINS: 'http://127.0.0.1:8080,http://127.0.0.1:5173',
    PILOT_TEST_AUDIT: join(temporary, 'audit.jsonl'), PILOT_TEST_CONTROL: join(temporary, 'control.json'),
    PILOT_TEST_OWNER_URL: ownerUrl.href, PILOT_DATABASE_URL: readerUrl.href,
    PILOT_CONTRACT_SUFFIX: suffix,
    FASTAPI_ORIGIN: 'http://127.0.0.1:8000', AUTH_TIMEOUT_MS: '250', HOST: '127.0.0.1', PORT: '3000',
    PILOT_TEST_PYTHON: python, PILOT_TEST_ROOT: root,
  }
  if (authUsers) Object.assign(environment, { AUTH_USERS_OWNER: 'typescript', AUTH_CONTRACT_BASELINE: '1' })
  if (nodes) Object.assign(environment, { NODES_OWNER: 'typescript', NODES_CONTRACT: '1', NODES_CONTRACT_BASELINE: '1', NODES_DATABASE_URL: nodesUrl.href, NODES_SERVICE_ORIGIN: 'http://127.0.0.1:3000', PANEL_FIXTURE_ORIGIN: 'http://127.0.0.1:18005/panel', PANEL_TEST_AUDIT: join(temporary, 'panel-audit.jsonl') })
  if (lifecycle) Object.assign(environment, { LIFECYCLE_OWNER: 'typescript', LIFECYCLE_CONTRACT: '1', LIFECYCLE_CONTRACT_BASELINE: '1' })
  if (catalog) Object.assign(environment, { CATALOG_OWNER: 'typescript', CATALOG_CONTRACT_BASELINE: '1' })
  if(commands) Object.assign(environment,{COMMANDS_OWNER:'typescript',COMMANDS_CONTRACT_BASELINE:'1',CATALOG_OWNER:'typescript',CATALOG_CONTRACT_BASELINE:'1',COMMANDS_CONTRACT:'1'})
  if(sharedGame) Object.assign(environment,{SHARED_GAME_OWNER:'typescript',SHARED_GAME_CONTRACT_BASELINE:'1',COMMANDS_OWNER:'typescript',CATALOG_OWNER:'typescript'})
  if(backups) Object.assign(environment,{BACKUPS_OWNER:'typescript',BACKUPS_CONTRACT_BASELINE:'1',BACKUPS_CONTRACT:'1',LIFECYCLE_OWNER:'typescript',LIFECYCLE_CONTRACT_BASELINE:'1'})
  await writeFile(environment.PILOT_TEST_CONTROL, '{}')
  await writeFile(environment.PILOT_TEST_AUDIT, '')
  run(python, ['-m', 'alembic', 'upgrade', 'head'], { cwd: join(root, 'backend'), env: environment })
  if (authUsers && postgresContainer) {
    const schema = run('docker', ['exec', postgresContainer, 'pg_dump', '-U', 'postgres', '-d', name, '--schema-only', '--no-owner', '--no-privileges'])
    await writeFile(join(logPath, 'alembic-schema.sql'), schema)
  }
  const owner = new pg.Client({ connectionString: ownerUrl.href }); await owner.connect()
  try {
    await owner.query(`REVOKE ALL ON DATABASE ${name} FROM PUBLIC`)
    await owner.query(`GRANT CONNECT ON DATABASE ${name} TO ${role}`)
    await owner.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC`)
    await owner.query(`GRANT USAGE ON SCHEMA public TO ${role}`)
    await owner.query(`GRANT SELECT (id,node_id,remote_daemon_id,remote_instance_id,name,instance_type,reported_version,last_status) ON public.server_instances TO ${role}`)
    if (authUsers) {
      await owner.query(`GRANT SELECT,INSERT,UPDATE ON public.users TO ${role}`)
      await owner.query(`GRANT USAGE ON SEQUENCE public.users_id_seq TO ${role}`)
    } else await owner.query(`ALTER ROLE ${role} IN DATABASE ${name} SET default_transaction_read_only = on`)
    if (nodes) {
      await owner.query(`GRANT CONNECT ON DATABASE ${name} TO ${nodeRole}`)
      await owner.query(`GRANT USAGE ON SCHEMA public TO ${nodeRole}`)
      await owner.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON public.mcsm_nodes TO ${nodeRole}`)
      await owner.query(`GRANT SELECT,INSERT,UPDATE ON public.server_instances TO ${nodeRole}`)
      await owner.query(`GRANT SELECT(active_server_id) ON public.backup_jobs TO ${nodeRole}`)
      if (backups) {
        await owner.query(`GRANT SELECT(id,server_id,active_server_id,status,archive,directories,message,created_at,finished_at,deadline_at) ON public.backup_jobs TO ${nodeRole}`)
        await owner.query(`GRANT INSERT ON public.backup_jobs TO ${nodeRole}`)
        await owner.query(`GRANT UPDATE(status,message,finished_at,active_server_id) ON public.backup_jobs TO ${nodeRole}`)
      }
      await owner.query(`GRANT USAGE ON SEQUENCE public.mcsm_nodes_id_seq,public.server_instances_id_seq TO ${nodeRole}`)
    }
  } finally { await owner.end() }
    run(python, ['backend-ts/scripts/fixture_api.py', '--seed'], { env: environment })
  if (nodes) { await writeFile(environment.PANEL_TEST_AUDIT, ''); background(python, ['backend-ts/scripts/panel_fixture.py'], environment, 'panel'); await wait('http://127.0.0.1:18005/health') }
  environment.PILOT_TEST_EXPIRED = run(python, ['backend-ts/scripts/fixture_api.py', '--expired'], { env: environment })
  pythonService = background(python, ['backend-ts/scripts/fixture_api.py'], environment, 'fastapi')
  await wait('http://127.0.0.1:8000/api/v1/health')
  if (nginx) {
    run('docker', ['build', '-f', 'backend-ts/Dockerfile', '-t', `mc-pilot-api:${suffix}`, '.'])
    const container = `mc-pilot-api-${suffix}`; containers.push(container)
    run('docker', ['run', '-d', '--name', container, '--network', 'host', '-e', `PILOT_DATABASE_URL=${readerUrl.href}`, '-e', 'FASTAPI_ORIGIN=http://127.0.0.1:8000', '-e', 'AUTH_TIMEOUT_MS=250', '-e', `BACKEND_CORS_ORIGINS=${environment.BACKEND_CORS_ORIGINS}`, ...(authUsers ? ['-e', 'AUTH_USERS_OWNER=typescript', '-e', `APP_SECRET_KEY=${environment.APP_SECRET_KEY}`] : []), ...(nodes ? ['-e', 'NODES_OWNER=typescript', '-e', `NODES_DATABASE_URL=${nodesUrl.href}`] : []), ...(lifecycle || backups ? ['-e', 'LIFECYCLE_OWNER=typescript'] : []), ...(catalog || commands || sharedGame ? ['-e', 'CATALOG_OWNER=typescript'] : []), ...(commands || sharedGame ? ['-e','COMMANDS_OWNER=typescript'] : []), ...(sharedGame ? ['-e','SHARED_GAME_OWNER=typescript'] : []), ...(backups ? ['-e','BACKUPS_OWNER=typescript'] : []), `mc-pilot-api:${suffix}`])
  } else {
    background(process.execPath, ['backend-ts/dist/main.js'], environment, 'fastify')
  }
  await wait('http://127.0.0.1:3000/health')
  if (authUsers) {
    const second = spawnSync(process.execPath, ['backend-ts/dist/main.js'], { cwd: root, env: environment, encoding: 'utf8', timeout: 5000 })
    if (second.status !== 1) throw new Error('Second TypeScript writer did not reject startup')
    const competing = spawnSync(python, ['-c', 'import asyncio; from app.main import app; asyncio.run(app.router.lifespan_context(app).__aenter__())'], { cwd: join(root, 'backend'), env: { ...environment, AUTH_USERS_OWNER: 'python' }, encoding: 'utf8', timeout: 5000 })
    if (competing.status !== 1 || !competing.stderr.includes('Auth/users writer already running')) throw new Error('Python writer did not reject TS ownership lock')
    if (nodes) {
      const nodeWriter = spawnSync(python, ['-c', 'import asyncio; from app.main import app; asyncio.run(app.router.lifespan_context(app).__aenter__())'], { cwd: join(root, 'backend'), env: { ...environment, AUTH_USERS_OWNER: 'typescript', NODES_OWNER: 'python', LIFECYCLE_OWNER: 'python', COMMANDS_OWNER:'python', SHARED_GAME_OWNER:'python', BACKUPS_OWNER:'python' }, encoding: 'utf8', timeout: 5000 })
      if (nodeWriter.status !== 1 || !nodeWriter.stderr.includes('Node writer already running')) throw new Error('Python node writer did not reject TS ownership lock')
    }
    if (lifecycle || backups) {
      const executor = spawnSync(python, ['-c', 'import asyncio; from app.main import app; asyncio.run(app.router.lifespan_context(app).__aenter__())'], { cwd: join(root, 'backend'), env: { ...environment, LIFECYCLE_OWNER: 'python' }, encoding: 'utf8', timeout: 5000 })
      if (executor.status !== 1 || !executor.stderr.includes('Lifecycle executor already running')) throw new Error('Python lifecycle executor did not reject TS ownership lock')
    }
  }
  const testEnv = { ...environment, PILOT_TEST_LOG_DIR: logPath }
  if(sharedGame) {
    const executor=spawnSync(python,['-c','import asyncio; from app.main import app; asyncio.run(app.router.lifespan_context(app).__aenter__())'],{cwd:join(root,'backend'),env:{...environment,SHARED_GAME_OWNER:'python',LIFECYCLE_OWNER:'typescript',COMMANDS_OWNER:'typescript'},encoding:'utf8',timeout:5000})
    if(executor.status!==1 || !executor.stderr.includes('Shared game executor already running')) throw new Error('Python shared game executor did not reject TS ownership')
  }
  if(commands) {
    const executor=spawnSync(python,['-c','import asyncio; from app.main import app; asyncio.run(app.router.lifespan_context(app).__aenter__())'],{cwd:join(root,'backend'),env:{...environment,COMMANDS_OWNER:'python',LIFECYCLE_OWNER:'typescript'},encoding:'utf8',timeout:5000})
    if(executor.status!==1 || !executor.stderr.includes('Game command executor already running')) throw new Error('Python game executor did not reject TS ownership')
  }
  const contracts = spawnSync(process.execPath, ['--test', backups ? 'backend-ts/tests/backups-contract.test.mjs' : sharedGame ? 'backend-ts/tests/shared-contract.test.mjs' : commands ? 'backend-ts/tests/commands-contract.test.mjs' : catalog ? 'backend-ts/tests/catalog-contract.test.mjs' : lifecycle ? 'backend-ts/tests/lifecycle-contract.test.mjs' : nodes ? 'backend-ts/tests/nodes-contract.test.mjs' : authUsers ? 'backend-ts/tests/auth-contract.test.mjs' : 'backend-ts/tests/contract.test.mjs'], { cwd: root, env: testEnv, stdio: 'inherit' })
  if (contracts.status !== 0) throw new Error('Real PostgreSQL/FastAPI/Fastify contract failed')
  if (nginx) {
    if (authUsers) {
      // Baseline routes exist only for sequential contract replay. Exercise
      // proxy/browser acceptance against the actual ownership mode afterwards.
      pythonService.kill('SIGTERM')
      await new Promise(resolve => pythonService.once('exit', resolve))
      pythonService = background(python, ['backend-ts/scripts/fixture_api.py'], { ...environment, AUTH_CONTRACT_BASELINE: '0', NODES_CONTRACT_BASELINE: '0', LIFECYCLE_CONTRACT_BASELINE: '0', CATALOG_CONTRACT_BASELINE: '0', COMMANDS_CONTRACT_BASELINE:'0', SHARED_GAME_CONTRACT_BASELINE:'0' }, 'fastapi-unmigrated')
      await wait('http://127.0.0.1:8000/api/v1/health')
      for (const path of ['/api/v1/auth/me', '/api/v1/users']) {
        if ((await fetch(`http://127.0.0.1:8000${path}`)).status !== 404) throw new Error('Python retained migrated auth/users routes')
      }
      const oldTool = spawnSync(python, ['-m', 'app.cli', 'reset-admin-password', '--username', 'preview-admin'], { cwd: join(root, 'backend'), env: environment, input: '', encoding: 'utf8', timeout: 5000 })
      if (oldTool.status !== 1 || !oldTool.stderr.includes('Auth/users belongs to TypeScript')) throw new Error('Python maintenance tool did not refuse migrated ownership')
      if (nodes) for (const path of ['/api/v1/nodes', '/api/v1/servers/1', '/api/v1/servers/1/status']) if ((await fetch(`http://127.0.0.1:8000${path}`)).status !== 404) throw new Error('Python retained migrated node/detail route')
      if (catalog) for (const path of ['/api/v1/servers/1/tools/options', '/api/v1/catalog/26.3/icons/missing.png']) if ((await fetch(`http://127.0.0.1:8000${path}`)).status !== 404) throw new Error('Python retained migrated catalog route')
      if (lifecycle) for (const action of ['start', 'stop', 'restart', 'save']) if ((await fetch(`http://127.0.0.1:8000/api/v1/servers/1/${action}`, { method: 'POST' })).status !== 404) throw new Error('Python retained migrated lifecycle route')
      if(commands) for(const path of ['tools/give','tools/effect','tools/teleport','tools/fill','players/Steve/kick','players/Steve/ban','players/Steve/pardon','players/Steve/message']) if((await fetch('http://127.0.0.1:8000/api/v1/servers/1/'+path,{method:'POST'})).status!==405) throw new Error('Python retained finite POST execution route')
      if(sharedGame) for(const path of ['players','gamerules','whitelist']) if((await fetch('http://127.0.0.1:8000/api/v1/servers/1/'+path)).status!==405) throw new Error('Python retained shared game executor')
    }
    // Only test setup mutates fixture rows. The service remains SELECT-only.
    const reset = new pg.Client({ connectionString: ownerUrl.href }); await reset.connect()
    try { await reset.query('TRUNCATE server_instances, mcsm_nodes RESTART IDENTITY CASCADE') } finally { await reset.end() }
    run(python, ['backend-ts/scripts/fixture_api.py', '--browser-seed'], { env: environment })
    run('docker', ['build', '-f', 'frontend/Dockerfile', '-t', `mc-pilot-ui:${suffix}`, '.'])
    const container = `mc-pilot-nginx-${suffix}`; containers.push(container)
    const startNginx = (enabled, lifecycleEnabled = lifecycle, sharedEnabled = sharedGame, backupsEnabled = backups, routeDirectory) => {
      run('docker', ['run', '-d', '--name', container, '--network', 'host', '--add-host', 'backend:127.0.0.1', '--add-host', 'backend-ts:127.0.0.1',
        '-e', 'API_UPSTREAM=backend:8000',
        ...(enabled ? ['-v', `${join(root, 'frontend', routeDirectory ?? (backupsEnabled ? 'backups-preview' : sharedEnabled ? 'shared-game-preview' : sharedGame ? 'commands-preview' : commands ? 'commands-preview' : catalog ? 'catalog-preview' : lifecycleEnabled ? 'lifecycle-preview' : nodes ? 'nodes-preview' : authUsers ? 'auth-users-preview' : 'fastify-pilot'))}:/etc/nginx/pilot:ro`] : []), `mc-pilot-ui:${suffix}`])
      run('docker', ['exec', container, 'nginx', '-t'])
    }
    const browser = async () => {
      if (backups || sharedGame) await writeFile(environment.PILOT_TEST_CONTROL, JSON.stringify({ ...(backups ? { backup_stopped: true, lifecycle_state: true } : {}), ...(sharedGame ? { shared_queries: true, reported_version: '26.3' } : {}) }))
      const result = spawnSync(process.execPath, ['frontend-react/node_modules/@playwright/test/cli.js', 'test', '--config', 'frontend-react/playwright.config.ts'], {
        cwd: root, env: { ...environment, ...(sharedGame ? {SHARED_GAME_CONTRACT:'1'} : {}), ...(backups ? {BACKUPS_CONTRACT:'1'} : {}), E2E_BASE_URL: 'http://127.0.0.1:8080' }, stdio: 'inherit',
      })
      if (result.status !== 0) throw new Error('Existing React/Vue browser contract failed')
    }
    startNginx(true); await wait('http://127.0.0.1:8080/api/v1/health')
    const proxy = spawnSync(process.execPath, ['--test', backups ? 'backend-ts/tests/backups-proxy.test.mjs' : sharedGame ? 'backend-ts/tests/shared-proxy.test.mjs' : commands ? 'backend-ts/tests/commands-proxy.test.mjs' : catalog ? 'backend-ts/tests/catalog-proxy.test.mjs' : lifecycle ? 'backend-ts/tests/lifecycle-proxy.test.mjs' : nodes ? 'backend-ts/tests/nodes-proxy.test.mjs' : authUsers ? 'backend-ts/tests/auth-proxy.test.mjs' : 'backend-ts/tests/proxy.test.mjs'], { cwd: root, env: testEnv, stdio: 'inherit' })
    if (proxy.status !== 0) throw new Error('Exact Nginx routing contract failed')
    await browser()
    run('docker', ['rm', '-f', container])
    let rollbackCookie
    if (authUsers) {
      const login = await fetch('http://127.0.0.1:3000/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'preview-admin', password: 'preview-only-password' }) })
      if (login.status !== 200) throw new Error('Pre-rollback login failed')
      rollbackCookie = login.headers.get('set-cookie').split(';')[0]
      if (nodes) {
        const rewriteCredential = await fetch('http://127.0.0.1:3000/api/v1/nodes/1', { method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: rollbackCookie }, body: JSON.stringify({ api_key: 'fixture-key' }) })
        if (rewriteCredential.status !== 200) throw new Error('TS credential write before rollback failed')
      }
      run('docker', ['rm', '-f', `mc-pilot-api-${suffix}`])
      if (backups) {
        const rollbackRole = new pg.Client({ connectionString: ownerUrl.href }); await rollbackRole.connect()
        try {
          await rollbackRole.query(`REVOKE INSERT ON public.backup_jobs FROM ${nodeRole}`)
          await rollbackRole.query(`REVOKE UPDATE(status,message,finished_at,active_server_id) ON public.backup_jobs FROM ${nodeRole}`)
        } finally { await rollbackRole.end() }
        run('docker', ['run', '-d', '--name', `mc-pilot-api-${suffix}`, '--network', 'host', '-e', `PILOT_DATABASE_URL=${readerUrl.href}`, '-e', 'FASTAPI_ORIGIN=http://127.0.0.1:8000', '-e', 'AUTH_TIMEOUT_MS=250', '-e', `BACKEND_CORS_ORIGINS=${environment.BACKEND_CORS_ORIGINS}`, '-e', 'AUTH_USERS_OWNER=typescript', '-e', `APP_SECRET_KEY=${environment.APP_SECRET_KEY}`, '-e', 'NODES_OWNER=typescript', '-e', `NODES_DATABASE_URL=${nodesUrl.href}`, ...(lifecycle || backups ? ['-e', 'LIFECYCLE_OWNER=typescript'] : []), ...(catalog || commands || sharedGame ? ['-e','CATALOG_OWNER=typescript'] : []), ...(commands || sharedGame ? ['-e','COMMANDS_OWNER=typescript'] : []), ...(sharedGame ? ['-e','SHARED_GAME_OWNER=typescript'] : []), '-e', 'BACKUPS_OWNER=python', `mc-pilot-api:${suffix}`])
        await wait('http://127.0.0.1:3000/health')
        pythonService.kill('SIGTERM')
        await new Promise(resolve => pythonService.once('exit', resolve))
        pythonService = background(python, ['backend-ts/scripts/fixture_api.py'], { ...environment, AUTH_CONTRACT_BASELINE: '0', NODES_CONTRACT_BASELINE: '0', BACKUPS_OWNER: 'python', BACKUPS_CONTRACT_BASELINE: '0', LIFECYCLE_OWNER: 'typescript' }, 'fastapi-backup-rollback')
        await wait('http://127.0.0.1:8000/api/v1/health')
        startNginx(true, false, true, false); await wait('http://127.0.0.1:8080/api/v1/health')
        for (const [path, method] of [['/servers/1/backup/capability', 'GET'], ['/servers/1/backups', 'GET']]) {
          const restored = await fetch(`http://127.0.0.1:8080/api/v1${path}`, { method, headers: { Cookie: rollbackCookie } })
          if (restored.status !== 200 || restored.headers.get('x-api-implementation') !== 'fastapi-fixture') throw new Error(`Backup rollback failed: ${path}`)
        }
        const backupId = '00000000-0000-4000-8000-000000000099'
        const auditStart = (await readFile(environment.PANEL_TEST_AUDIT, 'utf8')).trim().split('\n').filter(Boolean).length
        const created = await fetch('http://127.0.0.1:8080/api/v1/servers/1/backup', { method: 'POST', headers: { Cookie: rollbackCookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ request_id: backupId, directories: ['world'] }) })
        if (created.status !== 202 || created.headers.get('x-api-implementation') !== 'fastapi-fixture') throw new Error('Python did not resume sole backup ownership')
        const rollbackStatus = new pg.Client({ connectionString: ownerUrl.href }); await rollbackStatus.connect()
        try {
          await waitUntil(async () => (await rollbackStatus.query('SELECT status FROM backup_jobs WHERE id=$1', [backupId])).rows[0]?.status === 'succeeded', 'Python rollback task complete')
        } finally { await rollbackStatus.end() }
        const audit = (await readFile(environment.PANEL_TEST_AUDIT, 'utf8')).trim().split('\n').slice(auditStart).filter(Boolean).map(row => JSON.parse(row))
        if (audit.filter(row => row.path.endsWith('/api/files/compress')).length !== 1) throw new Error('Backup rollback resent the remote compression')
        await browser()
        run('docker', ['rm', '-f', container])
        run('docker', ['rm', '-f', `mc-pilot-api-${suffix}`])
        console.log('Backup-only rollback: FastAPI resumed task ownership, original Cookie and React/Vue passed')
      }
      if (lifecycle) {
        // Roll back just this slice first: TS retains auth/users/nodes and the
        // sole cache writer, while Python regains all four commands together.
        run('docker', ['run', '-d', '--name', `mc-pilot-api-${suffix}`, '--network', 'host', '-e', `PILOT_DATABASE_URL=${readerUrl.href}`, '-e', 'FASTAPI_ORIGIN=http://127.0.0.1:8000', '-e', 'AUTH_TIMEOUT_MS=250', '-e', `BACKEND_CORS_ORIGINS=${environment.BACKEND_CORS_ORIGINS}`, '-e', 'AUTH_USERS_OWNER=typescript', '-e', `APP_SECRET_KEY=${environment.APP_SECRET_KEY}`, '-e', 'NODES_OWNER=typescript', '-e', `NODES_DATABASE_URL=${nodesUrl.href}`, '-e', 'LIFECYCLE_OWNER=python', `mc-pilot-api:${suffix}`])
        await wait('http://127.0.0.1:3000/health')
        pythonService.kill('SIGTERM')
        await new Promise(resolve => pythonService.once('exit', resolve))
        pythonService = background(python, ['backend-ts/scripts/fixture_api.py'], { ...environment, AUTH_CONTRACT_BASELINE: '0', NODES_CONTRACT_BASELINE: '0', LIFECYCLE_OWNER: 'python', CATALOG_OWNER: 'python', COMMANDS_OWNER:'python', SHARED_GAME_OWNER:'python', LIFECYCLE_CONTRACT_BASELINE: '0', CATALOG_CONTRACT_BASELINE: '0', COMMANDS_CONTRACT_BASELINE:'0', SHARED_GAME_CONTRACT_BASELINE:'0' }, 'fastapi-lifecycle-rollback')
        await wait('http://127.0.0.1:8000/api/v1/health')
        startNginx(true, false); await wait('http://127.0.0.1:8080/api/v1/health')
        const auditBefore = (await readFile(environment.PANEL_TEST_AUDIT, 'utf8')).trim().split('\n').filter(Boolean).length
        const restored = await fetch('http://127.0.0.1:8080/api/v1/servers/1/save', { method: 'POST', headers: { Cookie: rollbackCookie } })
        if (restored.status !== 200 || restored.headers.get('x-api-implementation') !== 'fastapi-fixture' || (await restored.json()).server.id !== 1) throw new Error('Lifecycle-only rollback did not restore Python command with TS refresh')
        const audit = (await readFile(environment.PANEL_TEST_AUDIT, 'utf8')).trim().split('\n').filter(Boolean).slice(auditBefore).map(row => JSON.parse(row))
        if (audit.filter(row => row.path.endsWith('/api/protected_instance/command') && row.command === 'save-all').length !== 1 || audit.filter(row => row.path.endsWith('/api/instance')).length !== 1) throw new Error('Lifecycle-only rollback duplicated command or refresh')
        await browser()
        run('docker', ['rm', '-f', container])
        run('docker', ['rm', '-f', `mc-pilot-api-${suffix}`])
        console.log('Lifecycle-only rollback: Python commands, TS cache refresh, original Cookie and Vue controls passed')
      }
      if (sharedGame && backups) {
        pythonService.kill('SIGTERM')
        await new Promise(resolve => pythonService.once('exit',resolve))
        const sharedRollbackRole = new pg.Client({ connectionString: ownerUrl.href }); await sharedRollbackRole.connect()
        try {
          await sharedRollbackRole.query(`GRANT INSERT ON public.backup_jobs TO ${nodeRole}`)
          await sharedRollbackRole.query(`GRANT UPDATE(status,message,finished_at,active_server_id) ON public.backup_jobs TO ${nodeRole}`)
        } finally { await sharedRollbackRole.end() }
        run('docker', ['run','-d','--name','mc-pilot-api-'+suffix,'--network','host',
          '-e','PILOT_DATABASE_URL='+readerUrl.href,'-e','NODES_DATABASE_URL='+nodesUrl.href,
          '-e','APP_SECRET_KEY='+environment.APP_SECRET_KEY,'-e','BACKEND_CORS_ORIGINS='+environment.BACKEND_CORS_ORIGINS,
          '-e','LIFECYCLE_OWNER=typescript','-e','BACKUPS_OWNER=typescript',
          '-e','AUTH_USERS_OWNER=typescript','-e','NODES_OWNER=typescript','-e','CATALOG_OWNER=typescript',
          '-e','COMMANDS_OWNER=typescript','-e','SHARED_GAME_OWNER=python','mc-pilot-api:'+suffix])
        await wait('http://127.0.0.1:3000/health')
        pythonService=background(python,['backend-ts/scripts/fixture_api.py'],{...environment,AUTH_CONTRACT_BASELINE:'0',NODES_OWNER:'typescript',NODES_CONTRACT_BASELINE:'0',NODES_DATABASE_URL:nodesUrl.href,CATALOG_CONTRACT_BASELINE:'0',BACKUPS_OWNER:'typescript',BACKUPS_CONTRACT_BASELINE:'0',SHARED_GAME_OWNER:'python',SHARED_GAME_CONTRACT_BASELINE:'0'},'fastapi-shared-rollback')
        await wait('http://127.0.0.1:8000/api/v1/health')
        startNginx(true,false,false,false,'backups-shared-rollback-preview');await wait('http://127.0.0.1:8080/api/v1/health')
        for(const [path,implementation] of [['players','fastapi-fixture'],['gamerules','fastapi-fixture'],['whitelist','fastapi-fixture'],['tools/options','fastify-pilot']]) {
          const restored=await fetch('http://127.0.0.1:8080/api/v1/servers/1/'+path,{headers:{Cookie:rollbackCookie}})
          if(restored.status!==200||restored.headers.get('x-api-implementation')!==implementation) throw new Error('Shared-only rollback failed: '+path)
        }
        await browser()
        run('docker',['rm','-f',container])
        run('docker',['rm','-f','mc-pilot-api-'+suffix])
        console.log('Shared-only rollback: Python windows, TS upstream modules and original Cookie passed')
      }
      const resetAdmin = spawnSync(process.execPath, ['backend-ts/dist/cli.js', 'reset-admin-password', 'preview-admin'], { cwd: root, env: environment, input: 'maintenance-fixture-password\nmaintenance-fixture-password\n', encoding: 'utf8', timeout: 10000 })
      if (resetAdmin.status !== 0) throw new Error('TypeScript administrator reset failed after stopping writer')
      const rejectViewer = spawnSync(process.execPath, ['backend-ts/dist/cli.js', 'reset-admin-password', 'preview-viewer'], { cwd: root, env: environment, input: 'maintenance-fixture-password\nmaintenance-fixture-password\n', encoding: 'utf8', timeout: 10000 })
      if (rejectViewer.status !== 1) throw new Error('Administrator tool expanded viewer privileges')
      if (backups) {
        const rollbackRole = new pg.Client({ connectionString: ownerUrl.href }); await rollbackRole.connect()
        try {
          await rollbackRole.query(`REVOKE INSERT ON public.backup_jobs FROM ${nodeRole}`)
          await rollbackRole.query(`REVOKE UPDATE(status,message,finished_at,active_server_id) ON public.backup_jobs FROM ${nodeRole}`)
        } finally { await rollbackRole.end() }
      }
      const old = pythonService
      old.kill('SIGTERM')
      await new Promise(resolve => old.once('exit', resolve))
      pythonService = background(python, ['backend-ts/scripts/fixture_api.py'], { ...environment, AUTH_USERS_OWNER: 'python', AUTH_CONTRACT_BASELINE: '0', NODES_OWNER: 'python', NODES_CONTRACT_BASELINE: '0', LIFECYCLE_OWNER: 'python', CATALOG_OWNER: 'python', COMMANDS_OWNER:'python', SHARED_GAME_OWNER:'python', BACKUPS_OWNER:'python', BACKUPS_CONTRACT_BASELINE:'0', LIFECYCLE_CONTRACT_BASELINE: '0', CATALOG_CONTRACT_BASELINE: '0', COMMANDS_CONTRACT_BASELINE:'0', SHARED_GAME_CONTRACT_BASELINE:'0' }, 'fastapi-rollback')
      await wait('http://127.0.0.1:8000/api/v1/health')
    }
    startNginx(false); await wait('http://127.0.0.1:8080/api/v1/health')
    const response = await fetch('http://127.0.0.1:8080/api/v1/servers')
    if (response.headers.get('x-api-implementation') !== 'fastapi-fixture' || response.status !== 401) throw new Error('Rollback did not return to FastAPI')
    if (rollbackCookie) {
      const resetLogin = await fetch('http://127.0.0.1:8080/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'preview-admin', password: 'maintenance-fixture-password' }) })
      if (resetLogin.status !== 200) throw new Error('Python could not verify TypeScript maintenance password')
      const restoredPassword = await fetch('http://127.0.0.1:8080/api/v1/users/1/reset-password', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: rollbackCookie }, body: JSON.stringify({ password: 'preview-only-password' }) })
      if (restoredPassword.status !== 200) throw new Error('Python did not resume sole user writer ownership')
      for (const path of ['/api/v1/auth/me', '/api/v1/users', '/api/v1/servers', ...(nodes ? ['/api/v1/nodes', '/api/v1/servers/1/status'] : []), ...(catalog ? ['/api/v1/servers/1/tools/options'] : [])]) {
        const restored = await fetch(`http://127.0.0.1:8080${path}`, { headers: { Cookie: rollbackCookie } })
        if (restored.status !== 200 || restored.headers.get('x-api-implementation') !== 'fastapi-fixture') throw new Error('Original TS cookie/data did not survive ownership rollback')
      }
      if (lifecycle) {
        const restored = await fetch('http://127.0.0.1:8080/api/v1/servers/1/save', { method: 'POST', headers: { Cookie: rollbackCookie } })
        if (restored.status !== 200 || restored.headers.get('x-api-implementation') !== 'fastapi-fixture') throw new Error('Lifecycle rollback did not restore Python execution with original cookie')
      }
    }
    await browser()
    console.log('Nginx exact routing + React/Vue with pilot enabled and rolled back: passed')
    if(commands && rollbackCookie){const restored=await fetch('http://127.0.0.1:8080/api/v1/servers/1/players/Steve/kick',{method:'POST',headers:{Cookie:rollbackCookie}});if(restored.status!==200||restored.headers.get('x-api-implementation')!=='fastapi-fixture') throw new Error('Finite command rollback did not restore Python with original Cookie')}
    if(sharedGame && rollbackCookie) for(const path of ['players','gamerules','whitelist']) {const restored=await fetch('http://127.0.0.1:8080/api/v1/servers/1/'+path,{headers:{Cookie:rollbackCookie}});if(restored.status!==200||restored.headers.get('x-api-implementation')!=='fastapi-fixture') throw new Error('Shared game rollback did not restore Python with original Cookie')}
  }
  console.log(`Contract complete; isolated database/role removed on exit; logs: ${logPath}`)
} catch (error) {
  console.error(error.message)
  console.error(`Detailed service logs: ${logPath}`)
  process.exitCode = 1
} finally {
  for (const container of containers.reverse()) {
    const logs = spawnSync('docker', ['logs', container], { encoding: 'utf8' })
    await writeFile(join(logPath, `${container}.log`), (logs.stdout || '') + (logs.stderr || ''))
    spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' })
  }
  for (const child of children.reverse()) {
    child.kill('SIGTERM')
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), new Promise(resolve => setTimeout(() => { child.kill('SIGKILL'); resolve() }, 3000))])
  }
  for (const file of files) file.end()
  if (admin) {
    if (databaseCreated) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(error => { console.error('Test database cleanup failed'); process.exitCode = 1 })
    if (roleCreated) await admin.query(`DROP ROLE IF EXISTS ${role}`).catch(error => { console.error('Test role cleanup failed'); process.exitCode = 1 })
    if (nodeRoleCreated) await admin.query(`DROP ROLE IF EXISTS ${nodeRole}`).catch(() => { console.error('Node test role cleanup failed'); process.exitCode = 1 })
    await admin.end()
  }
  if (postgresContainer) spawnSync('docker', ['rm', '-f', postgresContainer], { stdio: 'ignore' })
  await rm(temporary, { recursive: true, force: true })
}
