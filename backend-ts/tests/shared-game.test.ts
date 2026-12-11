import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SharedGame, type SharedContext } from '../src/shared-game.js'
import { PanelError } from '../src/panel.js'
const context = (send: (command: string) => Promise<void>, outputLog: (signal?: AbortSignal) => Promise<string>): SharedContext => ({ identity: ['panel','daemon','instance'], status: '3', version: '26.3', cachedVersion: null, currentPlayers: 2, maxPlayers: 20, transport: { send, outputLog }, async readFile(target) { return target === '/server.properties' ? 'white-list=true' : '[{"name":"Steve"}]' } })
test('shared domain returns fresh roster, real whitelist source and serializes rule writes', async () => {
  const game = new SharedGame(undefined, 100, 1), sent: string[] = []
  let log = 'old\n'
  const ctx = context(async command => { sent.push(command); log += command === 'list' ? 'There are 1 of a max of 20 players online: Steve\n' : command === 'whitelist list' ? 'There are 1 whitelisted players: Steve\n' : command.startsWith('gamerule') ? 'Game rule minecraft:advance_time is currently set to: true\n' : '' }, async () => log)
  assert.equal((await game.players(1, ctx)).refreshed, true)
  assert.equal((await game.whitelist(1, ctx)).status_source, 'server.properties')
  assert.equal((await game.currentRule(ctx, 'minecraft:advance_time')).value, true)
  assert.equal((await game.setRule(ctx, 'minecraft:advance_time', false)).command, 'gamerule minecraft:advance_time false')
  assert.equal((await game.changeWhitelist(ctx, 'add', 'Steve')).command, 'whitelist add Steve')
  assert.deepEqual(sent, ['list','whitelist list','gamerule minecraft:advance_time','gamerule minecraft:advance_time false','whitelist add Steve'])
  const stopped = { ...ctx, status: '0' }
  assert.equal((await game.players(1, stopped)).refreshed, false)
  assert.deepEqual((await game.whitelist(1, stopped)).players, ['Steve'])
  await assert.rejects(game.setRule(stopped, 'minecraft:advance_time', true))
  await assert.rejects(game.changeWhitelist(ctx, 'add', '@a'))
  assert.equal(sent.length, 5)
})
test('query deadline cancels transport before releasing window and never resends', async () => {
  const game = new SharedGame(undefined, 20, 1)
  let sends = 0, reads = 0, finished = false
  const ctx = context(async () => { sends++ }, async signal => {
    if (++reads === 1) return 'old\n'
    await new Promise((_resolve, reject) => signal!.addEventListener('abort', () => { finished = true; reject(new PanelError('REMOTE_TIMEOUT','timeout')) }, { once: true }))
    return ''
  })
  // Keep the process alive while AbortSignal's unref timer is pending.
  const timer = setTimeout(() => {}, 100)
  try { assert.equal((await game.players(1, ctx)).refreshed, false); assert.equal(finished, true); assert.equal(sends, 1) } finally { clearTimeout(timer) }
})
test('locate accepts only matching new response; post-send failure remains unknown', async () => {
  const game = new SharedGame(undefined, 20, 1)
  let log = 'The nearest minecraft:village is at [1, 2, 3]\n', sends = 0
  const ctx = context(async () => { sends++; log += 'The nearest minecraft:stronghold is at [4, 5, 6]\n' }, async () => log)
  assert.equal((await game.locate(ctx, 'locate structure minecraft:stronghold', 'minecraft:stronghold')).output, 'The nearest minecraft:stronghold is at [4, 5, 6]')
  let reads = 0
  ctx.transport.outputLog = async () => { if (++reads > 1) throw new PanelError('REMOTE_HTTP_ERROR','remote'); return log }
  assert.equal((await game.locate(ctx, 'locate structure minecraft:stronghold', 'minecraft:stronghold')).output, null)
  assert.equal(sends, 2)
  let mismatch = 'baseline\n'
  const wrong = context(async () => { mismatch += 'The nearest minecraft:stronghold_extra is at [4, 5, 6]\n' }, async () => mismatch)
  assert.equal((await game.locate(wrong,'locate structure minecraft:stronghold','minecraft:stronghold')).output,null)
})
test('roster total deadline covers baseline and command and holds the window through cancellation', async () => {
  const game = new SharedGame(undefined,20,1)
  let sends = 0
  const ctx = context(async () => { sends++ }, async signal => {
    await new Promise((_resolve,reject) => signal!.addEventListener('abort',() => reject(new PanelError('REMOTE_TIMEOUT','timeout')),{once:true}))
    return ''
  })
  const timer = setTimeout(()=>{},100)
  try { assert.equal((await game.players(1,ctx)).refreshed,false);assert.equal(sends,0) } finally {clearTimeout(timer)}
})
