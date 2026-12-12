import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import { readFile, writeFile } from 'node:fs/promises'
import pg from 'pg'
const owner = new pg.Client({connectionString:process.env.PILOT_TEST_OWNER_URL}); await owner.connect()
after(async()=>{await owner.end();await writeFile(process.env.PILOT_TEST_CONTROL,'{}')})
const mode = value => writeFile(process.env.PILOT_TEST_CONTROL,JSON.stringify({reported_version:'26.3',shared_queries:true,...value}))
async function request(base,path,cookie,method='GET',body){const response=await fetch(base+'/api/v1'+path,{method,headers:{...(cookie?{Cookie:cookie}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});const data=await response.json();delete data.request_id;return {status:response.status,data,cookie:response.headers.get('set-cookie')?.split(';')[0]}}
test('shared HTTP original baseline, single commands, roles and unchanged database',{timeout:120000},async()=>{
 await mode({})
 const ts='http://127.0.0.1:3000',python='http://127.0.0.1:8000'
 const admin=(await request(ts,'/auth/login',null,'POST',{username:'preview-admin',password:'preview-only-password'})).cookie
 const viewer=(await request(ts,'/auth/login',null,'POST',{username:'preview-viewer',password:'preview-only-password'})).cookie
 const node=(await request(ts,'/nodes',admin,'POST',{name:'Shared fixture',base_url:process.env.PANEL_FIXTURE_ORIGIN,api_key:'fixture-key'})).data
 const id=(await owner.query("INSERT INTO server_instances(node_id,remote_daemon_id,remote_instance_id,name,last_status) VALUES($1,'shared-daemon','live','Unchanged','0') RETURNING id",[node.id])).rows[0].id
 const before=(await owner.query('SELECT row_to_json(t)::text AS row FROM server_instances t ORDER BY id')).rows
 const audit=async()=>(await readFile(process.env.PANEL_TEST_AUDIT,'utf8')).trim().split('\n').filter(Boolean).map(row=>JSON.parse(row))
 assert.equal((await owner.query('SELECT pg_try_advisory_lock(736301,7) AS locked')).rows[0].locked,false)
 const compare=async(path,method='GET',body,cookie=admin)=>{const a=await request(python,path,cookie,method,body),b=await request(ts,path,cookie,method,body);assert.equal(b.status,a.status,path);assert.deepEqual(b.data,a.data,path);return b}
 const base='/servers/'+id
 for(const [path,method,body] of [['/players','GET'],['/tools/locate','POST',{query_type:'structure',resource_id:'stronghold'}],['/gamerules','GET'],['/gamerules/minecraft:advance_time','GET'],['/gamerules/minecraft:advance_time','PUT',{value:false}],['/whitelist','GET'],['/whitelist/on','POST'],['/whitelist/off','POST'],['/whitelist/reload','POST'],['/whitelist/players','POST',{player:'Steve'}],['/whitelist/players/Steve','DELETE']]) { const start=(await audit()).length;assert.equal((await compare(base+path,method,body)).status,200);assert.equal((await audit()).slice(start).filter(row=>row.command).length,path==='/gamerules'?0:2) }
 for(const [path,method,body] of [['/gamerules/minecraft:advance_time','PUT',{value:'true'}],['/whitelist/players','POST',{player:'@a'}],['/tools/locate','POST',{query_type:'shell',resource_id:'stone'}]]) assert.equal((await compare(base+path,method,body)).status,422)
 assert.equal((await compare(base+'/whitelist/on','POST',undefined,viewer)).status,403)
 for(const raw of ['1.0','1e0','true','"1"','-1','2147483648']) {
  const count=(await audit()).filter(row=>row.command).length, values=[]
  for(const origin of [python,ts]) {
   const response=await fetch(origin+'/api/v1'+base+'/gamerules/minecraft:random_tick_speed',{method:'PUT',headers:{Cookie:admin,'Content-Type':'application/json'},body:'{"value":'+raw+'}'})
   const data=await response.json();delete data.request_id;values.push({status:response.status,data})
  }
  assert.deepEqual(values[1],values[0],raw);assert.equal(values[1].status,422)
  assert.equal((await audit()).filter(row=>row.command).length,count)
 }
 await owner.query("UPDATE users SET is_active=false WHERE username='preview-admin'");assert.equal((await compare(base+'/players')).status,401);await owner.query("UPDATE users SET is_active=true WHERE username='preview-admin'")
 await mode({stale_queries:true});assert.equal((await compare(base+'/players')).data.refreshed,false)
 await mode({rotated_queries:true});assert.equal((await compare(base+'/players')).data.refreshed,false)
 await mode({partial_window:true});assert.equal((await compare(base+'/players')).data.refreshed,true)
 await mode({command_mode:'timeout'});const timeoutStart=(await audit()).length;assert.equal((await compare(base+'/whitelist/on','POST')).status,502);assert.equal((await audit()).slice(timeoutStart).filter(row=>row.command).length,2)
 await mode({reported_status:0});assert.equal((await compare(base+'/whitelist')).data.members_source,'whitelist.json')
 const restricted=new pg.Client({connectionString:process.env.NODES_DATABASE_URL});await restricted.connect()
 try { for(const sql of ['UPDATE users SET role=role','UPDATE backup_jobs SET status=status','CREATE TABLE forbidden_shared_probe(id int)']) await assert.rejects(restricted.query(sql),error=>error.code==='42501') } finally {await restricted.end()}
 await mode({reported_version:'26.3.1'});assert.equal((await compare(base+'/gamerules')).data.available,false)
 await mode({command_mode:'auth-http'});assert.equal((await compare(base+'/whitelist/on','POST')).status,502)
 await mode({command_mode:'http'});assert.equal((await compare(base+'/whitelist/on','POST')).status,502)
 await mode({reject_save:true});assert.equal((await compare(base+'/whitelist/on','POST')).data.code,'REMOTE_COMMAND_REJECTED')
 await mode({})
 const concurrentStart=(await audit()).length
 const parallel=await Promise.all([request(ts,base+'/players',admin),request(ts,base+'/gamerules/minecraft:advance_time',admin),request(ts,base+'/whitelist',admin)])
 assert.ok(parallel.every(value=>value.status===200))
 const windows=(await audit()).slice(concurrentStart).filter(row=>row.path.endsWith('/outputlog')||row.command)
 assert.equal(windows.filter(row=>row.command).length,3)
 for(let index=0;index<windows.length;index+=3) assert.deepEqual(windows.slice(index,index+3).map(row=>row.command?'command':'log'),['log','command','log'])
 const second=(await owner.query("INSERT INTO server_instances(node_id,remote_daemon_id,remote_instance_id,name,last_status) VALUES($1,'other-daemon','live','Other isolated','0') RETURNING id",[node.id])).rows[0].id
 const crossStart=(await audit()).length
 const cross=await Promise.all([request(ts,base+'/players',admin),request(ts,'/servers/'+second+'/players',admin)])
 assert.ok(cross.every(value=>value.data.players[0].name==='Steve'))
 assert.deepEqual((await audit()).slice(crossStart).filter(row=>row.command).map(row=>row.daemon).sort(),['other-daemon','shared-daemon'])
 await owner.query('DELETE FROM server_instances WHERE id=$1',[second])
 assert.deepEqual((await owner.query('SELECT row_to_json(t)::text AS row FROM server_instances t ORDER BY id')).rows,before)
 const rows=(await readFile(process.env.PANEL_TEST_AUDIT,'utf8')).trim().split('\n').filter(Boolean).map(row=>JSON.parse(row))
 assert.ok(rows.filter(row=>row.command).every(row=>['shared-daemon','other-daemon'].includes(row.daemon)))
})
