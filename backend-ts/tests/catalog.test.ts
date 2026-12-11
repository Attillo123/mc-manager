import assert from 'node:assert/strict'
import { test } from 'node:test'
import { versionCatalog, categories } from '../src/catalog.js'

test('packaged exact version registries and approved PNG bytes retain resource boundaries', async () => {
  const catalog = versionCatalog()
  const data = await catalog.load('26.3')
  assert.equal(data.available, true)
  assert.equal(data.items?.length, 1658)
  assert.equal(data.effects?.length, 40)
  for (const version of [null, '../26.3', '26.3.1', 'Paper 26.3']) assert.equal((await catalog.load(version)).available, false)
  const icon = categories.flatMap(category => data[category] || []).find(value => value.icon)?.icon
  assert.ok(icon)
  assert.equal((await catalog.icon('26.3', icon)).body.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  for (const path of ['../manifest.json', 'unreferenced.png', '/etc/passwd']) await assert.rejects(catalog.icon('26.3', path))
})
