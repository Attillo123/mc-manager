import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { NodesStore } from './nodes-store.js'
import { currentUser, HttpFailure, pathInteger, type UserStore, type AuthSettings } from './users.js'
import { SharedGame } from './shared-game.js'
import { versionCatalog } from './catalog.js'
import { jsonFloatFields } from './input.js'
type Issue = { type: string; loc: string[]; msg: string }
export function sharedInput(request: FastifyRequest, kind: 'locate' | 'rule' | 'member'): Record<string, unknown> {
  const body = request.body
  if (body === undefined) throw new HttpFailure(422, [{ type: 'missing', loc: ['body'], msg: 'Field required' }])
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpFailure(422, [{ type: 'model_attributes_type', loc: ['body'], msg: 'Input should be a valid dictionary or object to extract fields from' }])
  const input = { ...body as Record<string, unknown> }, issues: Issue[] = []
  const keys = kind === 'locate' ? ['query_type', 'resource_id'] : kind === 'rule' ? ['value'] : ['player']
  for (const key of keys) {
    const value = input[key], loc = ['body', key]
    if (value === undefined) { issues.push({ type: 'missing', loc, msg: 'Field required' }); continue }
    if (key === 'value') {
      if (typeof value !== 'boolean' && typeof value !== 'number') {
        for (const [type, msg] of [['bool_type','Input should be a valid boolean'],['int_type','Input should be a valid integer'],['float_type','Input should be a valid number']]) issues.push({ type, loc: [...loc, type.split('_')[0]], msg })
      } else if (typeof value === 'number' && !Number.isFinite(value)) issues.push({ type: 'finite_number', loc: [...loc, 'float'], msg: 'Input should be a finite number' })
      continue
    }
    if (typeof value !== 'string') { issues.push({ type: key === 'query_type' ? 'literal_error' : 'string_type', loc, msg: key === 'query_type' ? "Input should be 'structure', 'biome' or 'poi'" : 'Input should be a valid string' }); continue }
    if (/[\ud800-\udfff]/u.test(value)) { issues.push({ type: 'string_unicode', loc, msg: 'Input should be a valid string, unable to parse raw data as a unicode string' }); continue }
    if (key === 'query_type') { if (!['structure','biome','poi'].includes(value)) issues.push({ type: 'literal_error', loc, msg: "Input should be 'structure', 'biome' or 'poi'" }); continue }
    if (key === 'resource_id') {
      if ([...value].length < 1 || [...value].length > 128) { issues.push({ type: value ? 'string_too_long' : 'string_too_short', loc, msg: value ? 'String should have at most 128 characters' : 'String should have at least 1 character' }); continue }
      if (!/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+(?![\s\S])/.test(value)) issues.push({ type: 'value_error', loc, msg: 'Value error, 查询 ID格式不正确' })
      else input[key] = value.includes(':') ? value : 'minecraft:' + value
    } else if (!/^[A-Za-z0-9_]{3,16}(?![\s\S])/.test(value)) issues.push({ type: 'value_error', loc, msg: 'Value error, 玩家名称必须是 3-16 位字母、数字或下划线' })
  }
  for (const key of Object.keys(input)) if (!keys.includes(key)) issues.push({ type: 'extra_forbidden', loc: ['body',key], msg: 'Extra inputs are not permitted' })
  if (issues.length) throw new HttpFailure(422, issues)
  return input
}
export function registerSharedGame(app: FastifyInstance, nodes: NodesStore, users: UserStore, auth: AuthSettings, game = new SharedGame()) {
  const viewer = async (request: FastifyRequest) => { await currentUser(request, users, auth.secret) }
  const admin = async (request: FastifyRequest) => { if ((await currentUser(request, users, auth.secret)).role !== 'admin') throw new HttpFailure(403,'需要管理员权限') }
  const base = '/api/v1/servers/:server_id'
  const execute = <T>(request: FastifyRequest, operation: Parameters<NodesStore['sharedGame']>[1]) => nodes.sharedGame(pathInteger(request,'server_id'),operation) as Promise<T>
  const name = (request: FastifyRequest, key: string) => (request.params as Record<string,string>)[key]
  app.get(base + '/players', { preHandler: viewer }, request => execute(request, context => game.players(pathInteger(request,'server_id'),context)))
  app.post(base + '/tools/locate', { preHandler: admin }, async request => {
    const input = sharedInput(request,'locate'), resource = String(input.resource_id), kind = String(input.query_type)
    return execute(request, async context => {
      if (context.status !== '3') throw new HttpFailure(409,{code:'SERVER_NOT_RUNNING',message:'服务器未处于运行状态，请启动并等待 Minecraft 就绪。'})
      const data = await versionCatalog().load(context.version), category = ({ structure: 'structures', biome: 'biomes', poi: 'pois' } as const)[kind as 'structure']
      if (!data.available) throw new HttpFailure(422,{code:'VERSION_DATA_UNAVAILABLE',message:data.message || '版本数据不可用'})
      if (!data[category]?.some(entry => entry.id === resource)) throw new HttpFailure(422,{code:'RESOURCE_NOT_SUPPORTED',message:resource + ' 不在目标版本 ' + data.version + ' 的 ' + category + ' 数据中'})
      return game.locate(context,'locate ' + kind + ' ' + resource,resource)
    })
  })
  app.get(base + '/gamerules', { preHandler: viewer }, request => execute(request, context => game.rules(context)))
  app.get(base + '/gamerules/:rule_name', { preHandler: viewer }, request => execute(request, context => game.currentRule(context,name(request,'rule_name'))))
  app.put(base + '/gamerules/:rule_name', { preHandler: admin }, request => {
    const input = sharedInput(request,'rule'), floats = (request.body as Record<symbol,Set<string>>)[jsonFloatFields]
    return execute(request, context => game.setRule(context,name(request,'rule_name'),input.value,floats?.has('value')))
  })
  app.get(base + '/whitelist', { preHandler: viewer }, request => execute(request, context => game.whitelist(pathInteger(request,'server_id'),context)))
  for (const action of ['on','off','reload'] as const) app.post(base + '/whitelist/' + action,{preHandler:admin},request => execute(request,context => game.changeWhitelist(context,action)))
  app.post(base + '/whitelist/players',{preHandler:admin},request => { const input = sharedInput(request,'member'); return execute(request,context => game.changeWhitelist(context,'add',String(input.player))) })
  app.delete(base + '/whitelist/players/:player',{preHandler:admin},request => execute(request,context => game.changeWhitelist(context,'remove',name(request,'player'))))
}
