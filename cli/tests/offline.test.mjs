import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { after, before, test } from 'node:test'

const fixture = JSON.parse(readFileSync(new URL('../../shared/item-core/sword.fixture.json', import.meta.url), 'utf8'))
const minimal = { itemId: 'minecraft:netherite_sword', player: 'Alex' }
const cwd = mkdtempSync(join(tmpdir(), 'mcman 离线 '))
const bin = join(cwd, 'node_modules/mc-manager-cli/dist/index.js')
const env = { ...process.env, HOME: cwd, USERPROFILE: cwd, npm_config_offline: 'true' }

before(() => {
  // npm test already built the executable. Never run install scripts or query a registry.
  const npm = (dir, ...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd: dir, env, encoding: 'utf8', timeout: 30000,
  })
  const [pkg] = JSON.parse(npm(dirname(import.meta.dirname), 'pack', '--ignore-scripts', '--json', '--pack-destination', cwd))
  assert.deepEqual(pkg.files.map(f => f.path).sort(), [
    'README.md', 'dist/THIRD-PARTY-NOTICES.txt', 'dist/index.js', 'package.json', 'skills/mc-manager/SKILL.md',
    'skills/mc-manager/references/commands.md', 'skills/mc-manager/references/items.md',
  ])
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ private: true, scripts: { check: 'mcman --version' } }))
  npm(cwd, 'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', join(cwd, pkg.filename))
  assert.equal(npm(cwd, 'run', '--silent', 'check').trim(), pkg.version)
  const notices = readFileSync(join(dirname(bin), 'THIRD-PARTY-NOTICES.txt'), 'utf8')
  assert.ok(notices.includes('@modelcontextprotocol/sdk@') && notices.includes('commander@'))
})

after(() => {
  assert.equal(dirname(resolve(cwd)), resolve(tmpdir()))
  rmSync(cwd, { recursive: true, force: true })
})

function cli(args, input, status = 0) {
  const proc = spawnSync(process.execPath, [bin, 'item', ...args, '--json'], { cwd, env, input, encoding: 'utf8', timeout: 10000 })
  assert.equal(proc.status, status, proc.stderr || proc.stdout)
  const result = JSON.parse(proc.stdout)
  assert.equal(result.ok, status === 0)
  if (status) {
    assert.equal(result.error.code, 'INVALID_INPUT')
    assert.equal(result.error.retryable, false)
  }
  return result
}
const preview = (draft, status) => cli(['preview', '--file', '-'], JSON.stringify(draft), status)

test('search ranks exact matches, pages, excludes air and never falls back to another source', () => {
  for (const query of ['下界合金剑', 'Netherite Sword', 'netherite_sword', minimal.itemId]) {
    const { data } = cli(['search', query])
    assert.equal(data.version, '26.3')
    assert.equal(data.catalogSource, 'builtin')
    assert.equal(data.items[0].id, minimal.itemId)
    assert.equal(data.items[0].name, '下界合金剑')
  }
  const page = cli(['search', 'stone']).data
  assert.equal(page.items[0].id, 'minecraft:stone')
  assert.equal(page.items.length, 10)
  assert.deepEqual(cli(['search', 'stone', '--limit', '2', '--offset', '3']).data.items, page.items.slice(3, 5))
  assert.deepEqual(cli(['search', 'minecraft:air']).data.items, [])
  for (const args of [['--limit', '51'], ['--offset', '-1'], ['--limit', '1.2'], ['--server', '12']]) {
    cli(['search', 'stone', ...args], undefined, 2)
  }
})

test('installed CLI accepts a UTF-8 file or stdin, preserving the editor fixture byte for byte', () => {
  const { data } = preview(minimal)
  assert.equal(data.command, 'give Alex minecraft:netherite_sword 1')
  assert.equal(data.serverId, null)
  assert.equal(data.canDeliver, false)
  assert.ok(data.blockReasons.length)
  writeFileSync(join(cwd, '星 河.json'), '\uFEFF' + JSON.stringify(fixture.draft))
  const file = cli(['preview', '--file', '星 河.json'])
  assert.deepEqual(file, preview(fixture.draft))
  assert.equal(file.data.command, fixture.command)
  assert.equal(file.data.bytes, fixture.bytes)
  assert.equal(file.data.bytes, Buffer.byteLength(file.data.command))
  cli(['preview', '--file', 'missing'], undefined, 2)
  cli(['preview', '--file', '-'], '{', 2)
  cli(['preview'], undefined, 2)
  cli(['give'], undefined, 2)
})

