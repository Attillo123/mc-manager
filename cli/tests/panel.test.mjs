import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { filePreviews, memoryPreviews } from '../src/sdk/previews.ts'
import { profiles } from '../src/sdk/profiles.ts'
import { http, normalizeOrigin } from '../src/sdk/http.ts'
import { tools } from '../src/sdk/index.ts'

const user = { id: 42, username: 'test', role: 'viewer', is_active: true }
const native = { id: '12', name: 'same', state: 'stopped', ready: false, recovery_required: true }
const remote = { id: 12, name: 'same', last_status: '3' }
const item = { id: 'minecraft:stone', name_zh: '石头' }
const draft = { player: 'Alex', itemId: item.id }
const routes = {
  '/auth/me': { ...user, private: 'DO_NOT_PRINT' }, '/health': { status: 'ok', database: 'ok' },
  '/servers': [remote], '/runtime/instances': [native], '/runtime/instances/12': native,
  '/servers/12/status': { ...remote, remote_status: '3', remote_error_code: 'REMOTE_AUTH_FAILED' },
  '/servers/12/players': { server_id: 12, refreshed: false, players: [], online_count: null, max_players: null, message: '未刷新' },
  '/runtime/instances/12/players': { refreshed: true, players: ['Alex'], online_count: 1, max_players: 9 },
  '/servers/12/tools/options': { available: true, version: '1.21.4', items: [item] },
  '/runtime/instances/12/catalog': { available: true, version: '1.21.5', items: [item] },
}
const commandPath = '/runtime/instances/12/command'
async function fixture(t, posts) {
  const home = await mkdtemp(join(tmpdir(), 'mcman 面板 '))
  const directory = join(home, '.mcman', 'profiles')
  const vault = new Map()
  const entry = async key => ({
    getPassword: async () => vault.get(key) ?? null,
    setPassword: async value => vault.set(key, value),
    deletePassword: async () => vault.delete(key),
  })
  const local = profiles('home', directory, entry)
  const calls = [], errors = {}, data = structuredClone(routes)
  const server = createServer(async (req, res) => {
    const path = req.url.slice('/api/v1'.length)
    calls.push(`${req.method} ${req.url}`)
    if (posts && path === commandPath && req.method === 'POST') {
      assert.equal(req.headers.cookie, 'mc_manager_session=test-only')
      assert.equal(req.headers['content-type'], 'application/json')
      let body = ''
      for await (const chunk of req) body += chunk
      posts.push(JSON.parse(body))
      if (errors[path] === 'disconnect') return req.socket.destroy()
    }
    const status = errors[path]
    if (status === 'hang') return
    if (status === 307) res.setHeader('Location', '/never-follow')
    if (status) {
      res.writeHead(status).end(JSON.stringify({ code: data[path]?.code, message: 'DO_NOT_PRINT' }))
    } else if (path === '/auth/login') {
      let payload = ''
      for await (const chunk of req) payload += chunk
      assert.equal(req.headers.cookie, undefined)
      assert.deepEqual(JSON.parse(payload), { username: user.username, password: 'fake-password' })
      res.setHeader('Set-Cookie', ['other=ignored', 'mc_manager_session=test-only; HttpOnly; Max-Age=100; Path=/'])
      res.end(JSON.stringify({ user }))
    } else if (req.headers.cookie !== 'mc_manager_session=test-only') res.writeHead(401).end()
    else if (path === '/auth/logout') res.writeHead(204).end()
    else res.end(JSON.stringify(data[path]))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${server.address().port}`
  t.after(async () => {
    server.closeAllConnections(); server.close()
    assert.equal(dirname(resolve(home)), resolve(tmpdir()))
    await rm(home, { recursive: true, force: true })
    const allow = new Set(['POST /api/v1/auth/login', 'POST /api/v1/auth/logout', ...Object.keys(routes).map(p => `GET /api/v1${p}`)])
    if (posts) allow.add(`POST /api/v1${commandPath}`)
    assert.deepEqual(calls.filter(c => !allow.has(c)), [])
  })
  const login = (account = local) => account.login(origin, user.username, 'fake-password')
  return { origin, home, directory, local, vault, entry, calls, errors, data, login, sdk: tools(local.connect) }
}

test('login verifies identity, isolates bindings, pins MCP and expires without plaintext fallback', async t => {
  for (const url of ['http://example.org', 'https://user:pass@example.org', 'https://example.org/?x=1', 'https://example.org/path', 'http://127.0.0.1.example.org']) assert.throws(() => normalizeOrigin(url))
  assert.equal(normalizeOrigin('https://EXAMPLE.org:443/'), 'https://example.org')
  assert.throws(() => profiles('../home'))
  const a = await fixture(t), b = await fixture(t)
  const { login, directory, local, entry, vault, calls, data } = a
  const missing = tools(await local.pin())
  await assert.rejects(login(profiles('home', directory, async () => { throw Error('locked') })), { code: 'STORAGE_UNAVAILABLE' })
  assert.deepEqual(calls, [])
  data['/auth/me'].username = 'unexpected'
  await assert.rejects(login(), { code: 'AUTH_REQUIRED' })
  assert.equal(vault.size, 0)
  data['/auth/me'].username = 'test'
  await login()
  assert.deepEqual(calls.slice(-2), ['POST /api/v1/auth/login', 'GET /api/v1/auth/me'])
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'profile-home.json'), 'utf8')), { profile: 'home', origin: a.origin, username: 'test' })
  await assert.rejects(profiles(undefined, directory, entry).connect(), { code: 'AUTH_REQUIRED' })
  assert.equal((await missing.mcman_health.run({})).error.code, 'AUTH_REQUIRED')
  const pinned = tools(await local.pin())
  assert.equal((await pinned.mcman_auth_status.run({})).data.role, 'viewer')
  await login(profiles('other', directory, entry))
  assert.equal(vault.size, 2)
  const keys = [...vault.keys()]
  await b.login(local)
  assert.ok(!vault.has(keys[0]) && vault.has(keys[1]) && vault.size === 2)
  assert.match((await pinned.mcman_health.run({})).error.message, /重启/)
  const key = [...vault.keys()].at(-1)
  vault.set(key, JSON.stringify({ expiresAt: 1, token: 'expired' }))
  await assert.rejects(local.connect(), { code: 'AUTH_REQUIRED' })
  assert.equal(b.calls.length, 2)
  await login()
  a.errors['/auth/logout'] = 503
  const logout = await local.logout()
  assert.equal(logout.partial, true)
  assert.deepEqual(logout.data, { profile: 'home', localCleared: true, panelLogout: false })
  await assert.rejects(local.connect(), { code: 'AUTH_REQUIRED' })
  assert.equal(vault.size, 1)
})

test('no redirects, bounded timeout, dual-source partials, both down and auth priority', async t => {
  const { errors, data, sdk, login, origin, calls } = await fixture(t)
  errors['/auth/login'] = 307
  await assert.rejects(login(), { code: 'SOURCE_UNAVAILABLE' })
  errors['/auth/login'] = 'hang'
  await assert.rejects(http(origin, 80).login('test', 'fake-password'), { code: 'TIMEOUT' })
  delete errors['/auth/login']
  await login()
  const list = () => sdk.mcman_server_list.run({})
  const full = await list()
  assert.deepEqual(full.data.map(r => r.id), ['mcsm:12', 'native:12'])
  assert.equal(full.data[0].statusSource, 'last_known')
  assert.equal(full.data[1].recovery_required, true)
  data['/runtime/instances'] = []
  assert.equal((await list()).partial, undefined)
  errors['/runtime/instances'] = 503
  const partial = await list()
  assert.equal(partial.partial, true)
  assert.equal(partial.data.length, 1)
  assert.equal(partial.warnings[0].source, 'native')
  assert.doesNotMatch(JSON.stringify(partial), /DO_NOT_PRINT/)
  data['/runtime/instances'] = { code: 'RUNTIME_DISABLED' }
  assert.equal((await list()).warnings[0].code, 'RUNTIME_DISABLED')
  errors['/servers'] = 503
  assert.equal((await list()).error.code, 'SOURCE_UNAVAILABLE')
  errors['/servers'] = 401
  assert.equal((await list()).error.code, 'AUTH_REQUIRED')
  const after401 = calls.length
  assert.equal((await list()).error.code, 'AUTH_REQUIRED')
  assert.equal(calls.length, after401)
  await login()
  delete errors['/runtime/instances']; data['/runtime/instances'] = [native]
  assert.equal((await list()).error.code, 'AUTH_REQUIRED')
  const count = calls.length
  for (const serverId of ['12', 'native:../12', 'mcsm:0', 'mcsm:01', 'mcsm:1%2F', 'mcsm:9007199254740992', 'native:TEST']) {
    assert.equal((await sdk.mcman_server_status.run({ serverId })).error.code, 'INVALID_INPUT')
  }
  assert.equal(calls.length, count)
})

test('instance catalog never falls back; old and unknown versions, pending, failed, unavailable', async t => {
  const { data, sdk, login, calls } = await fixture(t)
  await login()
  const serverId = 'mcsm:12'
  const catalog = data['/servers/12/tools/options']
  const preview = () => sdk.mcman_item_preview.run({ serverId, draft })
  assert.equal((await sdk.mcman_item_search.run({ query: '石', serverId })).data.version, '1.21.4')
  for (const version of ['1.21.4', 'snapshot', null]) {
    catalog.version = version
    assert.equal((await preview()).error.code, 'UNSUPPORTED_VERSION')
  }
  catalog.version = '26.3'
  assert.equal((await preview()).data.catalogSource, 'mcsm')
  assert.equal((await sdk.mcman_item_preview.run({ serverId, draft: { ...draft, itemId: 'minecraft:netherite_sword' } })).error.code, 'INVALID_INPUT')
  catalog.available = false
  catalog.preparation = 'pending'
  const count = calls.length
  const pending = await preview()
  assert.equal(calls.length, count + 1)
  assert.equal(pending.error.code, 'CATALOG_PENDING')
  assert.match(pending.error.message, /4 .*3/)
  for (const preparation of ['failed', null]) {
    catalog.preparation = preparation
    assert.equal((await preview()).error.code, 'SOURCE_UNAVAILABLE')
  }
})


async function isolatedClient(home) {
  // Isolated copy with a test-only in-memory keyring module. No production auth bypass.
  const bin = join(home, 'dist', 'mcman.mjs')
  await mkdir(dirname(bin))
  await cp(new URL('../skills', import.meta.url), join(home, 'skills'), { recursive: true })
  await copyFile(new URL('../dist/index.js', import.meta.url), bin)
  const module = join(home, 'node_modules', '@napi-rs', 'keyring')
  await mkdir(module, { recursive: true })
  await writeFile(join(module, 'package.json'), JSON.stringify({ type: 'module', main: 'index.js' }))
  await writeFile(join(module, 'index.js'), `
    import { existsSync } from 'node:fs'
    export class AsyncEntry {
      getPassword() {
        if (existsSync('locked')) throw Error('DO_NOT_PRINT')
        return existsSync('expired') ? null : JSON.stringify({ token: 'test-only', expiresAt: Date.now() + 30000, deliveryKey: process.env.TEST_DELIVERY_KEY })
      }
      deletePassword() { return true }
    }`)
  const env = { ...process.env, USERPROFILE: home, HOME: home }
  delete env.TEST_DELIVERY_KEY
  const run = async (args, code = 0, input = '') => {
    const child = spawn(process.execPath, [bin, ...args], { cwd: home, env })
    let stdout = '', stderr = ''
    child.stdout.setEncoding('utf8').on('data', s => { stdout += s })
    child.stderr.setEncoding('utf8').on('data', s => { stderr += s })
    child.stdin.end(input)
    const [exit] = await once(child, 'close')
    assert.equal(exit, code, stdout + stderr)
    assert.doesNotMatch(stdout + stderr, /fake-password|DO_NOT_PRINT|test-only|mc_manager_session/)
    return JSON.parse(stdout)
  }
  return { bin, env, run }
}

// Register before fixture's cleanup: Windows cannot remove a running child's cwd.
function mcpClient(t, capabilities = {}) {
  const mcp = new Client({ name: 'local-test', version: '1' }, { capabilities })
  t.after(() => mcp.close())
  return mcp
}

async function connectMcp(mcp, home, { bin, env }) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [bin, 'mcp', '--profile', 'home'], env, cwd: home })
  await mcp.connect(transport)
  return async (name, args = {}) => {
    const response = await mcp.callTool({ name: 'mcman_' + name, arguments: args })
    assert.deepEqual(JSON.parse(response.content[0].text), response.structuredContent)
    assert.equal(response.isError, !response.structuredContent.ok)
    return response.structuredContent
  }
}

test('built CLI and real MCP stdio agree on all eight read tools and errors', { timeout: 30000 }, async t => {
  const mcp = mcpClient(t)
  const { home, directory, origin, login, local, errors, calls } = await fixture(t)
  await login()
  const client = await isolatedClient(home)
  const cli = (args, code) => client.run([...args, '--profile', 'home', '--json'], code, JSON.stringify(draft))
  const call = await connectMcp(mcp, home, client)
  const serverId = 'native:12'
  const cases = [
    ['auth_status', {}, ['whoami']], ['health', {}, ['health']],
    ['server_list', { limit: 1, offset: 1 }, ['server','list','--limit','1','--offset','1']],
    ['server_status', { serverId: 'mcsm:12' }, ['server','status','mcsm:12']],
    ['server_status', { serverId }, ['server','status',serverId]],
    ['player_list', { serverId: 'mcsm:12' }, ['player','list','mcsm:12']],
    ['player_list', { serverId }, ['player','list',serverId]],
    ['capabilities', {}, ['capabilities']], ['capabilities', { serverId }, ['capabilities',serverId]],
    ['item_search', { serverId: 'mcsm:12', query: '石' }, ['item','search','石','--server','mcsm:12']],
    ['item_preview', { serverId, draft }, ['item','preview','--file','-','--server',serverId]],
  ]
  for (const [name, args, cmd] of cases) assert.deepEqual(await call(name, args), await cli(cmd))
  assert.equal((await call('server_status', { serverId: 'mcsm:12' })).data.status, 'unknown')
  assert.equal((await call('player_list', { serverId: 'mcsm:12' })).data.online_count, null)
  const preview = (await call('item_preview', { serverId, draft })).data
  assert.equal(preview.canDeliver, false)
  assert.equal(preview.command, 'give Alex minecraft:stone 1')
  assert.equal(preview.serverId, serverId)
  for (const invalid of [{ profile: 'other' }, { url: origin }, { password: 'fake-password' }]) {
    assert.equal((await call('auth_status', invalid)).error.code, 'INVALID_INPUT')
  }
  assert.deepEqual(await cli(['profile','list']), await local.list())
  await cli(['login','--url',origin], 2)
  await cli(['login','--url',origin,'--password=fake-password'], 2)
  for (const [status, code, exit] of [[403,'FORBIDDEN',4],[404,'NOT_FOUND',5],[503,'SOURCE_UNAVAILABLE',6],[401,'AUTH_REQUIRED',3]]) {
    errors['/auth/me'] = status
    assert.equal((await cli(['whoami'], exit)).error.code, code)
    assert.equal((await call('auth_status')).error.code, code)
  }
  delete errors['/auth/me']
  assert.equal((await cli(['logout'])).data.panelLogout, true)
  assert.equal(calls.at(-1), 'POST /api/v1/auth/logout')
  await writeFile(join(home, 'expired'), '')
  assert.equal((await call('health')).error.code, 'AUTH_REQUIRED')
  await writeFile(join(home, 'locked'), '')
  assert.equal((await cli(['whoami'], 6)).error.code, 'STORAGE_UNAVAILABLE')
  await writeFile(join(directory, 'profile-home.json'), JSON.stringify({ profile: 'home', username: 'test', origin: 'https://example.invalid' }))
  assert.match((await call('health')).error.message, /重启/)
  assert.equal((await call('item_preview', { draft })).data.catalogSource, 'builtin')
})

// Exercise each column of the installed references independently, with no shell evaluation.
for (const mode of ['CLI', 'MCP']) {
  test(`${mode} + Skill: survival roster and offline rainbow Sharpness 255 sword`, { timeout: 30000 }, async t => {
    const mcp = mode === 'MCP' ? mcpClient(t) : null
    const { home, origin, data, calls, login } = await fixture(t)
    const survival = { ...native, name: '生存服', state: 'running', ready: true, recovery_required: false }
    data['/runtime/instances'] = [survival]
    data['/runtime/instances/12'] = survival
    const client = await isolatedClient(home)
    const { path } = (await client.run(['skill', 'install', '--target', 'codex', '--json'])).data
    const reference = name => readFile(join(path, 'references', `${name}.md`), 'utf8')
    const commands = await reference('commands'), items = await reference('items')
    const sword = JSON.parse(items.split('```json')[1].split('```')[0])
    await login()
    calls.length = 0
    const call = mcp ? await connectMcp(mcp, home, client) : null
    async function examples(text) {
      const results = []
      for (const row of text.split('\n').filter(line => line.startsWith('| `mcman '))) {
        const [, cmd, name, args] = row.split('|').map(cell => cell.trim().slice(1, -1))
        const result = call
          ? await call(name.slice('mcman_'.length), JSON.parse(args.replace('{...}', JSON.stringify(sword))))
          : await client.run(cmd.split(' ').slice(1), 0, cmd.includes('--file -') ? JSON.stringify(sword) : '')
        assert.equal(result.ok, true, JSON.stringify(result.error))
        results.push(result.data)
      }
      return results
    }
    const [me, rows, status, roster] = await examples(commands)
    assert.equal(me.origin, origin)
    assert.equal(me.role, 'viewer')
    assert.deepEqual(rows.map(r => r.id), ['mcsm:12', 'native:12'])
    const target = rows.find(r => r.name === '生存服')
    assert.equal(status.id, target.id)
    assert.equal(status.ready, true)
    assert.equal(status.statusSource, 'live')
    assert.equal(roster.serverId, target.id)
    assert.equal(roster.refreshed, true)
    assert.equal(roster.online_count, 1)
    assert.deepEqual(roster.players, ['Alex'])
    assert.equal(calls.length, 5)
    assert.ok(calls.every(c => c.startsWith('GET ')))
    calls.length = 0
    const [search, preview] = await examples(items)
    assert.deepEqual(calls, [])
    assert.equal(search.items[0].id, sword.itemId)
    assert.equal(preview.catalogSource, 'builtin')
    assert.equal(preview.version, '26.3')
    assert.equal(preview.canDeliver, false)
    assert.equal(preview.bytes, Buffer.byteLength(preview.command))
    assert.match(preview.command, /^give Alex minecraft:netherite_sword.*星.*#ff5555.*河.*#ffaa00.*"minecraft:sharpness":255/)
  })
}

