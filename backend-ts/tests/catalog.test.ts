import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { versionCatalog, categories, needsIconSupplement } from '../src/catalog.js'

test('packaged exact version registries and approved PNG bytes retain resource boundaries', async () => {
  const catalog = versionCatalog()
  const [data, concurrent] = await Promise.all([catalog.load('26.3'), catalog.load('26.3')])
  assert.strictEqual(data, concurrent)
  assert.strictEqual(data, await catalog.load('26.3'))
  assert.equal(data.available, true)
  assert.equal(data.items?.length, 1658)
  assert.equal(data.effects?.length, 40)
  for (const version of [null, '../26.3', '26.3.1', 'Paper 26.3']) assert.equal((await catalog.load(version)).available, false)
  const icon = categories.flatMap(category => data[category] || []).find(value => value.icon)?.icon
  assert.ok(icon)
  assert.equal((await catalog.icon('26.3', icon)).body.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  for (const path of ['../manifest.json', 'unreferenced.png', '/etc/passwd']) await assert.rejects(catalog.icon('26.3', path))
})


 test('catalog route checks current viewer before remote options and PNG', async () => {
  const { createApp } = await import('../src/app.js')
  const { config } = await import('../src/config.js')
  const { signSession } = await import('../src/session.js')
  const settings = config({ PILOT_DATABASE_URL: 'postgresql://auth:fixture@localhost/isolated', NODES_DATABASE_URL: 'postgresql://nodes:fixture@localhost/isolated', AUTH_USERS_OWNER: 'typescript', NODES_OWNER: 'typescript', CATALOG_OWNER: 'typescript' })
  const user = { id: 1, username: 'fixture', role: 'viewer', is_active: true, password_hash: 'unused' }
  let reads = 0
  const nodes = { async remoteDetail() { reads++; return { reported_version: '26.3' } } } as unknown as import('../src/nodes-store.js').NodesStore
  const users = { async find() { return user }, async users() { return [] }, async create() { return user }, async update() { return user } }
  const app = createApp(settings, { userStore: users, nodes, async list() { return [] } })
  const headers = { cookie: 'mc_manager_session=' + await signSession(user.username, settings.auth!.secret, Math.floor(Date.now() / 1000) + 60) }
  try {
    assert.equal((await app.inject('/api/v1/servers/1/tools/options')).statusCode, 401)
    assert.equal((await app.inject({ url: '/api/v1/servers/1/tools/options', headers })).json().available, true)
    assert.equal(reads, 1)
    const data = await versionCatalog().load('26.3')
    const icon = data.items?.find(value => value.icon)?.icon
    const reply = await app.inject({ url: '/api/v1/catalog/26.3/icons/' + icon, headers })
    assert.equal(reply.statusCode, 200)
    assert.equal(reply.headers['content-type'], 'image/png')
    assert.equal(reply.headers['cache-control'], 'public, max-age=604800')
    const partial = await app.inject({ url: '/api/v1/catalog/26.3/icons/' + icon, headers: { ...headers, range: 'bytes=0-7' } })
    assert.equal(partial.statusCode, 206)
    assert.equal(partial.rawPayload.toString('hex'), '89504e470d0a1a0a')
    assert.ok(reply.headers.etag)
    const unchanged = await app.inject({ url: '/api/v1/catalog/26.3/icons/' + icon, headers: { ...headers, 'if-none-match': String(reply.headers.etag) } })
    assert.equal(unchanged.statusCode, 304)
    assert.equal(unchanged.rawPayload.length, 0)
    assert.equal((await app.inject({ url: '/api/v1/catalog/26.3/icons/' + icon, headers: { ...headers, range: 'bytes=0-7', 'if-range': 'old-resource' } })).statusCode, 200)
    user.is_active = false
    assert.equal((await app.inject({ url: '/api/v1/servers/1/tools/options', headers })).statusCode, 401)
    assert.equal(reads, 1)
  } finally { await app.close() }
})


test('legacy catalog supplements only missing registered icons and refreshes its cache', async t => {
  const root = await mkdtemp(join(tmpdir(), 'catalog-icons-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const folder = join(root, '26.4')
  await mkdir(folder)
  await writeFile(join(folder, 'manifest.json'), JSON.stringify({ version: '26.4', command_profile: 'java-1.20+', source: 'Mojang Vanilla 26.4' }))
  for (const category of categories) {
    const rows = category === 'blocks' ? [{ id: 'minecraft:brittle_ice' }, { id: 'minecraft:stone', icon: 'custom.png' }] : []
    await writeFile(join(folder, `${category}.json`), JSON.stringify(rows))
  }
  const catalog = versionCatalog(root)
  assert.ok(needsIconSupplement.has(await catalog.load('26.4')))
  const prefix = 'model-v1/blocks/minecraft'
  await mkdir(join(folder, 'icons', prefix), { recursive: true })
  for (const name of ['brittle_ice', 'stone', 'unregistered']) {
    await writeFile(join(folder, 'icons', prefix, name + '.png'), Buffer.from('89504e470d0a1a0a', 'hex'))
  }
  catalog.invalidate('26.4')
  const data = await catalog.load('26.4')
  assert.ok(!needsIconSupplement.has(data))
  assert.equal(data.blocks?.[0].icon, `${prefix}/brittle_ice.png`)
  assert.equal(data.blocks?.[1].icon, 'custom.png')
  assert.equal((await catalog.icon('26.4', `${prefix}/brittle_ice.png`)).size, 8)
  await assert.rejects(catalog.icon('26.4', `${prefix}/unregistered.png`))
})
