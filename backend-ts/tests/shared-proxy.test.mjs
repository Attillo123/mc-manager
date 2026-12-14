import assert from 'node:assert/strict'
import { test } from 'node:test'
import { writeFile } from 'node:fs/promises'
test('shared group exact methods and nonmigrated operations keep one executor',async()=>{
 await writeFile(process.env.PILOT_TEST_CONTROL,JSON.stringify({reported_version:'26.3',shared_queries:true}))
 const base='http://127.0.0.1:8080',login=await fetch(base+'/api/v1/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'preview-admin',password:'preview-only-password'})}),headers={Cookie:login.headers.get('set-cookie').split(';')[0]}
 for(const [method,path,implementation] of [['GET','players','fastify-pilot'],['POST','tools/locate','fastify-pilot'],['GET','gamerules','fastify-pilot'],['GET','gamerules/minecraft:advance_time','fastify-pilot'],['GET','gamerules/minecraft%3Aadvance_time','fastify-pilot'],['PUT','gamerules/minecraft:advance_time','fastify-pilot'],['GET','gamerules/bad-name','fastify-pilot'],['GET','whitelist','fastify-pilot'],['POST','whitelist/on','fastify-pilot'],['POST','whitelist/players','fastify-pilot'],['DELETE','whitelist/players/Steve','fastify-pilot'],['POST','start','fastapi-fixture'],['GET','backups','fastapi-fixture'],['POST','tools/%6cocate','fastapi-fixture'],['POST','whitelist/unknown','fastapi-fixture'],['POST','players','fastapi-fixture'],['POST','gamerules/minecraft:advance_time','fastapi-fixture']]){
  const response=await fetch(base+'/api/v1/servers/1/'+path,{method,headers});assert.equal(response.headers.get('x-api-implementation'),implementation,method+' '+path)
 }
 await writeFile(process.env.PILOT_TEST_CONTROL,JSON.stringify({reported_version:'26.3',shared_queries:true}))
})
