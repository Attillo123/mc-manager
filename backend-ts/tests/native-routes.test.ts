import WebSocket from 'ws'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import { config } from '../src/config.js'
import { signSession } from '../src/session.js'
import type { UserStore } from '../src/users.js'

test('native runtime settings stay opt-in and require a paired trusted endpoint, token, and shared auth', () => {
  const base = { PILOT_DATABASE_URL: 'postgresql://fixture:fixture@localhost/native' }
  assert.equal(config(base).nativeRuntime, undefined)
  assert.equal(config({ ...base, NATIVE_RUNTIME_URL: '', NATIVE_RUNTIME_TOKEN: '' }).nativeRuntime, undefined)
  assert.throws(() => config({ ...base, NATIVE_RUNTIME_URL: 'http://runtime:8090' }))
  assert.throws(() => config({ ...base, NATIVE_RUNTIME_TOKEN: 'x'.repeat(64) }))
  assert.throws(() => config({ ...base, NATIVE_RUNTIME_URL: 'http://user:pass@runtime:8090', NATIVE_RUNTIME_TOKEN: 'x'.repeat(64), AUTH_USERS_OWNER: 'typescript' }))
  assert.throws(() => config({ ...base, NATIVE_RUNTIME_URL: 'http://runtime:8090/path', NATIVE_RUNTIME_TOKEN: 'x'.repeat(64), AUTH_USERS_OWNER: 'typescript' }))
  assert.throws(() => config({ ...base, NATIVE_RUNTIME_URL: 'http://runtime:8090', NATIVE_RUNTIME_TOKEN: 'x'.repeat(64) }))
  assert.deepEqual(config({ ...base, NATIVE_RUNTIME_URL: 'http://runtime:8090/', NATIVE_RUNTIME_TOKEN: 'x'.repeat(64), AUTH_USERS_OWNER: 'typescript', APP_ENV: 'test' }).nativeRuntime,
    { url: 'http://runtime:8090', token: 'x'.repeat(64) })
})

