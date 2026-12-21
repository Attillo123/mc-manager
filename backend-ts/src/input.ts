import type { FastifyInstance, FastifyRequest } from 'fastify'
import { HttpFailure } from './users.js'
export const jsonFloatFields = Symbol('jsonFloatFields')

function needsBody(request: FastifyRequest, nodes: boolean, commands:boolean, sharedGame:boolean, backups:boolean, nativeRuntime:boolean) {
  const path = request.raw.url?.split('?')[0]
  if (nativeRuntime && request.method === 'POST' && /^\/api\/v1\/runtime\/(?:instances(?:\/[a-z0-9][a-z0-9-]{0,47}\/(?:start|stop|restart|command|locate|whitelist|backups|restore|port))?|installs)$/.test(path || '')) return true
  if (nativeRuntime && request.method === 'PUT' && /^\/api\/v1\/runtime\/instances\/[a-z0-9][a-z0-9-]{0,47}\/(?:gamerules\/[^/]+|file|backup-schedule)$/.test(path || '')) return true
  return sharedGame && (request.method==='POST' && /^\/api\/v1\/servers\/[^/]+\/(?:tools\/locate|whitelist\/players)$/.test(path||'') || request.method==='PUT' && /^\/api\/v1\/servers\/[^/]+\/gamerules\/[^/]+$/.test(path||''))
    || commands && request.method==='POST' && /^\/api\/v1\/servers\/[^/]+\/(?:tools\/(?:give|effect|teleport|fill)|players\/[^/]+\/message)$/.test(path||'')
    || nodes && (request.method === 'POST' && path === '/api/v1/nodes' || request.method === 'PATCH' && /^\/api\/v1\/nodes\/[^/]+$/.test(path || ''))
    || backups && request.method === 'POST' && /^\/api\/v1\/servers\/[^/]+\/backup$/.test(path || '')
    || request.method === 'POST' && (path === '/api/v1/auth/login' || path === '/api/v1/users' || /^\/api\/v1\/users\/[^/]+\/reset-password$/.test(path || ''))
    || request.method === 'PATCH' && /^\/api\/v1\/users\/[^/]+$/.test(path || '')
}

export function installAuthParsing(app: FastifyInstance, nodes = false, commands=false, sharedGame=false, backups=false, nativeRuntime=false) {
  app.removeContentTypeParser('application/json')
  const parser = (request: FastifyRequest, body: string, done: (error: Error | null, result?: unknown) => void) => {
    if (!needsBody(request, nodes,commands,sharedGame,backups,nativeRuntime)) return done(null, body)
    if (!body.length) return done(null, undefined)
    try {
      const floats=new WeakMap<object,Set<string>>()
      const parsed=JSON.parse(body,function(this:object,key:string,value:unknown,context?:{source?:string}) {
        if((commands || sharedGame || nativeRuntime) && typeof value==='number' && context?.source && /[.eE]/.test(context.source)) {
          const keys=floats.get(this)||new Set<string>(); keys.add(key); floats.set(this,keys)
        }
        return value
      })
      if(parsed && typeof parsed==='object') Object.defineProperty(parsed,jsonFloatFields,{value:floats.get(parsed)||new Set<string>()})
      done(null, parsed)
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : ''
      const position = /position (\d+)/.exec(message)
      const lineColumn = /line (\d+) column (\d+)/.exec(message)
      let offset = position ? Number(position[1]) : body.length
      if (!position && lineColumn) offset = body.split('\n').slice(0, Number(lineColumn[1]) - 1).reduce((sum, line) => sum + line.length + 1, 0) + Number(lineColumn[2]) - 1
      const detail = [{ type: 'json_invalid', loc: ['body', [...body.slice(0, offset)].length], msg: 'JSON decode error' }]
      done(new HttpFailure(422, detail))
    }
  }
  app.addContentTypeParser('application/json', { parseAs: 'string' }, parser)
  app.addContentTypeParser(/^application\/[^;]+\+json(?:;|$)/, { parseAs: 'string' }, parser)
  // FastAPI treats an absent media type as JSON; other media types remain
  // bytes/text and fail model validation without reflecting the submitted input.
  app.addContentTypeParser('*', { parseAs: 'string' }, (request, body, done) => {
    if (!request.headers['content-type']) return parser(request, body as string, done)
    done(null, body)
  })
}