const target = { serverId: 'native:12', draft }
async function deliveryFixture(t) {
  const posts = []
  const f = await fixture(t, posts)
  const row = f.data['/runtime/instances/12']
  const me = f.data['/auth/me']
  const catalog = f.data['/runtime/instances/12/catalog']
  Object.assign(row, { name: '生存服', state: 'running', ready: true, recovery_required: false, version: catalog.version })
  me.role = 'admin'
  f.data[commandPath] = { success: true, data: 'DO_NOT_PRINT' }
  const enable = () => f.local.login(f.origin, 'test', 'fake-password', true)
  const delivery = { store: memoryPreviews(), confirm: async () => true }
  const sdk = tools(f.local.connect, delivery)
  const preview = (args = target) => sdk.mcman_item_preview.run(args).then(r => { assert.ok(r.ok, JSON.stringify(r)); return r.data })
  const give = ({ previewId }) => sdk.mcman_item_give.run({ previewId })
  return { ...f, posts, row, me, catalog, enable, delivery, sdk, preview, give }
}

test('M2 eligibility: explicit admin opt-in, native readiness, version, 512 UTF-8 bytes', async t => {
  const { posts, row, me, data, enable, login, preview, sdk, local } = await deliveryFixture(t)
  function blocked(result) {
    assert.equal(result.canDeliver, false)
    assert.ok(result.blockReasons.length)
    assert.ok(!('previewId' in result || 'expiresAt' in result))
  }
  blocked(await preview({ draft }))
  await login()
  blocked(await preview())
  me.role = 'viewer'
  await assert.rejects(enable(), { code: 'FORBIDDEN' })
  me.role = 'admin'
  assert.equal((await enable()).data.itemGiveEnabled, true)
  blocked((await tools(local.connect).mcman_item_preview.run(target)).data)
  data['/servers/12/tools/options'].version = row.version
  blocked(await preview({ serverId: 'mcsm:12', draft }))
  me.role = 'viewer'
  blocked(await preview())
  me.role = 'admin'
  for (const change of [{ state: 'stopped' }, { ready: false }, { recovery_required: true }, { version: null }, { version: '26.3' }]) {
    const before = { ...row }
    Object.assign(row, change)
    blocked(await preview())
    Object.assign(row, before)
  }
  assert.equal((await sdk.mcman_capabilities.run({ serverId: target.serverId })).data.canDeliver, true)
  const withLore = lore => preview({ ...target, draft: { ...draft, lore } })
  const base = '星'.repeat(140)
  const padded = base + 'a'.repeat(512 - (await withLore(base)).bytes)
  const fits = await withLore(padded)
  assert.equal(fits.bytes, 512)
  assert.equal(fits.canDeliver, true)
  assert.ok(Date.parse(fits.expiresAt) > Date.now())
  blocked(await withLore(padded + 'a'))
  await login()
  blocked(await preview())
  assert.deepEqual(posts, [])
})