test('UTF-8 boundary: 512 fits, 513 is previewed without truncation', () => {
  const base = { ...minimal, lore: '星'.repeat(140) }
  const padding = 512 - preview(base).data.bytes
  for (const excess of [0, 1]) {
    const lore = base.lore + 'a'.repeat(padding + excess)
    const { data } = preview({ ...base, lore })
    assert.equal(data.limitBytes, 512)
    assert.equal(data.bytes, 512 + excess)
    assert.equal(Buffer.byteLength(data.command), data.bytes)
    assert.ok(data.command.includes(lore))
    assert.equal(data.warnings.some(w => w.includes('超出 1 字节')), Boolean(excess))
    assert.equal(data.canDeliver, false)
  }
})

test('legal conflicting enchantments and applicability warnings do not rewrite the draft', () => {
  const enchantments = ['smite', 'sharpness', 'infinity'].map(id => ({ id: `minecraft:${id}`, level: 255 }))
  const { data } = preview({ ...minimal, enchantments })
  assert.match(data.command, /"minecraft:smite":255,"minecraft:sharpness":255,"minecraft:infinity":255/)
  assert.match(data.warnings.join(' '), /互斥/)
  assert.match(data.warnings.join(' '), /通常不触发/)
})

test('real stdio: initialize, list, call, strict errors and parity with CLI', { timeout: 30000 }, async t => {
  const child = spawn(process.execPath, [bin, 'mcp'], { cwd, env, stdio: ['pipe', 'pipe', 'inherit'] })
  t.after(() => child.kill())
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let id = 0
  async function request(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
    const response = JSON.parse((await lines.next()).value)
    assert.equal(response.jsonrpc, '2.0')
    assert.equal(response.id, id)
    assert.equal(response.error, undefined)
    return response.result
  }
  async function call(name, args) {
    const result = await request('tools/call', { name: `mcman_item_${name}`, arguments: args })
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
    assert.equal(result.isError, !result.structuredContent.ok)
    return result.structuredContent
  }
  const info = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  assert.ok(info.capabilities.tools)
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
  const { tools } = await request('tools/list', {})
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['mcman_auth_status', 'mcman_capabilities', 'mcman_health', 'mcman_item_preview', 'mcman_item_search', 'mcman_player_list', 'mcman_server_list', 'mcman_server_status'])
  assert.ok(tools.every(tool => tool.annotations.readOnlyHint && tool.inputSchema.additionalProperties === false))
  assert.deepEqual(await call('search', { query: '剑' }), cli(['search', '剑']))
  assert.deepEqual(await call('preview', { draft: fixture.draft }), preview(fixture.draft))
  assert.deepEqual(await call('search', { query: '剑', limit: 51 }), cli(['search', '剑', '--limit', '51'], undefined, 2))
  assert.equal((await call('preview', { draft: minimal, serverId: 'mcsm:12' })).error.code, 'AUTH_REQUIRED')
  const sharp = { id: 'minecraft:sharpness', level: 1 }
  for (const change of [
    { itemId: 'minecraft:air' }, { itemId: 'minecraft:unknown' }, { player: '@a' }, { player: 'ab' },
    { amount: 0 }, { amount: 65 }, { amount: '2' }, { amount: 1.5 }, { confirm: true }, { rainbow: 'true' },
    { name: 'a\u0001b' }, { name: '星'.repeat(129) }, { lore: 'a\n'.repeat(16) }, { lore: 'a'.repeat(257) },
    { color: 'red' }, { enchantments: [sharp, sharp] }, { enchantments: [{ ...sharp, level: 256 }] },
    { enchantments: [{ ...sharp, level: '1' }] }, { enchantments: [{ ...sharp, extra: true }] },
    { enchantments: [{ ...sharp, id: 'minecraft:fake' }] },
  ]) {
    const draft = { ...minimal, ...change }
    assert.deepEqual(await call('preview', { draft }), preview(draft, 2))
  }
  child.stdin.end()
  assert.ok((await lines.next()).done)
})

