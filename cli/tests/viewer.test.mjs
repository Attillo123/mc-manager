import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { createApp } from '../../backend-ts/src/app.ts'
import { config } from '../../backend-ts/src/config.ts'
import { hashPassword } from '../../backend-ts/src/session.ts'
import { tools } from '../src/sdk/index.ts'
import { memoryPreviews } from '../src/sdk/previews.ts'
import { profiles } from '../src/sdk/profiles.ts'

async function isolatedPanel(t, role) {
  const enabled = role === 'admin'
  const versionData = process.env.MC_VERSION_DATA
  t.after(() => { if (versionData !== undefined) process.env.MC_VERSION_DATA = versionData })
  delete process.env.MC_VERSION_DATA
  const settings = config({ PILOT_DATABASE_URL: 'postgresql://fixture:fixture@localhost/test', APP_ENV: 'test',
    AUTH_USERS_OWNER: 'typescript', NATIVE_RUNTIME_URL: 'http://runtime.invalid:8090', NATIVE_RUNTIME_TOKEN: 'x'.repeat(64) })
  const password = randomUUID()
  const user = { id: 1, username: 'fixture', role, is_active: true, password_hash: await hashPassword(password) }
  const calls = [], runtime = []
  const instance = { id: 'survival', name: 'Survival', jar: 'server.jar', memory_mb: 1024, port: 25565,
    version: '26.3', state: enabled ? 'running' : 'stopped', ready: enabled, exit_code: null, recovery_required: false }
  const app = createApp(settings, {
    list: async () => [], health: async () => {}, userStore: { find: async name => name === user.username ? user : undefined },
  }, async () => { throw Error('unexpected proxy') }, async (url, options) => {
    const path = new URL(url).pathname
    const method = options.method ?? 'GET'
    runtime.push([method, path, options.body && JSON.parse(options.body)])
    if (enabled && method === 'POST' && path === '/v1/instances/survival/command') {
      return Response.json({ success: true, data: instance })
    }
    if (method !== 'GET') throw Error('unexpected runtime write')
    if (path === '/v1/health') return Response.json({ service: 'mc-runtime', api_version: 'v1', status: 'ok', capabilities: enabled ? ['instances', 'console'] : ['instances'] })
    if (path === '/v1/instances') return Response.json([instance])
    if (path === '/v1/instances/survival') return Response.json(instance)
    throw Error('unexpected runtime request')
  })
  app.addHook('onRequest', async req => { calls.push(`${req.method} ${req.url}`) })
  const dir = await mkdtemp(join(tmpdir(), 'mcman-fastify-'))
  t.after(async () => {
    await app.close()
    assert.equal(dirname(resolve(dir)), resolve(tmpdir()))
    await rm(dir, { recursive: true, force: true })
  })
  const origin = await app.listen({ host: '127.0.0.1', port: 0 })
  let value = null
  const vault = async () => ({ getPassword: async () => value, setPassword: async v => { value = v }, deletePassword: async () => { value = null } })
  const local = profiles(role, dir, vault)
  const login = await local.login(origin, user.username, password, enabled)
  assert.equal(login.data.role, role)
  return { local, user, calls, runtime }
}

test('isolated Fastify viewer: real login, native routes and bundled catalog, no game writes', async t => {
  const { local, user, calls, runtime } = await isolatedPanel(t, 'viewer')
  const sdk = tools(await local.pin())
  assert.equal((await sdk.mcman_auth_status.run({})).data.username, user.username)
  assert.equal((await sdk.mcman_health.run({})).data.database, 'ok')
  const serverId = 'native:survival'
  assert.equal((await sdk.mcman_server_list.run({})).data[0].id, serverId)
  assert.equal((await sdk.mcman_server_status.run({ serverId })).data.state, 'stopped')
  assert.equal((await sdk.mcman_capabilities.run({ serverId })).data.itemPreview, true)
  const itemId = 'minecraft:netherite_sword'
  const search = await sdk.mcman_item_search.run({ serverId, query: itemId })
  assert.equal(search.data.items[0].id, itemId)
  const preview = await sdk.mcman_item_preview.run({ serverId, draft: { player: 'Alex', itemId } })
  assert.equal(preview.data.command, 'give Alex minecraft:netherite_sword 1')
  assert.equal(preview.data.canDeliver, false)
  assert.equal((await local.logout()).data.panelLogout, true)
  assert.equal((await sdk.mcman_health.run({})).error.code, 'AUTH_REQUIRED')
  assert.deepEqual(calls.filter(c => !c.startsWith('GET ')), ['POST /api/v1/auth/login', 'POST /api/v1/auth/logout'])
  assert.ok(runtime.length && runtime.every(([method]) => method === 'GET'))
})

test('isolated Fastify admin: cancel, confirm and forward one give to simulated Runtime only', async t => {
  const { local, calls, runtime } = await isolatedPanel(t, 'admin')
  const prompts = []
  let accepted = false
  const sdk = tools(await local.pin(), {
    store: memoryPreviews(),
    confirm: async text => { prompts.push(text); return accepted },
  })
  const serverId = 'native:survival'
  const draft = { player: 'Alex', itemId: 'minecraft:stone', amount: 1 }
  const command = 'give Alex minecraft:stone 1'
  async function preview() {
    const { data } = await sdk.mcman_item_preview.run({ serverId, draft })
    assert.equal(data.canDeliver, true)
    assert.equal(data.command, command)
    return { previewId: data.previewId }
  }
  const give = ticket => sdk.mcman_item_give.run(ticket)
  assert.equal((await sdk.mcman_capabilities.run({ serverId })).data.canDeliver, true)
  const cancelled = await preview()
  assert.equal((await give(cancelled)).error.code, 'CANCELLED')
  accepted = true
  assert.equal((await give(cancelled)).error.code, 'PREVIEW_STALE')
  const ticket = await preview()
  assert.deepEqual(calls.filter(c => !c.startsWith('GET ')), ['POST /api/v1/auth/login'])
  assert.ok(runtime.every(([method]) => method === 'GET'))
  assert.equal((await give(ticket)).ok, true)
  assert.equal((await give(ticket)).error.code, 'PREVIEW_STALE')
  assert.equal(prompts.length, 2)
  assert.ok(prompts.every(text => text.includes(serverId) && text.includes(command)))
  assert.equal((await local.logout()).data.panelLogout, true)
  assert.deepEqual(calls.filter(c => !c.startsWith('GET ')), [
    'POST /api/v1/auth/login', 'POST /api/v1/runtime/instances/survival/command', 'POST /api/v1/auth/logout',
  ])
  assert.deepEqual(runtime.filter(([method]) => method !== 'GET'), [
    ['POST', '/v1/instances/survival/command', { command, confirm: true }],
  ])
})
