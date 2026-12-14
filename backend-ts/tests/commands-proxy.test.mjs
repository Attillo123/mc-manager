import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFile,writeFile} from 'node:fs/promises'
test('commands exact POST paths retain Python shared queries and all other actions',async()=>{
 const base='http://127.0.0.1:8080',login=await fetch(base+'/api/v1/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'preview-admin',password:'preview-only-password'})}),headers={Cookie:login.headers.get('set-cookie').split(';')[0]}
 for(const [method,path,implementation] of [['POST','tools/give','fastify-pilot'],['POST','tools/effect','fastify-pilot'],['POST','tools/teleport','fastify-pilot'],['POST','tools/fill','fastify-pilot'],['POST','players/Steve/kick','fastify-pilot'],['POST','players/Steve/ban','fastify-pilot'],['POST','players/Steve/pardon','fastify-pilot'],['POST','players/Steve/message','fastify-pilot'],['GET','players','fastapi-fixture'],['GET','tools/give','fastapi-fixture'],['POST','tools/locate','fastapi-fixture'],['POST','players/Steve/op','fastapi-fixture'],['GET','gamerules','fastapi-fixture'],['GET','whitelist','fastapi-fixture'],['POST','players/Steve/%6bick','fastapi-fixture']]){const response=await fetch(base+'/api/v1/servers/1/'+path,{method,headers});assert.equal(response.headers.get('x-api-implementation'),implementation,method+' '+path);if(method==='GET'&&path==='tools/give'){assert.equal(response.status,405);assert.equal(response.headers.get('allow'),'POST')}}
 const events=async()=>(await readFile(process.env.PANEL_TEST_AUDIT,'utf8')).trim().split('\n').filter(Boolean).map(row=>JSON.parse(row))
 try {
  await writeFile(process.env.PILOT_TEST_CONTROL,JSON.stringify({reported_version:'26.3',shared_queries:true,stale_queries:true}))
  const start=(await events()).length
  const stale=await fetch(base+'/api/v1/servers/1/players',{headers});assert.equal(stale.headers.get('x-api-implementation'),'fastapi-fixture')
  const old=await stale.json();assert.equal(old.refreshed,false);assert.deepEqual(old.players,[])
  assert.equal((await events()).slice(start).filter(row=>row.command==='list').length,1,'stale roster query sends only once')
  await writeFile(process.env.PILOT_TEST_CONTROL,JSON.stringify({reported_version:'26.3',shared_queries:true}))
  const before=(await events()).length
  const [players,locate]=await Promise.all([
   fetch(base+'/api/v1/servers/1/players',{headers}),
   fetch(base+'/api/v1/servers/1/tools/locate',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({query_type:'structure',resource_id:'minecraft:stronghold'})})
  ])
  assert.equal(players.headers.get('x-api-implementation'),'fastapi-fixture');assert.equal(locate.headers.get('x-api-implementation'),'fastapi-fixture')
  assert.deepEqual((await players.json()).players,[{name:'Steve'}]);assert.match((await locate.json()).output,/minecraft:stronghold/)
  const delta=(await events()).slice(before),commands=delta.filter(row=>row.command)
  assert.deepEqual(commands.map(row=>row.command).sort(),['list','locate structure minecraft:stronghold'])
  const sequence=delta.filter(row=>row.path.endsWith('/outputlog')||row.path.endsWith('/command')).map(row=>row.command||'log')
  assert.equal(sequence.length,6);assert.equal(sequence[0],'log');assert.equal(sequence[2],'log');assert.equal(sequence[3],'log');assert.equal(sequence[5],'log')
 }finally{await writeFile(process.env.PILOT_TEST_CONTROL,'{}')}
})
