import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import { config } from '../src/config.js'
import { signSession } from '../src/session.js'
import type { NodesStore } from '../src/nodes-store.js'
import { sharedInput } from '../src/shared-http.js'
import type { FastifyRequest } from 'fastify'
test('shared HTTP group authenticates before execution and preserves finite DTO input', async () => {
  const settings = config({ PILOT_DATABASE_URL:'postgresql://auth:fixture@localhost/isolated', NODES_DATABASE_URL:'postgresql://nodes:fixture@localhost/isolated', AUTH_USERS_OWNER:'typescript', NODES_OWNER:'typescript', SHARED_GAME_OWNER:'typescript' })
  const user = { id:1, username:'fixture', role:'admin', is_active:true, password_hash:'unused' }
  const sent: string[] = []
  let log = 'old\n'
  const nodes = { async sharedGame(_id: number, operation: (value: unknown) => Promise<unknown>) { return operation({ identity:['panel','daemon','instance'],status:'3',version:'26.3',cachedVersion:null,currentPlayers:0,maxPlayers:20,transport:{ async outputLog(){return log},async send(command:string){sent.push(command);log += 'There are 0 of a max of 20 players online:\n'} },async readFile(){return 'white-list=true'} }) } } as unknown as NodesStore
  const users = { async find(){return user},async users(){return []},async create(){return user},async update(){return user} }
  const app = createApp(settings,{ nodes,userStore:users,async list(){return []} })
  const cookie = 'mc_manager_session=' + await signSession(user.username,settings.auth!.secret,Math.floor(Date.now()/1000)+60)
  try {
    assert.equal((await app.inject({method:'GET',url:'/api/v1/servers/1/players'})).statusCode,401)
    assert.equal((await app.inject({method:'GET',url:'/api/v1/servers/1/players',headers:{cookie}})).json().refreshed,true)
    assert.equal((await app.inject({method:'PUT',url:'/api/v1/servers/1/gamerules/minecraft:advance_time',headers:{cookie},payload:{value:false}})).statusCode,200)
    assert.equal(sent.at(-1),'gamerule minecraft:advance_time false')
    assert.equal((await app.inject({method:'POST',url:'/api/v1/servers/1/whitelist/players',headers:{cookie},payload:{player:'@a'}})).statusCode,422)
    user.role='viewer'
    assert.equal((await app.inject({method:'POST',url:'/api/v1/servers/1/whitelist/on',headers:{cookie}})).statusCode,403)
    user.is_active=false
    assert.equal((await app.inject({method:'GET',url:'/api/v1/servers/1/gamerules',headers:{cookie}})).statusCode,401)
    assert.equal(sent.length,2)
  } finally {await app.close()}
  assert.throws(() => sharedInput({body:{query_type:'shell',resource_id:'stone'}} as FastifyRequest,'locate'))
  assert.throws(() => sharedInput({body:{value:true,extra:'secret'}} as FastifyRequest,'rule'))
})