test('native routes enforce live admin permission, confirmation, validation, and isolated URLs', async () => {
  const settings = config({
    PILOT_DATABASE_URL: 'postgresql://fixture:fixture@localhost/native',
    AUTH_USERS_OWNER: 'typescript',
    APP_ENV: 'test',
    NATIVE_RUNTIME_URL: 'http://runtime:8090',
    NATIVE_RUNTIME_TOKEN: 'x'.repeat(64),
  })
  const user = { id: 1, username: 'fixture', role: 'admin', is_active: true, password_hash: 'unused' }
  const store: UserStore = {
    async find() { return user }, async users() { return [] }, async create() { throw new Error('not used') }, async update() { return user },
  }
  const calls: { url: string; method: string; body?: string }[] = []
  const fetcher: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), method: String(init?.method || 'GET'), body: typeof init?.body === 'string' ? init.body : undefined })
    if (String(input).endsWith('/v1/health')) return new Response(JSON.stringify({ service: 'mc-runtime', api_version: 'v1', status: 'ok', capabilities: ['instances', 'lifecycle', 'logs', 'players', 'backup', 'restore', 'gamerules', 'console'] }), { headers: { 'content-type': 'application/json' } })
    if (String(input).endsWith('/v1/installs')) {
      return Response.json({ success: true, data: { id: 'a'.repeat(32), instance_id: 'new', version: '26.4', state: 'queued', progress: 0, message: '', downloaded_bytes: 0, total_bytes: 0, bytes_per_second: 0, created_at: new Date().toISOString() } })
    }
    if (String(input).endsWith('/v1/instances/survival/port')) {
      const { port } = JSON.parse(String(init?.body))
      if (port === 25566) return Response.json({ error: { code: 'PORT_UNAVAILABLE' } }, { status: 409 })
      return Response.json({ success: true, data: { id: 'survival', name: 'Survival', jar: 'server.jar', memory_mb: 1024, port, state: 'stopped', ready: false, exit_code: null, recovery_required: false } })
    }
    if (String(input).endsWith('/v1/instances')) {
      if (init?.method === 'POST') return new Response(JSON.stringify({ success: true, data: { id: 'survival', name: 'Survival', jar: 'server.jar', memory_mb: 1024, port: 25565, state: 'stopped', ready: false, exit_code: null, recovery_required: false } }), { status: 201, headers: { 'content-type': 'application/json' } })
      return new Response('[]', { headers: { 'content-type': 'application/json' } })
    }
    if (String(input).endsWith('/v1/instances/survival/start')) return new Response(JSON.stringify({ success: true, data: { id: 'survival', name: 'Survival', jar: 'server.jar', memory_mb: 1024, port: 25565, state: 'starting', ready: false, exit_code: null, recovery_required: false } }), { headers: { 'content-type': 'application/json' } })
    if (String(input).endsWith('/survival/gamerules/minecraft%3Aadvance_time')) {
      return Response.json({ name: 'minecraft:advance_time', value: init?.method === 'PUT' ? JSON.parse(String(init.body)).value : 'true', refreshed: true })
    }
    if (String(input).endsWith('/survival/locate')) {
      return Response.json({ target: 'minecraft:stronghold', status: 'found', coordinates: '-45 ~ 20', distance: '52' })
    }
    if (String(input).endsWith('/v1/instances/survival')) return new Response(JSON.stringify({ version: '26.3', id: 'survival', name: 'Survival', jar: 'server.jar', memory_mb: 1024, port: 25565, state: 'stopped', ready: false, exit_code: null, recovery_required: false }), { headers: { 'content-type': 'application/json' } })
    if (String(input).endsWith('/v1/instances/survival/backups') && init?.method === 'POST') return new Response(JSON.stringify({ success: true, data: { id: 'survival', name: 'Survival', jar: 'server.jar', memory_mb: 1024, port: 25565, state: 'stopped', ready: false, exit_code: null, recovery_required: false } }), { headers: { 'content-type': 'application/json' } })
    if (String(input).includes('/v1/instances/survival/console')) return new Response(JSON.stringify({ instance:{id:'survival',name:'Survival',jar:'server.jar',memory_mb:1024,port:25565,state:'running',ready:true,pid:77,exit_code:null,recovery_required:false},logs:{epoch:'abc123',next_cursor:5,truncated:false,lines:[{seq:5,text:'live line'}]},players:{players:['Steve'],online_count:1,max_players:20,refreshed:true},cpu_percent:4.5,rss_bytes:33554432 }), {headers:{'content-type':'application/json'}})
    if (String(input).endsWith('/v1/instances/survival/logs?after=0')) return new Response(JSON.stringify({ epoch: 'abc123', next_cursor: 4, truncated: false, lines: [{ seq: 3, text: 'line' }] }), { headers: { 'content-type': 'application/json' } })
    if (String(input).endsWith('/v1/instances/survival/players')) return new Response(JSON.stringify({ players: ['Steve'], online_count: 1, max_players: 20, refreshed: true }), { headers: { 'content-type': 'application/json' } })
    if (String(input).endsWith('/v1/instances/survival/backups')) return new Response(JSON.stringify([{ id: 'a'.repeat(32), created_at: '2026-01-01T00:00:00Z', bytes: 10, sha256: 'b'.repeat(64) }]), { headers: { 'content-type': 'application/json' } })
    return new Response('{}', { headers: { 'content-type': 'application/json' } })
  }
  const app = createApp(settings, { userStore: store, async list() { return [] } }, fetch, fetcher)
  const cookie = `mc_manager_session=${await signSession(user.username, settings.auth!.secret, Math.floor(Date.now() / 1000) + 60)}`
  try {
    assert.equal((await app.inject({ url: '/api/v1/runtime/instances' })).statusCode, 401)
    assert.equal(calls.length, 0)
    const headers = { cookie, 'content-type': 'application/json' }
    assert.equal((await app.inject({ url: '/api/v1/runtime/instances', headers })).statusCode, 200)
    assert.equal(calls.filter(call => call.url.endsWith('/v1/health')).length, 1)
    assert.equal(calls.filter(call => call.url.endsWith('/v1/instances') && call.method === 'GET').length, 1)
    const callsBeforeRejectedWrite = calls.length
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/runtime/instances/survival/start', headers, payload: JSON.stringify({ confirm: false }) })).statusCode, 422)
    assert.equal(calls.length, callsBeforeRejectedWrite)
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/runtime/instances', headers, payload: '{"id":"survival","name":"Survival","jar":"server.jar","memory_mb":1024.0,"confirm":true}' })).statusCode, 422)
    assert.equal(calls.length, callsBeforeRejectedWrite)
    const registered = await app.inject({ method: 'POST', url: '/api/v1/runtime/instances', headers, payload: JSON.stringify({ id: 'survival', name: 'Survival', jar: 'server.jar', memory_mb: 1024, confirm: true }) })
    assert.equal(registered.statusCode, 200, registered.body)
    assert.equal(registered.json().success, true)
    const registerCall = calls.findLast(call => call.url.endsWith('/v1/instances') && call.method === 'POST')
    assert.ok(registerCall)
    assert.equal(JSON.parse(registerCall.body || '{}').memory_mb, 1024)
    assert.equal(registered.json().data.port, 25565)
    const portUrl = '/api/v1/runtime/instances/survival/port'
    const post = (url: string, payload: string) => app.inject({ method: 'POST', url, headers, payload })
    const beforeInvalid = calls.length
    for (const port of ['25564', '25665', '25565.0', 'null', '"25565"', 'false']) {
      assert.equal((await post(portUrl, `{"port":${port},"confirm":true}`)).statusCode, 422)
    }
    assert.equal((await post(portUrl, '{"confirm":true}')).statusCode, 422)
    assert.equal((await post(portUrl, '{"port":25565,"confirm":false}')).statusCode, 422)
    assert.equal(calls.length, beforeInvalid)
    const changed = await post(portUrl, '{"port":25664,"confirm":true}')
    assert.equal(changed.statusCode, 200, changed.body)
    assert.equal(changed.json().success, true)
    assert.equal(changed.json().data.port, 25664)
    assert.deepEqual(JSON.parse(calls.at(-1)!.body!), { port: 25664, confirm: true })
    const conflict = await post(portUrl, '{"port":25566,"confirm":true}')
    assert.equal(conflict.statusCode, 409)
    assert.match(conflict.json().message, /端口.*占用/)
    const install = { id: 'new', name: 'New', version: '26.4', memory_mb: 1024, port: 25567, confirm: true, eula_accepted: true }
    const queued = await post('/api/v1/runtime/installs', JSON.stringify(install))
    assert.equal(queued.statusCode, 200, queued.body)
    assert.equal(queued.json().instance_id, 'new')
    assert.deepEqual(JSON.parse(calls.at(-1)!.body!), install)
    const started = await app.inject({ method: 'POST', url: '/api/v1/runtime/instances/survival/start', headers, payload: JSON.stringify({ confirm: true }) })
    assert.equal(started.statusCode, 200)
    assert.equal(started.json().success, true)
    assert.equal(started.json().data.state, 'starting')
    assert.deepEqual(Object.keys(started.json()).sort(), ['data', 'success'])
    const address=await app.listen({host:'127.0.0.1',port:0})
    const ws=new WebSocket(address.replace('http:','ws:')+'/api/v1/runtime/instances/survival/console?epoch=&after=0',{headers:{cookie,origin:address}})
    try {
      const frame=await new Promise<Record<string,unknown>>((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error('console frame timed out')),3000)
        ws.once('message',data=>{clearTimeout(timer);resolve(JSON.parse(data.toString()))})
        ws.once('error',reject)
      })
      assert.equal((frame.instance as {id:string}).id,'survival')
      assert.equal(((frame.logs as {lines:{text:string}[]}).lines[0]).text,'live line')
      assert.equal(frame.cpu_percent,4.5)
    } finally {ws.close();await new Promise<void>(resolve=>ws.once('close',()=>resolve()))}
    assert.equal((await app.inject({ url: '/api/v1/runtime/health', headers })).json().service, 'mc-runtime')
    assert.deepEqual((await app.inject({ url: '/api/v1/runtime/instances/survival/logs', headers })).json(), { epoch: 'abc123', next_cursor: 4, truncated: false, lines: [{ seq: 3, text: 'line' }] })
    assert.deepEqual((await app.inject({ url: '/api/v1/runtime/instances/survival/players', headers })).json(), { players: ['Steve'], online_count: 1, max_players: 20, refreshed: true })
    assert.deepEqual((await app.inject({ url: '/api/v1/runtime/instances/survival/backups', headers })).json(), [{ id: 'a'.repeat(32), created_at: '2026-01-01T00:00:00Z', bytes: 10, sha256: 'b'.repeat(64) }])
    const backupReceipt = await app.inject({ method: 'POST', url: '/api/v1/runtime/instances/survival/backups', headers, payload: JSON.stringify({ confirm: true }) })
    assert.equal(backupReceipt.statusCode, 200, backupReceipt.body)
    assert.equal(backupReceipt.json().success, true)
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/runtime/instances/survival/start', headers, payload: JSON.stringify({ confirm: true, shell: 'rm -rf /' }) })).statusCode, 422)
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/servers/1/start', headers, payload: {} })).statusCode, 404)
    const base = '/api/v1/runtime/instances/survival'
    const definitions = (await app.inject({ url: `${base}/gamerules`, headers })).json()
    assert.equal(definitions.version, '26.3')
    assert.equal(definitions.rules.length, 58)
    const rule = `${base}/gamerules/minecraft%3Aadvance_time`
    const put = (url: string, value: unknown) => app.inject({ method: 'PUT', url, headers, payload: JSON.stringify({ value }) })
    assert.equal((await app.inject({ url: rule, headers })).json().value, 'true')
    const updated = await put(rule, 'false')
    assert.equal(updated.statusCode, 200, updated.body)
    assert.equal(updated.json().value, 'false')
    assert.equal((await put(rule, '1')).statusCode, 422)
    assert.equal((await put(`${base}/gamerules/doDaylightCycle`, 'true')).statusCode, 422)
    assert.equal((await put(`${base}/gamerules/minecraft%3Arandom_tick_speed`, '-1')).statusCode, 422)
    assert.equal((await put(`${base}/gamerules/minecraft%2Fadvance_time`, 'true')).statusCode, 404)
    const data = (await app.inject({ url: `${base}/catalog`, headers })).json()
    const png = data.items.find((item: { icon: string }) => item.icon).icon
    assert.equal((await app.inject({ url: '/api/v1/catalog/26.3/icons/' + png, headers })).statusCode, 200)
    const locate = (target: string) => post(`${base}/locate`, JSON.stringify({ kind: 'structure', target, confirm: true }))
    assert.equal((await locate('minecraft:stone')).statusCode, 422)
    const found = await locate('minecraft:stronghold')
    assert.equal(found.statusCode, 200, found.body)
    assert.equal(found.json().coordinates, '-45 ~ 20')
    assert.deepEqual(JSON.parse(calls.at(-1)!.body!), { kind: 'structure', target: 'minecraft:stronghold' })
    const callsBeforeInvalidPaths = calls.length
    assert.equal((await app.inject({ url: '/api/v1/runtime/instances/survival%2Fother', headers })).statusCode, 404)
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/runtime/health', headers, payload: '{}' })).statusCode, 405)
    assert.equal(calls.length, callsBeforeInvalidPaths)
  } finally { await app.close() }
})

