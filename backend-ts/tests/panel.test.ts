import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PanelClient, PanelError } from '../src/panel.js'
import type { LifecycleAction } from '../src/panel.js'
const json = (data: unknown, status = 200) => new Response(JSON.stringify({ status, data }))
test('Panel uses prefix, daemon/page identity, original detail conversions and no retries', async () => {
  const paths: URL[] = []
  const client = new PanelClient('http://fixture.invalid/panel/', 'fixture-key', async (input, init) => {
    const url = new URL(String(input)); paths.push(url)
    assert.equal(url.searchParams.get('apikey'), 'fixture-key')
    assert.equal(init?.redirect, 'manual'); assert.equal(init?.method, 'GET')
    assert.deepEqual(init?.headers, { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json; charset=utf-8' })
    if (url.pathname.endsWith('remote_services_list')) return json([{ uuid: 'daemon-one', available: true }, { uuid: 'offline', available: false }, { uuid: 'daemon-two', available: true }])
    if (url.pathname.endsWith('remote_service_instances')) return json({ data: [{ instanceUuid: 'same', config: { nickname: '中文实例' }, info: { version: '' }, status: 0 }], maxPage: url.searchParams.get('daemonId') === 'daemon-one' ? 2 : 1 })
    return json({ config: { nickname: 'live', type: 'minecraft/java' }, info: { version: ' 26.3 ', currentPlayers: 0, maxPlayers: '20' }, status: 3, space: -1, processInfo: { cpu: 0 } })
  })
  assert.equal((await client.test()).daemon_count, 3)
  const rows = await client.instances()
  assert.equal(rows.length, 3); assert.deepEqual(rows.map(row => row.daemon_id), ['daemon-one', 'daemon-one', 'daemon-two'])
  const detail = await client.detail('daemon-two', 'same')
  assert.equal(detail.reported_version, '26.3'); assert.equal(detail.current_players, 0); assert.equal(detail.disk_usage, -1)
  assert.ok(paths.every(url => url.pathname.startsWith('/panel/api/')))
  assert.equal(paths.length, 6)
})
test('Panel errors expose only stable messages and one request per attempt', async () => {
  for (const scenario of ['timeout', 'offline', 'auth-http', 'http', 'auth-api', 'api', 'json', 'shape']) {
    let calls = 0
    const client = new PanelClient('http://fixture.invalid/prefix', 'fixture-private-key', async () => {
      calls++
      if (scenario === 'timeout') throw new DOMException('fixture-private-key', 'TimeoutError')
      if (scenario === 'offline') throw new Error('fixture-private-key')
      if (scenario === 'auth-http') return new Response('fixture-private-key', { status: 403 })
      if (scenario === 'http') return new Response('fixture-private-key', { status: 500 })
      if (scenario === 'auth-api') return json('fixture-private-key', 401)
      if (scenario === 'api') return json('fixture-private-key', 500)
      if (scenario === 'json') return new Response('fixture-private-key')
      return json('fixture-private-key')
    })
    await assert.rejects(client.detail('daemon', 'instance'), failure => failure instanceof PanelError && !failure.message.includes('fixture-private-key'))
    assert.equal(calls, 1)
  }
})
test('lifecycle has four fixed official actions, save acknowledgement and no resend', async () => {
  for (const action of ['start', 'stop', 'restart', 'save'] as LifecycleAction[]) {
    let calls = 0
    const client = new PanelClient('http://fixture.invalid/prefix', 'fixture-key', async (input, options) => {
      calls++; const url = new URL(String(input))
      assert.equal(options?.method, 'GET')
      assert.equal(url.pathname, `/prefix/api/protected_instance/${{ start: 'open', stop: 'stop', restart: 'restart', save: 'command' }[action]}`)
      assert.equal(url.searchParams.get('daemonId'), 'daemon-exact')
      assert.equal(url.searchParams.get('uuid'), 'instance-exact')
      assert.equal(url.searchParams.get('command'), action === 'save' ? 'save-all' : null)
      return json(action === 'save' ? { instanceUuid: 'instance-exact' } : false)
    })
    assert.equal((await client.lifecycle('daemon-exact', 'instance-exact', action)).success, true)
    assert.equal(calls, 1)
  }
  for (const data of [false, null, { instanceUuid: 'other' }, { instanceUuid: 'instance', error: 'secret' }]) {
    let calls = 0
    const client = new PanelClient('http://fixture.invalid', 'fixture-key', async () => { calls++; return json(data) })
    await assert.rejects(client.lifecycle('daemon', 'instance', 'save'), failure => failure instanceof PanelError && failure.code === 'REMOTE_COMMAND_REJECTED')
    assert.equal(calls, 1)
  }
  let attempts = 0
  const timeout = new PanelClient('http://fixture.invalid', 'fixture-key', async () => { attempts++; throw new DOMException('fixture-sensitive', 'TimeoutError') })
  await assert.rejects(timeout.lifecycle('daemon', 'instance', 'restart'), failure => failure instanceof PanelError && failure.code === 'REMOTE_TIMEOUT')
  assert.equal(attempts, 1)
})
