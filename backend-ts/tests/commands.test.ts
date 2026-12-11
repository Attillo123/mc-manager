import assert from 'node:assert/strict'
import {test} from 'node:test'
import {commandInput,type CommandAction} from '../src/commands.js'
import type {FastifyRequest} from 'fastify'
import {HttpFailure} from '../src/users.js'
import {createApp} from '../src/app.js'
import {config} from '../src/config.js'
import {signSession} from '../src/session.js'
import type {NodesStore} from '../src/nodes-store.js'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
const request=(body:unknown,player='Steve')=>({body,params:{player}} as unknown as FastifyRequest)
test('finite command builders preserve exact actions, Unicode and decimal boundaries',()=>{
  const vectors:[CommandAction,unknown,string][]=[
    ['give',{target_player:'Steve',item_id:'diamond',count:64},'give Steve minecraft:diamond 64'],
    ['effect',{target_player:'Steve',effect_id:'speed',level:255,duration:'inf'},'effect give Steve minecraft:speed infinite 254'],
    ['teleport',{target_player:'Steve',x:1e-7,y:0,z:-30000000},'tp Steve 0.0000001 0 -30000000'],
    ['fill',{x1:0,y1:0,z1:0,x2:31,y2:31,z2:31,block_id:'stone'},'fill 0 0 0 31 31 31 minecraft:stone replace'],
    ['message',{message:'  中文 😀  '},'tell Steve 中文 😀'],['kick',undefined,'kick Steve'],['ban',undefined,'ban Steve'],['pardon',undefined,'pardon Steve']]
  for(const [action,body,command] of vectors) assert.equal(commandInput(request(body),action).command,command)
  for(const body of [{target_player:'@a',item_id:'stone',count:1},{target_player:'Steve',item_id:'stone\ngive',count:1},{target_player:'Steve',item_id:'stone',count:true},{target_player:'Steve',item_id:'stone',count:65},{target_player:'Steve',item_id:'stone',count:1,extra:'secret'}]) assert.throws(()=>commandInput(request(body),'give'),HttpFailure)
  assert.throws(()=>commandInput(request({message:'中文\n命令'}),'message'),HttpFailure)
  assert.equal(commandInput(request({message:'\u0085中文\u0085'}),'message').command,'tell Steve 中文')
  assert.equal(commandInput(request({message:'\ufeff中文\ufeff'}),'message').command,'tell Steve \ufeff中文\ufeff')
  assert.throws(()=>commandInput(request(undefined,'Steve;op'),'kick'),HttpFailure)
})
test('HTTP strict integers retain JSON token kinds and permissions before sending',async()=>{
 const settings=config({PILOT_DATABASE_URL:'postgresql://auth:fixture@localhost/isolated',NODES_DATABASE_URL:'postgresql://nodes:fixture@localhost/isolated',AUTH_USERS_OWNER:'typescript',NODES_OWNER:'typescript',COMMANDS_OWNER:'typescript'})
 const user={id:1,username:'fixture',role:'admin',is_active:true,password_hash:'unused'}
 const calls:unknown[]=[]
 const nodes={async command(id:number,spec:unknown){calls.push([id,spec]);return {success:true}}} as unknown as NodesStore
 const users={async find(){return user},async users(){return []},async create(){return user},async update(){return user}}
 const app=createApp(settings,{userStore:users,nodes,async list(){return []}})
 const headers={cookie:'mc_manager_session='+await signSession(user.username,settings.auth!.secret,Math.floor(Date.now()/1000)+60),'content-type':'application/json'}
 try{
  for(const count of ['1.0','1e0','true','"1"']){
   const result=await app.inject({method:'POST',url:'/api/v1/servers/1/tools/give',headers,payload:'{"target_player":"Steve","item_id":"stone","count":'+count+'}'})
   assert.equal(result.statusCode,422,count);assert.equal(result.json().detail[0].type,'int_type')
  }
  assert.equal(calls.length,0)
  assert.equal((await app.inject({method:'POST',url:'/api/v1/servers/1/tools/give',headers,payload:'null'})).json().detail[0].type,'model_attributes_type')
  assert.equal((await app.inject({method:'POST',url:'/api/v1/servers/1/tools/give',headers,payload:'{"target_player":"Steve","item_id":"stone","count":1}'})).statusCode,200)
  user.role='viewer'
  assert.equal((await app.inject({method:'POST',url:'/api/v1/servers/1/players/Steve/kick',headers})).statusCode,403)
  user.is_active=false
  assert.equal((await app.inject({method:'POST',url:'/api/v1/servers/1/players/Steve/kick',headers})).statusCode,401)
  assert.equal(calls.length,1)
 }finally{await app.close()}
})
test('synthetic DTO and command vectors match original Python validation',()=>{
 const valid:Record<string,Record<string,unknown>>={
  give:{target_player:'Steve',item_id:'diamond',count:1},
  effect:{target_player:'Steve',effect_id:'speed',level:1,duration:60},
  teleport:{target_player:'Steve',x:0,y:0,z:0},
  fill:{x1:0,y1:0,z1:0,x2:0,y2:0,z2:0,block_id:'stone'},
  message:{message:'中文 😀'}
 }
 const vectors:{action:CommandAction;body:unknown}[]=[]
 for(const [action,body] of Object.entries(valid)){
  vectors.push({action:action as CommandAction,body})
  for(const key of Object.keys(body)) for(const value of [null,true,[],{},'', 'bad\ninput','\ud800',-1,0,30000001,1.5])vectors.push({action:action as CommandAction,body:{...body,[key]:value}})
  vectors.push({action:action as CommandAction,body:{...body,extra:'not reflected'}})
 }
 for(const message of [' '.repeat(2),'字'.repeat(256),'字'.repeat(257),'\u0085中文\u0085','\ufeff中文\ufeff','abc\u0000def'])vectors.push({action:'message',body:{message}})
 const oracle=spawnSync(process.env.PYTHON||'python',[fileURLToPath(new URL('../scripts/commands_oracle.py',import.meta.url))],{input:JSON.stringify(vectors),encoding:'utf8',env:{...process.env,PYTHONUTF8:'1'}})
 assert.equal(oracle.status,0,oracle.stderr)
 const expected=oracle.stdout.trim().split('\n').map(line=>JSON.parse(line))
 for(let i=0;i<vectors.length;i++){
  const vector=vectors[i];let actual
  try{actual={command:commandInput(request(vector.body),vector.action).command}}catch(error){if(!(error instanceof HttpFailure))throw error;actual={detail:error.detail}}
  assert.deepEqual(actual,expected[i],JSON.stringify(vector))
 }
})