test('native routes reject viewer writes and remain absent without runtime configuration', async () => {
  const settings = config({ PILOT_DATABASE_URL: 'postgresql://fixture:fixture@localhost/native', AUTH_USERS_OWNER: 'typescript', APP_ENV: 'test', NATIVE_RUNTIME_URL: 'http://runtime:8090', NATIVE_RUNTIME_TOKEN: 'x'.repeat(64) })
  const user = { id: 1, username: 'fixture', role: 'viewer', is_active: true, password_hash: 'unused' }
  const store: UserStore = { async find() { return user }, async users() { return [] }, async create() { throw new Error('not used') }, async update() { return user } }
  let calls = 0
  const app = createApp(settings, { userStore: store, async list() { return [] } }, fetch, async () => { calls++; return new Response('{}') })
  const cookie = `mc_manager_session=${await signSession(user.username, settings.auth!.secret, Math.floor(Date.now() / 1000) + 60)}`
  try {
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/runtime/instances/survival/stop', headers: { cookie, 'content-type': 'application/json' }, payload: JSON.stringify({ confirm: true }) })).statusCode, 403)
    assert.equal((await app.inject({ method: 'PUT', url: '/api/v1/runtime/instances/survival/gamerules/minecraft%3Aadvance_time', headers: { cookie }, payload: { value: 'true' } })).statusCode, 403)
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/runtime/instances/survival/locate', headers: { cookie }, payload: { confirm: true, kind: 'structure', target: 'minecraft:stronghold' } })).statusCode, 403)
    assert.equal(calls, 0)
    const withoutNative = createApp(config({ PILOT_DATABASE_URL: settings.databaseUrl, AUTH_USERS_OWNER: 'typescript', APP_ENV: 'test' }), { userStore: store, async list() { return [] } })
    try { assert.equal((await withoutNative.inject({ url: '/api/v1/runtime/instances' })).statusCode, 404) } finally { await withoutNative.close() }
  } finally { await app.close() }
})

