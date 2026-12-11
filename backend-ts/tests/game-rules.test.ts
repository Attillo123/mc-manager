import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { loadRules, buildRule, parseRule, requireRule } from '../src/game-rules.js'
import { PanelClient, PanelError } from '../src/panel.js'
test('packaged 26.3 rules and feedback match original Python resource contract', async () => {
  const result = spawnSync('python', ['-c', 'import sys;sys.path.insert(0,"backend");from app.services.gamerule_service import load_gamerules;print(load_gamerules("26.3").model_dump_json())'], { cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } })
  assert.equal(result.status, 0, result.stderr)
  const catalog = await loadRules('26.3')
  assert.deepEqual(catalog, JSON.parse(result.stdout))
  for (const rule of catalog.rules) {
    assert.equal(buildRule(rule, rule.default), 'gamerule ' + rule.name + ' ' + String(rule.default))
    assert.equal(parseRule('Game rule ' + rule.name + ' is currently set to: ' + rule.default, rule), rule.default)
    assert.equal(parseRule('Gamerule ' + rule.name.replace(/^minecraft:/, '') + ' is currently set to ' + rule.default, rule), rule.default)
    assert.equal(parseRule('<Steve> Game rule ' + rule.name + ' is currently set to: ' + rule.default, rule), null)
    assert.throws(() => buildRule(rule, 'true'))
    if (rule.type === 'int') assert.throws(() => buildRule(rule, rule.default, true))
  }
  assert.equal((await loadRules('../26.3')).available, false)
  assert.equal((await loadRules('26.4')).available, false)
  assert.throws(() => requireRule(catalog, 'minecraft:not_a_real_rule'))
})
test('Panel fixed game files preserve PUT body, URL prefix and cancellable logs', async () => {
  const calls: { url: string; init?: RequestInit }[] = []
  const client = new PanelClient('http://fixture/prefix', 'synthetic', async (url, init) => { calls.push({ url: String(url), init }); return new Response(JSON.stringify({ status: 200, data: 'white-list=true' })) })
  assert.equal(await client.readGameFile('daemon', 'instance', '/server.properties'), 'white-list=true')
  assert.equal(new URL(calls[0].url).pathname, '/prefix/api/files/')
  assert.equal(calls[0].init?.method, 'PUT')
  assert.equal(calls[0].init?.body, '{"target":"/server.properties"}')
  assert.equal(await client.outputLog('daemon', 'instance'), 'white-list=true')
  assert.equal(new URL(calls[1].url).searchParams.get('size'), '64KB')
  await assert.rejects(client.readGameFile('d','i','/secrets' as '/server.properties'))
  assert.equal(calls.length, 2)
  const cancel = new PanelClient('http://fixture', 'synthetic', async (_url, init) => { await new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })); return new Response() })
  const controller = new AbortController()
  const pending = cancel.outputLog('d','i',controller.signal)
  controller.abort()
  await assert.rejects(pending, (error: unknown) => error instanceof PanelError && error.code === 'REMOTE_TIMEOUT')
})
