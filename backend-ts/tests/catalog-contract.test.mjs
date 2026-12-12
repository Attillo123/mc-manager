import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import { writeFile, readFile } from 'node:fs/promises'
import pg from 'pg'
const owner = new pg.Client({ connectionString: process.env.PILOT_TEST_OWNER_URL })
await owner.connect()
after(async () => { await owner.end(); await writeFile(process.env.PILOT_TEST_CONTROL, '{}') })
const python = 'http://127.0.0.1:8000', ts = 'http://127.0.0.1:3000'
async function request(base, path, cookie, method = 'GET', body) {
  return fetch(base + '/api/v1' + path, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
}
test('catalog/options exact data, PNG, permissions and unchanged cache with real services', async () => {
  const login = await request(ts, '/auth/login', undefined, 'POST', { username: 'preview-admin', password: 'preview-only-password' })
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const viewerLogin = await request(ts, '/auth/login', undefined, 'POST', { username: 'preview-viewer', password: 'preview-only-password' })
  const viewer = viewerLogin.headers.get('set-cookie').split(';')[0]
  const node = await (await request(ts, '/nodes', cookie, 'POST', { name: 'Catalog fixture', base_url: process.env.PANEL_FIXTURE_ORIGIN, api_key: 'fixture-key' })).json()
  const id = (await owner.query("INSERT INTO server_instances(node_id,remote_daemon_id,remote_instance_id,name,last_status) VALUES($1,'catalog-daemon','live','Unchanged cache','0') RETURNING id", [node.id])).rows[0].id
  const before = (await owner.query('SELECT row_to_json(t)::text AS row FROM server_instances t')).rows
  for (const version of [null, '26.3', '26.3.1', 'Paper 26.3']) {
    await writeFile(process.env.PILOT_TEST_CONTROL, JSON.stringify({ reported_version: version }))
    const old = await request(python, '/servers/' + id + '/tools/options', viewer), current = await request(ts, '/servers/' + id + '/tools/options', viewer)
    assert.equal(current.status, old.status); assert.deepEqual(await current.json(), await old.json())
  }
  await writeFile(process.env.PILOT_TEST_CONTROL, JSON.stringify({ reported_version: '26.3' }))
  const data = await (await request(ts, '/servers/' + id + '/tools/options', viewer)).json()
  assert.equal(data.available, true); assert.equal(data.items.length, 1658)
  const icon = data.items.find(value => value.icon).icon
  for (const path of ['/catalog/26.3/icons/' + icon, '/catalog/26.3/icons/unreferenced.png', '/catalog/26.3.1/icons/' + icon]) {
    const old = await request(python, path, viewer), current = await request(ts, path, viewer)
    assert.equal(current.status, old.status)
    for (const header of ['content-type', 'cache-control', 'x-content-type-options', 'content-length']) assert.equal(current.headers.get(header), old.headers.get(header), header)
    if (current.status === 200) assert.deepEqual(Buffer.from(await current.arrayBuffer()), Buffer.from(await old.arrayBuffer()))
    else { const a=await old.json(), b=await current.json(); delete a.request_id; delete b.request_id; assert.deepEqual(b,a) }
  }
  assert.equal((await request(ts, '/servers/' + id + '/tools/options')).status, 401)
  for (const range of ['bytes=0-7', 'bytes=-8', 'bytes=0-2,5-7', 'bytes=999999-', 'items=0-7', 'bytes=bad']) {
    const path = '/api/v1/catalog/26.3/icons/' + icon
    const a = await fetch(python+path,{headers:{Cookie:viewer,Range:range}}), b = await fetch(ts+path,{headers:{Cookie:viewer,Range:range}})
    assert.equal(b.status,a.status,range)
    assert.equal(b.headers.get('content-range'),a.headers.get('content-range'))
    const contentA=Buffer.from(await a.arrayBuffer()), contentB=Buffer.from(await b.arrayBuffer())
    if (range.includes(',')) {
      const boundaryA=a.headers.get('content-type').split('boundary=')[1], boundaryB=b.headers.get('content-type').split('boundary=')[1]
      assert.equal(contentB.toString('latin1').replaceAll(boundaryB,'BOUNDARY'),contentA.toString('latin1').replaceAll(boundaryA,'BOUNDARY'))
    } else assert.deepEqual(contentB,contentA,range)
  }
  await owner.query("UPDATE users SET is_active=false WHERE username='preview-viewer'")
  assert.equal((await request(ts, '/catalog/26.3/icons/' + icon, viewer)).status, 401)
  await owner.query("UPDATE users SET is_active=true WHERE username='preview-viewer'")
  await writeFile(process.env.PILOT_TEST_CONTROL, JSON.stringify({ panel_mode: 'auth-http' }))
  const a=await request(python, '/servers/' + id + '/tools/options',cookie), b=await request(ts, '/servers/' + id + '/tools/options',cookie)
  assert.equal(b.status,502); const x=await a.json(), y=await b.json(); delete x.request_id; delete y.request_id; assert.deepEqual(y,x)
  assert.deepEqual((await owner.query('SELECT row_to_json(t)::text AS row FROM server_instances t')).rows,before)
  const audit=(await readFile(process.env.PANEL_TEST_AUDIT,'utf8')).trim().split(String.fromCharCode(10)).map(row=>JSON.parse(row))
  assert.ok(audit.every(row=>row.path.endsWith('/api/instance') && !row.identity_headers))
  console.log('Catalog exact 26.3 registries/PNG, viewer/live auth, remote failures and zero cache writes passed')
})
