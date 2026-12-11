import type { FastifyInstance, FastifyRequest } from 'fastify'
import { currentUser, HttpFailure, pathInteger, type UserStore, type AuthSettings } from './users.js'
import type { NodesStore } from './nodes-store.js'
import {jsonFloatFields} from './input.js'
export type CommandAction = 'give' | 'effect' | 'teleport' | 'fill' | 'kick' | 'ban' | 'pardon' | 'message'
export type CommandSpec = { command: string; category?: 'items' | 'effects' | 'blocks'; resource?: string; level?: number }
type Issue = { type: string; loc: (string | number)[]; msg: string }
const invalid = (message: string): never => { throw new HttpFailure(422, { code: 'INVALID_COMMAND_ARGUMENT', message }) }
const player = (value: string) => { if (!/^[A-Za-z0-9_]{3,16}(?![\s\S])/.test(value)) invalid('玩家名称必须是 3-16 位字母、数字或下划线'); return value }
const resource = (value: string, label: string) => { if (!/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+(?![\s\S])/.test(value)) throw new Error(label+'格式不正确'); return value.includes(':') ? value : 'minecraft:'+value }
const coordinate = (value: number, label = '坐标') => { if (!Number.isFinite(value) || Math.abs(value)>30000000) throw new Error(label+'必须在 -30000000 到 30000000 之间'); return value }
const trimMessage=(value:string)=>value.replace(/^[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g,'')
const format = (value: number) => { coordinate(value); const text=String(value); if (!/[eE]/.test(text)) return text; const [mantissa, exponent]=text.toLowerCase().split('e'); const negative=mantissa.startsWith('-'), digits=mantissa.replace('-','').replace('.',''); const point=(mantissa.replace('-','').split('.')[0].length)+Number(exponent); return (negative?'-':'')+(point<=0?'0.'+'0'.repeat(-point)+digits:point>=digits.length?digits+'0'.repeat(point-digits.length):digits.slice(0,point)+'.'+digits.slice(point)) }
function payload(request: FastifyRequest, action: CommandAction): Record<string, unknown> {
  const body=request.body
  if(body===undefined || body===null) throw new HttpFailure(422,[{type:'missing',loc:['body'],msg:'Field required'}])
  if(!body || typeof body!=='object' || Array.isArray(body)) throw new HttpFailure(422,[{type:'model_attributes_type',loc:['body'],msg:'Input should be a valid dictionary or object to extract fields from'}])
  const input={...body as Record<string,unknown>}, issues:Issue[]=[]
  const floatFields=(body as Record<symbol,Set<string>>)[jsonFloatFields]||new Set<string>()
  const fields: Record<string,string[]>={give:['target_player','item_id','count'],effect:['target_player','effect_id','level','duration'],teleport:['target_player','x','y','z'],fill:['x1','y1','z1','x2','y2','z2','block_id','mode'],message:['message']}
  const keys=fields[action] || []
  for(const key of keys) {
    const value=input[key], loc=['body',key]
    if(value===undefined && key==='mode') {input.mode='replace';continue}
    if(value===undefined) {issues.push({type:'missing',loc,msg:'Field required'});continue}
    const integer=['count','level','x1','y1','z1','x2','y2','z2'].includes(key)
    if(integer || ['x','y','z'].includes(key)) {
      if(typeof value!=='number' || integer&&(!Number.isInteger(value)||floatFields.has(key))) {issues.push({type:integer?'int_type':'float_type',loc,msg:integer?'Input should be a valid integer':'Input should be a valid number'});continue}
      const maximum=key==='count'?64:key==='level'?255:undefined
      if(maximum && value<1) issues.push({type:'greater_than_equal',loc,msg:'Input should be greater than or equal to 1'})
      else if(maximum && value>maximum) issues.push({type:'less_than_equal',loc,msg:'Input should be less than or equal to '+maximum})
      else if(!integer) try {coordinate(value)} catch(error) {issues.push({type:'value_error',loc,msg:'Value error, '+(error as Error).message})}
      continue
    }
    if(key==='duration') {
      if(typeof value==='number' && Number.isInteger(value)&&!floatFields.has(key)) {if(value<1||value>1000000) issues.push({type:'value_error',loc,msg:'Value error, 持续时间必须在 1-1000000 秒之间或使用 inf'})}
      else if(value!=='inf') {const unicode=typeof value==='string'&&/[\ud800-\udfff]/u.test(value);issues.push({type:'int_type',loc:[...loc,'int'],msg:'Input should be a valid integer'},{type:unicode?'string_unicode':'literal_error',loc:[...loc,"literal['inf']"],msg:unicode?'Input should be a valid string, unable to parse raw data as a unicode string':"Input should be 'inf'"})}
      continue
    }
    if(key==='mode') {if(typeof value==='string'&&/[\ud800-\udfff]/u.test(value))issues.push({type:'string_unicode',loc,msg:'Input should be a valid string, unable to parse raw data as a unicode string'});else if(!['replace','destroy','keep','hollow','outline'].includes(String(value)) || typeof value!=='string') issues.push({type:'literal_error',loc,msg:"Input should be 'replace', 'destroy', 'keep', 'hollow' or 'outline'"});continue}
    if(typeof value!=='string') {issues.push({type:'string_type',loc,msg:'Input should be a valid string'});continue}
    if(key!=='target_player' && /[\ud800-\udfff]/u.test(value)) {issues.push({type:'string_unicode',loc,msg:'Input should be a valid string, unable to parse raw data as a unicode string'});continue}
    const length=[...value].length, maximum=key==='message'?256:key.endsWith('_id')?128:undefined
    if(maximum && length<1) {issues.push({type:'string_too_short',loc,msg:'String should have at least 1 character'});continue}
    if(maximum && length>maximum) {issues.push({type:'string_too_long',loc,msg:'String should have at most '+maximum+' characters'});continue}
    try {
      if(key==='target_player' && !/^[A-Za-z0-9_]{3,16}(?![\s\S])/.test(value)) throw new Error('玩家名称必须是 3-16 位字母、数字或下划线')
      if(key.endsWith('_id')) input[key]=resource(value,key==='item_id'?'物品 ID':key==='effect_id'?'效果 ID':'方块 ID')
      if(key==='message') {if(!trimMessage(value) || /[\x00-\x1f\x7f]/.test(value)) throw new Error('消息长度必须为 1-256 个字符，且不能包含控制字符');input.message=trimMessage(value)}
    } catch(error) {issues.push({type:'value_error',loc,msg:'Value error, '+(error as Error).message})}
  }
  for(const key of Object.keys(input)) if(!keys.includes(key)) issues.push({type:'extra_forbidden',loc:['body',key],msg:'Extra inputs are not permitted'})
  if(issues.length) throw new HttpFailure(422,issues)
  return input
}
export function commandInput(request: FastifyRequest, action: CommandAction): CommandSpec {
  const params=request.params as Record<string,string>
  let body:Record<string,unknown>={}; const issues:Issue[]=[]
  if(['kick','ban','pardon','message'].includes(action)) {
    const length=[...params.player].length
    if(length<3) issues.push({type:'string_too_short',loc:['path','player'],msg:'String should have at least 3 characters'})
    if(length>16) issues.push({type:'string_too_long',loc:['path','player'],msg:'String should have at most 16 characters'})
  }
  if(!['kick','ban','pardon'].includes(action)) try {body=payload(request,action)} catch(error) {if(!(error instanceof HttpFailure)||!Array.isArray(error.detail)) throw error;issues.push(...error.detail as Issue[])}
  if(issues.length) throw new HttpFailure(422,issues)
  const target=()=>player(String(body.target_player))
  switch(action) {
    case 'kick': case 'ban': case 'pardon': return {command:action+' '+player(params.player)}
    case 'message': return {command:'tell '+player(params.player)+' '+body.message}
    case 'give': return {command:'give '+target()+' '+body.item_id+' '+body.count,category:'items',resource:String(body.item_id)}
    case 'effect': return {command:'effect give '+target()+' '+body.effect_id+' '+(body.duration==='inf'?'infinite':body.duration)+' '+(Number(body.level)-1),category:'effects',resource:String(body.effect_id),level:Number(body.level)}
    case 'teleport': return {command:'tp '+target()+' '+['x','y','z'].map(key=>format(Number(body[key]))).join(' ')}
    case 'fill': {
      const keys=['x1','y1','z1','x2','y2','z2'], values=keys.map(key=>Number(body[key]))
      for(let i=0;i<6;i++) if(Math.abs(values[i])>30000000) invalid('第 '+(i+1)+' 个坐标必须在 -30000000 到 30000000 之间')
      const volume=(Math.abs(values[3]-values[0])+1)*(Math.abs(values[4]-values[1])+1)*(Math.abs(values[5]-values[2])+1)
      if(volume>32768) invalid('填充区域不能超过 32768 个方块')
      return {command:'fill '+values.join(' ')+' '+body.block_id+' '+body.mode,category:'blocks',resource:String(body.block_id)}
    }
  }
}
export function registerCommands(app:FastifyInstance,nodes:NodesStore,users:UserStore,auth:AuthSettings) {
  const admin=async(request:FastifyRequest)=>{if((await currentUser(request,users,auth.secret)).role!=='admin') throw new HttpFailure(403,'需要管理员权限')}
  for(const action of ['give','effect','teleport','fill','kick','ban','pardon','message'] as const) {
    const path='/api/v1/servers/:server_id/'+(['give','effect','teleport','fill'].includes(action)?'tools/'+action:'players/:player/'+action)
    app.post(path,{preHandler:admin},request=>{
      let id=0, spec:CommandSpec|undefined;const issues:Issue[]=[]
      try{id=pathInteger(request,'server_id')}catch(error){if(!(error instanceof HttpFailure)||!Array.isArray(error.detail))throw error;issues.push(...error.detail as Issue[])}
      try{spec=commandInput(request,action)}catch(error){if(!(error instanceof HttpFailure))throw error;if(Array.isArray(error.detail))issues.push(...error.detail as Issue[]);else if(!issues.length)throw error}
      if(issues.length)throw new HttpFailure(422,issues)
      return nodes.command(id,spec!)
    })
  }
}
