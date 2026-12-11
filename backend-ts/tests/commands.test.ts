import assert from 'node:assert/strict'
import {test} from 'node:test'
import {commandInput,type CommandAction} from '../src/commands.js'
import type {FastifyRequest} from 'fastify'
import {HttpFailure} from '../src/users.js'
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