function skill(home, args, code = 0) {
  const proc = spawnSync(process.execPath, [bin, 'skill', ...args, '--json'], {
    cwd, env: { ...env, HOME: home, USERPROFILE: home }, encoding: 'utf8', timeout: 10000,
  })
  assert.equal(proc.status, code, proc.stdout + proc.stderr)
  const result = JSON.parse(proc.stdout)
  if (code) assert.equal(result.error.code, 'INVALID_INPUT')
  else assert.equal(result.ok, true)
  return result.data
}
const install = ['install', '--target', 'codex']

test('packaged skill: read-only status, idempotent install, version and local changes', () => {
  const home = mkdtempSync(join(cwd, '用户 '))
  const path = join(home, '.agents', 'skills', 'mc-manager')
  const version = JSON.parse(readFileSync(join(dirname(bin), '..', 'package.json'))).version
  const status = () => skill(home, ['status'])
  assert.equal(status().status, 'missing')
  skill(home, ['install'], 2)
  skill(home, ['install', '--target', '../other'], 2)
  assert.equal(existsSync(join(home, '.agents')), false)
  const other = join(dirname(path), 'other', 'SKILL.md')
  mkdirSync(dirname(other), { recursive: true })
  writeFileSync(other, 'other')
  assert.deepEqual(skill(home, install), {
    path, target: 'codex', status: 'installed', packageVersion: version, installedVersion: version, differences: [],
  })
  const entry = join(path, 'SKILL.md')
  const time = statSync(entry).mtimeMs
  assert.equal(skill(home, install).status, 'current')
  assert.equal(statSync(entry).mtimeMs, time)
  assert.equal(status().status, 'current')
  const guide = readFileSync(entry, 'utf8')
  for (const file of ['SKILL.md', 'references/commands.md', 'references/items.md']) {
    if (file !== 'SKILL.md') assert.ok(guide.includes(`(${file})`))
    assert.deepEqual(readFileSync(join(path, file)), readFileSync(join(dirname(bin), '..', 'skills/mc-manager', file)))
  }
  writeFileSync(entry, 'local changes')
  assert.deepEqual(status().differences, ['SKILL.md'])
  skill(home, install, 2)
  assert.equal(readFileSync(entry, 'utf8'), 'local changes')
  writeFileSync(join(path, '.mcman-version'), '0.0.1\n')
  writeFileSync(join(path, 'notes'), 'user')
  unlinkSync(join(path, 'references/items.md'))
  const diff = status()
  assert.equal(diff.status, 'different')
  assert.equal(diff.installedVersion, '0.0.1')
  assert.deepEqual([...diff.differences].sort(), ['.mcman-version', 'SKILL.md', 'notes', 'references/items.md'])
  skill(home, install, 2)
  assert.deepEqual(status(), diff)
  assert.equal(readFileSync(other, 'utf8'), 'other')
  assert.equal(existsSync(join(home, '.codex')), false)
  assert.equal(existsSync(join(home, '.mcman')), false)
})

test('skill installer refuses linked paths and unmanaged directories', () => {
  const home = mkdtempSync(join(cwd, 'links '))
  const skills = join(home, '.agents', 'skills')
  const other = join(skills, 'other')
  const path = join(skills, 'mc-manager')
  mkdirSync(other, { recursive: true })
  symlinkSync(other, path, 'junction')
  skill(home, install, 2)
  assert.equal(existsSync(join(other, 'SKILL.md')), false)
  unlinkSync(path)
  mkdirSync(path)
  writeFileSync(join(path, 'SKILL.md'), 'another product')
  symlinkSync(other, join(path, 'references'), 'junction')
  assert.equal(skill(home, ['status']).status, 'different')
  skill(home, install, 2)
  assert.equal(readFileSync(join(path, 'SKILL.md'), 'utf8'), 'another product')
  assert.equal(existsSync(join(other, 'commands.md')), false)
})