test('M2 no submission on cancellation, expiry, changed targets, user, login or catalog', async t => {
  const { posts, row, me, catalog, enable, local, delivery, preview, give } = await deliveryFixture(t)
  await enable()
  for (const confirm of [async () => false, async () => { throw Error('timeout') }]) {
    delivery.confirm = confirm
    const ticket = await preview()
    assert.equal((await give(ticket)).error.code, 'CANCELLED')
    assert.equal((await give(ticket)).error.code, 'PREVIEW_STALE')
  }
  for (const [value, changes] of [[row, { name: 'changed' }], [row, { id: 'other' }], [row, { ready: false }],
    [me, { role: 'viewer' }], [me, { id: 7 }], [catalog, { version: '26.3' }], [catalog, { items: [{ id: 'minecraft:dirt' }] }]]) {
    const before = { ...value }
    delivery.confirm = async () => { Object.assign(value, changes); return true }
    assert.equal((await give(await preview())).error.code, 'PREVIEW_STALE')
    Object.assign(value, before)
  }
  const controller = new AbortController()
  delivery.signal = controller.signal
  delivery.confirm = async () => { controller.abort(); return true }
  assert.equal((await give(await preview())).error.code, 'CANCELLED')
  delete delivery.signal
  delivery.confirm = async () => { await local.logout(); return true }
  assert.equal((await give(await preview())).error.code, 'PREVIEW_STALE')
  await enable()
  const old = await preview()
  await enable()
  delivery.confirm = async () => true
  assert.equal((await give(old)).error.code, 'PREVIEW_STALE')
  const ticket = await preview()
  // Simulate expiry without waiting or changing the system clock.
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now)
  const take = delivery.store.take
  delivery.store.take = async id => { clock.mock.mockImplementation(() => now + 301000); return take(id) }
  try { assert.equal((await give(ticket)).error.code, 'PREVIEW_STALE') } finally { clock.mock.restore() }
  assert.deepEqual(posts, [])
})