test('native write failures report unknown outcome once and never expose upstream details', async () => {
  const settings = config({ PILOT_DATABASE_URL: 'postgresql://fixture:fixture@localhost/native', AUTH_USERS_OWNER: 'typescript', APP_ENV: 'test', NATIVE_RUNTIME_URL: 'http://runtime:8090', NATIVE_RUNTIME_TOKEN: 'x'.repeat(64) })
  const user = { id: 1, username: 'fixture', role: 'admin', is_active: true, password_hash: 'unused' }
  const store: UserStore = { async find() { return user }, async users() { return [] }, async create() { throw new Error('not used') }, async update() { return user } }
  let healthCalls = 0
  let writeCalls = 0
  const app = createApp(settings, { userStore: store, async list() { return [] } }, fetch, async input => {
    if (String(input).endsWith('/v1/health')) {
      healthCalls++
      return new Response(JSON.stringify({ service: 'mc-runtime', api_version: 'v1', status: 'ok', capabilities: ['lifecycle'] }), { headers: { 'content-type': 'application/json' } })
    }
    writeCalls++
    return new Response(JSON.stringify({ error: { code: 'SECRET_INTERNAL_PATH', detail: 'runtime bearer secret' } }), { status: 500 })
  })
  const cookie = `mc_manager_session=${await signSession(user.username, settings.auth!.secret, Math.floor(Date.now() / 1000) + 60)}`
  try {
    const response = await app.inject({ method: 'POST', url: '/api/v1/runtime/instances/survival/stop', headers: { cookie, 'content-type': 'application/json' }, payload: JSON.stringify({ confirm: true }) })
    assert.equal(response.statusCode, 502)
    assert.equal(response.json().code, 'RESULT_UNKNOWN')
    assert.equal(healthCalls, 1)
    assert.equal(writeCalls, 1)
    assert.doesNotMatch(response.body, /SECRET_INTERNAL_PATH|runtime bearer secret|xxxxxxxx/)
  } finally { await app.close() }
})
