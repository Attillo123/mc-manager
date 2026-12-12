import assert from 'node:assert/strict'
import {test,after} from 'node:test'
import {readFile,writeFile} from 'node:fs/promises'
import pg from 'pg'
const owner=new pg.Client({connectionString:process.env.PILOT_TEST_OWNER_URL});await owner.connect()
after(async()=>{await owner.end();await writeFile(process.env.PILOT_TEST_CONTROL,'{}')})
const python='http://127.0.0.1:8000',ts='http://127.0.0.1:3000'
const mode=value=>writeFile(process.env.PILOT_TEST_CONTROL,JSON.stringify({reported_version:'26.3',...value}))
const events=async()=>(await readFile(process.env.PANEL_TEST_AUDIT,'utf8')).trim().split('\n').filter(Boolean).map(row=>JSON.parse(row))
async function request(base,path,cookie,body,method='POST') {
 const response=await fetch(base+'/api/v1'+path,{method,headers:{...(cookie?{Cookie:cookie}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})})
 const value=await response.json();if(value.request_id){assert.equal(value.request_id,response.headers.get('x-request-id'));delete value.request_id}return {status:response.status,body:value,cookie:response.headers.get('set-cookie')?.split(';')[0]}
}
test('finite command parity, rejected parameters, live roles, single send and unchanged data',{timeout:180000},async()=>{
 await mode({})
 const admin=(await request(ts,'/auth/login',undefined,{username:'preview-admin',password:'preview-only-password'})).cookie
 const viewer=(await request(ts,'/auth/login',undefined,{username:'preview-viewer',password:'preview-only-password'})).cookie
 const node=(await request(ts,'/nodes',admin,{name:'Commands fixture',base_url:process.env.PANEL_FIXTURE_ORIGIN,api_key:'fixture-key'})).body
 const ids=(await owner.query("INSERT INTO server_instances(node_id,remote_daemon_id,remote_instance_id,name,last_status) VALUES($1,'first-daemon','live','First unchanged','0'),($1,'second-daemon','live','Second unchanged','0') RETURNING id",[node.id])).rows.map(row=>row.id)
 const before=(await owner.query('SELECT row_to_json(t)::text AS row FROM server_instances t ORDER BY id')).rows
 const tasks=(await owner.query('SELECT row_to_json(t)::text AS row FROM backup_jobs t')).rows
 assert.equal((await owner.query('SELECT pg_try_advisory_lock(736301,6) AS locked')).rows[0].locked,false)
 const restricted=new pg.Client({connectionString:process.env.NODES_DATABASE_URL});await restricted.connect()
 try{for(const sql of ["UPDATE users SET role=role","UPDATE backup_jobs SET status=status","CREATE TABLE forbidden_commands_probe(id int)"])await assert.rejects(restricted.query(sql),error=>error.code==='42501')}finally{await restricted.end()}
 const compare=async(path,body,cookie=admin)=>{const a=await request(python,path,cookie,body),b=await request(ts,path,cookie,body);assert.equal(b.status,a.status,path);assert.deepEqual(b.body,a.body,path);return b}
 const vectors=[
 ['tools/give',{target_player:'Steve',item_id:'diamond',count:64},'give Steve minecraft:diamond 64'],
 ['tools/effect',{target_player:'Steve',effect_id:'speed',level:255,duration:'inf'},'effect give Steve minecraft:speed infinite 254'],
 ['tools/teleport',{target_player:'Steve',x:1e-7,y:0,z:-30000000},'tp Steve 0.0000001 0 -30000000'],
 ['tools/fill',{x1:0,y1:0,z1:0,x2:31,y2:31,z2:31,block_id:'stone'},'fill 0 0 0 31 31 31 minecraft:stone replace'],
 ['players/Steve/kick',undefined,'kick Steve'],['players/Steve/ban',undefined,'ban Steve'],['players/Steve/pardon',undefined,'pardon Steve'],['players/Steve/message',{message:'  中文 😀  '},'tell Steve 中文 😀']]
 for(const [path,body,command] of vectors) {
  const start=(await events()).length;const result=await compare('/servers/'+ids[0]+'/'+path,body);assert.equal(result.status,200);assert.equal(result.body.command,command)
  const delta=(await events()).slice(start);assert.equal(delta.filter(row=>row.path.endsWith('/command')).length,2);assert.equal(delta.filter(row=>row.path.endsWith('/api/instance')).length,2);assert.ok(delta.filter(row=>row.command).every(row=>row.command===command&&row.daemon==='first-daemon'))
  assert.equal((await compare('/servers/'+ids[0]+'/'+path,body,viewer)).status,403)
 }
 const invalid=[
 ['tools/give',{target_player:'@a',item_id:'stone',count:1}],['tools/give',{target_player:'Steve',item_id:'stone\nop',count:1}],['tools/give',{target_player:'Steve',item_id:'stone',count:true}],['tools/give',{target_player:'Steve',item_id:'stone',count:65}],['tools/give',{target_player:'Steve',item_id:'stone',count:1,extra:'secret'}],
 ['tools/effect',{target_player:'Steve',effect_id:'speed',level:1,duration:'bad'}],['tools/effect',{target_player:'Steve',effect_id:'speed',level:1,duration:0}],['tools/teleport',{target_player:'Steve',x:30000001,y:0,z:0}],['tools/fill',{x1:0,y1:0,z1:0,x2:32,y2:32,z2:32,block_id:'stone'}],['tools/fill',{x1:0,y1:0,z1:0,x2:0,y2:0,z2:0,block_id:'stone',mode:'bad'}],['players/Steve/message',{message:'中文\n命令'}],['players/Steve/message',{message:' '.repeat(2)}],['players/ab/kick',undefined],['players/Steve;op/ban',undefined]]
 for(const [path,body] of invalid){const count=(await events()).length;assert.equal((await compare('/servers/'+ids[0]+'/'+path,body)).status,422);assert.equal((await events()).length,count)}
 assert.equal((await compare('/servers/'+ids[0]+'/tools/give',null)).status,422)
 assert.equal((await compare('/servers/'+ids[0]+'/players/Steve/message',{message:'\ud800'})).status,422)
 for(const number of ['1.0','1e0']) {
  const count=(await events()).length,results=[]
  for(const base of [python,ts]){
   const response=await fetch(base+'/api/v1/servers/'+ids[0]+'/tools/give',{method:'POST',headers:{Cookie:admin,'Content-Type':'application/json'},body:'{"target_player":"Steve","item_id":"stone","count":'+number+'}'})
   assert.equal(response.status,422);const result=await response.json();delete result.request_id;results.push(result)
  }
  assert.deepEqual(results[1],results[0]);assert.equal((await events()).length,count)
 }
 assert.equal((await compare('/servers/bad/tools/give',{})).status,422)
 assert.equal((await compare('/servers/999999/players/Steve/kick')).status,404)
 await mode({reported_status:0});const stopped=(await events()).length;assert.equal((await compare('/servers/'+ids[0]+'/players/Steve/kick')).body.code,'SERVER_NOT_RUNNING');assert.equal((await events()).slice(stopped).filter(row=>row.command).length,0)
 await owner.query('UPDATE mcsm_nodes SET is_enabled=false WHERE id=$1',[node.id]);assert.equal((await compare('/servers/'+ids[0]+'/players/Steve/kick')).status,503);await owner.query('UPDATE mcsm_nodes SET is_enabled=true WHERE id=$1',[node.id])
 await mode({reported_version:'26.3.1'});assert.equal((await compare('/servers/'+ids[0]+'/tools/give',vectors[0][1])).body.code,'VERSION_DATA_UNAVAILABLE')
 await mode({});assert.equal((await compare('/servers/'+ids[0]+'/tools/give',{target_player:'Steve',item_id:'not_real',count:1})).body.code,'RESOURCE_NOT_SUPPORTED')
 await owner.query("UPDATE users SET role='viewer' WHERE username='preview-admin'");assert.equal((await compare('/servers/'+ids[0]+'/players/Steve/kick')).status,403);await owner.query("UPDATE users SET role='admin' WHERE username='preview-admin'")
 await owner.query("UPDATE users SET is_active=false WHERE username='preview-admin'");assert.equal((await compare('/servers/'+ids[0]+'/players/Steve/kick')).status,401);await owner.query("UPDATE users SET is_active=true WHERE username='preview-admin'")
 for(const failure of ['auth-http','http','auth-api','api','invalid-json','timeout']){await mode({command_mode:failure});const start=(await events()).length;assert.equal((await compare('/servers/'+ids[0]+'/players/Steve/kick')).status,502);assert.equal((await events()).slice(start).filter(row=>row.path.endsWith('/command')).length,2)}
 await mode({reject_save:true});assert.equal((await compare('/servers/'+ids[0]+'/players/Steve/kick')).body.code,'REMOTE_COMMAND_REJECTED')
 await mode({});const concurrentStart=(await events()).length;const results=await Promise.all(ids.map(id=>request(ts,'/servers/'+id+'/players/Steve/message',admin,{message:'并发'})));assert.ok(results.every(result=>result.status===200))
 const sent=(await events()).slice(concurrentStart).filter(row=>row.command);assert.equal(sent.length,2);assert.deepEqual(sent.map(row=>row.daemon).sort(),['first-daemon','second-daemon'])
 assert.deepEqual((await owner.query('SELECT row_to_json(t)::text AS row FROM server_instances t ORDER BY id')).rows,before);assert.deepEqual((await owner.query('SELECT row_to_json(t)::text AS row FROM backup_jobs t')).rows,tasks)
 console.log('Eight finite commands: exact Python parity, input/live role rejection, one send, remote faults, cross-instance and zero cache/tasks passed')
})