test('M2 receipt failures/5xx/disconnect/timeout: one POST, no retry, no replay', async t => {
  const { posts, origin, errors, data, local, enable, delivery } = await deliveryFixture(t)
  await enable()
  const sdk = tools(async () => {
    const c = await local.connect()
    const session = { token: 'test-only', expiresAt: Date.now() + 30000, deliveryKey: c.delivery.key }
    c.delivery.submit = (id, command) => http(origin, 250).submitGive(session, id, command)
    return c
  }, delivery)
  for (const response of [false, undefined, 503, 'disconnect', 'hang']) {
    data[commandPath] = response === false ? { success: false } : undefined
    errors[commandPath] = response
    const { previewId } = (await sdk.mcman_item_preview.run(target)).data
    const give = () => sdk.mcman_item_give.run({ previewId })
    const before = posts.length
    const result = await give()
    assert.equal(result.error.code, 'DELIVERY_UNKNOWN')
    assert.equal(result.error.retryable, false)
    assert.equal((await give()).error.code, 'PREVIEW_STALE')
    assert.equal(posts.length, before + 1)
  }
})

test('M2 stdio: hidden without opt-in or form; strict input, decline, live recheck, concurrent approval', { timeout: 30000 }, async t => {
  const plain = mcpClient(t), form = mcpClient(t, { elicitation: { form: {} } }), disabled = mcpClient(t, { elicitation: { form: {} } })
  const { home, posts, enable, local, row, origin, calls, login } = await deliveryFixture(t)
  const hidden = async (mcp, client) => {
    const call = await connectMcp(mcp, home, client)
    assert.equal((await mcp.listTools()).tools.length, 8)
    assert.equal((await call('item_preview', target)).data.canDeliver, false)
    await assert.rejects(call('item_give', { previewId: 'a'.repeat(48) }), { code: -32602 })
  }
  await login()
  const client = await isolatedClient(home)
  await hidden(disabled, client)
  await enable()
  const { key } = (await local.connect()).delivery
  client.env.TEST_DELIVERY_KEY = key
  await hidden(plain, client)
  let prompts = 0, answer = { action: 'decline' }, drift = false
  form.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
    prompts++
    assert.equal(params.mode, 'form')
    assert.deepEqual(params.requestedSchema.required, ['approve'])
    for (const text of [origin, '生存服', 'native:12', 'Alex', 'minecraft:stone × 1', '警告', 'give Alex minecraft:stone 1']) assert.ok(params.message.includes(text))
    assert.ok(!params.message.includes(key))
    if (drift) row.version = '26.3'
    return answer
  })
  const call = await connectMcp(form, home, client)
  const list = (await form.listTools()).tools
  assert.equal(list.length, 9)
  const write = list.find(t => t.name === 'mcman_item_give')
  assert.equal(write.annotations.readOnlyHint, false)
  assert.equal(write.annotations.idempotentHint, false)
  const preview = async () => ({ previewId: (await call('item_preview', target)).data.previewId })
  const give = args => call('item_give', args)
  const first = await preview()
  for (const args of [{ confirm: true }, { command: 'give Alex minecraft:dirt 1' }, { draft }, { previewId: '../x' }]) {
    assert.equal((await give({ ...first, ...args })).error.code, 'INVALID_INPUT')
  }
  assert.equal(prompts, 0)
  assert.equal((await give(first)).error.code, 'CANCELLED')
  answer = { action: 'accept', content: { approve: false } }
  assert.equal((await give(await preview())).error.code, 'CANCELLED')
  answer.content.approve = true
  drift = true
  assert.equal((await give(await preview())).error.code, 'PREVIEW_STALE')
  drift = false
  row.version = '1.21.5'
  assert.equal(posts.length, 0)
  const ticket = await preview()
  const start = calls.length
  const results = await Promise.all([give(ticket), give(ticket)])
  assert.equal(prompts, 4)
  assert.equal(results.find(r => !r.ok).error.code, 'PREVIEW_STALE')
  assert.deepEqual(results.find(r => r.ok).data, { message: '命令已发送，请在实例终端核对' })
  assert.deepEqual(posts, [{ command: 'give Alex minecraft:stone 1', confirm: true }])
  assert.deepEqual(calls.slice(start), ['GET /api/v1/runtime/instances/12/catalog', 'GET /api/v1/auth/me', 'GET /api/v1/runtime/instances/12', `POST /api/v1${commandPath}`])
  await writeFile(join(home, 'expired'), '')
  assert.equal((await form.listTools()).tools.length, 8)
  await assert.rejects(give(ticket), { code: -32602 })
})

