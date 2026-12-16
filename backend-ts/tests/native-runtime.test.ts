import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NativeJavaAdapter } from '../src/native-runtime.js'
import { RuntimeError } from '../src/native-runtime.js'

const token = 'a'.repeat(64)
function status(id = 'survival') {
  return { id, name: 'Survival', jar: 'server.jar', memory_mb: 1024, port: 25565, state: 'stopped', ready: false, exit_code: null, recovery_required: false }
}
function response(body: unknown, statusCode = 200) {
  return new Response(JSON.stringify(body), { status: statusCode, headers: { 'content-type': 'application/json' } })
}

test('native adapter authenticates, maps provider capabilities, and preserves native IDs', async () => {
  const calls: { url: URL; init?: RequestInit }[] = []
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input)); calls.push({ url, init })
    if (url.pathname === '/v1/health') return response({ service: 'mc-runtime', api_version: 'v1', status: 'ok', capabilities: ['instances', 'lifecycle', 'logs', 'players'] })
    if (url.pathname === '/v1/instances') return response([status()])
    return response(status(url.pathname.split('/')[3]))
  }
  const adapter = new NativeJavaAdapter('http://runtime:8090/', token, fetcher)
  const provider = await adapter.provider()
  assert.equal(provider.kind, 'native-java')
  assert.ok(provider.capabilities.includes('instances.register'))
  assert.ok(provider.capabilities.includes('lifecycle.start'))
  assert.ok(!provider.capabilities.includes('backup.restore'))
  assert.equal((await adapter.listInstances())[0]?.ref.id, 'survival')
  assert.equal(calls[0]?.init?.redirect, 'error')
  assert.equal(new Headers(calls[0]?.init?.headers).get('authorization'), `Bearer ${token}`)
  assert.ok(calls.every(call => !call.url.href.includes(token)))
})

test('native adapter bounds logs and maps the explicit unknown-write response', async () => {
  const calls: { url: URL; init?: RequestInit }[] = []
  const adapter = new NativeJavaAdapter('http://runtime:8090', token, async (input, init) => {
    const url = new URL(String(input)); calls.push({ url, init })
    if (url.pathname === '/v1/health') return response({ service: 'mc-runtime', api_version: 'v1', status: 'ok', capabilities: ['instances', 'lifecycle', 'logs'] })
    if (url.pathname.endsWith('/logs')) return response({ epoch: 'abc123', next_cursor: 12, truncated: true, lines: [{ seq: 11, text: '中文日志' }] })
    if (url.pathname.endsWith('/stop')) return response({ error: { code: 'INSTANCE_BUSY' } }, 409)
    return response(status())
  })
  const page = await adapter.logs('native-id', { epoch: 'abc123', cursor: 10, limit: 20 })
  assert.deepEqual(page, { epoch: 'abc123', nextCursor: 12, truncated: true, lines: [{ sequence: 11, text: '中文日志' }] })
  assert.equal(calls.find(call => call.url.pathname.endsWith('/logs'))?.url.searchParams.get('after'), '10')
  await assert.rejects(adapter.execute({ requestId: 'request', instanceId: 'native-id', action: 'stop', confirmation: true }), failure => {
    assert.ok(failure instanceof RuntimeError)
    assert.equal(failure.info.code, 'BUSY')
    assert.equal(failure.info.retryable, false)
    return true
  })
})

test('native adapter marks server failures on writes as unknown and never retries them', async () => {
  for (const statusCode of [500, 503, 504]) {
    const calls: string[] = []
    const adapter = new NativeJavaAdapter('http://runtime:8090', token, async input => {
      const url = new URL(String(input)); calls.push(url.pathname)
      if (url.pathname === '/v1/health') return response({ service: 'mc-runtime', api_version: 'v1', status: 'ok', capabilities: ['lifecycle'] })
      return response({ error: { code: 'RUNTIME_OPERATION_FAILED' } }, statusCode)
    })
    await assert.rejects(adapter.execute({ requestId: 'request', instanceId: 'native-id', action: 'start', confirmation: true }), failure => {
      assert.ok(failure instanceof RuntimeError)
      assert.equal(failure.info.code, 'RESULT_UNKNOWN')
      assert.equal(failure.info.retryable, false)
      return true
    })
    assert.deepEqual(calls, ['/v1/health', '/v1/instances/native-id/start'])
  }
})

test('native adapter rejects malformed runtime payloads and unsafe URLs', async () => {
  assert.throws(() => new NativeJavaAdapter('http://user:secret@runtime.invalid', token))
  const adapter = new NativeJavaAdapter('http://runtime:8090', token, async () => response({ unexpected: true }))
  await assert.rejects(adapter.provider(), failure => failure instanceof RuntimeError && failure.info.code === 'UNAVAILABLE')
  const badStatus = new NativeJavaAdapter('http://runtime:8090', token, async () => response([{ ...status(), state: 'probably-running' }]))
  await assert.rejects(badStatus.listInstances(), failure => failure instanceof RuntimeError && failure.info.code === 'UNAVAILABLE')
})

test('native install preflight, persisted tasks and ID conflicts stay distinct', async () => {
  const check = { id: '26.4', java_major: 25, available_java: [8, 17, 21, 25], supported: true, size: 64185881 }
  const job = { id: 'a'.repeat(32), instance_id: 'survival', version: '26.4', state: 'downloading', progress: 22, message: '下载中', downloaded_bytes: 15000000, total_bytes: check.size, bytes_per_second: 1024, created_at: new Date().toISOString() }
  const adapter = new NativeJavaAdapter('http://runtime:8090/', token, async (input, init) => {
    const path = new URL(String(input)).pathname
    if (path === '/v1/health') return response({ service: 'mc-runtime', api_version: 'v1', status: 'ok', capabilities: ['instances', 'install'] })
    if (path === '/v1/versions/26.4') return response(check)
    if (path === '/v1/installs' && init?.method === 'POST') return response({ error: { code: 'INSTANCE_EXISTS' } }, 409)
    if (path === '/v1/installs') return response([job])
    return response({ ...status(), version: '26.4', java_major: 25 })
  })
  assert.deepEqual(await adapter.checkVersion('26.4'), check)
  assert.deepEqual(await adapter.installs(), [job])
  const instance = await adapter.getInstance('survival')
  assert.equal(instance.ref.version, '26.4')
  assert.equal(instance.javaMajor, 25)
  await assert.rejects(adapter.beginInstall({ id: 'survival', name: 'Test', version: '26.4', memory_mb: 1024, eula_accepted: true }),
    (e: unknown) => e instanceof RuntimeError && e.info.code === 'CONFLICT' && e.message.includes('更换 ID'))
})
