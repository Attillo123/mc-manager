import type { FastifyInstance, FastifyRequest } from 'fastify'
import { HttpFailure, currentUser, pathInteger, type AuthSettings, type UserStore } from './users.js'
import type { NodesStore } from './nodes-store.js'

type Issue = { type: string; loc: (string | number)[]; msg: string }
type BackupInput = { request_id: string; directories: string[] }
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const safeDirectory = (value: string) => [...value].length <= 128 && !['.', '..'].includes(value) && !value.startsWith('-') && !value.startsWith(' ') && !value.endsWith(' ') && !value.endsWith('.') && !/[\u0000-\u001f\u007f/\\:<>"'|?*&;$`!]/u.test(value)

function backupInput(request: FastifyRequest): BackupInput {
  const body = request.body
  if (body === undefined) throw new HttpFailure(422, [{ type: 'missing', loc: ['body'], msg: 'Field required' }])
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpFailure(422, [{ type: 'model_attributes_type', loc: ['body'], msg: 'Input should be a valid dictionary or object to extract fields from' }])
  const values = body as Record<string, unknown>
  const issues: Issue[] = []
  const requestId = values.request_id
  if (requestId === undefined) issues.push({ type: 'missing', loc: ['body', 'request_id'], msg: 'Field required' })
  else if (typeof requestId !== 'string') issues.push({ type: 'string_type', loc: ['body', 'request_id'], msg: 'Input should be a valid string' })
  else if (!uuidV4.test(requestId)) issues.push({ type: 'string_pattern_mismatch', loc: ['body', 'request_id'], msg: "String should match pattern '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'" })

  const directories: string[] = []
  const inputDirectories = values.directories
  if (inputDirectories === undefined) issues.push({ type: 'missing', loc: ['body', 'directories'], msg: 'Field required' })
  else if (!Array.isArray(inputDirectories)) issues.push({ type: 'list_type', loc: ['body', 'directories'], msg: 'Input should be a valid list' })
  else {
    if (inputDirectories.length < 1) issues.push({ type: 'too_short', loc: ['body', 'directories'], msg: 'List should have at least 1 item after validation, not 0' })
    if (inputDirectories.length > 16) issues.push({ type: 'too_long', loc: ['body', 'directories'], msg: 'List should have at most 16 items after validation, not more' })
    let itemTypeInvalid = false
    inputDirectories.forEach((value, index) => {
      if (typeof value !== 'string') { issues.push({ type: 'string_type', loc: ['body', 'directories', index], msg: 'Input should be a valid string' }); itemTypeInvalid = true }
      else directories.push(value)
    })
    if (!itemTypeInvalid && !issues.some(issue => issue.loc.length === 2 && issue.loc[1] === 'directories')) {
      if (directories.some(value => !safeDirectory(value))) issues.push({ type: 'value_error', loc: ['body', 'directories'], msg: 'Value error, 备份目标须为实例根目录下的文件夹名称' })
      else if (new Set(directories).size !== directories.length) issues.push({ type: 'value_error', loc: ['body', 'directories'], msg: 'Value error, 备份文件夹不能重复' })
    }
  }
  for (const key of Object.keys(values)) if (!['request_id', 'directories'].includes(key)) issues.push({ type: 'extra_forbidden', loc: ['body', key], msg: 'Extra inputs are not permitted' })
  if (issues.length) throw new HttpFailure(422, issues)
  return { request_id: requestId as string, directories: directories.sort() }
}

export function registerBackups(app: FastifyInstance, store: NodesStore, users: UserStore, auth: AuthSettings) {
  const viewer = async (request: FastifyRequest) => { await currentUser(request, users, auth.secret) }
  const admin = async (request: FastifyRequest) => { if ((await currentUser(request, users, auth.secret)).role !== 'admin') throw new HttpFailure(403, '需要管理员权限') }
  app.get('/api/v1/servers/:server_id/backup/capability', { preHandler: viewer }, request => store.backupCapability(pathInteger(request, 'server_id')))
  app.get('/api/v1/servers/:server_id/backups', { preHandler: viewer }, request => store.listBackups(pathInteger(request, 'server_id')))
  app.get('/api/v1/servers/:server_id/backup/:job_id', { preHandler: viewer }, request => {
    const params = request.params as { server_id: string; job_id: string }
    return store.getBackup(pathInteger(request, 'server_id'), params.job_id)
  })
  app.post('/api/v1/servers/:server_id/backup', { preHandler: admin }, async (request, reply) => {
    const input = backupInput(request)
    return reply.code(202).send(await store.createBackup(pathInteger(request, 'server_id'), input.request_id, input.directories))
  })
}
