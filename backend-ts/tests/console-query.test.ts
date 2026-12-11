import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ConsoleCoordinator, consoleMessage, newLogLines, parsePlayers, parseWhitelist, whitelistEnabled } from '../src/console-query.js'
test('fresh log continuity matches original Python including rotation and partial lines', () => {
  const vectors = [
    ['', 'There are 0 of a max of 20 players online:\n'],
    ['old\n', 'old\nnew\n'], ['old\n', 'old\n'],
    ['old\n', 'rotated\nThere are 0 of a max of 20 players online:\n'],
    ['prefix\nanchor\n', 'anchor\nnew\n'],
    ['prefix\nanchor\n', '\ufffdanchor\nnew\n'],
    ['partial', 'partial continuation\nnew\n'],
    ['old\n\n', '\nnew\n'],
    ['noise 😀\nanchor\n', '😀\nanchor\n新日志\n'],
    ['old\n', 'old\nnew\r\nnext\u2028last\n'],
  ]
  const code = 'import json,sys;sys.path.insert(0,"backend");from app.services.player_service import new_log_lines;print(json.dumps([new_log_lines(*v) for v in json.load(sys.stdin)],ensure_ascii=True))'
  const result = spawnSync('python', ['-c', code], { cwd: fileURLToPath(new URL('../../', import.meta.url)), input: JSON.stringify(vectors), encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(vectors.map(([baseline, output]) => newLogLines(baseline, output)), JSON.parse(result.stdout))
  assert.equal(consoleMessage('[12:00:00] [Server thread/INFO]: System chat: gamerule'), 'gamerule')
  assert.equal(parsePlayers(['There are 2 of a max of 20 players online: Steve, Steve']), null)
  assert.deepEqual(parsePlayers(['There are 1 of a max of 20 players online: Steve']), { players: [{ name: 'Steve' }], count: 1, maximum: 20 })
  assert.deepEqual(parseWhitelist('There are 1 whitelisted players: Steve'), ['Steve'])
  assert.equal(parseWhitelist('There are 1 whitelisted players: @a'), null)
  assert.equal(whitelistEnabled('#white-list=true\nwhite-list=false\nwhite-list: true\n'), true)
  assert.equal(whitelistEnabled('white-list=TRUE'), null)
})
test('one identity serializes reads and writes, another identity proceeds independently', async () => {
  const coordinator = new ConsoleCoordinator(), events: string[] = []
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const first = coordinator.exclusive(['panel', 'daemon', 'one'], async () => { events.push('read'); await gate; events.push('read-end') })
  const write = coordinator.exclusive(['panel', 'daemon', 'one'], async () => { events.push('write') })
  const other = coordinator.exclusive(['panel', 'daemon', 'two'], async () => { events.push('other') })
  await other
  assert.deepEqual(events, ['read', 'other'])
  release(); await Promise.all([first, write])
  assert.deepEqual(events, ['read', 'other', 'read-end', 'write'])
})
test('stale logs cannot satisfy a query and transport errors never resend', async () => {
  const coordinator = new ConsoleCoordinator()
  let sends = 0, reads = 0
  const stale = 'There are no whitelisted players\n'
  const transport = { async outputLog() { reads++; return stale }, async send(command: string) { assert.equal(command, 'whitelist list'); sends++ } }
  assert.equal(await coordinator.query(['p','d','i'], transport, 'whitelist list', parseWhitelist, 20, 1), null)
  assert.equal(sends, 1); assert.ok(reads > 1)
  await assert.rejects(coordinator.query(['p','d','i'], { async outputLog() { throw new Error('remote') }, async send() { sends++ } }, 'whitelist list', parseWhitelist))
  assert.equal(sends, 1)
  await assert.rejects(coordinator.query(['p','d','i'], { async outputLog() { return '' }, async send() { sends++; throw new Error('unknown') } }, 'whitelist list', parseWhitelist))
  assert.equal(sends, 2)
  let index = 0
  const fresh = { async outputLog() { return index++ === 0 ? stale : stale + 'There are 1 whitelisted players: Steve\n' }, async send() { sends++ } }
  assert.deepEqual(await coordinator.query(['p','d','i'], fresh, 'whitelist list', parseWhitelist, 100, 1), ['Steve'])
  assert.equal(sends, 3)
})