test('M2 CLI: encrypted cross-process tickets, no pipes, no tampering or reuse, explicit TTY confirmation', { timeout: 30000 }, async t => {
  const { home, local, enable, posts, origin, give } = await deliveryFixture(t)
  await enable()
  const client = await isolatedClient(home)
  const { key } = (await local.connect()).delivery
  client.env.TEST_DELIVERY_KEY = key
  const args = ['--profile', 'home', '--json', 'item']
  const preview = async () => (await client.run([...args, 'preview', '--file', '-', '--server', target.serverId], 0, JSON.stringify(draft))).data
  const command = id => [...args, 'give', '--preview', id]
  const path = id => join(home, '.mcman', 'previews', id)
  const first = await preview()
  assert.equal(first.canDeliver, true)
  const bytes = await readFile(path(first.previewId))
  for (const text of ['Alex', 'minecraft:stone', key, origin, 'test-only']) assert.ok(!bytes.includes(text))
  assert.equal((await give(first)).error.code, 'PREVIEW_STALE') // MCP memory cannot consume CLI tickets
  assert.equal((await client.run(command(first.previewId), 7, 'GIVE\n')).error.code, 'CONFIRMATION_REQUIRED')
  await client.run([...command(first.previewId), '--yes'], 2)
  await client.run([...command(first.previewId), '--command', 'give Alex minecraft:dirt 1'], 2)
  const damaged = await preview()
  await writeFile(path(damaged.previewId), bytes) // different ID, same login
  const sdk = tools(local.connect, { store: filePreviews(join(home, '.mcman')), confirm: async () => true })
  assert.equal((await sdk.mcman_item_give.run({ previewId: damaged.previewId })).error.code, 'PREVIEW_STALE')
  // Simulate a terminal only in the child process and answer once the prompt is visible.
  const tty = join(home, 'tty.mjs')
  await writeFile(tty, `process.stdin.isTTY = process.stderr.isTTY = true; process.stdin.setRawMode = () => process.stdin`)
  async function interactive(id, answer) {
    const child = spawn(process.execPath, ['--import', './tty.mjs', client.bin, ...command(id)], { cwd: home, env: client.env, timeout: 8000 })
    let stdout = '', stderr = '', responded = false
    child.stdout.setEncoding('utf8').on('data', s => { stdout += s })
    child.stderr.setEncoding('utf8').on('data', s => {
      stderr += s
      if (!responded && stderr.includes('GIVE')) {
        responded = true
        child.stdin.write(answer + '\r')
      }
    })
    const [exit] = await once(child, 'close')
    assert.ok(!stderr.includes(key) && !stdout.includes(key))
    assert.ok([0, 7].includes(exit), stderr + stdout)
    const result = JSON.parse(stdout)
    if (responded) {
      for (const text of [origin, '生存服', target.serverId, first.command, '警告', 'minecraft:stone × 1']) assert.ok(stderr.includes(text), stderr)
    }
    assert.equal(exit, result.ok ? 0 : 7)
    return result
  }
  assert.equal((await interactive((await preview()).previewId, 'no')).error.code, 'CANCELLED')
  assert.equal(posts.length, 0)
  const results = await Promise.all([interactive(first.previewId, 'GIVE'), interactive(first.previewId, 'GIVE')])
  assert.deepEqual(results.find(r => r.ok)?.data, { message: '命令已发送，请在实例终端核对' })
  assert.equal(results.find(r => !r.ok).error.code, 'PREVIEW_STALE')
  await writeFile(path(first.previewId), bytes)
  assert.equal((await interactive(first.previewId, 'GIVE')).error.code, 'PREVIEW_STALE')
  assert.deepEqual(posts, [{ command: first.command, confirm: true }])
})

test('M2 final guard: cancellation, timeout or re-login while the panel is being rechecked', async t => {
  const { posts, enable, local, delivery, preview } = await deliveryFixture(t)
  await enable()
  for (const event of ['abort', 'timeout', 'login']) {
    const { previewId } = await preview()
    const controller = new AbortController()
    const realTimeout = AbortSignal.timeout.bind(AbortSignal)
    const timeout = event === 'timeout' ? t.mock.method(AbortSignal, 'timeout', ms => ms === 60000 ? controller.signal : realTimeout(ms)) : null
    const sdk = tools(async () => {
      const client = await local.connect()
      return { ...client, async get(path, schema) {
        const data = await client.get(path, schema)
        if (path === '/runtime/instances/12') {
          if (event === 'login') await enable()
          else controller.abort()
        }
        return data
      } }
    }, { ...delivery, signal: event === 'abort' ? controller.signal : undefined })
    try {
      const result = await sdk.mcman_item_give.run({ previewId })
      assert.equal(result.error.code, event === 'login' ? 'PREVIEW_STALE' : 'CANCELLED', event)
    } finally { timeout?.mock.restore() }
  }
  assert.deepEqual(posts, [])
})
